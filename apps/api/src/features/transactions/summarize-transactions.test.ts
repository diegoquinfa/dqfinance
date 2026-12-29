import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTestDb } from '../../test/fake-d1.ts'
import { seedCardUser, USER_ID } from '../../test/seed.ts'
import '../../test/ts-imports.ts'

const { createDb } = await import('../../db.ts')
const { summarizeTransactions } = await import('./summarize-transactions.ts')

test('domestic and foreign legs merge per type and currency, honoring source, search, and tenant filters', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  seedCardUser(sqlite)
  sqlite.exec(`
    INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('user-2', 'Eva', 'eva@example.com', 1, 1, 1);
    INSERT INTO category (id, user_id, name, kind, created_at) VALUES
      ('salary', 'user-1', 'Salary', 'income', 1),
      ('other-cat', 'user-2', 'Food', 'expense', 1);
    INSERT INTO card (id, user_id, product_id, kind, name, created_at) VALUES ('debit-1', 'user-1', 'product-1', 'debit', 'Debit', 1);
    INSERT INTO cash_wallet (id, user_id, name, currency, created_at) VALUES
      ('wallet-1', 'user-1', 'Cash', 'COP', 1),
      ('wallet-2', 'user-2', 'Eva', 'COP', 1);
    INSERT INTO \`transaction\` (id, user_id, type, amount_cents, currency, product_id, cash_wallet_id, card_id, primary_amount_cents, category_id, title, occurred_at, created_at)
    VALUES
      ('direct-exp', 'user-1', 'expense', 1000, 'COP', 'product-1', NULL, NULL, NULL, 'category-1', 'Cafe', ${Date.parse('2026-10-02T12:00:00Z')}, 1),
      ('debit-dom', 'user-1', 'expense', 2000, 'COP', NULL, NULL, 'debit-1', NULL, 'category-1', 'Groceries', ${Date.parse('2026-10-03T12:00:00Z')}, 1),
      ('debit-fx', 'user-1', 'expense', 500, 'USD', NULL, NULL, 'debit-1', 2500, 'category-1', 'Flight', ${Date.parse('2026-10-04T12:00:00Z')}, 1),
      ('credit-fx', 'user-1', 'expense', 100, 'USD', NULL, NULL, 'card-1', 4000, 'category-1', 'Cloud', ${Date.parse('2026-10-05T12:00:00Z')}, 1),
      ('wallet-usd', 'user-1', 'expense', 300, 'USD', NULL, 'wallet-1', NULL, NULL, 'category-1', 'Tip', ${Date.parse('2026-10-06T12:00:00Z')}, 1),
      ('pay', 'user-1', 'income', 50000, 'COP', 'product-1', NULL, NULL, NULL, 'salary', 'Paycheck', ${Date.parse('2026-10-07T12:00:00Z')}, 1),
      ('other-user', 'user-2', 'expense', 99999, 'COP', NULL, 'wallet-2', NULL, NULL, 'other-cat', 'Noise', ${Date.parse('2026-10-07T12:00:00Z')}, 1);
  `)
  const db = createDb(d1)
  const sort = (rows: Awaited<ReturnType<typeof summarizeTransactions>>) =>
    [...rows].sort((a, b) => (a.type + a.currency).localeCompare(b.type + b.currency))

  assert.deepEqual(sort(await summarizeTransactions(db, USER_ID, 'en', {})), [
    { type: 'expense', currency: 'COP', amount: 95 },
    { type: 'expense', currency: 'USD', amount: 3 },
    { type: 'income', currency: 'COP', amount: 500 },
  ])

  assert.deepEqual(sort(await summarizeTransactions(db, USER_ID, 'en', { sourceType: 'product', sourceId: 'product-1' })), [
    { type: 'expense', currency: 'COP', amount: 55 },
    { type: 'income', currency: 'COP', amount: 500 },
  ])

  assert.deepEqual(await summarizeTransactions(db, USER_ID, 'en', { sourceType: 'cash_wallet', sourceId: 'wallet-1' }), [
    { type: 'expense', currency: 'USD', amount: 3 },
  ])

  assert.deepEqual(await summarizeTransactions(db, USER_ID, 'en', { q: 'cafe' }), [
    { type: 'expense', currency: 'COP', amount: 10 },
  ])

  assert.deepEqual(await summarizeTransactions(db, USER_ID, 'en', { from: '2026-11-01', to: '2026-12-01' }), [])
})