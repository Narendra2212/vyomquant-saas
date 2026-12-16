---
name: vyomquant-trading-ux
description: Product-specific UI/UX guidance for VyomQuant's algorithmic crypto trading terminal. Use when designing or redesigning any route in algo22-terminal — dashboard, strategy builder, strategy management and detail, backtester, paper trading, live trading, exchange manager, signal trace, trade history, risk settings, billing, profile, auth, onboarding wizard, marketplace or the public landing page. Covers information hierarchy for each page type, financial number formatting and precision, P&L and drawdown presentation, strategy lifecycle states, order and position tables, signal timelines, exchange connection and MFA flows, empty and error states, and UX writing for traders. Read before changing layout or content on any VyomQuant page.
license: Proprietary — VyomQuant / Aerora Dynamics Private Limited
metadata:
  author: VyomQuant frontend team
  version: 1.0.0
  applies_to: algo22-terminal/src/pages
---

# VyomQuant Trading UX

VyomQuant is an **operational workspace**, not a marketing surface. The user is a
trader deciding whether to act. Optimise for scanning, comparison and confidence.

Read with `vyomquant-design-system` (tokens and primitives) and
`vyomquant-trading-safety-ux` (anything that moves money).

## 1. Product character

Convey precision, reliability and control. Avoid the generic AI-dashboard
vocabulary: no decorative gradients, glow borders, neon accents, glassmorphism,
oversized headings inside `/app/*`, repetitive equal-weight card grids, or
decorative illustrations in operational views.

Information density is a **feature**. A trader comparing eight strategies wants
them on one screen, not eight scroll-lengths apart. Density must come from
disciplined alignment and typography, never from cramming.

## 2. Route inventory

Public: `/`, `/download`, `/legal/{terms,privacy,risk,refund}`, `/marketplace`
Auth: `/signin`, `/signup`, `/reset-password`, `/2fa`, `/wizard`
Admin: `/admin/{waitlist,marketplace,payouts}`
App: `/app/dashboard`, `/app/live-trading`, `/app/paper-trading`,
`/app/strategies`, `/app/strategies/:strategyId`, `/app/builder`,
`/app/backtest`, `/app/signal-trace`, `/app/signal-trace/:signalId`,
`/app/trades`, `/app/marketplace`, `/app/exchange`, `/app/risk`,
`/app/billing`, `/app/profile`, `/app/2fa`, `/app/support`, `/app/notifications`

Navigation comes from the single table in `components/shell/navigation.js`
(`NAV_ENTRIES`, `routeTitle`). Secondary routes live in the sidebar footer via
`shell/AccountMenu`. **Never create a second route list** — a stale copy silently
bounces users to the dashboard.

## 3. Financial number presentation

This is where trading UIs earn or lose trust.

- **Tabular numerals everywhere.** Any column of numbers must align on the decimal.
- **Precision follows the market, not a global default.** BTC quantity and a
  JASMY price need different decimal places. Derive from exchange/market metadata.
  Never apply one rounding rule to every asset.
- **Never round in a way that misleads.** If a value is truncated for display,
  make the full value available (tooltip, detail view, export).
- **Always signed P&L.** `+1,240.50` / `−318.22`. Never drop the sign; never show a
  loss in a neutral colour. `token.status.profit` / `token.status.loss`, through
  `ds/PnLDisplay`.
- **Colour is never the only signal.** Pair with sign and, where space allows, a
  direction glyph. Red/green alone fails colour-blind users and WCAG.
- **Percentages state their basis.** "+12.4%" against what — entry, day open,
  allocated capital? Label it or put it in a column header.
- **Timestamps are consistent and unambiguous.** One format per context, timezone
  stated. Relative time ("2m ago") is fine for recency, but absolute time must be
  reachable for anything auditable.
- **Currency is explicit.** Never an unlabelled number where quote currency varies.
- **Unknown is not zero.** `NOT_AVAILABLE` (`'—'`). A flat P&L and an unknown P&L
  must look different.

## 4. Page-by-page hierarchy

### `/app/dashboard`
The answer to "what is my money doing right now", above the fold.

