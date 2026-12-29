import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { SourceSelect } from '#/features/accounts/source-select'
import { useSources } from '#/features/accounts/sources'
import { formatDay } from '#/shared/dates'
import { m } from '#/shared/i18n'
import { formatSignedAmount } from '#/shared/money'
import { Badge } from '#/shared/ui/badge'
import { Button } from '#/shared/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '#/shared/ui/empty'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '#/shared/ui/field'
import { Input } from '#/shared/ui/input'
import { ListSkeleton } from '#/shared/ui/list-skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/shared/ui/select'
import { PageHeader, Section, Sections } from '#/shared/ui/page'
import { Spinner } from '#/shared/ui/spinner'
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '#/shared/ui/table'
import { Textarea } from '#/shared/ui/textarea'
import { detectColumns, mapRows, parseCsv, type ColumnMap } from './csv'
import { useImportPreview, useImportTransactions } from './transactions-api'

/** One column picker; the type column may be "None", when the sign of the amount decides. */
function ColumnField({
  id,
  label,
  headers,
  value,
  optional = false,
  onChange,
}: {
  id: string
  label: string
  headers: string[]
  value: number | null
  optional?: boolean
  onChange: (value: number | null) => void
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select
        value={value === null ? '' : String(value)}
        onValueChange={(next) => onChange(next === '' ? null : Number(next))}
      >
        <SelectTrigger id={id}>
          <SelectValue placeholder={optional ? m.label_none() : undefined} />
        </SelectTrigger>
        <SelectContent>
          {optional && <SelectItem value="">{m.label_none()}</SelectItem>}
          {headers.map((header, index) => (
            <SelectItem key={index} value={String(index)}>
              {header || String(index + 1)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

const PREVIEW_ROW_HEIGHT = 48
const PREVIEW_VIEWPORT_HEIGHT = 480
const PREVIEW_OVERSCAN = 10
const PREVIEW_WINDOW_THRESHOLD = 40

type PreviewRow = NonNullable<ReturnType<typeof useImportPreview>['data']>['rows'][number]

/** Keeps scroll state local so windowing never re-runs CSV parsing, mapping, or duplicate counts. */
function ImportPreviewTable({ rows, currency }: { rows: PreviewRow[]; currency: string }) {
  const [startRow, setStartRow] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setStartRow(0)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [rows])

  const windowed = rows.length > PREVIEW_WINDOW_THRESHOLD
  const visibleCount = Math.ceil(PREVIEW_VIEWPORT_HEIGHT / PREVIEW_ROW_HEIGHT)
  const maxStart = Math.max(0, rows.length - visibleCount)
  const clampedStart = windowed ? Math.min(startRow, maxStart) : 0
  const sliceStart = windowed ? Math.max(0, clampedStart - PREVIEW_OVERSCAN) : 0
  const sliceEnd = windowed ? Math.min(rows.length, clampedStart + visibleCount + PREVIEW_OVERSCAN) : rows.length
  const visibleRows = windowed ? rows.slice(sliceStart, sliceEnd) : rows
  const topSpacer = windowed ? sliceStart * PREVIEW_ROW_HEIGHT : 0
  const bottomSpacer = windowed ? (rows.length - sliceEnd) * PREVIEW_ROW_HEIGHT : 0

  return (
    <div
      ref={scrollRef}
      className={windowed ? 'max-h-[480px] overflow-auto' : 'relative w-full overflow-x-auto'}
      data-slot={windowed ? 'table-window' : 'table-container'}
      onScroll={
        windowed
          ? (event) => {
              const next = Math.floor(event.currentTarget.scrollTop / PREVIEW_ROW_HEIGHT)
              if (next !== startRow) setStartRow(next)
            }
          : undefined
      }
    >
      <table
        data-slot="table"
        className={windowed ? 'w-full table-fixed caption-bottom text-sm' : 'w-full caption-bottom text-sm'}
        aria-label={m.import_preview()}
        aria-rowcount={windowed ? rows.length + 1 : undefined}
      >
        <TableHeader className={windowed ? 'sticky top-0 z-10 bg-canvas' : undefined}>
          <TableRow className={windowed ? 'h-12' : undefined}>
            <TableHead className={windowed ? 'w-24 whitespace-nowrap sm:w-28' : undefined}>{m.label_date()}</TableHead>
            <TableHead>{m.label_title()}</TableHead>
            <TableHead className={windowed ? 'hidden w-36 whitespace-nowrap sm:table-cell' : 'hidden sm:table-cell'}>
              {m.label_category()}
            </TableHead>
            <TableHead className={windowed ? 'w-24 whitespace-nowrap text-right sm:w-32' : 'text-right'}>
              {m.label_amount()}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {topSpacer > 0 && (
            <tr aria-hidden style={{ height: topSpacer }}>
              <td colSpan={4} className="p-0" />
            </tr>
          )}
          {visibleRows.map((row, offset) => {
            const index = sliceStart + offset
            const displayTitle = row.title || row.categoryName
            const rowClass = [windowed ? 'h-12' : '', row.duplicate ? 'text-muted-foreground' : '']
              .filter(Boolean)
              .join(' ')
            const amountClass = windowed
              ? row.type === 'income'
                ? 'h-12 overflow-hidden py-0 text-right font-medium whitespace-nowrap text-income tabular-nums'
                : 'h-12 overflow-hidden py-0 text-right font-medium whitespace-nowrap tabular-nums'
              : row.type === 'income'
                ? 'text-right font-medium text-income tabular-nums'
                : 'text-right font-medium tabular-nums'
            return (
              <TableRow
                key={index}
                aria-rowindex={windowed ? index + 2 : undefined}
                style={windowed ? { height: PREVIEW_ROW_HEIGHT } : undefined}
                className={rowClass || undefined}
              >
                <TableCell
                  className={
                    windowed
                      ? 'label-mono h-12 overflow-hidden py-0 whitespace-nowrap tabular-nums'
                      : 'label-mono whitespace-nowrap tabular-nums'
                  }
                >
                  <time dateTime={row.occurredAt}>{formatDay(row.occurredAt.slice(0, 10))}</time>
                </TableCell>
                <TableCell
                  title={windowed ? displayTitle : undefined}
                  className={
                    windowed ? 'h-12 max-w-[16rem] overflow-hidden py-0 whitespace-nowrap text-ink' : 'text-ink'
                  }
                >
                  <span
                    className={
                      windowed
                        ? 'flex min-w-0 flex-nowrap items-center gap-2 overflow-hidden'
                        : 'flex flex-wrap items-center gap-2'
                    }
                  >
                    <span className={windowed ? 'min-w-0 flex-1 truncate' : undefined}>{displayTitle}</span>
                    {row.duplicate && <Badge variant="outline">{m.import_duplicate()}</Badge>}
                    {row.possibleDuplicate && <Badge variant="outline">{m.import_possible_duplicate()}</Badge>}
                    {/* The category column drops below sm so four columns fit a phone. */}
                    <span
                      className={
                        windowed
                          ? 'label-mono max-w-[6rem] shrink-0 truncate overflow-hidden whitespace-nowrap text-muted-foreground sm:hidden'
                          : 'label-mono text-muted-foreground sm:hidden'
                      }
                    >
                      {row.categoryName}
                    </span>
                  </span>
                </TableCell>
                <TableCell
                  title={windowed ? row.categoryName : undefined}
                  className={
                    windowed
                      ? 'hidden label-mono h-12 max-w-[9rem] truncate overflow-hidden py-0 whitespace-nowrap text-muted-foreground sm:table-cell'
                      : 'hidden label-mono text-muted-foreground sm:table-cell'
                  }
                >
                  {row.categoryName}
                </TableCell>
                <TableCell className={amountClass}>
                  <span className="sr-only">{row.type === 'income' ? m.label_income() : m.label_expense()}: </span>
                  {formatSignedAmount(row.type, row.amount, currency)}
                </TableCell>
              </TableRow>
            )
          })}
          {bottomSpacer > 0 && (
            <tr aria-hidden style={{ height: bottomSpacer }}>
              <td colSpan={4} className="p-0" />
            </tr>
          )}
        </TableBody>
      </table>
    </div>
  )
}

/** #6: a CSV statement becomes movements, reviewed before anything is written. */
export function ImportPage() {
  const navigate = useNavigate()
  const { sources } = useSources()
  const [sourceKey, setSourceKey] = useState('')
  const [text, setText] = useState('')
  const [map, setMap] = useState<ColumnMap | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)

  const table = useMemo(() => parseCsv(text), [text])
  const detectedColumns = useMemo(() => detectColumns(table.headers), [table.headers])
  // null means untouched: the guessed map, until the user picks a column.
  const columns = map ?? detectedColumns
  const { rows, skipped, invalidTypeRows } = useMemo(() => mapRows(table, columns), [table, columns])
  const source = sources.find((item) => item.key === sourceKey)

  const previewInput = useMemo(
    () => (source && rows.length ? { source: source.ref, rows, dryRun: true } : null),
    [source, rows],
  )
  const preview = useImportPreview(previewInput)
  const importRows = useImportTransactions()

  const previewRows = preview.data?.rows ?? []
  const { duplicates, possible } = useMemo(() => {
    let dup = 0
    let poss = 0
    for (const row of previewRows) {
      if (row.duplicate) dup += 1
      if (row.possibleDuplicate) poss += 1
    }
    return { duplicates: dup, possible: poss }
  }, [previewRows])
  // Duplicates stay visible but out of the import.
  const fresh = useMemo(() => rows.filter((_, index) => !previewRows[index]?.duplicate), [rows, previewRows])
  const ready = Boolean(preview.data) && !preview.isFetching

  /** A new statement means new columns, so the guessed map comes back. */
  function readStatement(value: string) {
    setText(value)
    setMap(null)
  }

  async function chooseFile(file: File | undefined) {
    if (!file) return
    setFileError(null)
    try {
      readStatement(await file.text())
    } catch {
      setFileError(m.error_generic())
    }
  }

  function submit() {
    if (!source || !fresh.length) return
    importRows.mutate(
      { source: source.ref, rows: fresh, dryRun: false },
      {
        onSuccess: (result) => {
          toast.success(m.import_done({ created: result.created, skipped: result.skipped }))
          void navigate({ to: '/transactions' })
        },
      },
    )
  }

  return (
    <Sections>
      <nav aria-label={m.nav_transactions()} className="pt-6 md:pt-10">
        <Link to="/transactions" className="label-mono group inline-flex gap-2 text-muted-foreground hover:text-ink">
          <span aria-hidden className="transition-transform duration-500 group-hover:-translate-x-1">
            ←
          </span>
          {m.nav_transactions()}
        </Link>
      </nav>

      <PageHeader title={m.import_title()}>
        <p className="text-sm text-muted-foreground">{m.import_intro()}</p>
      </PageHeader>

      <Section label={m.import_statement()}>
        <FieldGroup className="max-w-2xl">
          <SourceSelect
            id="import-source"
            label={m.label_source()}
            hint={m.transactions_pick_source()}
            options={sources}
            value={sourceKey}
            onChange={setSourceKey}
          />
          <Field>
            <FieldLabel htmlFor="import-text">{m.import_paste()}</FieldLabel>
            <Textarea
              id="import-text"
              value={text}
              spellCheck={false}
              onChange={(event) => readStatement(event.target.value)}
            />
            <FieldDescription>{m.import_paste_hint()}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="import-file">{m.import_file()}</FieldLabel>
            <Input
              id="import-file"
              type="file"
              accept=".csv,text/csv"
              onChange={(event) => void chooseFile(event.target.files?.[0])}
            />
          </Field>
        </FieldGroup>
        {fileError && (
          <p role="alert" className="pt-4 text-sm text-destructive">
            {fileError}
          </p>
        )}
        <p className="max-w-2xl pt-4 text-sm text-muted-foreground">{m.import_assistant_note()}</p>
      </Section>

      {table.headers.length > 0 && (
        <Section label={m.import_columns()}>
          <FieldGroup className="max-w-2xl sm:grid sm:grid-cols-2">
            <ColumnField
              id="import-column-date"
              label={m.label_date()}
              headers={table.headers}
              value={columns.date}
              onChange={(value) => setMap({ ...columns, date: value ?? 0 })}
            />
            <ColumnField
              id="import-column-title"
              label={m.label_title()}
              headers={table.headers}
              value={columns.title}
              onChange={(value) => setMap({ ...columns, title: value ?? 0 })}
            />
            <ColumnField
              id="import-column-amount"
              label={m.label_amount()}
              headers={table.headers}
              value={columns.amount}
              onChange={(value) => setMap({ ...columns, amount: value ?? 0 })}
            />
            <ColumnField
              id="import-column-type"
              label={m.label_kind()}
              headers={table.headers}
              value={columns.type}
              optional
              onChange={(value) => setMap({ ...columns, type: value })}
            />
          </FieldGroup>
          {invalidTypeRows.length > 0 && (
            <p role="alert" className="pt-4 text-sm text-destructive">
              {m.label_kind()}: {m.error_invalid_input()} ({invalidTypeRows.join(', ')})
            </p>
          )}
          <p className="max-w-2xl pt-4 text-sm text-muted-foreground">{m.import_columns_hint()}</p>
        </Section>
      )}

      <Section
        label={m.import_preview()}
        action={
          <Button variant="outline" disabled={!ready || !fresh.length || importRows.isPending} onClick={submit}>
            {importRows.isPending && <Spinner data-icon="inline-start" />}
            {m.import_submit({ count: fresh.length })}
          </Button>
        }
      >
        {!source || !rows.length ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{m.import_empty()}</EmptyTitle>
              <EmptyDescription>{m.import_intro()}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : preview.isPending ? (
          <ListSkeleton rows={4} />
        ) : preview.error ? (
          <p role="alert" className="text-sm text-destructive">
            {preview.error.message}
          </p>
        ) : (
          <div className="grid gap-4" aria-busy={preview.isFetching}>
            <ImportPreviewTable rows={previewRows} currency={source.currency} />
            <p className="text-sm text-muted-foreground">
              {skipped > 0 && <span>{m.import_rows_skipped({ count: skipped })} </span>}
              {duplicates > 0 && <span>{m.import_duplicates({ count: duplicates })} </span>}
              {possible > 0 && <span>{m.import_possible_duplicates({ count: possible })}</span>}
            </p>
          </div>
        )}
      </Section>
    </Sections>
  )
}
