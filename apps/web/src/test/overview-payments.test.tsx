import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shiftDay } from '#/features/calendar/calendar-month'
import { Payments } from '#/features/overview/payments'
import { recurringExpensesQuery } from '#/features/recurring-expenses/recurring-expenses-api'
import { today } from '#/shared/dates'
import { m } from '#/shared/i18n'
import { fail, resetApi, respond } from '#/test/fake-api'

vi.mock('#/shared/api', () => import('#/test/fake-api'))
// The link needs a router, and it is not what these tests are about.
vi.mock('#/features/balances/view-all', () => ({ ViewAll: () => null }))

const expense = (name: string, nextDueOn: string) => ({
  id: name,
  name,
  amount: 20,
  currency: 'USD',
  nextDueOn,
  source: { type: 'product', id: 'p1' },
})
const water = expense('Water', today())
const rent = expense('Rent', shiftDay(today(), 3))

/** Both lists come from one endpoint, so the one that loads is seeded and the other one asks the API. */
function renderPayments(loaded: { pending?: unknown; bills?: unknown }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  if (loaded.pending) client.setQueryData([...recurringExpensesQuery(true).queryKey], loaded.pending as never)
  if (loaded.bills) client.setQueryData([...recurringExpensesQuery().queryKey], loaded.bills as never)
  render(
    <QueryClientProvider client={client}>
      <Payments />
    </QueryClientProvider>,
  )
}

describe('the payments of the overview when a request fails', () => {
  beforeEach(() => {
    resetApi()
    respond('accounts.$get', [])
    respond('safe-to-spend.$get', { cards: [] })
  })
  afterEach(cleanup)

  it('never claims there is nothing to pay when the card statements did not load', async () => {
    fail('safe-to-spend.$get', 500, 'internal', 'No statements')
    renderPayments({ pending: [water], bills: [] })

    expect(await screen.findByText('No statements')).toBeTruthy()
    expect(screen.queryByText(m.overview_upcoming_empty({ days: 30 }))).toBeNull()
    expect(screen.getByText('Water')).toBeTruthy()
  })

  it('keeps the payments to confirm when the upcoming ones did not load', async () => {
    fail('recurring-expenses.$get', 500, 'internal', 'No bills')
    renderPayments({ pending: [water] })

    expect(await screen.findByText('No bills')).toBeTruthy()
    expect(screen.getByText('Water')).toBeTruthy()
  })

  it('keeps the upcoming payments when the ones to confirm did not load', async () => {
    fail('recurring-expenses.$get', 500, 'internal', 'No pending')
    renderPayments({ bills: [rent] })

    expect(await screen.findByText('No pending')).toBeTruthy()
    expect(screen.getByText('Rent')).toBeTruthy()
  })
})
