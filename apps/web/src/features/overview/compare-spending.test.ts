import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareSpending, comparisonRange } from './compare-spending.ts'

test('a running period compares with the same number of days of the previous one', () => {
  assert.deepEqual(comparisonRange('month', 0, '2026-12-24'), { from: '2026-11-01', to: '2026-11-25' })
  assert.deepEqual(comparisonRange('week', 0, '2026-12-24'), { from: '2026-12-14', to: '2026-12-18' })
  assert.deepEqual(comparisonRange('year', 0, '2026-01-02'), { from: '2025-01-01', to: '2025-01-03' })
})

test('a longer month never reaches past the end of the shorter one', () => {
  assert.deepEqual(comparisonRange('month', 0, '2026-03-31'), { from: '2026-02-01', to: '2026-03-01' })
})

test('a finished period compares with the whole previous one', () => {
  assert.deepEqual(comparisonRange('month', -1, '2026-12-24'), { from: '2026-10-01', to: '2026-11-01' })
})

const row = (categoryId: string, amount: number) => ({ categoryId, name: categoryId, amount })

test('the difference goes through cents and the riser is the category that grew the most', () => {
  assert.deepEqual(compareSpending([row('food', 30.3), row('home', 100), row('new', 5)], [row('food', 20.2), row('home', 120)]), {
    difference: -4.9,
    riser: { name: 'food', amount: 10.1 },
  })
})

test('no riser when nothing grew, and nothing to say without a previous period', () => {
  assert.deepEqual(compareSpending([row('food', 10)], [row('food', 10)]), { difference: 0, riser: null })
  assert.equal(compareSpending([row('food', 10)], []), null)
})
