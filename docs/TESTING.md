# TESTING.md

> Complete Quality Assurance guide for the Budgeting App.

---

# Philosophy

Financial software must prioritise correctness over speed.

A beautiful UI with incorrect financial calculations is unacceptable.

Every feature should be verified before merging.

Testing is not optional.

Testing is part of development.

---

# Regression Checklist

Run this checklist before every release.

### Wallet history, carry precision and frozen currency (5.6.2)

`tests/wallet-reset.test.ts` covers reset archiving, confirmed-fix archive data,
month-scoped Wallet movements, source-record retention, and reset accounting.
`tests/wallet-treasury.test.ts` covers exclusive Wallet category mapping,
legacy `Fix` classification across adjustment, personal and budget-transfer
types, preserved cash/budget effects, money-in/out totals, cent-exact
positive/negative carry chains, historical edits, reset closes and stable
historical totals across an exchange-rate refresh. `tests/wallet-rate-invariance.test.ts`
also covers conversion and rate invariance. For a
rendered check, run the app and verify each movement appears in one Wallet
group; then inspect Settings → Financial history → Wallet history and Fixes.
The Fixes tab opens by default and should include entries marked with Source
`Fix` while those entries stay out of regular Wallet groups.
In the active editable month, confirm that a Fix row can be edited and deleted;
select an older month and unlock historical editing before repeating those
actions. Confirm the Wallet movement-type dropdown includes `Fix`.

### Wallet cash and loan totals (5.6.3)

`tests/wallet-treasury.test.ts` verifies that legacy positive and negative
`rollover` rows do not alter Wallet Balance, Personal Balance, or the loan
adjusted total. `tests/wallet-principal.test.ts` covers both lending and
borrowing: the principal changes cash once, the active receivable/payable is
applied once to the “Total including active loans” card, and budget plus
personal positions reconcile. The Wallet UI also labels each active loan as
receivable or payable and exposes its conversion action.

### Loan-separated balances and history cleanup (5.7.0)

The focused wallet suites assert that active loan-linked rows are excluded from
ordinary Wallet/Budget/Personal balances and added once to the loan-inclusive
total, while settled/converted rows remain ordinary history. Loan rows expose
their source → destination route.
`tests/wallet-reset.test.ts` covers selected-history deletion: selected
non-loan rows and their archive copies are removed, while linked loan rows are
preserved. The Settings → Financial history Wallet and Fixes tabs provide the
same selected/all deletion actions with confirmation.

The 2026-12-16 full run passed **1,079 tests with 84 skipped** across 59
files; frontend and server builds and `git diff --check` also passed.

## Last recorded automated run — 2026-08-22

- `npm test` with `TEST_DATABASE_URL` set: passed — **542 tests across 30 files** (467 unit, 75 integration against local PostgreSQL 17).
- `npm run build` and `npm run server:build`: passed.

## 5.6.3 verification — 2026-12-16

- `npm test`: **1,077 tests passed, 84 skipped** across 59 passing files (3
  database-dependent files skipped without `TEST_DATABASE_URL`).
- `npm run build`: passed (TypeScript and Vite production bundle).
- `npm run server:build`: passed.
- `git diff --check`: passed.

### Wallet/loan release check (5.4.3)

The focused Wallet, Analytics, and Report suites cover carryover/reset derivation, monthly allocation history, loan-linked movement accounting, projections, and report generation. Database integration additionally round-trips `wallet_entries.loan_id`, `loan_movement`, and `loan_budget_effect`; this catches the failure mode where a client-only loan feature disappears after a server reload.

| Suite | Covers |
| --- | --- |
| `tests/payment-cycles.test.ts` | The two new cost models, on the specification's own examples. That €20 × 2/week paid every 10 sessions is **one €200 payment every 35 days**; that €60/year anchored to 14 September produces 2026, 2027, 2028; that a full year of the timeline yields **exactly one** occurrence for an annual charge; that neither model invents a date when there is no baseline; leap-day clamping; and that `paymentsBetween` returns `null` for every model it does not own |
| additions to `tests/db-integration.test.ts` | Round trips for the session-pack triple, the fixed-yearly baseline, activity `icon_url` / `icon_source_url`, and wishlist `icon_url` — plus an upgrade test that creates `activities` and `wishlist_items` in their pre-013 shape and asserts migration 013 adds the columns |

