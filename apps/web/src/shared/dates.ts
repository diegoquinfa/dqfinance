import { currentLocale, type Locale } from './i18n.ts'
import { dayIn, noonIn } from './zoned-day.ts'
import { userTimeZone as zone } from './time-zone.ts'

export { setUserTimeZone } from './time-zone.ts'

const dateFormats = new Map<string, Intl.DateTimeFormat>()
const dateOptions = { day: 'numeric', month: 'short', year: 'numeric' } as const
const shortOptions = { day: 'numeric', month: 'short' } as const
let localTimeZone: string | undefined

function dateFormat(
  locale: Locale,
  options: typeof dateOptions | typeof shortOptions = dateOptions,
  timeZone = zone(),
) {
  // Resolve once: calling Intl.DateTimeFormat().resolvedOptions() on every format is slower than uncached creation.
  const effectiveZone = timeZone ?? (localTimeZone ??= Intl.DateTimeFormat().resolvedOptions().timeZone)
  const key = `${locale}:${effectiveZone}:${'year' in options}`
  let format = dateFormats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { ...options, timeZone: effectiveZone })
    dateFormats.set(key, format)
  }
  return format
}

/** The calendar day an instant falls on, in the user's timezone. */
const dayOf = (at: Date) => {
  const timeZone = zone()
  return timeZone ? dayIn(timeZone, at) : at.toLocaleDateString('sv')
}

/** Today's calendar date as YYYY-MM-DD, for date inputs. */
export const today = () => dayOf(new Date())

/** Today at device-local noon: its local getters read the user's calendar day, for the period helpers. */
export const todayDate = () => new Date(`${today()}T12:00`)

/** Noon keeps the chosen calendar day in any UTC offset. */
export const dayToIso = (day: string) => {
  const timeZone = zone()
  return timeZone ? noonIn(timeZone, day) : new Date(`${day}T12:00`).toISOString()
}

/** New movements dated today should count immediately, even before local noon. */
export const movementDayToIso = (day: string) => {
  const now = new Date()
  return day === dayOf(now) ? now.toISOString() : dayToIso(day)
}

export const formatDate = (iso: string, locale: Locale = currentLocale()) => dateFormat(locale).format(new Date(iso))

export const formatDay = (day: string, locale: Locale = currentLocale()) =>
  dateFormat(locale, dateOptions, 'UTC').format(new Date(`${day}T12:00:00Z`))

/** "27 dic": for a list that only reaches the next few weeks, where the year says nothing. */
export const formatShortDay = (day: string, locale: Locale = currentLocale()) =>
  dateFormat(locale, shortOptions, 'UTC').format(new Date(`${day}T12:00:00Z`))

/** The date part of an ISO datetime, in the user's timezone. */
export const isoToDay = (iso: string) => dayOf(new Date(iso))
