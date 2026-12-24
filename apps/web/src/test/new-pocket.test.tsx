import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NewPocketPage } from '#/features/accounts/new-pocket-page'
import { m } from '#/shared/i18n'
import { calls, resetApi, respond } from '#/test/fake-api'

vi.mock('#/shared/api', () => import('#/test/fake-api'))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
}))

const product = (id: string, name: string) => ({
  id,
  name,
  type: 'savings',
  currency: 'USD',
  annualRateBps: null,
  parentProductId: null,
  yieldPayout: null,
  cards: [],
  pockets: [],
})
const tree = (products: unknown[]) => ({
  banks: [{ id: 'b1', name: 'Bank', accounts: [{ id: 'a1', name: 'Main', last4: null, products }] }],
  cashWallets: [],
})

function renderPage(productId?: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NewPocketPage productId={productId} />
    </QueryClientProvider>,
  )
}

async function createPocket() {
  const name = await screen.findByLabelText(m.label_name())
  await userEvent.type(name, 'Trip')
  fireEvent.submit(name.closest('form')!)
  await waitFor(() => expect(calls.some((call) => call.path.endsWith('products.$post'))).toBe(true))
  return calls.find((call) => call.path.endsWith('products.$post'))?.args[0] as { json: { parentProductId: string } }
}

describe('creating a pocket', () => {
  beforeEach(resetApi)
  afterEach(cleanup)

  it('lives in the first account when the page opens without one', async () => {
    respond('accounts.$get', tree([product('p1', 'Checking'), product('p2', 'Savings')]))
    renderPage()
    expect((await createPocket()).json.parentProductId).toBe('p1')
  })

  it('lives in the account the link chose', async () => {
    respond('accounts.$get', tree([product('p1', 'Checking'), product('p2', 'Savings')]))
    renderPage('p2')
    expect((await createPocket()).json.parentProductId).toBe('p2')
  })

  it('asks for an account first when there is none', async () => {
    respond('accounts.$get', { banks: [], cashWallets: [] })
    renderPage()
    expect(await screen.findByText(m.accounts_new_pocket_no_parent())).toBeTruthy()
  })
})