### Falsify, then confirm

Three claims this pass were checked by breaking them first. A test that has never failed has not been shown to test anything.

- **Migration 013.** One `ALTER` removed from the migration; the upgrade test fails with the column missing. Restored; it passes. Without this the test would have passed trivially — `initializeSchema` also declares the columns, so on a *fresh* database they exist either way. The test exists to cover the *upgrade* path, and only the pre-013 fixture makes it do that.
- **The historical layering fix.** The old `.historical-period > * { z-index: 1 }` rule reinstated in the live page; two period-popover controls are captured by the banner again. Removed; every overlapping control hit-tests as reachable.
- **The editor focus bug.** `tests/editor-typing.test.tsx` still fails against the pre-fix component, as it did when written.

### Verifying a rendered result, not a computed one

Some of this pass could not be asserted in Node, because the defect is in what the browser composites rather than in what a function returns. Those were driven through Chrome DevTools against the running app:

- **Contrast** — a sweep over every text node on ten tabs in both themes. It must composite **gradients**, not just `background-color`: the previous sweep read the colour alone, measured every tinted card and the historical banner against the page behind them, and reported zero failures while six real ones were on screen.
- **Hit-testing** — `elementFromPoint` at the centre of every popover control that physically overlaps the historical banner. "It looks like it is on top" is not the same claim as "it receives the pointer".
- **Animation direction** — the computed `animation-name` and the keyframes' actual transforms, read in both directions. A screenshot cannot tell you which way something moved.
- **Typed input** — the renewal date entered key by key. The automation tool's `fill` sets the DOM value without reaching React's `onChange`, so it reported success while the component's state stayed empty. Anything that must prove a *user* can do something has to go through real key events.

Earlier suites:

| Suite | Covers |
| --- | --- |
| `tests/external-funding.test.ts` | Rule 7, built on the specification's own worked example — €1,000 budget, €300 personal, €200 external, €700 remaining — asserted across pacing, burn rate, forecast, categories, comparisons, week/month/year, and the report |
| `tests/editor-typing.test.tsx` | The editor focus bug. Types "Amazon Flight Simulator Hardware" one character at a time and asserts focus and caret after each one |
| `tests/dashboard-widgets.test.ts` | Reconciling a stored dashboard arrangement against the sections that exist |
| additions to `tests/api-validation.test.ts` | Per-field validation of `PATCH /snapshot/settings` |
| additions to `tests/upcoming.test.ts` | The manual next-renewal date, including that it never changes a cost |
| additions to `tests/exchange-rates.test.ts` | Tracked currencies, and what may not be untracked |
| additions to `tests/report.test.ts` | Custom-range reports, and what they refuse to state |
| additions to `tests/db-integration.test.ts` | Round trips for `monthly_notes` and `next_renewal_date`, including malformed stored values |

The 5.4.2 regression cases also assert that a historical month's pacing reads
its recorded wallet allocation, and that changing a loan's direction, currency
and year updates its principal and repayment movements before deletion removes
all linked entries. These require no database migration: the existing
`loan_id`, `loan_movement` and `loan_budget_effect` fields carry the relationship.
The projection checks cover future-dated purchases, a known annual activity
renewal, elapsed-day pacing and the same-month prior-year fallback; future
transactions are excluded from actual spend and counted once in the forecast.
Wallet principal tests also assert that lending and fully repaying leaves the
loan-adjusted total unchanged, that returned cash is counted once, and that the
personal and budget amounts reconcile when a loan originates from Budget. The
shared-editor test suite is run alongside these checks for timestamp layout
regressions.

### The first component test, and why there is only one

`tests/editor-typing.test.tsx` runs under jsdom (`// @vitest-environment jsdom` — no global config change, so every other suite stays in Node and stays fast). It exists because the bug it covers cost more time than any other in the project, and because a unit test could not have caught it: the defect was a React effect dependency, visible only when a component re-renders.

