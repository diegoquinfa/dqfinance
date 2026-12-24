import { ChevronLeft, ChevronRight } from 'lucide-react'
import { currentLocale, m } from '#/shared/i18n'
import { todayDate } from '#/shared/dates'
import { periodRange, type Period } from '#/shared/periods'
import { Button } from '#/shared/ui/button'
import { ToggleGroup, ToggleGroupItem } from '#/shared/ui/toggle-group'

const dayDate = (day: string) => new Date(`${day}T12:00`)

// Intl formatters are expensive to build and the period label renders on every offset change.
const formatters = new Map<string, Intl.DateTimeFormat>()
const format = (locale: string, options: Intl.DateTimeFormatOptions, date: Date) => {
  const key = `${locale}/${options.month}/${options.day ?? ''}`
  const cached = formatters.get(key)
  if (cached) return cached.format(date)
  const formatter = new Intl.DateTimeFormat(locale, options)
  formatters.set(key, formatter)
  return formatter.format(date)
}

function periodLabel(period: Period, offset: number, range: { from: string; to: string }) {
  if (offset === 0) {
    return { week: m.period_this_week, month: m.period_this_month, year: m.period_this_year }[period]()
  }
  const locale = currentLocale()
  const from = dayDate(range.from)
  if (period === 'year') return String(from.getFullYear())
  if (period === 'month') return format(locale, { month: 'long', year: 'numeric' }, from)
  const last = dayDate(range.to)
  last.setDate(last.getDate() - 1)
  const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }
  return `${format(locale, options, from)} - ${format(locale, options, last)}`
}

export type PeriodChoice = { period: Period; offset: number }

/** Week / month / year, with previous and next. */
export function PeriodPicker({
  value: { period, offset },
  onChange,
}: {
  value: PeriodChoice
  onChange: (value: PeriodChoice) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 max-sm:w-full">
      <ToggleGroup
        type="single"
        aria-label={m.period_label()}
        value={period}
        onValueChange={(value) => onChange({ period: value as Period, offset: 0 })}
      >
        <ToggleGroupItem value="week">{m.period_week()}</ToggleGroupItem>
        <ToggleGroupItem value="month">{m.period_month()}</ToggleGroupItem>
        <ToggleGroupItem value="year">{m.period_year()}</ToggleGroupItem>
      </ToggleGroup>
      <div className="flex items-center justify-between gap-2 max-sm:w-full sm:min-w-60">
        <Button variant="ghost" size="icon-sm" aria-label={m.period_previous()} onClick={() => onChange({ period, offset: offset - 1 })}>
          <ChevronLeft aria-hidden />
        </Button>
        <p aria-live="polite" className="label-mono text-center text-ink">
          {periodLabel(period, offset, periodRange(period, offset, todayDate()))}
        </p>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.period_next()}
          disabled={offset === 0}
          onClick={() => onChange({ period, offset: offset + 1 })}
        >
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </div>
  )
}
