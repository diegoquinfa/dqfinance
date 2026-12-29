import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computeBalanceSeries, computeBalancesAt, type Ledger } from './compute-balances.ts'

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const BASE = Date.UTC(2026, 0, 1)
const DAY = 86_400_000
const d = (offset: number) => new Date(BASE + offset * DAY)

function buildRandomLedger(seed: number): { ledger: Ledger; dates: Date[] } {
  const rand = mulberry32(seed)
  const products = [
    { id: 'p1', name: 'P1', bankName: 'B', currency: 'COP', annualRateBps: null, yieldPayout: null },
    { id: 'p2', name: 'P2', bankName: 'B', currency: 'COP', annualRateBps: 500, yieldPayout: 'daily' as const },
  ]
  const cashWallets = [{ id: 'w1', name: 'W1', currency: 'COP' }]
  const cards = [
    { id: 'debit-1', name: 'D1', kind: 'debit' as const, productId: 'p1', currency: 'COP', creditLimitCents: null },
    { id: 'credit-1', name: 'C1', kind: 'credit' as const, productId: 'p1', currency: 'COP', creditLimitCents: 10_000_000 },
  ]
  const pickDest = () => {
    const r = rand()
    if (r < 0.35) return { toProductId: 'p1', toCashWalletId: null, toCardId: null, cur: 'COP' }
    if (r < 0.6) return { toProductId: 'p2', toCashWalletId: null, toCardId: null, cur: 'COP' }
    if (r < 0.75) return { toProductId: null, toCashWalletId: 'w1', toCardId: null, cur: 'COP' }
    if (r < 0.87) return { toProductId: null, toCashWalletId: null, toCardId: 'credit-1', cur: 'COP' }
    return { toProductId: null, toCashWalletId: null, toCardId: 'credit-1', cur: 'USD' }
  }
  const pickSource = () => {
    const r = rand()
    if (r < 0.35) return { productId: 'p1', cashWalletId: null, cardId: null, cur: 'COP' }
    if (r < 0.55) return { productId: 'p2', cashWalletId: null, cardId: null, cur: 'COP' }
    if (r < 0.7) return { productId: null, cashWalletId: 'w1', cardId: null, cur: 'COP' }
    if (r < 0.8) return { productId: null, cashWalletId: null, cardId: 'debit-1', cur: 'COP' }
    if (r < 0.9) return { productId: null, cashWalletId: null, cardId: 'credit-1', cur: 'COP' }
    return { productId: null, cashWalletId: null, cardId: 'credit-1', cur: 'USD' }
  }

  const transactions: Ledger['transactions'] = Array.from({ length: 25 }, () => {
    const s = pickSource()
    const foreign = s.cardId === 'credit-1' && s.cur === 'USD'
    const amount = 1 + Math.floor(rand() * 200)
    return {
      type: rand() < 0.3 ? 'income' : 'expense',
      amountCents: amount,
      currency: s.cur,
      primaryAmountCents: foreign ? amount * (35 + Math.floor(rand() * 10)) : null,
      productId: s.productId,
      cashWalletId: s.cashWalletId,
      cardId: s.cardId,
      occurredAt: d(Math.floor(rand() * 30)),
    }
  })

  const transfers: Ledger['transfers'] = Array.from({ length: 15 }, () => {
    const fromP1 = rand() < 0.7
    const dest = pickDest()
    const sentDay = Math.floor(rand() * 30)
    const r = rand()
    // Mix normal, in-transit, same-day, and reversed (receivedAt < sentAt) transfers.
    const receivedAt =
      r < 0.15
        ? null
        : r < 0.55
          ? d(Math.max(0, sentDay - 1 - Math.floor(rand() * 10)))
          : r < 0.75
            ? d(sentDay)
            : d(sentDay + 1 + Math.floor(rand() * 5))
    const amt = 1 + Math.floor(rand() * 150)
    const foreign = dest.toCardId === 'credit-1' && dest.cur === 'USD'
    return {
      fromProductId: fromP1 ? (rand() < 0.5 ? 'p1' : 'p2') : null,
      fromCashWalletId: fromP1 ? null : 'w1',
      toProductId: dest.toProductId,
      toCashWalletId: dest.toCashWalletId,
      toCardId: dest.toCardId,
      sentAmountCents: foreign ? amt * 40 : amt,
      sentCurrency: 'COP',
      receivedAmountCents: amt,
      receivedCurrency: dest.cur,
      costBasisCents: foreign ? amt * 39 : null,
      sentAt: d(sentDay),
      receivedAt,
    }
  })

  const adjustments: Ledger['adjustments'] = Array.from({ length: 8 }, () => {
    const s = pickSource()
    const observed = rand() < 0.65
    return {
      productId: s.productId,
      cashWalletId: s.cashWalletId,
      cardId: s.cardId,
      currency: s.cur,
      observedBalanceCents: observed ? Math.floor(rand() * 1000) - 300 : null,
      deltaCents: Math.floor(rand() * 400) - 200,
      adjustedAt: d(Math.floor(rand() * 30)),
    }
  })

  const dates = Array.from({ length: 32 }, (_, i) => d(i))
  return { ledger: { products, cashWallets, cards, transactions, transfers, adjustments }, dates }
}

