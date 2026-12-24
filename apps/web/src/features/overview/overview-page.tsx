import type * as React from 'react'
import { usePrefetchQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { BalanceChart } from '#/features/balances/balance-chart'
import { useBalances } from '#/features/balances/balances-api'
import { netWorth } from '#/features/balances/totals'
import { ViewAll } from '#/features/balances/view-all'
import { useRecurringExpenses } from '#/features/recurring-expenses/recurring-expenses-api'
import { PendingRecurringExpenses } from '#/features/recurring-expenses/pending-recurring-expenses'
import { useSettings } from '#/features/settings/settings-api'
import { CardCycle } from '#/features/spending/card-cycle'
import { SafeToSpendCard } from '#/features/spending/safe-to-spend-card'
import { ForecastChart } from '#/features/spending/forecast-chart'
import { forecastQuery, useSafeToSpend } from '#/features/spending/spending-api'
import { TransactionRow } from '#/features/transactions/transaction-row'
import { useTransactions } from '#/features/transactions/transactions-api'
import { m } from '#/shared/i18n'
import { formatMoney } from '#/shared/money'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '#/shared/ui/empty'
import { ListSkeleton } from '#/shared/ui/list-skeleton'
import { Eyebrow, Section, Sections, rowsClass } from '#/shared/ui/page'
import { Skeleton } from '#/shared/ui/skeleton'
import { UpcomingList } from './upcoming-list'
import { WhereItWent } from './where-it-went'

/** A row that opens a source: name and context on the left, the number on the right. */
function SourceRow({
  to,
  name,
  meta,
  amount,
  detail,
  children,
}: {
  to: { type: 'product' | 'cash_wallet' | 'card'; id: string }
  name: string
  meta?: string | null
  amount: string
  detail?: React.ReactNode
  /** What sits under the link, still in the row: it can hold its own button. */
  children?: React.ReactNode
}) {
  return (
    <li>
      <Link
        to="/accounts/$type/$id"
        params={to}
        className="group grid gap-1 py-4"
      >
        {/* Each line shares its own width: a long detail never truncates the name above it. */}
        <span className="flex items-baseline justify-between gap-4 text-ink sm:type-heading-sm">
          <span className="truncate transition-transform duration-500 group-hover:translate-x-1">{name}</span>
          <span className="shrink-0 font-medium tabular-nums">{amount}</span>
        </span>
        <span className="label-mono flex items-baseline justify-between gap-4 text-muted-foreground">
          <span className="truncate">{meta}</span>
          <span className="shrink-0">
            {detail ?? (
              <span aria-hidden className="inline-block text-faint transition-[transform,color] duration-500 group-hover:translate-x-1 group-hover:text-signal">
                →
              </span>
            )}
          </span>
        </span>
      </Link>
      {children}
    </li>
  )
}

/** Two blocks side by side from `lg`, the first one wider: a list beside its companion. */
function Pair({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-10 lg:grid-cols-12 lg:gap-x-12">{children}</div>
}

/** One block of a pair, under its mono subheading. */
function Block({ label, action, wide = false, children }: { label: string; action?: React.ReactNode; wide?: boolean; children: React.ReactNode }) {
  return (
    <div className={`grid content-start min-w-0 gap-5 ${wide ? 'lg:col-span-7' : 'lg:col-span-5'}`}>
      <div className="flex items-baseline justify-between gap-4">
        <h3>
          <Eyebrow>{label}</Eyebrow>
        </h3>
        {action}
      </div>
      {children}
    </div>
  )
}

/** The overview, grouped by the question each block answers: how am I, where did it go, what is next. */
export function OverviewPage() {
  const balances = useBalances()
  const settings = useSettings()
  const pending = useRecurringExpenses(true)
  const recent = useTransactions({ limit: 6 })
  const spending = useSafeToSpend()
  usePrefetchQuery(forecastQuery)

  if (balances.isPending || settings.isPending) {
    return (
      <div className="grid gap-10 py-10" aria-busy="true">
        <Skeleton className="h-16 w-2/3 md:h-20" />
        <ListSkeleton rows={5} />
      </div>
    )
  }
  if (balances.error) {
    return (
      <p role="alert" className="py-10 text-sm text-destructive">
        {balances.error.message}
      </p>
    )
  }

  const { accounts, creditCards, inTransit } = balances.data
  const primary = settings.data?.primaryCurrency ?? accounts[0]?.currency ?? 'USD'
  // A card's debt counts in the card's currency, like its statement (foreign charges at cost).
  const worth = netWorth(
    accounts,
    creditCards.map((card) => ({ currency: card.currency, amount: card.total })),
    primary,
  )
  // Net worth equals the total until something is owed, so only then does it say anything new.
  const owed = worth.filter((entry) => entry.liabilities !== 0)
  const otherBalances = worth.slice(1).filter((entry) => entry.assets !== 0)
  const cycles = new Map(spending.data?.cards.map((card) => [card.id, card]))
  const pendingItems = pending.data ?? []
  // The section only shows while something is due (or still loading); `<Sections>` numbers what renders.
  const showPending = pending.isPending || pendingItems.length > 0

  return (
    <Sections start={2}>
      <h1 className="sr-only">{m.overview_title()}</h1>

      {/* Summary band: what there is, beside what may be spent today.
          A container query, not a viewport one: the desktop rail narrows the content without moving `lg`. */}
      <div className="@container">
        <section className="grid gap-10 pt-10 pb-8 md:pt-16 @[52rem]:grid-cols-12 @[52rem]:items-start @[52rem]:gap-x-12 lg:pb-12">
          <div className="grid content-start min-w-0 gap-3 @[52rem]:col-span-7">
            <h2>
              <Eyebrow index="01">{m.overview_total_balance()}</Eyebrow>
            </h2>
            {/* Sized by the band, so "118.379.560,50 COP" stays on one line beside the other figure. */}
            <p className="type-display text-[min(10cqi,4.75rem)] font-medium break-words text-ink tabular-nums @[52rem]:text-[min(6cqi,4.75rem)]">
              {formatMoney(worth[0]!.assets, primary)}
            </p>
            {otherBalances.length > 0 && (
              <ul aria-label={m.overview_other_currencies()} className="flex flex-wrap gap-x-6 gap-y-1">
                {otherBalances.map((entry) => (
                  <li key={entry.currency} className="label-mono text-muted-foreground tabular-nums">
                    {formatMoney(entry.assets, entry.currency)}
                  </li>
                ))}
              </ul>
            )}
            {owed.map((entry) => (
              <dl key={entry.currency} className="mt-3 flex flex-wrap gap-x-10 gap-y-3">
                <div>
                  <dt className="label-mono text-muted-foreground">{m.overview_net_worth()}</dt>
                  <dd className="mt-1 text-soft tabular-nums">{formatMoney(entry.net, entry.currency)}</dd>
                </div>
                <div>
                  <dt className="label-mono text-muted-foreground">{m.overview_liabilities()}</dt>
                  <dd className="mt-1 text-soft tabular-nums">{formatMoney(entry.liabilities, entry.currency)}</dd>
                </div>
              </dl>
            ))}
            {inTransit.length > 0 && (
              <div className="mt-3 grid gap-1">
                <h3>
                  <Eyebrow>{m.overview_in_transit()}</Eyebrow>
                </h3>
                <ul aria-label={m.overview_in_transit()} className="flex flex-wrap gap-x-6 gap-y-1">
                  {inTransit.map((transfer) => (
                    <li key={transfer.currency} className="text-soft tabular-nums">
                      {formatMoney(transfer.amount, transfer.currency)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <div className="min-w-0 @[52rem]:col-span-5">
            <SafeToSpendCard />
          </div>
        </section>
      </div>

      {showPending && (
        <Section stacked label={m.overview_pending()} action={<ViewAll to="/recurring" />}>
          {pending.isPending ? (
            <ListSkeleton rows={2} />
          ) : (
            <PendingRecurringExpenses items={pendingItems} />
          )}
        </Section>
      )}

      <WhereItWent currency={primary} />

      <Section stacked label={m.transactions_title()}>
        <Pair>
          <Block wide label={m.overview_recent()} action={<ViewAll to="/transactions" />}>
            {recent.isPending ? (
              <ListSkeleton rows={4} />
            ) : (recent.data ?? []).length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>{m.transactions_empty()}</EmptyTitle>
                  <EmptyDescription>{m.transactions_empty_description()}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ul className={rowsClass}>
                {(recent.data ?? []).map((transaction) => (
                  <TransactionRow key={transaction.id} transaction={transaction} />
                ))}
              </ul>
            )}
          </Block>
          <Block label={m.overview_upcoming()} action={<ViewAll to="/recurring" />}>
            <UpcomingList />
          </Block>
        </Pair>
      </Section>

      <Section stacked label={m.overview_accounts_cards()} action={<ViewAll to="/accounts" />}>
        <Pair>
          <Block wide label={m.overview_accounts()}>
            {accounts.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>{m.accounts_empty()}</EmptyTitle>
                  <EmptyDescription>{m.overview_no_accounts()}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ul className={rowsClass}>
                {accounts.map((account) => (
                  <SourceRow
                    key={`${account.ref.type}:${account.ref.id}`}
                    to={account.ref}
                    name={account.name}
                    meta={account.bankName ?? m.label_cash()}
                    amount={formatMoney(account.balance, account.currency)}
                  />
                ))}
              </ul>
            )}
          </Block>
          <Block label={m.overview_cards()}>
            {creditCards.length === 0 ? (
              <p className="text-sm text-muted-foreground">{m.overview_no_cards()}</p>
            ) : (
              <ul className={rowsClass}>
                {creditCards.map((card) => {
                  const cycle = cycles.get(card.ref.id)
                  return (
                    <SourceRow
                      key={card.ref.id}
                      to={card.ref}
                      name={card.name}
                      meta={card.debts
                        .filter((debt) => debt.currency !== card.currency)
                        .map((debt) => formatMoney(debt.amount, debt.currency))
                        .join(' + ')}
                      amount={formatMoney(card.total, card.currency)}
                      detail={
                        card.available !== null &&
                        m.accounts_card_available({ amount: formatMoney(card.available, card.currency) })
                      }
                    >
                      {cycle && <CardCycle card={cycle} />}
                    </SourceRow>
                  )
                })}
              </ul>
            )}
          </Block>
        </Pair>
      </Section>

      <Section stacked label={m.overview_trend()}>
        <div className="grid gap-10 lg:grid-cols-2 lg:gap-x-12">
          <ForecastChart className="min-w-0 content-start" />
          <BalanceChart className="min-w-0 content-start" currency={primary} />
        </div>
      </Section>
    </Sections>
  )
}
