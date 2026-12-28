import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { todayIn } from '../../shared/dates.ts'
import { openTestDb } from '../../test/fake-d1.ts'
import { seedCardUser, TIMEZONE, USER_ID } from '../../test/seed.ts'
import '../../test/ts-imports.ts'

const { createDb } = await import('../../db.ts')
const { seedDemo } = await import('../demo/seed-demo.ts')
const { shiftDay } = await import('../calendar/calendar-days.ts')
const { runScheduled } = await import('./run-scheduled.ts')

const DAY_MS = 24 * 60 * 60 * 1000

/** The tables that carry a `user_id`. */
const ownedTables = (sqlite: ReturnType<typeof openTestDb>['sqlite']) =>
  sqlite
    .prepare(`SELECT m.name AS name FROM sqlite_master m, pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'user_id'`)
    .all() as { name: string }[]

test('deleting an expired guest removes every row it owns, and nothing else', async () => {
  const { sqlite, d1 } = openTestDb()
  sqlite.exec('PRAGMA foreign_keys = ON')
  seedCardUser(sqlite)
  const now = Date.now()
  // seedCardUser's user is signed in and old: only the anonymous filter keeps it.
  for (const [id, ageDays] of [
    ['guest-old', 8],
    ['guest-new', 1],
  ] as const) {
    sqlite
      .prepare(`INSERT INTO user (id, name, email, email_verified, is_anonymous, created_at, updated_at) VALUES (?, 'Guest', ?, 0, 1, ?, 1)`)
      .run(id, `${id}@example.test`, now - ageDays * DAY_MS)
    sqlite
      .prepare(`INSERT INTO session (id, expires_at, token, created_at, updated_at, user_id) VALUES (?, 1, ?, 1, 1, ?)`)
      .run(`session-${id}`, `token-${id}`, id)
    // The ledger a guest finds when it signs in: settings, products, movements, transfers, and more.
    await seedDemo(createDb(d1), id, 'en')
  }
  // What the demo does not write: a pocket inside a product, and a document attached to one (a `restrict`
  // key to the product, so the document must go before it).
  sqlite
    .prepare(
      `INSERT INTO product (id, user_id, bank_account_id, type, name, currency, parent_product_id, created_at) SELECT 'pocket-old', user_id, bank_account_id, type, 'Pocket', currency, id, 1 FROM product WHERE user_id = 'guest-old' AND parent_product_id IS NULL LIMIT 1`,
    )
    .run()
  sqlite
    .prepare(
      `INSERT INTO document (id, user_id, product_id, name, content_type, size_bytes, r2_key, created_at) SELECT 'doc-old', user_id, id, 'Terms', 'application/pdf', 1, 'key-old', 1 FROM product WHERE user_id = 'guest-old' AND parent_product_id IS NULL LIMIT 1`,
    )
    .run()
  const pockets = sqlite.prepare(`SELECT count(*) AS n FROM product WHERE id = 'pocket-old'`).get() as { n: number }
  assert.equal(pockets.n, 1, 'the guest has a pocket to delete')

  await runScheduled(createDb(d1))

  const users = sqlite.prepare(`SELECT id FROM user ORDER BY id`).all() as { id: string }[]
  assert.deepEqual(
    users.map((row) => row.id),
    ['guest-new', USER_ID],
  )
  for (const { name } of ownedTables(sqlite)) {
    const left = sqlite.prepare(`SELECT count(*) AS n FROM "${name}" WHERE user_id = 'guest-old'`).get() as { n: number }
    assert.equal(left.n, 0, `${name} still holds rows of the deleted guest`)
  }
  const kept = sqlite.prepare(`SELECT count(*) AS n FROM user_settings WHERE user_id = 'guest-new'`).get() as { n: number }
  assert.equal(kept.n, 1)
})

