import { CATEGORY_ICONS, type CategoryIcon, type PaletteColor } from '@dqfinance/api/appearance'
import { useEffect, useRef, useState } from 'react'
import { GitMerge, Pencil, Trash2 } from 'lucide-react'
import {
  useCreateCategory,
  useDeleteCategory,
  useMergeCategories,
  useUpdateCategory,
  type Category,
} from '#/features/categories/categories-api'
import {
  CATEGORY_ICON_COMPONENTS,
  CATEGORY_MARK_COLORS,
  CategoryMark,
  categoryColor,
  categoryColors,
  categoryIcon,
  colorLabel,
} from '#/features/categories/category-mark'
import { m } from '#/shared/i18n'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/shared/ui/alert-dialog'
import { Button } from '#/shared/ui/button'
import { Section, rowsClass } from '#/shared/ui/page'
import { DialogPanel } from '#/shared/ui/dialog-panel'
import { Field, FieldError, FieldGroup, FieldLabel } from '#/shared/ui/field'
import { Input } from '#/shared/ui/input'
import { ListSkeleton } from '#/shared/ui/list-skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/shared/ui/select'
import { Spinner } from '#/shared/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '#/shared/ui/toggle-group'
import { toast } from 'sonner'

function NewCategoryForm({ close }: { close: () => void }) {
  const [kind, setKind] = useState<'expense' | 'income'>('expense')
  const create = useCreateCategory()
  return (
    <form
      action={(form) => {
        create.mutate(
          { name: String(form.get('name')), kind },
          {
            onSuccess: () => {
              close()
              toast.success(m.toast_category_created())
            },
          },
        )
      }}
    >
      <FieldGroup>
        <ToggleGroup
          type="single"
          className="w-full"
          aria-label={m.label_kind()}
          value={kind}
          onValueChange={(value) => setKind(value as 'expense' | 'income')}
        >
          <ToggleGroupItem value="expense">{m.label_expense()}</ToggleGroupItem>
          <ToggleGroupItem value="income">{m.label_income()}</ToggleGroupItem>
        </ToggleGroup>
        <Field>
          <FieldLabel htmlFor="category-name">{m.label_name()}</FieldLabel>
          <Input id="category-name" name="name" required maxLength={60} autoFocus />
        </Field>
        <FieldError>{create.error?.message}</FieldError>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={close}>
            {m.action_cancel()}
          </Button>
          <Button type="submit" disabled={create.isPending}>
            {create.isPending && <Spinner data-icon="inline-start" />}
            {m.action_create()}
          </Button>
        </div>
      </FieldGroup>
    </form>
  )
}

function IconChoice({
  slug,
  selected,
  onSelect,
}: {
  slug: CategoryIcon
  selected: boolean
  onSelect: () => void
}) {
  const Icon = CATEGORY_ICON_COMPONENTS[slug]
  return (
    <Button
      type="button"
      variant="outline"
      size="icon-sm"
      aria-pressed={selected}
      onClick={onSelect}
      className={selected ? 'border-ink text-ink' : 'text-muted-foreground'}
    >
      <Icon aria-hidden />
      <span className="sr-only">{slug}</span>
    </Button>
  )
}

function ColorChoice({
  name,
  selected,
  onSelect,
}: {
  name: PaletteColor
  selected: boolean
  onSelect: () => void
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-pressed={selected}
      onClick={onSelect}
      className={selected ? 'border-ink text-ink' : 'text-muted-foreground'}
    >
      <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: CATEGORY_MARK_COLORS[name] }} />
      {colorLabel(name)}
    </Button>
  )
}

