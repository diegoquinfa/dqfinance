import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTestDb } from '../../test/fake-d1.ts'
import { seedCardUser, USER_ID } from '../../test/seed.ts'
import '../../test/ts-imports.ts'

const { createDb } = await import('../../db.ts')
const { listTransactions, listTransactionsInput } = await import('./list-transactions.ts')
const { searchTransactionsInput } = await import('./search-transactions.ts')
const { summarizeTransactions, summarizeTransactionsInput } = await import('./summarize-transactions.ts')

for (const [reason, q] of [
  ['seven meaningful terms', 'alpha bravo charlie delta echo foxtrot golf'],
  ['a UTF-8 LIKE pattern over 50 bytes', '界'.repeat(17)],
  ['a 51-byte LIKE pattern including wildcards', '界'.repeat(16) + 'a'],
]) {
  test(`all transaction search inputs reject ${reason}`, () => {
    for (const schema of [listTransactionsInput, summarizeTransactionsInput, searchTransactionsInput]) {
      const result = schema.safeParse({ q })
      assert.equal(result.success, false)
      assert.deepEqual(result.error?.issues[0]?.path, ['q'])
    }
  })
}

test('list and summary execute a six-term search with a 50-byte pattern and all filters', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  seedCardUser(sqlite)
  const db = createDb(d1)
  const q = `expenses at alpha bravo charlie delta echo ${'界'.repeat(16)}`
  const filters = {
    q,
    type: 'expense',
    sourceType: 'product',
    sourceId: 'product-1',
    categoryId: 'category-1',
    counterpartyId: 'counterparty-1',
    from: '2026-10-21',
    to: '2026-10-22',
  }

  assert.deepEqual(await listTransactions(db, USER_ID, 'es', listTransactionsInput.parse({ ...filters, limit: 200 })), [])
  assert.deepEqual(await summarizeTransactions(db, USER_ID, 'es', summarizeTransactionsInput.parse(filters)), [])
})

