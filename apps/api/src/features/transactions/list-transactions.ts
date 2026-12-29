import { and, desc, eq, or, sql } from 'drizzle-orm'
import { alias, unionAll } from 'drizzle-orm/sqlite-core'
import { z } from 'zod'
import type { Db } from '../../db'
import { isoDate } from '../../shared/dates'
import type { Locale } from '../../shared/locale'
import { fromCents } from '../../shared/money'
import { bank, bankAccount, card, cashWallet, product } from '../accounts/account.schema'
import { cardProduct } from './card-currency'
import { SOURCE_TYPES, sourceRefOf } from '../accounts/source'
import { SYSTEM_CATEGORY_KEYS, category } from '../categories/category.schema'
import { categoryName } from '../categories/system-categories'
import { counterparty } from '../counterparties/counterparty.schema'
import { requireSettings } from '../settings/get-settings'
import { dayFilter } from './day-filter'
import { searchFilter, searchPattern } from './search-filter'
import { searchTerms } from './search-terms'
import { TRANSACTION_TYPES, transaction } from './transaction.schema'

const utf8 = new TextEncoder()

/** The words to look for in a movement. */
export const searchQuery = z
  .string()
  .trim()
  .max(200)
  .superRefine((query, ctx) => {
    const terms = searchTerms(query)
    // Each term repeats the localized category CASE (13 binds per term across all fields).
    if (terms.length > 6) {
      ctx.addIssue({ code: 'custom', message: 'Search supports at most 6 terms' })
    }
    if (terms.some((term) => utf8.encode(searchPattern(term)).byteLength > 50)) {
      ctx.addIssue({ code: 'custom', message: 'Each search term must fit in a 50-byte LIKE pattern' })
    }
  })
  .describe('Words to look for in the title, the description and the category; every word must appear')

export const listTransactionsInput = z.object({
  type: z.enum(TRANSACTION_TYPES).optional(),
  sourceType: z.enum(SOURCE_TYPES).optional().describe('Filter by source; use with sourceId'),
  sourceId: z.string().optional(),
  categoryId: z.string().optional(),
  counterpartyId: z.string().optional(),
  from: isoDate.optional().describe('Inclusive start date, YYYY-MM-DD (user timezone)'),
  to: isoDate.optional().describe('Exclusive end date, YYYY-MM-DD (user timezone)'),
  q: searchQuery.optional(),
  limit: z.number().int().min(1).max(200).optional().describe('Defaults to 50'),
})

// The bank behind a source: the product's own bank account, and the one of a card's product.
const sourceAccount = alias(bankAccount, 'source_account')
const sourceBank = alias(bank, 'source_bank')
const cardAccount = alias(bankAccount, 'card_account')
const cardBank = alias(bank, 'card_bank')

// A system category stores no name, so the search reads the name the list shows: its translation.
const searchableCategoryName = (locale: Locale) => {
  const systemNames = sql.join(
    SYSTEM_CATEGORY_KEYS.map((key) => sql`when ${key} then ${categoryName({ name: null, systemKey: key }, locale)}`),
    sql` `,
  )
  return sql`coalesce(${category.name}, case ${category.systemKey} ${systemNames} end)`
}

/** Non-source, non-search predicates shared by movement list and summary rewrites. */
export function coreTransactionFilters(
  userId: string,
  input: Pick<z.infer<typeof listTransactionsInput>, 'type' | 'categoryId' | 'counterpartyId' | 'from' | 'to'>,
  timeZone = 'UTC',
) {
  return and(
    eq(transaction.userId, userId),
    input.type ? eq(transaction.type, input.type) : undefined,
    input.categoryId ? eq(transaction.categoryId, input.categoryId) : undefined,
    input.counterpartyId ? eq(transaction.counterpartyId, input.counterpartyId) : undefined,
    dayFilter(transaction.occurredAt, timeZone, input.from, input.to),
  )
}

/** Source predicate for non-product filters (`card` / `cash_wallet`). */
export function singleSourceFilter(input: Pick<z.infer<typeof listTransactionsInput>, 'sourceType' | 'sourceId'>) {
  if (!input.sourceType || !input.sourceId || input.sourceType === 'product') return undefined
  return eq(input.sourceType === 'card' ? transaction.cardId : transaction.cashWalletId, input.sourceId)
}

