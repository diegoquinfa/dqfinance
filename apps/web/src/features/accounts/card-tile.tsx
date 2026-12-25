import { cn } from 'cn'
import { Link } from '@tanstack/react-router'
import { m } from '#/shared/i18n'
import { formatMoney } from '#/shared/money'
import type { BalancesView } from '../balances/balances-api'
import { shareOf } from '../balances/totals'
import type { CardRow } from './accounts-api'
import { CardFace } from './card-face'
import { MetaLine } from './meta-line'

/** A card as it sits in a wallet, with what it owes under it. A debit card owes nothing: it names its account. */
export function CardTile({
  card,
  productName,
  debt,
  wide = false,
}: {
  card: CardRow
  productName: string
  debt?: BalancesView['creditCards'][number]
  /** The only card: the face takes its column and the figures fill the rest of the row. */
  wide?: boolean
}) {
  const used = debt?.creditLimit ? shareOf(debt.total, debt.creditLimit) : null
  return (
    <li className="min-w-0">
      <Link to="/accounts/$type/$id" params={{ type: 'card', id: card.id }} className={cn('group grid gap-4', wide && 'sm:grid-cols-2 sm:gap-x-12 lg:grid-cols-3')}>
        {/* On a phone the face is a strip, so several cards do not take a screen each. */}
        <CardFace
          name={card.name}
          last4={card.last4}
          brand={card.brand}
          color={card.color}
          className="max-w-none max-sm:aspect-[2.6]"
        />
        {debt ? (
          <span className={cn('grid gap-2', wide && 'content-center lg:col-span-2')}>
            <span className="flex items-baseline justify-between gap-4">
              <span className="label-mono text-muted-foreground transition-transform duration-500 group-hover:translate-x-1">
                {m.accounts_owed()}
              </span>
              <span className="type-heading-sm font-medium text-ink tabular-nums">{formatMoney(debt.total, debt.currency)}</span>
            </span>
            {debt.available !== null && debt.creditLimit !== null && (
              <>
                {/* The used part of the limit; the line below says it in words. */}
                <span aria-hidden className="block h-px w-full bg-line">
                  <span className="block h-px bg-ink" style={{ width: `${used ?? 0}%` }} />
                </span>
                <span className="label-mono text-muted-foreground tabular-nums">
                  {m.accounts_card_available_of({
                    amount: formatMoney(debt.available, debt.currency),
                    limit: formatMoney(debt.creditLimit, debt.currency),
                  })}
                </span>
              </>
            )}
            <MetaLine
              items={[
                card.statementDay !== null && m.accounts_card_cut({ day: card.statementDay }),
                card.dueDay !== null && m.accounts_card_due({ day: card.dueDay }),
                ...debt.debts
                  .filter((entry) => entry.currency !== debt.currency)
                  .map((entry) => formatMoney(entry.amount, entry.currency)),
              ]}
            />
          </span>
        ) : card.kind === 'debit' && (
          <span className="label-mono text-muted-foreground transition-transform duration-500 group-hover:translate-x-1">
            {m.accounts_spends_from({ product: productName })}
          </span>
        )}
      </Link>
    </li>
  )
}
