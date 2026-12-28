import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../../app-env'
import { AppError } from '../../shared/errors'
import { resolveRequestSession } from './session-cookie'

// Cookie-session guard for the web app's REST routes. MCP traffic uses OAuth bearer tokens instead (see features/mcp).
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const session = await resolveRequestSession(c)
  if (!session) throw new AppError('unauthorized', 401)
  c.set('userId', session.user.id)
  await next()
})
