# Architecture

LocalFinance is a static site: HTML, CSS, and ES modules with **no build step, no backend, and no
dependencies**. All logic runs in the browser and all data lives in the browser's IndexedDB.

## Data flow

```mermaid
flowchart LR
  CSV[Bank CSV files] --> P[wf.js<br/>parse]
  P --> M[import.js<br/>dedupe + merge]
  M --> DB[(IndexedDB<br/>store.js)]
  DB --> E[analysis.js<br/>enrich + classify]
  T[transfers.js] --> E
  C[categories.js<br/>rules] --> E
  E --> R[recurring.js]
  E --> UI[app.js + charts.js<br/>SVG UI]
  R --> UI
```

Nothing is persisted except the raw transactions, accounts, and your rules. Classification
(transfer / investment / income / spending), categories, and recurring payments are **recomputed on
every load** from that raw data. That keeps the stored data small and simple, and it means a
rule or detection improvement applies retroactively to everything you have already imported.

## Modules

| File | Responsibility | Pure (no DOM)? |
|---|---|---|
| `js/csv.js` | RFC 4180 CSV tokenizer (quotes, CRLF, BOM) | yes |
| `js/wf.js` | Wells Fargo layouts to normalized rows (integer cents, ISO dates) | yes |
| `js/import.js` | Merge a file into an account without duplicates | yes |
| `js/transfers.js` | Find card payments, Zelle, and moves between your own accounts | yes |
| `js/categories.js` | Merchant normalization, keyword and user rules | yes |
| `js/analysis.js` | Classify rows; monthly, category, and merchant summaries | yes |
| `js/recurring.js` | Detect subscriptions, bills, income, and recurring investing | yes |
| `js/social-security.js` | Work-credit check, full retirement age, claim-age benefit factors, break-even age, and the Other income entry (user-entered estimate, nothing stored but that entry) | yes |
| `js/plan.js` | Investment plan model: accounts, holdings, assumptions, validation of stored or imported plans | yes |
| `js/holdings-import.js` | Parse a brokerage positions CSV or pasted table, match rows to holdings, preview and apply balance and expense ratio changes | yes |
| `js/projection.js` | Monte Carlo and steady-return projection engine (seeded, so results are repeatable) | yes |
| `js/timeline.js` | Life timeline events (one-time, spread, monthly), funding sources, and the Monte Carlo run with money leaving the portfolio. Stored in its own meta key `timeline`, so plan data versions are untouched | yes |
| `js/timeline-view.js` | The Timeline tab: drag-and-drop palette, chart, event editor | no |
| `js/pages.js` | Which tabs are on or off (meta key `prefs`); Data and Settings can never be hidden | yes |
| `js/store.js` | IndexedDB persistence, backup and restore, memory fallback | no (IndexedDB) |
| `js/charts.js` | Hand-written SVG charts | no (returns markup) |
| `js/plan-view.js` | The Plan tab: accounts editor, projection, assumptions | no |
| `js/app.js` | Views, events, dialogs | no |

Everything except `store.js`, `charts.js`, and `app.js` is pure functions over plain objects, which is
why the core logic is covered by fast Node tests with no browser.

## Data model

```
account      { id (slug of its name), name, type: 'checking' | 'credit' }
transaction  { id, accountId, date 'YYYY-MM-DD', description, amount (cents, signed),
               checkNo, status: 'posted' | 'pending', key (dedupe key),
               category (only if set by hand, else null), note }
meta         { key: 'rules', value: [{ match, category, mode? }] }
meta         { key: 'plan',  value: plan }   // see below
```

```
plan     { v: 2, birthYear, retireAge, inflationPct, withdrawalPct, goal { type, amount, income },
           assumptions { stockMu, stockSd, bondMu, bondSd, corr },
           tax { retireRatePct, capGainsPct, dragPct },
           limits [{ year, ira, iraCatch50, k401, k401Catch50, k401Catch6063 }]   // cents, editable per year
           history [{ acct, date, balance }]   // one point per account per date, written when an account is saved
           baseline { date, age, start, rows [per year: 10/25/50/75/90th percentile, nominal cents] } | null
           accounts [{ id, name, type, asOf, growthPct, costBasis (cents | null),
                       holdings [{ id, name, kind: stock|bond|mm|cash, balance (cents), expenseRatio %,
                                   yieldPct, contrib [12 monthly amounts in cents] }] }] }
```

