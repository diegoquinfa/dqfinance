import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountsPage } from '#/features/accounts/accounts-page'
import { m } from '#/shared/i18n'
import { formatMoney } from '#/shared/money'
import { fail, resetApi, respond } from '#/test/fake-api'

vi.mock('#/shared/api', () => import('#/test/fake-api'))
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a> }))

const product = { type: 'savings', currency: 'USD', annualRateBps: null, yieldPayout: null, cards: [], pockets: [] }
const card = { id: 'c1', kind: 'credit', name: 'Gold', last4: '1234', brand: null, color: null, statementDay: 15, dueDay: 5 }
const holding = (id: string, balance: number) => ({
  ref: { type: 'product', id },
  currency: 'USD',
  balance,
  annualRateBps: null,
  estimatedYield: null,
})

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AccountsPage />
    </QueryClientProvider>,
  )
}

describe('the accounts page', () => {
  beforeEach(() => {
    resetApi()
    respond('settings.$get', { primaryCurrency: 'USD' })
    respond('accounts.$get', {
      banks: [
        {
          id: 'b1',
          name: 'Bank',
          accounts: [
            {
              id: 'a1',
              name: 'Main',
              last4: null,
              products: [
                { ...product, id: 'p1', name: 'Daily', cards: [card], pockets: [{ ...product, id: 'k1', name: 'Trip', type: 'pocket' }] },
              ],
            },
          ],
        },
      ],
      cashWallets: [],
    })
  })
  afterEach(cleanup)

  it('adds pockets to what is held and keeps the card debt apart', async () => {
    respond('balances.$get', {
      accounts: [holding('p1', 70.1), holding('k1', 30.2)],
      creditCards: [{ ref: { type: 'card', id: 'c1' }, currency: 'USD', creditLimit: 100, total: 40, available: 60, debts: [] }],
      inTransit: [],
    })
    renderPage()

    const held = (await screen.findByText(m.accounts_held())).parentElement!
    expect(within(held).getByText(formatMoney(100.3, 'USD'))).toBeTruthy()
    const owed = screen.getAllByText(m.accounts_owed())[0]!.parentElement!
    expect(within(owed).getByText(formatMoney(40, 'USD'))).toBeTruthy()
  })

  it('never shows a credit card as a debit one, nor a part as the whole', async () => {
    // A card just created reaches the list before its balance does.
    respond('balances.$get', { accounts: [holding('p1', 996), holding('k1', 4)], creditCards: [], inTransit: [] })
    renderPage()

    expect(await screen.findByText(/^99%/)).toBeTruthy()
    expect(screen.queryByText(/^100%/)).toBeNull()
    expect(screen.queryByText(m.accounts_spends_from({ product: 'Daily' }))).toBeNull()
  })

  it('says the balances did not load instead of showing every account at zero', async () => {
    fail('balances.$get', 500, 'internal', 'No balances')
    renderPage()

    expect(await screen.findByText('No balances')).toBeTruthy()
    expect(screen.queryByText(formatMoney(0, 'USD'))).toBeNull()
  })
})
