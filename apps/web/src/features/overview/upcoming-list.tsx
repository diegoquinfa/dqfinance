import { shiftDay } from '#/features/calendar/calendar-month'
import { useRecurringExpenses } from '#/features/recurring-expenses/recurring-expenses-api'
import { useSafeToSpend } from '#/features/spending/spending-api'
import { formatDay, today } from '#/shared/dates'
import { m } from '#/shared/i18n'
import { formatMoney } from '#/shared/money'
import { ListSkeleton } from '#/shared/ui/list-skeleton'
import { rowsClass } from '#/shared/ui/page'
import { upcomingPayments } from './upcoming-payments'

const DAYS_AHEAD = 30

/** What falls due next: recurring expenses and recorded card statements, together by date. */
export function UpcomingList() {
  const bills = useRecurringExpenses()
  const spending = useSafeToSpend()

  if (bills.isPending || spending.isPending) return <ListSkeleton rows={3} />
  const error = bills.error ?? spending.error
  if (error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {error.message}
      </p>
    )
  }

  const day = today()
  const payments = upcomingPayments(bills.data ?? [], spending.data?.cards ?? [], day, shiftDay(day, DAYS_AHEAD))
  if (payments.length === 0) return <p className="text-sm text-muted-foreground">{m.overview_upcoming_empty()}</p>

  return (
    <ul className={rowsClass}>
      {payments.map((payment) => (
        <li key={payment.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 py-4">
          <span className="truncate text-ink">{payment.name}</span>
          <span className="font-medium tabular-nums">{formatMoney(payment.amount, payment.currency)}</span>
          <span className="label-mono col-span-2 text-muted-foreground">
            <time dateTime={payment.dueOn}>{formatDay(payment.dueOn)}</time>
            {payment.statement && (
              <>
                <span aria-hidden className="mx-2 text-faint">
                  /
                </span>
                {m.overview_upcoming_statement()}
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}