Money is stored as integer cents to avoid floating point errors. Sign convention is the bank's:
negative is money out, positive is money in, for checking and credit cards alike.

## Import and de-duplication

Wells Fargo exports have no transaction id, so posted rows are keyed on
`account | date | amount | description | check # | occurrence`. The occurrence counter lets two truly
identical charges on one day both survive while a re-import of the same file adds nothing.

Pending rows are different: on import, existing pending rows dated on or after the file's earliest date
are removed and re-added from the file. That is how a pending charge becomes a posted one without
showing up twice, even when the bank changes its description when it settles.

## Classification pipeline (`analysis.js: enrich`)

Each transaction becomes exactly one type:

| Type | Meaning | Counted in |
|---|---|---|
| `spending` | money out | spending |
| `refund` | money in on a credit card | reduces spending |
| `income` | money in on a checking account | income |
| `investment` | to or from a brokerage | "Invested" only |
| `transfer` | card payment, Zelle, move between your accounts | nothing |

Precedence, highest first:

1. A category you set by hand. It always wins, so a wrongly detected transfer can be turned back into a
   normal transaction (and the reverse).
2. Detection from `transfers.js` (card payments, Zelle, moves between your accounts). The one exception is a
   brokerage match, which is classified as an investment instead of a plain transfer.
3. Your own rules, then the built-in keyword list, for everything else.


## Not double-counting card payments

Paying your credit card shows up twice: a withdrawal in checking and a positive row on the card.
Counting both would double your spending, so `transfers.js`:

1. Recognizes the checking-side payment by its description.
2. Pairs it with a card row of the same amount within 7 days (nearest date wins).
3. Marks both sides as transfers. Card purchases count when they happen, not when you pay the bill.

If the card file was not imported, the checking-side payment is still excluded. Opposite-sign
transfers between checking accounts are paired the same way, with a 3-day window. Zelle is always a
transfer. A mistyped account type (a card marked as checking) still pairs correctly.

## Recurring detection

Group by normalized merchant, then look for a steady interval (weekly, every 2 weeks, twice a month,
monthly, quarterly, yearly) using the median gap, with tolerances per frequency. Weekly and biweekly
patterns must also have steady amounts, which keeps a weekly grocery trip from looking like a
subscription. Monthly and longer allow variable amounts (a utility bill). At least 3 occurrences are required,
and "active" is judged against the newest transaction date, not today's date, so old exports still behave.

## Categorization

Merchant names are normalized: dates, reference numbers, card digits, and store numbers are stripped
and the first three words kept (for example `PURCHASE AUTHORIZED ON 11/03 NETFLIX.COM 866-579-7172 CA S5833`
becomes `NETFLIX COM CA`). Rules created in the Review screen match the **first two words** of the normalized
merchant as a whole-word prefix, so one choice covers a merchant's variants without capturing
look-alikes. The Review screen groups uncategorized rows the same way, which turns hundreds of
transactions into a short merchant checklist.

## Investment projections (Plan tab)

Balances are typed in by hand and kept in the `meta` store (key `plan`), included in backups, and sanitized by
`normalizePlan` on load and on restore because a backup file is outside input. No prices, rates, or other data are fetched.

`projection.js` plays out 1,000 paths month by month. Stock and bond funds grow by a lognormal factor whose average equals
the expected annual return, less the expense ratio, with a stock/bond correlation. Money market and cash holdings grow at
their own yield with no randomness. Contributions use the 12 monthly amounts you enter, rise by the account's yearly increase,
and stop at retirement. A seeded generator makes the same inputs give the same chart. Percentiles per year (10, 25, 50, 75, 90)
drive the fan chart; "chance of goal" is the share of paths at or above the goal, which is in today's dollars and grows with
inflation in future dollars. Tests check the zero-volatility case against the closed-form compound interest formula.

Phase 2 adds four things, all pure functions in `plan.js` and `projection.js`:

- **Progress**: the first projection is frozen as `baseline`. Each account save appends to `history`; `historyTotals`
  sums the latest balance per account per date, and `progressStatus` places it against the baseline band, interpolated by date.