test('a guest past its retention that still has a live session keeps its ledger', async () => {
  const { sqlite, d1 } = openTestDb()
  const now = Date.now()
  sqlite
    .prepare(`INSERT INTO user (id, name, email, email_verified, is_anonymous, created_at, updated_at) VALUES ('guest-active', 'Guest', 'a@example.test', 0, 1, ?, 1)`)
    .run(now - 30 * DAY_MS)
  sqlite
    .prepare(`INSERT INTO session (id, expires_at, token, created_at, updated_at, user_id) VALUES ('s', ?, 't', 1, 1, 'guest-active')`)
    .run(now + DAY_MS)
  await seedDemo(createDb(d1), 'guest-active', 'en')

  await runScheduled(createDb(d1))

  const kept = sqlite.prepare(`SELECT count(*) AS n FROM user_settings WHERE user_id = 'guest-active'`).get() as { n: number }
  assert.equal(kept.n, 1)
})

test('every table that a user owns cascades from the user row', () => {
  const { sqlite } = openTestDb()
  sqlite.exec('PRAGMA foreign_keys = ON')
  const tables = ownedTables(sqlite)
  assert.ok(tables.length > 0)
  for (const { name } of tables) {
    const key = sqlite
      .prepare(`SELECT on_delete AS onDelete FROM pragma_foreign_key_list(?) WHERE "table" = 'user' AND "from" = 'user_id'`)
      .get(name) as { onDelete: string } | undefined
    assert.equal(key?.onDelete, 'CASCADE', `${name} must reference user with ON DELETE CASCADE`)
  }
})

test('the daily run checks the bills of a user who asked for a reminder and has an active hook', async () => {
  const { sqlite, d1 } = openTestDb()
  seedCardUser(sqlite)
  const url = 'https://receiver.example.com/dqfinance'
  const tomorrow = shiftDay(todayIn(TIMEZONE), 1)
  sqlite
    .prepare(`INSERT INTO webhook (id, user_id, url, secret, active, created_at) VALUES ('hook-1', ?, ?, 'shhh-secret', 1, 1)`)
    .run(USER_ID, url)
  sqlite
    .prepare(
      `INSERT INTO recurring_expense (id, user_id, name, amount_cents, currency, card_id, category_id, frequency, starts_on, next_due_on, active, created_at) VALUES ('bill-1', ?, 'Gym', 5000000, 'COP', 'card-1', 'category-1', 'monthly', ?, ?, 1, 1)`,
    )
    .run(USER_ID, tomorrow, tomorrow)

  const cases = [
    { name: 'a reminder and an active hook', leadDays: 3, hookActive: 1, called: 1 },
    { name: 'no reminder', leadDays: null, hookActive: 1, called: 0 },
    { name: 'a reminder of zero days', leadDays: 0, hookActive: 1, called: 0 },
    { name: 'no active hook', leadDays: 3, hookActive: 0, called: 0 },
  ]
  const calls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input))
    return new Response(null, { status: 204 })
  }) as typeof fetch
  try {
    for (const { name, leadDays, hookActive, called } of cases) {
      sqlite.prepare(`UPDATE user_settings SET reminder_lead_days = ?`).run(leadDays)
      sqlite.prepare(`UPDATE webhook SET active = ?`).run(hookActive)
      // A bill announced by an earlier case would not be announced again: each case starts unannounced.
      sqlite.prepare(`UPDATE recurring_expense SET notified_on = NULL`).run()
      calls.length = 0
      await runScheduled(createDb(d1))
      assert.equal(calls.length, called, name)
      if (called) assert.deepEqual(calls, [url], name)
    }
  } finally {
    globalThis.fetch = original
  }
})

