import { and, eq, gt, inArray, isNull, lt, lte, notExists, or, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { Db } from '../../db'
import { todayIn } from '../../shared/dates'
import { log } from '../../shared/log'
import { session, user } from '../auth/auth.schema'
import { shiftDay } from '../calendar/calendar-days'
import { guestOwnedTables } from '../demo/move-guest-data'
import { recurringExpense } from '../recurring-expenses/recurring-expense.schema'
import { userSettings } from '../settings/settings.schema'
import {
  deliverBillWebhooks,
  markBillsAnnounced,
  MAX_WEBHOOK_SUBREQUESTS,
  type BillDeliveryTarget,
} from '../webhooks/check-due-bills'
import { webhook } from '../webhooks/webhook.schema'
import { guestCutoff } from './guest-retention'

/** Per-invocation webhook subrequest budget, keeping headroom under Workers' 50-subrequest limit. */
export const MAX_SCHEDULED_SUBREQUESTS = MAX_WEBHOOK_SUBREQUESTS

const DAY_MS = 86_400_000
const mod = (n: number, len: number) => ((n % len) + len) % len
const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))

/**
 * The daily run (the cron in wrangler.jsonc). It deletes the guests past their retention (skipping
 * the 22-table delete batch on idle days), then checks due bills across all eligible users in bulk
 * using bounded concurrent webhook delivery, a per-run subrequest budget with fair cross-user
 * round-robin, and a single batched `notifiedOn` update.
 */
export async function runScheduled(
  db: Db,
  now = new Date(),
  maxSubrequests = MAX_SCHEDULED_SUBREQUESTS,
) {
  try {
    await deleteAbandonedGuests(db, now)
  } catch (error) {
    log.error('scheduled.guest_delete_failed', { job: 'guest_cleanup', error })
  }

  try {
    await checkAllDueBills(db, now, maxSubrequests)
  } catch (error) {
    log.error('scheduled.bill_check_failed', { job: 'due_bills', error })
  }
}

async function checkAllDueBills(db: Db, now: Date, maxSubrequests: number) {
  const eligibleFilter = and(
    eq(webhook.active, true),
    gt(userSettings.reminderLeadDays, 0),
    or(eq(user.isAnonymous, false), isNull(user.isAnonymous)),
  )
  // One query loads all eligible users and their active hooks with zero user-ID bind variables.
  const hookRows = await db
    .select({
      id: webhook.id,
      userId: webhook.userId,
      url: webhook.url,
      secret: webhook.secret,
      timezone: userSettings.timezone,
      reminderLeadDays: userSettings.reminderLeadDays,
    })
    .from(webhook)
    .innerJoin(userSettings, eq(userSettings.userId, webhook.userId))
    .innerJoin(user, eq(user.id, webhook.userId))
    .where(eligibleFilter)
  if (hookRows.length === 0) return

  const todayByTz = new Map<string, string>()
  const byUser = new Map<string, { until: string; hooks: BillDeliveryTarget['hooks'] }>()
  const failedUsers = new Set<string>()
  let maxUntil = ''
  for (const row of hookRows) {
    if (failedUsers.has(row.userId)) continue
    let entry = byUser.get(row.userId)
    if (!entry) {
      let today = todayByTz.get(row.timezone)
      if (!today) {
        try {
          today = todayIn(row.timezone, now)
          todayByTz.set(row.timezone, today)
        } catch (error) {
          failedUsers.add(row.userId)
          log.error('scheduled.bill_check_failed', { job: 'due_bills', userId: row.userId, error })
          continue
        }
      }
      const until = shiftDay(today, row.reminderLeadDays!)
      if (until > maxUntil) maxUntil = until
      entry = { until, hooks: [] }
      byUser.set(row.userId, entry)
    }
    entry.hooks.push({ id: row.id, url: row.url, secret: row.secret })
  }
  if (byUser.size === 0) return

  const eligibleUserIds = db
    .select({ userId: webhook.userId })
    .from(webhook)
    .innerJoin(userSettings, eq(userSettings.userId, webhook.userId))
    .innerJoin(user, eq(user.id, webhook.userId))
    .where(eligibleFilter)
  const billRows = await db
    .select()
    .from(recurringExpense)
    .where(
      and(
        inArray(recurringExpense.userId, eligibleUserIds),
        eq(recurringExpense.active, true),
        lte(recurringExpense.nextDueOn, maxUntil),
        or(
          isNull(recurringExpense.notifiedOn),
          lt(recurringExpense.notifiedOn, recurringExpense.nextDueOn),
        ),
      ),
    )
  if (billRows.length === 0) return

  const billsByUser = new Map<string, (typeof billRows)[number][]>()
  for (const bill of billRows) {
    const entry = byUser.get(bill.userId)
    if (!entry || bill.nextDueOn > entry.until) continue
    let list = billsByUser.get(bill.userId)
    if (!list) {
      list = []
      billsByUser.set(bill.userId, list)
    }
    list.push(bill)
  }
  if (billsByUser.size === 0) return

  for (const list of billsByUser.values()) {
    list.sort((a, b) =>
      a.nextDueOn < b.nextDueOn ? -1 : a.nextDueOn > b.nextDueOn ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    )
  }
  const targets = selectFairTargets(billsByUser, byUser, now, maxSubrequests)
  if (targets.length === 0) return

  const { userFailures, announced } = await deliverBillWebhooks(targets)
  for (const [userId, errors] of userFailures) {
    log.error('scheduled.bill_check_failed', { job: 'due_bills', userId, error: errors })
  }
  await markBillsAnnounced(db, announced)
}

