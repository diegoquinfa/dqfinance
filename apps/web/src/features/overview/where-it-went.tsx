import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { PeriodTotals } from '#/features/balances/period-totals'
import { budgetBalance } from '#/features/budgets/budget-balance'
import { useBudgets, type Budget } from '#/features/budgets/budgets-api'
import { shiftDay } from '#/features/calendar/calendar-month'
import { CategoryMark } from '#/features/categories/category-mark'
import { useCategorySummary } from '#/features/transactions/transactions-api'
import { todayDate } from '#/shared/dates'
import { m } from '#/shared/i18n'
import { formatMoney } from '#/shared/money'
import { periodRange } from '#/shared/periods'
import { Button } from '#/shared/ui/button'
import { ListSkeleton } from '#/shared/ui/list-skeleton'
import { Section } from '#/shared/ui/page'
import { PeriodPicker, type PeriodChoice } from './period-picker'

const TOP = 6

const budgetNote = (budget: Budget) => {
  const { amount, overLimit } = budgetBalance(budget)
  const text = { amount: formatMoney(amount, budget.currency), limit: formatMoney(budget.limit, budget.currency) }
  return overLimit ? m.overview_budget_over(text) : m.overview_budget_left(text)
}

/** Where the money went: one period drives the totals and the categories behind the spending. */
export function WhereItWent({ currency }: { currency: string }) {
  const [choice, setChoice] = useState<PeriodChoice>({ period: 'month', offset: 0 })
  const range = periodRange(choice.period, choice.offset, todayDate())
  return (
    <Section stacked label={m.overview_where()} action={<PeriodPicker value={choice} onChange={setChoice} />}>
      <div className="grid gap-8">
        <PeriodTotals currency={currency} filters={range} showNet />
        {/* A budget is this month's limit, so it says nothing about any other period. */}
        <Categories currency={currency} range={range} withBudgets={choice.period === 'month' && choice.offset === 0} />
      </div>
    </Section>
  )
}

function Categories({
  currency,
  range,
  withBudgets,
}: {
  currency: string
  range: { from: string; to: string }
  withBudgets: boolean
}) {
  const [showAll, setShowAll] = useState(false)
  const summary = useCategorySummary(range)
  const budgets = useBudgets()

  if (summary.isPending) return <ListSkeleton rows={3} />
  if (summary.error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {summary.error.message}
      </p>
    )
  }

  const rows = summary.data.filter((row) => row.currency === currency)
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{m.overview_no_spending()}</p>
  const total = rows.reduce((sum, row) => sum + row.amount, 0)
  const biggest = rows[0]!.amount
  // A button that reveals a single row costs as much space as the row.
  const collapsible = rows.length > TOP + 1
  const budgetOf = new Map(
    (withBudgets ? (budgets.data ?? []) : [])
      .filter((budget) => budget.currency === currency)
      .map((budget) => [budget.categoryId, budget]),
  )

  return (
    <div className="grid justify-items-start gap-5" aria-busy={summary.isPlaceholderData}>
      <ul className="grid w-full gap-x-12 border-b border-line sm:grid-cols-2">
        {rows.slice(0, collapsible && !showAll ? TOP : undefined).map((row) => {
          const budget = budgetOf.get(row.categoryId)
          return (
            <li key={row.categoryId} className="min-w-0 border-t border-line">
              <Link
                to="/transactions"
                // The page's end day is inclusive; the period's is the day after it.
                search={{ type: 'expense', categoryId: row.categoryId, from: range.from, to: shiftDay(range.to, -1) }}
                className="group grid gap-3 py-4"
              >
                <span className="flex items-baseline justify-between gap-4">
                  <span className="flex min-w-0 items-baseline gap-2 text-ink transition-transform duration-500 group-hover:translate-x-1">
                    <CategoryMark icon={row.icon} color={row.color} />
                    <span className="truncate">{row.name}</span>
                  </span>
                  <span className="shrink-0 font-medium text-ink tabular-nums">{formatMoney(row.amount, currency)}</span>
                </span>
                {/* The bar is the share of the biggest category: the shape at a glance. */}
                <span aria-hidden className="block h-px w-full bg-line">
                  <span className="block h-px bg-ink" style={{ width: `${(row.amount / biggest) * 100}%` }} />
                </span>
                <span className="label-mono flex flex-wrap justify-between gap-x-4 gap-y-1 text-muted-foreground tabular-nums">
                  <span>{m.overview_category_share({ percent: Math.round((row.amount / total) * 100) })}</span>
                  {budget && <span className={budget.close || budget.left < 0 ? 'text-ink' : undefined}>{budgetNote(budget)}</span>}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
      {collapsible && (
        <Button variant="link" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? m.overview_fewer_categories() : m.overview_more_categories({ count: rows.length - TOP })}
        </Button>
      )}
    </div>
  )
}
