import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Category } from '#/features/categories/categories-api'
import { m } from '#/shared/i18n'
import { calls, fail, resetApi, respond } from '#/test/fake-api'
import { CategoriesSection } from './categories-section'

vi.mock('#/shared/api', () => import('#/test/fake-api'))

const sampleCategories: Category[] = [
  { id: 'c-1', name: 'Food', kind: 'expense', icon: null, color: null, systemKey: null },
  { id: 'c-2', name: 'Travel', kind: 'expense', icon: null, color: null, systemKey: null },
  { id: 'c-3', name: 'Salary', kind: 'income', icon: null, color: null, systemKey: null },
]

function renderSection(data: Category[] = sampleCategories) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <CategoriesSection categories={{ data, isPending: false }} />
    </QueryClientProvider>,
  )
}

describe('CategoriesSection lifted dialogs and single-pass grouping', () => {
  beforeEach(() => {
    resetApi()
    respond(':id.$patch', { ...sampleCategories[0], name: 'Groceries' })
    respond(':id.$delete', { id: 'c-1' })
    respond('merge.$post', { moved: 4 })
  })
  afterEach(cleanup)

  it('partitions categories into expense and income and disables merge for a lone category', () => {
    renderSection()

    expect(screen.getByText('Food')).toBeTruthy()
    expect(screen.getByText('Travel')).toBeTruthy()
    expect(screen.getByText('Salary')).toBeTruthy()

    const foodMerge = screen.getByRole('button', { name: `${m.category_merge()}: Food` }) as HTMLButtonElement
    const salaryMerge = screen.getByRole('button', { name: `${m.category_merge()}: Salary` }) as HTMLButtonElement
    expect(foodMerge.disabled).toBe(false)
    expect(salaryMerge.disabled).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('edits a category through the shared lifted dialog', async () => {
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: `${m.action_edit()}: Food` }))
    const input = (await screen.findByLabelText(m.label_name())) as HTMLInputElement
    expect(input.value).toBe('Food')

    fireEvent.change(input, { target: { value: 'Groceries' } })
    fireEvent.submit(input.closest('form')!)

    await waitFor(() => {
      const patch = calls.find((entry) => entry.path.endsWith('categories.:id.$patch'))
      expect(patch?.args[0]).toEqual({ param: { id: 'c-1' }, json: { name: 'Groceries', icon: null, color: null } })
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('opens edit dialog with fresh values when switching to another category', async () => {
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: `${m.action_edit()}: Food` }))
    expect(((await screen.findByLabelText(m.label_name())) as HTMLInputElement).value).toBe('Food')
    fireEvent.click(screen.getByRole('button', { name: m.action_cancel() }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: `${m.action_edit()}: Travel` }))
    expect(((await screen.findByLabelText(m.label_name())) as HTMLInputElement).value).toBe('Travel')
  })

  it('deletes a category and keeps the dialog open on API failure', async () => {
    fail('categories.:id.$delete', 409, 'category_in_use', 'Category still has movements')
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: `${m.action_delete()}: Food` }))
    const dialog = await screen.findByRole('alertdialog')
    const confirm = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === m.action_delete())!
    fireEvent.click(confirm)

    expect(await screen.findByText('Category still has movements')).toBeTruthy()
    expect(screen.getByRole('alertdialog')).toBeTruthy()
  })

  it('opens the merge dialog and shows only same-kind target candidates', async () => {
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: `${m.category_merge()}: Food` }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain(m.category_merge_hint())
    const trigger = dialog.querySelector('[id^="category-merge-target-"]') as HTMLElement
    fireEvent.click(trigger)
    await waitFor(() => {
      const options = screen.getAllByRole('option').map((el) => el.textContent)
      expect(options).toContain('Travel')
      expect(options).not.toContain('Food')
      expect(options).not.toContain('Salary')
    })
  })

  it('restores focus to the initiating button after closing edit, merge, and delete dialogs', async () => {
    renderSection()

    const editBtn = screen.getByRole('button', { name: `${m.action_edit()}: Food` })
    editBtn.focus()
    fireEvent.click(editBtn)
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: m.action_cancel() }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(editBtn))

    const mergeBtn = screen.getByRole('button', { name: `${m.category_merge()}: Travel` })
    mergeBtn.focus()
    fireEvent.click(mergeBtn)
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: m.action_cancel() }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(mergeBtn))

    const deleteBtn = screen.getByRole('button', { name: `${m.action_delete()}: Food` })
    deleteBtn.focus()
    fireEvent.click(deleteBtn)
    await screen.findByRole('alertdialog')
    fireEvent.click(screen.getByRole('button', { name: m.action_cancel() }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(deleteBtn))
  })

  it('skips focus restoration gracefully when the deleted row unmounts', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <CategoriesSection categories={{ data: sampleCategories, isPending: false }} />
      </QueryClientProvider>,
    )

    const deleteBtn = screen.getByRole('button', { name: `${m.action_delete()}: Food` })
    fireEvent.click(deleteBtn)
    const dialog = await screen.findByRole('alertdialog')
    const confirm = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === m.action_delete())!
    fireEvent.click(confirm)

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    rerender(
      <QueryClientProvider client={client}>
        <CategoriesSection categories={{ data: sampleCategories.slice(1), isPending: false }} />
      </QueryClientProvider>,
    )
    expect(screen.queryByText('Food')).toBeNull()
  })
})
