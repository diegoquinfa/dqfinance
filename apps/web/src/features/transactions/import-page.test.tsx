import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '#/shared/i18n'
import { resetApi, respond } from '#/test/fake-api'
import * as csv from './csv'
import { ImportPage } from './import-page'
import { TransactionRow } from './transaction-row'
import type { Transaction } from './transactions-api'

vi.mock('#/shared/api', () => import('#/test/fake-api'))
vi.mock('./csv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./csv')>()
  return {
    ...actual,
    detectColumns: vi.fn(actual.detectColumns),
    mapRows: vi.fn(actual.mapRows),
  }
})
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => () => {},
}))

const sourcesPayload = {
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
            {
              id: 'p1',
              name: 'Checking',
              type: 'checking',
              currency: 'USD',
              annualRateBps: null,
              yieldPayout: null,
              cards: [],
              pockets: [],
            },
          ],
        },
      ],
    },
  ],
  cashWallets: [],
}

const makePreviewRows = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    occurredAt: `2026-10-${String((i % 28) + 1).padStart(2, '0')}T12:00:00.000Z`,
    title:
      i === 0
        ? 'Very Long Merchant Name That Must Truncate Inside A Fixed Forty Eight Pixel Row Without Wrapping'
        : `Merchant ${i}`,
    categoryName: `Food ${i % 4}`,
    type: i % 5 === 0 ? ('income' as const) : ('expense' as const),
    amount: 10 + i,
    duplicate: i === 2,
    possibleDuplicate: i === 3,
  }))

const makeCsv = (count: number) =>
  ['Date,Description,Amount', ...Array.from({ length: count }, (_, i) => `2026-10-01,Merchant ${i},-${10 + i}.00`)].join(
    '\n',
  )

const sampleTransaction = {
  id: 'tx-1',
  type: 'expense',
  amount: 42,
  currency: 'USD',
  primaryAmount: null,
  primaryCurrency: null,
  title: 'Coffee Shop',
  description: 'Morning latte',
  occurredAt: '2026-10-15T12:00:00.000Z',
  source: { type: 'product', id: 'p1', name: 'Checking', bankName: 'Main Bank' },
  category: { id: 'c1', name: 'Food', icon: null, color: null },
  counterparty: null,
  transferId: null,
  recurringExpenseId: null,
} as unknown as Transaction

function renderWithQuery(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

describe('TransactionRow lazy detail dialog', () => {
  beforeEach(resetApi)
  afterEach(cleanup)

  it('mounts no dialog until clicked and restores focus on close', async () => {
    renderWithQuery(
      <ul>
        <TransactionRow transaction={sampleTransaction} />
      </ul>,
    )

    const button = screen.getByRole('button', { name: /Coffee Shop/ })
    expect(screen.queryByRole('dialog')).toBeNull()

    button.focus()
    fireEvent.click(button)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Morning latte')

    fireEvent.click(screen.getByRole('button', { name: m.action_close() }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(button))
  })
})

describe('ImportPage preview table windowing', () => {
  beforeEach(() => {
    resetApi()
    respond('accounts.$get', sourcesPayload)
    respond('balances.$get', { accounts: [], creditCards: [], inTransit: [] })
  })
  afterEach(cleanup)

  async function loadStatement(count: number) {
    respond('transactions.import.$post', { rows: makePreviewRows(count), created: 0, skipped: 0 })
    const rendered = renderWithQuery(<ImportPage />)
    fireEvent.change(screen.getByLabelText(m.import_paste()), { target: { value: makeCsv(count) } })
    fireEvent.click(await screen.findByLabelText(m.label_source()))
    fireEvent.click(await screen.findByRole('option', { name: /Checking/ }))
    await screen.findByRole('table', { name: m.import_preview() })
    return rendered
  }

  it('renders small previews (<= 40 rows) directly without window spacers', async () => {
    const { container } = await loadStatement(12)
    expect(container.querySelector('[data-slot="table-container"]')).toBeTruthy()
    expect(container.querySelectorAll('tbody tr')).toHaveLength(12)
    expect(screen.getByText(m.import_duplicate())).toBeTruthy()
    expect(screen.getByText(m.import_possible_duplicate())).toBeTruthy()
  })

  it('windows large previews (500 rows) and updates visible slice on scroll', async () => {
    const { container } = await loadStatement(500)
    const table = screen.getByRole('table', { name: m.import_preview() })
    expect(table.getAttribute('aria-rowcount')).toBe('501')
    expect(table.className).toContain('table-fixed')
    expect(screen.getByText(/Very Long Merchant Name/)).toBeTruthy()
    expect(screen.queryByText('Merchant 450')).toBeNull()
    expect(container.querySelectorAll('tbody tr').length).toBeLessThan(30)

    const longTitle = 'Very Long Merchant Name That Must Truncate Inside A Fixed Forty Eight Pixel Row Without Wrapping'
    const firstRow = container.querySelector('tbody tr[aria-rowindex="2"]') as HTMLTableRowElement
    expect(firstRow.className).toContain('h-12')
    const cells = Array.from(firstRow.querySelectorAll('td'))
    for (const cell of cells) {
      expect(cell.className).toContain('h-12')
      expect(cell.className).toContain('whitespace-nowrap')
      expect(cell.className).toContain('overflow-hidden')
    }
    expect(cells[1]?.getAttribute('title')).toBe(longTitle)
    expect(screen.getByText(longTitle).className).toContain('truncate')
    const dupBadge = screen.getByText(m.import_duplicate())
    expect(dupBadge.className).toContain('overflow-hidden')
    expect(dupBadge.className).toContain('whitespace-nowrap')

    vi.mocked(csv.detectColumns).mockClear()
    vi.mocked(csv.mapRows).mockClear()

    const scroller = container.querySelector('[data-slot="table-window"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollTop', { value: 450 * 48, configurable: true })
    fireEvent.scroll(scroller)

    expect(await screen.findByText('Merchant 450')).toBeTruthy()
    expect(screen.queryByText(/Very Long Merchant Name/)).toBeNull()
    expect(csv.detectColumns).not.toHaveBeenCalled()
    expect(csv.mapRows).not.toHaveBeenCalled()
  })
})
