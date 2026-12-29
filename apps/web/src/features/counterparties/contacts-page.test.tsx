import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '#/shared/i18n'
import { calls, resetApi, respond } from '#/test/fake-api'
import { ContactsPage } from './contacts-page'

vi.mock('#/shared/api', () => import('#/test/fake-api'))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => () => {},
  useSearch: () => ({ kind: 'all', search: undefined, compare: undefined }),
}))

const contacts = [
  {
    id: 'cp-1',
    name: 'Alice',
    kind: 'person',
    movements: 2,
    lastMovementAt: '2026-10-15T12:00:00.000Z',
    totals: [{ currency: 'USD', spent: 25, received: 0 }],
  },
  {
    id: 'cp-2',
    name: 'Acme',
    kind: 'business',
    movements: 0,
    lastMovementAt: null,
    totals: [],
  },
]

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ContactsPage />
    </QueryClientProvider>,
  )
}

describe('ContactsPage lifted row dialogs', () => {
  beforeEach(() => {
    resetApi()
    respond('settings.$get', { settings: { primaryCurrency: 'USD' } })
    respond('counterparties.$get', contacts)
    respond(':id.$patch', { ...contacts[0], name: 'Alice Smith' })
    respond(':id.$delete', { id: 'cp-2' })
  })
  afterEach(cleanup)

  it('mounts no row dialog or menu content until a row menu is opened', async () => {
    renderPage()
    expect(await screen.findByRole('button', { name: `${m.contacts_menu()} Alice` })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('renames a contact through the shared lifted dialog', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: `${m.contacts_menu()} Alice` }))
    fireEvent.click(await screen.findByRole('menuitem', { name: m.contacts_rename() }))

    const input = await screen.findByLabelText(m.label_name())
    expect((input as HTMLInputElement).value).toBe('Alice')
    fireEvent.change(input, { target: { value: 'Alice Smith' } })
    fireEvent.submit(input.closest('form')!)

    await waitFor(() => {
      const patch = calls.find((entry) => entry.path.endsWith('counterparties.:id.$patch'))
      expect(patch?.args[0]).toEqual({ param: { id: 'cp-1' }, json: { name: 'Alice Smith', kind: 'person' } })
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('opens the rename dialog with fresh state for a different contact', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: `${m.contacts_menu()} Alice` }))
    fireEvent.click(await screen.findByRole('menuitem', { name: m.contacts_rename() }))
    expect(((await screen.findByLabelText(m.label_name())) as HTMLInputElement).value).toBe('Alice')
    fireEvent.click(screen.getByRole('button', { name: m.action_cancel() }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: `${m.contacts_menu()} Acme` }))
    fireEvent.click(await screen.findByRole('menuitem', { name: m.contacts_rename() }))
    expect(((await screen.findByLabelText(m.label_name())) as HTMLInputElement).value).toBe('Acme')
  })

  it('deletes a contact through the shared lifted alert dialog', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: `${m.contacts_menu()} Acme` }))
    fireEvent.click(await screen.findByRole('menuitem', { name: m.action_delete() }))

    const dialog = await screen.findByRole('alertdialog')
    const confirm = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === m.action_delete())!
    fireEvent.click(confirm)

    await waitFor(() => {
      const del = calls.find((entry) => entry.path.endsWith('counterparties.:id.$delete'))
      expect(del?.args[0]).toEqual({ param: { id: 'cp-2' } })
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('restores focus to the menu button when closing the menu without opening a dialog', async () => {
    renderPage()
    const trigger = await screen.findByRole('button', { name: `${m.contacts_menu()} Alice` })
    trigger.focus()
    fireEvent.click(trigger)
    const menu = await screen.findByRole('menu')
    fireEvent.keyDown(menu, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    const remounted = screen.getByRole('button', { name: `${m.contacts_menu()} Alice` })
    await waitFor(() => expect(document.activeElement).toBe(remounted))
  })

  it('restores focus to the initiating row menu button after cancelling rename and delete dialogs', async () => {
    renderPage()
    const aliceBtn = await screen.findByRole('button', { name: `${m.contacts_menu()} Alice` })
    aliceBtn.focus()
    fireEvent.click(aliceBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: m.contacts_rename() }))
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: m.action_cancel() }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: `${m.contacts_menu()} Alice` })),
    )

    const acmeBtn = screen.getByRole('button', { name: `${m.contacts_menu()} Acme` })
    acmeBtn.focus()
    fireEvent.click(acmeBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: m.action_delete() }))
    await screen.findByRole('alertdialog')
    fireEvent.click(screen.getByRole('button', { name: m.action_cancel() }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: `${m.contacts_menu()} Acme` })),
    )
  })
})