It was written against the *broken* code first and confirmed to fail. A regression test that has never failed is a guess.

### Multi-device concurrency

`tests/api-integration.test.ts` covers the cases that matter for two devices:

- the server assigns the revision, so a client claiming `revision: 9999` cannot set it;
- a write built on a stale base is rejected **even when its own revision is higher** — the offline-device case that could previously overwrite another device;
- two devices reading the same base: the first write wins, the second gets 409 with the current snapshot;
- after adopting the server revision, the loser's retry succeeds.

### Historical allocation and carry-in editor check (5.5.0)

Run `npm.cmd test -- --configLoader runner --reporter=dot --silent=true tests/wallet-treasury.test.ts tests/analytics-charts.test.ts tests/analytics-budget-bars.test.ts tests/analytics-selectors.test.ts tests/projection.test.ts tests/i18n.test.ts`. Confirm an unallocated historical month can be added an actual allocation, carry-in corrections change the budget claim but not wallet cash, and downstream month carry recalculates. Check charts use the new allocation for that month and keep missing months neutral. Then run `npm.cmd run build -- --configLoader runner` and `npm.cmd run server:build`; inspect the Wallet editor and Home/Stats/Analytics in the browser. No migration is required for this release.

## Test layers

**Domain and store tests** (always run) cover period/ISO-week semantics, currency handling, analytics selectors, historical write guards, and repository SQL shape.

**Database integration** (`tests/db-integration.test.ts`) runs the real schema DDL, migrations, and `SnapshotRepository` against a live PostgreSQL server. Mocked-driver tests cannot catch multi-statement templates, integers bound to BOOLEAN columns, or broken `ON CONFLICT` targets — every one of which was failing in real PostgreSQL and passing against the mock.

**API integration** (`tests/api-integration.test.ts`) boots the real Express app and drives it over HTTP, exercising route → validation → service → repository → PostgreSQL, including the 409 conflict path and a simulated two-device exchange.

Both suites are skipped unless `TEST_DATABASE_URL` is set, so the default `npm test` stays fast and dependency-free.

### Running the database tests

```bash
# Any disposable PostgreSQL database works.
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/budget npm run test:db
```

The Neon serverless driver speaks HTTP to Neon and cannot target a local server, so the suites inject a node-postgres adapter through `setDatabase()` that presents the same interface (tagged template plus `transaction([...])`). The SQL under test is therefore identical to what production sends. Each suite creates its own PostgreSQL schema (`test_repo`, `test_api`) so parallel files do not collide.

### Running the app against local PostgreSQL

```bash
LOCAL_PG_URL=postgres://postgres@127.0.0.1:5432/budget npm run server:dev:pg   # real API on :3001
npm run dev                                                                    # Vite proxies /api to it
```

## What automated tests do not cover

- The Neon HTTP transport itself, notably `sql.transaction([...])`.
- Production Vercel routing and a production `DATABASE_URL`.
- Physically separate devices (two isolated browser contexts were used instead).
- Swipe gestures end to end. The maths is unit-tested (`tests/swipe.test.ts`); the pointer sequence is not.

Browser checks — theme switching, period navigation, historical mode, mobile widths from 320px, and both themes — were driven through Chrome DevTools this session and are recorded in `implementation_plan.md`. They are not yet automated; a Playwright suite is the obvious next step.

### Scripted browser checks worth repeating

Two of this session's checks were scripts run in the DevTools console rather than assertions in a file, and both are worth re-running after any change in their area. Neither needs a framework.

**Typing, in the real browser.** Set the value character by character through the native setter and dispatch `input`, asserting `document.activeElement`, `selectionStart` and node identity after each keystroke. This is what proved the editor fix against a real React render, rather than against jsdom's approximation of one.

**Contrast, everywhere.** Walk every text node on every tab, composite the translucent backgrounds behind it, compute the ratio against the computed font size and weight, and report anything under AA. The last run covered ten tabs in both themes and returned zero. Before it, twenty elements failed — including `--text-tertiary`, the token behind every caption in the app. **Do not eyeball a colour change**; this is how the failing value got in.

