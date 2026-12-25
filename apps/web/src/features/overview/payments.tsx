import { ViewAll } from '#/features/balances/view-all'
import { shiftDay } from '#/features/calendar/calendar-month'
import { PendingRecurringExpenses } from '#/features/recurring-expenses/pending-recurring-expenses'
import { useRecurringExpenses } from '#/features/recurring-expenses/recurring-expenses-api'
import { useSafeToSpend } from '#/features/spending/spending-api'
import { formatShortDay, today } from '#/shared/dates'
import { m } from '#/shared/i18n'
import { formatMoney } from '#/shared/money'
import { ListSkeleton } from '#/shared/ui/list-skeleton'
import { Eyebrow, rowsClass } from '#/shared/ui/page'
import { upcomingPayments } from './upcoming-payments'

const DAYS_AHEAD = 30

function LoadError({ message }: { message: string }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  )
}

/** The payments that hold the spendable amount down: the ones to confirm first, then what falls due next. */
export function Payments() {
  const pending = useRecurringExpenses(true)
  const bills = useRecurringExpenses()
  const spending = useSafeToSpend()

  if (pending.isPending || bills.isPending || spending.isPending) return <ListSkeleton rows={3} />

  const day = today()
  const due = pending.data ?? []
  const upcoming = upcomingPayments(bills.data ?? [], spending.data?.cards ?? [], day, shiftDay(day, DAYS_AHEAD))
  // Without the cards the list would be short, or claim there is nothing to pay.
  const upcomingError = bills.error ?? spending.error

  return (
    <>
      {pending.error && <LoadError message={pending.error.message} />}
      {due.length > 0 && (
        <div className="grid gap-4">
          <h2>
            <Eyebrow>{m.overview_pending()}</Eyebrow>
          </h2>
          <PendingRecurringExpenses items={due} />
        </div>
      )}
      <div className="grid gap-4">
        <div className="flex items-baseline justify-between gap-4">
          <h2>
            <Eyebrow>{m.overview_upcoming()}</Eyebrow>
          </h2>
          <ViewAll to="/recurring" />
        </div>
        {upcomingError ? (
          <LoadError message={upcomingError.message} />
        ) : upcoming.length === 0 ? (
          <p className="text-sm text-muted-foreground">{m.overview_upcoming_empty({ days: DAYS_AHEAD })}</p>
        ) : (
          <ul className={rowsClass}>
            {upcoming.map((payment) => (
              <li key={payment.id} className="flex items-baseline justify-between gap-4 py-3">
                <span className="min-w-0 truncate text-ink">{payment.name}</span>
                <span className="flex shrink-0 items-baseline gap-4">
                  <span className="label-mono text-muted-foreground">
                    {payment.statement && (
                      // A phone has no room for it beside the card's name, which already says it.
                      <span className="max-sm:sr-only">
                        {m.overview_upcoming_statement()}
                        <span aria-hidden className="mx-2 text-faint">
                          /
                        </span>
                      </span>
                    )}
                    <time dateTime={payment.dueOn}>{formatShortDay(payment.dueOn)}</time>
                  </span>
                  <span className="font-medium tabular-nums">{formatMoney(payment.amount, payment.currency)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )
}
