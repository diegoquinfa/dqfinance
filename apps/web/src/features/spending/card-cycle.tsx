import { CardStatementDialog } from '#/features/card-statements/card-statement-dialog'
import { formatDay } from '#/shared/dates'
import { m } from '#/shared/i18n'
import { formatMoney } from '#/shared/money'
import type { SafeToSpend } from './spending-api'

/** Where a credit card stands: its cut and payment day, this cycle's charges, and its statement (design D16). */
export function CardCycle({ card }: { card: SafeToSpend['cards'][number] }) {
  // The statement of the last cut, once the user recorded it.
  const current = card.statementMissing ? null : card.statement
  const closedOn = current?.closedOn ?? card.lastCutOn
  const dueOn = current?.dueOn ?? card.dueOn
  return (
    <div className="label-mono grid gap-2 pb-4 text-muted-foreground tabular-nums">
      <p>
        {closedOn && dueOn
          ? m.spending_card_cycle({ cut: formatDay(closedOn), due: formatDay(dueOn) })
          : m.spending_card_no_days()}
      </p>
      {card.cycleCharges > 0 && (
        <p>{m.spending_card_charges({ amount: formatMoney(card.cycleCharges, card.currency) })}</p>
      )}
      {current && current.paid > 0 && current.remaining > 0 && (
        <p>
          {m.spending_card_paid_of({
            paid: formatMoney(current.paid, card.currency),
            payment: formatMoney(current.payment, card.currency),
          })}
        </p>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        {current &&
          (current.remaining > 0 ? (
            <p className="text-ink">{m.spending_card_remaining({ amount: formatMoney(current.remaining, card.currency) })}</p>
          ) : (
            <p className="text-income">{m.spending_card_paid()}</p>
          ))}
        <CardStatementDialog
          cardId={card.id}
          cardName={card.name}
          closedOn={closedOn}
          dueOn={dueOn}
          payment={current?.payment}
          trigger={
            <button type="button" className="label-mono link-draw text-ink">
              {current ? m.action_edit() : m.spending_card_record()}
            </button>
          }
        />
      </div>
    </div>
  )
}
