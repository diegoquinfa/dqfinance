import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import type { AppEnv } from './app-env'
import { createDb, schema } from './db'
import { accountsRoutes } from './features/accounts/accounts.routes'
import { adminRoutes } from './features/admin/admin.routes'
import { createDbAuthAccess } from './features/admin/auth-access'
import { createAuth } from './features/auth/auth'
import { authConfigRoutes } from './features/auth/auth-config.routes'
import { calendarRoutes } from './features/calendar/calendar.routes'
import { balanceAdjustmentsRoutes } from './features/balance-adjustments/balance-adjustments.routes'
import { balancesRoutes } from './features/balances/balances.routes'
import { budgetsRoutes } from './features/budgets/budgets.routes'
import { categoriesRoutes } from './features/categories/categories.routes'
import { counterpartiesRoutes } from './features/counterparties/counterparties.routes'
import { demoRoutes } from './features/demo/demo.routes'
import { guestDataHandoff } from './features/demo/move-guest-data.ts'
import { documentsRoutes } from './features/documents/documents.routes'
import { mcpRoutes } from './features/mcp/mcp.routes'
import { onboardingRoutes } from './features/onboarding/onboarding.routes'
import { pushRoutes } from './features/push/push.routes'
import { getWaitUntil } from './features/push/send-push'
import { recurringExpensesRoutes } from './features/recurring-expenses/recurring-expenses.routes'
import { cardStatementsRoutes } from './features/card-statements/card-statements.routes'
import { expectedIncomesRoutes } from './features/expected-incomes/expected-incomes.routes'
import { savingsGoalsRoutes } from './features/savings-goals/savings-goals.routes'
import { settingsRoutes } from './features/settings/settings.routes'
import { spendingRoutes } from './features/spending/spending.routes'
import { transactionsRoutes } from './features/transactions/transactions.routes'
import { transfersRoutes } from './features/transfers/transfers.routes'
import { webhooksRoutes } from './features/webhooks/webhooks.routes'
import { onError } from './shared/http'
import { resolveLocale } from './shared/locale'

// Public routes that need no Better Auth bootstrap; DB is wired only when bound so env-less tests work.
const publicRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    if (c.env?.DB) c.set('db', createDb(c.env.DB))
    await next()
  })
  .route('/api/auth-config', authConfigRoutes)

// Better Auth starts D1 I/O on init (oauth_resource, jwks), so build it per request only on routes that need it.
const attachAuth = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.var.auth) {
    const db = c.var.db
    c.set(
      'auth',
      createAuth(
        c.env,
        new URL(c.req.url).origin,
        drizzleAdapter(db, { provider: 'sqlite', schema }),
        guestDataHandoff(db),
        createDbAuthAccess(db, c.env),
        getWaitUntil(c),
      ),
    )
  }
  await next()
})

// Routes that require per-request DB and locale context; REST routes verify session cookies directly.
const bootstrappedRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    c.set('db', createDb(c.env.DB))
    c.set('locale', resolveLocale(c.req.header('accept-language')))
    c.set('requestId', c.req.header('cf-ray') ?? crypto.randomUUID())
    await next()
  })
  .use('/api/auth/*', attachAuth)
  .use('/.well-known/*', attachAuth)
  .use('/mcp/*', attachAuth)
  // Better Auth serves sign-in, OAuth 2.1 endpoints, JWKS and the RFC 8414 / RFC 9728 discovery documents.
  .on(['GET', 'POST'], ['/api/auth/*', '/.well-known/*'], (c) => c.var.auth.handler(c.req.raw))
  .route('/api/admin', adminRoutes)
  .route('/api/settings', settingsRoutes)
  .route('/api/onboarding', onboardingRoutes)
  .route('/api/accounts', accountsRoutes)
  .route('/api/balances', balancesRoutes)
  .route('/api/categories', categoriesRoutes)
  .route('/api/counterparties', counterpartiesRoutes)
  .route('/api/transactions', transactionsRoutes)
  .route('/api/transfers', transfersRoutes)
  .route('/api/documents', documentsRoutes)
  .route('/api/balance-adjustments', balanceAdjustmentsRoutes)
  .route('/api/recurring-expenses', recurringExpensesRoutes)
  .route('/api/calendar', calendarRoutes)
  .route('/api/card-statements', cardStatementsRoutes)
  .route('/api/incomes', expectedIncomesRoutes)
  .route('/api/savings', savingsGoalsRoutes)
  .route('/api/spending', spendingRoutes)
  .route('/api/webhooks', webhooksRoutes)
  .route('/api/budgets', budgetsRoutes)
  .route('/api/push-subscriptions', pushRoutes)
  .route('/api/demo', demoRoutes)
  .route('/mcp', mcpRoutes)

const app = new Hono<AppEnv>().route('/', publicRoutes).route('/', bootstrappedRoutes).onError(onError)

export { createDb } from './db'
export { runScheduled } from './features/scheduled/run-scheduled'

export type AppType = typeof app

export default app
