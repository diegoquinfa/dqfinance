import { desc, eq, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { fromCents } from '../../shared/money'
import type { Locale } from '../../shared/locale'
import { card } from '../accounts/account.schema'
import { cardProduct, movementAmount, movementCurrency } from './card-currency'
import { category } from '../categories/category.schema'
import { categoryName } from '../categories/system-categories'
import { requireSettings } from '../settings/get-settings'
import { transactionFilters } from './list-transactions'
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
