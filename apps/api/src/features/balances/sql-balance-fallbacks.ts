import { and, eq, lte, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { transaction } from '../transactions/transaction.schema'
import { computeBalances, type CardDebt, type Ledger } from './compute-balances'

export type DebtSlice = CardDebt & { firstAt: number; firstSrc: number; firstRid: number }
export type FirstOrder = { firstAt: number; firstSrc: number; firstRid: number }
export type ForeignTransferRow = Ledger['transfers'][number] & { rowId: number }
export type LoadForeignTransfers = (cardId: string, currency: string) => Promise<ForeignTransferRow[]>

export type BalanceCardRow = {
  id: string
  name: string
  kind: 'debit' | 'credit'
  productId: string
  currency: string
  creditLimitCents: number | null
}

export type BalanceAdjustmentRow = {
  productId: string | null
  cashWalletId: string | null
  cardId: string | null
  currency: string
  observedBalanceCents: number | null
  deltaCents: number
  adjustedAt: Date
  rowId: number
}

/** Replays only foreign-currency credit-card pairs that carry a balance adjustment (exact BigInt basis scaling). */
export async function replayAdjustedForeignPairs(
  db: Db,
  userId: string,
  pairs: { cardId: string; currency: string; rows: BalanceAdjustmentRow[] }[],
  cardMap: Map<string, BalanceCardRow>,
  now: Date,
  loadForeignTransfers: LoadForeignTransfers,
) {
  return Promise.all(
    pairs.map(async ({ cardId, currency, rows }) => {
      const owner = cardMap.get(cardId)!
      const [txs, trs] = await Promise.all([
        db
          .select({
            type: transaction.type,
            amountCents: transaction.amountCents,
            currency: transaction.currency,
            primaryAmountCents: transaction.primaryAmountCents,
            productId: transaction.productId,
            cashWalletId: transaction.cashWalletId,
            cardId: transaction.cardId,
            occurredAt: transaction.occurredAt,
            rowId: sql<number>`"transaction".rowid`,
          })
          .from(transaction)
          .where(and(eq(transaction.userId, userId), eq(transaction.cardId, cardId), eq(transaction.currency, currency), lte(transaction.occurredAt, now))),
        loadForeignTransfers(cardId, currency),
      ])
      const slice: Ledger = { products: [], cashWallets: [], cards: [owner], transactions: txs, transfers: trs, adjustments: rows }
      const debt = computeBalances(slice).creditCards[0]?.debts[0]
      if (!debt) return null
      let first: FirstOrder = { firstAt: Infinity, firstSrc: 9, firstRid: Infinity }
      const consider = (at: number, src: number, rid: number) => {
        if (at < first.firstAt || (at === first.firstAt && (src < first.firstSrc || (src === first.firstSrc && rid < first.firstRid)))) {
          first = { firstAt: at, firstSrc: src, firstRid: rid }
        }
      }
      for (const t of txs) consider(t.occurredAt.getTime(), 0, t.rowId)
      for (const tr of trs) consider(tr.receivedAt!.getTime(), 1, tr.rowId)
      for (const a of rows) consider(a.adjustedAt.getTime(), 2, a.rowId)
      return { cardId, debt: { ...debt, ...first } satisfies DebtSlice }
    }),
  )
}

/** Loads the earliest movement timestamp for each credit card's own-currency debt (used to order multi-currency `debts`). */
export async function loadDomesticFirstOrders(
  db: Db,
  userId: string,
  nowMs: number,
  excludeTransferId?: string,
) {
  const exclude = excludeTransferId ? sql`and tr.id != ${excludeTransferId}` : sql``
  const rows = await db.all<{ cardId: string; at: number; src: number; rid: number }>(sql`
    with dom_moves as (
      select t.card_id, t.occurred_at as at, 0 as src, t.rowid as rid
      from card c
      inner join product p on p.id = c.product_id
      cross join "transaction" t on t.card_id = c.id and t.user_id = ${userId} and t.currency = p.currency and t.occurred_at <= ${nowMs}
      where c.user_id = ${userId} and c.kind = 'credit'
      union all
      select tr.to_card_id, tr.received_at, 1, tr.rowid
      from card c
      inner join product p on p.id = c.product_id
      cross join transfer tr on tr.to_card_id = c.id and tr.user_id = ${userId} and tr.received_currency = p.currency
        and tr.sent_at <= ${nowMs} and tr.received_at is not null and tr.received_at <= ${nowMs} ${exclude}
      where c.user_id = ${userId} and c.kind = 'credit'
      union all
      select ba.card_id, ba.adjusted_at, 2, ba.rowid
      from card c
      inner join product p on p.id = c.product_id
      cross join balance_adjustment ba on ba.card_id = c.id and ba.user_id = ${userId} and ba.currency = p.currency and ba.adjusted_at <= ${nowMs}
      where c.user_id = ${userId} and c.kind = 'credit'
    ),
    ranked as (
      select card_id as cardId, at, src, rid,
        row_number() over (partition by card_id order by at asc, src asc, rid asc) as rn
      from dom_moves
    )
    select cardId, at, src, rid from ranked where rn = 1
  `)
  return new Map<string, FirstOrder>(
    rows.map((r) => [r.cardId, { firstAt: Number(r.at), firstSrc: Number(r.src), firstRid: Number(r.rid) }]),
  )
}
