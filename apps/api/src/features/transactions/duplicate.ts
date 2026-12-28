import { todayIn } from '../../shared/dates.ts'
import { dayRangeIn, startOfDayIn } from '../../shared/day-range.ts'

/**
 * The rules of a statement import that need no database: the calendar day a movement
 * belongs to, in the user's timezone, and when two movements are the same one.
 */

/** What makes two movements the same one: type, amount, calendar day, and the text that names it. */
export type MovementFingerprint = {
  type: 'income' | 'expense'
  amountCents: number
  occurredAt: Date
  title: string | null
  description: string | null
}

/** The calendar day an instant belongs to, in the user's timezone. */
export const dayOf = (timeZone: string, at: Date) => todayIn(timeZone, at)

/** The instant a statement's calendar day is recorded at, so the day never shifts. */
export const instantOfDay = (timeZone: string, day: string) => startOfDayIn(timeZone, day)

/** The next calendar day; the shift is done in UTC, so no timezone can skip a day. */
const nextDay = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

/** The instants the calendar days of a batch cover, in the user's timezone. */
export const dayWindow = (timeZone: string, instants: Date[]) => {
  let min = dayOf(timeZone, instants[0]!)
  let max = min
  for (let i = 1; i < instants.length; i++) {
    const day = dayOf(timeZone, instants[i]!)
    if (day < min) min = day
    if (day > max) max = day
  }
  const range = dayRangeIn(timeZone, min, nextDay(max))
  return { start: range.start!, end: range.end! }
}

type Bucket = {
  titles: Set<string>
  descriptions: Set<string>
  count: number
  withoutTitle: number
  withoutDescription: number
  withoutBoth: number
}

/** What the import does with a row: skipped as already recorded, or only worth a look. */
export type DuplicateVerdict = { duplicate: boolean; possible: boolean }

/**
 * Flags the rows that are a movement already recorded on the same source, either in the
 * database or earlier in the same batch, and the rows that only look like one. Pure: no
 * D1, so the rule tests on its own.
 */
export function duplicateFlags(
  batch: MovementFingerprint[],
  existing: MovementFingerprint[],
  timeZone: string,
): DuplicateVerdict[] {
  const key = (m: MovementFingerprint) => `${m.type}|${m.amountCents}|${dayOf(timeZone, m.occurredAt)}`
  const byKey = new Map<string, Bucket>()
  const remember = (k: string, row: MovementFingerprint) => {
    let bucket = byKey.get(k)
    if (!bucket) {
      bucket = {
        titles: new Set(),
        descriptions: new Set(),
        count: 0,
        withoutTitle: 0,
        withoutDescription: 0,
        withoutBoth: 0,
      }
      byKey.set(k, bucket)
    }
    if (row.title) bucket.titles.add(row.title)
    else bucket.withoutTitle++
    if (row.description) bucket.descriptions.add(row.description)
    else bucket.withoutDescription++
    if (!row.title && !row.description) bucket.withoutBoth++
    bucket.count++
  }
  for (const row of existing) remember(key(row), row)

  return batch.map((row) => {
    const k = key(row)
    const bucket = byKey.get(k)
    if (!bucket) {
      remember(k, row)
      return { duplicate: false, possible: false }
    }
    const hasTitle = !!row.title
    const hasDescription = !!row.description
    // Same when a title or description that both carry matches.
    const duplicate =
      (hasTitle && bucket.titles.has(row.title!)) || (hasDescription && bucket.descriptions.has(row.description!))
    // When not same, another row is unknown iff it shares neither a title nor a description with this row.
    const possible =
      !duplicate &&
      (hasTitle
        ? hasDescription
          ? bucket.withoutBoth > 0
          : bucket.withoutTitle > 0
        : hasDescription
          ? bucket.withoutDescription > 0
          : bucket.count > 0)
    // A row the import will skip does not become the reason a later identical row is skipped.
    if (!duplicate) remember(k, row)
    return { duplicate, possible }
  })
}
