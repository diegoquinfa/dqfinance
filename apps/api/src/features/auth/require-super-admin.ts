import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../../app-env'
import { AppError } from '../../shared/http'
import { resolveRequestSession } from './session-cookie'

/** Session guard for super_admin-only REST routes under /api/admin/*. */
export const requireSuperAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const session = await resolveRequestSession(c)
  if (!session) throw new AppError('unauthorized', 401)
  if (session.user.role !== 'super_admin') throw new AppError('forbidden', 403)
  c.set('userId', session.user.id)
  await next()
})