test('product filter returns direct and debit-card movements in order, excluding credit cards and other users', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  seedCardUser(sqlite)
  sqlite.exec(`
    INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('user-2', 'Eva', 'eva@example.com', 1, 1, 1);
    INSERT INTO bank (id, user_id, name, created_at) VALUES ('bank-2', 'user-2', 'Other', 1);
    INSERT INTO bank_account (id, user_id, bank_id, name, created_at) VALUES ('acct-2', 'user-2', 'bank-2', 'Other', 1);
    INSERT INTO product (id, user_id, bank_account_id, type, name, currency, created_at) VALUES
      ('product-2', 'user-1', 'account-1', 'savings', 'Savings', 'COP', 1),
      ('other-prod', 'user-2', 'acct-2', 'checking', 'Eva', 'COP', 1);
    INSERT INTO card (id, user_id, product_id, kind, name, created_at) VALUES
      ('debit-1', 'user-1', 'product-1', 'debit', 'Debit', 1),
      ('other-debit', 'user-2', 'other-prod', 'debit', 'EvaDebit', 1);
    INSERT INTO category (id, user_id, name, kind, created_at) VALUES ('other-cat', 'user-2', 'Food', 'expense', 1);
    INSERT INTO cash_wallet (id, user_id, name, currency, created_at) VALUES ('wallet-1', 'user-1', 'Cash', 'COP', 1);
    INSERT INTO \`transaction\` (id, user_id, type, amount_cents, currency, product_id, cash_wallet_id, card_id, category_id, title, occurred_at, created_at)
    VALUES
      ('tx-direct-old', 'user-1', 'expense', 1000, 'COP', 'product-1', NULL, NULL, 'category-1', 'Coffee shop', ${Date.parse('2026-10-01T12:00:00Z')}, 1),
      ('tx-debit-new', 'user-1', 'expense', 2000, 'COP', NULL, NULL, 'debit-1', 'category-1', 'Coffee beans', ${Date.parse('2026-10-03T12:00:00Z')}, 1),
      ('tx-direct-mid', 'user-1', 'income', 5000, 'COP', 'product-1', NULL, NULL, 'category-1', 'Refund', ${Date.parse('2026-10-02T12:00:00Z')}, 1),
      ('tx-credit', 'user-1', 'expense', 3000, 'COP', NULL, NULL, 'card-1', 'category-1', 'Credit coffee', ${Date.parse('2026-10-04T12:00:00Z')}, 1),
      ('tx-other-prod', 'user-1', 'expense', 4000, 'COP', 'product-2', NULL, NULL, 'category-1', 'Savings', ${Date.parse('2026-10-05T12:00:00Z')}, 1),
      ('tx-wallet', 'user-1', 'expense', 1500, 'COP', NULL, 'wallet-1', NULL, 'category-1', 'Cash', ${Date.parse('2026-10-06T12:00:00Z')}, 1),
      ('tx-other-user', 'user-2', 'expense', 9000, 'COP', NULL, NULL, 'other-debit', 'other-cat', 'Eva coffee', ${Date.parse('2026-10-07T12:00:00Z')}, 1);
  `)
  const db = createDb(d1)

  const all = await listTransactions(db, USER_ID, 'en', { sourceType: 'product', sourceId: 'product-1' })
  assert.deepEqual(all.map((r) => r.id), ['tx-debit-new', 'tx-direct-mid', 'tx-direct-old'])

  const limited = await listTransactions(db, USER_ID, 'en', { sourceType: 'product', sourceId: 'product-1', limit: 2 })
  assert.deepEqual(limited.map((r) => r.id), ['tx-debit-new', 'tx-direct-mid'])

  const searched = await listTransactions(db, USER_ID, 'en', { sourceType: 'product', sourceId: 'product-1', q: 'coffee' })
  assert.deepEqual(searched.map((r) => r.id), ['tx-debit-new', 'tx-direct-old'])

  const ranged = await listTransactions(db, USER_ID, 'en', {
    sourceType: 'product',
    sourceId: 'product-1',
    type: 'expense',
    from: '2026-10-02',
    to: '2026-10-04',
  })
  assert.deepEqual(ranged.map((r) => r.id), ['tx-debit-new'])

  const wallet = await listTransactions(db, USER_ID, 'en', { sourceType: 'cash_wallet', sourceId: 'wallet-1' })
  assert.deepEqual(wallet.map((r) => r.id), ['tx-wallet'])
})