test('computeBalanceSeries matches per-date computeBalancesAt across 150 randomized ledgers with reversed transfers', () => {
  for (let seed = 1; seed <= 150; seed++) {
    const { ledger, dates } = buildRandomLedger(seed)
    const actual = computeBalanceSeries(ledger, dates)
    const expected = dates.map((at) => computeBalancesAt({ ...ledger, at }))
    assert.deepStrictEqual(actual, expected, `mismatch on seed ${seed}`)
  }
})

test('reversed transfer boundary: observed adjustment at receivedAt triggers restart, at sentAt does not', () => {
  const base: Ledger = {
    products: [
      { id: 'from', name: 'From', bankName: 'B', currency: 'COP', annualRateBps: null, yieldPayout: null },
      { id: 'to', name: 'To', bankName: 'B', currency: 'COP', annualRateBps: null, yieldPayout: null },
    ],
    cashWallets: [],
    cards: [],
    transactions: [],
    transfers: [
      {
        fromProductId: 'from', fromCashWalletId: null,
        toProductId: 'to', toCashWalletId: null, toCardId: null,
        sentAmountCents: 100, sentCurrency: 'COP',
        receivedAmountCents: 100, receivedCurrency: 'COP',
        costBasisCents: null,
        sentAt: d(10), receivedAt: d(5),
      },
    ],
    adjustments: [
      // At receivedAt (inclusive boundary): receipt runs before adjustment once eligible at d(10).
      { productId: 'to', cashWalletId: null, cardId: null, currency: 'COP', observedBalanceCents: 500, deltaCents: 0, adjustedAt: d(5) },
      // At sentAt: receipt (rank 0) still runs before adjustment (rank 1).
      { productId: 'to', cashWalletId: null, cardId: null, currency: 'COP', observedBalanceCents: 700, deltaCents: 0, adjustedAt: d(10) },
    ],
  }
  const dates = [d(4), d(5), d(9), d(10), d(11)]
  assert.deepStrictEqual(computeBalanceSeries(base, dates), dates.map((at) => computeBalancesAt({ ...base, at })))

  // Only adjustment at receivedAt (d(5)), no adjustment at sentAt (d(10)): final balance must stay 500, not 600.
  const onlyAtReceipt = { ...base, adjustments: [base.adjustments[0]!] }
  const series = computeBalanceSeries(onlyAtReceipt, dates)
  assert.deepStrictEqual(series, dates.map((at) => computeBalancesAt({ ...onlyAtReceipt, at })))
  assert.equal(series[3]!.accounts.find((a) => a.ref.id === 'to')!.balanceCents, 500)
})
