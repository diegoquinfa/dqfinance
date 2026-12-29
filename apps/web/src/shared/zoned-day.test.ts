import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatDate, formatDay, formatShortDay, setUserTimeZone } from './dates.ts'
import { resetTimeZoneForTests } from './time-zone.ts'
import { dayIn, noonIn } from './zoned-day.ts'

test('noon in a zone is the instant its wall clock reads 12:00', () => {
  assert.equal(noonIn('America/Bogota', '2026-10-20'), '2026-10-20T17:00:00.000Z')
  assert.equal(noonIn('Asia/Tokyo', '2026-10-20'), '2026-10-20T03:00:00.000Z')
  assert.equal(noonIn('UTC', '2026-10-20'), '2026-10-20T12:00:00.000Z')
})

test('noon on a DST change day uses the offset in force at noon', () => {
  // New York springs forward on 8 March 2026 at 02:00, so noon is already EDT (UTC-4).
  assert.equal(noonIn('America/New_York', '2026-03-08'), '2026-03-08T16:00:00.000Z')
})

test('the day of an instant is the wall-clock day in the zone', () => {
  assert.equal(dayIn('America/Bogota', new Date('2026-10-21T02:00:00Z')), '2026-10-20')
  assert.equal(dayIn('Asia/Tokyo', new Date('2026-10-20T17:00:00Z')), '2026-10-21')
})

test('a noon picked in one zone reads back as the same day in that zone', () => {
  const iso = noonIn('Pacific/Kiritimati', '2026-10-20')
  assert.equal(dayIn('Pacific/Kiritimati', new Date(iso)), '2026-10-20')
  assert.equal(dayIn('America/Bogota', new Date(noonIn('America/Bogota', '2026-10-20'))), '2026-10-20')
})

test('zoned formatters are reused separately for calendar days and wall-clock times', (t) => {
  const constructor = t.mock.method(Intl, 'DateTimeFormat')
  const day = '2026-10-20'
  for (const zone of ['Europe/Paris', 'Australia/Sydney', 'Europe/Paris']) {
    assert.equal(dayIn(zone, new Date(noonIn(zone, day))), day)
  }
  assert.equal(constructor.mock.callCount(), 4)
})

test('an invalid instant keeps the date-only fallback text', () => {
  assert.equal(dayIn('UTC', new Date(NaN)), 'Invalid Date')
})

test('date display reuses matching formatters and follows locale and timezone changes', (t) => {
  t.after(resetTimeZoneForTests)
  const constructor = t.mock.method(Intl, 'DateTimeFormat')
  const instant = '2026-10-21T02:00:00Z'
  setUserTimeZone('America/Bogota')
  assert.equal(formatDate(instant, 'en'), 'Oct 20, 2026')
  assert.equal(formatDate(instant, 'es'), '20 oct 2026')
  setUserTimeZone('Asia/Tokyo')
  assert.equal(formatDate(instant, 'en'), 'Oct 21, 2026')
  setUserTimeZone('America/Bogota')
  assert.equal(formatDay('2026-10-20', 'en'), 'Oct 20, 2026')
  // formatDay reuses a single UTC formatter across all user timezones instead of calling noonIn().
  setUserTimeZone('Pacific/Kiritimati')
  assert.equal(formatDay('2026-03-08', 'en'), 'Mar 8, 2026')
  assert.equal(formatShortDay('2026-12-27', 'es'), '27 dic')
  assert.equal(constructor.mock.callCount(), 5)
})

test('formatDay and formatShortDay preserve calendar days across DST transitions and extreme zones', (t) => {
  t.after(resetTimeZoneForTests)
  for (const zone of ['America/New_York', 'America/Havana', 'Atlantic/Azores', 'Pacific/Honolulu', 'Pacific/Kiritimati']) {
    setUserTimeZone(zone)
    assert.equal(formatDay('2026-03-08', 'en'), 'Mar 8, 2026')
    assert.equal(formatDay('2026-03-29', 'en'), 'Mar 29, 2026')
    assert.equal(formatDay('2026-11-01', 'en'), 'Nov 1, 2026')
    assert.equal(formatDay('2024-02-29', 'en'), 'Feb 29, 2024')
    assert.equal(formatShortDay('2026-03-08', 'en'), 'Mar 8')
  }
})

test('formatDate stays live when user timezone is unset while explicit zones and UTC stay cached', (t) => {
  resetTimeZoneForTests()
  t.after(resetTimeZoneForTests)

  const DateTimeFormat = Intl.DateTimeFormat
  let deviceZone = 'UTC'
  const constructor = t.mock.method(
    Intl,
    'DateTimeFormat',
    function (locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      return new DateTimeFormat(locales, { ...options, timeZone: options?.timeZone ?? deviceZone })
    },
  )

  const instant = '2026-03-02T03:00:00Z'
  assert.equal(formatDate(instant, 'en'), 'Mar 2, 2026')
  deviceZone = 'America/Los_Angeles'
  assert.equal(formatDate(instant, 'en'), 'Mar 1, 2026')
  assert.equal(constructor.mock.callCount(), 2)

  // Explicit user timezones and UTC remain cached across subsequent calls and device timezone changes.
  setUserTimeZone('Europe/Madrid')
  assert.equal(formatDate(instant, 'en'), 'Mar 2, 2026')
  deviceZone = 'UTC'
  assert.equal(formatDate(instant, 'en'), 'Mar 2, 2026')
  assert.equal(constructor.mock.callCount(), 3)

  formatDay('2026-03-02', 'en')
  const afterFirstDay = constructor.mock.callCount()
  deviceZone = 'America/Los_Angeles'
  assert.equal(formatDay('2026-03-02', 'en'), 'Mar 2, 2026')
  assert.equal(constructor.mock.callCount(), afterFirstDay)
})
