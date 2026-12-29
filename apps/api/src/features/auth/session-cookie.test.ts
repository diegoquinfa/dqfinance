import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryAdapter, type MemoryDB } from 'better-auth/adapters/memory'
import { openTestDb } from '../../test/fake-d1.ts'
import '../../test/ts-imports.ts'

const { createDb } = await import('../../db.ts')
const { createAuth } = await import('./auth.ts')
const { readSignedSession } = await import('./session-cookie.ts')
const { default: app } = await import('../../index.ts')

const secret = 'test-secret-that-is-long-enough-for-the-tests'

function emptyMemoryDb(): MemoryDB {
  return {
    user: [],
    session: [],
    account: [],
    verification: [],
    oauthApplication: [],
    oauthAccessToken: [],
    oauthConsent: [],
    oauthResource: [],
    rateLimit: [],
  }
}

async function signCookie(origin: string, sqlite: ReturnType<typeof openTestDb>['sqlite'], opts?: { role?: string; isAnonymous?: boolean }) {
  const mem = emptyMemoryDb()
  const auth = createAuth(
    { BETTER_AUTH_SECRET: secret } as Parameters<typeof createAuth>[0],
    origin,
    memoryAdapter(mem),
  )
  const res = opts?.isAnonymous
    ? await auth.api.signInAnonymous({ returnHeaders: true })
    : await auth.api.signUpEmail({
        body: {
          name: 'Ana',
          email: 'ana@app.test',
          password: 'longenough1',
          confirmPassword: 'longenough1',
        } as never,
        returnHeaders: true,
      })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!
  const userRow = (mem.user as Array<Record<string, unknown>>)[0]!
  const sessionRow = (mem.session as Array<Record<string, unknown>>)[0]!
  const role = opts?.role ?? (userRow.role as string | null) ?? 'user'
  const isAnon = opts?.isAnonymous ? 1 : 0
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, email_verified, role, is_anonymous, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
    )
    .run(String(userRow.id), String(userRow.name), String(userRow.email), role, isAnon, Date.now(), Date.now())
  sqlite
    .prepare(
      `INSERT INTO session (id, token, user_id, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(String(sessionRow.id), String(sessionRow.token), String(userRow.id), Date.now() + 60_000, Date.now(), Date.now())
  return { cookie, userId: String(userRow.id), token: String(sessionRow.token), sessionId: String(sessionRow.id) }
}

function countD1(d1: D1Database) {
  let count = 0
  const sqls: string[] = []
  const tracked = {
    prepare(sql: string) {
      const stmt = d1.prepare(sql)
      return {
        bind(...params: unknown[]) {
          const bound = stmt.bind(...params)
          const wrap = <T extends (...args: never[]) => Promise<unknown>>(fn: T): T =>
            (async (...args: never[]) => {
              count += 1
              sqls.push(sql)
              return fn(...args)
            }) as T
          return {
            all: wrap(bound.all.bind(bound)),
            raw: wrap(bound.raw.bind(bound)),
            run: wrap(bound.run.bind(bound)),
            first: wrap(bound.first.bind(bound)),
          }
        },
      }
    },
  } as unknown as D1Database
  return { tracked, getCount: () => count, getSqls: () => sqls, reset: () => { count = 0; sqls.length = 0 } }
}

test('readSignedSession accepts valid HTTPS and HTTP Better Auth cookies in one query', async (t) => {
  for (const origin of ['https://app.test', 'http://localhost:3000']) {
    const { sqlite, d1 } = openTestDb()
    t.after(() => sqlite.close())
    const { cookie, userId } = await signCookie(origin, sqlite)
    const counter = countD1(d1)
    const db = createDb(counter.tracked)

    const result = await readSignedSession(
      db,
      new Request(`${origin}/api/settings`, { headers: { cookie: `other=1; ${cookie}; tail=2` } }),
      secret,
    )
    assert.deepEqual(result, { user: { id: userId, role: 'user' } })
    assert.equal(counter.getCount(), 1)
  }
})

test('readSignedSession accepts quoted cookies, anonymous guests, and super_admin roles', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  const { cookie, userId } = await signCookie('https://app.test', sqlite, { role: 'super_admin', isAnonymous: true })
  const [name, ...rest] = cookie.split('=')
  const quoted = `${name}="${rest.join('=')}"`
  const db = createDb(d1)

  const result = await readSignedSession(
    db,
    new Request('https://app.test/api/admin/users', { headers: { cookie: quoted } }),
    secret,
  )
  assert.deepEqual(result, { user: { id: userId, role: 'super_admin' } })
})

test('readSignedSession rejects missing, malformed, tampered, and wrong-secret cookies with zero D1 queries', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  const { cookie } = await signCookie('https://app.test', sqlite)
  const counter = countD1(d1)
  const db = createDb(counter.tracked)

  const badCookies = [
    undefined,
    'other=value',
    '__Secure-better-auth.session_token=nodot',
    '__Secure-better-auth.session_token=.sig',
    '__Secure-better-auth.session_token=tok.',
    '__Secure-better-auth.session_token=%E0%A4%A',
    '__Secure-better-auth.session_token=tok.not!base64!',
    cookie.slice(0, -2) + (cookie.endsWith('A') ? 'B' : 'A'),
    cookie.replace('=', '=x'),
    // Wrong prefix for HTTPS origin
    cookie.replace('__Secure-', ''),
  ]

  for (const header of badCookies) {
    counter.reset()
    const headers: Record<string, string> = header ? { cookie: header } : {}
    const result = await readSignedSession(db, new Request('https://app.test/api/settings', { headers }), secret)
    assert.equal(result, null, `expected null for cookie: ${header}`)
    assert.equal(counter.getCount(), 0, `expected 0 D1 queries for cookie: ${header}`)
  }

  // Wrong secret and missing secret also fail closed with zero queries
  counter.reset()
  assert.equal(
    await readSignedSession(db, new Request('https://app.test/api/settings', { headers: { cookie } }), 'wrong-secret'),
    null,
  )
  assert.equal(
    await readSignedSession(db, new Request('https://app.test/api/settings', { headers: { cookie } }), undefined),
    null,
  )
  assert.equal(counter.getCount(), 0)
})

test('readSignedSession rejects expired sessions and active bans, allows expired bans', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  const { cookie, userId, sessionId } = await signCookie('https://app.test', sqlite)
  const db = createDb(d1)
  const req = () => new Request('https://app.test/api/settings', { headers: { cookie } })

  // Permanent ban
  sqlite.prepare('UPDATE user SET banned = 1, ban_expires = NULL WHERE id = ?').run(userId)
  assert.equal(await readSignedSession(db, req(), secret), null)

  // Active temporary ban
  sqlite.prepare('UPDATE user SET banned = 1, ban_expires = ? WHERE id = ?').run(Date.now() + 60_000, userId)
  assert.equal(await readSignedSession(db, req(), secret), null)

  // Expired temporary ban
  sqlite.prepare('UPDATE user SET banned = 1, ban_expires = ? WHERE id = ?').run(Date.now() - 1_000, userId)
  assert.deepEqual(await readSignedSession(db, req(), secret), { user: { id: userId, role: 'user' } })

  // Expired session
  sqlite.prepare('UPDATE session SET expires_at = ? WHERE id = ?').run(Date.now() - 1_000, sessionId)
  assert.equal(await readSignedSession(db, req(), secret), null)
})

test('app skips oauth_resource/jwks on REST, inits Better Auth once on /mcp, and caps /get-session at 300/min', async (t) => {
  const { sqlite, d1 } = openTestDb()
  t.after(() => sqlite.close())
  const counter = countD1(d1)
  const env = { DB: counter.tracked, BETTER_AUTH_SECRET: secret } as CloudflareBindings
  const origin = 'https://app.test'

  const signUp = await app.request(
    new Request(`${origin}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.0.0.1' },
      body: JSON.stringify({ name: 'Ana', email: 'ana@app.test', password: 'longenough1', confirmPassword: 'longenough1' }),
    }),
    {},
    env,
  )
  assert.equal(signUp.status, 200)
  const cookie = signUp.headers.get('set-cookie')!.split(';')[0]!

  // REST route runs zero oauth_resource / jwks queries
  counter.reset()
  const settings = await app.request(new Request(`${origin}/api/settings`, { headers: { cookie } }), {}, env)
  assert.equal(settings.status, 200)
  const sqlJoined = counter.getSqls().join('\n')
  assert.ok(!sqlJoined.includes('oauth_resource'), `unexpected oauth_resource query: ${sqlJoined}`)
  assert.ok(!sqlJoined.includes('jwks'), `unexpected jwks query: ${sqlJoined}`)

  // Super admin guard still allows the bootstrapped first super_admin and rejects unauth
  const adminUnauth = await app.request(new Request(`${origin}/api/admin/settings`), {}, env)
  assert.equal(adminUnauth.status, 401)
  const adminOk = await app.request(new Request(`${origin}/api/admin/settings`, { headers: { cookie } }), {}, env)
  assert.equal(adminOk.status, 200)

  // Non-super-admin is refused with 403
  sqlite.exec(`UPDATE user SET role = 'user'`)
  const adminDenied = await app.request(new Request(`${origin}/api/admin/settings`, { headers: { cookie } }), {}, env)
  assert.equal(adminDenied.status, 403)

  // OAuth discovery and MCP routes still attach Better Auth
  const discovery = await app.request(
    new Request(`${origin}/.well-known/oauth-authorization-server/api/auth`),
    {},
    env,
  )
  assert.equal(discovery.status, 200)
  const resourceMeta = await app.request(
    new Request(`${origin}/.well-known/oauth-protected-resource/mcp`),
    {},
    env,
  )
  assert.equal(resourceMeta.status, 200)
  // /mcp attaches Better Auth once (not twice via overlapping /mcp and /mcp/* middleware)
  counter.reset()
  const mcpUnauth = await app.request(new Request(`${origin}/mcp`, { method: 'POST' }), {}, env)
  assert.equal(mcpUnauth.status, 401)
  const mcpOauthResourceQueries = counter.getSqls().filter((sql) => sql.includes('oauth_resource'))
  assert.equal(
    mcpOauthResourceQueries.length,
    1,
    `expected exactly 1 oauth_resource query on /mcp, got ${mcpOauthResourceQueries.length}`,
  )

  // 65 rapid /get-session calls pass (above the default 60/min) while still tracking rate limits up to 300/min
  for (let i = 0; i < 65; i++) {
    const res = await app.request(
      new Request(`${origin}/api/auth/get-session`, { headers: { cookie, 'cf-connecting-ip': '10.0.0.9' } }),
      {},
      env,
    )
    assert.equal(res.status, 200, `expected 200 on get-session #${i + 1}, got ${res.status}`)
  }

  const bucket = sqlite
    .prepare(`SELECT key, count FROM rate_limit WHERE key LIKE '%10.0.0.9%'`)
    .get() as { key: string; count: number } | undefined
  assert.ok(bucket, 'expected rate_limit row to be recorded for /get-session')
  assert.equal(bucket.count, 65)

  // Reaching the 300/min dedicated cap enforces HTTP 429
  sqlite.prepare('UPDATE rate_limit SET count = 299 WHERE key = ?').run(bucket.key)
  const atCap = await app.request(
    new Request(`${origin}/api/auth/get-session`, { headers: { cookie, 'cf-connecting-ip': '10.0.0.9' } }),
    {},
    env,
  )
  assert.equal(atCap.status, 200)
  const overCap = await app.request(
    new Request(`${origin}/api/auth/get-session`, { headers: { cookie, 'cf-connecting-ip': '10.0.0.9' } }),
    {},
    env,
  )
  assert.equal(overCap.status, 429)
})