test('tied occurredAt timestamps sort deterministically by id DESC across UNION ALL and standard paths', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  seedCardUser(sqlite)
  const ts = Date.parse('2026-10-10T12:00:00Z')
  sqlite.exec(`
    INSERT INTO card (id, user_id, product_id, kind, name, created_at) VALUES
      ('debit-1', 'user-1', 'product-1', 'debit', 'Debit', 1);
    INSERT INTO \`transaction\` (id, user_id, type, amount_cents, currency, product_id, cash_wallet_id, card_id, category_id, title, occurred_at, created_at)
    VALUES
      ('tx-01', 'user-1', 'expense', 100, 'COP', 'product-1', NULL, NULL, 'category-1', 'Tie 1', ${ts}, 1),
      ('tx-05', 'user-1', 'expense', 100, 'COP', 'product-1', NULL, NULL, 'category-1', 'Tie 5', ${ts}, 1),
      ('tx-03', 'user-1', 'expense', 100, 'COP', 'product-1', NULL, NULL, 'category-1', 'Tie 3', ${ts}, 1),
      ('tx-02', 'user-1', 'expense', 100, 'COP', NULL, NULL, 'debit-1', 'category-1', 'Tie 2', ${ts}, 1),
      ('tx-06', 'user-1', 'expense', 100, 'COP', NULL, NULL, 'debit-1', 'category-1', 'Tie 6', ${ts}, 1),
      ('tx-04', 'user-1', 'expense', 100, 'COP', NULL, NULL, 'debit-1', 'category-1', 'Tie 4', ${ts}, 1),
      ('tx-07', 'user-1', 'expense', 100, 'COP', NULL, NULL, 'card-1', 'category-1', 'Tie 7', ${ts}, 1),
      ('tx-99', 'user-1', 'expense', 100, 'COP', 'product-1', NULL, NULL, 'category-1', 'Older', ${ts - 1000}, 1);
  `)
  const db = createDb(d1)

  const productAtLimit = await listTransactions(db, USER_ID, 'en', {
    sourceType: 'product',
    sourceId: 'product-1',
    limit: 4,
  })
  assert.deepEqual(productAtLimit.map((r) => r.id), ['tx-06', 'tx-05', 'tx-04', 'tx-03'])

  const productStrictLimit = await listTransactions(db, USER_ID, 'en', {
    sourceType: 'product',
    sourceId: 'product-1',
    limit: 2,
  })
  assert.deepEqual(productStrictLimit.map((r) => r.id), ['tx-06', 'tx-05'])

  const productSearched = await listTransactions(db, USER_ID, 'en', {
    sourceType: 'product',
    sourceId: 'product-1',
    q: 'tie',
    limit: 3,
  })
  assert.deepEqual(productSearched.map((r) => r.id), ['tx-06', 'tx-05', 'tx-04'])

  const productAll = await listTransactions(db, USER_ID, 'en', {
    sourceType: 'product',
    sourceId: 'product-1',
    limit: 10,
  })
  assert.deepEqual(productAll.map((r) => r.id), ['tx-06', 'tx-05', 'tx-04', 'tx-03', 'tx-02', 'tx-01', 'tx-99'])

  const standardAtLimit = await listTransactions(db, USER_ID, 'en', { limit: 4 })
  assert.deepEqual(standardAtLimit.map((r) => r.id), ['tx-07', 'tx-06', 'tx-05', 'tx-04'])
})

test('query planner uses partial and composite covering indexes', (t) => {
  const { sqlite } = openTestDb()
  t.after(() => sqlite.close())
  const plan = (sql: string) =>
    sqlite
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((r) => String((r as { detail: string }).detail))
      .join(' | ')

  assert.match(
    plan(`SELECT goal_id, sum(amount_cents) FROM savings_contribution WHERE user_id = 'u' AND contributed_on >= '2026-10-01' AND contributed_on <= '2026-10-31' GROUP BY goal_id`),
    /COVERING INDEX savings_contribution_user_date_idx/,
  )
  assert.match(
    plan(`SELECT amount_cents, installment_months, occurred_at FROM "transaction" WHERE user_id = 'u' AND type = 'expense' AND installment_months IS NOT NULL AND occurred_at >= 1`),
    /COVERING INDEX transaction_user_installment_idx/,
  )
  assert.match(
    plan(`SELECT id FROM "transaction" WHERE product_id = 'p' AND user_id = 'u' ORDER BY occurred_at DESC, id DESC LIMIT 50`),
    /COVERING INDEX transaction_product_user_occurred_idx/,
  )
  assert.match(
    plan(`SELECT id FROM "transaction" WHERE cash_wallet_id = 'w' AND user_id = 'u' ORDER BY occurred_at DESC, id DESC LIMIT 50`),
    /COVERING INDEX transaction_wallet_user_occurred_idx/,
  )
  assert.match(
    plan(`SELECT type, currency, sum(amount_cents) FROM "transaction" WHERE user_id = 'u' AND primary_amount_cents IS NULL GROUP BY type, currency`),
    /COVERING INDEX transaction_user_domestic_summary_idx/,
  )
  assert.match(
    plan(`SELECT type, currency, sum(primary_amount_cents) FROM "transaction" WHERE user_id = 'u' AND primary_amount_cents IS NOT NULL GROUP BY type, currency`),
    /COVERING INDEX transaction_user_foreign_summary_idx/,
  )
})
