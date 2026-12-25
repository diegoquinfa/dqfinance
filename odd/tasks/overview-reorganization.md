# Overview reorganization

Objective: group the overview by the question it answers instead of by data type, and stop repeating figures.
Branch `feat/overview-reorganization` (from `develop`), delivery `ask-on-risk`, no push. Runner: `pnpm check-types && pnpm test && pnpm build`.

## Specs

Assumptions, not user wording (the request in L1 is open): the design below is the agent's.

- S1. `GET /api/transactions/summary/categories` returns the expenses of a period per category and currency, with the name, icon and color, biggest first, for the same filters and with the same currency rule as `/summary`, so the rows add up to "Spent".
- S2. The band pairs the total balance (with net worth and card debt under it, only when there is debt) with "What you can spend today".
- S3. "Where it went" has the period controls as its section action. They drive the totals and the categories (six, then the rest behind a button). A category with a budget shows what is left of it, only on the current month and in the primary currency. A category opens `/transactions` filtered by it and the period.
- S4. "Movements" pairs the recent ones with the upcoming payments: recurring expenses due after today and within 30 days, plus what recorded card statements still ask for, soonest first, five at most.
- S5. "Accounts and cards" shows each credit card once: debt, available, cycle and statement.
- S6. "Trend" pairs this month (actual and forecast) with assets and liabilities by month. Chart axis labels are not clipped.
- S7. The overview's sections put the heading on top (`Section stacked`), so content takes the 12 columns; every other page keeps the rail.
- S8. The rail groups its destinations under mono labels, from `shared/navigation.ts`.
- S9. The overview is its own feature, `features/overview/`, and the `balances -> spending` exception goes away.
- S10. DESIGN.md, docs/screens.md, docs/architecture.md, docs/components.md and CHANGELOG.md say so; strings in both catalogs.
- S11 (round 2, L7; replaces the layout of S2, S4, S5, S6): every number sits beside what explains it. Band: balance over its month curve, beside safe-to-spend over the payments (to confirm, then upcoming). Then "Where it went"; then movements beside accounts and cards; then net worth beside its history.
- S12. "Where it went" says in one sentence how the spending compares with the previous period, up to the same day when the period is still running, and which category rose the most.

## Tasks

- T1 (S1) inline: API endpoint and test. done, a29fc06
- T2 (S3) inline: `categoryId` filter in `/transactions`. done, 7ee3d3e
- T3 (S2-S7, S9) inline: the overview. done, 3331d0e
- T4 (S8) inline: grouped rail. done, e0608cb
- T5 (S10) inline: docs, browser check at 1440 / 1280 / 1024 / 390, gates. done
- T6 (S11, S12) inline: round 2 of the overview. done, in the commit that adds this line

## Log

- L1 (2026-12-24) user: "Compae. Vamos a ir a tope con esto, analiza que hay y vamos a mejorar esto a tope. Haz un analisis de lo que hay, quiero que organicemos mejor el dashboard. Ingeniatelas."
- L2 Analysis, on the demo ledger at 1440: no category breakdown anywhere on the overview although DESIGN.md names "where did my money go?" as the first question; safe-to-spend sits in a side column; total balance equals assets, and the credit card appears twice (once truncated); budgets and upcoming bills are absent; the section rail plus the sidebar leave 768px for content; the net worth axis reads "9,5 mil" for 19,5; 2,463px tall.
- L3 Left out: savings goals on the overview (`/savings` has them; what they reserve already lowers safe-to-spend), and an MCP tool for S1.
- L4 Evidence: RED (missing module) then GREEN for `summarize-categories.test.ts`; `upcoming-payments.test.ts` was written with its code, no RED observed. `pnpm check-types && pnpm test && pnpm build` pass. Browser on the demo ledger at 1440 / 1280 / 1024 / 390, light and dark: 0 overflow, axe wcag2a/2aa 0 violations, sections run 01-06 with "To confirm" and 01-05 without, a category's three movements add up to its row (211.80), nine-digit COP amounts stay on one line.
- L5 A full-page screenshot collapses the charts (it resizes the viewport mid-capture); set a tall viewport instead.
- L6 Risk: none. The new endpoint and URL parameter are additive, and nothing stored changes.
- L7 (2026-12-24) user, after seeing it: "Me encanta, sigue mejorando el /overview Yo se que puedes organizarlo mucho mejor. Ingeniatelas"
- L8 Evidence: `compare-spending.test.ts` was written with its code, no RED observed; the five-soonest test now asserts which five. Gates pass (516 API, 125 + 6 web, 8 scripts). Browser on the demo ledger: 0 overflow at 1440 / 1280 / 1024 / 390, axe 0 violations; confirming a payment removes its block; the sentence follows week, month and previous month, and stays out when there is no previous period. With one payment to confirm the page is 2,643px tall at 1440 (round 1: 2,888); without it, 2,399.
- L9 Found, not fixed: `settings/session-guard.ts` ignores the error of `getSession`, so a rate-limited session check (429) sends a signed-in user to `/sign-in`.
- L10 Risk: none. Web layout and one read-only comparison; the pending-payment form keeps its logic and only changes its breakpoints.
- L11 Review of 045a782 approved and acknowledged. Two of its warnings were real regressions of round 2, fixed in the commit that adds this line: a failed safe-to-spend made the upcoming list drop the cards or say there was nothing to pay, and one failed query hid the other block. Checked in the browser by aborting each request: every block shows its own error and the other one stays. `src/test/overview-payments.test.tsx` covers the three failures: 3 of 3 fail on the 045a782 component and pass on the fix. Gates pass.
- L12 Left as is from that review: on the last days of a long month the comparison sets up to 3 more days against a shorter previous month; a failed previous-period query only leaves the sentence out.
