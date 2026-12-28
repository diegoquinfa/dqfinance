import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { unionAll } from 'drizzle-orm/sqlite-core'
import type { Db } from '../../db'
import { fromCents } from '../../shared/money'
import type { Locale } from '../../shared/locale'
import { card } from '../accounts/account.schema'
import { cardProduct, movementAmount, movementCurrency } from './card-currency'
import { category } from '../categories/category.schema'
import { requireSettings } from '../settings/get-settings'
import {
  coreTransactionFilters,
  listTransactionsInput,
  productSourceCondition,
  singleSourceFilter,
  transactionFilters,
} from './list-transactions'
import { searchTerms } from './search-terms'
import { transaction } from './transaction.schema'

export const summarizeTransactionsInput = listTransactionsInput.omit({ limit: true })

/**
 * Income and expense totals per currency for the same filters as the list, summed in SQL so no
 * page limit cuts them short. A foreign card charge counts in the card's currency, like its debt.
 */
export async function summarizeTransactions(
  db: Db,
  userId: string,
  locale: Locale,
  input: typeof summarizeTransactionsInput._output,
) {
  const { timezone } = await requireSettings(db, userId)
  const hasSearch = searchTerms(input.q ?? '').length > 0

  if (hasSearch) {
    // Keep a single query when searching so searchFilter is bound only once (D1 100-variable limit).
    const rows = await db
      .select({
        type: transaction.type,
        currency: movementCurrency,
        cents: sql<number>`sum(${movementAmount})`,
      })
      .from(transaction)
      .leftJoin(card, eq(card.id, transaction.cardId))
      .leftJoin(cardProduct, eq(cardProduct.id, card.productId))
      .leftJoin(category, eq(category.id, transaction.categoryId))
      .where(transactionFilters(userId, input, timezone, locale))
      .groupBy(transaction.type, movementCurrency)

    return rows.map((row) => ({ type: row.type, currency: row.currency, amount: fromCents(Number(row.cents)) }))
  }

  const coreFilters = coreTransactionFilters(userId, input, timezone)
  const foreignCurrency = sql<string>`coalesce(${cardProduct.currency}, ${transaction.currency})`
  const combined =
    input.sourceType === 'product' && input.sourceId
      ? (() => {
          const { direct, debit } = productSourceCondition(userId, input.sourceId)
          return unionAll(
            db
              .select({
                type: transaction.type,
                currency: transaction.currency,
                cents: sql<number>`sum(${movementAmount})`.as('cents'),
              })
              .from(transaction)
              .where(and(direct, coreFilters))
              .groupBy(transaction.type, transaction.currency),
            db
              .select({
                type: transaction.type,
                currency: movementCurrency.as('currency'),
                cents: sql<number>`sum(${movementAmount})`.as('cents'),
              })
              .from(card)
              .innerJoin(transaction, and(eq(transaction.cardId, card.id), eq(transaction.userId, userId)))
              .leftJoin(cardProduct, eq(cardProduct.id, card.productId))
              .where(and(debit, coreFilters))
              .groupBy(transaction.type, movementCurrency),
          )
        })()
      : (() => {
          const sharedWhere = and(coreFilters, singleSourceFilter(input))
          // Split domestic (no card/category join, covering index) from foreign card legs.
          return unionAll(
            db
              .select({
                type: transaction.type,
                currency: transaction.currency,
                cents: sql<number>`sum(${transaction.amountCents})`.as('cents'),
              })
              .from(transaction)
              .where(and(sharedWhere, isNull(transaction.primaryAmountCents)))
              .groupBy(transaction.type, transaction.currency),
            db
              .select({
                type: transaction.type,
                currency: foreignCurrency.as('currency'),
                cents: sql<number>`sum(${transaction.primaryAmountCents})`.as('cents'),
              })
              .from(transaction)
              .leftJoin(card, eq(card.id, transaction.cardId))
              .leftJoin(cardProduct, eq(cardProduct.id, card.productId))
              .where(and(sharedWhere, isNotNull(transaction.primaryAmountCents)))
              .groupBy(transaction.type, foreignCurrency),
          )
        })()

  const part = combined.as('summary_part')
  const rows = await db
    .select({
      type: part.type,
      currency: part.currency,
      cents: sql<number>`sum(${part.cents})`,
    })
    .from(part)
    .groupBy(part.type, part.currency)

  return rows.map((row) => ({ type: row.type, currency: row.currency, amount: fromCents(Number(row.cents)) }))
}
