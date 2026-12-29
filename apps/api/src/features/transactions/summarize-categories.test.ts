import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTestDb } from '../../test/fake-d1.ts'
import { seedCardUser, USER_ID } from '../../test/seed.ts'
import '../../test/ts-imports.ts'

const { createDb } = await import('../../db.ts')
const { summarizeCategories } = await import('./summarize-categories.ts')
const { summarizeTransactions } = await import('./summarize-transactions.ts')

test('expenses add up per category and currency, biggest first, and match the summary', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  seedCardUser(sqlite)
  sqlite.exec(`
    INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('user-2', 'Eva', 'eva@example.com', 1, 1, 1);
    INSERT INTO category (id, user_id, name, kind, icon, color, created_at) VALUES
      ('home', 'user-1', 'Home', 'expense', 'house', 'moss', 1),
      ('salary', 'user-1', 'Salary', 'income', NULL, NULL, 1),
      ('other-user', 'user-2', 'Food', 'expense', NULL, NULL, 1);
    INSERT INTO cash_wallet (id, user_id, name, currency, created_at) VALUES ('wallet-2', 'user-2', 'Wallet', 'COP', 1);
    INSERT INTO \`transaction\` (id, user_id, type, amount_cents, currency, card_id, primary_amount_cents, category_id, occurred_at, created_at)
    VALUES
      ('food', 'user-1', 'expense', 2050, 'COP', 'card-1', NULL, 'category-1', ${Date.parse('2026-10-05T12:00:00Z')}, 1),
      ('food-foreign', 'user-1', 'expense', 100, 'USD', 'card-1', 4000, 'category-1', ${Date.parse('2026-10-06T12:00:00Z')}, 1),
      ('rent', 'user-1', 'expense', 90000, 'COP', 'card-1', NULL, 'home', ${Date.parse('2026-10-07T12:00:00Z')}, 1),
      ('pay', 'user-1', 'income', 500000, 'COP', 'card-1', NULL, 'salary', ${Date.parse('2026-10-08T12:00:00Z')}, 1),
      ('last-local-hour', 'user-1', 'expense', 1, 'COP', 'card-1', NULL, 'home', ${Date.parse('2026-11-01T04:59:59Z')}, 1),
      ('next-month', 'user-1', 'expense', 7777, 'COP', 'card-1', NULL, 'home', ${Date.parse('2026-11-01T05:00:00Z')}, 1);
    INSERT INTO \`transaction\` (id, user_id, type, amount_cents, currency, cash_wallet_id, category_id, occurred_at, created_at)
    VALUES ('not-mine', 'user-2', 'expense', 9999, 'COP', 'wallet-2', 'other-user', ${Date.parse('2026-10-07T12:00:00Z')}, 1);
  `)
  const db = createDb(d1)
  const october = { from: '2026-10-01', to: '2026-11-01' }

  const rows = await summarizeCategories(db, USER_ID, 'en', october)
  assert.deepEqual(rows, [
    { categoryId: 'home', name: 'Home', icon: 'house', color: 'moss', currency: 'COP', amount: 900.01 },
    { categoryId: 'category-1', name: 'Food', icon: null, color: null, currency: 'COP', amount: 60.5 },
  ])

  const spent = (await summarizeTransactions(db, USER_ID, 'en', october)).find((row) => row.type === 'expense')
  assert.equal(spent?.amount, 960.51)
})

test('product filter combines direct and debit-card expenses (including foreign) and excludes credit cards', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  seedCardUser(sqlite)
  sqlite.exec(`
    INSERT INTO card (id, user_id, product_id, kind, name, created_at) VALUES ('debit-1', 'user-1', 'product-1', 'debit', 'Debit', 1);
    INSERT INTO category (id, user_id, name, kind, created_at) VALUES ('travel', 'user-1', 'Travel', 'expense', 1);
    INSERT INTO \`transaction\` (id, user_id, type, amount_cents, currency, product_id, card_id, primary_amount_cents, category_id, title, occurred_at, created_at)
    VALUES
      ('direct', 'user-1', 'expense', 1000, 'COP', 'product-1', NULL, NULL, 'category-1', 'Lunch', ${Date.parse('2026-10-02T12:00:00Z')}, 1),
      ('debit-dom', 'user-1', 'expense', 2500, 'COP', NULL, 'debit-1', NULL, 'category-1', 'Market', ${Date.parse('2026-10-03T12:00:00Z')}, 1),
      ('debit-fx', 'user-1', 'expense', 500, 'USD', NULL, 'debit-1', 4500, 'travel', 'Hotel', ${Date.parse('2026-10-04T12:00:00Z')}, 1),
      ('credit-skip', 'user-1', 'expense', 9900, 'COP', NULL, 'card-1', NULL, 'travel', 'Excluded', ${Date.parse('2026-10-05T12:00:00Z')}, 1);
  `)
  const db = createDb(d1)

  const rows = await summarizeCategories(db, USER_ID, 'en', { sourceType: 'product', sourceId: 'product-1' })
  assert.deepEqual(rows, [
    { categoryId: 'travel', name: 'Travel', icon: null, color: null, currency: 'COP', amount: 45 },
    { categoryId: 'category-1', name: 'Food', icon: null, color: null, currency: 'COP', amount: 35 },
  ])
  assert.deepEqual(await summarizeCategories(db, USER_ID, 'en', { sourceType: 'product', sourceId: 'product-1', q: 'market' }), [
    { categoryId: 'category-1', name: 'Food', icon: null, color: null, currency: 'COP', amount: 25 },
  ])
})
