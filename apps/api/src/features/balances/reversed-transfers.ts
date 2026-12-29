import type { Ledger } from './compute-balances'

export type ReversedCheckMovement =
  | { at: number; kind: 'transaction'; row: Ledger['transactions'][number] }
  | { at: number; kind: 'transferSent'; row: Ledger['transfers'][number]; index: number }
  | { at: number; kind: 'transferReceived'; row: Ledger['transfers'][number]; index: number }
  | { at: number; kind: 'adjustment'; row: Ledger['adjustments'][number] }

const hasInRange = (times: number[], start: number, end: number) => {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (times[mid]! < start) lo = mid + 1
    else hi = mid
  }
  return lo < times.length && times[lo]! < end
}

const hasOtherInRange = (entries: { at: number; index: number }[], start: number, end: number, self: number) => {
  let lo = 0
  let hi = entries.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (entries[mid]!.at < start) lo = mid + 1
    else hi = mid
  }
  while (lo < entries.length && entries[lo]!.at <= end) {
    if (entries[lo]!.index !== self) return true
    lo++
  }
  return false
}

/**
 * Splits reversed transfers (`receivedAt < sentAt`) into two groups:
 * - `safeDeferred`: receipts that can be applied inline at `sentAt` (rank 0) because no observed
 *   adjustment on the destination lies in `[receivedAt, sentAt)` (and for foreign credit-card
 *   debt, no other movement on that `(card, currency)` lies in `[receivedAt, sentAt]`).
 * - `restartSends`: sorted `sentAt` timestamps where a full replay restart is required.
 */
export function classifyReversedTransfers(ledger: Ledger, movements: ReversedCheckMovement[]) {
  const reversed: Extract<ReversedCheckMovement, { kind: 'transferSent' }>[] = []
  for (const m of movements) {
    if (m.kind === 'transferSent' && m.row.receivedAt && m.row.receivedAt.getTime() < m.at) reversed.push(m)
  }
  if (reversed.length === 0) return { safeDeferred: undefined, restartSends: [] as number[] }

  const cards = new Map(ledger.cards.map((c) => [c.id, c]))
  const balanceKey = (r: { productId: string | null; cashWalletId: string | null; cardId: string | null }) => {
    if (r.productId) return `product:${r.productId}`
    if (r.cashWalletId) return `cash_wallet:${r.cashWalletId}`
    const owner = cards.get(r.cardId!)
    return owner?.kind === 'debit' ? `product:${owner.productId}` : null
  }
  const destOf = (t: Ledger['transfers'][number]) => {
    if (t.toCardId) {
      const owner = cards.get(t.toCardId)
      if (!owner || owner.kind !== 'credit') return null
      return { key: `card:${owner.id}:${t.receivedCurrency}`, foreign: t.receivedCurrency !== owner.currency }
    }
    return { key: t.toProductId ? `product:${t.toProductId}` : `cash_wallet:${t.toCashWalletId!}`, foreign: false }
  }

  const adjTimes = new Map<string, number[]>()
  const foreignMoves = new Map<string, { at: number; index: number }[]>()
  const cardOtherMoves = new Map<string, { at: number; currency: string }[]>()
  for (const m of reversed) {
    const dest = destOf(m.row)
    if (!dest) continue
    if (dest.foreign) foreignMoves.set(dest.key, [])
    else adjTimes.set(dest.key, [])
    if (m.row.toCardId) cardOtherMoves.set(m.row.toCardId, [])
  }

  if (adjTimes.size > 0 || foreignMoves.size > 0 || cardOtherMoves.size > 0) {
    for (const m of movements) {
      if (m.kind === 'adjustment') {
        const a = m.row
        const owner = a.cardId ? cards.get(a.cardId) : null
        const key = owner?.kind === 'credit' ? `card:${owner.id}:${a.currency}` : balanceKey(a)
        if (!key) continue
        if (a.observedBalanceCents != null) adjTimes.get(key)?.push(m.at)
        foreignMoves.get(key)?.push({ at: m.at, index: -1 })
        if (owner?.kind === 'credit') cardOtherMoves.get(owner.id)?.push({ at: m.at, currency: a.currency })
      } else if (foreignMoves.size > 0 || cardOtherMoves.size > 0) {
        if (m.kind === 'transaction' && m.row.cardId) {
          foreignMoves.get(`card:${m.row.cardId}:${m.row.currency}`)?.push({ at: m.at, index: -1 })
          cardOtherMoves.get(m.row.cardId)?.push({ at: m.at, currency: m.row.currency })
        } else if (m.kind === 'transferReceived' && m.row.toCardId) {
          foreignMoves.get(`card:${m.row.toCardId}:${m.row.receivedCurrency}`)?.push({ at: m.at, index: m.index })
          cardOtherMoves.get(m.row.toCardId)?.push({ at: m.at, currency: m.row.receivedCurrency })
        }
      }
    }
  }

  const hasOtherCurrencyInRange = (entries: { at: number; currency: string }[], start: number, end: number, cur: string) => {
    let lo = 0
    let hi = entries.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (entries[mid]!.at < start) lo = mid + 1
      else hi = mid
    }
    while (lo < entries.length && entries[lo]!.at <= end) {
      if (entries[lo]!.currency !== cur) return true
      lo++
    }
    return false
  }

  const safeDeferred = new Set<number>()
  const restartSends: number[] = []
  for (const m of reversed) {
    const dest = destOf(m.row)
    const r = m.row.receivedAt!.getTime()
    const orderSensitive = m.row.toCardId && dest
      ? hasOtherCurrencyInRange(cardOtherMoves.get(m.row.toCardId)!, r, m.at, m.row.receivedCurrency)
      : false
    const unsafe = !dest
      ? false
      : orderSensitive || (dest.foreign
          ? hasOtherInRange(foreignMoves.get(dest.key)!, r, m.at, m.index)
          : hasInRange(adjTimes.get(dest.key)!, r, m.at))
    if (unsafe) restartSends.push(m.at)
    else safeDeferred.add(m.index)
  }
  return { safeDeferred, restartSends }
}
