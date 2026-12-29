import { eq } from 'drizzle-orm'
import type { Context } from 'hono'
import type { AppEnv } from '../../app-env'
import type { Db } from '../../db'
import { session, user } from './auth.schema'

const SESSION_COOKIE_NAME = 'better-auth.session_token'
const SECURE_SESSION_COOKIE_NAME = `__Secure-${SESSION_COOKIE_NAME}`
const HMAC_ALGORITHM = { name: 'HMAC', hash: 'SHA-256' } as const
const encoder = new TextEncoder()

export type VerifiedSession = {
  user: {
    id: string
    role?: string | null
  }
}

/** Reads the first matching cookie value without allocating a Map for the whole header. */
function getCookie(header: string, name: string): string | null {
  let index = 0
  while (index < header.length) {
    const eqIdx = header.indexOf('=', index)
    if (eqIdx === -1) break
    let endIdx = header.indexOf(';', index)
    if (endIdx === -1) endIdx = header.length
    else if (endIdx < eqIdx) {
      index = header.lastIndexOf(';', eqIdx - 1) + 1
      continue
    }
    if (header.slice(index, eqIdx).trim() === name) {
      let value = header.slice(eqIdx + 1, endIdx).trim()
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1)
      }
      try {
        return decodeURIComponent(value)
      } catch {
        return null
      }
    }
    index = endIdx + 1
  }
  return null
}

async function verifyHmacSignature(token: string, base64Signature: string, secret: string): Promise<boolean> {
  let signatureBytes: Uint8Array<ArrayBuffer>
  try {
    const binary = atob(base64Signature)
    signatureBytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) signatureBytes[i] = binary.charCodeAt(i)
  } catch {
    return false
  }
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), HMAC_ALGORITHM, false, ['verify'])
  return crypto.subtle.verify(HMAC_ALGORITHM, key, signatureBytes, encoder.encode(token))
}

/**
 * Verifies a Better Auth signed session cookie directly against D1, skipping Better Auth
 * bootstrap (`mcp()` / `jwt()` init and `oauth_resource` / `jwks` queries) on REST routes.
 * Rolling session refresh stays on `/api/auth/get-session`; REST calls only validate expiry.
 */
export async function readSignedSession(
  db: Db,
  request: Request,
  secret: string | undefined,
): Promise<VerifiedSession | null> {
  if (!secret) return null
  const cookieHeader = request.headers.get('cookie')
  if (!cookieHeader) return null

  // Match Better Auth's cookie prefix rule: HTTPS origins use `__Secure-`, HTTP origins do not.
  const cookieName = request.url.startsWith('https://') ? SECURE_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME
  const signedValue = getCookie(cookieHeader, cookieName)
  if (!signedValue) return null

  const dot = signedValue.lastIndexOf('.')
  if (dot <= 0 || dot === signedValue.length - 1) return null

  const token = signedValue.slice(0, dot)
  const signature = signedValue.slice(dot + 1)
  if (!(await verifyHmacSignature(token, signature, secret))) return null

  const [row] = await db
    .select({
      userId: user.id,
      role: user.role,
      banned: user.banned,
      banExpires: user.banExpires,
      expiresAt: session.expiresAt,
    })
    .from(session)
    .innerJoin(user, eq(user.id, session.userId))
    .where(eq(session.token, token))
    .limit(1)

  const now = Date.now()
  if (!row || row.expiresAt.getTime() <= now) return null
  if (row.banned && (!row.banExpires || row.banExpires.getTime() > now)) return null

  return { user: { id: row.userId, role: row.role } }
}

/** Resolves the session via an injected `auth` instance (tests) or the fast cookie path (REST). */
export async function resolveRequestSession(c: Context<AppEnv>): Promise<VerifiedSession | null> {
  if (c.var.auth) {
    return c.var.auth.api.getSession({ headers: c.req.raw.headers })
  }
  return readSignedSession(c.var.db, c.req.raw, c.env?.BETTER_AUTH_SECRET)
}