function EditCategoryDialog({
  category,
  onOpenChange,
}: {
  category: Category
  onOpenChange: (open: boolean) => void
}) {
  const [icon, setIcon] = useState<CategoryIcon | null>(categoryIcon(category.icon))
  const [color, setColor] = useState<PaletteColor | null>(categoryColor(category.color))
  const update = useUpdateCategory()

  return (
    <DialogPanel open onOpenChange={onOpenChange} title={m.category_edit()}>
      {(close) => (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const form = new FormData(event.currentTarget)
            update.mutate(
              { id: category.id, json: { name: String(form.get('name')), icon, color } },
              {
                onSuccess: () => {
                  close()
                  toast.success(m.toast_category_updated())
                },
              },
            )
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`category-edit-name-${category.id}`}>{m.label_name()}</FieldLabel>
              <Input
                id={`category-edit-name-${category.id}`}
                name="name"
                defaultValue={category.name}
                required
                maxLength={60}
                autoFocus
              />
            </Field>
            <Field>
              <span className="label-mono text-muted-foreground">{m.category_icon()}</span>
              <div role="group" aria-label={m.category_icon()} className="grid grid-cols-6 gap-2">
                {CATEGORY_ICONS.map((slug) => (
                  <IconChoice key={slug} slug={slug} selected={icon === slug} onSelect={() => setIcon(slug)} />
                ))}
              </div>
              <Button type="button" variant="ghost" size="xs" className="w-fit" onClick={() => setIcon(null)}>
                {m.category_no_icon()}
              </Button>
            </Field>
            <Field>
              <span className="label-mono text-muted-foreground">{m.category_color()}</span>
              <div role="group" aria-label={m.category_color()} className="flex flex-wrap gap-2">
                {categoryColors.map((name) => (
                  <ColorChoice key={name} name={name} selected={color === name} onSelect={() => setColor(name)} />
                ))}
                <Button type="button" variant="ghost" size="sm" onClick={() => setColor(null)}>
                  {m.label_none()}
                </Button>
              </div>
            </Field>
            <FieldError>{update.error?.message}</FieldError>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={close}>
                {m.action_cancel()}
              </Button>
              <Button type="submit" disabled={update.isPending}>
                {update.isPending && <Spinner data-icon="inline-start" />}
                {m.action_save()}
              </Button>
            </div>
          </FieldGroup>
        </form>
      )}
    </DialogPanel>
  )
}