/**
 * Selects complete bills (all hooks for a bill must fit in the remaining budget) in fair
 * round-robin across users, rotating both the starting user and each user's starting bill by UTC
 * day so neither heavy users nor persistently failing bills can starve later entries. Unselected
 * bills stay unannounced and are picked up on the next run.
 */
function selectFairTargets(
  billsByUser: Map<string, (typeof recurringExpense.$inferSelect)[]>,
  byUser: Map<string, { until: string; hooks: BillDeliveryTarget['hooks'] }>,
  now: Date,
  budget: number,
): BillDeliveryTarget[] {
  const userIds = [...billsByUser.keys()].sort()
  if (userIds.length === 0 || budget <= 0) return []
  const day = Math.floor(now.getTime() / DAY_MS)
  const dayOffset = mod(day, userIds.length)
  const orderedUsers = [...userIds.slice(dayOffset), ...userIds.slice(0, dayOffset)]
  const billStarts = new Map<string, number>()
  for (const userId of orderedUsers) {
    const len = billsByUser.get(userId)!.length
    // Advance every day when coprime with user count; otherwise advance by cycle + dayOffset so
    // non-coprime backlogs still rotate daily without locking in phase with user selection.
    const step = gcd(userIds.length, len) === 1 ? day : Math.floor(day / userIds.length) + dayOffset
    billStarts.set(userId, mod(step, len))
  }

  const targets: BillDeliveryTarget[] = []
  const cursors = new Map<string, number>()
  let remaining = budget
  let progressed = true
  while (remaining > 0 && progressed) {
    progressed = false
    for (const userId of orderedUsers) {
      const bills = billsByUser.get(userId)!
      const count = cursors.get(userId) ?? 0
      if (count >= bills.length) continue
      const hooks = byUser.get(userId)!.hooks
      if (hooks.length === 0 || hooks.length > remaining) continue
      const bill = bills[(billStarts.get(userId)! + count) % bills.length]!
      targets.push({ userId, bill, hooks })
      cursors.set(userId, count + 1)
      remaining -= hooks.length
      progressed = true
    }
  }
  return targets
}

/**
 * Deletes the abandoned guests and every row they own, in one batch: one statement per table whatever
 * the number of guests, so a backlog stays inside D1's per-invocation query limit. A 1-row guard
 * avoids the 22-statement batch on idle days.
 */
async function deleteAbandonedGuests(db: Db, now: Date) {
  const abandonedCondition = and(
    eq(user.isAnonymous, true),
    lt(user.createdAt, guestCutoff(now)),
    notExists(db.select({ id: session.id }).from(session).where(and(eq(session.userId, user.id), gt(session.expiresAt, now)))),
  )
  const hasAbandoned = await db.select({ one: sql`1` }).from(user).where(abandonedCondition).limit(1).get()
  if (!hasAbandoned) return

  const abandoned = db.select({ id: user.id }).from(user).where(abandonedCondition)
  const statements: BatchItem<'sqlite'>[] = [...guestOwnedTables]
    .reverse()
    .map((table) => db.delete(table).where(inArray(table.userId, abandoned)))
  statements.push(db.delete(user).where(inArray(user.id, abandoned)))
  await db.batch(statements as unknown as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]])
}
