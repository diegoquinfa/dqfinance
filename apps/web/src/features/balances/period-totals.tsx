import { useTransactionSummary, type SummaryFilters } from '#/features/transactions/transactions-api'
import { m } from '#/shared/i18n'
import { formatMoney } from '#/shared/money'
import { rowsClass } from '#/shared/ui/page'
import { totalsIn } from './totals'

/** Spent and received (and net) in one currency for the given filters. Totals come from the API.
 * `stacked` keeps one figure per row: three side by side need more width than a section's 5 columns. */
export function PeriodTotals({
  currency,
  filters,
  showNet = false,
  stacked = false,
}: {
  currency: string
  filters: SummaryFilters
  showNet?: boolean
  stacked?: boolean
}) {
  const summary = useTransactionSummary(filters)
  const totals = totalsIn(summary.data ?? [], currency)
  const items = [
    { label: m.overview_spent(), amount: totals.expense, marker: '↓', income: false },
    { label: m.overview_received(), amount: totals.income, marker: '↑', income: true },
    ...(showNet ? [{ label: m.label_net(), amount: totals.net, marker: '=', income: false }] : []),
  ]

  if (summary.error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {summary.error.message}
      </p>
    )
  }

  return (
    <dl
      aria-busy={summary.isPending || summary.isPlaceholderData}
      className={
        stacked
          ? rowsClass
          : `${rowsClass} sm:grid sm:divide-x sm:divide-y-0 ${showNet ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`
      }
    >
      {items.map((item) => (
        <div
          key={item.label}
          className={
            stacked
              ? 'flex items-baseline justify-between gap-4 py-4'
              : 'flex items-baseline justify-between gap-4 py-4 sm:block sm:px-5 sm:py-6 sm:first:pl-0'
          }
        >
          <dt className="label-mono text-muted-foreground">
            <span aria-hidden className="mr-2 text-faint">
              {item.marker}
            </span>
            {item.label}
          </dt>
          <dd
            className={`font-medium tabular-nums ${stacked ? '' : `transition-opacity sm:mt-3 ${showNet ? 'sm:type-heading-sm' : 'sm:type-heading'}`} ${item.income && item.amount > 0 ? 'text-income' : 'text-ink'} ${summary.isPending ? 'opacity-0' : summary.isPlaceholderData ? 'opacity-50' : ''}`}
          >
            {formatMoney(item.amount, currency)}
          </dd>
        </div>
      ))}
    </dl>
  )
}
