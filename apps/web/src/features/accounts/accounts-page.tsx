import { Link } from '@tanstack/react-router'
import { useSettings } from '#/features/settings/settings-api'
import { m } from '#/shared/i18n'
import { formatMoney, formatNumber } from '#/shared/money'
import { Button } from '#/shared/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '#/shared/ui/empty'
import { ListSkeleton } from '#/shared/ui/list-skeleton'
import { PageHeader, Section, Sections } from '#/shared/ui/page'
import { useBalances, type BalancesView } from '../balances/balances-api'
import { shareOf, sumByCurrency } from '../balances/totals'
import { productTypeLabels } from './account-options'
import { useAccounts, type AccountsTree } from './accounts-api'
import { AddMenu } from './add-menu'
import { CardTile } from './card-tile'
import { MetaLine } from './meta-line'
import { bpsToPercent } from './rates'
import { sourceKey, type SourceRef } from './sources'

type Money = { currency: string; amount: number }
type Holding = BalancesView['accounts'][number]
type Product = AccountsTree['banks'][number]['accounts'][number]['products'][number]

/** Every create action is a link to its page; the arrow says it navigates. */
function CreateLink({ search, label }: { search: { bankId?: string; bankAccountId?: string }; label: string }) {
  return (
    <Button variant="link" className="justify-self-start" asChild>
      <Link to="/accounts/new" search={search}>
        {label}
        <span aria-hidden>→</span>
      </Link>
    </Button>
  )
}

/** One headline figure: the primary currency, and any other one under it. */
function Figure({ label, amounts, lead = false }: { label: string; amounts: Money[]; lead?: boolean }) {
  const [first, ...others] = amounts
  if (!first) return null
  return (
    <div className={`grid min-w-0 content-start gap-2 ${lead ? 'col-span-2' : ''}`}>
      <dt className="label-mono text-muted-foreground">{label}</dt>
      <dd className="grid gap-1">
        {/* Sized by the band, so "118.379.560,50 COP" stays on one line. */}
        <span
          className={`font-medium break-words text-ink tabular-nums ${lead ? 'type-title text-[clamp(2rem,4.8cqi,3.5rem)]' : 'type-heading-sm'}`}
        >
          {formatMoney(first.amount, first.currency)}
        </span>
        {others.map((entry) => (
          <span key={entry.currency} className="text-soft tabular-nums">
            {formatMoney(entry.amount, entry.currency)}
          </span>
        ))}
      </dd>
    </div>
  )
}

/** Money held somewhere: what it is, what it earns, how much, and its part of everything held in that currency. */
function HoldingRow({
  to,
  name,
  meta,
  held,
  total,
  nested = false,
}: {
  to: SourceRef
  name: string
  meta: React.ComponentProps<typeof MetaLine>['items']
  held: Money
  /** Everything held in this currency. */
  total: number
  nested?: boolean
}) {
  const share = shareOf(held.amount, total)
  return (
    <li className={nested ? 'pl-5' : undefined}>
      <Link to="/accounts/$type/$id" params={to} className="group grid gap-1.5 pt-4">
        <span className={`flex items-baseline justify-between gap-4 text-ink ${nested ? '' : 'sm:type-heading-sm'}`}>
          <span className="min-w-0 truncate transition-transform duration-500 group-hover:translate-x-1">
            {nested && (
              <span aria-hidden className="mr-2 text-faint">
                ↳
              </span>
            )}
            {name}
          </span>
          <span className="shrink-0 font-medium tabular-nums">{formatMoney(held.amount, held.currency)}</span>
        </span>
        <span className="flex items-baseline justify-between gap-4">
          <MetaLine items={meta} />
          {/* The only money in its currency is all of it, so the percent would say nothing.
              A part never rounds up to the whole. */}
          {share !== null && share < 100 && (
            <span className="label-mono ml-auto shrink-0 text-muted-foreground tabular-nums">
              {share < 1 ? '< 1' : Math.min(99, Math.round(share))}%<span className="sr-only"> {m.accounts_share_of_total()}</span>
            </span>
          )}
        </span>
        {/* The share again, as a shape. It closes the row, so no other line is needed. */}
        <span aria-hidden className="mt-2 block h-px w-full bg-line">
          <span className="block h-px bg-ink" style={{ width: `${share ?? 0}%` }} />
        </span>
      </Link>
    </li>
  )
}