test('cron batches all eligible users in one run, skips idle guest deletes, and excludes guests', async () => {
  const { sqlite, d1 } = openTestDb()
  const now = Date.parse('2026-11-29T13:17:00Z')
  mock.timers.enable({ apis: ['Date'], now })
  const originalFetch = globalThis.fetch
  const deliveredTo: string[] = []
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    deliveredTo.push((init?.headers as Record<string, string>)['X-DQFinance-Delivery']!)
    return new Response(null, { status: 204 })
  }) as typeof fetch
  try {
    const due = shiftDay(todayIn(TIMEZONE, new Date(now)), 1)
    const users = Array.from({ length: 12 }, (_, i) => `user-${i}`)
    for (const [i, id] of [...users, 'guest'].entries()) {
      sqlite
        .prepare(`INSERT INTO user (id, name, email, email_verified, is_anonymous, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)`)
        .run(id, id, `${id}@example.test`, i === users.length ? 1 : i === 0 ? null : 0, now, now)
      sqlite
        .prepare(`INSERT INTO user_settings (user_id, country, locale, timezone, primary_currency, onboarded_at, reminder_lead_days) VALUES (?, 'CO', 'en', ?, 'COP', 1, 3)`)
        .run(id, TIMEZONE)
      sqlite
        .prepare(`INSERT INTO webhook (id, user_id, url, secret, active, created_at) VALUES (?, ?, 'https://receiver.example.com', 'secret', 1, 1)`)
        .run(`hook-${id}`, id)
      sqlite.prepare(`INSERT INTO bank (id, user_id, name, created_at) VALUES (?, ?, 'Bank', 1)`).run(`bank-${id}`, id)
      sqlite.prepare(`INSERT INTO bank_account (id, user_id, bank_id, name, created_at) VALUES (?, ?, ?, 'Checking', 1)`).run(`acc-${id}`, id, `bank-${id}`)
      sqlite.prepare(`INSERT INTO product (id, user_id, bank_account_id, type, name, currency, created_at) VALUES (?, ?, ?, 'checking', 'P', 'COP', 1)`).run(`prod-${id}`, id, `acc-${id}`)
      sqlite.prepare(`INSERT INTO card (id, user_id, product_id, kind, name, created_at) VALUES (?, ?, ?, 'credit', 'Visa', 1)`).run(`card-${id}`, id, `prod-${id}`)
      sqlite.prepare(`INSERT INTO category (id, user_id, name, kind, created_at) VALUES (?, ?, 'Food', 'expense', 1)`).run(`cat-${id}`, id)
      sqlite
        .prepare(
          `INSERT INTO recurring_expense (id, user_id, name, amount_cents, currency, card_id, category_id, frequency, starts_on, next_due_on, active, created_at) VALUES (?, ?, 'Gym', 5000000, 'COP', ?, ?, 'monthly', ?, ?, 1, 1)`,
        )
        .run(`bill-${id}`, id, `card-${id}`, `cat-${id}`, due, due)
    }

    const queries = mock.method(d1, 'prepare')
    await runScheduled(createDb(d1), new Date(now))

    const sqlCalls = queries.mock.calls.map(({ arguments: [q] }) => q)
    const deletes = sqlCalls.filter((q) => /^\s*delete\b/i.test(q))
    const selects = sqlCalls.filter((q) => /^\s*select\b/i.test(q))
    const updates = sqlCalls.filter((q) => /^\s*update\b/i.test(q))
    assert.equal(deletes.length, 0, 'idle day with 0 abandoned guests skips the 22-delete batch')
    assert.equal(selects.length, 3, 'guest guard + eligible hooks + due bills')
    assert.equal(updates.length, 1, 'single batched notified_on update across all users')
    assert.deepEqual(new Set(deliveredTo), new Set(users.map((id) => `bill-${id}:${due}`)))
    const guestNotified = (
      sqlite.prepare(`SELECT notified_on AS n FROM recurring_expense WHERE id = 'bill-guest'`).get() as { n: string | null }
    ).n
    assert.equal(guestNotified, null)
  } finally {
    globalThis.fetch = originalFetch
    mock.timers.reset()
  }
})