/**
 * Disjoint indexed source branches for a product and its debit cards, used when `sourceType === 'product'`.
 * Avoids `OR (card.product_id = ? AND card.kind = 'debit')`, which forces a scan of all user rows.
 */
export function productSourceCondition(userId: string, sourceId: string) {
  return {
    direct: eq(transaction.productId, sourceId),
    debit: and(eq(card.productId, sourceId), eq(card.kind, 'debit'), eq(card.userId, userId)),
  }
}

/**
 * The WHERE of a movement query. The query must left-join `card` on `transaction.cardId`.
 * The days are the user's: `timeZone` turns them into instants. It defaults to UTC, the calendar's own way.
 * The search reads the category name as shown, so it needs the locale; without one only a stored name
 * matches, which is all the callers that never search need.
 */
export function transactionFilters(
  userId: string,
  input: Omit<z.infer<typeof listTransactionsInput>, 'limit'>,
  timeZone = 'UTC',
  locale?: Locale,
) {
  const bySource =
    input.sourceType && input.sourceId
      ? input.sourceType === 'product'
        ? // A product's movements include its debit cards' (credit card charges are card debt).
          or(eq(transaction.productId, input.sourceId), and(eq(card.productId, input.sourceId), eq(card.kind, 'debit')))
        : singleSourceFilter(input)
      : undefined

  return and(
    coreTransactionFilters(userId, input, timeZone),
    bySource,
    searchFilter(searchTerms(input.q ?? ''), {
      title: transaction.title,
      description: transaction.description,
      category: locale ? searchableCategoryName(locale) : category.name,
    }),
  )
}

