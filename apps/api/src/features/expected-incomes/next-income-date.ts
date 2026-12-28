import type { IncomeFrequency } from './income-frequency'

const MS_PER_DAY = 86_400_000

const parseDay = (day: string): [number, number, number] => [
  Number(day.slice(0, 4)),
  Number(day.slice(5, 7)),
  Number(day.slice(8, 10)),
]

/** UTC date from year/month/day, using setUTCFullYear so years 0–99 are not mapped to 1900–1999. */
const utcDate = (year: number, monthIndex: number, day: number) => {
  const date = new Date(0)
  date.setUTCFullYear(year, monthIndex, day)
  return date
}

const formatIsoDay = (date: Date) => date.toISOString().slice(0, 10)

/** A calendar date `months` after `(year, monthIndex, anchorDay)`, clamped to the month's last day. */
const monthDate = (year: number, monthIndex: number, anchorDay: number) => {
  const shifted = utcDate(year, monthIndex, 1)
  const lastDay = utcDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0).getUTCDate()
  shifted.setUTCDate(Math.min(anchorDay, lastDay))
  return formatIsoDay(shifted)
}

/**
 * When the income arrives next: the first occurrence of its frequency on or after `today`. An
 * irregular one arrives when the user says it does.
 */
export const nextIncomeDate = (frequency: IncomeFrequency, anchor: string, today: string): string => {
  if (frequency === 'irregular') return anchor < today ? today : anchor
  if (anchor >= today) return anchor
  const [ay, am, ad] = parseDay(anchor)
  const [ty, tm, td] = parseDay(today)
  const step = frequency === 'weekly' ? 7 : frequency === 'biweekly' ? 14 : 0
  if (step > 0) {
    const start = utcDate(ay, am - 1, ad)
    const diffDays = Math.round((utcDate(ty, tm - 1, td).getTime() - start.getTime()) / MS_PER_DAY)
    start.setUTCDate(start.getUTCDate() + Math.ceil(diffDays / step) * step)
    return formatIsoDay(start)
  }
  // Derive the day from the anchor so a payday on the 31st does not drift after February.
  const months = (ty - ay) * 12 + (tm - am)
  const candidate = monthDate(ay, am - 1 + months, ad)
  return candidate >= today ? candidate : monthDate(ay, am + months, ad)
}

/**
 * Every occurrence of the income between two calendar dates, both included. An irregular income has
 * no rhythm to walk, so it is included only if its original date falls in the range.
 */
export const incomeDatesIn = (frequency: IncomeFrequency, anchor: string, from: string, to: string): string[] => {
  if (frequency === 'irregular') return from <= anchor && anchor <= to ? [anchor] : []
  if (from > to) return []
  const [ay, am, ad] = parseDay(anchor)
  const days: string[] = []
  const step = frequency === 'weekly' ? 7 : frequency === 'biweekly' ? 14 : 0
  if (step > 0) {
    const first = nextIncomeDate(frequency, anchor, from)
    if (first > to) return []
    const [fy, fm, fd] = parseDay(first)
    const cursor = utcDate(fy, fm - 1, fd)
    for (let day = first; day <= to; ) {
      days.push(day)
      cursor.setUTCDate(cursor.getUTCDate() + step)
      day = formatIsoDay(cursor)
    }
    return days
  }
  const [fy, fm] = parseDay(from)
  let months = anchor >= from ? 0 : (fy - ay) * 12 + (fm - am)
  let day = monthDate(ay, am - 1 + months, ad)
  if (day < from) day = monthDate(ay, am - 1 + ++months, ad)
  while (day <= to) {
    days.push(day)
    day = monthDate(ay, am - 1 + ++months, ad)
  }
  return days
}
