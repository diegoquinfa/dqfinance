import { and, eq, isNull, lt, lte, or, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { todayIn } from '../../shared/dates'
import { fromCents } from '../../shared/money'
import { shiftDay } from '../calendar/calendar-days'
import { recurringExpense } from '../recurring-expenses/recurring-expense.schema'
import { requireSettings, type Settings } from '../settings/get-settings'
import { isAnnounced } from './announcement-rule'
import { billDeliveryId, deliverWebhook } from './deliver-webhook'
import { refuseGuest } from './webhooks'
import { webhook } from './webhook.schema'

/** Matches Workers' 6 simultaneous outgoing connections per isolate. */
const WEBHOOK_CONCURRENCY = 6
/** Leaves headroom under Cloudflare Workers' 50-subrequest per-invocation cap. */
export const MAX_WEBHOOK_SUBREQUESTS = 40
const DAY_MS = 86_400_000

export type DueCheck = {
  /**
   * Due, unannounced bills evaluated for active webhooks in this check (`0` when no active
   * webhooks exist or reminders are disabled; capped to fit the per-run subrequest budget).
   */
  bills: number
  /** The calls that reached their endpoint. */
  delivered: number
  /** The calls that did not, identified by webhook id (never full URL) and reason. */
  failures: string[]
}

export type BillDeliveryTarget = {
  userId: string
  bill: typeof recurringExpense.$inferSelect
  hooks: Pick<typeof webhook.$inferSelect, 'id' | 'url' | 'secret'>[]
}

type DeliveryJob = {
  target: BillDeliveryTarget
  hook: BillDeliveryTarget['hooks'][number]
  payload: unknown
  deliveryId: string
}

/**
 * Single orchestration boundary for due-bill webhook announcements, called from
 * `POST /api/webhooks/check` and the web shell on load (cron uses `deliverBillWebhooks` and
 * `markBillsAnnounced` directly for cross-user batching).
 *
 * Checks active webhooks before reading settings or bills so users with no active hooks spend
 * zero extra queries on page load; `bills` therefore reports `0` when no active webhooks exist.
 * At most `maxSubrequests` webhook calls are scheduled per run (complete bills only, rotated by
 * UTC day when the backlog exceeds the budget so stuck bills cannot starve later ones). Marks
 * `notifiedOn = nextDueOn` only after every active hook received the delivery; with no active
 * hooks, or if any hook fails, `notifiedOn` stays open.
 */
export async function checkDueBills(
  db: Db,
  userId: string,
  cronSettings?: Pick<Settings, 'timezone' | 'reminderLeadDays'>,
  maxSubrequests = MAX_WEBHOOK_SUBREQUESTS,
): Promise<DueCheck> {
  // Cron already joined the user and loaded settings; HTTP callers still check both here.
  if (!cronSettings) await refuseGuest(db, userId)
  const hooks = await db
    .select({ id: webhook.id, url: webhook.url, secret: webhook.secret })
    .from(webhook)
    .where(and(eq(webhook.userId, userId), eq(webhook.active, true)))
  if (hooks.length === 0) return { bills: 0, delivered: 0, failures: [] }

  const settings = cronSettings ?? (await requireSettings(db, userId))
  const leadDays = settings.reminderLeadDays
  if (leadDays === null || leadDays <= 0) return { bills: 0, delivered: 0, failures: [] }

  const today = todayIn(settings.timezone)
  const until = shiftDay(today, leadDays)
  const bills = await db
    .select()
    .from(recurringExpense)
    .where(
      and(
        eq(recurringExpense.userId, userId),
        eq(recurringExpense.active, true),
        lte(recurringExpense.nextDueOn, until),
        or(
          isNull(recurringExpense.notifiedOn),
          lt(recurringExpense.notifiedOn, recurringExpense.nextDueOn),
        ),
      ),
    )
  if (bills.length === 0) return { bills: 0, delivered: 0, failures: [] }
  bills.sort((a, b) =>
    a.nextDueOn < b.nextDueOn ? -1 : a.nextDueOn > b.nextDueOn ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )
  const maxBills = Math.max(0, Math.floor(maxSubrequests / hooks.length))
  if (maxBills === 0) return { bills: 0, delivered: 0, failures: [] }
  const day = Math.floor(Date.now() / DAY_MS)
  const start = bills.length > maxBills ? ((day % bills.length) + bills.length) % bills.length : 0
  const selected =
    start === 0
      ? bills.slice(0, maxBills)
      : [...bills.slice(start), ...bills.slice(0, start)].slice(0, maxBills)

  const { delivered, failures, announced } = await deliverBillWebhooks(
    selected.map((bill) => ({ userId, bill, hooks })),
  )
  await markBillsAnnounced(db, announced)
  return { bills: selected.length, delivered, failures }
}

/**
 * Delivers `bill.due` calls with bounded concurrency and a per-hook circuit breaker: the first
 * call to each hook probes it, and a network/timeout failure (`status === 0`) fails its remaining
 * bills in this run immediately without repeating the wait.
 */
export async function deliverBillWebhooks(targets: BillDeliveryTarget[]): Promise<{
  delivered: number
  failures: string[]
  userFailures: Map<string, string[]>
  announced: [id: string, dueOn: string, userId: string][]
}> {
  const occurredAt = new Date().toISOString()
  const jobs: DeliveryJob[] = []
  for (const target of targets) {
    if (target.hooks.length === 0) continue
    const { bill } = target
    const payload = {
      event: 'bill.due',
      occurredAt,
      bill: {
        id: bill.id,
        name: bill.name,
        amount: fromCents(bill.amountCents),
        currency: bill.currency,
        dueOn: bill.nextDueOn,
      },
    }
    const deliveryId = billDeliveryId(bill.id, bill.nextDueOn)
    for (const hook of target.hooks) jobs.push({ target, hook, payload, deliveryId })
  }

  let delivered = 0
  const failures: string[] = []
  const userFailures = new Map<string, string[]>()
  const receivedByTarget = new Map<BillDeliveryTarget, number>()
  const recordFailure = (userId: string, hookId: string, reason: string) => {
    // Log hookId rather than hook.url so tokens in webhook paths or query strings never leak.
    const message = `${hookId}: ${reason}`
    failures.push(message)
    let list = userFailures.get(userId)
    if (!list) {
      list = []
      userFailures.set(userId, list)
    }
    list.push(message)
  }

  const runJob = async (job: DeliveryJob): Promise<string | undefined> => {
    let result: Awaited<ReturnType<typeof deliverWebhook>>
    try {
      result = await deliverWebhook(job.hook, 'bill.due', job.payload, job.deliveryId)
    } catch {
      result = { delivered: false, status: 0, error: 'request failed' }
    }
    if (result.delivered) {
      delivered++
      receivedByTarget.set(job.target, (receivedByTarget.get(job.target) ?? 0) + 1)
      return undefined
    }
    const reason = result.error ?? 'request failed'
    recordFailure(job.target.userId, job.hook.id, reason)
    // Only transport/timeout/invalid-URL failures trip the breaker; HTTP 5xx may be per-bill.
    return result.status === 0 ? reason : undefined
  }

  await new Promise<void>((resolveAll) => {
    const ready = jobs
    let head = 0
    const brokenHooks = new Map<string, string>()
    const healthyHooks = new Set<string>()
    const probingHooks = new Set<string>()
    const deferredByHook = new Map<string, DeliveryJob[]>()
    let active = 0

    const pump = () => {
      while (active < WEBHOOK_CONCURRENCY && head < ready.length) {
        const job = ready[head++]!
        if (head === ready.length) {
          ready.length = 0
          head = 0
        }
        const hookId = job.hook.id
        const tripped = brokenHooks.get(hookId)
        if (tripped !== undefined) {
          recordFailure(job.target.userId, hookId, tripped)
          continue
        }
        if (!healthyHooks.has(hookId) && probingHooks.has(hookId)) {
          let deferred = deferredByHook.get(hookId)
          if (!deferred) {
            deferred = []
            deferredByHook.set(hookId, deferred)
          }
          deferred.push(job)
          continue
        }
        const isProbe = !healthyHooks.has(hookId)
        if (isProbe) probingHooks.add(hookId)
        active++
        void runJob(job).then((deadReason) => {
          active--
          if (isProbe) {
            probingHooks.delete(hookId)
            const deferred = deferredByHook.get(hookId)
            deferredByHook.delete(hookId)
            if (deadReason !== undefined) {
              brokenHooks.set(hookId, deadReason)
              if (deferred) {
                for (const d of deferred) recordFailure(d.target.userId, hookId, deadReason)
              }
            } else {
              healthyHooks.add(hookId)
              if (deferred) ready.push(...deferred)
            }
          } else if (deadReason !== undefined) {
            brokenHooks.set(hookId, deadReason)
          }
          pump()
          if (active === 0 && head >= ready.length) resolveAll()
        })
      }
      if (active === 0 && head >= ready.length) resolveAll()
    }

    pump()
  })

  const announced: [id: string, dueOn: string, userId: string][] = []
  for (const target of targets) {
    const received = receivedByTarget.get(target) ?? 0
    if (isAnnounced(received, target.hooks.length)) {
      announced.push([target.bill.id, target.bill.nextDueOn, target.userId])
    }
  }
  return { delivered, failures, userFailures, announced }
}

/** Marks all fully delivered bills in one statement and one JSON bind, scoped by bill id and owner, never regressing `notifiedOn`. */
export async function markBillsAnnounced(
  db: Db,
  announced: [id: string, dueOn: string, userId: string][],
): Promise<void> {
  if (announced.length === 0) return
  await db.run(sql`
    update ${recurringExpense}
    set ${sql.identifier(recurringExpense.notifiedOn.name)} = delivered.value ->> 1
    from json_each(${JSON.stringify(announced)}) as delivered
    where ${recurringExpense.id} = (delivered.value ->> 0)
      and ${recurringExpense.userId} = (delivered.value ->> 2)
      and (${recurringExpense.notifiedOn} is null or ${recurringExpense.notifiedOn} < (delivered.value ->> 1))
  `)
}