test('batched cron keeps partial-failure notifiedOn safety, honors per-user lead days, and isolates bad timezones', async () => {
  const { sqlite, d1 } = openTestDb()
  const now = new Date('2026-11-29T13:17:00Z')
  const today = todayIn(TIMEZONE, now)
  const addUser = (id: string, tz: string, leadDays: number, hooks: string[], dueOn: string) => {
    sqlite
      .prepare(`INSERT INTO user (id, name, email, email_verified, is_anonymous, created_at, updated_at) VALUES (?, ?, ?, 0, 0, ?, ?)`)
      .run(id, id, `${id}@example.test`, now.getTime(), now.getTime())
    sqlite
      .prepare(`INSERT INTO user_settings (user_id, country, locale, timezone, primary_currency, onboarded_at, reminder_lead_days) VALUES (?, 'CO', 'en', ?, 'COP', 1, ?)`)
      .run(id, tz, leadDays)
    hooks.forEach((url, i) => {
      sqlite
        .prepare(`INSERT INTO webhook (id, user_id, url, secret, active, created_at) VALUES (?, ?, ?, 'secret', 1, 1)`)
        .run(`hook-${id}-${i}`, id, url)
    })
    sqlite.prepare(`INSERT INTO bank (id, user_id, name, created_at) VALUES (?, ?, 'Bank', 1)`).run(`bank-${id}`, id)
    sqlite.prepare(`INSERT INTO bank_account (id, user_id, bank_id, name, created_at) VALUES (?, ?, ?, 'Checking', 1)`).run(`acc-${id}`, id, `bank-${id}`)
    sqlite.prepare(`INSERT INTO product (id, user_id, bank_account_id, type, name, currency, created_at) VALUES (?, ?, ?, 'checking', 'P', 'COP', 1)`).run(`prod-${id}`, id, `acc-${id}`)
    sqlite.prepare(`INSERT INTO card (id, user_id, product_id, kind, name, created_at) VALUES (?, ?, ?, 'credit', 'Visa', 1)`).run(`card-${id}`, id, `prod-${id}`)
    sqlite.prepare(`INSERT INTO category (id, user_id, name, kind, created_at) VALUES (?, ?, 'Food', 'expense', 1)`).run(`cat-${id}`, id)
    sqlite
      .prepare(
        `INSERT INTO recurring_expense (id, user_id, name, amount_cents, currency, card_id, category_id, frequency, starts_on, next_due_on, active, created_at) VALUES (?, ?, 'Gym', 5000000, 'COP', ?, ?, 'monthly', ?, ?, 1, 1)`,
      )
      .run(`bill-${id}`, id, `card-${id}`, `cat-${id}`, dueOn, dueOn)
  }

  addUser('ok-user', TIMEZONE, 3, ['https://ok-1.example.com', 'https://ok-2.example.com'], shiftDay(today, 2))
  addUser('partial-user', TIMEZONE, 3, ['https://ok-1.example.com', 'https://fail.example.com'], shiftDay(today, 2))
  addUser('later-user', TIMEZONE, 1, ['https://ok-1.example.com'], shiftDay(today, 3))
  addUser('bad-tz-user', 'Not/A_Timezone', 3, ['https://ok-1.example.com'], shiftDay(today, 1))

  const originalFetch = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(`${(init?.headers as Record<string, string>)['X-DQFinance-Delivery']}->${url}`)
    return new Response(null, { status: url.includes('fail') ? 500 : 204 })
  }) as typeof fetch
  try {
    await runScheduled(createDb(d1), now)
  } finally {
    globalThis.fetch = originalFetch
  }

  const notified = (id: string) =>
    (sqlite.prepare(`SELECT notified_on AS n FROM recurring_expense WHERE id = ?`).get(`bill-${id}`) as { n: string | null }).n
  assert.equal(notified('ok-user'), shiftDay(today, 2))
  assert.equal(notified('partial-user'), null)
  assert.equal(notified('later-user'), null)
  assert.equal(notified('bad-tz-user'), null)
  assert.equal(calls.some((c) => c.startsWith('bill-later-user:')), false)
  assert.equal(calls.some((c) => c.startsWith('bill-bad-tz-user:')), false)
})