Order: **account state** (equity, available balance, realised/unrealised P&L) →
**attention** (errors, disconnected exchanges, breached risk limits, failed
strategies) → **active strategies** with environment and live P&L → **recent
activity** (fills, signals) → **charts**.

Attention items outrank everything except account state. A failed live strategy
must not sit below a chart. Do not render a tile for a metric the backend cannot
provide — omit it.

### `/app/builder` — Strategy Builder
The most complex surface (`reactflow` is used here). Progressive disclosure
without hiding consequence.

Make continuously visible: what is being configured, which pair and exchange,
whether configuration is valid, what remains before deployment.

- Group as: identity → market → entry → exit → risk and sizing → review.
- `ds/Accordion` (`ADVANCED_FIELDS_ATTR`, `partitionAdvanced`) separates advanced
  fields. Advanced ≠ hidden; it means collapsed by default with a visible count.
- Validate per field on blur and show a review summary before deploy. Never let a
  user reach deploy to discover the first error.
- **Unsaved-change warnings are required** on navigate-away. Losing a strategy
  configuration is a serious data loss.
- If a code editor exists, **keep it** and improve it. Do not replace an expressive
  editor with a reduced form builder.
- Preview must be labelled a preview and must not imply an order was placed.

### `/app/strategies` and `/app/strategies/:strategyId`
A management table, not a card grid. Columns: name, environment, status, exchange,
pair, allocation, P&L, last execution, error, actions.

- `ds/StrategyStatus` (`normaliseStrategyStatus`, `resolveStrategyHealth`,
  `STRATEGY_STATUSES`) owns status rendering. Do not restate status logic.
- `running`, `paused`, `pending`, `stopped` and `failed` must be visually distinct
  and distinguishable without colour.
- A strategy in error shows the reason inline — not only behind a click.
- Destructive and live-transition actions belong below the divider in
  `ds/OverflowMenu` (`SEPARATED_GROUP_LABEL`), never adjacent to a benign action.
- Search, filter and sort via `ds/FilterBar`; show the active filter count
  (`COUNT_ATTR`) and an appropriate empty variant (`emptyVariantFor`).

### `/app/backtest` — Backtester
Should read like quantitative research software.

Configuration: pair, timeframe, period, starting capital, **fees**, **slippage**,
strategy parameters. Fees and slippage are not optional detail — a backtest
without them is not informative, and their values must be shown with the results.

Results: equity curve with drawdown beneath it on a shared x-axis, then
distribution and trade list. Define every metric (win rate, profit factor, Sharpe,
max drawdown) in a `ds/Tooltip` — do not assume shared definitions.

State the period, the assumptions and that results are simulated. **Never present
a backtest as realised performance.** Progress must be real progress, not a
spinner implying unknown work.

### `/app/paper-trading`
Functionally close to live, and must never be mistaken for it.
`ds/TradingEnvironmentBadge` with `token.env.paper`, visible without scrolling, on
every panel that shows a balance, position or order. Simulated balances labelled
simulated at the point of display.

### `/app/live-trading`
Highest-stakes route. Prioritise clarity and error prevention over density.

Above the fold: environment (live), exchange connection health, account, open
positions with unrealised P&L, risk exposure against limits. Then recent
executions and errors.

Every action path goes through `ds/ConfirmDialog` with named consequences.
Connection loss degrades the data and marks it stale; it must not blank the page.
See `vyomquant-trading-safety-ux` and `vyomquant-live-interface-engineering`.

### `/app/exchange` — Exchange Manager
A connection lifecycle, not a form dump.

Per exchange: connection status (measured, via `ds/ExchangeStatus` and
`isMeasuredLatency`), account identity, key permissions, last successful call,
test-connection action, reconnect, disconnect (confirmed).

Credential entry: masked by default, explicit reveal, never persisted client-side,
never logged. Show which permissions the key carries and warn on withdrawal rights.

**MFA must be completable inside this flow** — an inline step or modal. Sending a
user to `/app/profile` to finish connecting an exchange is a defect, not a layout
choice. Connection failures must name the cause (bad key, IP allowlist, clock
skew, permission) with a specific next action from `design/errorCopy.js`.

