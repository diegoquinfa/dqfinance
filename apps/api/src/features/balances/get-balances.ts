import { and, eq, lte, ne, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { fromCents } from '../../shared/money'
import { bank, bankAccount, card, cashWallet, product } from '../accounts/account.schema'
import { balanceAdjustment } from '../balance-adjustments/balance-adjustment.schema'
import { transaction } from '../transactions/transaction.schema'
import { transfer } from '../transfers/transfer.schema'
import type { Balances, Ledger } from './compute-balances'
import { estimateYield } from '../accounts/product-yield'
import { getBalancesFromSql } from './sql-balances'

/**
 * Every movement of a user, as the pure balance core reads it. `excludeTransferId` leaves one
 * transfer out, so an edit can read the balances it changed from.
 */
export async function getLedger(db: Db, userId: string, excludeTransferId?: string) {
  const [products, cashWallets, cards, transactions, transfers, adjustments] = await Promise.all([
    db
      .select({
        id: product.id,
        name: product.name,
        bankName: bank.name,
        currency: product.currency,
        annualRateBps: product.annualRateBps,
        yieldPayout: product.yieldPayout,
        // The MCP account list used the tree's creation order, with row order breaking ties.
        bankCreatedAt: bank.createdAt,
        bankRowId: sql<number>`"bank".rowid`,
        accountCreatedAt: bankAccount.createdAt,
        accountRowId: sql<number>`"bank_account".rowid`,
        createdAt: product.createdAt,
        rowId: sql<number>`"product".rowid`,
        inAccountTree: sql<number>`${bank.userId} = ${userId} and ${bankAccount.userId} = ${userId} and ${product.parentProductId} is null`,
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
        createdAt: card.createdAt,
        rowId: sql<number>`"card".rowid`,
      })
      .from(card)
      .innerJoin(product, eq(product.id, card.productId))
      .where(eq(card.userId, userId)),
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
      })
      .from(transaction)
      .where(eq(transaction.userId, userId)),
    db
      .select({
        fromProductId: transfer.fromProductId,
        fromCashWalletId: transfer.fromCashWalletId,
        toProductId: transfer.toProductId,
        toCashWalletId: transfer.toCashWalletId,
        toCardId: transfer.toCardId,
        sentAmountCents: transfer.sentAmountCents,
        sentCurrency: transfer.sentCurrency,
        receivedAmountCents: transfer.receivedAmountCents,
        receivedCurrency: transfer.receivedCurrency,
        costBasisCents: transfer.costBasisCents,
        sentAt: transfer.sentAt,
        receivedAt: transfer.receivedAt,
      })
      .from(transfer)
      .where(and(eq(transfer.userId, userId), excludeTransferId ? ne(transfer.id, excludeTransferId) : undefined)),
    db
      .select({
        productId: balanceAdjustment.productId,
        cashWalletId: balanceAdjustment.cashWalletId,
        cardId: balanceAdjustment.cardId,
        currency: balanceAdjustment.currency,
        observedBalanceCents: balanceAdjustment.observedBalanceCents,
        deltaCents: balanceAdjustment.deltaCents,
        adjustedAt: balanceAdjustment.adjustedAt,
      })
      .from(balanceAdjustment)
      .where(eq(balanceAdjustment.userId, userId)),
  ])
  const ledger = { products, cashWallets, cards, transactions, transfers, adjustments } satisfies Ledger
  return ledger
}

/** Every balance, card debt, and in-transit amount of a user as of `now` (in cents). */
export async function getBalances(db: Db, userId: string, excludeTransferId?: string, now = new Date()): Promise<Balances> {
  const nowMs = now.getTime()
  const adjustments = db
    .select({
      productId: balanceAdjustment.productId,
      cashWalletId: balanceAdjustment.cashWalletId,
      cardId: balanceAdjustment.cardId,
      currency: balanceAdjustment.currency,
      observedBalanceCents: balanceAdjustment.observedBalanceCents,
      deltaCents: balanceAdjustment.deltaCents,
      adjustedAt: balanceAdjustment.adjustedAt,
      rowId: sql<number>`"balance_adjustment".rowid`,
    })
    .from(balanceAdjustment)
    .where(and(eq(balanceAdjustment.userId, userId), lte(balanceAdjustment.adjustedAt, now)))
  const loadForeignTransfers = (cardId: string, currency: string) =>
    db
      .select({
        fromProductId: transfer.fromProductId,
        fromCashWalletId: transfer.fromCashWalletId,
        toProductId: transfer.toProductId,
        toCashWalletId: transfer.toCashWalletId,
        toCardId: transfer.toCardId,
        sentAmountCents: transfer.sentAmountCents,
        sentCurrency: transfer.sentCurrency,
        receivedAmountCents: transfer.receivedAmountCents,
        receivedCurrency: transfer.receivedCurrency,
        costBasisCents: transfer.costBasisCents,
        sentAt: transfer.sentAt,
        receivedAt: transfer.receivedAt,
        rowId: sql<number>`"transfer".rowid`,
      })
      .from(transfer)
      .where(and(
        eq(transfer.userId, userId),
        eq(transfer.toCardId, cardId),
        eq(transfer.receivedCurrency, currency),
        lte(transfer.sentAt, now),
        sql`${transfer.receivedAt} is not null and ${transfer.receivedAt} <= ${nowMs}`,
        excludeTransferId ? ne(transfer.id, excludeTransferId) : undefined,
      ))
  return getBalancesFromSql(db, userId, adjustments, loadForeignTransfers, excludeTransferId, now)
}

/** Decimal amounts for HTTP and MCP responses. */
export const toBalancesView = (balances: Balances) => ({
  accounts: balances.accounts.map(({ balanceCents, annualRateBps, ...account }) => ({
    ...account,
    balance: fromCents(balanceCents),
    annualRateBps,
    // An estimate from the rate, never part of the balance (design D1/D2).
    estimatedYield: toYieldView(estimateYield(balanceCents, annualRateBps)),
  })),
  creditCards: balances.creditCards.map(({ creditLimitCents, totalCents, availableCents, debts, ...card }) => ({
    ...card,
    creditLimit: creditLimitCents === null ? null : fromCents(creditLimitCents),
    total: fromCents(totalCents),
    available: availableCents === null ? null : fromCents(availableCents),
    debts: debts.map((d) => ({
      currency: d.currency,
      amount: fromCents(d.amountCents),
      costBasis: d.costBasisCents === null ? null : fromCents(d.costBasisCents),
    })),
  })),
  inTransit: balances.inTransit.map((t) => ({ currency: t.currency, amount: fromCents(t.amountCents) })),
})

const toYieldView = (estimate: { monthlyCents: number; dailyCents: number } | null) =>
  estimate && { monthly: fromCents(estimate.monthlyCents), daily: fromCents(estimate.dailyCents) }
