// Pure list of what falls due next. No imports, so `node --test` runs it as-is.

type Bill = { id: string; name: string; nextDueOn: string; amount: number; currency: string }
type Card = { id: string; name: string; currency: string; statement: { dueOn: string; remaining: number } | null }

const LIMIT = 5

/**
 * The next payments, soonest first: the bills due after `today` (today's wait in "To confirm") and up
 * to `until`, and what each card statement still asks for. An overdue statement stays on top until
 * it is paid, as safe-to-spend counts it.
 */
export function upcomingPayments(bills: Bill[], cards: Card[], today: string, until: string) {
  return [
    ...bills
      .filter((bill) => bill.nextDueOn > today && bill.nextDueOn <= until)
      .map(({ id, name, nextDueOn, amount, currency }) => ({ id, name, dueOn: nextDueOn, amount, currency, statement: false })),
    ...cards.flatMap(({ id, name, currency, statement }) =>
      statement && statement.remaining > 0 && statement.dueOn <= until
        ? [{ id, name, dueOn: statement.dueOn, amount: statement.remaining, currency, statement: true }]
        : [],
    ),
  ]
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn))
    .slice(0, LIMIT)
}