- **What-if**: `applyWhatIf` returns a changed copy (retirement age, extra monthly amount, stock share, stock return shift).
  The plan is never modified. The same random draws are used for both runs, so differences are due to the change, not noise.
- **After tax**: each account type maps to a bucket (`TAX_BUCKET`): tax-free (Roth, HSA), pretax (Traditional, 401(k), taxed at
  the retirement rate), taxable (gains above cost basis taxed at the capital gains rate, plus a yearly drag), or as is.
  Simplified: no brackets, no state tax, no required withdrawals, no value for the upfront deduction.
- **Limits**: `limitChecks` compares planned yearly contributions with the `limits` table for this and next year. IRAs are
  pooled, 401(k) and Roth 401(k) are pooled, catch-ups depend on the age reached in that year. The seeded table holds the
  IRS 2026 and 2027 numbers and must be updated each year.

**The output is a range of estimates from assumptions the user can change. It is not a forecast and not financial advice**,
and every Plan screen says so.

## Privacy enforcement

The promise is enforced by the browser, not by trust:

- `index.html` ships a Content Security Policy with `connect-src 'none'` (no network requests), `default-src 'none'`,
  and `script-src`/`style-src` limited to `'self'`.
- There is no inline script or style, and no third-party code of any kind.
- `test/privacy.test.mjs` runs in CI and fails the build if the CSP weakens, any network API or external
  URL appears in the app, or a data-like file (CSV, backup JSON, and so on) is tracked outside `samples/`.
- `.gitignore` blocks data files by default.

## Offline and install

`sw.js` caches the app shell (never user data) with a network-first strategy (revalidating, so GitHub
Pages' HTTP cache is bypassed) limited to same-origin GET requests; the cache is only the offline fallback.
A normal reload therefore shows a new deploy with no hard refresh and no `VERSION` bump. Add any new file
to `SHELL` so it is available offline (a test enforces this). The web manifest makes the app
installable to the iOS Home Screen.

## Testing

`npm test` runs Node's built-in test runner over pure logic, using deterministic fake CSVs from
`scripts/make-samples.mjs` plus regression tests for each bug found during manual testing
(unmatched transfers counted as income, blank-number checks, double-escaped memos, and others).

## Tradeoffs and non-goals

- **Restore replaces, not merges.** It is simple and predictable. Merge-by-key restore is on the roadmap.
- **No sync.** Each device keeps its own copy. Sync would need a server or a cloud account, which this project avoids on purpose.
- **Wells Fargo layouts only.** The parser is isolated in `wf.js`, so other banks need only another parser.
- **No AI categorization.** It would send transactions to a server, which breaks the local-only guarantee.

## Plan phase 3: retirement

`js/retirement.js` runs one Monte Carlo from today to the plan-until age: contributions until retirement (same random numbers as `projection.js`, so the balance at retirement matches when the glide path is off), then inflation-adjusted withdrawals less other income. A path runs out the first month it cannot cover the need. The glide path rebalances each account's stock and bond money yearly along a straight line. Plan data is v3 (`retirement`, `income`, `glide`); v2 plans and backups load with defaults. No network use. Withdrawals are before tax; rebalancing is assumed tax-free.

## Housing (plan data v5)

`js/housing.js` turns `plan.housing` (rent, or a mortgage and ownership costs) into monthly nominal costs. `lifecycle` adds them to each retirement month's need, so a mortgage stops at its payoff month while tax, insurance, HOA and upkeep keep rising with inflation. With housing on, `retirement.spending` means everything except housing. Type `none` (the default, and what older plans and backups load as) changes nothing. `normalizePlan` clamps every housing field. Home value only sizes upkeep and is never spendable. No network use.

## Plan phase 5: healthcare costs

`js/health.js` (pure functions) adds healthcare to the retirement run when `plan.health.enabled` (off by default, so older plans give the same results). Per year of age from retirement: the pre-65 gap (premium plus out-of-pocket), then from 65 Medicare (Part B + D from a dated, editable premium table or an override, plus supplement and out-of-pocket), plus an optional long-term care scenario (care cost for N years from an age, with an optional insurance premium paid until care starts). Costs are in today's dollars and grow at `health.inflationPct`, separate from general inflation. `lifecycle` adds the monthly amount to the need on top of retirement spending. Plan data is v6 (`health`); v5 and older plans load with healthcare off. No network use.
