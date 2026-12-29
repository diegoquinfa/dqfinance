import { type SQL, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { computeBalances, type CardDebt, type Ledger } from './compute-balances'

export type FirstOrder = { firstAt: number; firstSrc: number; firstId: string }
export type DebtSlice = CardDebt & FirstOrder

export type BalanceCardRow = {
  id: string
  name: string
  kind: 'debit' | 'credit'
  productId: string
  currency: string
  creditLimitCents: number | null
}

export type BalanceAdjustmentRow = {
  id: string
  productId: string | null
  cashWalletId: string | null
  cardId: string | null
  currency: string
  observedBalanceCents: number | null
  deltaCents: number
  adjustedAt: Date
}

const adjForeignPairsCte = (userId: string, nowMs: number) => sql`
  with adj_foreign_pairs as (
    select distinct ba.card_id, ba.currency, p.currency as card_currency
    from balance_adjustment ba
    inner join card c on c.id = ba.card_id and c.user_id = ${userId} and c.kind = 'credit'
    inner join product p on p.id = c.product_id
    where ba.user_id = ${userId} and ba.adjusted_at <= ${nowMs}
      and ba.card_id is not null and ba.currency != p.currency
  )
`

/**
 * Builds the 2 Wave 1 batch queries that fetch movements for foreign-currency credit-card pairs
 * carrying a balance adjustment. Returns 0 rows with 0 inner lookups when none exist.
 */
export function buildAdjustedForeignQueries(db: Db, userId: string, nowMs: number, exclude: SQL) {
  const pairs = adjForeignPairsCte(userId, nowMs)

  const adjForeignTxQuery = db
    .select({
      id: sql<string>`id`,
      type: sql<'income' | 'expense'>`type`,
      amountCents: sql<number>`amountCents`,
      currency: sql<string>`currency`,
      primaryAmountCents: sql<number | null>`primaryAmountCents`,
      productId: sql<string | null>`productId`,
      cashWalletId: sql<string | null>`cashWalletId`,
      cardId: sql<string | null>`cardId`,
      occurredAt: sql<number>`occurredAt`,
    })
    .from(sql`(
      ${pairs},
      adj_foreign_cards as (select distinct card_id, card_currency from adj_foreign_pairs)
      select
        t.id as id,
        t.type as type,
        t.amount_cents as amountCents,
        t.currency as currency,
        t.primary_amount_cents as primaryAmountCents,
        t.product_id as productId,
        t.cash_wallet_id as cashWalletId,
        t.card_id as cardId,
        t.occurred_at as occurredAt
      from adj_foreign_cards fc
      cross join "transaction" t
        on t.card_id = fc.card_id
        and t.user_id = ${userId}
        and t.occurred_at <= ${nowMs}
      where t.currency != fc.card_currency
        and exists (
          select 1 from adj_foreign_pairs fp where fp.card_id = t.card_id and fp.currency = t.currency
        )
    )`)

  const adjForeignTrQuery = db
    .select({
      id: sql<string>`id`,
      fromProductId: sql<string | null>`fromProductId`,
      fromCashWalletId: sql<string | null>`fromCashWalletId`,
      toProductId: sql<string | null>`toProductId`,
      toCashWalletId: sql<string | null>`toCashWalletId`,
      toCardId: sql<string | null>`toCardId`,
      sentAmountCents: sql<number>`sentAmountCents`,
      sentCurrency: sql<string>`sentCurrency`,
      receivedAmountCents: sql<number>`receivedAmountCents`,
      receivedCurrency: sql<string>`receivedCurrency`,
      costBasisCents: sql<number | null>`costBasisCents`,
      sentAt: sql<number>`sentAt`,
      receivedAt: sql<number>`receivedAt`,
    })
    .from(sql`(
      ${pairs}
      select
        tr.id as id,
        tr.from_product_id as fromProductId,
        tr.from_cash_wallet_id as fromCashWalletId,
        tr.to_product_id as toProductId,
        tr.to_cash_wallet_id as toCashWalletId,
        tr.to_card_id as toCardId,
        tr.sent_amount_cents as sentAmountCents,
        tr.sent_currency as sentCurrency,
        tr.received_amount_cents as receivedAmountCents,
        tr.received_currency as receivedCurrency,
        tr.cost_basis_cents as costBasisCents,
        tr.sent_at as sentAt,
        tr.received_at as receivedAt
      from adj_foreign_pairs fp
      cross join transfer tr
        on tr.user_id = ${userId}
        and tr.to_card_id = fp.card_id
        and tr.received_currency = fp.currency
        and tr.received_at is not null
        and tr.received_at <= ${nowMs}
        and +tr.sent_at <= ${nowMs} ${exclude}
    )`)

  return [adjForeignTxQuery, adjForeignTrQuery] as const
}

type AdjForeignTxRow = Awaited<ReturnType<typeof buildAdjustedForeignQueries>[0]> extends (infer R)[] ? R : never
type AdjForeignTrRow = Awaited<ReturnType<typeof buildAdjustedForeignQueries>[1]> extends (infer R)[] ? R : never

/**
 * Replays foreign-currency credit-card pairs that carry a balance adjustment (exact BigInt basis
 * scaling) using movements already fetched in the atomic Wave 1 batch.
 */
export function replayAdjustedForeignPairs(
  pairs: { cardId: string; currency: string; rows: BalanceAdjustmentRow[] }[],
  rawTxs: AdjForeignTxRow[],
  rawTrs: AdjForeignTrRow[],
  cardMap: Map<string, BalanceCardRow>,
) {
  const txsByPair = new Map<string, Ledger['transactions']>()
  for (const r of rawTxs) {
    const key = `${r.cardId}\0${r.currency}`
    const list = txsByPair.get(key) ?? []
    list.push({
      id: r.id,
      type: r.type,
      amountCents: Number(r.amountCents),
      currency: r.currency,
      primaryAmountCents: r.primaryAmountCents == null ? null : Number(r.primaryAmountCents),
      productId: r.productId,
      cashWalletId: r.cashWalletId,
      cardId: r.cardId,
      occurredAt: new Date(Number(r.occurredAt)),
    })
    txsByPair.set(key, list)
  }

  const trsByPair = new Map<string, Ledger['transfers']>()
  for (const r of rawTrs) {
    const key = `${r.toCardId}\0${r.receivedCurrency}`
    const list = trsByPair.get(key) ?? []
    list.push({
      id: r.id,
      fromProductId: r.fromProductId,
      fromCashWalletId: r.fromCashWalletId,
      toProductId: r.toProductId,
      toCashWalletId: r.toCashWalletId,
      toCardId: r.toCardId,
      sentAmountCents: Number(r.sentAmountCents),
      sentCurrency: r.sentCurrency,
      receivedAmountCents: Number(r.receivedAmountCents),
      receivedCurrency: r.receivedCurrency,
      costBasisCents: r.costBasisCents == null ? null : Number(r.costBasisCents),
      sentAt: new Date(Number(r.sentAt)),
      receivedAt: new Date(Number(r.receivedAt)),
    })
    trsByPair.set(key, list)
  }

  return pairs.map(({ cardId, currency, rows }) => {
    const owner = cardMap.get(cardId)!
    const pairKey = `${cardId}\0${currency}`
    const txs = txsByPair.get(pairKey) ?? []
    const trs = trsByPair.get(pairKey) ?? []
    const slice: Ledger = { products: [], cashWallets: [], cards: [owner], transactions: txs, transfers: trs, adjustments: rows }
    const debt = computeBalances(slice).creditCards[0]?.debts[0]
    if (!debt) return null
    let first: FirstOrder = { firstAt: Infinity, firstSrc: 9, firstId: '' }
    const consider = (at: number, src: number, id: string) => {
      if (
        at < first.firstAt ||
        (at === first.firstAt && (src < first.firstSrc || (src === first.firstSrc && id < first.firstId)))
      ) {
        first = { firstAt: at, firstSrc: src, firstId: id }
      }
    }
    for (const t of txs) consider(t.occurredAt.getTime(), 0, t.id!)
    for (const tr of trs) consider(tr.receivedAt!.getTime(), 2, tr.id!)
    for (const a of rows) consider(a.adjustedAt.getTime(), 3, a.id)
    return { cardId, debt: { ...debt, ...first } satisfies DebtSlice }
  })
}

/**
 * Builds the Wave 1 batch query for each credit card's earliest domestic tx/transfer movement
 * via indexed `ORDER BY ... LIMIT 1` seeks (domestic adjustments are merged from `rawAdjustments`).
 */
export function buildDomesticFirstQuery(db: Db, userId: string, nowMs: number, exclude: SQL) {
  return db
    .select({
      cardId: sql<string>`cardId`,
      at: sql<number>`at`,
      src: sql<number>`src`,
      mid: sql<string>`mid`,
    })
    .from(sql`(
      with credit_cards as (
        select c.id as card_id, p.currency as cur
        from card c
        inner join product p on p.id = c.product_id
        where c.user_id = ${userId} and c.kind = 'credit'
      ),
      first_tx_at as materialized (
        select cc.card_id, cc.cur,
          (
            select t.occurred_at
            from "transaction" t
            where t.card_id = cc.card_id and t.user_id = ${userId} and t.occurred_at <= ${nowMs} and t.currency = cc.cur
            order by t.occurred_at asc
            limit 1
          ) as at
        from credit_cards cc
      ),
      first_tr_at as materialized (
        select cc.card_id, cc.cur,
          (
            select tr.received_at
            from transfer tr
            where tr.user_id = ${userId} and tr.to_card_id = cc.card_id and tr.received_currency = cc.cur
              and tr.received_at is not null and tr.received_at <= ${nowMs} and +tr.sent_at <= ${nowMs} ${exclude}
            order by tr.received_at asc
            limit 1
          ) as at
        from credit_cards cc
      )
      select f.card_id as cardId, f.at as at, 0 as src,
        (
          select min(t.id)
          from "transaction" t
          where t.card_id = f.card_id and t.user_id = ${userId} and t.occurred_at = f.at and t.currency = f.cur
        ) as mid
      from first_tx_at f
      where f.at is not null
      union all
      select f.card_id as cardId, f.at as at, 2 as src,
        (
          select min(tr.id)
          from transfer tr
          where tr.user_id = ${userId} and tr.to_card_id = f.card_id and tr.received_currency = f.cur
            and tr.received_at = f.at and +tr.sent_at <= ${nowMs} ${exclude}
        ) as mid
      from first_tr_at f
      where f.at is not null
    )`)
}

/** Merges earliest domestic tx/transfer rows with domestic credit-card adjustments from the same batch. */
export function resolveDomesticFirstOrders(
  rows: { cardId: string; at: number; src: number; mid: string }[],
  rawAdjustments: { id: string; cardId: string | null; currency: string; adjustedAt: number }[],
  cardMap: Map<string, BalanceCardRow>,
) {
  const best = new Map<string, FirstOrder>()
  const consider = (cardId: string, firstAt: number, firstSrc: number, firstId: string) => {
    const prev = best.get(cardId)
    if (
      !prev ||
      firstAt < prev.firstAt ||
      (firstAt === prev.firstAt &&
        (firstSrc < prev.firstSrc || (firstSrc === prev.firstSrc && firstId < prev.firstId)))
    ) {
      best.set(cardId, { firstAt, firstSrc, firstId })
    }
  }
  for (const r of rows) consider(r.cardId, Number(r.at), Number(r.src), String(r.mid))
  for (const a of rawAdjustments) {
    const owner = a.cardId ? cardMap.get(a.cardId) : undefined
    if (owner?.kind === 'credit' && a.currency === owner.currency) {
      consider(owner.id, Number(a.adjustedAt), 3, a.id)
    }
  }
  return best
}