### `/app/signal-trace` and `/app/signal-trace/:signalId`
An investigative timeline answering "why did this happen, and what did the
exchange say".

Stages, each with timestamp, duration, outcome and identifiers: signal generated →
conditions evaluated → strategy decision → risk validation → execution request →
exchange response → order status → result.

Show the **evaluated condition values**, not just pass/fail — that is the point of
the page. Expose correlation, order and client-order ids as copyable monospace.
Show a failed stage's real error payload. A rejected signal is a normal outcome,
not an error state for the page.

### `/app/trades` — Trade History
A data exploration surface. `ds/DataTable` with `ds/FilterBar`.

Filters: date range, exchange, pair, strategy, side, environment. Columns: time,
pair, side, entry, exit, quantity, P&L, fees, duration, strategy, order id.

Fees are a column, not a footnote — net P&L is what the user actually earned.
Environment must be a visible column so paper rows are never read as live.
Declare responsive column priority through `DROPPED_PRIORITY` rather than letting
the table scroll off-screen. Honour server-side pagination; never claim a total
the backend did not return. Virtualise only if the real dataset needs it.

### `/app/risk`, `/app/billing`, `/app/profile`
- **Risk** — show current exposure against each limit, not just the setting. Use
  `ds/RiskIndicator`; never restate thresholds.
- **Billing** — plan, cycle, renewal date, trial state, payment method, invoices.
  Never alter amounts, plans, cycles or payment integration behaviour. Entitlement
  state comes from `design/entitlements.js` and `design/subscriptionState.js`.
- **Profile** — identity, security, MFA enrolment, notification preferences, theme.
  Group by concern; each group saves independently with its own feedback.

### Auth and onboarding
`/signin`, `/signup`, `/reset-password`, `/2fa`, `/wizard`.

Accessible labelled fields via `ds/Field`. Specific errors — distinguish "wrong
password" from "account not found" only as far as the security model allows, and
never leave the user guessing what to do next. Session expiry explains itself and
returns the user where they were. `/wizard` should reach a first real outcome
(exchange connected, or a paper strategy running) rather than a tour.

### Public pages
`/`, `/download`, `/legal/*`, `/marketplace`. Apply `frontend-design`,
`design-taste-frontend` and `hallmark` here — distinctive art direction is
appropriate on marketing surfaces in a way it is not inside the terminal.

Describe only what the product does. Use **genuine product screenshots**; never a
mocked interface presented as real functionality, and never fabricated performance
figures or testimonials.

## 5. Empty states

Every list needs a designed empty state via `ds/EmptyState`
(`REQUIRED_EMPTY_FIELDS` is enforced): no strategies, no exchanges, no positions,
no orders, no trades, no signals, no backtests, no notifications, no invoices.

Each must say what is absent, why that is expected, and the single next action.
Distinguish **"nothing yet"** from **"nothing matches your filters"** — the second
offers clearing filters, and `emptyVariantFor` already makes that choice.

## 6. UX writing

- Name the action: "Deploy to live", "Run backtest", "Connect exchange" — not
  "Submit" or "OK".
- Prefer the trader's vocabulary: position, fill, slippage, drawdown, notional.
  Don't simplify away a term that carries financial meaning.
- Errors state what happened, why if known, and the next action. Error copy lives
  in `design/errorCopy.js` and `design/apiErrors.js` — reuse it; do not inline new
  strings that drift from it.
- Never imply certainty the system does not have. "Order submitted" ≠ "Order filled".
- Avoid exclamation marks and congratulation in operational contexts.

## 7. Checklist

- [ ] Hierarchy matches the page's actual decision, with attention items high
- [ ] Environment labelled on every money-bearing surface
- [ ] Tabular numerals; market-appropriate precision; signed P&L; labelled basis
- [ ] Missing values as `NOT_AVAILABLE`; no fabricated metric or tile
- [ ] `ds/` primitives reused; status logic not restated
- [ ] Filters show active count; both empty variants handled
- [ ] Backtest and paper results labelled simulated, with fees and slippage shown
- [ ] MFA completable inside its own flow
- [ ] Responsive column priority declared for every wide table
- [ ] Action labels name the action; error copy sourced from `design/errorCopy.js`