export async function listTransactions(db: Db, userId: string, locale: Locale, input: z.infer<typeof listTransactionsInput>) {
  const { timezone } = await requireSettings(db, userId)
  const limit = input.limit ?? 50
  const baseSelect = {
    transaction,
    productName: product.name,
    walletName: cashWallet.name,
    cardName: card.name,
    categoryName: category.name,
    categorySystemKey: category.systemKey,
    counterpartyName: counterparty.name,
    counterpartyKind: counterparty.kind,
    cardCurrency: cardProduct.currency,
    sourceBankName: sourceBank.name,
    sourceLast4: sourceAccount.last4,
    cardBankName: cardBank.name,
    cardLast4: card.last4,
  }

  let rows
  if (input.sourceType === 'product' && input.sourceId) {
    const terms = searchTerms(input.q ?? '')
    const { direct, debit } = productSourceCondition(userId, input.sourceId)
    const dateRange = dayFilter(transaction.occurredAt, timezone, input.from, input.to)
    // When searching, keep only source + user + date range inside each branch so searchFilter binds once
    // and worst-case 6-term queries stay below D1's 100-variable limit.
    const branchFilters =
      terms.length > 0 ? and(eq(transaction.userId, userId), dateRange) : coreTransactionFilters(userId, input, timezone)

    const directBranch =
      terms.length > 0
        ? db.select({ txId: transaction.id }).from(transaction).where(and(direct, branchFilters))
        : db
            .select({ txId: transaction.id })
            .from(transaction)
            .where(and(direct, branchFilters))
            .orderBy(desc(transaction.occurredAt), desc(transaction.id))
            .limit(limit)

    const debitBranch =
      terms.length > 0
        ? db
            .select({ txId: transaction.id })
            .from(card)
            .innerJoin(transaction, and(eq(transaction.cardId, card.id), eq(transaction.userId, userId)))
            .where(and(debit, dateRange))
        : db
            .select({ txId: transaction.id })
            .from(card)
            .innerJoin(transaction, and(eq(transaction.cardId, card.id), eq(transaction.userId, userId)))
            .where(and(debit, branchFilters))
            .orderBy(desc(transaction.occurredAt), desc(transaction.id))
            .limit(limit)

    // SQLite requires wrapping ordered/limited UNION ALL arms in subqueries.
    const matched = db.$with('matched_tx').as(
      unionAll(
        db.select({ txId: sql<string>`"direct_tx"."id"`.as('tx_id') }).from(directBranch.as('direct_tx')),
        db.select({ txId: sql<string>`"debit_tx"."id"`.as('tx_id') }).from(debitBranch.as('debit_tx')),
      ),
    )

    const outerWhere =
      terms.length > 0
        ? and(
            coreTransactionFilters(userId, input, timezone),
            searchFilter(terms, {
              title: transaction.title,
              description: transaction.description,
              category: searchableCategoryName(locale),
            }),
          )
        : eq(transaction.userId, userId)

    rows = await db
      .with(matched)
      .select(baseSelect)
      .from(matched)
      .innerJoin(transaction, sql`${transaction.id} = "matched_tx"."tx_id"`)
      .leftJoin(product, eq(product.id, transaction.productId))
      .leftJoin(cashWallet, eq(cashWallet.id, transaction.cashWalletId))
      .leftJoin(card, eq(card.id, transaction.cardId))
      .leftJoin(cardProduct, eq(cardProduct.id, card.productId))
      .innerJoin(category, eq(category.id, transaction.categoryId))
      .leftJoin(counterparty, eq(counterparty.id, transaction.counterpartyId))
      .leftJoin(sourceAccount, eq(sourceAccount.id, product.bankAccountId))
      .leftJoin(sourceBank, eq(sourceBank.id, sourceAccount.bankId))
      .leftJoin(cardAccount, eq(cardAccount.id, cardProduct.bankAccountId))
      .leftJoin(cardBank, eq(cardBank.id, cardAccount.bankId))
      .where(outerWhere)
      .orderBy(desc(transaction.occurredAt), desc(transaction.id))
      .limit(limit)
  } else {
    rows = await db
      .select(baseSelect)
      .from(transaction)
      .leftJoin(product, eq(product.id, transaction.productId))
      .leftJoin(cashWallet, eq(cashWallet.id, transaction.cashWalletId))
      .leftJoin(card, eq(card.id, transaction.cardId))
      .leftJoin(cardProduct, eq(cardProduct.id, card.productId))
      .innerJoin(category, eq(category.id, transaction.categoryId))
      .leftJoin(counterparty, eq(counterparty.id, transaction.counterpartyId))
      .leftJoin(sourceAccount, eq(sourceAccount.id, product.bankAccountId))
      .leftJoin(sourceBank, eq(sourceBank.id, sourceAccount.bankId))
      .leftJoin(cardAccount, eq(cardAccount.id, cardProduct.bankAccountId))
      .leftJoin(cardBank, eq(cardBank.id, cardAccount.bankId))
      .where(transactionFilters(userId, input, timezone, locale))
      .orderBy(desc(transaction.occurredAt), desc(transaction.id))
      .limit(limit)
  }

  return rows.map(({ transaction: t, ...joined }) => ({
    id: t.id,
    type: t.type,
    amount: fromCents(t.amountCents),
    currency: t.currency,
    primaryAmount: t.primaryAmountCents === null ? null : fromCents(t.primaryAmountCents),
    // The card's own currency; the charge currency is `currency`.
    primaryCurrency: t.primaryAmountCents === null ? null : (joined.cardCurrency ?? t.currency),
    source: {
      ...sourceRefOf(t),
      name: joined.productName ?? joined.walletName ?? joined.cardName ?? '',
      // The bank the money moved in: null for a cash wallet, which has none.
      bankName: t.productId ? joined.sourceBankName : t.cardId ? joined.cardBankName : null,
      last4: t.productId ? joined.sourceLast4 : t.cardId ? joined.cardLast4 : null,
    },
    category: {
      id: t.categoryId,
      name: categoryName({ name: joined.categoryName, systemKey: joined.categorySystemKey }, locale),
      system: joined.categorySystemKey !== null,
    },
    counterparty: t.counterpartyId
      ? { id: t.counterpartyId, name: joined.counterpartyName!, kind: joined.counterpartyKind! }
      : null,
    title: t.title,
    description: t.description,
    installmentMonths: t.installmentMonths,
    transferId: t.transferId,
    recurringExpenseId: t.recurringExpenseId,
    occurredAt: t.occurredAt.toISOString(),
  }))
}

export type TransactionListItem = Awaited<ReturnType<typeof listTransactions>>[number]
