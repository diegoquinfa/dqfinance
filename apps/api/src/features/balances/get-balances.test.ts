import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTestDb } from '../../test/fake-d1.ts'
import '../../test/ts-imports.ts'
import { computeBalancesAt } from './compute-balances.ts'

const { createDb } = await import('../../db.ts')
const { getBalances, getLedger } = await import('./get-balances.ts')

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const USER_ID = 'user-diff'
const OTHER_USER = 'user-other'
const BASE = Date.UTC(2026, 0, 1)
const DAY = 86_400_000

function seedRandomizedLedger(seed: number) {
  const rand = mulberry32(seed)
  const { sqlite, d1 } = openTestDb()
  sqlite.exec('BEGIN')
  sqlite.prepare(`insert into user (id, name, email, email_verified, created_at, updated_at) values (?, 'A', 'a@t.co', 1, 0, 0), (?, 'B', 'b@t.co', 1, 0, 0)`).run(USER_ID, OTHER_USER)
  sqlite.prepare(`insert into category (id, user_id, name, kind, created_at) values ('c-exp', ?, 'E', 'expense', 0), ('c-inc', ?, 'I', 'income', 0), ('o-exp', ?, 'E', 'expense', 0)`).run(USER_ID, USER_ID, OTHER_USER)
  sqlite.prepare(`insert into bank (id, user_id, name, created_at) values ('b1', ?, 'Bank 1', 0), ('ob1', ?, 'Other', 0)`).run(USER_ID, OTHER_USER)
  sqlite.prepare(`insert into bank_account (id, user_id, bank_id, name, created_at) values ('ba1', ?, 'b1', 'Acc 1', 0), ('oba1', ?, 'ob1', 'OAcc', 0)`).run(USER_ID, OTHER_USER)
  sqlite.prepare(`insert into product (id, user_id, bank_account_id, type, name, currency, annual_rate_bps, yield_payout, created_at) values
    ('p1', ?, 'ba1', 'savings', 'Savings', 'COP', 900, 'monthly', 0),
    ('p2', ?, 'ba1', 'checking', 'Pocket', 'COP', null, null, 1),
    ('p3', ?, 'ba1', 'savings', 'USD Account', 'USD', 400, 'daily', 2),
    ('op1', ?, 'oba1', 'savings', 'Other', 'COP', null, null, 0)`).run(USER_ID, USER_ID, USER_ID, OTHER_USER)
  sqlite.prepare(`insert into cash_wallet (id, user_id, name, currency, created_at) values ('w1', ?, 'Wallet COP', 'COP', 0), ('w2', ?, 'Wallet USD', 'USD', 1)`).run(USER_ID, USER_ID)
  sqlite.prepare(`insert into card (id, user_id, product_id, kind, name, credit_limit_cents, created_at) values
    ('debit-1', ?, 'p1', 'debit', 'Debit 1', null, 0),
    ('cc-cop', ?, 'p1', 'credit', 'Visa COP', 5_000_000, 1),
    ('cc-usd', ?, 'p3', 'credit', 'Amex USD', 100_000, 2)`).run(USER_ID, USER_ID, USER_ID)

  // Noise row for another user to verify ownership isolation on every SQL query.
  sqlite.prepare(`insert into "transaction" (id, user_id, type, amount_cents, currency, product_id, category_id, occurred_at) values ('otx-1', ?, 'income', 999999, 'COP', 'op1', 'o-exp', ?)`).run(OTHER_USER, BASE)

  const pickTxSource = () => {
    const r = rand()
    if (r < 0.25) return { p: 'p1', w: null, c: null, cur: 'COP' }
    if (r < 0.4) return { p: 'p2', w: null, c: null, cur: 'COP' }
    if (r < 0.5) return { p: 'p3', w: null, c: null, cur: 'USD' }
    if (r < 0.6) return { p: null, w: 'w1', c: null, cur: 'COP' }
    if (r < 0.68) return { p: null, w: 'w2', c: null, cur: 'USD' }
    if (r < 0.76) return { p: null, w: null, c: 'debit-1', cur: 'COP' }
    if (r < 0.84) return { p: null, w: null, c: 'cc-cop', cur: 'COP' }
    if (r < 0.92) return { p: null, w: null, c: 'cc-cop', cur: rand() < 0.7 ? 'USD' : 'EUR' }
    return { p: null, w: null, c: 'cc-usd', cur: rand() < 0.6 ? 'USD' : 'COP' }
  }
  const cardCur = (id: string) => (id === 'cc-cop' ? 'COP' : 'USD')

  const insTx = sqlite.prepare(`insert into "transaction" (id, user_id, type, amount_cents, currency, primary_amount_cents, product_id, cash_wallet_id, card_id, category_id, occurred_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (let i = 0; i < 40; i++) {
    const s = pickTxSource()
    const isInc = rand() < 0.3
    // Deliberately reuse a few timestamps to stress tie-breaking and rank ordering.
    const day = Math.floor(rand() * 20)
    const amt = 1 + Math.floor(rand() * 500)
    const foreign = (s.c === 'cc-cop' || s.c === 'cc-usd') && s.cur !== cardCur(s.c)
    const primary = foreign ? (rand() < 0.1 ? null : amt * (20 + Math.floor(rand() * 25))) : null
    insTx.run(`tx-${i}`, USER_ID, isInc ? 'income' : 'expense', amt, s.cur, primary, s.p, s.w, s.c, isInc ? 'c-inc' : 'c-exp', BASE + day * DAY)
  }

  const insTr = sqlite.prepare(`insert into transfer (id, user_id, from_product_id, from_cash_wallet_id, to_product_id, to_cash_wallet_id, to_card_id, sent_amount_cents, sent_currency, received_amount_cents, received_currency, cost_basis_cents, fee_cents, sent_at, received_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const transferIds: string[] = []
  for (let i = 0; i < 18; i++) {
    const id = `tr-${i}`
    transferIds.push(id)
    const fromR = rand()
    const fromP = fromR < 0.4 ? 'p1' : fromR < 0.65 ? 'p2' : fromR < 0.8 ? 'p3' : null
    const fromW = fromP ? null : fromR < 0.9 ? 'w1' : 'w2'
    const sentCur = fromP === 'p3' || fromW === 'w2' ? 'USD' : 'COP'

    const toR = rand()
    let toP: string | null = null, toW: string | null = null, toC: string | null = null, recvCur = 'COP'
    if (toR < 0.25) { toP = 'p1'; recvCur = 'COP' }
    else if (toR < 0.42) { toP = 'p2'; recvCur = 'COP' }
    else if (toR < 0.55) { toP = 'p3'; recvCur = 'USD' }
    else if (toR < 0.68) { toW = 'w1'; recvCur = 'COP' }
    else if (toR < 0.78) { toC = 'cc-cop'; recvCur = rand() < 0.5 ? 'COP' : rand() < 0.75 ? 'USD' : 'EUR' }
    else { toC = 'cc-usd'; recvCur = rand() < 0.5 ? 'USD' : 'COP' }

    const sentDay = Math.floor(rand() * 24)
    const r = rand()
    // Mix in-transit (null), future receipt, reversed (receivedAt < sentAt), same-day, and normal.
    const recvAt =
      r < 0.15 ? null
        : r < 0.4 ? BASE + Math.max(0, sentDay - 1 - Math.floor(rand() * 6)) * DAY
          : r < 0.6 ? BASE + sentDay * DAY
            : BASE + (sentDay + 1 + Math.floor(rand() * 5)) * DAY
    const recvAmt = 1 + Math.floor(rand() * 300)
    const sentAmt = sentCur === recvCur ? recvAmt : Math.max(1, Math.floor(recvAmt * (0.8 + rand() * 0.4)))
    const foreign = toC !== null && recvCur !== cardCur(toC)
    const basis = foreign ? (rand() < 0.1 ? null : recvAmt * (20 + Math.floor(rand() * 20))) : null
    const fee = rand() < 0.3 ? Math.floor(rand() * 50) : null
    insTr.run(id, USER_ID, fromP, fromW, toP, toW, toC, sentAmt, sentCur, recvAmt, recvCur, basis, fee, BASE + sentDay * DAY, recvAt)
  }

  const insAdj = sqlite.prepare(`insert into balance_adjustment (id, user_id, product_id, cash_wallet_id, card_id, currency, observed_balance_cents, delta_cents, adjusted_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (let i = 0; i < 10; i++) {
    const s = pickTxSource()
    const day = Math.floor(rand() * 24)
    insAdj.run(`adj-${i}`, USER_ID, s.p, s.w, s.c, s.cur, Math.floor(rand() * 1200) - 400, Math.floor(rand() * 500) - 250, BASE + day * DAY)
  }
  sqlite.exec('COMMIT')
  return { sqlite, d1, transferIds }
}

test('getBalances SQL aggregation matches computeBalancesAt to the exact cent across 150 randomized ledgers', async () => {
  for (let seed = 1; seed <= 150; seed++) {
    const { d1, transferIds } = seedRandomizedLedger(seed)
    const db = createDb(d1)
    const now = new Date(BASE + (12 + (seed % 10)) * DAY)
    const excludeId = seed % 3 === 0 ? transferIds[seed % transferIds.length] : undefined
    const expected = computeBalancesAt({ ...(await getLedger(db, USER_ID, excludeId)), at: now })
    const actual = await getBalances(db, USER_ID, excludeId, now)
    assert.deepStrictEqual(actual, expected, `mismatch on seed ${seed} (exclude=${excludeId ?? 'none'})`)
  }
})

test('getBalances handles empty user, simultaneous observed adjustments, zero-crossing foreign card debt, and ID reuse across tables', async () => {
  // Empty user
  {
    const { sqlite, d1 } = openTestDb()
    sqlite.prepare(`insert into user (id, name, email, email_verified, created_at, updated_at) values (?, 'E', 'e@t.co', 1, 0, 0)`).run(USER_ID)
    const db = createDb(d1)
    assert.deepStrictEqual(await getBalances(db, USER_ID, undefined, new Date(BASE)), {
      accounts: [],
      creditCards: [],
      inTransit: [],
    })
  }

  // Same ID 'shared' used as product, cash_wallet, and credit card + simultaneous observed adjustments + zero-crossing foreign debt
  {
    const { sqlite, d1 } = openTestDb()
    seedSharedSources(sqlite)
    sqlite.exec(`
      insert into balance_adjustment (id, user_id, product_id, currency, observed_balance_cents, delta_cents, adjusted_at)
      values ('a1', 'user-diff', 'shared', 'COP', 100, 0, ${BASE + DAY}), ('a2', 'user-diff', 'shared', 'COP', 999, 0, ${BASE + DAY});
      insert into "transaction" (id, user_id, type, amount_cents, currency, primary_amount_cents, product_id, cash_wallet_id, card_id, category_id, occurred_at)
      values ('t1', 'user-diff', 'income', 50, 'COP', null, 'shared', null, null, 'c-inc', ${BASE + 2 * DAY}),
             ('t2', 'user-diff', 'income', 77, 'COP', null, null, 'shared', null, 'c-inc', ${BASE + 2 * DAY}),
             ('t3', 'user-diff', 'expense', 100, 'USD', 400000, null, null, 'shared', 'c-exp', ${BASE + DAY}),
             ('t4', 'user-diff', 'expense', 25, 'USD', 125000, null, null, 'shared', 'c-exp', ${BASE + 3 * DAY});
      insert into transfer (id, user_id, from_product_id, to_card_id, sent_amount_cents, sent_currency, received_amount_cents, received_currency, cost_basis_cents, sent_at, received_at)
      values ('tr1', 'user-diff', 'shared', 'shared', 390000, 'COP', 100, 'USD', 390000, ${BASE + 2 * DAY}, ${BASE + 2 * DAY});
    `)
    const db = createDb(d1)
    const now = new Date(BASE + 10 * DAY)
    const expected = computeBalancesAt({ ...(await getLedger(db, USER_ID)), at: now })
    const actual = await getBalances(db, USER_ID, undefined, now)
    assert.deepStrictEqual(actual, expected)
    assert.equal(actual.accounts.find((a) => a.ref.type === 'product')!.balanceCents, -388_951)
    assert.equal(actual.accounts.find((a) => a.ref.type === 'cash_wallet')!.balanceCents, 77)
    assert.deepStrictEqual(actual.creditCards[0]!.debts, [{ currency: 'USD', amountCents: 25, costBasisCents: 125_000 }])
  }
})

function seedMinimalUser(sqlite: ReturnType<typeof openTestDb>['sqlite'], productId?: string) {
  sqlite.exec(`
    insert into user (id, name, email, email_verified, created_at, updated_at) values ('user-diff', 'A', 'a@t.co', 1, 0, 0);
    insert into category (id, user_id, name, kind, created_at) values ('c-exp', 'user-diff', 'E', 'expense', 0), ('c-inc', 'user-diff', 'I', 'income', 0);
    insert into bank (id, user_id, name, created_at) values ('b1', 'user-diff', 'B', 0);
    insert into bank_account (id, user_id, bank_id, name, created_at) values ('ba1', 'user-diff', 'b1', 'A', 0);
    ${productId ? `insert into product (id, user_id, bank_account_id, type, name, currency, created_at) values ('${productId}', 'user-diff', 'ba1', 'savings', 'P', 'COP', 0);` : ''}
  `)
}

function seedSharedSources(sqlite: ReturnType<typeof openTestDb>['sqlite']) {
  seedMinimalUser(sqlite, 'shared')
  sqlite.exec(`
    insert into cash_wallet (id, user_id, name, currency, created_at) values ('shared', 'user-diff', 'W', 'COP', 0);
    insert into card (id, user_id, product_id, kind, name, credit_limit_cents, created_at) values ('shared', 'user-diff', 'shared', 'credit', 'CC', 1000000, 0);
  `)
}

function trackD1(d1: D1Database, onStandalone?: () => void, onAfterBatch?: () => void) {
  const stats = { batchCalls: 0, lastBatchSize: 0, standaloneCalls: 0, totalStatements: 0 }
  const wrap = <T>(fn: () => Promise<T>) => () => {
    stats.standaloneCalls++
    stats.totalStatements++
    onStandalone?.()
    return fn()
  }
  const proxy = {
    prepare: (q: string) => ({
      bind: (...p: unknown[]) => {
        const b = d1.prepare(q).bind(...p)
        return { ...b, all: wrap(() => b.all()), raw: wrap(() => b.raw()), run: wrap(() => b.run()), first: wrap(() => b.first()) }
      },
    }),
    batch: async (stmts: unknown[]) => {
      stats.batchCalls++
      stats.lastBatchSize = stmts.length
      stats.totalStatements += stmts.length
      const res = await d1.batch(stmts as never)
      onAfterBatch?.()
      return res
    },
    exec: (q: string) => d1.exec(q),
  } as unknown as D1Database
  return { proxy, stats }
}

test('getBalances matches getLedger on simultaneous foreign receipts hitting zero debt regardless of insertion order', async () => {
  for (const reverseInsert of [false, true]) {
    const { sqlite, d1 } = openTestDb()
    seedMinimalUser(sqlite, 'p1')
    sqlite.exec(`
      insert into card (id, user_id, product_id, kind, name, credit_limit_cents, created_at) values ('cc1', 'user-diff', 'p1', 'credit', 'CC', 1000000, 0);
      insert into "transaction" (id, user_id, type, amount_cents, currency, primary_amount_cents, card_id, category_id, occurred_at)
      values ('tx1', 'user-diff', 'expense', 100, 'USD', 100000, 'cc1', 'c-exp', ${BASE + DAY});
    `)
    const rows = [
      `('tr-z', 'user-diff', 'p1', 'cc1', 85000, 'COP', 100, 'USD', 85000, ${BASE + 3 * DAY}, ${BASE + 2 * DAY})`,
      `('tr-a', 'user-diff', 'p1', 'cc1', 75000, 'COP', 100, 'USD', 75000, ${BASE + DAY}, ${BASE + 2 * DAY})`,
    ]
    if (reverseInsert) rows.reverse()
    sqlite.exec(`
      insert into transfer (id, user_id, from_product_id, to_card_id, sent_amount_cents, sent_currency, received_amount_cents, received_currency, cost_basis_cents, sent_at, received_at)
      values ${rows.join(', ')};
    `)
    const db = createDb(d1)
    const now = new Date(BASE + 10 * DAY)
    const expected = computeBalancesAt({ ...(await getLedger(db, USER_ID)), at: now })
    const actual = await getBalances(db, USER_ID, undefined, now)
    assert.deepStrictEqual(actual, expected)
    // Deterministic id order runs tr-a first (100 - 100 = 0, resetting basis), leaving tr-z (-100 / -85000).
    assert.deepStrictEqual(actual.creditCards[0]!.debts, [{ currency: 'USD', amountCents: -100, costBasisCents: -85_000 }])
  }
})

test('getBalances keeps product, cash_wallet, and card separate when sharing an ID with zero observed adjustments', async () => {
  const { sqlite, d1 } = openTestDb()
  seedSharedSources(sqlite)
  sqlite.exec(`
    insert into "transaction" (id, user_id, type, amount_cents, currency, product_id, cash_wallet_id, card_id, category_id, occurred_at)
    values ('t1', 'user-diff', 'expense', 389950, 'COP', 'shared', null, null, 'c-exp', ${BASE + DAY}),
           ('t2', 'user-diff', 'income', 77, 'COP', null, 'shared', null, 'c-inc', ${BASE + DAY}),
           ('t3', 'user-diff', 'expense', 1200, 'COP', null, null, 'shared', 'c-exp', ${BASE + DAY});
  `)
  const db = createDb(d1)
  const now = new Date(BASE + 10 * DAY)
  const expected = computeBalancesAt({ ...(await getLedger(db, USER_ID)), at: now })
  const actual = await getBalances(db, USER_ID, undefined, now)
  assert.deepStrictEqual(actual, expected)
  assert.equal(actual.accounts.find((a) => a.ref.type === 'product')!.balanceCents, -389_950)
  assert.equal(actual.accounts.find((a) => a.ref.type === 'cash_wallet')!.balanceCents, 77)
  assert.equal(actual.creditCards[0]!.totalCents, 1_200)
})

test('getBalances reads adjustments and anchored aggregations in one atomic batch snapshot', async () => {
  const { sqlite, d1 } = openTestDb()
  seedMinimalUser(sqlite, 'p1')
  sqlite.exec(`
    insert into "transaction" (id, user_id, type, amount_cents, currency, product_id, category_id, occurred_at)
    values ('t1', 'user-diff', 'income', 50, 'COP', 'p1', 'c-inc', ${BASE + DAY});
  `)
  const { proxy, stats } = trackD1(d1, () => {
    sqlite.exec(`insert or ignore into balance_adjustment (id, user_id, product_id, currency, observed_balance_cents, delta_cents, adjusted_at) values ('a-race', 'user-diff', 'p1', 'COP', 100, 50, ${BASE + 2 * DAY})`)
  })
  const now = new Date(BASE + 10 * DAY)
  const beforeWrite = await getBalances(createDb(proxy), USER_ID, undefined, now)
  assert.deepStrictEqual(stats, { batchCalls: 1, lastBatchSize: 11, standaloneCalls: 0, totalStatements: 11 })
  assert.equal(beforeWrite.accounts[0]!.balanceCents, 50)

  sqlite.exec(`insert into balance_adjustment (id, user_id, product_id, currency, observed_balance_cents, delta_cents, adjusted_at) values ('a-after', 'user-diff', 'p1', 'COP', 100, 50, ${BASE + 2 * DAY})`)
  assert.equal((await getBalances(createDb(proxy), USER_ID, undefined, now)).accounts[0]!.balanceCents, 100)
})

test('getBalances runs one atomic batch for adjusted foreign + mixed debts without split-brain on concurrent payment', async () => {
  const { sqlite, d1 } = openTestDb()
  seedMinimalUser(sqlite, 'p1')
  const insCard = sqlite.prepare(`insert into card (id, user_id, product_id, kind, name, credit_limit_cents, created_at) values (?, 'user-diff', 'p1', 'credit', ?, 10000000, ?)`)
  const insTx = sqlite.prepare(`insert into "transaction" (id, user_id, type, amount_cents, currency, primary_amount_cents, card_id, category_id, occurred_at) values (?, 'user-diff', 'expense', ?, ?, ?, ?, 'c-exp', ?)`)
  const insTr = sqlite.prepare(`insert into transfer (id, user_id, from_product_id, to_card_id, sent_amount_cents, sent_currency, received_amount_cents, received_currency, cost_basis_cents, sent_at, received_at) values (?, 'user-diff', 'p1', ?, 100000, 'COP', 25, ?, 100000, ?, ?)`)
  const insAdj = sqlite.prepare(`insert into balance_adjustment (id, user_id, card_id, currency, observed_balance_cents, delta_cents, adjusted_at) values (?, 'user-diff', ?, ?, ?, ?, ?)`)
  for (let c = 0; c < 3; c++) {
    insCard.run(`cc-${c}`, `CC ${c}`, c)
    insTx.run(`tx-${c}-COP`, 10_000, 'COP', null, `cc-${c}`, BASE + DAY)
    for (const cur of ['USD', 'EUR', 'GBP', 'JPY', 'MXN']) {
      insTx.run(`tx-${c}-${cur}`, 100, cur, 360_000, `cc-${c}`, BASE + 2 * DAY)
      insTr.run(`tr-${c}-${cur}`, `cc-${c}`, cur, BASE + 3 * DAY, BASE + 3 * DAY)
      insAdj.run(`adj-${c}-${cur}`, `cc-${c}`, cur, 100, 25, BASE + 4 * DAY)
    }
  }
  const now = new Date(BASE + 10 * DAY)
  const expectedBefore = computeBalancesAt({ ...(await getLedger(createDb(d1), USER_ID, 'tr-0-USD')), at: now })
  // Simulate a concurrent foreign-card payment committing right after the first batch finishes.
  const { proxy, stats } = trackD1(d1, undefined, () => {
    sqlite.exec(`insert or ignore into transfer (id, user_id, from_product_id, to_card_id, sent_amount_cents, sent_currency, received_amount_cents, received_currency, cost_basis_cents, sent_at, received_at) values ('tr-race', 'user-diff', 'p1', 'cc-0', 100000, 'COP', 25, 'USD', 100000, ${BASE + 5 * DAY}, ${BASE + 5 * DAY})`)
  })
  const actualBefore = await getBalances(createDb(proxy), USER_ID, 'tr-0-USD', now)
  // 15 adjusted foreign pairs + mixed domestic/foreign debts must run in ONE atomic batch (0 Wave 2 / standalone queries).
  assert.deepStrictEqual(stats, { batchCalls: 1, lastBatchSize: 11, standaloneCalls: 0, totalStatements: 11 })
  assert.deepStrictEqual(actualBefore, expectedBefore)
  // A follow-up read after the concurrent payment sees both account and foreign debt updated atomically.
  const after = await getBalances(createDb(d1), USER_ID, 'tr-0-USD', now)
  assert.equal(after.accounts[0]!.balanceCents, expectedBefore.accounts[0]!.balanceCents - 100_000)
  const usdBefore = expectedBefore.creditCards[0]!.debts.find((d) => d.currency === 'USD')!
  const usdAfter = after.creditCards[0]!.debts.find((d) => d.currency === 'USD')!
  assert.deepStrictEqual(usdAfter, { currency: 'USD', amountCents: usdBefore.amountCents - 25, costBasisCents: usdBefore.costBasisCents! - 100_000 })
})
