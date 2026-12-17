# Dashboard Mobile UX Audit

The state of `/app/dashboard` before this phase, its data contracts as they actually
are, and what the audit found. Implementation is in
`DASHBOARD-RESPONSIVE-IMPLEMENTATION.md`; evidence is in
`DASHBOARD-POPULATED-VISUAL-QA.md`.

## 1. Route and composition

| Item | Value |
|---|---|
| Path | `/app/dashboard` (and `/app` → redirect) |
| Component | `src/pages/Dashboard.jsx` |
| Guards | `AuthGuard` → `LoadingProvider` → `AppShell` |
| Mobile access tier | `READ_ONLY` below 768px, via `shell/ResponsiveGate` |
| Read | One call: `GET /api/dashboard?equity_days&environment` |

Structure, read from the source rather than assumed:

- `PageHeader` — title, environment badge, two selectors (`meta`), Refresh (`actions`).
- Kill switch row — Emergency Halt / Resume Trading.
- **Tier 1** — `Account summary`, four figures in one `data-page-tier="1"` container.
- **Tier 2** — active strategies, open positions, system & exchange health, recent
  signals, recent orders, equity curve. Each a `ds/Panel` driven by the one read's
  state.

The page was already thoughtfully responsive before this phase. Its grids carried
`grid-cols-1 xl:grid-cols-4` and `grid-cols-1 lg:grid-cols-2`, with comments
documenting earlier breakpoint work. **It did not need restructuring**, which is why
this phase changed four lines of layout and no information architecture below tier 1.

## 2. Data contracts — traced, not guessed

Source of truth: typedefs in `src/api/modules/dashboard.js`. The three hazards named
in the brief are real and are quoted here as the file states them.

### 2.1 `risk.current_drawdown_pct` — DEPRECATED

> carries `today_return_pct`, not a drawdown, so a profitable day reads as a positive
> "drawdown". Read `current_drawdown_pct_v2` instead.

**Already handled correctly.** A repository-wide search found it only in comments and
in a `DEPRECATED_PATHS` denylist in `src/design/pageFields.js` — an enforcement guard,
not a read. `Dashboard.jsx` states it is "read by nothing", and that is accurate.

### 2.2 `risk.current_drawdown_pct_v2`

`number | null`. `null` when no drawdown can be measured — **never `0.0` as a
stand-in**.

### 2.3 `risk.open_positions_count`

`number | null`. An `int` when positions were counted, `null` when they could not be
read, and never `0`, because

> a count of zero is the safest-looking reading a broken positions read could publish.

`risk_score` is `null` alongside it.

### 2.4 Empty `positions` is ambiguous

An empty array alone does not prove there are no positions. `degraded` is what
separates "none" from "unknown". The `positionsUnreadable` fixture exists for exactly
this pair.

**No misuse was found to fix.** The UI already reads the safe fields and already
renders `—` rather than a zero when a figure is unavailable — visible in the
`freshAccount` and `positionsUnreadable` captures.

## 3. What the audit found

The page's problems were **presentational and only visible with data**. Full
measurements in `DASHBOARD-POPULATED-VISUAL-QA.md` §4.

1. **Tier-1 figures overlapped each other on a phone** — `grid-cols-2` gave 117px
   cells for figures needing up to 202px.
2. **A long figure overflowed even a tablet cell** — 320px of content in 306px, a
   defect no breakpoint can address because it is a property of the value.
3. **The LIVE badge was drawn over the environment chip group at exactly 768px.**
4. **Header controls clipped on all six read-only routes** — addressed in the
   preceding phase.

### 3.1 The methodological finding

Every one of the first three was **invisible to numeric diagnostics**. Document
overflow, `scrollWidth` and `USER-SCROLLABLE-X` all read zero throughout, because a
collision, a truncation and a glyph spilling over a neighbour all leave the document
exactly as wide as the viewport.

Worse, the probes themselves reported false passes three times: against the `<h1>`
only, against a selector that matched nothing, and against boxes that tile correctly
while their text does not. Each is recorded in
`DASHBOARD-POPULATED-VISUAL-QA.md` §6 with the assertion that now prevents it.

**Numeric diagnostics are necessary and not sufficient.** The screenshots found every
defect in this phase.

## 4. Planned responsive presentation

### 4.1 Phone, below 768px — implemented

- Read-only strip stating that trading controls are withheld.
- 64px primary header: title, environment badge, icon-only Refresh.
- 40px secondary row: environment and equity-period selectors — **reads, reflowed
  rather than withheld**, because a trader who cannot tell live from paper is a safety
  problem, not a layout one.
- Emergency Halt **disabled with the width named**, not hidden, so nobody concludes the
  kill switch is gone.
- Tier 1 single-column, figures one step down the type scale.

### 4.2 Tablet, 768–1023px — implemented

- No read-only strip; full capability.
- Secondary row **retained through this band** (`lg:hidden`), because the selectors do
  not fit the primary row until ~820px.
- Full `--text-figure` size and the two-up tier-1 reading.

### 4.3 Laptop and desktop — unchanged by construction

Every change in this phase is scoped by `sm:`, `md:` or `lg:`, or by a value-length
branch that leaves ordinary figures alone. The 1024/1280/1440 captures confirm it.

## 5. Outstanding

- **Below tier 1, nothing has mobile IA.** Dense tables, multi-panel grids and the
  equity curve still lay out as they do on a desktop. They appear in the screenshots
  and are not assertion-backed.
- The brief's personalisation items — rearrangeable widgets, hide/show, saved layouts
  — are not implemented.
- Chart dimensions and keyboard interaction are not asserted in the populated suite.
- Landscape orientation is untested.
- The fixtures model the contract from typedefs; no contract test runs against the
  real API, so a server-side shape change would pass here and break production.