/** A bank, or the cash: its name and what it holds on the left, each account on the right. */
function Place({
  name,
  totals,
  action,
  children,
}: {
  name: string
  totals: Money[]
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-x-12 gap-y-2 lg:grid-cols-12">
      <div className="grid content-start gap-1 lg:col-span-4 lg:pt-4">
        <h3 className="type-heading-sm font-medium break-words text-ink">{name}</h3>
        {totals.map((entry) => (
          <p key={entry.currency} className="text-soft tabular-nums">
            {formatMoney(entry.amount, entry.currency)}
          </p>
        ))}
        {action}
      </div>
      <div className="min-w-0 lg:col-span-8">{children}</div>
    </div>
  )
}

/** Where the money is, then the cards: what is owned and what is owed never share a column. */
export function AccountsPage() {
  const accounts = useAccounts()
  const balances = useBalances()
  const settings = useSettings()

  if (accounts.isPending || balances.isPending) return <ListSkeleton rows={5} />
  const error = accounts.error ?? balances.error
  if (error) {
    return (
      <p role="alert" className="py-10 text-sm text-destructive">
        {error.message}
      </p>
    )
  }

  const tree = accounts.data!
  const view = balances.data!
  const primary = settings.data?.primaryCurrency ?? view.accounts[0]?.currency ?? 'USD'
  const holdings = new Map(view.accounts.map((account) => [sourceKey(account.ref), account]))
  const held = sumByCurrency(
    view.accounts.map((account) => ({ currency: account.currency, amount: account.balance })),
    primary,
  )
  const totalIn = (currency: string) => held.find((entry) => entry.currency === currency)?.amount ?? 0
  // The part of a place that needs a total: with one account, its own row already says it.
  const placeTotals = (refs: SourceRef[]) =>
    refs.length < 2
      ? []
      : sumByCurrency(
          refs.flatMap((ref) => {
            const holding = holdings.get(sourceKey(ref))
            return holding ? [{ currency: holding.currency, amount: holding.balance }] : []
          }),
          primary,
        )

  const debts = new Map(view.creditCards.map((card) => [card.ref.id, card]))
  const cards = tree.banks
    .flatMap((bank) => bank.accounts)
    .flatMap((account) => account.products)
    .flatMap((product) => product.cards.map((card) => ({ card, productName: product.name })))
    // Credit first: those are the ones that owe.
    .sort((a, b) => Number(b.card.kind === 'credit') - Number(a.card.kind === 'credit'))
  const empty = tree.banks.length === 0 && tree.cashWallets.length === 0

  const holdingRow = (ref: SourceRef, name: string, meta: React.ComponentProps<typeof MetaLine>['items'], nested = false) => {
    const holding = holdings.get(sourceKey(ref))
    if (!holding) return null
    return (
      <HoldingRow
        key={ref.id}
        to={ref}
        name={name}
        meta={[...meta, ...yieldMeta(holding)]}
        held={{ currency: holding.currency, amount: holding.balance }}
        total={totalIn(holding.currency)}
        nested={nested}
      />
    )
  }
  /** `alone` when the bank holds nothing else: the bank's own total already says it. */
  const productRows = (product: Product, last4: string | null, alone: boolean) => {
    const type = productTypeLabels[product.type]()
    const refs = [product, ...product.pockets].map((item): SourceRef => ({ type: 'product', id: item.id }))
    return [
      holdingRow(refs[0]!, product.name, [
        // An account often keeps its type as its name.
        type.toLowerCase() !== product.name.toLowerCase() && type,
        last4 && `•••• ${last4}`,
        product.pockets.length > 0 &&
          !alone &&
          `${m.accounts_total_with_pockets()} ${formatMoney(placeTotals(refs)[0]?.amount ?? 0, product.currency)}`,
      ]),
      // A pocket hangs under the product it sets money aside from (design D14).
      ...product.pockets.map((pocket) => holdingRow({ type: 'product', id: pocket.id }, pocket.name, [m.product_pocket()], true)),
    ]
  }

  return (
    <Sections>
      <PageHeader title={m.accounts_title()} actions={<AddMenu />} />

      {empty ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{m.accounts_empty()}</EmptyTitle>
            <EmptyDescription>{m.accounts_empty_description()}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" asChild>
              <Link to="/accounts/new">{m.accounts_create_first()}</Link>
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="@container pb-4">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-6 border-y border-line py-6 @[48rem]:grid-cols-4">
            <Figure lead label={m.accounts_held()} amounts={held} />
            <Figure
              label={m.accounts_owed()}
              amounts={sumByCurrency(
                view.creditCards.map((card) => ({ currency: card.currency, amount: card.total })),
                primary,
              )}
            />
            <Figure
              label={m.accounts_credit_available()}
              amounts={sumByCurrency(
                view.creditCards.flatMap((card) =>
                  card.available === null ? [] : [{ currency: card.currency, amount: card.available }],
                ),
                primary,
              )}
            />
          </dl>
        </div>
      )}

      {!empty && (
        <Section stacked label={m.accounts_money()}>
          <div className="grid gap-12">
            {tree.banks.map((bank) => (
              <Place
                key={bank.id}
                name={bank.name}
                totals={placeTotals(
                  bank.accounts
                    .flatMap((account) => account.products)
                    .flatMap((product) => [product, ...product.pockets])
                    .map((product) => ({ type: 'product', id: product.id })),
                )}
                action={
                  bank.accounts.length === 0 && <CreateLink search={{ bankId: bank.id }} label={m.accounts_add_bank_account()} />
                }
              >
                {bank.accounts.length === 0 ? (
                  <p className="text-sm text-muted-foreground lg:pt-4">{m.accounts_bank_no_accounts()}</p>
                ) : (
                  <ul>
                    {bank.accounts.flatMap((account) =>
                      // The bank account stays in the model but not on screen, unless nothing is inside it yet.
                      account.products.length === 0
                        ? [
                            <li
                              key={account.id}
                              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 border-b border-line py-4"
                            >
                              <span className="grid gap-1.5">
                                <span className="text-ink sm:type-heading-sm">{account.name}</span>
                                <MetaLine items={[account.last4 && `•••• ${account.last4}`, m.accounts_no_products()]} />
                              </span>
                              <CreateLink search={{ bankAccountId: account.id }} label={m.accounts_add_product()} />
                            </li>,
                          ]
                        : account.products.flatMap((product) =>
                            productRows(product, account.last4, bank.accounts.flatMap((item) => item.products).length === 1),
                          ),
                    )}
                  </ul>
                )}
              </Place>
            ))}
            {tree.cashWallets.length > 0 && (
              <Place
                name={m.label_cash()}
                totals={placeTotals(tree.cashWallets.map((wallet) => ({ type: 'cash_wallet', id: wallet.id })))}
              >
                <ul>{tree.cashWallets.map((wallet) => holdingRow({ type: 'cash_wallet', id: wallet.id }, wallet.name, []))}</ul>
              </Place>
            )}
          </div>
        </Section>
      )}

      {cards.length > 0 && (
        <Section stacked label={m.accounts_cards()}>
          <ul className={cards.length === 1 ? undefined : 'grid gap-x-12 gap-y-10 sm:grid-cols-2 lg:grid-cols-3'}>
            {cards.map(({ card, productName }) => (
              <CardTile key={card.id} card={card} productName={productName} debt={debts.get(card.id)} wide={cards.length === 1} />
            ))}
          </ul>
        </Section>
      )}
    </Sections>
  )
}

/** The rate and what it should bring each month: an estimate, never money in the balance. */
function yieldMeta(holding: Holding) {
  return [
    holding.annualRateBps !== null && `${formatNumber(bpsToPercent(holding.annualRateBps))}% E.A.`,
    holding.estimatedYield && m.accounts_yield_monthly({ amount: formatMoney(holding.estimatedYield.monthly, holding.currency) }),
  ]
}
