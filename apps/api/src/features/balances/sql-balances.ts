import { eq, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { sourceKey } from '../../shared/source-key'
import { bank, bankAccount, card, cashWallet, product } from '../accounts/account.schema'
import type { Balances, CardDebt } from './compute-balances'
import {
  buildAdjustedForeignQueries,
  buildDomesticFirstQuery,
  replayAdjustedForeignPairs,
  resolveDomesticFirstOrders,
  type BalanceAdjustmentRow,
  type DebtSlice,
} from './sql-balance-fallbacks'

type AggRow = { kind: number; srcId: string; cur: string | null; delta: number | null }

const cmpFirst = (a: DebtSlice, b: DebtSlice) =>
  a.firstAt - b.firstAt || a.firstSrc - b.firstSrc || (a.firstId < b.firstId ? -1 : a.firstId > b.firstId ? 1 : 0)

const anchorsCte = (userId: string, nowMs: number) => sql`
  with raw_anchors as (
    select a_kind, a_src_id, max(adjusted_at) as anchor_at from (
      select
        case
          when ba.product_id is not null then 0
          when ba.cash_wallet_id is not null then 1
          when c.kind = 'debit' then 0
          when c.kind = 'credit' and ba.currency = p.currency then 2
        end as a_kind,
        case
          when ba.product_id is not null then ba.product_id
          when ba.cash_wallet_id is not null then ba.cash_wallet_id
          when c.kind = 'debit' then c.product_id
          when c.kind = 'credit' and ba.currency = p.currency then c.id
        end as a_src_id,
        ba.adjusted_at
      from balance_adjustment ba
      left join card c on c.id = ba.card_id and c.user_id = ${userId}
      left join product p on p.id = c.product_id
      where ba.user_id = ${userId} and ba.observed_balance_cents is not null and ba.adjusted_at <= ${nowMs}
    )
    where a_kind is not null
    group by a_kind, a_src_id
  ),
  anchors as (
    select a_kind, a_src_id, anchor_at from raw_anchors
    union all
    select 2 as a_kind, c.id as a_src_id, r.anchor_at
    from raw_anchors r
    inner join card c on c.user_id = ${userId} and c.kind = 'debit' and c.product_id = r.a_src_id
    where r.a_kind = 0
  )
`

/**
 * Computes current balances as of `now` via one atomic SQL batch anchored at each source's latest
 * observed adjustment (D1/D2). Adjusted foreign-currency credit-card pairs replay in-memory from
 * rows fetched inside the same batch snapshot.
 */
export async function getBalancesFromSql(
  db: Db,
  userId: string,
  excludeTransferId?: string,
  now = new Date(),
): Promise<Balances> {
  const nowMs = now.getTime()
  const exclude = excludeTransferId ? sql`and tr.id != ${excludeTransferId}` : sql``
  const anchors = anchorsCte(userId, nowMs)

  const productsQuery = db
    .select({
      id: product.id,
      name: product.name,
      // Explicit alias avoids colliding with product.name in D1 batch object rows.
      bankName: sql<string>`${bank.name}`.as('bank_name'),
      currency: product.currency,
      annualRateBps: product.annualRateBps,
      yieldPayout: product.yieldPayout,
    })
    .from(product)
    .innerJoin(bankAccount, eq(bankAccount.id, product.bankAccountId))
    .innerJoin(bank, eq(bank.id, bankAccount.bankId))
    .where(eq(product.userId, userId))

  const cashWalletsQuery = db
    .select({ id: cashWallet.id, name: cashWallet.name, currency: cashWallet.currency })
    .from(cashWallet)
    .where(eq(cashWallet.userId, userId))

  const cardsQuery = db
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
    .where(eq(card.userId, userId))

  const adjustmentsQuery = db
    .select({
      id: sql<string>`id`,
      productId: sql<string | null>`productId`,
      cashWalletId: sql<string | null>`cashWalletId`,
      cardId: sql<string | null>`cardId`,
      currency: sql<string>`currency`,
      observedBalanceCents: sql<number | null>`observedBalanceCents`,
      deltaCents: sql<number>`deltaCents`,
      adjustedAt: sql<number>`adjustedAt`,
    })
    .from(sql`(
      select
        ba.id as id,
        ba.product_id as productId,
        ba.cash_wallet_id as cashWalletId,
        ba.card_id as cardId,
        ba.currency as currency,
        ba.observed_balance_cents as observedBalanceCents,
        ba.delta_cents as deltaCents,
        ba.adjusted_at as adjustedAt
      from balance_adjustment ba
      where ba.user_id = ${userId} and ba.adjusted_at <= ${nowMs}
    )`)

  const txQuery = db
    .select({
      kind: sql<number>`kind`,
      srcId: sql<string>`srcId`,
      cur: sql<string | null>`cur`,
      delta: sql<number | null>`delta`,
    })
    .from(sql`(
      ${anchors}
      select m.src_kind as kind, m.src_id as srcId, m.cur, sum(m.delta) as delta
      from (
        select
          case when t.product_id is not null then 0 when t.cash_wallet_id is not null then 1 else 2 end as src_kind,
          coalesce(t.product_id, t.cash_wallet_id, t.card_id) as src_id,
          case when t.card_id is not null then t.currency end as cur,
          case when t.type = 'income' then t.amount_cents else -t.amount_cents end as delta,
          t.occurred_at as at
        from "transaction" t
        where t.user_id = ${userId} and t.occurred_at <= ${nowMs}
      ) m
      left join anchors a on a.a_kind = m.src_kind and a.a_src_id = m.src_id
      where a.anchor_at is null or m.at > a.anchor_at
      group by m.src_kind, m.src_id, m.cur
    )`)

  const trQuery = db
    .select({
      kind: sql<number>`kind`,
      srcId: sql<string>`srcId`,
      cur: sql<string | null>`cur`,
      delta: sql<number | null>`delta`,
    })
    .from(sql`(
      ${anchors}
      select m.src_kind as kind, m.src_id as srcId, m.cur, sum(m.delta) as delta
      from (
        select
          case when tr.from_product_id is not null then 0 else 1 end as src_kind,
          coalesce(tr.from_product_id, tr.from_cash_wallet_id) as src_id,
          null as cur,
          -tr.sent_amount_cents as delta,
          tr.sent_at as at
        from transfer tr
        where tr.user_id = ${userId} and tr.sent_at <= ${nowMs} ${exclude}
        union all
        select
          case when tr.to_product_id is not null then 0 when tr.to_cash_wallet_id is not null then 1 else 2 end as src_kind,
          coalesce(tr.to_product_id, tr.to_cash_wallet_id, tr.to_card_id) as src_id,
          case when tr.to_card_id is not null then tr.received_currency end as cur,
          tr.received_amount_cents as delta,
          tr.received_at as at
        from transfer tr
        where tr.user_id = ${userId} and tr.sent_at <= ${nowMs}
          and tr.received_at is not null and tr.received_at <= ${nowMs} ${exclude}
      ) m
      left join anchors a on a.a_kind = m.src_kind and a.a_src_id = m.src_id
      where a.anchor_at is null or m.at > a.anchor_at
      group by m.src_kind, m.src_id, m.cur
    )`)

  const inTransitQuery = db
    .select({
      currency: sql<string>`currency`,
      amountCents: sql<number>`amountCents`,
    })
    .from(sql`(
      with pending as (
        select tr.sent_currency as currency, tr.sent_amount_cents, tr.sent_at, tr.id as tid,
          row_number() over (partition by tr.sent_currency order by tr.sent_at asc, tr.id asc) as rn
        from transfer tr
        where tr.user_id = ${userId} and tr.sent_at <= ${nowMs}
          and (tr.received_at is null or tr.received_at > ${nowMs}) ${exclude}
      )
      select currency, sum(sent_amount_cents) as amountCents,
        min(case when rn = 1 then sent_at end) as firstAt,
        min(case when rn = 1 then tid end) as firstId
      from pending
      group by currency
    )`)
    .orderBy(sql`firstAt asc, firstId asc`)

  const foreignQuery = db
    .select({
      cardId: sql<string>`cardId`,
      currency: sql<string>`currency`,
      units: sql<number>`units`,
      basis: sql<number>`basis`,
      firstAt: sql<number>`firstAt`,
      firstSrc: sql<number>`firstSrc`,
      firstId: sql<string>`firstId`,
    })
    .from(sql`(
      with fc_moves as (
        select t.card_id, t.currency, t.occurred_at as at, 0 as src_order, t.id as mid,
          case when t.type = 'income' then -t.amount_cents else t.amount_cents end as d_units,
          case when t.type = 'income' then -coalesce(t.primary_amount_cents, 0) else coalesce(t.primary_amount_cents, 0) end as d_basis
        from card c
        inner join product p on p.id = c.product_id
        cross join "transaction" t on t.card_id = c.id and t.user_id = ${userId} and t.occurred_at <= ${nowMs}
        where c.user_id = ${userId} and c.kind = 'credit' and t.currency != p.currency
        union all
        select tr.to_card_id, tr.received_currency, tr.received_at, 2, tr.id,
          -tr.received_amount_cents, -coalesce(tr.cost_basis_cents, 0)
        from card c
        inner join product p on p.id = c.product_id
        cross join transfer tr on tr.to_card_id = c.id and tr.user_id = ${userId}
          and tr.received_at is not null and tr.received_at <= ${nowMs}
        where c.user_id = ${userId} and c.kind = 'credit'
          and tr.received_currency != p.currency and tr.sent_at <= ${nowMs} ${exclude}
      ),
      fc_running as (
        select card_id, currency, at, src_order, mid, d_units, d_basis,
          sum(d_units) over (partition by card_id, currency order by at, src_order, mid rows between unbounded preceding and current row) as run_units,
          row_number() over (partition by card_id, currency order by at, src_order, mid) as rn
        from fc_moves
      ),
      fc_reset as (
        select card_id, currency,
          coalesce(max(case when run_units = 0 then rn end), 0) as last_zero_rn,
          min(case when rn = 1 then at end) as first_at,
          min(case when rn = 1 then src_order end) as first_src,
          min(case when rn = 1 then mid end) as first_id
        from fc_running
        group by card_id, currency
      )
      select r.card_id as cardId, r.currency, sum(r.d_units) as units, sum(r.d_basis) as basis,
        z.first_at as firstAt, z.first_src as firstSrc, z.first_id as firstId
      from fc_running r
      inner join fc_reset z on z.card_id = r.card_id and z.currency = r.currency
      where r.rn > z.last_zero_rn
      group by r.card_id, r.currency
    )`)

  const [adjForeignTxQuery, adjForeignTrQuery] = buildAdjustedForeignQueries(db, userId, nowMs, exclude)
  const domesticFirstQuery = buildDomesticFirstQuery(db, userId, nowMs, exclude)

  // One D1 batch runs every read in a single atomic transaction/snapshot (1 RTT, 0 Wave 2 queries).
  const [
    products,
    cashWallets,
    cards,
    rawAdjustments,
    txRows,
    trRows,
    inTransitRows,
    foreignRows,
    adjForeignTxs,
    adjForeignTrs,
    domesticFirstRows,
  ] = await db.batch([
    productsQuery,
    cashWalletsQuery,
    cardsQuery,
    adjustmentsQuery,
    txQuery,
    trQuery,
    inTransitQuery,
    foreignQuery,
    adjForeignTxQuery,
    adjForeignTrQuery,
    domesticFirstQuery,
  ])

  const cardMap = new Map(cards.map((c) => [c.id, c]))
  const anchorByKey = new Map<string, { at: number; id: string; observed: number }>()
  const foreignAdjByPair = new Map<string, { cardId: string; currency: string; rows: BalanceAdjustmentRow[] }>()
  const keyOfAdj = (a: { productId: string | null; cashWalletId: string | null; cardId: string | null; currency: string }) => {
    const owner = a.cardId ? cardMap.get(a.cardId) : undefined
    if (a.productId) return `product:${a.productId}`
    if (a.cashWalletId) return `cash_wallet:${a.cashWalletId}`
    if (owner?.kind === 'debit') return `product:${owner.productId}`
    if (owner?.kind === 'credit' && a.currency === owner.currency) return `card:${owner.id}`
    return null
  }

  for (const a of rawAdjustments) {
    const owner = a.cardId ? cardMap.get(a.cardId) : undefined
    const at = Number(a.adjustedAt)
    const observed = a.observedBalanceCents == null ? null : Number(a.observedBalanceCents)
    if (owner?.kind === 'credit' && a.currency !== owner.currency) {
      const pairKey = `${owner.id}\0${a.currency}`
      const entry = foreignAdjByPair.get(pairKey) ?? { cardId: owner.id, currency: a.currency, rows: [] }
      entry.rows.push({
        id: a.id,
        productId: a.productId,
        cashWalletId: a.cashWalletId,
        cardId: a.cardId,
        currency: a.currency,
        observedBalanceCents: observed,
        deltaCents: Number(a.deltaCents),
        adjustedAt: new Date(at),
      })
      foreignAdjByPair.set(pairKey, entry)
      continue
    }
    const key = keyOfAdj(a)
    if (!key || observed == null) continue
    const prev = anchorByKey.get(key)
    if (!prev || at > prev.at || (at === prev.at && a.id > prev.id)) {
      anchorByKey.set(key, { at, id: a.id, observed })
    }
  }

  const deltaByKey = new Map<string, number>()
  const addDelta = (key: string, amount: number) => deltaByKey.set(key, (deltaByKey.get(key) ?? 0) + amount)
  const applyAgg = (rows: AggRow[], allowDebitCard: boolean) => {
    for (const r of rows) {
      const kind = Number(r.kind)
      const delta = Number(r.delta ?? 0) || 0
      if (kind === 0) addDelta(`product:${r.srcId}`, delta)
      else if (kind === 1) addDelta(`cash_wallet:${r.srcId}`, delta)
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
  for (const a of rawAdjustments) {
    if (a.observedBalanceCents != null) continue
    const key = keyOfAdj(a)
    if (!key) continue
    const anchor = anchorByKey.get(key)
    const at = Number(a.adjustedAt)
    if (!anchor || at > anchor.at || (at === anchor.at && a.id > anchor.id)) addDelta(key, Number(a.deltaCents))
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
      firstId: String(r.firstId),
    })
    foreignDebtsByCard.set(r.cardId, list)
  }

  if (foreignAdjByPair.size > 0) {
    const replayed = replayAdjustedForeignPairs(
      [...foreignAdjByPair.values()],
      adjForeignTxs,
      adjForeignTrs,
      cardMap,
    )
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
    ? resolveDomesticFirstOrders(domesticFirstRows, rawAdjustments, cardMap)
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
        const first = domesticFirstByCard.get(c.id) ?? { firstAt: 0, firstSrc: 0, firstId: '' }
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
