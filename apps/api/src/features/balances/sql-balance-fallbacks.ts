import { sql } from 'drizzle-orm'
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

/**
 * Replays only foreign-currency credit-card pairs that carry a balance adjustment (exact BigInt
 * basis scaling), fetching all pairs in a constant 2-query batch via `json_each`.
 */
export async function replayAdjustedForeignPairs(
  db: Db,
  userId: string,
  pairs: { cardId: string; currency: string; rows: BalanceAdjustmentRow[] }[],
  cardMap: Map<string, BalanceCardRow>,
  now: Date,
  excludeTransferId?: string,
) {
  const nowMs = now.getTime()
  const exclude = excludeTransferId ? sql`and tr.id != ${excludeTransferId}` : sql``
  const pairsJson = JSON.stringify(pairs.map(({ cardId, currency }) => ({ cardId, currency })))

  const txQuery = db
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
      from json_each(${pairsJson}) j
      cross join "transaction" t
        on t.user_id = ${userId}
        and t.card_id = json_extract(j.value, '$.cardId')
        and t.currency = json_extract(j.value, '$.currency')
        and t.occurred_at <= ${nowMs}
    )`)

  const trQuery = db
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
      from json_each(${pairsJson}) j
      cross join transfer tr
        on tr.user_id = ${userId}
        and tr.to_card_id = json_extract(j.value, '$.cardId')
        and tr.received_currency = json_extract(j.value, '$.currency')
        and tr.received_at is not null
        and tr.received_at <= ${nowMs}
        and tr.sent_at <= ${nowMs} ${exclude}
    )`)

  const [rawTxs, rawTrs] = await db.batch([txQuery, trQuery])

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

/** Loads the earliest movement timestamp for each credit card's own-currency debt (used to order multi-currency `debts`). */
export async function loadDomesticFirstOrders(
  db: Db,
  userId: string,
  nowMs: number,
  excludeTransferId?: string,
) {
  const exclude = excludeTransferId ? sql`and tr.id != ${excludeTransferId}` : sql``
  const rows = await db.all<{ cardId: string; at: number; src: number; mid: string }>(sql`
    with dom_moves as (
      select t.card_id, t.occurred_at as at, 0 as src, t.id as mid
      from card c
      inner join product p on p.id = c.product_id
      cross join "transaction" t on t.card_id = c.id and t.user_id = ${userId} and t.currency = p.currency and t.occurred_at <= ${nowMs}
      where c.user_id = ${userId} and c.kind = 'credit'
      union all
      select tr.to_card_id, tr.received_at, 2, tr.id
      from card c
      inner join product p on p.id = c.product_id
      cross join transfer tr on tr.to_card_id = c.id and tr.user_id = ${userId} and tr.received_currency = p.currency
        and tr.sent_at <= ${nowMs} and tr.received_at is not null and tr.received_at <= ${nowMs} ${exclude}
      where c.user_id = ${userId} and c.kind = 'credit'
      union all
      select ba.card_id, ba.adjusted_at, 3, ba.id
      from card c
      inner join product p on p.id = c.product_id
      cross join balance_adjustment ba on ba.card_id = c.id and ba.user_id = ${userId} and ba.currency = p.currency and ba.adjusted_at <= ${nowMs}
      where c.user_id = ${userId} and c.kind = 'credit'
    ),
    ranked as (
      select card_id as cardId, at, src, mid,
        row_number() over (partition by card_id order by at asc, src asc, mid asc) as rn
      from dom_moves
    )
    select cardId, at, src, mid from ranked where rn = 1
  `)
  return new Map<string, FirstOrder>(
    rows.map((r) => [r.cardId, { firstAt: Number(r.at), firstSrc: Number(r.src), firstId: String(r.mid) }]),
  )
}