## General

☐ Application starts

☐ Backend starts

☐ Database connects

☐ No console errors

☐ No API errors

☐ Build succeeds

☐ Production build succeeds

☐ Deployment succeeds

---

# Budget

Verify:

☐ Budget can be created

☐ Budget can be edited

☐ Budget can be deleted

☐ Budget approvals still work

☐ Previous approvals remain accessible

☐ Historical budgets remain unchanged

☐ Suggested budget calculates correctly

☐ Rounding still works

Examples:

1234 → 1300

5601 → 5700

---

# Transactions

Test:

Create

Edit

Delete

Undo (future)

Duplicate (future)

Verify:

☐ Notes

☐ Date

☐ Category

☐ Amount

☐ Currency

☐ Payment Source

☐ Budget Source

☐ Recurrence

All changes should persist after refresh.

---

# Categories

Verify:

Create

Edit

Delete

Colour

Icon

Description

Subcategory

Sorting

Hierarchy

Changing category metadata should NOT modify historical snapshots.

---

# Recurring Expenses

Test:

Daily

Weekly

Monthly

Quarterly

Yearly

Future custom recurrence

Verify:

Correct dates

Correct totals

Correct dashboard values

Correct forecasts

Correct suggestions

---

# Currency Conversion

Verify:

Selected currency changes display only.

Stored values remain unchanged.

EUR equivalent always displays.

No duplicate EUR.

Rounding remains correct.

Historical values remain stable.

---

# Historical Mode

Verify:

Month navigation

Week navigation

Year navigation

Historical banner

Historical outline

Historical calculations

Historical snapshots

Historical approvals

Historical analytics

Historical mode must NEVER modify data.

---

# Dashboard

Verify:

Budget Remaining

Monthly Spending

Budget Progress

Recurring Total

Forecast

Burn Rate

Savings

Health Score

Category Graphs

Trend Graphs

Historical Comparison

Everything updates correctly.

---

# Analytics

Verify:

Charts

Filters

Comparisons

Forecasts

Category breakdown

Monthly trend

Weekly trend

Yearly trend

No incorrect percentages.

---

# Mobile

Test:

iPhone

Android

Small phone

Tablet

Landscape

Portrait

Verify:

No overflow

No clipping

No tiny buttons

No hidden dialogs

Comfortable spacing

Large touch targets

---

# Desktop

Verify:

1080p

1440p

4K

Ultra-wide

Window resizing

---

# Accessibility

Verify:

Keyboard navigation

Tab order

Focus indicators

ARIA labels

Screen reader compatibility

Reduced motion

Colour contrast

---

# Performance

Check:

Dashboard load time

Navigation speed

Chart rendering

Search speed

Filtering speed

Database response

Bundle size

Memory usage

---

# Deployment

Verify:

GitHub repository

Vercel deployment

Environment variables

Database connection

HTTPS

Production API

---

# Future Automated Testing

Recommended:

Vitest

Playwright

React Testing Library

API integration tests

Database tests

Performance tests

Accessibility tests

Visual regression tests

---

# Release Checklist

Before every release:

✔ Build

✔ Test

✔ Deploy Preview

✔ Verify Database

✔ Verify Dashboard

✔ Verify Mobile

✔ Verify Historical Data

✔ Verify Analytics

✔ Verify Budget

✔ Merge

✔ Deploy

Never release without verification.
# Manual user-flow account — 5.1.9

Use this dedicated local test account for the currency/rounding flow:

- Email: `rounding-hotfix@example.test`
- Password: `RoundingHotfix-2026-09-11!`

When a local database is configured, the flow records two foreign-currency spending transactions, enables
**Round each converted amount up to whole units** in Settings, changes the app
display currency while keeping the wallet currency unchanged, and verifies
that each converted transaction is rounded independently while original
amounts remain unchanged.

This account was reserved for the 5.1.9 user-flow test; it could not be
created in the current environment because no database connection is
configured.
