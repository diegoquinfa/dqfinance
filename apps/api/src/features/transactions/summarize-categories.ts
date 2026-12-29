import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { unionAll } from 'drizzle-orm/sqlite-core'
import type { Db } from '../../db'
import { fromCents } from '../../shared/money'
import type { Locale } from '../../shared/locale'
import { card } from '../accounts/account.schema'
import { cardProduct, movementAmount, movementCurrency } from './card-currency'
import { category } from '../categories/category.schema'
import { categoryName } from '../categories/system-categories'
import { requireSettings } from '../settings/get-settings'
import {
  coreTransactionFilters,
  productSourceCondition,
  singleSourceFilter,
  transactionFilters,
} from './list-transactions'
import { searchTerms } from './search-terms'
import type { summarizeTransactionsInput } from './summarize-transactions'
import { transaction } from './transaction.schema'

/**
 * Where the money went: the expenses of a period per category and currency, biggest first. Same
 * filters and currency rule as `summarizeTransactions`, so the rows add up to its expense total.
 */
export async function summarizeCategories(
  db: Db,
  userId: string,
  locale: Locale,
  input: typeof summarizeTransactionsInput._output,
) {
  const { timezone } = await requireSettings(db, userId)
  const hasSearch = searchTerms(input.q ?? '').length > 0

  if (hasSearch) {
    const cents = sql<number>`sum(${movementAmount})`
    const rows = await db
      .select({ category, currency: movementCurrency, cents })
      .from(transaction)
      .leftJoin(card, eq(card.id, transaction.cardId))
      .leftJoin(cardProduct, eq(cardProduct.id, card.productId))
      .innerJoin(category, eq(category.id, transaction.categoryId))
      .where(transactionFilters(userId, { ...input, type: 'expense' }, timezone, locale))
      .groupBy(category.id, movementCurrency)
      .orderBy(desc(cents))

    return rows.map((row) => ({
      categoryId: row.category.id,
      name: categoryName(row.category, locale),
      icon: row.category.icon,
      color: row.category.color,
      currency: row.currency,
      amount: fromCents(Number(row.cents)),
    }))
  }

  const coreFilters = coreTransactionFilters(userId, { ...input, type: 'expense' }, timezone)
  const foreignCurrency = sql<string>`coalesce(${cardProduct.currency}, ${transaction.currency})`
  const combined =
    input.sourceType === 'product' && input.sourceId
      ? (() => {
          const { direct, debit } = productSourceCondition(userId, input.sourceId)
          return unionAll(
            db
              .select({
                categoryId: transaction.categoryId,
                currency: transaction.currency,
                cents: sql<number>`sum(${movementAmount})`.as('cents'),
              })
              .from(transaction)
              .where(and(direct, coreFilters))
              .groupBy(transaction.categoryId, transaction.currency),
            db
              .select({
                categoryId: transaction.categoryId,
                currency: movementCurrency.as('currency'),
                cents: sql<number>`sum(${movementAmount})`.as('cents'),
              })
              .from(card)
              .innerJoin(transaction, and(eq(transaction.cardId, card.id), eq(transaction.userId, userId)))
              .leftJoin(cardProduct, eq(cardProduct.id, card.productId))
              .where(and(debit, coreFilters))
              .groupBy(transaction.categoryId, movementCurrency),
          )
        })()
      : (() => {
          const sharedWhere = and(coreFilters, singleSourceFilter(input))
          // Split domestic (no card/category join, covering index) from foreign card legs.
          return unionAll(
            db
              .select({
                categoryId: transaction.categoryId,
                currency: transaction.currency,
                cents: sql<number>`sum(${transaction.amountCents})`.as('cents'),
              })
              .from(transaction)
              .where(and(sharedWhere, isNull(transaction.primaryAmountCents)))
              .groupBy(transaction.categoryId, transaction.currency),
            db
              .select({
                categoryId: transaction.categoryId,
                currency: foreignCurrency.as('currency'),
                cents: sql<number>`sum(${transaction.primaryAmountCents})`.as('cents'),
              })
              .from(transaction)
              .leftJoin(card, eq(card.id, transaction.cardId))
              .leftJoin(cardProduct, eq(cardProduct.id, card.productId))
              .where(and(sharedWhere, isNotNull(transaction.primaryAmountCents)))
              .groupBy(transaction.categoryId, foreignCurrency),
          )
        })()

  const part = combined.as('cat_part')
  const grouped = db
    .select({
      categoryId: part.categoryId,
      currency: part.currency,
      cents: sql<number>`sum(${part.cents})`.as('cents'),
    })
    .from(part)
    .groupBy(part.categoryId, part.currency)
    .as('cat_totals')

  // Join category only on the grouped rows (tens of rows instead of tens of thousands).
  const rows = await db
    .select({ category, currency: grouped.currency, cents: grouped.cents })
    .from(grouped)
    .innerJoin(category, eq(category.id, grouped.categoryId))
    .orderBy(desc(grouped.cents))

  return rows.map((row) => ({
    categoryId: row.category.id,
    name: categoryName(row.category, locale),
    icon: row.category.icon,
    color: row.category.color,
    currency: row.currency,
    amount: fromCents(Number(row.cents)),
  }))
}
