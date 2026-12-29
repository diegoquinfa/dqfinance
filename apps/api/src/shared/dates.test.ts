import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isTimeZone, todayIn } from './dates.ts'

test('accepts IANA timezones and rejects anything else', () => {
  assert.equal(isTimeZone('America/Bogota'), true)
  assert.equal(isTimeZone('UTC'), true)
  assert.equal(isTimeZone('Mars/Olympus'), false)
  assert.equal(isTimeZone(''), false)
})

test('todayIn reuses formatters per timezone across DST boundaries', (t) => {
  const constructor = t.mock.method(Intl, 'DateTimeFormat')
  assert.equal(todayIn('America/New_York', new Date('2026-03-08T06:30:00Z')), '2026-03-08')
  assert.equal(todayIn('America/New_York', new Date('2026-11-01T05:30:00Z')), '2026-11-01')
  assert.equal(todayIn('America/Bogota', new Date('2026-10-21T04:59:59Z')), '2026-10-20')
  assert.equal(constructor.mock.callCount(), 2)
})
