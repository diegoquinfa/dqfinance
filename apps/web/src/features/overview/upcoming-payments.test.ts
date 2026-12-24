import assert from 'node:assert/strict'
import { test } from 'node:test'
import { upcomingPayments } from './upcoming-payments.ts'

const bill = (id: string, nextDueOn: string) => ({ id, name: id, nextDueOn, amount: 10, currency: 'COP' })
const card = (id: string, dueOn: string, remaining: number) => ({ id, name: id, currency: 'COP', statement: { dueOn, remaining } })
const ids = (bills: ReturnType<typeof bill>[], cards: Parameters<typeof upcomingPayments>[1] = []) =>
  upcomingPayments(bills, cards, '2026-12-24', '2027-01-23').map((payment) => payment.id)

test('bills due today or earlier, or past the window, stay out', () => {
  assert.deepEqual(ids([bill('late', '2027-01-24'), bill('edge', '2027-01-23'), bill('today', '2026-12-24'), bill('next', '2026-12-25')]), ['next', 'edge'])
})

test('statements mix in by date: an overdue one leads, a paid or missing one is out', () => {
  const cards = [
    card('overdue', '2026-12-20', 5),
    card('soon', '2026-12-28', 5),
    card('paid', '2026-12-28', 0),
    { id: 'none', name: 'none', currency: 'COP', statement: null },
  ]
  assert.deepEqual(ids([bill('rent', '2027-01-01'), bill('gym', '2026-12-26')], cards), ['overdue', 'gym', 'soon', 'rent'])
})

test('only the five soonest', () => {
  const days = ['31', '30', '29', '28', '27', '26'].map((day) => bill(day, `2026-12-${day}`))
  assert.deepEqual(ids(days), ['26', '27', '28', '29', '30'])
})