/** Deleting is refused while the category still holds movements. */
function DeleteCategoryDialog({
  category,
  onOpenChange,
}: {
  category: Category
  onOpenChange: (open: boolean) => void
}) {
  const remove = useDeleteCategory()

  return (
    <AlertDialog open onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{`${m.action_delete()}: ${category.name}`}</AlertDialogTitle>
          <AlertDialogDescription>{m.category_delete_hint()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.action_cancel()}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={remove.isPending}
            onClick={(event) => {
              // Keep the dialog open while the request runs, and let its error show inside it.
              event.preventDefault()
              remove.mutate(
                { id: category.id },
                {
                  onSuccess: () => {
                    onOpenChange(false)
                    toast.success(m.toast_category_deleted())
                  },
                },
              )
            }}
          >
            {remove.isPending && <Spinner data-icon="inline-start" />}
            {m.action_delete()}
          </AlertDialogAction>
        </AlertDialogFooter>
        <FieldError>{remove.error?.message}</FieldError>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Merges a category into another one of the same kind: its movements move over. */
function MergeCategoryDialog({
  category,
  sameKind,
  onOpenChange,
}: {
  category: Category
  sameKind: Category[]
  onOpenChange: (open: boolean) => void
}) {
  const [target, setTarget] = useState('')
  const merge = useMergeCategories()
  const targets = sameKind.filter((other) => other.id !== category.id)

  return (
    <DialogPanel open onOpenChange={onOpenChange} title={m.category_merge()} description={m.category_merge_hint()}>
      {(close) => (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (!target) return
            merge.mutate(
              { sourceId: category.id, targetId: target },
              {
                onSuccess: (merged) => {
                  close()
                  toast.success(m.toast_category_merged(), {
                    description: m.category_moved_count({ count: merged.moved }),
                  })
                },
              },
            )
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`category-merge-target-${category.id}`}>{m.category_merge_into()}</FieldLabel>
              <Select value={target} onValueChange={setTarget}>
                <SelectTrigger id={`category-merge-target-${category.id}`}>
                  <SelectValue placeholder={m.label_none()} />
                </SelectTrigger>
                <SelectContent>
                  {targets.map((other) => (
                    <SelectItem key={other.id} value={other.id}>
                      <span className="flex items-center gap-2">
                        <CategoryMark icon={other.icon} color={other.color} />
                        {other.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <FieldError>{merge.error?.message}</FieldError>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={close}>
                {m.action_cancel()}
              </Button>
              <Button type="submit" disabled={merge.isPending || !target}>
                {merge.isPending && <Spinner data-icon="inline-start" />}
                {m.category_merge()}
              </Button>
            </div>
          </FieldGroup>
        </form>
      )}
    </DialogPanel>
  )
}

function CategoryRow({
  category,
  canMerge,
  onEdit,
  onMerge,
  onDelete,
}: {
  category: Category
  canMerge: boolean
  onEdit: (category: Category, trigger: HTMLButtonElement) => void
  onMerge: (category: Category, trigger: HTMLButtonElement) => void
  onDelete: (category: Category, trigger: HTMLButtonElement) => void
}) {
  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <span className="flex min-w-0 items-center gap-2">
        <CategoryMark icon={category.icon} color={category.color} />
        <span className="truncate text-ink">{category.name}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <Button variant="ghost" size="icon-sm" onClick={(event) => onEdit(category, event.currentTarget)}>
          <Pencil aria-hidden />
          <span className="sr-only">{`${m.action_edit()}: ${category.name}`}</span>
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!canMerge}
          onClick={(event) => onMerge(category, event.currentTarget)}
        >
          <GitMerge aria-hidden />
          <span className="sr-only">{`${m.category_merge()}: ${category.name}`}</span>
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={(event) => onDelete(category, event.currentTarget)}>
          <Trash2 aria-hidden />
          <span className="sr-only">{`${m.action_delete()}: ${category.name}`}</span>
        </Button>
      </span>
    </li>
  )
}

/** The two category lists, sharing one edit, merge and delete dialog lifted above the rows. */
export function CategoriesSection({ categories }: { categories: { data?: Category[]; isPending: boolean } }) {
  const [editing, setEditing] = useState<Category | null>(null)
  const [merging, setMerging] = useState<Category | null>(null)
  const [deleting, setDeleting] = useState<Category | null>(null)
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null)
  const restoreFocusRef = useRef(false)
  const dialogOpen = Boolean(editing || merging || deleting)

  // Wait until the unmounted dialog clears its aria-hidden lock before returning focus.
  useEffect(() => {
    if (!dialogOpen && restoreFocusRef.current) {
      restoreFocusRef.current = false
      const trigger = lastTriggerRef.current
      lastTriggerRef.current = null
      if (trigger?.isConnected && !trigger.disabled) trigger.focus()
    }
  }, [dialogOpen])

  function openDialog(
    setter: (category: Category | null) => void,
    category: Category,
    trigger: HTMLButtonElement,
  ) {
    lastTriggerRef.current = trigger
    restoreFocusRef.current = true
    setter(category)
  }

  const grouped: Record<'expense' | 'income', Category[]> = { expense: [], income: [] }
  for (const category of categories.data ?? []) {
    if (category.kind === 'expense' || category.kind === 'income') grouped[category.kind].push(category)
  }

  return (
    <Section
      label={m.settings_categories()}
      action={
        <DialogPanel
          trigger={<Button variant="link">{m.settings_new_category()}</Button>}
          title={m.settings_new_category()}
        >
          {(close) => <NewCategoryForm close={close} />}
        </DialogPanel>
      }
    >
      {categories.isPending ? (
        <ListSkeleton rows={3} />
      ) : (
        <div className="grid gap-8 sm:grid-cols-2 sm:gap-12">
          {(['expense', 'income'] as const).map((kind) => {
            const list = grouped[kind]
            const canMerge = list.length > 1
            return (
              <div key={kind} className="grid content-start gap-3">
                <p className="label-mono text-muted-foreground">
                  {kind === 'expense' ? m.label_expense() : m.label_income()}
                </p>
                <ul className={rowsClass}>
                  {list.map((category) => (
                    <CategoryRow
                      key={category.id}
                      category={category}
                      canMerge={canMerge}
                      onEdit={(item, trigger) => openDialog(setEditing, item, trigger)}
                      onMerge={(item, trigger) => openDialog(setMerging, item, trigger)}
                      onDelete={(item, trigger) => openDialog(setDeleting, item, trigger)}
                    />
                  ))}
                </ul>
                {list.length === 0 && <p className="text-sm text-muted-foreground">{m.settings_categories_empty()}</p>}
              </div>
            )
          })}
        </div>
      )}
      {editing && (
        <EditCategoryDialog key={editing.id} category={editing} onOpenChange={(open) => !open && setEditing(null)} />
      )}
      {merging && (
        <MergeCategoryDialog
          key={merging.id}
          category={merging}
          sameKind={grouped[merging.kind === 'income' ? 'income' : 'expense']}
          onOpenChange={(open) => !open && setMerging(null)}
        />
      )}
      {deleting && (
        <DeleteCategoryDialog
          key={deleting.id}
          category={deleting}
          onOpenChange={(open) => !open && setDeleting(null)}
        />
      )}
    </Section>
  )
}
