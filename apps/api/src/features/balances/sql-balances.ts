import { eq, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { sourceKey } from '../../shared/source-key'
import { bank, bankAccount, card, cashWallet, product } from '../accounts/account.schema'
import type { Balances, CardDebt } from './compute-balances'
import {
  loadDomesticFirstOrders,
  replayAdjustedForeignPairs,
  type BalanceAdjustmentRow,
  type DebtSlice,
  type LoadForeignTransfers,
} from './sql-balance-fallbacks'

type AggRow = { kind: number; srcId: string; cur: string | null; delta: number | null }

const cmpFirst = (a: DebtSlice, b: DebtSlice) =>
  a.firstAt - b.firstAt || a.firstSrc - b.firstSrc || a.firstRid - b.firstRid

const anchorsCte = (userId: string, nowMs: number) => sql`
  with raw_anchors as (
    select kind, src_id, max(adjusted_at) as anchor_at from (
      select
        case
          when ba.product_id is not null then 0
          when ba.cash_wallet_id is not null then 1
          when c.kind = 'debit' then 0
          when c.kind = 'credit' and ba.currency = p.currency then 2
        end as kind,
        case
          when ba.product_id is not null then ba.product_id
          when ba.cash_wallet_id is not null then ba.cash_wallet_id
          when c.kind = 'debit' then c.product_id
          when c.kind = 'credit' and ba.currency = p.currency then c.id
        end as src_id,
        ba.adjusted_at
      from balance_adjustment ba
      left join card c on c.id = ba.card_id and c.user_id = ${userId}
      left join product p on p.id = c.product_id
      where ba.user_id = ${userId} and ba.observed_balance_cents is not null and ba.adjusted_at <= ${nowMs}
    )
    where kind is not null
    group by kind, src_id
  ),
  anchors as (
    select kind, src_id, anchor_at from raw_anchors
    union all
    select 2 as kind, c.id as src_id, r.anchor_at
    from raw_anchors r
    inner join card c on c.user_id = ${userId} and c.kind = 'debit' and c.product_id = r.src_id
    where r.kind = 0
  )
`

/**
 * Computes current balances as of `now` via single-wave SQL aggregation anchored at each source's
 * latest observed adjustment (D1/D2). Only foreign-currency credit-card pairs that carry a balance
 * adjustment fall back to `computeBalances` on that pair's own movements.
 */
export async function getBalancesFromSql(
  db: Db,
  userId: string,
  adjustmentsPromise: Promise<BalanceAdjustmentRow[]>,
  loadForeignTransfers: LoadForeignTransfers,
  excludeTransferId?: string,
  now = new Date(),
): Promise<Balances> {
  const nowMs = now.getTime()
  const exclude = excludeTransferId ? sql`and tr.id != ${excludeTransferId}` : sql``
  const anchors = anchorsCte(userId, nowMs)

  const [products, cashWallets, cards, adjustments, txRows, trRows, inTransitRows, foreignRows] =
    await Promise.all([
      db
        .select({
          id: product.id,
          name: product.name,
          bankName: bank.name,
          currency: product.currency,
          annualRateBps: product.annualRateBps,
          yieldPayout: product.yieldPayout,
        })
        .from(product)
        .innerJoin(bankAccount, eq(bankAccount.id, product.bankAccountId))
        .innerJoin(bank, eq(bank.id, bankAccount.bankId))
        .where(eq(product.userId, userId)),
      db
        .select({ id: cashWallet.id, name: cashWallet.name, currency: cashWallet.currency })
        .from(cashWallet)
        .where(eq(cashWallet.userId, userId)),
      db
        .select({
          id: card.id,
          name: card.name,
          kind: card.kind,
          productId: card.productId,
          currency: product.currency,
          creditLimitCents: card.creditLimitCents,
        })
        .from(card)
        .innerJoin(product, eq(product.id, card.productId))
        .where(eq(card.userId, userId)),
      adjustmentsPromise,
      db.all<AggRow>(sql`
        ${anchors}
        select
          case when t.product_id is not null then 0 when t.cash_wallet_id is not null then 1 else 2 end as kind,
          coalesce(t.product_id, t.cash_wallet_id, t.card_id) as srcId,
          case when t.card_id is not null then t.currency end as cur,
          sum(case when t.type = 'income' then t.amount_cents else -t.amount_cents end) as delta
        from "transaction" t
        left join anchors a
          on a.kind = (case when t.product_id is not null then 0 when t.cash_wallet_id is not null then 1 else 2 end)
          and a.src_id = coalesce(t.product_id, t.cash_wallet_id, t.card_id)
        where t.user_id = ${userId} and t.occurred_at <= ${nowMs}
          and (a.anchor_at is null or t.occurred_at > a.anchor_at)
        group by kind, srcId, cur
      `),
      db.all<AggRow>(sql`
        ${anchors}
        select kind, srcId, cur, sum(delta) as delta from (
          select
            case when tr.from_product_id is not null then 0 else 1 end as kind,
            coalesce(tr.from_product_id, tr.from_cash_wallet_id) as srcId,
            null as cur,
            -tr.sent_amount_cents as delta
          from transfer tr
          left join anchors a
            on a.kind = (case when tr.from_product_id is not null then 0 else 1 end)
            and a.src_id = coalesce(tr.from_product_id, tr.from_cash_wallet_id)
          where tr.user_id = ${userId} and tr.sent_at <= ${nowMs} ${exclude}
            and (a.anchor_at is null or tr.sent_at > a.anchor_at)
          union all
          select
            case when tr.to_product_id is not null then 0 when tr.to_cash_wallet_id is not null then 1 else 2 end as kind,
            coalesce(tr.to_product_id, tr.to_cash_wallet_id, tr.to_card_id) as srcId,
            case when tr.to_card_id is not null then tr.received_currency end as cur,
            tr.received_amount_cents as delta
          from transfer tr
          left join anchors a
            on a.kind = (case when tr.to_product_id is not null then 0 when tr.to_cash_wallet_id is not null then 1 else 2 end)
            and a.src_id = coalesce(tr.to_product_id, tr.to_cash_wallet_id, tr.to_card_id)
          where tr.user_id = ${userId} and tr.sent_at <= ${nowMs}
            and tr.received_at is not null and tr.received_at <= ${nowMs} ${exclude}
            and (a.anchor_at is null or tr.received_at > a.anchor_at)
        )
        group by kind, srcId, cur
      `),
      db.all<{ currency: string; amountCents: number }>(sql`
        with pending as (
          select tr.sent_currency as currency, tr.sent_amount_cents, tr.sent_at, tr.rowid as rid,
            row_number() over (partition by tr.sent_currency order by tr.sent_at asc, tr.rowid asc) as rn
          from transfer tr
          where tr.user_id = ${userId} and tr.sent_at <= ${nowMs}
            and (tr.received_at is null or tr.received_at > ${nowMs}) ${exclude}
        )
        select currency, sum(sent_amount_cents) as amountCents
        from pending
        group by currency
        order by min(case when rn = 1 then sent_at end) asc, min(case when rn = 1 then rid end) asc
      `),
      db.all<{ cardId: string; currency: string; units: number; basis: number; firstAt: number; firstSrc: number; firstRid: number }>(sql`
        with fc_moves as (
          select t.card_id, t.currency, t.occurred_at as at, 0 as src_order, t.rowid as rid,
            case when t.type = 'income' then -t.amount_cents else t.amount_cents end as d_units,
            case when t.type = 'income' then -coalesce(t.primary_amount_cents, 0) else coalesce(t.primary_amount_cents, 0) end as d_basis
          from card c
          inner join product p on p.id = c.product_id
          cross join "transaction" t on t.card_id = c.id and t.user_id = ${userId} and t.occurred_at <= ${nowMs}
          where c.user_id = ${userId} and c.kind = 'credit' and t.currency != p.currency
          union all
          select tr.to_card_id, tr.received_currency, tr.received_at, 1, tr.rowid,
            -tr.received_amount_cents, -coalesce(tr.cost_basis_cents, 0)
          from card c
          inner join product p on p.id = c.product_id
          cross join transfer tr on tr.to_card_id = c.id and tr.user_id = ${userId}
            and tr.received_at is not null and tr.received_at <= ${nowMs}
          where c.user_id = ${userId} and c.kind = 'credit'
            and tr.received_currency != p.currency and tr.sent_at <= ${nowMs} ${exclude}
        ),
        fc_running as (
          select card_id, currency, at, src_order, rid, d_units, d_basis,
            sum(d_units) over (partition by card_id, currency order by at, src_order, rid rows between unbounded preceding and current row) as run_units,
            row_number() over (partition by card_id, currency order by at, src_order, rid) as rn
          from fc_moves
        ),
        fc_reset as (
          select card_id, currency,
            coalesce(max(case when run_units = 0 then rn end), 0) as last_zero_rn,
            min(case when rn = 1 then at end) as first_at,
            min(case when rn = 1 then src_order end) as first_src,
            min(case when rn = 1 then rid end) as first_rid
          from fc_running
          group by card_id, currency
        )
        select r.card_id as cardId, r.currency, sum(r.d_units) as units, sum(r.d_basis) as basis,
          z.first_at as firstAt, z.first_src as firstSrc, z.first_rid as firstRid
        from fc_running r
        inner join fc_reset z on z.card_id = r.card_id and z.currency = r.currency
        where r.rn > z.last_zero_rn
        group by r.card_id, r.currency
      `),
    ])

  const cardMap = new Map(cards.map((c) => [c.id, c]))
  const anchorByKey = new Map<string, { at: number; rowId: number; observed: number }>()
  const foreignAdjByPair = new Map<string, { cardId: string; currency: string; rows: BalanceAdjustmentRow[] }>()
  const keyOfAdj = (a: BalanceAdjustmentRow) => {
    const owner = a.cardId ? cardMap.get(a.cardId) : undefined
    if (a.productId) return `product:${a.productId}`
    if (a.cashWalletId) return `cash_wallet:${a.cashWalletId}`
    if (owner?.kind === 'debit') return `product:${owner.productId}`
    if (owner?.kind === 'credit' && a.currency === owner.currency) return `card:${owner.id}`
    return null
  }

  for (const a of adjustments) {
    const owner = a.cardId ? cardMap.get(a.cardId) : undefined
    if (owner?.kind === 'credit' && a.currency !== owner.currency) {
      const pairKey = `${owner.id}\0${a.currency}`
      const entry = foreignAdjByPair.get(pairKey) ?? { cardId: owner.id, currency: a.currency, rows: [] }
      entry.rows.push(a)
      foreignAdjByPair.set(pairKey, entry)
      continue
    }
    const key = keyOfAdj(a)
    if (!key || a.observedBalanceCents == null) continue
    const at = a.adjustedAt.getTime()
    const prev = anchorByKey.get(key)
    if (!prev || at > prev.at || (at === prev.at && a.rowId > prev.rowId)) {
      anchorByKey.set(key, { at, rowId: a.rowId, observed: a.observedBalanceCents })
    }
  }

  const deltaByKey = new Map<string, number>()
  const addDelta = (key: string, amount: number) => deltaByKey.set(key, (deltaByKey.get(key) ?? 0) + amount)
  const applyAgg = (rows: AggRow[], allowDebitCard: boolean) => {
    for (const r of rows) {
      const delta = Number(r.delta ?? 0) || 0
      if (r.kind === 0) addDelta(`product:${r.srcId}`, delta)
      else if (r.kind === 1) addDelta(`cash_wallet:${r.srcId}`, delta)
      else {
        const owner = cardMap.get(r.srcId)
        if (!owner) continue
        if (allowDebitCard && owner.kind === 'debit') addDelta(`product:${owner.productId}`, delta)
        else if (owner.kind === 'credit' && r.cur === owner.currency) addDelta(`card:${owner.id}`, -delta)
      }
    }
  }
  applyAgg(txRows, true)
  applyAgg(trRows, false)
  for (const a of adjustments) {
    if (a.observedBalanceCents != null) continue
    const key = keyOfAdj(a)
    if (!key) continue
    const anchor = anchorByKey.get(key)
    const at = a.adjustedAt.getTime()
    if (!anchor || at > anchor.at || (at === anchor.at && a.rowId > anchor.rowId)) addDelta(key, a.deltaCents)
  }

  const totalForKey = (key: string) => (anchorByKey.get(key)?.observed ?? 0) + (deltaByKey.get(key) ?? 0)
  const foreignDebtsByCard = new Map<string, DebtSlice[]>()
  for (const r of foreignRows) {
    if (foreignAdjByPair.has(`${r.cardId}\0${r.currency}`)) continue
    const list = foreignDebtsByCard.get(r.cardId) ?? []
    list.push({
      currency: r.currency,
      amountCents: Number(r.units) || 0,
      costBasisCents: Number(r.basis) || 0,
      firstAt: Number(r.firstAt),
      firstSrc: Number(r.firstSrc),
      firstRid: Number(r.firstRid),
    })
    foreignDebtsByCard.set(r.cardId, list)
  }

  if (foreignAdjByPair.size > 0) {
    const replayed = await replayAdjustedForeignPairs(db, userId, [...foreignAdjByPair.values()], cardMap, now, loadForeignTransfers)
    for (const item of replayed) {
      if (!item) continue
      const list = foreignDebtsByCard.get(item.cardId) ?? []
      list.push(item.debt)
      foreignDebtsByCard.set(item.cardId, list)
    }
  }

  const creditCards = cards.filter((c) => c.kind === 'credit')
  const multiCurrency = creditCards.some(
    (c) => totalForKey(`card:${c.id}`) !== 0 && (foreignDebtsByCard.get(c.id)?.length ?? 0) > 0,
  )
  const domesticFirstByCard = multiCurrency
    ? await loadDomesticFirstOrders(db, userId, nowMs, excludeTransferId)
    : new Map()

  return {
    accounts: [
      ...products.map((p) => ({
        ref: { type: 'product' as const, id: p.id },
        name: p.name, bankName: p.bankName, currency: p.currency,
        annualRateBps: p.annualRateBps, yieldPayout: p.yieldPayout,
      })),
      ...cashWallets.map((w) => ({
        ref: { type: 'cash_wallet' as const, id: w.id },
        name: w.name, bankName: null, currency: w.currency,
        annualRateBps: null, yieldPayout: null,
      })),
    ].map((account) => ({ ...account, balanceCents: totalForKey(sourceKey(account.ref)) })),
    creditCards: creditCards.map((c) => {
      const slices: DebtSlice[] = [...(foreignDebtsByCard.get(c.id) ?? [])]
      const domestic = totalForKey(`card:${c.id}`)
      if (domestic !== 0) {
        const first = domesticFirstByCard.get(c.id) ?? { firstAt: 0, firstSrc: 0, firstRid: 0 }
        slices.push({ currency: c.currency, amountCents: domestic, costBasisCents: null, ...first })
      }
      slices.sort(cmpFirst)
      const debts: CardDebt[] = slices.map(({ currency, amountCents, costBasisCents }) => ({ currency, amountCents, costBasisCents }))
      const totalCents = debts.reduce((sum, d) => sum + (d.costBasisCents ?? d.amountCents), 0)
      return {
        ref: { type: 'card' as const, id: c.id },
        name: c.name, currency: c.currency, creditLimitCents: c.creditLimitCents, debts, totalCents,
        availableCents: c.creditLimitCents === null ? null : c.creditLimitCents - totalCents,
      }
    }),
    inTransit: inTransitRows.map((t) => ({ currency: t.currency, amountCents: Number(t.amountCents) || 0 })),
  }
}
