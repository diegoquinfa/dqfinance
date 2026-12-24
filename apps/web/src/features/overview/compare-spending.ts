import { periodRange, type Period } from '../../shared/periods.ts'
import { shiftDay } from '../calendar/calendar-month.ts'

const DAY_MS = 86_400_000

/**
 * What a period compares with: the previous one, whole when the period is over. A period still
 * running compares with the same number of days, so half a month never reads as "spent less".
 */
export function comparisonRange(period: Period, offset: number, today: string) {
  const now = new Date(`${today}T12:00`)
  const previous = periodRange(period, offset - 1, now)
  if (offset < 0) return previous
  const elapsed = Math.round((Date.parse(today) - Date.parse(periodRange(period, 0, now).from)) / DAY_MS) + 1
  const to = shiftDay(previous.from, elapsed)
  return { from: previous.from, to: to < previous.to ? to : previous.to }
}

type Row = { categoryId: string; name: string; amount: number }
const cents = (amount: number) => Math.round(amount * 100)

/** How much more (or less) was spent, and the category that grew the most. Null when there is nothing before. */
export function compareSpending(current: Row[], previous: Row[]) {
  if (previous.length === 0) return null
  const before = new Map(previous.map((row) => [row.categoryId, cents(row.amount)]))
  const total = (rows: Row[]) => rows.reduce((sum, row) => sum + cents(row.amount), 0)
  let riser: { name: string; amount: number } | null = null
  for (const row of current) {
    const growth = (cents(row.amount) - (before.get(row.categoryId) ?? 0)) / 100
    if (growth > (riser?.amount ?? 0)) riser = { name: row.name, amount: growth }
  }
  return { difference: (total(current) - total(previous)) / 100, riser }
}
