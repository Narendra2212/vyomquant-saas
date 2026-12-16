/**
 * PaperTrading.jsx — the Paper_Trading_UI (Requirements 20.1 – 20.6, 18.11, 18.15).
 *
 * Routed at `/app/paper-trading` inside the existing `<AuthGuard>` → `<AppShell>` tree, lazily
 * loaded from `src/App.jsx` beside the other authenticated pages, and reachable from the sidebar.
 *
 * WHAT THIS PAGE DOES NOT BUILD
 * -----------------------------
 * No HTTP client, no base URL, no host (Requirement 20.2). Every call travels `api.paper` and
 * `api.library`, which travel the shared `../apiClient` — so the token header, the retries, the
 * circuit breaker and the error envelope are the same ones the rest of the product gets. The
 * design system is `../components/ui-legacy/primitives` plus `../components/ui/*`, the
 * notification mechanism is `window.showToast(type, message)` that `AppShell` installs, and the
 * state management is `useAppState`.
 *
 * WHERE EVERY DISPLAYED FIGURE COMES FROM
 * ---------------------------------------
 * | display                        | source                                                     |
 * |--------------------------------|------------------------------------------------------------|
 * | market-data status             | `sessions.get()` → `feed_state`, `feed_transport`, `market_data_source` |
 * | session status                 | `sessions.get()` → `session_state`                         |
 * | current price                  | `sessions.events()` → latest `market_tick.close`           |
 * | equity                         | `sessions.equity()` → latest snapshot `total_equity`       |
 * | cash                           | `sessions.equity()` → `available_balance` / `locked_balance`|
 * | unrealized PnL                 | `sessions.metrics()` → `unrealized_pnl`                    |
 * | realized PnL                   | `sessions.metrics()` → `realized_pnl`                      |
 * | total return                   | `sessions.metrics()` → `total_return_pct`                   |
 * | max drawdown                   | `sessions.metrics()` → `max_drawdown_amount` / `_fraction` |
 * | win rate                       | `sessions.metrics()` → `win_rate`                          |
 * | trade count                    | `sessions.metrics()` → `closed_trade_count`, `sessions.trades()` → `count` |
 * | open positions                 | `sessions.positions()`                                     |
 * | open orders                    | `sessions.orders()`, non-terminal `order_state`            |
 * | completed trades               | `sessions.trades()`                                        |
 * | equity curve                   | `sessions.equity()` — the persisted snapshots (Req 18.11)   |
 * | PnL chart                      | `sessions.events()` → `paper_pnl_updated`                  |
 * | drawdown chart                 | `sessions.events()` → `paper_drawdown_updated`             |
 * | price series + trade markers   | `sessions.events()` → `market_tick` + `paper_order_*filled`|
 * | signal stream                  | `sessions.events()` → `signal_generated`                   |
 * | execution events               | `sessions.events()` → the order and session lifecycle frames |
 * | feed latency and health        | `sessions.events()` → `market_tick.latency_ms`, `feed_state` |
 *
 * There is no display on this page without a server-side source, and no figure is derived by
 * arithmetic on another. In particular:
 *
 * * **The equity curve's data source is the equity read and nothing else.** `equityCurvePoints`
 *   takes the `equity` array as its only argument (Requirement 18.11), so a reconnect or a
 *   remount redraws the same curve — it has no access to event state to accumulate.
 * * **`metrics: null` with `computed: false` renders as "not computed", never as zero**, and the
 *   same holds field by field: a `null` `win_rate` is an absent win rate, not a zero one
 *   (Requirements 18.10, 28.5).
 * * **A `stale` figure renders its last validated price instant** rather than presenting itself
 *   as current (Requirement 18.15).
 * * **Money is formatted, never computed.** See `./paperTradingFormat` — integer Minor_Units are
 *   decimal-shifted by moving characters and exact `NUMERIC` decimals are rendered digit for
 *   digit. No total on this page is a float.
 *
 * THE EIGHT PANEL STATES (task 32.3, Requirement 20.5) AND THE SIGNAL EACH IS DERIVED FROM
 * ----------------------------------------------------------------------------------------
 * {@link PanelBody} is the ONE renderer for all eight; every panel on this page routes through
 * it. No branch of it renders a stale or fabricated value in place of an error — an error state
 * is what the panel shows, not a zero.
 *
 * | state                  | derived from                                                      |
 * |------------------------|-------------------------------------------------------------------|
 * | `loading`              | the read's own `status`, before it settled                        |
 * | `empty`                | a **settled** read whose collection or series is empty            |
 * | `error-with-retry`     | `classifyReadFailure` fell through: a status that is not 401/403 and no recognised code |
 * | `disabled`             | `session_state` admits none of pause / resume / stop / reset       |
 * | `unauthorised`         | a 401 or 403 on the read, or a `subscription_refused` frame carrying `CHANNEL_FORBIDDEN` / `CHANNEL_UNAUTHENTICATED` |
 * | `expired-subscription` | the server's own reason code — `MARKETPLACE_SUBSCRIPTION_EXPIRED` / `_NOT_SUBSCRIBED` / `_OPERATION_NOT_PERMITTED`, `PAPER_START_REFUSED` with `details.reason`, or a `my-strategies` entry's `entitling: false` |
 * | `unavailable-strategy` | `MARKETPLACE_STRATEGY_UNAVAILABLE`, `PAPER_START_REFUSED` with `details.validation = STRATEGY_NOT_EXECUTABLE`, or an entry's `unavailable_reason` |
 * | `feed-disconnected`    | `session.feed_state` is not in `TRADEABLE_FEED_STATES`             |
 *
 * The `entitling` / `unavailable_reason` vocabulary is the server's own and is read exactly as
 * `Strategies.jsx` reads it, so the two pages and the eventual refusal name one condition.
 *
 * The reconnecting indicator is `websocketClient.onStatusChange` reporting `connecting` or
 * `reconnecting` — see {@link RECONNECTING_SOCKET_STATUSES} for why both spellings are read.
 *
 * THE REALTIME WIRING AND ITS BOUNDS (task 32.4, Requirements 19.8, 20.8, 27.5)
 * ----------------------------------------------------------------------------
 * One `useEffect`, keyed on `sessionId`, holds everything the route creates for a session and
 * disposes of all of it — see THE SINGLE SESSION EFFECT below for the full list. Live frames go
 * through `retainFrames`, which is the single place Requirement 27.5's bounds are enforced (500
 * events, 1000 ticks) and is pure, so a test asserts the bounds without rendering. Each chart
 * series is bounded to {@link MAX_CHART_POINTS_PER_SERIES} where it is built, and the retained
 * counts are disclosed on screen rather than being an invisible policy.
 *
 * THE RESPONSIVE LAYOUT (task 32.5, Requirement 20.7)
 * ---------------------------------------------------
 * One measurement drives all of it: {@link useObservedWidth} puts a single `ResizeObserver` on the
 * page root and reports the width available to its children — the content box, with the page's own
 * padding already excluded. `layoutModeForWidth` turns that into one of three modes, and every
 * responsive decision on the page reads that mode:
 *
 * | region                                                        | wide (≥ 768) | < 768      | < 640            |
 * |---------------------------------------------------------------|--------------|------------|------------------|
 * | session controls (5 fields, `minmax(180px, 1fr)`)             | auto-fit     | one column | one column       |
 * | last stop / last reset reports (`minmax(220px, 1fr)`)         | auto-fit     | one column | one column       |
 * | session operations (task 32.3's sub-panel)                    | wrapping row | one column | one column       |
 * | status strip (`minmax(230px, 1fr)`)                           | auto-fit     | one column | one column       |
 * | feed telemetry, Activity tab (`minmax(230px, 1fr)`)           | auto-fit     | one column | one column       |
 * | tier-1 figures (`minmax(300px, 1fr)`)                         | auto-fit     | one column | one column       |
 * | tier-2 figures (`minmax(220px, 1fr)`)                         | auto-fit     | one column | one column       |
 * | figure sources, collapsed (`minmax(260px, 1fr)`)              | auto-fit     | one column | one column       |
 * | PnL + drawdown charts (`minmax(320px, 1fr)`)                   | auto-fit     | one column | one column       |
 * | signal stream + execution events (`minmax(320px, 1fr)`)        | auto-fit     | one column | one column       |
 * | the five tables                                                | table        | table      | stacked `<dl>`   |
 *
 * Three things make "no horizontal overflow between 360 px and 1920 px" structural rather than
 * hoped for:
 *
 * * **No grid track can be wider than its container.** `responsiveGridColumns` emits
 *   `minmax(min(Npx, 100%), 1fr)` in the wide layout and `minmax(0, 1fr)` in the collapsed ones.
 *   The first holds even before the first measurement arrives and in an environment with no
 *   `ResizeObserver` at all; the second has no min-content floor, so a `<select>` cannot push it.
 * * **No word can be wider than its line.** `overflowWrap: 'anywhere'` on the page root is
 *   inherited by every descendant, so a 36-character session identifier in a panel subtitle breaks
 *   rather than widening the panel. It affects intrinsic sizing, which `break-word` does not.
 * * **Every table's horizontal scroll stays inside its own panel**, and below 640 px there is no
 *   horizontal scroll at all because {@link DataTable} renders label/value pairs instead. The
 *   pairs are a real `<dl>`, so the column header stays associated with the value — a stacked row
 *   loses the visual header, not the programmatic one.
 *
 * Chart width is `ResponsiveContainer`'s own `ResizeObserver` (recharts 3.8.1 observes its
 * container and re-renders at its width), so this page adds no second observer for it. What a
 * percentage width cannot fix is `YAxis width` and `XAxis minTickGap` — fixed pixel reservations
 * taken out of the plot — and those come from `chartGeometry(layoutMode)`.
 *
 * TASK 25.2 — WHY THE THREE TABLE REGIONS DO NOT CONSUME `components/trading/*`
 * ----------------------------------------------------------------------------
 * §7.8 (4) reads Requirement 12.1's "same visual language" structurally: the position, order and
 * execution surfaces should be the SAME components Live Trading renders — `PositionsPanel`,
 * `OrdersPanel`, `ExecutionsPanel`, parameterised by environment — and task 20.2 extracted those
 * three for this consumer specifically. They are not consumed here, and the reason is a shape
 * mismatch rather than a preference.
 *
 * **Those three panels have exactly one content model, and it is `slots`**: a flat array of
 * declared fields rendered as ONE row of equally-weighted `ds/Metric` figures inside `ds/Panel`.
 * They expose no `children`, no row set and no column set. That is the right model for Live
 * Trading, whose position, order and execution surfaces are each a single record's figures — see
 * `pages/LiveTrading.jsx`'s tier 2 and tier 3, where `slots` is a tier's projected field list.
 * This page's three surfaces are not single records. `sessions.positions()`, the non-terminal arm
 * of `sessions.orders()` and the lifecycle frames of `sessions.events()` are each a COLLECTION,
 * rendered by {@link DataTable} as N rows of 7, 10 and 8–9 columns. There is no projection from N
 * records onto one row of figures that does not drop records, and dropping records is not a
 * retoken.
 *
 * Two capabilities this page already holds would go with the conversion, and both are named
 * requirements:
 *
 * * **Requirement 20.7's stacked layout.** Below {@link STACKED_TABLE_MAX_WIDTH}
 *   {@link DataTable} renders each row as a real `<dl>` whose `<dt>` is the column header the
 *   cell sat under — the programmatic association a stacked table otherwise loses. A row of
 *   `ds/Metric` carries no column header, so that association has nowhere to survive; it is not a
 *   matter of restyling the row.
 * * **Requirement 20.5's eight states.** `ds/Panel` validates `state` against
 *   `hooks/usePanelState`'s eight and renders every non-`ready` body itself, and
 *   {@link PANEL_STATES} here is a DIFFERENT eight: `PAPER_TRADING_STATE_TO_PANEL_STATE` maps
 *   only four of them, collapsing `expired-subscription` and `unavailable-strategy` onto one
 *   `unavailable`. Routing these panels through it would merge two distinct server refusals, drop
 *   each read's own reason code, and replace `idle`'s "select or start a session" with nothing at
 *   all. Driving `ds/Panel` at a permanent `ready` so {@link PanelBody} could stay underneath
 *   would be worse than either: the `<section>` would then advertise `data-panel-state="ready"`
 *   over a body reading "This read did not complete", which is the one claim Requirement 14.5
 *   exists to rule out.
 *
 * So the part of Requirement 12.1 that can be met here is met: the environment vocabulary is
 * shared, `ENVIRONMENT.PAPER` is where both {@link SimulatedTag} and the page-level
 * `TradingEnvironmentBadge` take their hue, wash, border and glyph, and neither names a colour of
 * its own (task 25.1). The row-shaped panels are the part that cannot be. What would make the
 * structural reading available is a collection content model on the shared panels plus a state
 * vocabulary that admits this page's eight — changes to `components/trading/*` and to §11.1, not
 * to this page, and not ones to make while Live Trading is the only other consumer.
 *
 * TASK 8.1, SLICE 1 OF 3 — THE SHARED STYLE OBJECTS TAKE A DECLARED STEP
 * ----------------------------------------------------------------------
 * The ten module-level style objects below no longer name a device-pixel size. Each carries the
 * note Requirement 2.4 asks for, in the form `fontSize: 9 → --text-micro (label)`, and each step
 * comes from §2.4's ordered procedure rather than from the number it replaced:
 *
 * | object                             | was | role         | step           |
 * |------------------------------------|-----|--------------|----------------|
 * | `labelStyle`, `tableCaptionStyle`  |   9 | Q4 label     | `--text-micro` |
 * | `thStyle`, `stackedLabelStyle`     |   9 | Q4 label     | `--text-micro` |
 * | the {@link PanelNotice} eyebrow    |   9 | Q4 label     | `--text-micro` |
 * | `fieldStyle`                       |  11 | Q3 control   | `--text-body`  |
 * | `tdStyle`, `stackedValueStyle`     |  11 | Q6 cell      | `--text-small` |
 * | {@link StatusPill}                 |  10 | Q5 chip      | `--text-micro` |
 * | {@link SimulatedTag}               |   8 | Q5 chip      | `--text-micro` |
 *
 * `tdStyle`, `stackedValueStyle` and `StatusPill` are already at their step's value, so they do
 * not move; the other seven grow. **{@link SimulatedTag} is the one that costs layout** — it is
 * the only text on the page two pixels below the floor, it renders at 19 call sites beside every
 * figure and in every panel title, and +25% does not fit inside `padding: '1px 5px'` with a
 * `nowrap`. §2.5's yields are taken in its declared order and recorded on the object itself.
 *
 * Slices 2 and 3 hold the remaining call sites in the JSX body — the seventeen 9px explanations
 * Requirement 2.3 is written about, `:707`'s conditional, the eight recharts axis props and the
 * page `<h1>` — so this file's budget entry falls but does not reach zero here, and it stays.
 *
 * TASK 8.1, SLICE 2 OF 3 — THE SENTENCES STOP BEING RENDERED BELOW THE FLOOR
 * --------------------------------------------------------------------------
 * Twenty-three call sites in the JSX body, every one of them §2.4's **Q1 — a finite verb, or a
 * terminal full stop, or prose that wraps** — take `--text-body`. Same note form as slice 1:
 *
 * | cohort                                                        | was | step          |
 * |---------------------------------------------------------------|-----|---------------|
 * | 17 hints, notes, footnotes and explanations                    |   9 | `--text-body` |
 * | 5 report lists, the tooltip body, prose blocks, the `alert`     |  10 | `--text-body` |
 * | the mixed-role legend row — declaration REMOVED                |   9 | see below     |
 *
 * **This is the slice the complaint was about.** Five of the seventeen are the multi-sentence
 * explanations `production-launch-hardening` required this page to make about its own honesty —
 * that a negative latency means the clocks disagree and is shown as recorded, that no price is
 * carried forward and none is synthesised, that three series stay distinguishable without relying
 * on colour — and they were rendered 31% below the legibility floor. They grow by 44%. **Not one
 * word of any of them changed**, and §2.5's rule that prose is never truncated is why.
 *
 * The legend row above the price chart is §2.4's **one declaration, three roles** case: one
 * `fontSize: 9` covered two chart legend labels (Q4 → `--text-micro`) and one sentence about
 * where fill markers are placed (Q1 → `--text-body`), so the container declares no size at all
 * and each child takes its own step. Picking one step for the row is wrong for two of the three.
 *
 * §2.5's yields: no call site in this slice carried `whiteSpace: 'nowrap'`, so yield 1 — let it
 * wrap — was already available and is what absorbs the growth. The stop and reset report lists
 * additionally take yield 2, moving `gap: 6` onto `space['2']` now that their rows wrap inside a
 * 220px track; their columns are NOT reduced, because yield 1 came first and sufficed.
 *
 * Slice 3 holds what is left: the eight recharts axis props, the two remaining 10px chips and
 * seven 11px call sites, the 16px latency figure, `:707`'s conditional and the page `<h1>`.
 *
 * TASK 8.1, SLICE 3 OF 3 — THE PAGE REACHES ZERO
 * ----------------------------------------------
 * The last eighteen, plus the two constructs the ratchet's patterns cannot see:
 *
 * | cohort                                                  | was       | step             |
 * |---------------------------------------------------------|-----------|------------------|
 * | 8 recharts axis props, via {@link CHART_TICK_FONT_SIZE}  | `={9}`    | `--text-micro`   |
 * | 2 reconnecting chips (Q5)                                | 10        | `--text-micro`   |
 * | 6 panel-state sentences + the page subtitle (Q1)         | 11        | `--text-body`    |
 * | the latency figure (Q7; §2.2's undefined tie, resolves up)| 16        | `--text-section` |
 * | {@link Figure}'s value — ONE step, not two                | 13 / 18   | `--text-section` |
 * | that value's unit `<span>` — one step below its figure    | 11        | `--text-title`   |
 * | the page `<h1>` — invisible to the ratchet               | `1.25rem` | `--text-page`    |
 *
 * **The conditional is the case §2.6 promised.** `fontSize: missing ? 13 : 18` was one role
 * wearing two numbers: both arms render the value this panel exists to report and differ only in
 * which string. The 13 existed because the not-available marker overflowed at 18, and
 * `wordBreak: 'break-all'` beneath it was the standing evidence it overflowed anyway. Requirement
 * 19.3 forbids shrinking a reason to reduce clutter, and shredding one mid-word is the same defect
 * in another form, so **both went**: one step at `--text-section`, no `break-all`, and §2.5's
 * yield 3 pays for it — the figures grid moves from `gridColumns(200)` to `gridColumns(220)`,
 * fitting one fewer track at the same width. No prose was truncated and nothing shrank.
 *
 * The `<h1>` changes no ratchet number — an off-scale rem matches no pattern — so it is recorded
 * here. This page now measures **zero** and its budget entry is DELETED, not set to 0 (Req 1.5).
 *
 * THE RETAIL PASS THIS PAGE WAS SKIPPED BY, AND WHAT IT CHANGED (Requirements 7, 8)
 * --------------------------------------------------------------------------------
 * `retail-ui-simplification` task 8.1 took this page's 51 absolute font sizes to zero, which grew
 * twenty-three sentences by 44% and moved the figures grid from a 200px track floor to 220px. Task
 * 12 then did the other half of that pass — moving standing prose behind disclosure, and giving a
 * fresh account one next action — on `LiveTrading`, `SignalTrace` and `Dashboard`. **This page was
 * not in that list, and the reason is a measurement artefact rather than a decision:** §1.7 seeded
 * `standing-prose.budget.js` from top-level `const` string constants, and this page writes its
 * copy inline in JSX, so it has no entry in that guard and never appeared among the eight. It was
 * left bigger and denser than task 8.1 found it.
 *
 * Six changes, all of them placement and weight. No control, field, request, read, confirmation
 * or panel state is removed (Requirements 16.2–16.5), and no `pageFields` reason and no
 * `usePanelState` copy is touched (Requirement 19.3).
 *
 * | # | change                                                      | what moved, and where to                       |
 * |---|-------------------------------------------------------------|------------------------------------------------|
 * | 1 | the controls card leads with the session picker              | the 5-field start form, into a `ds/Accordion`  |
 * | 2 | the status strip drops from four panels to two               | market-data status + feed latency, to Activity |
 * | 3 | the nine figures split into a tier-1 pair and a tier-2 six   | nothing; `--text-figure` on equity and return  |
 * | 4 | three absence sentences stop standing over present values    | provenance, into the sources disclosure        |
 * | 5 | the stop and reset reports lead with their outcome           | ten readings, into {@link ReportDetail}        |
 * | 6 | the equity curve's methodology leaves its footnote           | one sentence, into a per-chart disclosure      |
 *
 * **The ordering change is the one a trader notices.** The controls card used to lead with
 * creating a session, put the four transitions under it, and leave the picker last — so returning
 * to a running session meant scrolling past a form and past four buttons that stay disabled until
 * a session is picked. Pick, then operate, then create.
 *
 * **What may NOT go behind a disclosure, and did not.** A feed outside `TRADEABLE_FEED_STATES`
 * stops the session filling orders. The two panels that report the feed's own record moved to the
 * Activity tab, but the CONSEQUENCE renders in Overview whenever it holds, as a conditional banner
 * — task 12.3's rule, which is that a disclosure may collapse the explanation and never the state
 * it explains. The same rule decides changes 5 and 6: a stop that did not complete shows every
 * reading with no disclosure at all, and the equity footnote keeps the sentence saying the plot is
 * INCOMPLETE while collapsing only the sentence about plot order. `Current price` additionally
 * keeps its own `feed-disconnected` state, so the figure an outage invalidates still refuses to
 * print a number, and no absence account or refusal code is in any disclosure: each renders beside
 * its figure, in the state it is about, through `absentHint` or {@link PanelBody}.
 *
 * **Nothing here lowers a budget.** No absolute size is introduced, so the deleted font-size entry
 * stays deleted; `standing-prose.budget.js` has no entry for this page to lower, and adding a
 * ninth entry would edit a list Requirement 7.4 enumerates, which is a spec change and not this
 * pass's. Raised as a finding instead: that guard cannot see any page that writes its copy inline.
 *
 * The regression lives in `tests/unit/pages/paperTradingRetailLayout.test.jsx`, which asserts
 * ORDER, DISCLOSURE STATE and WEIGHT — the three things `PaperTrading.test.jsx` cannot catch,
 * because all 49 of its declarations assert that something is PRESENT and this pass changed where
 * things are rather than whether they are there.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  Clock,
  DollarSign,
  FlaskConical,
  Layers,
  Lock,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Square,
  TrendingDown,
  TrendingUp,
  Unplug,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';

// Task UX-02: the two call sites that still read from `components/common/primitives.jsx`
// (`ui-legacy`'s own home, despite the import path) now read their `ds/` replacements —
// `SectionHeader` for `PanelTitle` (its own docblock: "the header of a `ui/Card` that has
// not yet migrated", exactly this page's situation) and `LoadingState`'s `Spinner`. Neither
// swap touches a byte of this page's own eight-state vocabulary in `PanelBody` above: that
// vocabulary is this page's own and is additive to, not replaced by, `ds/Panel`'s four — see
// TASK 25.2 in the module docblock for why `ds/Panel` itself is not the destination here.
import { SectionHeader } from '../components/ds/SectionHeader';
import { Spinner } from '../components/ds/LoadingState';
// Task 10.8: every failure on this page is worded by `design/errorCopy.js` and nothing else.
// `extractErrorMessage` used to fill these slots and fell through to `JSON.stringify(detail)`
// and then `err.message`, so an axios message and a FastAPI dump reached the screen verbatim
// (Requirement 14.4). `errorLine` is the one-line form of `translateError`'s authored copy.
import { errorLine } from '../design/errorLine';
// Task UX-03: the page header is the shared primitive, not this page's own `<h1>` and flex
// row. Twelve pages were already on it and this was the only trading page that was not, so it
// was also the only one without the reserved block height that keeps the content below from
// jumping while a route settles. See the call site for why `environment` is NOT passed to it.
import { PageHeader } from '../components/ds/PageHeader';
// MOBILE-RO-03. The gate's published decision, read for `viewport` only.
import { useViewportAccess } from '../components/shell/ResponsiveGate';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
// Task 25.1 / Requirement 12.2. The page-level environment statement is the shared
// `ds/` badge rather than this page's own span, and `ENVIRONMENT.PAPER` is where the
// per-figure tag below now takes its hue, wash and border style from — so the indigo
// treatment lives in `design/semantic.js` and not in two places on this page.
import { TradingEnvironmentBadge } from '../components/ds/TradingEnvironmentBadge';
// Pure layout/grouping change: the ~16 panels below are progressively disclosed under four
// tabs (Overview, Positions & Orders, Charts, Activity) rather than all stacked at once. Every
// panel keeps its own props, state and conditionals verbatim — `Tabs` mounts all four panels and
// only toggles `hidden` on the inactive ones, so nothing here changes what a panel computes.
import { Tabs } from '../components/ds/Tabs';
// The creation form and the figure derivations are collapsed behind this rather than deleted.
// `ds/Accordion` already exists, is already keyboard-operable, and already UNMOUNTS its closed
// body instead of hiding it with CSS, so a collapsed region is not a set of invisible tab
// stops. Requirement 17.3 forbids a new primitive for this and none is needed:
// `retail-ui-simplification` task 12.3 put Live Trading’s two safety caveats behind the same
// one, and its `countNoun` prop exists for exactly the non-"setting" case the figure
// derivations below are. `partitionAdvanced` is deliberately NOT used — the collapsed sets
// here are whole regions, not the advanced tail of one form, so each declares its own set.
import { Accordion } from '../components/ds/Accordion';
// Task 25.1 part 2. `statusToken` is the ONE state → colour mapping (§4.1, Requirement 1.4):
// the four tone words below name a group in it rather than a hue. `token` is read directly for
// everything that is NOT a state — surfaces, rules, the three content greys, radii and spacing.
import { statusToken } from '../design/semantic';
import { token } from '../design/tokens';
import { alpha } from '../design/alpha';
import { useAppState } from '../AppState';
import { api } from '../api';
import websocketClient from '../websocketClient';
import {
  CONNECTED_SOCKET_STATUS,
  DEFAULT_CURRENCY,
  EMPTY_RETAINED,
  FEED_STATE_COPY,
  MAX_CHART_POINTS_PER_SERIES,
  MAX_RETAINED_EVENTS,
  MAX_RETAINED_TICKS,
  PANEL_IDLE,
  PANEL_READY,
  PANEL_STATES,
  SESSION_STATE_COPY,
  SUBSCRIPTION_REFUSED_TYPE,
  SUPPORTED_CURRENCIES,
  TRADEABLE_FEED_STATES,
  boundedTail,
  channelRefusalPanelState,
  chartGeometry,
  classifyReadFailure,
  deriveFromFrames,
  entitlementPanelState,
  entitlementReasonText,
  equityCurvePoints,
  formatClock,
  formatCount,
  formatFractionAsPercent,
  formatInstant,
  formatLatency,
  formatMinorUnits,
  formatMoneyDecimal,
  formatPercentValue,
  formatPrice,
  formatQuantity,
  isOpenOrder,
  isReconnectingStatus,
  isSingleColumnLayout,
  isStackedLayout,
  layoutModeForWidth,
  parseCapitalToMinor,
  responsiveGridColumns,
  retainFrames,
  toChartNumber,
  nextCandleCloseHint,
} from './paperTradingFormat';

// ═══════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

/** The timeframes the rest of the product offers, unchanged (see `Backtester.jsx`). */
const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'];

/** The action name `GET /api/library/my-strategies` uses for "may start a Paper_Session". */
const ACTION_START_PAPER = 'start_paper';

/**
 * The five fields of the start form, by the `id` each `<label htmlFor>` points at.
 *
 * `ds/Accordion` asserts this is non-empty and reports its length beside the toggle
 * ("5 settings"), so the count a closed region advertises is derived from the form rather than
 * typed into the title. Keep it in step with the five `<label htmlFor>` targets below: a field
 * added to the form and not to this list would be collapsed but uncounted.
 */
const SESSION_FORM_FIELD_IDS = Object.freeze([
  'paper-strategy',
  'paper-symbol',
  'paper-timeframe',
  'paper-currency',
  'paper-capital',
]);

/**
 * Where each figure on this page comes from, for the collapsed region under the grid.
 *
 * This is the module docblock's own source table rendered for the TRADER instead of only for
 * the next reader of this file — same reads, same fields. It exists so that the provenance
 * sentences which used to stand under every figure can stop standing under figures that HAVE a
 * value without becoming unreachable (Requirement 19.6: moved, not shortened).
 *
 * TWO ENTRIES ARE QUOTED VERBATIM FROM THE TILES THEY CAME OFF. `unrealized-pnl` and
 * `realized-pnl` open with the exact strings those two figures passed as `hint` before this
 * change — "From open quantity at the latest validated price." and "From closed quantity at
 * recorded fill prices." Not a word of either moved. The rest are new sentences, for figures
 * whose derivation this page never stated at all.
 *
 * NOT A SUBSTITUTE FOR AN ABSENCE REASON. Nothing in here explains why a figure is MISSING;
 * `absentHint` and `PanelBody` do that, beside the figure, in the state it applies to. Putting
 * an absence account behind a closed disclosure is `design.md §6.2`'s failure — a trader would
 * read "Not computed" with the reason one click away — so this region holds derivations of
 * figures that exist, and nothing else.
 *
 * The labels carry no currency, because this list is static while `sessionCurrency` is not. Two
 * of them ("Total return", "Win rate") are therefore character-identical to their tile’s label.
 * That is safe, and worth knowing for anyone writing a test against this page: `ds/Accordion`
 * unmounts its body while closed, so the two strings are never in the document at once unless a
 * trader opens the region, at which point a query needs `within()` to stay unambiguous.
 */
const FIGURE_SOURCES = Object.freeze([
  Object.freeze({
    id: 'equity',
    label: 'Equity',
    source: 'The latest persisted equity snapshot’s total_equity, from sessions.equity().',
  }),
  Object.freeze({
    id: 'total-return',
    label: 'Total return',
    source: 'The metrics row’s total_return_pct, from sessions.metrics().',
  }),
  Object.freeze({
    id: 'cash-available',
    label: 'Cash — available',
    source: 'The latest snapshot’s available_balance, with locked_balance reported beside it.',
  }),
  Object.freeze({
    id: 'unrealized-pnl',
    label: 'Unrealized PnL',
    source: 'From open quantity at the latest validated price. The metrics row’s unrealized_pnl.',
  }),
  Object.freeze({
    id: 'realized-pnl',
    label: 'Realized PnL',
    source: 'From closed quantity at recorded fill prices. The metrics row’s realized_pnl.',
  }),
  Object.freeze({
    id: 'max-drawdown',
    label: 'Max drawdown',
    source:
      'The metrics row’s max_drawdown_amount, computed over the persisted equity snapshots, '
      + 'with max_drawdown_fraction as the share of peak equity.',
  }),
  Object.freeze({
    id: 'win-rate',
    label: 'Win rate',
    source:
      'The metrics row’s win_rate, computed over the closed round-trips listed as completed '
      + 'trades.',
  }),
  Object.freeze({
    id: 'closed-trades',
    label: 'Closed trades',
    source:
      'The metrics row’s closed_trade_count where one is computed, otherwise the count returned '
      + 'by the closed round-trip read. Each figure says on its face which of the two it used.',
  }),
  Object.freeze({
    id: 'current-price',
    label: 'Current price',
    source:
      'The close of the latest validated market_tick event. No price is carried forward and none '
      + 'is synthesised.',
  }),
]);

/** The ids above, for `ds/Accordion`'s required declared set and its "9 figures" count. */
const FIGURE_SOURCE_FIELDS = Object.freeze(FIGURE_SOURCES.map((entry) => entry.id));

/**
 * The readings each report renders, declared so {@link ReportDetail}'s toggle counts them.
 *
 * Both lists are the `<li>` set below, in order. They are ids rather than labels because that is
 * what `ds/Accordion` asserts on and reports a length for; the labels stay in the JSX, beside the
 * values they introduce.
 */
const STOP_REPORT_READINGS = Object.freeze([
  'outstanding',
  'finals-committed',
  'finals-reason',
  'finals-stale',
  'loop-settled',
  'registrations-closed',
]);

const RESET_REPORT_READINGS = Object.freeze([
  'restored-capital',
  'orders-cancelled',
  'orders-not-cancellable',
  'positions-closed',
]);

/** The equity curve's methodology note, declared so its disclosure can count it. */
const EQUITY_CURVE_NOTES = Object.freeze(['plot-order']);

/**
 * `ws_channels.PAPER_FAMILY.channel(session_id)` — `paper.{session_id}`.
 *
 * `PAPER_FAMILY.namespace` is `'paper'` and the separator is a dot; the server builds the same
 * name through the family, and `core/websocket_auth` resolves `paper_sessions.user_id` for it.
 * A name is not an authorisation: the server may answer with a `subscription_refused` frame,
 * which is what this page renders its `unauthorised` state from.
 */
const paperChannelName = (sessionId) => `paper.${sessionId}`;

/**
 * The one socket path this app uses, and the reconnect policy a live view needs.
 *
 * Both are `useBuilderRealtime`'s, imported by value rather than re-derived: the ref count that
 * makes "one connection per browser session" true lives on `websocketClient`, so a second path
 * or a second policy here would be a second socket in all but name — which `design.md` forbids.
 * `maxAttempts: Infinity` is only safe because the delay is capped and jittered, which is why
 * the two travel together.
 */
const PAPER_SOCKET_PATH = '/ws/telemetry';
const PAPER_RECONNECT_POLICY = Object.freeze({
  maxAttempts: Infinity,
  baseDelayMs: 500,
  maxDelayMs: 30000,
  jitterMs: 250,
});

/**
 * The safety poll's period.
 *
 * It re-reads the session and its metrics **only while the socket is not connected**, which is
 * the one condition under which a live view would otherwise sit on stale figures reporting
 * itself current. While frames are arriving it does nothing, so a healthy session pays for no
 * extra round trip.
 */
const SAFETY_POLL_INTERVAL_MS = 30000;

/**
 * The session states the safety poll re-reads.
 *
 * `CREATED` has emitted nothing and `STOPPED` will emit nothing more, so re-reading either is a
 * request whose answer is already known. The interval itself still runs and is still cleared on
 * unmount — the gate is on the request, not on the timer, because a timer that is created
 * conditionally is a timer whose teardown is conditional too.
 */
const POLLED_SESSION_STATES = Object.freeze(['RUNNING', 'PAUSED']);

/** The seven session-scoped reads this page issues, and the order it issues them in. */
const READS = {
  session: (id) => api.paper.sessions.get(id),
  equity: (id) => api.paper.sessions.equity(id),
  metrics: (id) => api.paper.sessions.metrics(id),
  positions: (id) => api.paper.sessions.positions(id),
  orders: (id) => api.paper.sessions.orders(id),
  trades: (id) => api.paper.sessions.trades(id),
  events: (id) => api.paper.sessions.events(id, 0),
};

const READ_KEYS = Object.keys(READS);

/**
 * One read's record. `status` is what a panel branches on; it is never inferred from `data`.
 *
 * `failure` is `classifyReadFailure`'s verdict — which of the eight states this read's error puts
 * its panel in, and the server signal that says so. Kept beside the human message rather than
 * replacing it: the message is what a user reads, the verdict is what the page branches on, and
 * flattening one into the other is how a 403 about an expired subscription turns into "sign in
 * again".
 */
const IDLE_READ = Object.freeze({ status: 'idle', data: null, error: null, failure: null });

const initialReads = () =>
  READ_KEYS.reduce((acc, key) => ({ ...acc, [key]: IDLE_READ }), {});

/** The sentence a panel shows in place of a figure that does not exist. */
const NOT_COMPUTED = 'Not computed';
const NOT_REPORTED = 'Not reported';

/**
 * `tone` → the `design/semantic.js` status group whose hue it takes (§4.1, Requirement 1.4).
 *
 * The four tone words are this page's own vocabulary: `paperTradingFormat.js`'s
 * `FEED_STATE_COPY` and `SESSION_STATE_COPY` name them, and every {@link StatusPill},
 * {@link PanelNotice} and {@link Figure} passes one of them. What they no longer name is a
 * COLOUR — each entry is a state `statusToken` recognises, so §4.1's table is the only thing
 * on this page that turns a tone into a hue.
 *
 * All four resolve to exactly what they resolved to before this retoken. `profit`, `warning`
 * and `loss` are the shim's `C.profit`, `C.warning` and `C.loss`; `idle` is its `C.t2`, because
 * `token.status.neutral.fg` and `token.content.secondary` are one value (`#8B95A5`) — which is
 * why `muted` can be a status group here without a fourth grey being invented for it. No tone's
 * hue differs from the one `statusToken` gives its state, so nothing is preserved against the
 * mapping and nothing is escalated by it.
 */
const TONE_STATUS = Object.freeze({
  good: 'profit',
  warn: 'warning',
  bad: 'loss',
  muted: 'idle',
});

/**
 * A tone's hue, or `null` for a tone this page does not name.
 *
 * `null` rather than a fallback colour, so each call site keeps the fallback it already had:
 * `StatusPill` and `PanelNotice` fall through to `token.content.secondary`, and `Figure` — whose
 * `tone` defaults to `null` — falls through to `token.content.primary`. Same shape as the
 * builder's `cellTone`: an unnamed tone is visibly absent from the map rather than the tail of
 * a ternary chain.
 */
const toneColour = (tone) =>
  (Object.prototype.hasOwnProperty.call(TONE_STATUS, tone) ? statusToken(TONE_STATUS[tone]).fg : null);

/**
 * The page root's padding, on every side.
 *
 * A constant rather than a mode-dependent value on purpose: the measured width is the root's
 * CONTENT box, so a padding that shrank when the layout collapsed would widen the content box,
 * which could push the width back over the threshold and oscillate between two layouts forever.
 * The padding is fixed and the thresholds are compared against the width it leaves.
 *
 * WHY THIS ONE IS A PROJECTION AND NOT `token.space['5']` ITSELF
 * -------------------------------------------------------------
 * It is the only token value on the page read ARITHMETICALLY — `clientWidth - 2 * PAGE_PADDING`
 * seeds the width measurement below — and `token.space['5']` is `'1.25rem'`, which that
 * expression would turn into `NaN`. `tokens.css` declares no `font-size` on `:root`, so the rem
 * is against the browser default; the 16 below is that default and is NOT a design token. This
 * is the same projection `ui-legacy/primitives.jsx` makes for the whole `C.space` scale, and the
 * reason that scale is numeric — it names this very expression. The VALUE is unchanged, since
 * `C.space.xl` was this same 20; it just comes from `tokens.css` now without the shim in
 * between, so the padding and `--space-5` cannot drift apart.
 */
const PAGE_PADDING = Math.round(parseFloat(token.space['5']) * 16);

/**
 * The axis tick size for this page's four charts — §2.4's **Q2, chart tick → `--text-micro`**.
 *
 * ONE declaration behind eight `fontSize={9}` props (retail-ui-simplification task 8.1). §2.4 says
 * the edit for a chart tick "belongs in the primitive, not the page", and `ds/Chart.jsx`'s `TICK`
 * and `AXIS_LABEL_STYLE` already read `token.text.micro` (task 3.2). These four charts cannot route
 * through that primitive: `ds/Chart` takes `{ kind, data, xAxis, yAxis, series }` and exposes no
 * children, so the price chart's `ReferenceLine` markers, the composed multi-series PnL and
 * drawdown plots and this page's own `ChartTooltip` rows have nowhere to go — the same collection
 * mismatch task 25.2 records above for `components/trading/*`. `TICK` itself is documented as
 * "Exported for `Chart.test.jsx` only", so importing it here would contradict the primitive's own
 * stated contract. What is left, and what §2.4's fallback asks for, is the token: the page names no
 * size of its own, and the eight axes read one declaration that moves when `--text-micro` moves.
 */
const CHART_TICK_FONT_SIZE = token.text.micro;

const panelStyle = {
  background: token.surface.raised,
  border: `1px solid ${token.line.default}`,
  borderRadius: token.radius.lg,
  padding: token.space['4'],
  minWidth: 0,
};

const labelStyle = {
  color: token.content.secondary,
  // fontSize: 9 → --text-micro (label)
  fontSize: token.text.micro,
  fontFamily: 'monospace',
  fontWeight: 900,
  letterSpacing: 2,
  textTransform: 'uppercase',
  display: 'block',
  marginBottom: 6,
};

const fieldStyle = {
  width: '100%',
  background: token.surface.inset,
  border: `1px solid ${token.line.default}`,
  borderRadius: token.radius.lg,
  padding: '8px 10px',
  // fontSize: 11 → --text-body (control text). Q3 precedes Q6: this text is editable, it has no
  // column, and it is the one place on the page where a misread costs a wrong number typed into a
  // capital field. `--text-small` would leave the trader typing below the page's own default.
  fontSize: token.text.body,
  fontFamily: 'monospace',
  color: token.content.primary,
  outline: 'none',
};

const thStyle = {
  color: token.content.muted,
  fontWeight: 700,
  padding: '8px 10px',
  textAlign: 'left',
  // fontSize: 9 → --text-micro (label). A `<th>` names the cells beneath it, so §2.4's Q4 catches
  // it before Q6 and it takes the label step rather than `tdStyle`'s table-cell step.
  fontSize: token.text.micro,
  letterSpacing: 1,
  textTransform: 'uppercase',
  whiteSpace: 'nowrap',
};

const tdStyle = {
  color: token.content.primary,
  padding: '8px 10px',
  // fontSize: 11 → --text-small (table cell). The step is the same 11px at the browser default, so
  // this cell does not grow and §2.5's first yield is not owed: `whiteSpace: 'nowrap'` stays, and
  // the column alignment that carries meaning across rows is unchanged.
  fontSize: token.text.small,
  fontFamily: 'monospace',
  whiteSpace: 'nowrap',
};

/** A table's caption, in both layouts, so the two say the same thing in the same voice. */
const tableCaptionStyle = {
  textAlign: 'left',
  color: token.content.muted,
  // fontSize: 9 → --text-micro (label)
  fontSize: token.text.micro,
  fontFamily: 'monospace',
  letterSpacing: 1,
  textTransform: 'uppercase',
  paddingBottom: 6,
};

/** One row of a table, below {@link STACKED_TABLE_MAX_WIDTH}: a two-column `<dl>`. */
const stackedRowStyle = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 88px) minmax(0, 1fr)',
  columnGap: 10,
  rowGap: 4,
  alignItems: 'baseline',
  margin: 0,
  padding: '8px 10px',
  background: token.surface.inset,
  border: `1px solid ${token.line.default}`,
  borderRadius: token.radius.md,
  minWidth: 0,
};

/** The column's header, carried into the stacked row as the `<dt>` it describes. */
const stackedLabelStyle = {
  color: token.content.muted,
  // fontSize: 9 → --text-micro (label). It is the same column header `thStyle` renders, carried
  // into the stacked row as its `<dt>`, so it takes the same step.
  fontSize: token.text.micro,
  fontFamily: 'monospace',
  fontWeight: 700,
  letterSpacing: 1,
  textTransform: 'uppercase',
  minWidth: 0,
};

const stackedValueStyle = {
  color: token.content.primary,
  // fontSize: 11 → --text-small (table cell). The stacked row is the same cell in a second layout,
  // so it takes `tdStyle`'s step and the two layouts stay the same size as well as the same voice.
  fontSize: token.text.small,
  fontFamily: 'monospace',
  margin: 0,
  minWidth: 0,
  // The nowrap of `tdStyle` is a table concern — a stacked value has one column to itself and
  // must wrap into it rather than widen it.
  whiteSpace: 'normal',
};

// ═══════════════════════════════════════════════════════════════════════════
// SMALL PRESENTATION COMPONENTS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The simulated marker Requirement 20.6 puts on every figure.
 *
 * Text, not a colour and not an icon alone, and rendered inside the same region as the figure it
 * qualifies rather than once in a page header a scrolled user cannot see.
 *
 * TASK 25.1 — WHY THIS IS NOT `ds/TradingEnvironmentBadge`, AND WHAT DID CHANGE
 * ----------------------------------------------------------------------------
 * §7.8 (1) replaces this page's labels with `TradingEnvironmentBadge environment="PAPER"`. The
 * PAGE-LEVEL label is exactly that now — see the header, where the badge's own `strip` variant
 * renders `ENVIRONMENT.PAPER.long`, which is character-for-character the copy this page used to
 * pass in as `children`. The PER-FIGURE label cannot be the badge: the badge's PAPER label is
 * `PAPER TRADING` (`design/semantic.js`'s `ENVIRONMENT.PAPER.label`, §8.2's declared four-axis
 * table), and `PaperTrading.test.jsx` asserts the exact string `Simulated` inside each of the
 * twelve figure regions, the five titled panels and the tables' cards. Rendering the badge in
 * those seats would change that text, and that suite has to keep passing unchanged. Relabelling
 * the badge is not the way out either — `ENVIRONMENT.PAPER.label` is read by every other
 * consumer and asserted by `dashboard_phase2a_ui.test.jsx`.
 *
 * So the WORD stays and the TREATMENT moves: the hue, the wash and the border style are
 * `ENVIRONMENT.PAPER`'s — the `env.paper` token — and the `FlaskConical` glyph that is
 * `ENVIRONMENT.PAPER.icon` is drawn beside the word, which is the badge's own shape axis. The
 * result is that this page names no colour of its own, and the page-level badge and the
 * per-figure tag can no longer drift apart in hue, border style or icon.
 */
/**
 * The per-figure "Simulated" statement (Requirement 20.6), kept on every figure but QUIET.
 *
 * It used to be a dashed, filled, uppercase badge on ~14 cards, under a page banner that already
 * says the whole page is paper trading, and the repetition drowned the figures it labelled. The
 * word, the flask glyph and its place in each region are unchanged, so every figure still carries
 * its own label; only the weight went: muted text, no box, no fill.
 */
const SimulatedTag = () => (
  <span
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
      fontSize: token.text.micro,
      fontWeight: 500,
      color: token.content.muted,
    }}
  >
    <FlaskConical size={11} strokeWidth={2} aria-hidden="true" />
    Simulated
  </span>
);

/**
 * A status pill carrying a shape, a word and a colour — never a colour alone.
 *
 * `tone` drives the colour; `label` is always rendered as text, so the state is legible to a
 * reader who cannot distinguish the two.
 */
const StatusPill = ({ tone = 'muted', label, Icon = null, title }) => (
  <span
    title={title}
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      // fontSize: 10 → --text-micro (chip). Already at the step's value, so the pill neither grows
      // nor owes a yield; what changes is that the number is now declared once in the token layer.
      fontSize: token.text.micro,
      fontFamily: 'monospace',
      fontWeight: 800,
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: toneColour(tone) || token.content.secondary,
      border: `1px solid ${alpha(toneColour(tone) || token.content.secondary, 33)}`,
      borderRadius: token.radius.sm,
      padding: '2px 7px',
    }}
  >
    {Icon ? <Icon size={11} aria-hidden="true" /> : null}
    {label}
  </span>
);

/**
 * The last validated price instant, shown when a figure's `stale` flag is true.
 *
 * Requirement 18.15: a stale figure renders the timestamp of the last validated price rather
 * than presenting itself as current. When no such timestamp reached the client, that is said
 * plainly — a substituted "now" would be exactly the value presented as a measurement that is
 * not one.
 *
 * THE HUE IS THE WARNING GROUP AND NOT THE ONE `statusToken('stale')` WOULD PICK. §4.1's
 * vocabulary puts `stale` in the ERROR group, and this note is amber — `C.warning` before this
 * retoken, `statusToken('warning').fg` after it, the same value either way. It is preserved
 * rather than chosen: a figure whose price stopped refreshing is a condition of the DATA, the
 * note says so in words and prints the instant, and escalating it to the red this page uses for
 * a failed read is a design decision rather than a retoken. The builder's `FEED_TONE` records
 * the same divergence for the same reason (task 24.4 part 1).
 */
const StaleNote = ({ lastPriceAt }) => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      gap: 5,
      marginTop: 4,
      color: statusToken('warning').fg,
      // fontSize: 9 → --text-body (sentence). The note names the last validated price instant, or
      // says none was reported — the statement Requirement 18.15 exists for, so it is read at the
      // default step and not below the floor.
      fontSize: token.text.body,
      fontFamily: 'monospace',
    }}
  >
    <Clock size={10} aria-hidden="true" />
    <span>
      {lastPriceAt
        ? `Stale — last validated price ${formatInstant(lastPriceAt) || lastPriceAt}`
        : 'Stale — no last validated price instant was reported with this figure'}
    </span>
  </div>
);

/**
 * A stop or reset report's diagnostic detail, disclosed only when the operation went cleanly.
 *
 * The stop report renders six `label: value` readings — outstanding subscriptions, whether the
 * finals were committed and why not, whether they are stale, whether the loop settled, how many
 * channel registrations closed — and the reset report four. All ten are true, all ten are worth
 * keeping, and none of them is what a trader wants to read when the thing worked. The headline is
 * the pill above: `Stop complete` or `Stop not complete`.
 *
 * SO THE SPLIT IS ON THE OUTCOME, NOT ON THE READER'S PATIENCE. This is task 12.3's rule, which
 * `LiveTrading.jsx` records at its own empty-state branch: a disclosure may collapse the
 * EXPLANATION and never the STATE it explains. When `settled` is true the readings go behind a
 * toggle; when it is false they render on the page with no disclosure at all, because that is the
 * one case where a trader opened this card to read them.
 *
 * `settled === false` renders them OUTSIDE an accordion rather than inside an open one, and that
 * is deliberate rather than equivalent. `defaultOpen` is read once by `useState`, so an accordion
 * already mounted when a second report replaced the first would keep the previous report's open
 * state and could present a failed stop's readings behind a closed toggle. No disclosure, no
 * stale disclosure state.
 *
 * `PaperTrading.test.jsx` depends on exactly this: its `complete: false` case asserts
 * `getByText('market_data_subscription')`, which is an `outstanding` value inside these readings.
 * It passes because an unsettled report is not disclosed.
 *
 * @param {boolean} props.settled Did the operation finish with nothing outstanding?
 * @param {string} props.title The toggle's accessible name, used only in the settled arm.
 * @param {ReadonlyArray<string>} props.fields The declared reading set, for the toggle's count.
 * @param {string} [props.note] The provenance sentence for the report, verbatim either way.
 */
const ReportDetail = ({ settled, title, fields, note = null, children }) => {
  const body = (
    <>
      {note ? (
        <div
          style={{
            color: token.content.muted,
            // Q1 — a sentence, at the default step, as every other note on this page is.
            fontSize: token.text.body,
            marginBottom: token.space['2'],
          }}
        >
          {note}
        </div>
      ) : null}
      {children}
    </>
  );

  if (settled !== true) return body;

  return (
    <Accordion title={title} fields={fields} countNoun="reading" level={4}>
      {body}
    </Accordion>
  );
};

/**
 * One figure.
 *
 * `value` of `null` renders `absent` (default "Not computed") rather than a zero: the two are
 * different statements and this component refuses to flatten them.
 */
const Figure = ({
  label,
  value,
  absent = NOT_COMPUTED,
  unit = null,
  tone = null,
  Icon = null,
  stale = false,
  lastPriceAt = null,
  hint = null,
  absentHint = null,
  emphasis = false,
  state = PANEL_READY,
  errorMessage = null,
  errorCode = null,
  onRetry = null,
  emptyText = undefined,
  feedState = null,
  feedNote = null,
}) => {
  const missing = value === null || value === undefined || value === '';
  /**
   * `hint` describes a figure that is THERE; `absentHint` accounts for one that is not.
   *
   * Three call sites used to pass one string for both, and it read as a false statement over a
   * real number: `Win rate` rendered "Absent — not zero — while no trade has closed." underneath
   * `62.50%`, and the two PnL figures explained where a value comes from whether or not there was
   * one. The sentences are unchanged and none is deleted — each now renders in the state it is
   * about, which is the rule `design.md §6.1`'s column 2 already applies to every `pageFields`
   * reason. The provenance half stays readable in every state from the disclosure below the grid,
   * so nothing became unreachable.
   *
   * `absentHint` FALLS BACK to `hint`, so the call sites that already branch on absence
   * themselves (`Equity`, `Cash`, `Max drawdown`, `Current price`) are untouched by this.
   */
  const shownHint = missing ? (absentHint ?? hint) : hint;
  const header = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
      <span style={{ ...labelStyle, marginBottom: 0 }}>{label}</span>
      {Icon ? <Icon size={13} aria-hidden="true" style={{ color: token.brand.base, flexShrink: 0 }} /> : null}
    </div>
  );

  // A figure whose read did not complete, whose subscription does not entitle or whose feed is
  // disconnected routes through the ONE non-ready renderer, so it shows that state rather than a
  // value it does not have.
  if (state !== PANEL_READY) {
    return (
      <div style={panelStyle}>
        {header}
        <PanelBody
          state={state}
          message={errorMessage}
          code={errorCode}
          onRetry={onRetry}
          emptyText={emptyText}
          feedState={feedState}
          feedNote={feedNote}
          lastPriceAt={lastPriceAt}
        />
        <div style={{ marginTop: 8 }}>
          <SimulatedTag />
        </div>
      </div>
    );
  }

  return (
    <div style={panelStyle}>
      {header}
      <div
        style={{
          color: missing ? token.content.muted : (tone ? toneColour(tone) : token.content.primary),
          fontWeight: 900,
          fontFamily: 'monospace',
          // fontSize: missing ? 13 : 18 → --text-section (value, panel-level). ONE step, not two:
          // both arms render the same element — the value this panel exists to report — and differ
          // only in which string, the figure or the not-available marker plus its reason. §2.6: the
          // 13 was a layout workaround wearing a typography mask, and it collapses to the VALUE's
          // step rather than to 13 because Requirement 19.3 forbids shrinking a reason to reduce
          // clutter. Q7's tie between `title` (14) and `section` (18) resolves up, as at `:3061`.
          //
          // `emphasis` takes a DECLARED step rather than a new one: `--text-figure` is annotated
          // `28px tier-1 metric` in `tokens.css:75`, which is what the two figures a trader opens
          // this page for are. Requirement 17's "no eighth type step" holds — this adds no step, it
          // uses the one the scale already reserves for a headline metric. All nine figures used to
          // render at one weight, so the account's value read exactly as loudly as its closed-trade
          // count and nothing on the grid said where to look first.
          fontSize: emphasis ? token.text.figure : token.text.section,
          lineHeight: 1.2,
          // `wordBreak: 'break-all'` REMOVED here. It was the standing evidence that the marker
          // overflowed at 18 anyway, and breaking "No validated market event yet" mid-word is the
          // same defect in another form — it shortens nothing and makes the reason harder to read
          // than the clutter it was avoiding. The words wrap as prose now; the page root's
          // inherited `overflowWrap: 'anywhere'` still breaks a genuinely unbreakable token, so
          // nothing widens its panel. §2.5's yield is taken on the figures grid instead.
        }}
      >
        {missing ? absent : value}
        {!missing && unit ? (
          <span
            style={{
              // fontSize: 11 → --text-title (not a role — a unit takes ONE step below its figure's
              // step and moves with it, §2.3). The figure above is `--text-section`, so this is
              // `--text-title`; it was two steps below and is now one, because the pair expresses a
              // relative contrast rather than an absolute size.
              //
              // §2.3's "moves with it" is why this reads the same `emphasis` flag: an emphasised
              // value is `--text-figure`, so its unit is `--text-page`, one step below. The pair
              // stays one step apart at both tiers rather than one tier borrowing the other's unit.
              fontSize: emphasis ? token.text.page : token.text.title,
              color: token.content.secondary,
              marginLeft: 4,
            }}
          >
            {unit}
          </span>
        ) : null}
      </div>
      {shownHint ? (
        <div
          style={{
            color: token.content.muted,
            // fontSize: 9 → --text-body (sentence). Every `hint` this component is given is prose —
            // "A price is shown only once a validated candle has arrived — none is synthesised."
            fontSize: token.text.body,
            fontFamily: 'monospace',
            marginTop: 4,
          }}
        >
          {shownHint}
        </div>
      ) : null}
      {stale ? <StaleNote lastPriceAt={lastPriceAt} /> : null}
      <div style={{ marginTop: 8 }}>
        <SimulatedTag />
      </div>
    </div>
  );
};

/**
 * A non-ready panel's block: an icon, a heading word, a sentence and — where there is one — the
 * server's own code, rendered verbatim.
 *
 * The code is shown because Requirement 20.5's eight states are a *narrowing* of a larger server
 * vocabulary: four distinct refusal codes collapse onto `expired-subscription`, and printing the
 * one that arrived is what keeps the distinction Requirement 7.10 makes on the wire from being
 * lost on screen.
 */
const PanelNotice = ({ tone, Icon, heading, testId, children, code = null, footer = null, role = 'status' }) => (
  <div
    role={role}
    aria-live={role === 'status' ? 'polite' : undefined}
    data-testid={testId}
    data-panel-state={testId}
    style={{ padding: token.space['4'], display: 'flex', flexDirection: 'column', gap: 8 }}
  >
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
      {Icon ? (
        <Icon size={13} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1, color: toneColour(tone) || token.content.secondary }} />
      ) : null}
      <div style={{ minWidth: 0 }}>
        <div
          style={{
            // fontSize: 9 → --text-micro (label). The eyebrow names the sentence beneath it — one
            // word, uppercase, at weight 900 — so it is Q4 and not Q1. The sentence itself is a
            // separate resolution and is not in this slice.
            fontSize: token.text.micro,
            color: toneColour(tone) || token.content.secondary,
            fontFamily: 'monospace',
            fontWeight: 900,
            letterSpacing: 1.5,
            textTransform: 'uppercase',
            marginBottom: 3,
          }}
        >
          {heading}
        </div>
        <div
          style={{
            color: token.content.secondary,
            // fontSize: 11 → --text-body (sentence). This is the body of every one of Requirement
            // 20.5's non-ready states — multi-clause prose that says what did not happen and what
            // is not standing in for it. `whiteSpace: 'normal'` beside it already declared that it
            // wraps, which is Q1's third test answered on the line itself.
            fontSize: token.text.body,
            fontFamily: 'monospace',
            lineHeight: 1.5,
            whiteSpace: 'normal',
          }}
        >
          {children}
        </div>
        {code ? (
          <div
            style={{
              color: token.content.muted,
              // fontSize: 9 → --text-body (sentence). It ends in a full stop and it carries the
              // server's own refusal code, which is the distinction the eight states narrow away.
              fontSize: token.text.body,
              fontFamily: 'monospace',
              marginTop: 4,
            }}
          >
            Reported by the server as <code>{code}</code>.
          </div>
        ) : null}
      </div>
    </div>
    {footer}
  </div>
);

/**
 * The one place a panel's non-ready state is rendered — all eight of Requirement 20.5's states,
 * plus `idle` (no session selected) and the pass-through to `children`.
 *
 * There is no second status renderer on this page: every panel, every figure and every chart
 * routes through here, so "an error state is what the panel shows, not a zero" is structural
 * rather than repeated. No branch below reads a figure, a collection or a previous value.
 *
 * @param {Object} props
 * @param {string} props.state - One of {@link PANEL_STATES}, {@link PANEL_IDLE} or {@link PANEL_READY}.
 * @param {string} [props.message] - The server's message for the failure, when it sent one.
 * @param {string} [props.code] - The server's own error / refusal code, rendered verbatim.
 * @param {Function} [props.onRetry] - Re-issues the read. Required for `error-with-retry` to
 *   offer a retry; a panel with no way to retry says so rather than showing a dead button.
 * @param {string} [props.disabledReason] - Why the control is unavailable in the current
 *   `session_state`. Named by the caller from the state, never guessed here.
 * @param {string} [props.feedState] - The recorded `feed_state`, for `feed-disconnected`.
 * @param {string} [props.feedNote] - `FEED_STATE_COPY[feedState].note`, verbatim.
 * @param {string} [props.lastPriceAt] - The last validated price instant (Requirement 18.15).
 */
const PanelBody = ({
  state,
  message,
  code = null,
  onRetry,
  retryLabel = 'Retry',
  errorHeading = 'This read did not complete',
  emptyText = 'Nothing recorded yet.',
  idleText = 'Pick or start a session to see this.',
  disabledReason = null,
  feedState = null,
  feedNote = null,
  lastPriceAt = null,
  children,
}) => {
  if (state === PANEL_IDLE) {
    return (
      <div
        data-testid="panel-idle"
        style={{
          padding: token.space['4'],
          color: token.content.muted,
          // fontSize: 11 → --text-body (sentence). Every `idleText` on this page is an instruction
          // with a finite verb — "Select or start a session to populate this panel."
          fontSize: token.text.body,
          fontFamily: 'monospace',
        }}
      >
        {idleText}
      </div>
    );
  }

  if (state === PANEL_STATES.LOADING) {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="panel-loading"
        data-panel-state="panel-loading"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: token.space['4'],
          color: token.content.secondary,
          // fontSize: 11 → --text-body (sentence). §2.6 groups this with the other panel state
          // text: it is what the `aria-live` region announces, so it is read, not glanced at.
          fontSize: token.text.body,
          fontFamily: 'monospace',
        }}
      >
        {/* `ds/LoadingState`'s `Spinner` colours itself from `currentColor` rather than taking a
            `color` prop (the one it replaces, `ui-legacy/primitives.jsx`'s `Spinner`, defaulted to
            `token.brand.base` regardless of its surroundings) — so this span restates that same
            colour rather than letting the spinner pick up the row's `token.content.secondary`,
            which would be a colour change this migration does not make. */}
        <span style={{ color: token.brand.base, display: 'inline-flex' }}>
          <Spinner size={14} />
        </span>
        <span>Loading…</span>
      </div>
    );
  }

  if (state === PANEL_STATES.EMPTY) {
    return (
      <div
        data-testid="panel-empty"
        data-panel-state="panel-empty"
        style={{
          padding: token.space['4'],
          color: token.content.muted,
          // fontSize: 11 → --text-body (sentence). Every `emptyText` on this page names what has not
          // been recorded yet and ends in a full stop — "No equity snapshot has been persisted for
          // this session yet."
          fontSize: token.text.body,
          fontFamily: 'monospace',
        }}
      >
        {emptyText}
      </div>
    );
  }

  if (state === PANEL_STATES.ERROR) {
    return (
      <PanelNotice
        role="alert"
        tone="bad"
        Icon={AlertTriangle}
        heading={errorHeading}
        testId="panel-error-with-retry"
        code={code}
        footer={
          onRetry ? (
            <div>
              <Button variant="outline" size="xs" onClick={onRetry}>
                {retryLabel}
              </Button>
            </div>
          ) : null
        }
      >
        {message || 'The read failed and no figure is shown in its place.'}{' '}
        {onRetry
          ? 'Try again below.'
          : 'Use Refresh at the top of the page to try again.'}
      </PanelNotice>
    );
  }

  if (state === PANEL_STATES.DISABLED) {
    return (
      <PanelNotice tone="muted" Icon={Ban} heading="Not available in this state" testId="panel-disabled">
        {disabledReason
          || 'The session state does not admit this control right now, so it is not offered.'}
      </PanelNotice>
    );
  }

  if (state === PANEL_STATES.UNAUTHORISED) {
    return (
      <PanelNotice role="alert" tone="bad" Icon={Lock} heading="Not authorised" testId="panel-unauthorised" code={code}>
        {message
          || 'This session is only readable while you are signed in as its owner. Sign in again, or open a session of your own.'}
      </PanelNotice>
    );
  }

  if (state === PANEL_STATES.EXPIRED_SUBSCRIPTION) {
    return (
      <PanelNotice
        role="alert"
        tone="warn"
        Icon={Clock}
        heading="Subscription does not entitle"
        testId="panel-expired-subscription"
        code={code}
      >
        {message
          || 'The subscription behind this strategy does not currently entitle you to run it. Renew it from the strategy listing.'}
      </PanelNotice>
    );
  }

  if (state === PANEL_STATES.UNAVAILABLE_STRATEGY) {
    return (
      <PanelNotice
        role="alert"
        tone="warn"
        Icon={XCircle}
        heading="Strategy unavailable"
        testId="panel-unavailable-strategy"
        code={code}
      >
        {message
          || 'The runnable version behind this strategy does not resolve right now, so it cannot be run.'}
      </PanelNotice>
    );
  }

  if (state === PANEL_STATES.FEED_DISCONNECTED) {
    return (
      <PanelNotice
        tone="warn"
        Icon={Unplug}
        heading="Feed disconnected"
        testId="panel-feed-disconnected"
        code={feedState || null}
      >
        {/* Three facts, and none of them is a figure: what the feed state is, what that state
            means, and when the last validated price was recorded. A price is deliberately not
            among them — Requirement 18.15's instruction is to render the INSTANT, and Requirement
            28.5's is not to present a previous value as current. */}
        {feedState
          ? feedNote
            || 'This feed state is not one of the five the platform records, so it is named verbatim above. Execution is admitted on HEALTHY alone, and no figure here is a current one.'
          : 'The session read completed and reported no feed state at all, so freshness has not been demonstrated and nothing here is presented as current.'}{' '}
        {lastPriceAt
          ? `The last validated price was recorded ${formatInstant(lastPriceAt) || lastPriceAt}.`
          : 'No last validated price instant was reported, and none is substituted.'}
      </PanelNotice>
    );
  }

  return children;
};

/** A table wrapper that keeps the horizontal scroll inside the panel rather than the page. */
const TableFrame = ({ caption, children }) => (
  <div style={{ overflowX: 'auto', maxWidth: '100%' }} data-table-layout="table">
    <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 520 }}>
      <caption style={{ captionSide: 'top', ...tableCaptionStyle }}>{caption}</caption>
      {children}
    </table>
  </div>
);

/**
 * The ONE table on this page, in both of its layouts (task 32.5, Requirement 20.7).
 *
 * Above {@link STACKED_TABLE_MAX_WIDTH} it is a `<table>` inside {@link TableFrame}, whose 520 px
 * minimum keeps any horizontal scroll inside the panel rather than on the page. Below it, a row
 * becomes a `<dl>` of the same cells: `<dt>` is the column header the cell sat under and `<dd>` is
 * the cell. The association a stacked row loses is the VISUAL one — `<dt>`/`<dd>` keeps the
 * programmatic one, so the value is still announced with its column name, which a `::before`
 * decoration on a `display: block` cell would not do.
 *
 * Both layouts render from the same `columns` array, so a cell cannot exist in one and not the
 * other, and cannot be formatted differently in the two. `render` produces the cell's content and
 * `cellStyle` its per-row style overrides — the same function feeds `<td>` and `<dd>`.
 *
 * @param {Object} props
 * @param {string} props.caption - The table's caption, rendered in both layouts.
 * @param {Array<{key: string, header: React.ReactNode, render: Function, cellStyle?: Function}>} props.columns
 * @param {Object[]} props.rows
 * @param {Function} props.rowKey - A stable React key for a row.
 * @param {boolean} props.stacked - `isStackedLayout(layoutMode)`, measured once for the page.
 */
const DataTable = ({ caption, columns, rows, rowKey, stacked }) => {
  if (!stacked) {
    return (
      <TableFrame caption={caption}>
        <thead>
          <tr style={{ borderBottom: `1px solid ${token.line.default}` }}>
            {columns.map((column) => (
              <th key={column.key} scope="col" style={thStyle}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} style={{ borderBottom: `1px solid ${alpha(token.line.default, 33)}` }}>
              {columns.map((column) => (
                <td key={column.key} style={{ ...tdStyle, ...(column.cellStyle ? column.cellStyle(row) : null) }}>
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </TableFrame>
    );
  }

  return (
    <div data-table-layout="stacked" style={{ minWidth: 0 }}>
      <div style={tableCaptionStyle}>{caption}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: token.space['2'], minWidth: 0 }}>
        {rows.map((row) => (
          <dl key={rowKey(row)} style={stackedRowStyle}>
            {columns.map((column) => (
              <React.Fragment key={column.key}>
                <dt style={stackedLabelStyle}>{column.header}</dt>
                <dd style={{ ...stackedValueStyle, ...(column.cellStyle ? column.cellStyle(row) : null), whiteSpace: 'normal' }}>
                  {column.render(row)}
                </dd>
              </React.Fragment>
            ))}
          </dl>
        ))}
      </div>
    </div>
  );
};

/**
 * A chart tooltip that shows the **exact** recorded text, not the number the chart plotted.
 *
 * `rows` names which fields of the point to render and how. The plotted number placed the pixel;
 * this is where the figure a trader reads comes from, and it is the string the server sent.
 */
const ChartTooltip = ({ active, payload, rows }) => {
  if (!active || !payload || !payload.length) return null;
  const point = payload[0].payload || {};
  return (
    <div
      style={{
        background: token.surface.panel,
        // `line.strong`, NOT `line.default`: a tooltip floats over the chart it describes, and
        // the brighter rule is what separates it from the series behind it. `C.borderLight`
        // resolved here and flattening it onto the panels' `line.default` would be a design
        // change rather than a retoken.
        border: `1px solid ${token.line.strong}`,
        borderRadius: token.radius.md,
        padding: '8px 10px',
        fontFamily: 'monospace',
        // fontSize: 10 → --text-body (sentence). The tooltip body is where the figure a trader
        // reads comes from — the recorded string, not the plotted number — so it is read at the
        // default step. It floats and is content-sized, so the growth widens it rather than
        // clipping anything.
        fontSize: token.text.body,
        color: token.content.primary,
        boxShadow: token.shadow.raised,
      }}
    >
      {rows.map(({ key, label, render }) => {
        const raw = point[key];
        const text = render ? render(raw) : raw;
        return (
          <div key={key} style={{ display: 'flex', gap: 10, justifyContent: 'space-between' }}>
            <span style={{ color: token.content.muted }}>{label}</span>
            <span>{text === null || text === undefined || text === '' ? NOT_REPORTED : text}</span>
          </div>
        );
      })}
      <div style={{ marginTop: 6 }}>
        <SimulatedTag />
      </div>
    </div>
  );
};

// ═══════════════════════════════════════════════════════════════════════════
// THE ONE MEASUREMENT THE LAYOUT IS DRIVEN FROM
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The width available to `ref`'s children, watched with one `ResizeObserver` (Requirement 20.7).
 *
 * The reported number is the element's CONTENT box — its padding already excluded — because that
 * is the width a grid track has to fit into. `contentRect.width` is that box, and the synchronous
 * seed subtracts {@link PAGE_PADDING} from `clientWidth` so the first paint and every later
 * measurement are the same quantity rather than two that differ by the padding.
 *
 * Why an observer rather than `window.innerWidth` or a `matchMedia` query on the viewport: this
 * page renders inside a shell with a 210 px sidebar, so the viewport is never the width the page
 * actually has. A sidebar that collapses, a scrollbar that appears, or a window that is resized all
 * change the available width without necessarily crossing a viewport breakpoint.
 *
 * TEARDOWN — one of two paths, both complete:
 * * with `ResizeObserver`: `observer.disconnect()`;
 * * without it (jsdom, or a browser old enough to lack it): the `resize` listener that stood in for
 *   it is removed with the matching `removeEventListener`.
 *
 * Nothing else is created here: no timer, no second listener, and no state write after the cleanup
 * has run, because both paths stop the only callers of `setWidth` before React drops the effect.
 *
 * @param {React.RefObject<HTMLElement>} ref
 * @returns {number|null} The available width, or `null` until it has been measured.
 */
function useObservedWidth(ref) {
  const [width, setWidth] = useState(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;

    // Sub-pixel churn from a scrollbar or a zoom level must not re-render the page, so a change
    // smaller than a pixel is not one.
    const report = (next) => {
      if (!Number.isFinite(next)) return;
      setWidth((prev) => (prev !== null && Math.abs(prev - next) < 1 ? prev : next));
    };

    const measureNow = () => report(Math.max(0, node.clientWidth - 2 * PAGE_PADDING));

    // Measured before the observer is installed, so the first paint after mount already uses the
    // right layout rather than laying out wide and correcting itself a frame later.
    measureNow();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measureNow);
      return () => window.removeEventListener('resize', measureNow);
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      report(entry.contentRect ? entry.contentRect.width : Math.max(0, node.clientWidth - 2 * PAGE_PADDING));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);

  return width;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE PAGE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The session to open the page on: the newest RUNNING one, else the newest PAUSED one, else none.
 * A stopped session is history, so the page does not open on it by itself.
 */
export function pickActiveSession(sessions) {
  if (!Array.isArray(sessions)) return null;
  const newestFirst = [...sessions].sort((a, b) =>
    String(b?.created_at ?? '').localeCompare(String(a?.created_at ?? '')));
  for (const state of ['RUNNING', 'PAUSED']) {
    const hit = newestFirst.find((row) => row?.session_state === state && row?.id);
    if (hit) return hit.id;
  }
  return null;
}

export default function PaperTrading() {
  /*
   * MOBILE-RO-03. How this page's refresh control is labelled. `BELOW` is exactly Tailwind's
   * `md` floor (768px), the breakpoint `ds/PageHeader`'s `md:` classes compile against, so
   * the JS branch and the CSS cannot drift. Read from the gate rather than measured here.
   */
  const { viewport } = useViewportAccess();
  const isPhone = viewport === 'BELOW';

  const appState = useAppState();
  // The existing state manager's density switch. Used for the extra envelope columns on the
  // execution log only — never to hide one of Requirement 20.4's displays.
  const uiMode = appState?.uiMode ?? 'pro';

  // ── task 32.5: the one measurement every responsive decision below reads ──
  const pageRef = useRef(null);
  const observedWidth = useObservedWidth(pageRef);
  const layoutMode = layoutModeForWidth(observedWidth);
  const stackedTables = isStackedLayout(layoutMode);
  const singleColumn = isSingleColumnLayout(layoutMode);
  const chartAxis = chartGeometry(layoutMode);
  /** A responsive `grid-template-columns` for a region that aims for `minTrackPx` tracks. */
  const gridColumns = useCallback(
    (minTrackPx) => responsiveGridColumns(minTrackPx, layoutMode),
    [layoutMode],
  );

  const [strategies, setStrategies] = useState(IDLE_READ);
  const [sessionList, setSessionList] = useState(IDLE_READ);
  const [reads, setReads] = useState(initialReads);

  const [sessionId, setSessionId] = useState(null);
  const autoSelected = useRef(false);
  const [busy, setBusy] = useState(null);
  const [stopReport, setStopReport] = useState(null);
  const [resetReport, setResetReport] = useState(null);

  /**
   * The strategy a `start_paper` affordance elsewhere in the app pointed at.
   *
   * `Strategies.jsx`'s `ACTION_CATALOG.start_paper` navigates to
   * `/app/paper-trading?listing_id=…` for a subscribed entry and `?strategy_id=…` for an owned
   * one. Read here so that link resolves, and so an entry the server has marked non-entitling
   * puts this page in its `expired-subscription` / `unavailable-strategy` state on arrival rather
   * than only after a refused start.
   */
  const [searchParams] = useSearchParams();
  const requestedListingId = (searchParams.get('listing_id') || '').trim();
  const requestedStrategyId = (searchParams.get('strategy_id') || '').trim();

  const [entryId, setEntryId] = useState('');
  const [symbol, setSymbol] = useState('');
  const [timeframe, setTimeframe] = useState(TIMEFRAMES[0]);
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY);
  const [capitalText, setCapitalText] = useState('100000.00');
  const [capitalError, setCapitalError] = useState(null);

  // ── task 32.4: the retained live state, and what the socket reports about itself ──

  /**
   * Every Paper_Channel frame this page has applied for the selected session, bounded.
   *
   * One store for both transports. `retainFrames` is the only writer, so Requirement 27.5's
   * bounds and Requirement 19.8's `event_id` deduplication are enforced in one place regardless
   * of whether a frame arrived over the socket or through `GET /sessions/{id}/events`.
   */
  const [retained, setRetained] = useState(EMPTY_RETAINED);

  /** `websocketClient`'s current status, watched rather than polled (Requirement 20.5). */
  const [socketStatus, setSocketStatus] = useState(() => websocketClient.getStatus());

  /** The `subscription_refused` frame, when the server refused this session's channel. */
  const [channelRefusal, setChannelRefusal] = useState(null);

  /** The reconnect gap-close's own failure, kept so it is reported rather than swallowed. */
  const [gapCloseError, setGapCloseError] = useState(null);

  /** How many times the gap after a reconnect has been closed. Disclosed, not inferred. */
  const [gapCloseCount, setGapCloseCount] = useState(0);

  /**
   * The classified refusal the last start attempt carried, or `null`.
   *
   * `POST /sessions` re-resolves entitlement at the admission point, which is the moment the
   * `my-strategies` list this page was built from can have gone stale. A `PAPER_START_REFUSED`
   * naming `ENTITLEMENT` or `STRATEGY_NOT_EXECUTABLE` is therefore the authoritative answer, and
   * it is kept so the selection panel renders the matching state rather than only flashing a
   * toast that scrolls away.
   */
  const [startRefusal, setStartRefusal] = useState(null);

  // Guards a resolved promise from writing into an unmounted tree, and the flag the socket
  // handlers below check before touching state.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * The retained state as of this render, for the handlers that must read it without becoming a
   * dependency of the effect that installs them.
   *
   * `onFrame` needs the bounded `Set` and the reconnect needs `lastSequence`; making either a
   * dependency of THE SINGLE SESSION EFFECT would tear the subscription down and rebuild it on
   * every frame — which is exactly the churn Requirement 20.8's single teardown is about.
   */
  const retainedRef = useRef(EMPTY_RETAINED);
  retainedRef.current = retained;

  const socketStatusRef = useRef(socketStatus);
  socketStatusRef.current = socketStatus;

  /**
   * The `session_state` the server last reported, for the safety poll's gate.
   *
   * Assigned further down, once the session read has been unwrapped. A ref rather than a
   * dependency for the same reason as the two above: the poll must not be recreated — and its
   * `clearInterval` re-registered — every time a state label changes.
   */
  const sessionStateRef = useRef('');

  const toast = useCallback((type, message) => {
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast(type, message);
    }
  }, []);

  // ── reads ──────────────────────────────────────────────────────────────

  const loadStrategies = useCallback(async () => {
    setStrategies({ status: 'loading', data: null, error: null });
    try {
      const data = await api.library.myStrategies();
      if (!mounted.current) return;
      setStrategies({ status: 'ready', data, error: null, failure: null });
    } catch (err) {
      if (!mounted.current) return;
      setStrategies({
        status: 'error',
        data: null,
        error: errorLine(err, 'strategies'),
        failure: classifyReadFailure(err),
      });
    }
  }, []);

  const loadSessionList = useCallback(async () => {
    setSessionList({ status: 'loading', data: null, error: null });
    try {
      const data = await api.paper.sessions.list();
      if (!mounted.current) return;
      setSessionList({ status: 'ready', data, error: null, failure: null });
      // A returning trader opens on the session they are running, not on an empty picker.
      // Once only: after that the picker is theirs, including choosing no session at all.
      if (!autoSelected.current) {
        autoSelected.current = true;
        const active = pickActiveSession(data?.sessions);
        if (active) setSessionId((current) => current ?? active);
      }
    } catch (err) {
      if (!mounted.current) return;
      setSessionList({
        status: 'error',
        data: null,
        error: errorLine(err, 'paper-trading'),
        failure: classifyReadFailure(err),
      });
    }
  }, []);

  /** Run one session-scoped read. A read that did not complete is recorded as an error, never as
   *  an empty collection — "you have no orders" is a claim, and a failed statement did not make
   *  it. */
  const runRead = useCallback(async (key, id) => {
    if (!id) return;
    setReads((prev) => ({ ...prev, [key]: { ...prev[key], status: 'loading', error: null } }));
    try {
      const data = await READS[key](id);
      if (!mounted.current) return;
      setReads((prev) => ({ ...prev, [key]: { status: 'ready', data, error: null, failure: null } }));
    } catch (err) {
      if (!mounted.current) return;
      setReads((prev) => ({
        ...prev,
        [key]: {
          status: 'error',
          data: null,
          error: errorLine(err, 'paper-trading'),
          failure: classifyReadFailure(err),
        },
      }));
    }
  }, []);

  const refreshSession = useCallback(
    (id, keys = READ_KEYS) => Promise.all(keys.map((key) => runRead(key, id))),
    [runRead],
  );

  useEffect(() => {
    loadStrategies();
    loadSessionList();
  }, [loadStrategies, loadSessionList]);

  // Held in refs so the socket effect below depends on `sessionId` alone. A callback identity
  // change must not be able to unsubscribe and resubscribe a live channel.
  const refreshSessionRef = useRef(refreshSession);
  refreshSessionRef.current = refreshSession;

  /**
   * The reconnecting indicator's source, and the ONE listener this page keeps for the whole of
   * its life rather than per session.
   *
   * `onStatusChange(listener)` returns its own unsubscribe function — that return value IS the
   * cleanup, so it is returned directly and there is no second bookkeeping to get wrong. The
   * status is also re-read on mount, because a socket that was already `connected` when this page
   * mounted will emit no transition to tell it so.
   */
  useEffect(() => {
    setSocketStatus(websocketClient.getStatus());
    const stopWatchingStatus = websocketClient.onStatusChange((status) => {
      if (!mounted.current) return;
      setSocketStatus(status);
    });
    return stopWatchingStatus;
  }, []);

  /**
   * One Paper_Channel frame.
   *
   * Three things happen here and nothing else: a refusal is recorded (so the page can say "this
   * is not yours" rather than looking quiet), a frame whose `event_id` is already in the bounded
   * `Set` is discarded, and anything else is merged through `retainFrames` — the same reduction
   * the REST replay goes through, in the same order, under the same bounds.
   *
   * The `Set` test is a cheap pre-check that avoids a pointless state update; `retainFrames`
   * deduplicates again over the merged list, so a duplicate cannot survive even if this check
   * were removed.
   */
  const onFrame = useCallback((frame) => {
    if (!mounted.current || !frame || typeof frame !== 'object') return;

    if (frame.type === SUBSCRIPTION_REFUSED_TYPE) {
      setChannelRefusal(frame);
      return;
    }

    const key = frame.event_id === undefined || frame.event_id === null ? null : String(frame.event_id);
    if (key !== null && retainedRef.current.eventIds.has(key)) return;

    setRetained((prev) => retainFrames(prev.events, prev.ticks, [frame]));
  }, []);

  /**
   * Close the gap a disconnection left, from the last sequence this page applied.
   *
   * `GET /sessions/{id}/events?since_sequence=` is the REST half of `paper_channel.replay`, so
   * the frames it returns are the frames the socket would have delivered. `lastSequence` comes
   * from `retainFrames`, which takes it from the highest sequence SEEN — including a frame the
   * retention bound has since discarded, because asking below that would re-request history this
   * page already applied and then dropped.
   *
   * `history_incomplete: true` is Requirement 19.9's answer: the buffer no longer holds the
   * requested position, so a partial history would be a silently incomplete stream. The retained
   * state is cleared and every read re-issued from the API instead — the reload the server asked
   * for, rather than a stitched-together stream.
   */
  const closeGap = useCallback(
    async (reason) => {
      if (!sessionId || !mounted.current) return;
      const since = retainedRef.current.lastSequence;
      try {
        const data = await api.paper.sessions.events(sessionId, since);
        if (!mounted.current) return;
        setGapCloseError(null);

        if (data?.history_incomplete === true) {
          setRetained(EMPTY_RETAINED);
          toast(
            'error',
            'The event history for this session is incomplete, so session state is being reloaded from the API rather than stitched together.',
          );
          refreshSessionRef.current(sessionId);
          return;
        }

        const frames = Array.isArray(data?.events) ? data.events : [];
        setRetained((prev) => retainFrames(prev.events, prev.ticks, frames));
        setGapCloseCount((count) => count + 1);
        // A reconnect is also a gap in the persisted figures, so the six non-event reads are
        // re-issued. `events` is deliberately not among them: this call IS the events read, and
        // re-running it from sequence 0 would replay a log the gap-close has already applied.
        refreshSessionRef.current(sessionId, ['session', 'equity', 'metrics', 'positions', 'orders', 'trades']);
      } catch (err) {
        if (!mounted.current) return;
        setGapCloseError({
          reason,
          message: errorLine(err, 'paper-trading'),
          failure: classifyReadFailure(err),
        });
      }
    },
    [sessionId, toast],
  );

  /**
   * THE SINGLE SESSION EFFECT — the seven reads, the subscription, the poll and one teardown.
   *
   * Everything this route creates for a session is created here and disposed of here. The full
   * list, and there is no other:
   *
   * 1. `release()` — `subscribeChannel`'s ref-counted releaser for `paper.{sessionId}`. The
   *    server is told to unsubscribe when the last hold on that channel goes.
   * 2. `stopWatchingOpen()` — `onOpen`'s own unsubscribe function.
   * 3. `clearInterval(poll)` — the safety poll.
   * 4. `websocketClient.release()` — this page's hold on the one connection, taken by `acquire`.
   *    The socket closes only when the last hold across the app goes.
   *
   * (The status listener is the one thing NOT held here: it belongs to the page rather than to a
   * session, so it lives in its own effect above with its own cleanup.)
   *
   * The setup runs inside a `try` whose `catch` disposes and re-raises. Without it, a throw
   * between two of the four creations would leave React with no cleanup to call and the earlier
   * creations orphaned — an interval and a subscription surviving the route, which is precisely
   * what Requirement 20.8 forbids.
   */
  useEffect(() => {
    if (!sessionId) {
      setReads(initialReads());
      setRetained(EMPTY_RETAINED);
      setChannelRefusal(null);
      setGapCloseError(null);
      setGapCloseCount(0);
      return undefined;
    }

    // A new session starts from nothing retained: carrying the previous session's frames over
    // would put another session's events in this one's log.
    setRetained(EMPTY_RETAINED);
    setChannelRefusal(null);
    setGapCloseError(null);
    setGapCloseCount(0);

    let release = null;
    let stopWatchingOpen = null;
    let poll = null;
    let held = false;

    const teardown = () => {
      if (release) {
        release();
        release = null;
      }
      if (stopWatchingOpen) {
        stopWatchingOpen();
        stopWatchingOpen = null;
      }
      if (poll !== null) {
        clearInterval(poll);
        poll = null;
      }
      if (held) {
        websocketClient.release();
        held = false;
      }
    };

    try {
      refreshSession(sessionId);

      websocketClient.acquire(PAPER_SOCKET_PATH, PAPER_RECONNECT_POLICY);
      held = true;

      release = websocketClient.subscribeChannel(paperChannelName(sessionId), onFrame);

      // Requirement 19.8's reconnect half. `websocketClient` has already resubscribed the channel
      // from its own registry by the time this fires — the server clears a connection's
      // authorised subscriptions when it closes — so what is left is asking for the frames the
      // drop swallowed.
      stopWatchingOpen = websocketClient.onOpen(() => {
        // A refusal is answered per connection: `websocketClient.handleOpen` clears its own
        // refusal registry and resubscribes, because a token refresh or an applied migration can
        // legitimately change the answer. Holding the previous refusal on screen would report a
        // subscription as refused after the server had accepted it.
        setChannelRefusal(null);
        closeGap('reconnect');
      });

      poll = setInterval(() => {
        // Only while the socket is not carrying frames, and only while the session could still be
        // producing them. A connected session pays for no extra round trip; a `CREATED` or
        // `STOPPED` one has nothing new to report, so re-reading it would be a request whose
        // answer is known.
        if (socketStatusRef.current === CONNECTED_SOCKET_STATUS) return;
        if (!POLLED_SESSION_STATES.includes(sessionStateRef.current)) return;
        refreshSessionRef.current(sessionId, ['session', 'metrics']);
      }, SAFETY_POLL_INTERVAL_MS);
    } catch (error) {
      teardown();
      throw error;
    }

    return teardown;
  }, [sessionId, refreshSession, onFrame, closeGap]);

  /**
   * The REST replay's frames, merged into the one retained store.
   *
   * `GET /sessions/{id}/events` and the socket serve the same frames from the same
   * `paper_channel.replay`, so they are applied through one path and deduplicated on `event_id`
   * rather than kept as two lists a reader would have to reconcile.
   */
  useEffect(() => {
    const frames = reads.events.data?.events;
    if (!Array.isArray(frames) || frames.length === 0) return;
    setRetained((prev) => retainFrames(prev.events, prev.ticks, frames));
  }, [reads.events.data]);

  // ── the strategy entries this page may start ───────────────────────────

  /**
   * The entries whose server-computed `allowed_actions` include `start_paper`.
   *
   * Read **as returned**. The page offers no entry the server would refuse, and infers neither
   * the `ownership` label nor the affordance list for itself — which is also what lets a
   * `SUBSCRIBED` entry be started without the subscriber ever holding the definition: the entry
   * carries a `listing_id` and no strategy definition, and the executable artifact is resolved
   * server-side from that.
   */
  const startableEntries = useMemo(() => {
    const items = strategies.data?.items;
    if (!Array.isArray(items)) return [];
    return items.filter(
      (entry) => Array.isArray(entry?.allowed_actions) && entry.allowed_actions.includes(ACTION_START_PAPER),
    );
  }, [strategies.data]);

  const selectedEntry = useMemo(
    () => startableEntries.find((entry) => entry.entry_id === entryId) || null,
    [startableEntries, entryId],
  );

  /**
   * The entry a `start_paper` link from `Strategies.jsx` named, found in the SAME response the
   * selector is built from.
   *
   * The entry is looked up in `my-strategies`' own items — not fetched separately — because
   * `entitling` and `unavailable_reason` are that response's fields, and re-deriving them here
   * would be a second entitlement decision the browser is in no position to make.
   */
  const requestedEntry = useMemo(() => {
    const items = strategies.data?.items;
    if (!Array.isArray(items)) return null;
    if (requestedListingId) {
      return items.find((entry) => String(entry?.listing_id ?? '') === requestedListingId) || null;
    }
    if (requestedStrategyId) {
      return items.find((entry) => String(entry?.strategy_id ?? '') === requestedStrategyId) || null;
    }
    return null;
  }, [strategies.data, requestedListingId, requestedStrategyId]);

  /**
   * `expired-subscription` or `unavailable-strategy` for that entry, from the server's own
   * `entitling` flag and `unavailable_reason` code — or `null` when it entitles.
   *
   * Exactly the two fields, read exactly the way `Strategies.jsx` reads them, so the two pages
   * and the refusal that follows name one condition.
   */
  const requestedEntryState = useMemo(() => entitlementPanelState(requestedEntry), [requestedEntry]);

  const onSelectEntry = useCallback(
    (nextEntryId) => {
      setEntryId(nextEntryId);
      const entry = startableEntries.find((item) => item.entry_id === nextEntryId);
      if (!entry) return;
      // Prefilled from the entry, and editable: these are execution parameters, not properties of
      // the strategy the server resolves.
      const entrySymbol = entry.ownership === 'SUBSCRIBED' ? entry.listing?.symbol : entry.symbol;
      if (entrySymbol) setSymbol(String(entrySymbol));
      const supported = entry.ownership === 'SUBSCRIBED' ? entry.listing?.supported_timeframes : null;
      const entryTimeframe = entry.ownership === 'SUBSCRIBED'
        ? (Array.isArray(supported) && supported.length ? supported[0] : null)
        : entry.timeframe;
      if (entryTimeframe && TIMEFRAMES.includes(String(entryTimeframe))) {
        setTimeframe(String(entryTimeframe));
      }
      const entryCurrency = entry.ownership === 'SUBSCRIBED' ? entry.listing?.currency : null;
      if (entryCurrency && SUPPORTED_CURRENCIES.includes(String(entryCurrency).toUpperCase())) {
        setCurrency(String(entryCurrency).toUpperCase());
      }
      // The previous entry's refusal is not this entry's state.
      setStartRefusal(null);
    },
    [startableEntries],
  );

  // Held in a ref so the effect below depends on the requested entry rather than on a callback
  // identity that changes whenever the entry list is refetched.
  const onSelectEntryRef = useRef(onSelectEntry);
  onSelectEntryRef.current = onSelectEntry;

  /**
   * Select the entry the inbound link named, once, and only when the server offers `start_paper`
   * for it.
   *
   * A non-entitling entry is deliberately NOT selected: the selection panel is in its
   * `expired-subscription` / `unavailable-strategy` state for it, and selecting it would offer a
   * Start button for a strategy the server has already said it will refuse.
   */
  useEffect(() => {
    if (!requestedEntry || entryId) return;
    if (!startableEntries.some((entry) => entry.entry_id === requestedEntry.entry_id)) return;
    onSelectEntryRef.current(requestedEntry.entry_id);
  }, [requestedEntry, entryId, startableEntries]);

  const onCapitalChange = useCallback(
    (next) => {
      setCapitalText(next);
      const parsed = parseCapitalToMinor(next, currency);
      setCapitalError(parsed.ok ? null : parsed.message);
    },
    [currency],
  );

  const onCurrencyChange = useCallback(
    (next) => {
      setCurrency(next);
      const parsed = parseCapitalToMinor(capitalText, next);
      setCapitalError(parsed.ok ? null : parsed.message);
    },
    [capitalText],
  );

  // ── the five operations ────────────────────────────────────────────────

  const handleStart = useCallback(async () => {
    if (!selectedEntry) {
      toast('error', 'Select a strategy to run.');
      return;
    }
    const trimmedSymbol = symbol.trim();
    if (!trimmedSymbol) {
      toast('error', 'Enter the market to run on, for example BTC/USDT.');
      return;
    }
    // The conversion, refused rather than rounded. `initial_capital_minor` is an exact whole
    // number of Minor_Units on the wire, so a value that is not one never leaves this page.
    const parsed = parseCapitalToMinor(capitalText, currency);
    if (!parsed.ok) {
      setCapitalError(parsed.message);
      toast('error', parsed.message);
      return;
    }
    setCapitalError(null);

    // Exactly one of `listing_id` / `strategy_id`, and no strategy definition, plan or version:
    // the executable artifact is resolved server-side and never travels in either direction.
    const body = {
      symbol: trimmedSymbol,
      timeframe,
      initial_capital_minor: parsed.minor,
      currency,
    };
    if (selectedEntry.ownership === 'SUBSCRIBED') {
      body.listing_id = selectedEntry.listing_id;
    } else {
      body.strategy_id = selectedEntry.strategy_id;
    }

    setBusy('start');
    try {
      const result = await api.paper.sessions.create(body);
      if (!mounted.current) return;
      setStopReport(null);
      setResetReport(null);
      setStartRefusal(null);
      const startedId = result?.session_id || result?.session?.id || null;
      if (startedId) setSessionId(startedId);
      toast('strategy', `Simulated session started on ${trimmedSymbol} ${timeframe}.`);
      loadSessionList();
    } catch (err) {
      if (!mounted.current) return;
      // The refusal is CLASSIFIED and kept, so the selection panel renders the state the server
      // named — an expired subscription, an unresolvable strategy, or a plain failure with a
      // retry — instead of the page losing the reason to a toast that scrolls away.
      const failure = classifyReadFailure(err);
      setStartRefusal({
        ...failure,
        message: failure.message || errorLine(err, 'paper-trading'),
      });
      toast('error', errorLine(err, 'paper-trading'));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [selectedEntry, symbol, timeframe, currency, capitalText, toast, loadSessionList]);

  const handlePause = useCallback(async () => {
    if (!sessionId) return;
    setBusy('pause');
    try {
      const result = await api.paper.sessions.pause(sessionId);
      if (!mounted.current) return;
      toast('info', `Session ${String(result?.status ?? result?.session_state ?? 'paused').toUpperCase()}. The market-data subscription stays open.`);
      await refreshSession(sessionId, ['session', 'events']);
      loadSessionList();
    } catch (err) {
      if (!mounted.current) return;
      toast('error', errorLine(err, 'paper-trading'));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [sessionId, toast, refreshSession, loadSessionList]);

  const handleResume = useCallback(async () => {
    if (!sessionId) return;
    setBusy('resume');
    try {
      const result = await api.paper.sessions.resume(sessionId);
      if (!mounted.current) return;
      toast('info', `Session ${String(result?.status ?? result?.session_state ?? 'resumed').toUpperCase()}. Candles that closed while it was paused are not back-filled.`);
      await refreshSession(sessionId, ['session', 'events']);
      loadSessionList();
    } catch (err) {
      if (!mounted.current) return;
      toast('error', errorLine(err, 'paper-trading'));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [sessionId, toast, refreshSession, loadSessionList]);

  /**
   * Stop, and report what the stop actually did.
   *
   * `POST /sessions/{id}/stop` answers **200** with `complete: false` and a populated
   * `outstanding` when the transition committed but a release step did not. That is a reported
   * state, not a failure — and it is not proof the stop finished either. `complete` is read off
   * the body; nothing here infers success from the call returning.
   */
  const handleStop = useCallback(async () => {
    if (!sessionId) return;
    setBusy('stop');
    try {
      const result = await api.paper.sessions.stop(sessionId);
      if (!mounted.current) return;
      setStopReport(result || null);
      const outstanding = Array.isArray(result?.outstanding) ? result.outstanding : [];
      if (result?.complete === true) {
        toast('info', 'Session STOPPED and the stop completed.');
      } else {
        toast(
          'error',
          `Session STOPPED, but the stop is not complete. Outstanding: ${outstanding.length ? outstanding.join(', ') : 'not itemised by the server'}.`,
        );
      }
      await refreshSession(sessionId);
      loadSessionList();
    } catch (err) {
      if (!mounted.current) return;
      toast('error', errorLine(err, 'paper-trading'));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [sessionId, toast, refreshSession, loadSessionList]);

  const handleReset = useCallback(async () => {
    if (!sessionId) return;
    setBusy('reset');
    try {
      const result = await api.paper.sessions.reset(sessionId);
      if (!mounted.current) return;
      setResetReport(result || null);
      setStopReport(null);
      toast('info', 'Session reset to CREATED. Nothing was deleted — the pre-reset history stays readable.');
      await refreshSession(sessionId);
      loadSessionList();
    } catch (err) {
      if (!mounted.current) return;
      toast('error', errorLine(err, 'paper-trading'));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [sessionId, toast, refreshSession, loadSessionList]);

  // ── derived views ──────────────────────────────────────────────────────

  const session = reads.session.data?.session ?? null;
  const sessionState = String(session?.session_state ?? '').toUpperCase();
  sessionStateRef.current = sessionState;
  const feedState = String(session?.feed_state ?? '').toUpperCase();
  const sessionCurrency = session?.currency || currency;

  const feedCopy = FEED_STATE_COPY[feedState] || null;
  const sessionCopy = SESSION_STATE_COPY[sessionState] || null;
  const feedTradeable = TRADEABLE_FEED_STATES.includes(feedState);

  /**
   * The equity curve. Its ONLY input is the equity read.
   *
   * This is Requirement 18.11 made structural: `equityCurvePoints` is called with
   * `reads.equity.data.equity` and with nothing else in scope, so no accumulated event state can
   * reach the curve and a remount redraws the identical series.
   */
  const equityView = useMemo(
    () => equityCurvePoints(reads.equity.data?.equity),
    [reads.equity.data],
  );

  /**
   * The equity curve's plotted points, bounded to {@link MAX_CHART_POINTS_PER_SERIES}.
   *
   * The bound is applied to the PLOT and not to `equityView.latest`, which is where the current
   * equity and cash figures come from: dropping the oldest snapshots cannot move the newest one.
   * `equityView.seriesBoundaries` index into the unbounded points, so they are re-based here
   * rather than being drawn at the wrong x positions.
   */
  const equityPoints = useMemo(
    () => boundedTail(equityView.points, MAX_CHART_POINTS_PER_SERIES),
    [equityView.points],
  );
  const equityPointsDropped = equityView.points.length - equityPoints.length;
  const equityBoundaries = useMemo(
    () =>
      equityView.seriesBoundaries
        .map((boundary) => boundary - equityPointsDropped)
        .filter((boundary) => boundary > 0 && boundary < equityPoints.length),
    [equityView.seriesBoundaries, equityPointsDropped, equityPoints.length],
  );

  /**
   * Everything the retained frames carry, deduplicated on `event_id`, in `sequence` order.
   *
   * `retained.frames` is the bounded store both transports write through, so this is one
   * reduction over one list — the REST replay and the socket cannot produce different views of
   * the same session.
   */
  const derived = useMemo(() => deriveFromFrames(retained.frames), [retained.frames]);

  const metricsRow = reads.metrics.data?.metrics ?? null;
  /** Stated by the server, not inferred from `metrics` being null. */
  const metricsComputed = reads.metrics.data?.computed === true;

  const positions = useMemo(
    () => (Array.isArray(reads.positions.data?.positions) ? reads.positions.data.positions : []),
    [reads.positions.data],
  );
  const allOrders = useMemo(
    () => (Array.isArray(reads.orders.data?.orders) ? reads.orders.data.orders : []),
    [reads.orders.data],
  );
  const openOrders = useMemo(() => allOrders.filter(isOpenOrder), [allOrders]);
  const trades = useMemo(
    () => (Array.isArray(reads.trades.data?.trades) ? reads.trades.data.trades : []),
    [reads.trades.data],
  );

  /** The latest snapshot of the persisted equity series — the current equity and cash figures. */
  const latestSnapshot = equityView.latest;
  const equityStale = latestSnapshot?.stale === true;

  /**
   * The most recent validated price instant this page was told about.
   *
   * `paper_positions.price_at`, and the `price_at` a `paper_pnl_updated` or
   * `paper_position_updated` frame carried. `null` when none was reported, which the stale note
   * says rather than papering over.
   */
  const lastPriceAt = useMemo(() => {
    const candidates = [derived.lastPriceAt, ...positions.map((p) => p?.price_at)].filter(Boolean);
    if (!candidates.length) return null;
    return candidates.reduce((latest, value) => {
      const a = new Date(latest).getTime();
      const b = new Date(value).getTime();
      if (Number.isNaN(b)) return latest;
      if (Number.isNaN(a)) return value;
      return b > a ? value : latest;
    });
  }, [derived.lastPriceAt, positions]);

  const latestTick = derived.latestTick;
  // There is no `priceIsStale` flag here any more, and its absence is deliberate: task 32.3 gave
  // the current-price panel a `feed-disconnected` STATE for exactly the condition that flag
  // described (`feed_state` not in `TRADEABLE_FEED_STATES`). Keeping both would leave a branch
  // that could never be reached — the state supersedes the note before the note is consulted —
  // and an unreachable branch is what Requirement 28.6 forbids. The equity and PnL figures keep
  // their own `stale` note, because that flag comes from the SNAPSHOT the server sent rather than
  // from the feed's state and is a different statement.

  /**
   * The price series, with each fill placed on the last tick at or before it.
   *
   * `derived.ticks` is already bounded to {@link MAX_RETAINED_TICKS} by `retainFrames`, and the
   * plot is bounded again to {@link MAX_CHART_POINTS_PER_SERIES} so the per-series bound holds
   * however the retention bounds are later tuned. The fills are placed AFTER the bound, so a
   * marker is never attached to a candle that is no longer plotted.
   */
  const priceChart = useMemo(() => {
    const rows = boundedTail(derived.ticks, MAX_CHART_POINTS_PER_SERIES).map((tick, index) => ({
      index,
      at: tick.at,
      label: formatClock(tick.at),
      closeText: tick.close,
      close: toChartNumber(tick.close),
      latencyMs: tick.latencyMs,
      feedState: tick.feedState,
    }));
    const times = rows.map((row) => new Date(row.at || 0).getTime());
    for (const fill of derived.fills) {
      const price = toChartNumber(fill.avgFillPrice);
      if (price === null || !rows.length) continue;
      const at = new Date(fill.at || 0).getTime();
      let target = 0;
      for (let i = 0; i < times.length; i += 1) {
        if (!Number.isNaN(times[i]) && !Number.isNaN(at) && times[i] <= at) target = i;
        else if (!Number.isNaN(times[i]) && !Number.isNaN(at)) break;
      }
      const sell = String(fill.side ?? '').toUpperCase() === 'SELL';
      rows[target][sell ? 'sellFill' : 'buyFill'] = price;
      rows[target][sell ? 'sellFillText' : 'buyFillText'] = fill.avgFillPrice;
    }
    return rows;
  }, [derived.ticks, derived.fills]);

  const pnlChart = useMemo(
    () =>
      boundedTail(derived.pnlPoints, MAX_CHART_POINTS_PER_SERIES).map((point, index) => ({
        index,
        label: formatClock(point.emittedAt),
        realizedText: point.realized,
        unrealizedText: point.unrealized,
        totalText: point.total,
        stale: point.stale,
        realized: toChartNumber(point.realized),
        unrealized: toChartNumber(point.unrealized),
        total: toChartNumber(point.total),
      })),
    [derived.pnlPoints],
  );

  const drawdownChart = useMemo(
    () =>
      boundedTail(derived.drawdownPoints, MAX_CHART_POINTS_PER_SERIES).map((point, index) => ({
        index,
        label: formatClock(point.emittedAt),
        amountText: point.amount,
        fractionText: point.fraction,
        peakText: point.peakEquity,
        snapshotCount: point.snapshotCount,
        amount: toChartNumber(point.amount),
      })),
    [derived.drawdownPoints],
  );

  const chartHeight = uiMode === 'lite' ? 180 : 220;

  // ── task 32.5: the five tables' columns, defined once for both layouts ──
  //
  // A column carries its header, how its cell renders and the per-row style that cell takes. Both
  // the `<table>` and the stacked `<dl>` are rendered from these arrays by {@link DataTable}, so
  // the two layouts cannot disagree about which cells exist, what they contain or how a figure is
  // formatted — and the header a value is announced with in the stacked layout is the header it sat
  // under in the wide one. Nothing here changes a figure or its source: every `render` below is the
  // cell expression the wide table already had.
  //
  // THE TWO P&L CELLS KEEP `cellStyle` + `statusToken` AND DO NOT BECOME `ds/PnLDisplay` (task
  // 25.1, final pass). That component owns this exact decision — sign -> hue on a money figure —
  // but adopting it here would be a restructure rather than a retoken: it formats through
  // `ds/Metric`'s `formatFigure`, where these cells format through `formatMoneyDecimal`, which
  // shifts the server's exact decimal digit for digit; it renders the not-available marker where
  // these render `NOT_COMPUTED` / `NOT_REPORTED`; and it wraps the figure in a `<span>` of its own
  // instead of leaving a text node in the cell. It would also repick both hues, because `pnlToken`
  // reads zero as neutral and any gain as profit, where `unrealized` leaves a gain in
  // `content.primary` and `realized` prints a `+` on zero in the profit hue. Only the SOURCE of
  // each hue moved here; every string these cells display is the one they displayed before.

  const positionColumns = useMemo(
    () => [
      { key: 'symbol', header: 'Symbol', render: (row) => row.symbol ?? '—' },
      {
        key: 'side',
        header: 'Side',
        render: (row) => (
          <StatusPill
            tone={String(row.side).toUpperCase() === 'SHORT' ? 'bad' : 'good'}
            Icon={String(row.side).toUpperCase() === 'SHORT' ? ArrowDownRight : ArrowUpRight}
            label={row.side ?? NOT_REPORTED}
          />
        ),
      },
      { key: 'size', header: 'Size', render: (row) => formatQuantity(row.size) ?? NOT_REPORTED },
      { key: 'entry', header: 'Entry', render: (row) => formatPrice(row.entry_price) ?? NOT_REPORTED },
      { key: 'current', header: 'Current', render: (row) => formatPrice(row.current_price) ?? NOT_REPORTED },
      {
        key: 'unrealized',
        header: 'Unrealized PnL',
        render: (row) => formatMoneyDecimal(row.unrealized_pnl, sessionCurrency) ?? NOT_COMPUTED,
        cellStyle: (row) => ({ color: String(row.unrealized_pnl ?? '').startsWith('-') ? statusToken('loss').fg : token.content.primary }),
      },
      {
        key: 'pricedAt',
        header: 'Priced at',
        render: (row) => formatInstant(row.price_at) ?? NOT_REPORTED,
        cellStyle: () => ({ color: token.content.secondary }),
      },
    ],
    [sessionCurrency],
  );

  const orderColumns = useMemo(
    () => [
      { key: 'symbol', header: 'Symbol', render: (row) => row.symbol ?? '—' },
      { key: 'side', header: 'Side', render: (row) => row.side ?? NOT_REPORTED },
      { key: 'type', header: 'Type', render: (row) => row.order_type ?? NOT_REPORTED },
      {
        key: 'state',
        header: 'State',
        render: (row) => <StatusPill tone="muted" label={row.order_state ?? NOT_REPORTED} />,
      },
      { key: 'quantity', header: 'Quantity', render: (row) => formatQuantity(row.quantity) ?? NOT_REPORTED },
      { key: 'filled', header: 'Filled', render: (row) => formatQuantity(row.filled_quantity) ?? NOT_REPORTED },
      { key: 'limit', header: 'Limit', render: (row) => formatPrice(row.limit_price) ?? '—' },
      { key: 'avgFill', header: 'Avg fill', render: (row) => formatPrice(row.avg_fill_price) ?? '—' },
      { key: 'fee', header: 'Fee', render: (row) => formatMinorUnits(row.fee_minor, sessionCurrency) ?? NOT_REPORTED },
      {
        key: 'signal',
        header: 'Signal',
        render: (row) => row.signal_id ?? '—',
        cellStyle: () => ({ color: token.content.secondary }),
      },
    ],
    [sessionCurrency],
  );

  const tradeColumns = useMemo(
    () => [
      { key: 'symbol', header: 'Symbol', render: (row) => row.symbol ?? '—' },
      { key: 'side', header: 'Side', render: (row) => row.side ?? NOT_REPORTED },
      { key: 'quantity', header: 'Quantity', render: (row) => formatQuantity(row.quantity) ?? NOT_REPORTED },
      { key: 'entry', header: 'Entry', render: (row) => formatPrice(row.entry_price) ?? NOT_REPORTED },
      { key: 'exit', header: 'Exit', render: (row) => formatPrice(row.exit_price) ?? NOT_REPORTED },
      {
        key: 'realized',
        header: 'Realized PnL',
        render: (row) => {
          const negative = String(row.realized_pnl ?? '').trim().startsWith('-');
          return (
            <>
              {negative ? '' : '+'}
              {formatMoneyDecimal(row.realized_pnl, sessionCurrency) ?? NOT_REPORTED}
            </>
          );
        },
        cellStyle: (row) => ({
          color: String(row.realized_pnl ?? '').trim().startsWith('-') ? statusToken('loss').fg : statusToken('profit').fg,
        }),
      },
      { key: 'fee', header: 'Fee', render: (row) => formatMinorUnits(row.fee_minor, sessionCurrency) ?? NOT_REPORTED },
      {
        key: 'closedAt',
        header: 'Closed at',
        render: (row) => formatInstant(row.closed_at) ?? NOT_REPORTED,
        cellStyle: () => ({ color: token.content.secondary }),
      },
    ],
    [sessionCurrency],
  );

  const signalColumns = useMemo(
    () => [
      {
        key: 'at',
        header: 'At',
        render: (signal) => formatInstant(signal.generatedAt ?? signal.emittedAt) ?? NOT_REPORTED,
        cellStyle: () => ({ color: token.content.secondary }),
      },
      { key: 'decision', header: 'Decision', render: (signal) => signal.decision ?? NOT_REPORTED },
      { key: 'symbol', header: 'Symbol', render: (signal) => signal.symbol ?? '—' },
      { key: 'side', header: 'Side', render: (signal) => signal.side ?? NOT_REPORTED },
      { key: 'quantity', header: 'Quantity', render: (signal) => formatQuantity(signal.quantity) ?? NOT_REPORTED },
      { key: 'price', header: 'Price', render: (signal) => formatPrice(signal.price) ?? NOT_REPORTED },
      {
        key: 'lifecycle',
        header: 'Lifecycle',
        render: (signal) => <StatusPill tone="muted" label={signal.lifecycleState ?? NOT_REPORTED} />,
      },
    ],
    [],
  );

  const executionColumns = useMemo(
    () =>
      [
        // The density switch decides whether the sequence column exists at all, exactly as before:
        // it is envelope detail, not one of Requirement 20.4's displays.
        uiMode === 'pro'
          ? {
              key: 'seq',
              header: 'Seq',
              render: (event) => formatCount(event.sequence),
              cellStyle: () => ({ color: token.content.muted }),
            }
          : null,
        {
          key: 'at',
          header: 'At',
          render: (event) => formatInstant(event.at ?? event.emittedAt) ?? NOT_REPORTED,
          cellStyle: () => ({ color: token.content.secondary }),
        },
        {
          key: 'event',
          header: 'Event',
          render: (event) => (
            <StatusPill
              tone={event.type === 'paper_order_rejected' || event.type === 'paper_error' ? 'bad' : event.type === 'paper_order_filled' ? 'good' : 'muted'}
              Icon={event.type === 'paper_order_rejected' || event.type === 'paper_error' ? XCircle : event.type === 'paper_order_filled' ? CheckCircle2 : Activity}
              label={event.type.replace(/^paper_/, '').replace(/_/g, ' ')}
            />
          ),
        },
        { key: 'symbol', header: 'Symbol', render: (event) => event.symbol ?? '—' },
        { key: 'side', header: 'Side', render: (event) => event.side ?? '—' },
        { key: 'filled', header: 'Filled', render: (event) => formatQuantity(event.filledQuantity) ?? '—' },
        { key: 'avgFill', header: 'Avg fill', render: (event) => formatPrice(event.avgFillPrice) ?? '—' },
        {
          key: 'detail',
          header: 'Detail',
          render: (event) => event.rejectionReason || event.message || event.sessionState || event.orderState || '—',
          cellStyle: () => ({ color: token.content.secondary, whiteSpace: 'normal' }),
        },
      ].filter(Boolean),
    [uiMode],
  );

  /** Newest first, as both streams were already rendered — reversed once instead of per render. */
  const signalRows = useMemo(() => [...derived.signals].reverse(), [derived.signals]);
  const executionRows = useMemo(() => [...derived.executions].reverse(), [derived.executions]);

  /**
   * One read's panel state — one of the eight, or `idle` / `ready`.
   *
   * The failing branch does not decide anything itself: it hands the error to
   * `classifyReadFailure`, which reads the server's own code and status and returns
   * `unauthorised`, `expired-subscription`, `unavailable-strategy` or `error-with-retry`. That
   * function is pure and lives beside the vocabulary it matches, so a panel cannot classify a
   * refusal differently from its neighbour.
   *
   * `empty` is only reachable from a **settled** read. A read that failed never reaches it, so
   * "you have no orders" is never shown for "the orders read did not complete".
   */
  const panelState = useCallback(
    (key, isEmpty) => {
      const record = reads[key];
      if (!sessionId) return PANEL_IDLE;
      if (record.status === 'idle' || record.status === 'loading') return PANEL_STATES.LOADING;
      if (record.status === 'error') return record.failure?.state ?? PANEL_STATES.ERROR;
      return isEmpty ? PANEL_STATES.EMPTY : PANEL_READY;
    },
    [reads, sessionId],
  );

  /**
   * The props `PanelBody` needs to render a failed read's state, from that read's own record.
   *
   * Spread rather than passed one by one, so a panel cannot supply the message of one read and the
   * code of another.
   */
  const failureProps = useCallback(
    (key) => ({
      message: reads[key].failure?.message || reads[key].error,
      code: reads[key].failure?.code ?? null,
    }),
    [reads],
  );

  /** The same pair, spelled as {@link Figure}'s props. */
  const figureFailure = useCallback(
    (key) => ({
      errorMessage: reads[key].failure?.message || reads[key].error,
      errorCode: reads[key].failure?.code ?? null,
    }),
    [reads],
  );

  /**
   * The state of the panels whose figure is only meaningful with a live feed.
   *
   * `feed-disconnected` is derived from one thing: `session.feed_state` is not in
   * `TRADEABLE_FEED_STATES`, which holds `HEALTHY` alone. It takes precedence over `empty` and
   * `ready` and yields to a failed session read, because a read that did not complete reported no
   * feed state at all.
   *
   * The panels it applies to are the ones that would otherwise present a figure as current: the
   * current price, and the feed latency and health. The recorded price series is NOT one of them —
   * those candles are validated measurements that were true when they were recorded, and hiding
   * them would discard real data rather than avoid a fabricated claim.
   */
  const liveFigureState = useCallback(
    (isEmpty) => {
      if (!sessionId) return PANEL_IDLE;
      const record = reads.session;
      if (record.status === 'idle' || record.status === 'loading') return PANEL_STATES.LOADING;
      if (record.status === 'error') return record.failure?.state ?? PANEL_STATES.ERROR;
      if (!feedTradeable) return PANEL_STATES.FEED_DISCONNECTED;
      if (reads.events.status === 'error') {
        return reads.events.failure?.state ?? PANEL_STATES.ERROR;
      }
      if (reads.events.status === 'idle' || reads.events.status === 'loading') {
        return PANEL_STATES.LOADING;
      }
      return isEmpty ? PANEL_STATES.EMPTY : PANEL_READY;
    },
    [sessionId, reads.session, reads.events, feedTradeable],
  );

  // ── the four session operations, and when the session state admits them ──

  /**
   * Which of the four transitions the CURRENT `session_state` admits.
   *
   * `paper_session_state`'s own machine, read off the state the server reported: pause from
   * `RUNNING`, resume from `PAUSED`, stop from either, reset from `STOPPED`. Nothing here is a
   * guess about what the server would accept — `POST /sessions/{id}/pause` on a `CREATED` session
   * answers `PAPER_SESSION_OPERATION_REJECTED` naming both states, and this is the same rule one
   * step earlier so the page does not offer a control the server would refuse.
   */
  const availableOperations = useMemo(() => {
    const available = [];
    if (sessionState === 'RUNNING') available.push('pause');
    if (sessionState === 'PAUSED') available.push('resume');
    if (sessionState === 'RUNNING' || sessionState === 'PAUSED') available.push('stop');
    if (sessionState === 'STOPPED') available.push('reset');
    return available;
  }, [sessionState]);

  /**
   * The session-operations panel's state, including the `disabled` one.
   *
   * `disabled` is derived from a control that is genuinely unavailable: the session state admits
   * none of the four transitions. `CREATED` is that state — a session that has not begun can only
   * be started, and starting creates a new session rather than transitioning this one.
   */
  const operationsState = useMemo(() => {
    if (!sessionId) return PANEL_IDLE;
    if (reads.session.status === 'idle' || reads.session.status === 'loading') {
      return PANEL_STATES.LOADING;
    }
    if (reads.session.status === 'error') {
      return reads.session.failure?.state ?? PANEL_STATES.ERROR;
    }
    return availableOperations.length === 0 ? PANEL_STATES.DISABLED : PANEL_READY;
  }, [sessionId, reads.session, availableOperations]);

  /**
   * The strategy-selection panel's state.
   *
   * The two entitlement states outrank the list's own: an entry the server has said does not
   * entitle is not shown as a selectable option with an error tucked away elsewhere.
   */
  const selectionState = useMemo(() => {
    if (strategies.status === 'loading' || strategies.status === 'idle') return PANEL_STATES.LOADING;
    if (strategies.status === 'error') return strategies.failure?.state ?? PANEL_STATES.ERROR;
    if (startRefusal) return startRefusal.state;
    if (requestedEntryState) return requestedEntryState;
    return startableEntries.length === 0 ? PANEL_STATES.EMPTY : PANEL_READY;
  }, [strategies.status, strategies.failure, startRefusal, requestedEntryState, startableEntries.length]);

  /** The message and code the selection panel's non-ready state carries. */
  const selectionNotice = useMemo(() => {
    if (startRefusal) {
      return { message: startRefusal.message, code: startRefusal.code };
    }
    if (requestedEntryState) {
      return {
        message: entitlementReasonText(requestedEntry?.unavailable_reason),
        code: requestedEntry?.unavailable_reason ?? null,
      };
    }
    return { message: strategies.failure?.message || strategies.error, code: strategies.failure?.code ?? null };
  }, [startRefusal, requestedEntryState, requestedEntry, strategies.failure, strategies.error]);

  // ── the live stream's own state ─────────────────────────────────────────

  const reconnecting = isReconnectingStatus(socketStatus);
  const socketConnected = socketStatus === CONNECTED_SOCKET_STATUS;

  /**
   * The live-stream panel's state.
   *
   * A `subscription_refused` frame carrying `CHANNEL_FORBIDDEN` or `CHANNEL_UNAUTHENTICATED` is
   * the socket's own `unauthorised`; `CHANNEL_OWNER_UNRESOLVED` and `CHANNEL_UNKNOWN` are not
   * answers about the caller, so they are `error-with-retry` instead of being reported as "not
   * yours".
   */
  const liveStreamState = useMemo(() => {
    if (!sessionId) return PANEL_IDLE;
    if (channelRefusal) return channelRefusalPanelState(channelRefusal);
    if (gapCloseError) return gapCloseError.failure?.state ?? PANEL_STATES.ERROR;
    return PANEL_READY;
  }, [sessionId, channelRefusal, gapCloseError]);

  // ── render ─────────────────────────────────────────────────────────────

  const capitalPreview = parseCapitalToMinor(capitalText, currency);

  return (
    <div
      ref={pageRef}
      data-testid="paper-trading-page"
      data-layout-mode={layoutMode}
      data-observed-width={observedWidth === null ? '' : String(Math.round(observedWidth))}
      style={{
        padding: PAGE_PADDING,
        flex: 1,
        background: token.surface.canvas,
        color: token.content.primary,
        fontFamily: 'monospace',
        // The three page-level guards behind Requirement 20.7. `minWidth: 0` lets this page shrink
        // inside the shell's flex column instead of forcing it wider; `maxWidth: '100%'` keeps it
        // inside the column it was given; `overflowWrap: 'anywhere'` is inherited by every
        // descendant, so an unbreakable 36-character session identifier in a subtitle or a table
        // cell breaks across lines rather than widening the panel that holds it. `anywhere` rather
        // than `break-word` because only `anywhere` also lowers the min-content width that a flex
        // or grid item is sized from — which is the number that decides whether a track overflows.
        minWidth: 0,
        maxWidth: '100%',
        overflowWrap: 'anywhere',
      }}
    >
      {/* ── header ─────────────────────────────────────────────────────────────
          `ds/PageHeader`, rather than this page's own `<h1>` and flex row. TWELVE pages already
          render their header through that primitive and this was the only trading page that did
          not — it hand-rolled the `<h1>`, so the title weight, the letter-spacing, the subtitle
          placement, and the part a trader actually feels — the primitive's FIXED block height —
          were all this page's own. That fixed height is what stops the content below jumping
          while a route settles (`PageHeader`'s Property P2). Every other page had it.

          `environment` IS DELIBERATELY NOT PASSED, and that is not an oversight. It would render
          `ds/TradingEnvironmentBadge`'s `chip` variant beside the title, and `chip` shows
          `ENVIRONMENT.PAPER.long` only as a `title` tooltip. The `strip` badge immediately below
          is the one variant that renders that sentence as TEXT, which is what Requirement 20.6
          asks for and what `PaperTrading.test.jsx` asserts by exact string. Passing both would
          put two environment badges in one header saying one thing.

          THE SUBTITLE LOST ITS SECOND SENTENCE, AND THAT IS NOT A DELETION. `PageHeader` renders
          the subtitle `truncate`d beside the title, so a two-sentence subtitle would be CUT at a
          narrow width — and §2.5's rule is that prose is never truncated. The sentence that came
          off was "None of it reaches an exchange."; the strip one line below renders
          `ENVIRONMENT.PAPER.long`, "Simulated — no live order is ever placed", which is the same
          claim, full width, wrapping rather than truncating, and announced once to a screen
          reader. The claim did not leave the page — it stopped being made twice in one header.

          The old `<h1>`'s `fontSize: token.text.page` is not lost either: that is exactly what
          `PageHeader` renders its `<h1>` at (`text-page`), so task 8.1 slice 3's resolution of
          the tree's only off-scale rem now lives in the primitive instead of being restated here.

          A11Y-01 IS PRESERVED, NOT REVERTED — read this before the diff says otherwise. This
          change deletes the `<p>` that A11Y-01 had just fixed, along with its note, because the
          element itself goes away. The fix's REQUIREMENT survives in the primitive and cannot
          drift from it: `PageHeader` renders the subtitle as
          `<p className="truncate text-body text-content-secondary">`, which is the same
          `content-secondary` token A11Y-01 moved this paragraph to, for the same reason — the
          4.5:1 body-text minimum, which `content-muted` misses at 4.46:1 on
          `--color-surface-canvas`. The `<h1>`'s `content.primary` is likewise the primitive's
          `text-content-primary`. Both colour decisions are now structural rather than restated
          per page, which is the stronger form of the same guarantee. */}
      <PageHeader
        className="mb-4"
        title="Paper Trading"
        subtitle="Practise your strategies with simulated money on live market prices"
        actions={(
          <>
          {/* The reconnecting indicator (Requirement 20.5's last clause). Rendered from
              `websocketClient.onStatusChange`, not from a timer reading `getStatus()`: a
              reconnection that begins and completes between two ticks of a poll would never be
              indicated at all. The word is always present, so the state is legible without
              relying on the colour or the icon. */}
          {reconnecting ? (
            <span
              role="status"
              aria-live="polite"
              data-testid="paper-reconnecting"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                // fontSize: 10 → --text-micro (chip). Q5: a bordered pill, one word, carrying a
                // state rather than a measurement. `--text-micro` IS 10px, so nothing moves on
                // screen — the value stops being a device-pixel number and starts scaling with the
                // reader's browser font-size preference, which is Requirement 2.1's whole point.
                fontSize: token.text.micro,
                fontFamily: 'monospace',
                fontWeight: 800,
                letterSpacing: 0.6,
                textTransform: 'uppercase',
                color: statusToken('warning').fg,
                border: `1px solid ${statusToken('warning').fg}55`,
                borderRadius: token.radius.sm,
                padding: '2px 7px',
              }}
            >
              {/* Same colour restatement as `PanelBody`'s loading row above: the old `Spinner`
                  defaulted to `token.brand.base` regardless of the pill's own `warning` colour,
                  and the `ds/` one takes `currentColor`, so the colour is pinned here rather than
                  left to inherit the pill's amber. */}
              <span style={{ color: token.brand.base, display: 'inline-flex' }}>
                <Spinner size={11} />
              </span>
              Reconnecting…
            </span>
          ) : (
            <StatusPill
              tone={socketConnected ? 'good' : 'warn'}
              Icon={socketConnected ? Wifi : WifiOff}
              label={socketConnected ? 'Live updates connected' : 'Live updates disconnected'}
              title={`websocketClient status: ${socketStatus}`}
            />
          )}
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              loadStrategies();
              loadSessionList();
              if (sessionId) refreshSession(sessionId);
            }}
            disabled={busy !== null}
            aria-label="Refresh every reading on this page"
          >
            <RefreshCw size={12} aria-hidden="true" />
            {/* MOBILE-RO-03. The word comes off below `md`, leaving the glyph. Safe to drop
                here without adding anything, because this control ALREADY carries
                `aria-label="Refresh every reading on this page"` — a fuller name than the
                visible word — so the accessible name is unchanged either way. A READ, so it
                is shortened rather than withheld. */}
            {isPhone ? null : <span style={{ marginLeft: 6 }}>Refresh</span>}
          </Button>
          </>
        )}
      />

      {/* ── the page's environment statement ───────────────────────────────
          Task 25.1 / Requirement 12.2 / §7.8 (1). This replaces the hand-styled span that used to
          sit beside the `<h1>` reading `Simulated — no live order is ever placed`. That copy is not
          restated here: it IS `ENVIRONMENT.PAPER.long`, so the badge's `strip` variant — §5.1's
          full-width-under-the-header placement, and the only variant that shows the long form as
          text rather than a tooltip — renders the identical sentence, now alongside the `PAPER
          TRADING` label, the `FlaskConical` glyph, the indigo `env.paper` hue and the dashed border
          that are §8.2's other three axes.

          `announce` is set here and nowhere else on the page: this is the first and only
          announcing instance, so a screen reader states the environment once rather than once per
          figure. `environment="PAPER"` is a constant because it is a statement about the page, not
          about a record — every figure below comes from the paper simulator by construction. The
          per-record fields §8.1 talks about are `positions[].environment` and
          `execution_environment`, and nothing here infers either. */}
      <TradingEnvironmentBadge
        environment="PAPER"
        variant="strip"
        announce
        className="mb-4 rounded-sm"
      />

      {/* ── the sixteen panels below, grouped under four tabs for progressive disclosure ──
          Pure layout change: every panel here is the same JSX that used to render stacked, moved
          verbatim into one of four tab panels. `ds/Tabs` mounts all four and only toggles `hidden`
          on the inactive ones, so no panel's state, data read or conditional changes because of
          which tab it now lives under. */}
      <Tabs
        label="Paper trading sections"
        defaultValue="overview"
        items={[
          {
            id: 'overview',
            label: 'Overview',
            content: (
              <>
                {/* ── controls ───────────────────────────────────────────────────── */}
                <Card className="mb-4" style={{ background: token.surface.raised, borderColor: token.line.default }}>
        <SectionHeader
          level={3}
          title="Your practice sessions"
          subtitle="Pick a session to watch, or start a new one"
        />

        {/* ── ORDER: pick, then operate, then create ──────────────────────────────
            This card used to lead with the five-field creation form, put the four
            transitions under it, and leave the session picker last. That is the reverse of
            the common task: a trader returning to a running session had to scroll past
            creating a new one, and past four buttons that stay disabled until a session is
            picked, to reach the control that picks it.

            Nothing is removed and no read changes. `loadStrategies` still runs on mount
            whether or not the form is open, so the strategy list, the start refusal and
            every one of `selectionState`’s panel states behave exactly as before — see the
            `defaultOpen` note on the accordion below. */}

        <div style={{ marginBottom: token.space['3'] }}>
          <label htmlFor="paper-session" style={labelStyle}>
            Session
          </label>
          <PanelBody
            state={
              sessionList.status === 'loading' || sessionList.status === 'idle'
                ? PANEL_STATES.LOADING
                : sessionList.status === 'error'
                  ? (sessionList.failure?.state ?? PANEL_STATES.ERROR)
                  : (sessionList.data?.sessions?.length ?? 0) === 0
                    ? PANEL_STATES.EMPTY
                    : PANEL_READY
            }
            message={sessionList.failure?.message || sessionList.error}
            code={sessionList.failure?.code ?? null}
            onRetry={loadSessionList}
          emptyText="You have no paper sessions yet. Start one below."
          >
            <select
              id="paper-session"
              value={sessionId || ''}
              onChange={(e) => {
                setStopReport(null);
                setResetReport(null);
                setSessionId(e.target.value || null);
              }}
              style={{ ...fieldStyle, maxWidth: 520 }}
            >
              <option value="">Select a session…</option>
              {(sessionList.data?.sessions ?? []).map((row) => (
                <option key={row.id} value={row.id}>
                  {`${row.symbol ?? '—'} ${row.timeframe ?? ''} · ${row.session_state ?? '—'} · ${formatInstant(row.created_at) || row.id}`}
                </option>
              ))}
            </select>
          </PanelBody>
        </div>

        {/* The four transitions, and the `disabled` state of Requirement 20.5.

            Start is BELOW rather than here, because it CREATES a session rather than
            transitioning the selected one — the same reason it was separate before the reorder, which only moved it past these four. These four are decided by `session_state`: a
            `CREATED` session admits none of them, and that is what `disabled` reports — a
            control genuinely unavailable in the state the server reported, named rather than silently greyed out. */}
        <div style={{ marginTop: token.space['3'], borderTop: `1px solid ${token.line.default}`, paddingTop: token.space['3'] }}>
          <span style={labelStyle}>Controls</span>
          <PanelBody
            state={operationsState}
            {...failureProps('session')}
            onRetry={() => runRead('session', sessionId)}
            idleText="Pick or start a session to control it."
            disabledReason={`This session is ${sessionState || 'in an unreported state'}, which admits none of pause, resume, stop or reset. Start a new session below, or select one that is running, paused or stopped.`}
          >
            {/* Task 32.5: the four buttons wrap in the wide layout and become one full-width
                column below 768 px, where a wrapped row of four would leave two of them stranded
                at the end of a line. The "admitted from" note takes the row after them either way,
                so it is never squeezed to one word per line. */}
            <div
              data-responsive-grid="session-operations"
              data-single-column={String(singleColumn)}
              style={
                singleColumn
                  ? { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8, minWidth: 0 }
                  : { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', minWidth: 0 }
              }
            >
              <Button
                variant="outline"
                size="sm"
                onClick={handlePause}
                disabled={busy !== null || !availableOperations.includes('pause')}
                aria-label="Pause the selected session"
              >
                <Pause size={13} aria-hidden="true" />
                <span style={{ marginLeft: 6 }}>{busy === 'pause' ? 'Pausing…' : 'Pause'}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleResume}
                disabled={busy !== null || !availableOperations.includes('resume')}
                aria-label="Resume the selected session"
              >
                <Play size={13} aria-hidden="true" />
                <span style={{ marginLeft: 6 }}>{busy === 'resume' ? 'Resuming…' : 'Resume'}</span>
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={handleStop}
                disabled={busy !== null || !availableOperations.includes('stop')}
                aria-label="Stop the selected session"
              >
                <Square size={13} aria-hidden="true" />
                <span style={{ marginLeft: 6 }}>{busy === 'stop' ? 'Stopping…' : 'Stop'}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleReset}
                disabled={busy !== null || !availableOperations.includes('reset')}
                aria-label="Reset the selected session to its recorded initial capital"
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span style={{ marginLeft: 6 }}>{busy === 'reset' ? 'Resetting…' : 'Reset'}</span>
              </Button>
              <span
                style={{
                  color: token.content.muted,
                  // fontSize: 9 → --text-body (sentence). It ends in a full stop and it is the only
                  // place the page says which of the four transitions the reported state admits.
                  // `flexBasis: '100%'` already gives it its own row, so the growth costs no layout.
                  fontSize: token.text.body,
                  minWidth: 0,
                  flexBasis: singleColumn ? undefined : '100%',
                }}
              >
                {/* Was `Admitted from ${state}: pause, resume.` — "admitted from" is the state
                    machine’s own word for its inbound transitions and tells a retail trader
                    nothing about which of the four buttons beside it will work. Both facts the
                    old sentence carried are still here and still in one sentence: WHICH state
                    the server reported, and WHICH operations that state allows. Only the verb
                    changed, so no distinction is narrowed (Requirement 19.6). The `disabled`
                    arm keeps its own wording verbatim — `admits none of pause, resume, stop or
                    reset` is asserted by `PaperTrading.test.jsx`’s panel-state driver. */}
                {`This session is ${sessionState || 'in an unreported state'} — you can ${availableOperations.join(', ')}.`}
              </span>
            </div>
          </PanelBody>
        </div>

        {/* The creation form, collapsed once there is a session to watch.

            `ds/Accordion` UNMOUNTS its children while closed, which is what makes this a
            reduction rather than a CSS hide — the five fields leave the tab order instead
            of becoming invisible tab stops. It is also why `defaultOpen` reads `!sessionId`
            rather than being hardcoded: a trader with no session selected finds the form
            already open, because starting one is then the only thing to do. `defaultOpen` is
            read once by `useState`, so picking a session does NOT collapse the form under a
            trader part-way through filling it in.

            Requirement 16.2: no control, field or request is removed. Every field keeps its
            id, its label and its `aria-describedby`, and the accordion carries an accessible
            name plus a programmatic expanded state (Requirements 20.1, 20.2). */}
        <Accordion
          key={sessionId ? 'session-selected' : 'no-session'}
          title="Start a new session"
          summary="Choose a strategy, a symbol, and how much simulated capital to practise with"
          fields={SESSION_FORM_FIELD_IDS}
          defaultOpen={!sessionId}
          level={4}
          className="mt-4"
        >
        <PanelBody
          state={selectionState}
          message={selectionNotice.message}
          code={selectionNotice.code}
          // PAPER-13: a start refusal hid the whole form and its Retry only re-read the strategy
          // list, leaving the refusal in place -- the user could not change the timeframe or
          // capital that caused it without reloading the page. Retrying a refused START goes
          // back to the form, with the settings the user entered still in it.
          onRetry={startRefusal ? () => setStartRefusal(null) : loadStrategies}
          retryLabel={startRefusal ? 'Back to session settings' : 'Retry'}
          errorHeading={startRefusal ? 'The session was not started' : undefined}
          emptyText="No strategy you own or subscribe to currently offers a paper session."
        >
          <div
            data-responsive-grid="session-controls"
            data-single-column={String(singleColumn)}
            style={{
              display: 'grid',
              gridTemplateColumns: gridColumns(180),
              gap: token.space['3'],
              marginBottom: token.space['3'],
              minWidth: 0,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <label htmlFor="paper-strategy" style={labelStyle}>
                Strategy
              </label>
              <select
                id="paper-strategy"
                value={entryId}
                onChange={(e) => onSelectEntry(e.target.value)}
                style={fieldStyle}
              >
                <option value="">Select a strategy…</option>
                {startableEntries.map((entry) => (
                  <option key={entry.entry_id} value={entry.entry_id}>
                    {(entry.ownership === 'SUBSCRIBED' ? entry.listing?.name : entry.name) || entry.entry_id}
                    {` — ${entry.ownership}`}
                  </option>
                ))}
              </select>
              {selectedEntry ? (
                <div
                  style={{
                    color: token.content.muted,
                    // fontSize: 9 → --text-body (sentence). Two sentences about where a subscribed
                    // strategy's definition lives; word for word, at the default step.
                    fontSize: token.text.body,
                    marginTop: 4,
                  }}
                >
                  {selectedEntry.ownership === 'SUBSCRIBED'
                    ? 'Subscribed. The strategy definition stays with its owner — the server resolves it from the Listing.'
                    : 'Owned.'}
                </div>
              ) : null}
            </div>

            <div style={{ minWidth: 0 }}>
              <label htmlFor="paper-symbol" style={labelStyle}>
                Symbol
              </label>
              <input
                id="paper-symbol"
                type="text"
                value={symbol}
                placeholder="BTC/USDT"
                onChange={(e) => setSymbol(e.target.value)}
                style={fieldStyle}
              />
            </div>

            <div style={{ minWidth: 0 }}>
              <label htmlFor="paper-timeframe" style={labelStyle}>
                Timeframe
              </label>
              <select
                id="paper-timeframe"
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value)}
                style={fieldStyle}
              >
                {TIMEFRAMES.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ minWidth: 0 }}>
              <label htmlFor="paper-currency" style={labelStyle}>
                Currency
              </label>
              <select
                id="paper-currency"
                value={currency}
                onChange={(e) => onCurrencyChange(e.target.value)}
                style={fieldStyle}
              >
                {SUPPORTED_CURRENCIES.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ minWidth: 0 }}>
              <label htmlFor="paper-capital" style={labelStyle}>
                Initial simulated capital
              </label>
              <input
                id="paper-capital"
                type="text"
                inputMode="decimal"
                value={capitalText}
                onChange={(e) => onCapitalChange(e.target.value)}
                aria-describedby="paper-capital-help"
                aria-invalid={capitalError ? 'true' : 'false'}
                style={{
                  ...fieldStyle,
                  borderColor: capitalError ? statusToken('loss').fg : token.line.default,
                }}
              />
              <div
                id="paper-capital-help"
                style={{
                  // fontSize: 9 → --text-body (sentence). This is the `aria-describedby` target of
                  // the capital field: it carries the validation message and the exact minor-unit
                  // count. It was the smallest text beside the one input where a misread costs a
                  // wrong number — `fieldStyle` took `--text-body` in slice 1 and its help follows.
                  fontSize: token.text.body,
                  marginTop: 4,
                  color: capitalError ? statusToken('loss').fg : token.content.muted,
                }}
              >
                {capitalError || ''}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <Button
              variant="primary"
              size="sm"
              onClick={handleStart}
              disabled={busy !== null || !selectedEntry || !symbol.trim() || !capitalPreview.ok}
              aria-label="Start a simulated paper session"
            >
              <Play size={13} aria-hidden="true" />
              <span style={{ marginLeft: 6 }}>{busy === 'start' ? 'Starting…' : 'Start'}</span>
            </Button>
          </div>
        </PanelBody>
        </Accordion>
      </Card>

      {/* ── the honest report of the last stop / reset ─────────────────── */}
      {stopReport ? (
        <Card className="mb-4" style={{ background: token.surface.raised, borderColor: stopReport.complete === true ? token.line.default : `${statusToken('warning').fg}66` }}>
          {/* The subtitle used to carry the provenance claim — that the pill below reads the
              response's own `complete` flag rather than inferring success from the call having
              returned. It is a true and load-bearing claim, and it is still made in full: it is
              now {@link ReportDetail}'s `note`, verbatim, which puts it beside the readings it is
              about instead of above a pill that already says the outcome in two words. */}
          <SectionHeader
            level={3}
            title="Last stop"
            subtitle="What the server reported when this session was stopped"
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
            <StatusPill
              tone={stopReport.complete === true ? 'good' : 'warn'}
              Icon={stopReport.complete === true ? CheckCircle2 : AlertTriangle}
              label={stopReport.complete === true ? 'Stop complete' : 'Stop not complete'}
            />
            <StatusPill tone="muted" label={`State ${String(stopReport.session_state ?? stopReport.status ?? '—').toUpperCase()}`} />
            <SimulatedTag />
          </div>
          <ReportDetail
            settled={stopReport.complete === true}
            title="Stop details"
            fields={STOP_REPORT_READINGS}
            note="Read from the response's own `complete` flag — not inferred from the call returning."
          >
          <ul
            data-responsive-grid="stop-report"
            data-single-column={String(singleColumn)}
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'grid',
              gridTemplateColumns: gridColumns(220),
              // §2.5 yield 2: 6 is off the declared scale and the rows now wrap inside a 220px
              // track, so the gap moves onto `space['2']`. The columns are NOT reduced — yield 1
              // was available first, since nothing in this list carries `whiteSpace: 'nowrap'`.
              gap: token.space['2'],
              // fontSize: 10 → --text-body (sentence). Six `label: value` lines reporting whether
              // the stop actually completed, read from the response's own flags. This is the report
              // a trader consults when a stop did not finish, so it takes the default step.
              fontSize: token.text.body,
              color: token.content.secondary,
              minWidth: 0,
            }}
          >
            <li>
              Outstanding:{' '}
              <span style={{ color: token.content.primary }}>
                {Array.isArray(stopReport.outstanding) && stopReport.outstanding.length
                  ? stopReport.outstanding.join(', ')
                  : 'none reported'}
              </span>
            </li>
            <li>
              Finals committed: <span style={{ color: token.content.primary }}>{String(stopReport.finals_committed)}</span>
            </li>
            <li>
              Finals reason: <span style={{ color: token.content.primary }}>{stopReport.finals_reason ?? 'none'}</span>
            </li>
            <li>
              Finals stale:{' '}
              <span style={{ color: token.content.primary }}>
                {stopReport.stale === null || stopReport.stale === undefined ? NOT_REPORTED : String(stopReport.stale)}
              </span>
            </li>
            <li>
              Loop settled: <span style={{ color: token.content.primary }}>{String(stopReport.loop_settled)}</span>
            </li>
            <li>
              Channel registrations closed:{' '}
              <span style={{ color: token.content.primary }}>
                {stopReport.registrations_closed === null || stopReport.registrations_closed === undefined
                  ? NOT_REPORTED
                  : formatCount(stopReport.registrations_closed)}
              </span>
            </li>
          </ul>
          </ReportDetail>
        </Card>
      ) : null}

      {resetReport ? (
        <Card className="mb-4" style={{ background: token.surface.raised, borderColor: token.line.default }}>
          {/* The subtitle STAYS on the face of this card. "Nothing was deleted" is the one thing a
              trader wants to know after resetting a session they have been running, and it is the
              claim a collapsed region would bury. Requirement 7.2's remedy is for background
              prose, which this is not. */}
          <SectionHeader level={3} title="Last reset" subtitle="Nothing was deleted — the pre-reset orders, fills, trades, metrics and equity snapshots stay readable" />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
            {/* Promoted out of the readings below, because "what am I back to?" is the question a
                reset raises and the series pill alone did not answer it. Same formatter and the
                same `NOT_REPORTED` fallback as the reading it mirrors, so a capital the server did
                not report says so here too rather than rendering a zero. */}
            <StatusPill
              tone="muted"
              Icon={DollarSign}
              label={`Back to ${formatMinorUnits(resetReport.initial_capital_minor, sessionCurrency) ?? NOT_REPORTED} ${sessionCurrency}`}
            />
            <StatusPill tone="muted" label={`Series ${formatCount(resetReport.previous_series_index) ?? '—'} → ${formatCount(resetReport.series_index) ?? '—'}`} />
            {(resetReport.orders_not_cancellable?.length ?? 0) > 0 ? (
              <StatusPill
                tone="warn"
                Icon={AlertTriangle}
                label={`${formatCount(resetReport.orders_not_cancellable.length)} order(s) not cancellable`}
              />
            ) : null}
            <SimulatedTag />
          </div>
          <ReportDetail
            settled={(resetReport.orders_not_cancellable?.length ?? 0) === 0}
            title="Reset details"
            fields={RESET_REPORT_READINGS}
          >
          <ul
            data-responsive-grid="reset-report"
            data-single-column={String(singleColumn)}
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'grid',
              gridTemplateColumns: gridColumns(220),
              // §2.5 yield 2, as on the stop report above and for the same reason.
              gap: token.space['2'],
              // fontSize: 10 → --text-body (sentence). Four `label: value` lines recording what the
              // reset restored and what it could not cancel; nothing here was deleted, and the list
              // saying so is read at the default step.
              fontSize: token.text.body,
              color: token.content.secondary,
              minWidth: 0,
            }}
          >
            <li>
              Restored capital:{' '}
              <span style={{ color: token.content.primary }}>
                {formatMinorUnits(resetReport.initial_capital_minor, sessionCurrency) ?? NOT_REPORTED} {sessionCurrency}
              </span>
            </li>
            <li>
              Orders cancelled: <span style={{ color: token.content.primary }}>{formatCount(resetReport.cancelled_orders?.length) ?? '0'}</span>
            </li>
            <li>
              Orders not cancellable:{' '}
              <span style={{ color: token.content.primary }}>{formatCount(resetReport.orders_not_cancellable?.length) ?? '0'}</span>
            </li>
            <li>
              Positions closed: <span style={{ color: token.content.primary }}>{formatCount(resetReport.closed_positions?.length) ?? '0'}</span>
            </li>
          </ul>
          </ReportDetail>
        </Card>
      ) : null}

      {/* ── status strip: what the trader acts on ────────────────────────────────
          Was four panels: market-data status, session status, current price, and feed
          latency & health. Two of those four are the FEED’s record rather than the
          session’s — transport, source, delivery latency, clock skew, replay truncation —
          and they were the first thing a retail trader read on this page while being the
          last thing they can act on. Both now render under the Activity tab, beside the
          event stream whose health they describe.

          NEITHER IS REMOVED AND NEITHER IS HIDDEN. `ds/Tabs` mounts all four tab panels and
          toggles `hidden` on the inactive ones, so both keep their reads, their panel
          states, their `Simulated` tag and their `<div style={panelStyle}>` shape — which
          is what lets `PaperTrading.test.jsx`’s `FIGURE_REGIONS` keep asserting all twelve
          labels, these two included, with `regionFor(label, 1)` unchanged.

          What does NOT move is the consequence. A feed outside `TRADEABLE_FEED_STATES` stops
          the session filling orders, and a trader must not have to open a tab to find that
          out, so the banner below states it in Overview whenever it is true. That is task
          12.3’s rule applied here: a disclosure may collapse the explanation, never the
          state it explains. `Current price` additionally keeps its own `feed-disconnected`
          panel state, so the figure an outage invalidates still refuses to print a number. */}
      <div
        data-responsive-grid="status-strip"
        data-single-column={String(singleColumn)}
        style={{
          display: 'grid',
          gridTemplateColumns: gridColumns(230),
          gap: token.space['3'],
          marginBottom: token.space['3'],
          minWidth: 0,
        }}
      >
        <div style={panelStyle}>
          <span style={labelStyle}>Session status</span>
          <PanelBody state={panelState('session', !session)} {...failureProps('session')} onRetry={() => runRead('session', sessionId)} emptyText="No session selected.">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <StatusPill
                  tone={sessionCopy?.tone ?? 'muted'}
                  Icon={sessionState === 'RUNNING' ? Activity : sessionState === 'PAUSED' ? Pause : Layers}
                  label={sessionCopy?.label ?? (sessionState || NOT_REPORTED)}
                />
                <StatusPill tone="muted" label={`Events ${formatCount(session?.event_sequence) ?? '0'}`} />
              </div>
              <div style={{ color: token.content.secondary, fontSize: token.text.body }}>
                {/* fontSize: 9 → --text-body (sentence). The session's own identity line, grouped
                    with this panel's prose by §2.6; each segment renders an em dash when the
                    server did not report it, which is a statement and not a label. */}
                {session?.symbol ?? '—'} · {session?.timeframe ?? '—'} · {session?.exchange_id ?? '—'}
              </div>
              <div style={{ color: token.content.secondary, fontSize: token.text.body }}>
                {/* fontSize: 9 → --text-body (sentence). */}
                Starting capital{' '}
                <span style={{ color: token.content.primary }}>
                  {formatMinorUnits(session?.initial_capital_minor, sessionCurrency) ?? NOT_REPORTED} {sessionCurrency}
                </span>
              </div>
              <SimulatedTag />
            </div>
          </PanelBody>
        </div>

        {/* The current price is the figure a disconnected feed invalidates, so it is one of the
            two panels that render `feed-disconnected` rather than a number. The panel names the
            recorded feed state and the last validated price INSTANT — never the price itself
            presented as current (Requirements 18.15, 20.5, 28.5). */}
        <Figure
          label="Current price"
          Icon={DollarSign}
          state={liveFigureState(false)}
          {...figureFailure(reads.session.status === 'error' ? 'session' : 'events')}
          onRetry={() => refreshSession(sessionId, ['session', 'events'])}
          feedState={feedState || null}
          feedNote={feedCopy?.note ?? null}
          value={latestTick ? formatPrice(latestTick.close) : null}
          absent="Waiting for the first price"
          unit={latestTick?.symbol ?? undefined}
          lastPriceAt={latestTick?.at ?? lastPriceAt}
          hint={
            latestTick
              ? `Candle ${formatInstant(latestTick.at) || NOT_REPORTED}`
              : (nextCandleCloseHint(session?.timeframe)
                || 'A price is shown only once a validated candle has arrived — none is synthesised.')
          }
        />
      </div>

      {/* The one feed fact that renders in Overview, and only while it is true — conditional,
          so it adds no standing prose to a healthy session. `feedCopy.note` is
          `FEED_STATE_COPY`’s own sentence for the recorded state, appended verbatim rather
          than paraphrased, and an unrecognised state is named rather than guessed at. */}
      {session && !feedTradeable ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="paper-feed-not-tradeable"
          style={{
            ...panelStyle,
            borderColor: `${statusToken('warning').fg}55`,
            marginBottom: token.space['3'],
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            // Q1 — a sentence, at the default step, like every other sentence on this page.
            fontSize: token.text.body,
            color: statusToken('warning').fg,
          }}
        >
          <AlertTriangle size={14} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            {`Market data is ${feedState || 'in a state the server did not report'}, so this session will not fill an order while it stays that way.`}
            {feedCopy?.note ? ` ${feedCopy.note}` : ''}
            {' '}
            Transport, source, delivery latency and replay health are under the Activity tab.
          </span>
        </div>
      ) : null}

      {/* ── "not computed" is a statement the server makes, and it is shown ── */}
      {sessionId && reads.metrics.status === 'ready' && !metricsComputed ? (
        <div
          role="status"
          style={{
            ...panelStyle,
            borderColor: `${statusToken('warning').fg}55`,
            marginBottom: token.space['3'],
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            // fontSize: 11 → --text-body (sentence). Three sentences drawing the distinction
            // Requirements 18.10 and 28.5 exist for — that "not computed" is not "zero", and that a
            // zero is not shown in its place. Not a word of it changed.
            fontSize: token.text.body,
            color: statusToken('warning').fg,
          }}
        >
          <AlertTriangle size={14} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            The metrics read completed and reported <code>computed: false</code> — no metrics row
            exists for this session yet. The figures below therefore read “{NOT_COMPUTED}”. That is
            not the same statement as “the metrics are zero”, and a zero is not shown in its place.
          </span>
        </div>
      ) : null}

      {/* ── the figures, in two tiers ──────────────────────────────────────────────
          All nine used to render in one `gridColumns(220)` grid at one weight, so the
          account’s value read exactly as loudly as its closed-trade count and nothing on
          the grid told a trader where to look first. The split is placement and weight
          only — every figure keeps its own `state`, its `figureFailure` props, its retry,
          its `Simulated` tag and its label, so `FIGURE_REGIONS` still finds all of them.

          Tier 1 is the two figures this page is opened to read: what the simulated account
          is worth, and how the strategy is doing. They take `--text-figure`, the step
          `tokens.css:75` annotates `tier-1 metric`, and a 300px track floor so the pair
          reads as a pair. Requirement 2.5 still holds in the other direction — nothing
          shrank to pay for this, and `responsiveGridColumns` caps every track at 100%.

          Tier 2 is the six that qualify those two. Same `--text-section` value and same
          220px floor they all had before, so this tier is unchanged rather than demoted. */}
      <div
        data-responsive-grid="figures-primary"
        data-single-column={String(singleColumn)}
        style={{
          display: 'grid',
          gridTemplateColumns: gridColumns(300),
          gap: token.space['3'],
          marginBottom: token.space['3'],
          minWidth: 0,
        }}
      >
        <Figure
          emphasis
          label={`Equity (${sessionCurrency})`}
          Icon={DollarSign}
          state={panelState('equity', false)}
          {...figureFailure('equity')}
          onRetry={() => runRead('equity', sessionId)}
          value={formatMoneyDecimal(latestSnapshot?.total_equity, sessionCurrency)}
          absent="No equity snapshot yet"
          stale={equityStale}
          lastPriceAt={lastPriceAt}
          hint={
            latestSnapshot
              ? `Updated ${formatInstant(latestSnapshot.taken_at) || NOT_REPORTED}`
              : 'Shown once the session records its first account value.'
          }
        />
        <Figure
          emphasis
          label="Total return"
          Icon={Activity}
          state={panelState('metrics', false)}
          {...figureFailure('metrics')}
          onRetry={() => runRead('metrics', sessionId)}
          value={metricsComputed ? formatPercentValue(metricsRow?.total_return_pct) : null}
        />
      </div>

      <div
        data-responsive-grid="figures"
        data-single-column={String(singleColumn)}
        style={{
          display: 'grid',
          // §2.5 yield 3 — reduce the columns at this breakpoint. {@link Figure}’s value is now one
          // step at `--text-section` for both arms, so the not-available marker and its reason
          // render at 18px where they used to shrink to 13 and break mid-word. 200 → 220 fits one
          // fewer track at the same width, which is the width the reason needs; it is the same floor
          // the stop and reset report lists already take, and `responsiveGridColumns` still caps
          // every track at `100%`, so no breakpoint gains an overflow. Yields 1 and 2 were not
          // available here: nothing on that element declared `nowrap`, and the panel’s padding is
          // already `space['4']`.
          //
          // 220 → 300: six figures at 220 laid out five-and-one on a desktop width, which left
          // "Closed trade count" alone on its own row. 300 gives two even rows of three there.
          gridTemplateColumns: gridColumns(300),
          gap: token.space['3'],
          marginBottom: token.space['3'],
          minWidth: 0,
        }}
      >
        <Figure
          label={`Cash — available (${sessionCurrency})`}
          Icon={DollarSign}
          state={panelState('equity', false)}
          {...figureFailure('equity')}
          onRetry={() => runRead('equity', sessionId)}
          value={formatMoneyDecimal(latestSnapshot?.available_balance, sessionCurrency)}
          absent="No equity snapshot yet"
          stale={equityStale}
          lastPriceAt={lastPriceAt}
          hint={
            latestSnapshot
              ? `In open positions ${formatMoneyDecimal(latestSnapshot.position_market_value, sessionCurrency) ?? NOT_REPORTED} · held for open orders ${formatMoneyDecimal(latestSnapshot.locked_balance, sessionCurrency) ?? NOT_REPORTED}`
              : null
          }
        />
        <Figure
          label={`Unrealized PnL (${sessionCurrency})`}
          Icon={TrendingUp}
          state={panelState('metrics', false)}
          {...figureFailure('metrics')}
          onRetry={() => runRead('metrics', sessionId)}
          value={metricsComputed ? formatMoneyDecimal(metricsRow?.unrealized_pnl, sessionCurrency) : null}
          stale={equityStale}
          lastPriceAt={lastPriceAt}
          absentHint="Profit or loss on positions still open."
        />
        <Figure
          label={`Realized PnL (${sessionCurrency})`}
          Icon={TrendingDown}
          state={panelState('metrics', false)}
          {...figureFailure('metrics')}
          onRetry={() => runRead('metrics', sessionId)}
          value={metricsComputed ? formatMoneyDecimal(metricsRow?.realized_pnl, sessionCurrency) : null}
          absentHint="Profit or loss on closed trades."
        />
        <Figure
          label={`Max drawdown (${sessionCurrency})`}
          Icon={TrendingDown}
          state={panelState('metrics', false)}
          {...figureFailure('metrics')}
          onRetry={() => runRead('metrics', sessionId)}
          value={metricsComputed ? formatMoneyDecimal(metricsRow?.max_drawdown_amount, sessionCurrency) : null}
          hint={
            metricsComputed
              ? `${formatFractionAsPercent(metricsRow?.max_drawdown_fraction) ?? NOT_COMPUTED} below the peak`
              : 'The largest fall from a high point. Needs at least two account readings.'
          }
        />
        <Figure
          label="Win rate"
          Icon={CheckCircle2}
          state={panelState('metrics', false)}
          {...figureFailure('metrics')}
          onRetry={() => runRead('metrics', sessionId)}
          value={metricsComputed ? formatFractionAsPercent(metricsRow?.win_rate) : null}
          absentHint="Shown once a trade has closed."
        />
        <Figure
          label="Closed trade count"
          Icon={Layers}
          // Two candidate sources, and the panel is in an error state only when BOTH reads failed:
          // a computed metrics row is preferred, and the closed round-trip read is a real
          // measurement in its own right rather than a stand-in.
          state={
            reads.metrics.status === 'error' && reads.trades.status === 'error'
              ? (reads.trades.failure?.state ?? PANEL_STATES.ERROR)
              : panelState('trades', false)
          }
          {...figureFailure(reads.trades.status === 'error' ? 'trades' : 'metrics')}
          onRetry={() => refreshSession(sessionId, ['metrics', 'trades'])}
          value={
            metricsComputed && metricsRow?.closed_trade_count !== null && metricsRow?.closed_trade_count !== undefined
              ? formatCount(metricsRow.closed_trade_count)
              : reads.trades.status === 'ready'
                ? formatCount(reads.trades.data?.count)
                : null
          }
          hint={
            metricsComputed && metricsRow?.closed_trade_count !== null && metricsRow?.closed_trade_count !== undefined
              ? null
              : 'From the closed round-trip read.'
          }
        />
      </div>

      {/* ── where each figure comes from ──────────────────────────────────────────
          The home for the provenance sentences that no longer stand under a figure that
          HAS a value. Requirement 19.6: they moved, they were not shortened, and not one
          word of any of them changed — compare the two PnL entries below with the strings
          that used to be those tiles’ `hint`.

          Collapsed, because a trader who can see the number does not need the derivation
          to read it; reachable, because a trader checking whether a figure means what they
          think it means does. `ds/Accordion` gives it an accessible name, a programmatic
          expanded state and a keyboard path (Requirements 20.1, 20.2), and unmounts the
          body while closed so none of this is an invisible tab stop.

          WHAT IS NOT IN HERE, DELIBERATELY. No absence account and no refusal reason. Each
          of those renders beside the figure it is about, in the state it is about, via
          `absentHint` or `PanelBody` — putting one behind a closed disclosure is the
          `design.md §6.2` failure, because a trader would then read "Not computed" with the
          reason one click away. This disclosure holds derivations of figures that EXIST. */}
      <Accordion
        title="Where these figures come from"
        summary="The server-side source of each figure above, and what it is computed over"
        fields={FIGURE_SOURCE_FIELDS}
        countNoun="figure"
        level={3}
        className="mb-4"
      >
        <dl
          style={{
            margin: 0,
            display: 'grid',
            gridTemplateColumns: gridColumns(260),
            gap: token.space['3'],
            // Q1 — every value below is a sentence or a source path, at the default step.
            fontSize: token.text.body,
            minWidth: 0,
          }}
        >
          {FIGURE_SOURCES.map(({ id, label, source }) => (
            <div key={id} style={{ minWidth: 0 }}>
              <dt style={{ ...labelStyle, marginBottom: 2 }}>{label}</dt>
              <dd style={{ margin: 0, color: token.content.secondary }}>{source}</dd>
            </div>
          ))}
        </dl>
      </Accordion>

      {/* ── equity curve ───────────────────────────────────────────────── */}
      <Card className="mb-4" style={{ background: token.surface.raised, borderColor: token.line.default }}>
        <SectionHeader
          level={3}
          title="Equity curve"
          subtitle="Your simulated account value over time"
          right={<SimulatedTag />}
        />
        <PanelBody
          state={panelState('equity', equityView.points.length === 0)}
          {...failureProps('equity')}
          onRetry={() => runRead('equity', sessionId)}
          emptyText="No equity snapshot has been persisted for this session yet."
        >
          <ResponsiveContainer width="100%" height={chartHeight}>
            <AreaChart data={equityPoints}>
              <defs>
                <linearGradient id="paperEquityFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={statusToken('profit').fg} stopOpacity={0.28} />
                  <stop offset="95%" stopColor={statusToken('profit').fg} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke={token.line.default} vertical={false} />
              {/* fontSize={9} ×2 → --text-micro (chart tick, Q2) — see {@link CHART_TICK_FONT_SIZE}. */}
              <XAxis dataKey="label" stroke={token.content.muted} fontSize={CHART_TICK_FONT_SIZE} tickLine={false} minTickGap={chartAxis.tickGap} />
              <YAxis stroke={token.content.muted} fontSize={CHART_TICK_FONT_SIZE} tickLine={false} domain={['auto', 'auto']} width={chartAxis.axisWidth} />
              <Tooltip
                content={
                  <ChartTooltip
                    rows={[
                      { key: 'takenAt', label: 'Taken at', render: (v) => formatInstant(v) },
                      { key: 'totalEquityText', label: 'Total equity', render: (v) => formatMoneyDecimal(v, sessionCurrency) },
                      { key: 'availableText', label: 'Available', render: (v) => formatMoneyDecimal(v, sessionCurrency) },
                      { key: 'lockedText', label: 'Locked', render: (v) => formatMoneyDecimal(v, sessionCurrency) },
                      { key: 'positionValueText', label: 'Position value', render: (v) => formatMoneyDecimal(v, sessionCurrency) },
                      { key: 'seriesIndex', label: 'Series', render: (v) => formatCount(v) },
                      { key: 'cause', label: 'Cause' },
                      { key: 'stale', label: 'Stale', render: (v) => String(Boolean(v)) },
                    ]}
                  />
                }
              />
              {equityBoundaries.map((boundary) => (
                <ReferenceLine
                  key={`series-${boundary}`}
                  x={equityPoints[boundary]?.label}
                  stroke={statusToken('warning').fg}
                  strokeDasharray="4 4"
                />
              ))}
              <Area dataKey="equity" stroke={statusToken('profit').fg} strokeWidth={2} fill="url(#paperEquityFill)" dot={false} connectNulls={false} />
            </AreaChart>
          </ResponsiveContainer>
          <div
            style={{
              color: token.content.muted,
              // fontSize: 9 → --text-body (sentence). Both arms are multi-sentence: that a reset
              // begins a new series and the dashed lines mark it, and that the snapshots are
              // plotted in the order the server returned them and are not re-sorted — "the
              // drawdown of a resorted series is not the drawdown of the series that was read".
              fontSize: token.text.body,
              marginTop: 6,
            }}
            data-testid="paper-equity-series"
            data-chart-points={equityPoints.length}
            data-chart-point-cap={MAX_CHART_POINTS_PER_SERIES}
            data-chart-points-dropped={equityPointsDropped}
          >
            {/* WHAT STAYS HERE IS WHAT DECODES THE CHART OR CONTRADICTS IT.
                The series legend stays because it is the only thing that says what the dashed
                vertical rules ARE, and it renders only when there is more than one series to
                separate. The bound sentence stays because it is the chart telling the trader it is
                INCOMPLETE — task 12.3's partial-list case, which may never be collapsed — and it
                renders only when snapshots were actually dropped.

                What left is the methodology: that the snapshots are plotted in the order the
                server returned them and are not re-sorted. True, and it was standing under this
                chart in every state, in both arms, whether or not anything had been re-sorted. It
                is now one sentence in the disclosure below, in the FULLER of the two wordings the
                two arms used — the one that also says why it matters — so the multi-series arm
                gained the "why" clause it never had and neither arm lost anything. */}
            {equityView.seriesIndices.length > 1
              ? 'Dashed lines mark where the session was reset.'
              : ''}
            {equityPointsDropped > 0
              ? `${equityView.seriesIndices.length > 1 ? ' ' : ''}The plot is bounded to the most recent ${formatCount(MAX_CHART_POINTS_PER_SERIES)} points; ${formatCount(equityPointsDropped)} older snapshot(s) are read but not drawn. The figures above come from the latest snapshot, which the bound cannot reach.`
              : ''}
          </div>
          <Accordion
            title="How this curve is drawn"
            fields={EQUITY_CURVE_NOTES}
            countNoun="note"
            level={4}
            className="mt-3"
          >
            <div style={{ color: token.content.secondary, fontSize: token.text.body }}>
              Plotted in the order the server returned them and not re-sorted: the drawdown of a
              resorted series is not the drawdown of the series that was read.
            </div>
          </Accordion>
        </PanelBody>
      </Card>
              </>
            ),
          },
          {
            id: 'positions-orders',
            label: 'Positions & Orders',
            content: (
              <>
                {/* ── open positions ─────────────────────────────────────────────────
                     This region, `open orders` below it and `execution events` in the Activity
                     tab are the three §7.8 (4) names as the shared `components/trading/*` panels'
                     second consumer. They stay on {@link DataTable} + {@link PanelBody}: those
                     panels render one row of figures and these three render a collection. See
                     TASK 25.2 in the module docblock for the two requirements a conversion would
                     cost. */}
                <Card className="mb-4" style={{ background: token.surface.raised, borderColor: token.line.default }}>
                  <SectionHeader
                    level={3}
                    title={`Open positions (${formatCount(positions.length) ?? '0'})`}
                    subtitle="What the session holds right now"
                    right={<SimulatedTag />}
                  />
                  <PanelBody
                    state={panelState('positions', positions.length === 0)}
                    {...failureProps('positions')}
                    onRetry={() => runRead('positions', sessionId)}
                    emptyText="This session holds no open position."
                  >
                    <DataTable
                      caption="Simulated open positions"
                      stacked={stackedTables}
                      rows={positions}
                      rowKey={(row) => row.id}
                      columns={positionColumns}
                    />
                    {/* fontSize: 9 → --text-body (sentence). "no price is carried forward and none
                        is synthesised" is one of the three statements
                        `production-launch-hardening` required this page to make about its own
                        honesty. It grows; it is not shortened. */}
                    <div style={{ color: token.content.muted, fontSize: token.text.body, marginTop: 6 }}>
                      “{NOT_REPORTED}” means no price has arrived for it yet. An old or estimated price is never
                      shown in its place.
                    </div>
                  </PanelBody>
                </Card>

                {/* ── open orders ────────────────────────────────────────────────── */}
                <Card className="mb-4" style={{ background: token.surface.raised, borderColor: token.line.default }}>
                  <SectionHeader
                    level={3}
                    title={`Open orders (${formatCount(openOrders.length) ?? '0'})`}
                    subtitle={`Waiting to fill — ${formatCount(allOrders.length) ?? '0'} order(s) placed in this session`}
                    right={<SimulatedTag />}
                  />
                  <PanelBody
                    state={panelState('orders', openOrders.length === 0)}
                    {...failureProps('orders')}
                    onRetry={() => runRead('orders', sessionId)}
                    emptyText={allOrders.length === 0 ? 'This session has placed no order.' : 'Every order this session placed has reached a terminal state.'}
                  >
                    <DataTable
                      caption="Simulated open orders"
                      stacked={stackedTables}
                      rows={openOrders}
                      rowKey={(row) => row.id}
                      columns={orderColumns}
                    />
                    {/* fontSize: 9 → --text-body (sentence). It ends in a full stop and it is the
                        page's one statement that no fee on this table is a float. */}
                    <div style={{ color: token.content.muted, fontSize: token.text.body, marginTop: 6 }}>
                      Fees are shown exactly as recorded, with no rounding.
                    </div>
                  </PanelBody>
                </Card>

                {/* ── completed trades ───────────────────────────────────────────── */}
                <Card className="mb-4" style={{ background: token.surface.raised, borderColor: token.line.default }}>
                  <SectionHeader
                    level={3}
                    title={`Completed trades (${formatCount(trades.length) ?? '0'})`}
                    subtitle="Trades that opened and closed — the win rate counts these"
                    right={<SimulatedTag />}
                  />
                  <PanelBody
                    state={panelState('trades', trades.length === 0)}
                    {...failureProps('trades')}
                    onRetry={() => runRead('trades', sessionId)}
                    emptyText="No position has reached size zero in this session yet."
                  >
                    <DataTable
                      caption="Simulated completed trades"
                      stacked={stackedTables}
                      rows={trades}
                      rowKey={(row) => row.id}
                      columns={tradeColumns}
                    />
                  </PanelBody>
                </Card>
              </>
            ),
          },
          {
            id: 'charts',
            label: 'Charts',
            content: (
              <>
                {/* ── PnL and drawdown ───────────────────────────────────────────── */}
                <div
                  data-responsive-grid="pnl-drawdown"
        data-single-column={String(singleColumn)}
        style={{ display: 'grid', gridTemplateColumns: gridColumns(320), gap: token.space['3'], marginBottom: token.space['3'], minWidth: 0 }}
      >
        {/* `minWidth: 0` on a card that holds a chart is not decoration: a grid item's default
            `min-width: auto` floors the track at the item's min-content width, and a chart inside
            it would then keep the track — and the page — wider than the viewport. */}
        <Card style={{ background: token.surface.raised, borderColor: token.line.default, minWidth: 0 }}>
          <SectionHeader level={3} title="Profit and loss" subtitle="Profit and loss through the session" right={<SimulatedTag />} />
          <PanelBody
            state={panelState('events', pnlChart.length === 0)}
            {...failureProps('events')}
            onRetry={() => runRead('events', sessionId)}
            emptyText="No profit-and-loss event has been recorded for this session yet."
          >
            <ResponsiveContainer width="100%" height={chartHeight}>
              <ComposedChart data={pnlChart}>
                <CartesianGrid strokeDasharray="3 3" stroke={token.line.default} vertical={false} />
                {/* fontSize={9} ×2 → --text-micro (chart tick, Q2) — see {@link CHART_TICK_FONT_SIZE}. */}
                <XAxis dataKey="label" stroke={token.content.muted} fontSize={CHART_TICK_FONT_SIZE} tickLine={false} minTickGap={chartAxis.tickGap} />
                <YAxis stroke={token.content.muted} fontSize={CHART_TICK_FONT_SIZE} tickLine={false} domain={['auto', 'auto']} width={chartAxis.axisWidth} />
                <Tooltip
                  content={
                    <ChartTooltip
                      rows={[
                        { key: 'label', label: 'At' },
                        { key: 'realizedText', label: 'Realized', render: (v) => formatMoneyDecimal(v, sessionCurrency) },
                        { key: 'unrealizedText', label: 'Unrealized', render: (v) => formatMoneyDecimal(v, sessionCurrency) },
                        { key: 'totalText', label: 'Total', render: (v) => formatMoneyDecimal(v, sessionCurrency) },
                        { key: 'stale', label: 'Stale', render: (v) => String(Boolean(v)) },
                      ]}
                    />
                  }
                />
                <Line dataKey="realized" name="Realized" stroke={token.brand.base} strokeWidth={2} dot={false} connectNulls={false} />
                <Line dataKey="unrealized" name="Unrealized" stroke={token.status.neutral.fg} strokeWidth={2} strokeDasharray="5 3" dot={false} connectNulls={false} />
                <Line dataKey="total" name="Total" stroke={statusToken('profit').fg} strokeWidth={2} strokeDasharray="1 3" dot={false} connectNulls={false} />
              </ComposedChart>
            </ResponsiveContainer>
            {/* fontSize: 9 → --text-body (sentence). This is the page's non-colour key: it is what
                makes the three series distinguishable to a reader who cannot separate them by hue,
                so rendering it below the floor removed the accommodation it describes. */}
            <div style={{ color: token.content.muted, fontSize: token.text.body, marginTop: 6 }}>
              Realized is solid, unrealized is long-dashed and total is dotted, so the three series
              are distinguishable without relying on colour. An unrealized or total figure that had
              no current price behind it leaves a gap rather than being drawn as zero.
            </div>
          </PanelBody>
        </Card>

        <Card style={{ background: token.surface.raised, borderColor: token.line.default, minWidth: 0 }}>
          <SectionHeader level={3} title="Drawdown" subtitle="How far the account fell from its high point" right={<SimulatedTag />} />
          <PanelBody
            state={panelState('events', drawdownChart.length === 0)}
            {...failureProps('events')}
            onRetry={() => runRead('events', sessionId)}
            emptyText="No drawdown event has been recorded for this session yet."
          >
            <ResponsiveContainer width="100%" height={chartHeight}>
              <AreaChart data={drawdownChart}>
                <defs>
                  <linearGradient id="paperDrawdownFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={statusToken('loss').fg} stopOpacity={0.28} />
                    <stop offset="95%" stopColor={statusToken('loss').fg} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={token.line.default} vertical={false} />
                {/* fontSize={9} ×2 → --text-micro (chart tick, Q2) — see {@link CHART_TICK_FONT_SIZE}. */}
                <XAxis dataKey="label" stroke={token.content.muted} fontSize={CHART_TICK_FONT_SIZE} tickLine={false} minTickGap={chartAxis.tickGap} />
                <YAxis stroke={token.content.muted} fontSize={CHART_TICK_FONT_SIZE} tickLine={false} domain={['auto', 'auto']} width={chartAxis.axisWidth} />
                <Tooltip
                  content={
                    <ChartTooltip
                      rows={[
                        { key: 'label', label: 'At' },
                        { key: 'amountText', label: 'Max drawdown', render: (v) => formatMoneyDecimal(v, sessionCurrency) },
                        { key: 'fractionText', label: 'Of peak', render: (v) => formatFractionAsPercent(v) },
                        { key: 'peakText', label: 'Peak equity', render: (v) => formatMoneyDecimal(v, sessionCurrency) },
                        { key: 'snapshotCount', label: 'Snapshots', render: (v) => formatCount(v) },
                      ]}
                    />
                  }
                />
                <Area dataKey="amount" stroke={statusToken('loss').fg} strokeWidth={2} fill="url(#paperDrawdownFill)" dot={false} connectNulls={false} />
              </AreaChart>
            </ResponsiveContainer>
          </PanelBody>
        </Card>
      </div>

      {/* ── price series with trade markers ────────────────────────────── */}
      <Card className="mb-4" style={{ background: token.surface.raised, borderColor: token.line.default }}>
        <SectionHeader
          level={3}
          title="Price series and trade markers"
          subtitle="Price candles, with your simulated buys and sells marked"
          right={<SimulatedTag />}
        />
        <PanelBody
          state={panelState('events', priceChart.length === 0)}
          {...failureProps('events')}
          onRetry={() => runRead('events', sessionId)}
          emptyText="No validated candle has been recorded for this session yet."
        >
          <ResponsiveContainer width="100%" height={chartHeight + 40}>
            <ComposedChart data={priceChart}>
              <CartesianGrid strokeDasharray="3 3" stroke={token.line.default} vertical={false} />
              {/* fontSize={9} ×2 → --text-micro (chart tick, Q2) — see {@link CHART_TICK_FONT_SIZE}. */}
              <XAxis dataKey="label" stroke={token.content.muted} fontSize={CHART_TICK_FONT_SIZE} tickLine={false} minTickGap={chartAxis.tickGap} />
              <YAxis stroke={token.content.muted} fontSize={CHART_TICK_FONT_SIZE} tickLine={false} domain={['auto', 'auto']} width={chartAxis.axisWidth} />
              <Tooltip
                content={
                  <ChartTooltip
                    rows={[
                      { key: 'at', label: 'Candle', render: (v) => formatInstant(v) },
                      { key: 'closeText', label: 'Close', render: (v) => formatPrice(v) },
                      { key: 'latencyMs', label: 'Latency', render: (v) => formatLatency(v) },
                      { key: 'feedState', label: 'Feed state' },
                      { key: 'buyFillText', label: 'Buy fill', render: (v) => formatPrice(v) },
                      { key: 'sellFillText', label: 'Sell fill', render: (v) => formatPrice(v) },
                    ]}
                  />
                }
              />
              <Line dataKey="close" name="Close" stroke={token.brand.base} strokeWidth={2} dot={false} connectNulls={false} />
              <Scatter dataKey="buyFill" name="Buy fill" fill={statusToken('buy').fg} shape="triangle" />
              <Scatter dataKey="sellFill" name="Sell fill" fill={statusToken('sell').fg} shape="diamond" />
            </ComposedChart>
          </ResponsiveContainer>
          {/* §2.4's one-declaration-three-roles case, and the reason the ratchet counts occurrences
              rather than elements. This row carried ONE `fontSize: 9` over three children with two
              different roles: two chart legend labels and one sentence about where fill markers are
              placed. Q4 sends the labels to `--text-micro` and Q1 sends the sentence to
              `--text-body`, so:

                fontSize: 9 → REMOVED from the container (no single step is right for all three)
                fontSize: 9 → --text-micro (label)    on the two legend spans
                fontSize: 9 → --text-body (sentence)  on the third

              The row already wraps (`flexWrap: 'wrap'`), so §2.5's first yield absorbs the
              sentence's growth and the legend keeps its 14px gap. */}
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 6, color: token.content.muted }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: token.text.micro }}>
              <ArrowUpRight size={11} aria-hidden="true" style={{ color: statusToken('buy').fg }} /> Buy fill — triangle
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: token.text.micro }}>
              <ArrowDownRight size={11} aria-hidden="true" style={{ color: statusToken('sell').fg }} /> Sell fill — diamond
            </span>
            <span style={{ fontSize: token.text.body }}>
              {formatCount(derived.fills.length) ?? '0'} fill marker(s) placed on the last candle at or
              before each fill.
            </span>
          </div>
        </PanelBody>
      </Card>

              </>
            ),
          },
          {
            id: 'activity',
            label: 'Activity',
            content: (
              <>
                {/* ── market data and feed health ─────────────────────────────────────
                     Moved here from the Overview status strip. Both panels are verbatim:
                     same labels, same reads, same `PanelBody` states, same `Simulated` tag,
                     same shape the test suite walks. They sit above the event stream because
                     they answer the question that comes first — whether data is arriving at
                     all — and the stream below is what arrived. */}
                <Card className="mb-4" style={{ background: token.surface.raised, borderColor: token.line.default }}>
                  <SectionHeader
                    level={3}
                    title="Market data and feed health"
                    subtitle="Where prices come from and whether they are arriving on time"
                    right={<SimulatedTag />}
                  />
                  <div
                    data-responsive-grid="feed-telemetry"
                    data-single-column={String(singleColumn)}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: gridColumns(230),
                      gap: token.space['3'],
                      minWidth: 0,
                    }}
                  >
        <div style={panelStyle}>
          <span style={labelStyle}>Market-data status</span>
          {/* The feed's own record, which stays readable when the feed is disconnected: this panel
              is where a reader finds OUT that it is. It renders the recorded `feed_state`
              verbatim, so it never needs a `feed-disconnected` state of its own. */}
          <PanelBody state={panelState('session', !session)} {...failureProps('session')} onRetry={() => runRead('session', sessionId)} emptyText="No session selected.">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <StatusPill
                  tone={feedCopy?.tone ?? 'muted'}
                  Icon={feedTradeable ? Wifi : WifiOff}
                  label={feedCopy?.label ?? (feedState || NOT_REPORTED)}
                  title={feedCopy?.note}
                />
                <StatusPill tone="muted" Icon={Radio} label={`Transport ${session?.feed_transport ?? 'not reported'}`} />
              </div>
              <div style={{ color: token.content.muted, fontSize: token.text.body }}>
                {/* fontSize: 9 → --text-body (sentence). `feedCopy.note` is the feed state
                    explained in words, and the fallback is a full sentence about a state the
                    platform does not recognise being shown verbatim. */}
                {feedCopy?.note ?? 'This feed state is not one of the five the platform records; it is shown verbatim.'}
              </div>
              <div style={{ color: token.content.secondary, fontSize: token.text.body }}>
                {/* fontSize: 9 → --text-body (sentence). §2.6 groups this with the panel's notes
                    rather than with its labels: it is a prose line naming where the market data
                    came from, and it reads on the same line as the feed note above it. */}
                Source: <span style={{ color: token.content.primary }}>{session?.market_data_source ?? NOT_REPORTED}</span>
              </div>
              <SimulatedTag />
            </div>
          </PanelBody>
        </div>

        <div style={panelStyle}>
          <span style={labelStyle}>Feed latency &amp; health</span>
          <PanelBody
            state={liveFigureState(!latestTick)}
            {...(reads.session.status === 'error' ? failureProps('session') : failureProps('events'))}
            onRetry={() => refreshSession(sessionId, ['session', 'events'])}
            feedState={feedState || null}
            feedNote={feedCopy?.note ?? null}
            lastPriceAt={latestTick?.at ?? lastPriceAt}
            emptyText="No market event has been recorded for this session yet."
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  color: token.content.primary,
                  fontWeight: 900,
                  // fontSize: 16 → --text-section (value, panel-level). Q7, and the ONE call site
                  // §2.2 records as undefined under nearest-step: 16 is equidistant from `title`
                  // (14) and `section` (18). The tie resolves UP, because Requirement 2.2 sets a
                  // floor and no ceiling and Requirement 2.5 already decided that the layout yields.
                  fontSize: token.text.section,
                }}
              >
                {formatLatency(latestTick?.latencyMs) ?? NOT_REPORTED}
              </div>
              {/* fontSize: 9 → --text-body (sentence). §2.6 names this pair — this line and
                  `labelStyle` — as the case that proves the mapping is keyed on role rather than on
                  the number: both were 9px, and they resolve three steps apart. This is a
                  two-clause explanation of a safety-relevant behaviour that
                  `production-launch-hardening` required the page to state, and it was rendered 31%
                  below the legibility floor. Word for word, at +44%. */}
              <div style={{ color: token.content.muted, fontSize: token.text.body }}>
                Delivery latency of the last validated candle. A negative value means the clocks
                disagree and is shown as recorded; an unmeasured one reads “{NOT_REPORTED}” rather
                than zero.
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <StatusPill
                  tone={feedTradeable ? 'good' : 'warn'}
                  Icon={feedTradeable ? CheckCircle2 : AlertTriangle}
                  label={feedTradeable ? 'Execution admitted' : 'Execution not admitted'}
                />
                {reads.events.data?.history_incomplete === true ? (
                  <StatusPill tone="bad" Icon={AlertTriangle} label="Event history incomplete" />
                ) : null}
                {reads.events.data?.truncated === true ? (
                  <StatusPill tone="warn" Icon={AlertTriangle} label="Replay truncated" />
                ) : null}
              </div>
              <SimulatedTag />
            </div>
          </PanelBody>
        </div>
                  </div>
                </Card>

                {/* ── the live stream, its reconnection, and the bounds on what it retains ────────── */}
                <Card className="mb-4" style={{ background: token.surface.raised, borderColor: channelRefusal ? `${statusToken('loss').fg}66` : token.line.default }}>
                  <SectionHeader
                    level={3}
                    title="Live event stream"
                    subtitle="Live updates for this session"
                    right={<SimulatedTag />}
                  />
                  <PanelBody
                    state={liveStreamState}
                    message={
                      channelRefusal
                        ? channelRefusal.reason
                          || 'The server refused this session\u2019s live channel. Its own code is shown below.'
                        : gapCloseError?.message
                    }
                    code={channelRefusal ? channelRefusal.code || null : gapCloseError?.failure?.code ?? null}
                    onRetry={() => closeGap('manual')}
                    retryLabel="Replay from the last applied sequence"
                    idleText="No session is selected, so no channel is subscribed and no timer is running."
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        {reconnecting ? (
                          <span
                            role="status"
                            aria-live="polite"
                            data-testid="paper-stream-reconnecting"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              // fontSize: 10 → --text-micro (chip), as on the page-header indicator above and
                              // for the same reason. The two say the same word and now read from one step.
                              fontSize: token.text.micro,
                              fontFamily: 'monospace',
                              fontWeight: 800,
                              letterSpacing: 0.6,
                              textTransform: 'uppercase',
                              color: statusToken('warning').fg,
                              border: `1px solid ${statusToken('warning').fg}55`,
                              borderRadius: token.radius.sm,
                              padding: '2px 7px',
                            }}
                          >
                            {/* Same colour restatement as the page-header reconnecting pill above. */}
                            <span style={{ color: token.brand.base, display: 'inline-flex' }}>
                              <Spinner size={11} />
                            </span>
                            Reconnecting…
                          </span>
                        ) : (
                          <StatusPill
                            tone={socketConnected ? 'good' : 'warn'}
                            Icon={socketConnected ? Wifi : Unplug}
                            label={socketConnected ? 'Receiving updates' : 'Not connected'}
                            title={`Connection: ${socketStatus}`}
                          />
                        )}
                        <StatusPill tone="muted" label={`Updates received ${formatCount(retained.lastSequence) ?? '0'}`} />
                        <StatusPill tone="muted" label={`Caught up after a drop ${formatCount(gapCloseCount) ?? '0'}`} />
                        {retained.duplicatesDiscarded > 0 ? (
                          <StatusPill
                            tone="muted"
                            label={`Repeats skipped ${formatCount(retained.duplicatesDiscarded)}`}
                            title="Updates that had already been applied. Requirement 19.8."
                          />
                        ) : null}
                      </div>

                      {/* fontSize: 9 → --text-body (sentence). Three sentences on what a reconnect re-reads,
                          what it discards and how often the safety poll runs while the socket is down — the
                          explanation of why nothing here is presented as current when it is not. */}
                      <div style={{ color: token.content.muted, fontSize: token.text.body }}>
                        If the connection drops, missed updates are fetched again when it returns, without
                        duplicates. Until then the figures refresh every{' '}
                        {formatCount(SAFETY_POLL_INTERVAL_MS / 1000)} seconds.
                      </div>
                    </div>
                  </PanelBody>

                  {/* Requirement 27.5's bounds, disclosed rather than left as an invisible policy — a view
                      that silently drops the oldest half of its history is telling the reader something.

                      Outside `PanelBody` on purpose: this is a statement about THIS PAGE'S memory, not a
                      read of the server's, so it stays true and stays visible while the socket is refused,
                      reconnecting or down. */}
                  <div
                    data-testid="paper-retention"
                    data-retained-events={retained.events.length}
                    data-retained-ticks={retained.ticks.length}
                    data-retained-event-cap={MAX_RETAINED_EVENTS}
                    data-retained-tick-cap={MAX_RETAINED_TICKS}
                    data-chart-point-cap={MAX_CHART_POINTS_PER_SERIES}
                    data-price-chart-points={priceChart.length}
                    data-pnl-chart-points={pnlChart.length}
                    data-drawdown-chart-points={drawdownChart.length}
                    data-equity-chart-points={equityPoints.length}
                    data-events-discarded={retained.eventsDiscarded}
                    data-ticks-discarded={retained.ticksDiscarded}
                    style={{
                      color: token.content.secondary,
                      // fontSize: 10 → --text-body (sentence). Requirement 27.5's bounds, disclosed in prose
                      // rather than left as an invisible policy. A disclosure a retail reader cannot read has
                      // not disclosed anything, so it takes the default step.
                      fontSize: token.text.body,
                      fontFamily: 'monospace',
                      lineHeight: 1.6,
                      marginTop: token.space['3'],
                      borderTop: `1px solid ${token.line.default}`,
                      paddingTop: token.space['3'],
                    }}
                  >
                    Keeping the latest{' '}
                    <span style={{ color: token.content.primary }}>
                      {formatCount(retained.events.length)} / {formatCount(MAX_RETAINED_EVENTS)} events
                    </span>
                    ,{' '}
                    <span style={{ color: token.content.primary }}>
                      {formatCount(retained.ticks.length)} / {formatCount(MAX_RETAINED_TICKS)} ticks
                    </span>
                    , and up to <span style={{ color: token.content.primary }}>{formatCount(MAX_CHART_POINTS_PER_SERIES)}</span>{' '}
                    points per chart. The oldest are discarded first.
                    {retained.eventsDiscarded > 0 || retained.ticksDiscarded > 0
                      ? ` ${formatCount(retained.eventsDiscarded)} event(s) and ${formatCount(retained.ticksDiscarded)} tick(s) have been discarded by that bound — they remain readable from the session's event log.`
                      : ''}
                  </div>
                </Card>

                {/* ── signal stream and execution events ─────────────────────────── */}
                <div
                  data-responsive-grid="streams"
                  data-single-column={String(singleColumn)}
                  style={{ display: 'grid', gridTemplateColumns: gridColumns(320), gap: token.space['3'], minWidth: 0 }}
                >
                  <Card style={{ background: token.surface.raised, borderColor: token.line.default, minWidth: 0 }}>
                    <SectionHeader
                      level={3}
                      title={`Signal stream (${formatCount(derived.signals.length) ?? '0'})`}
                      subtitle="Buy and sell decisions your strategy made"
                      right={<SimulatedTag />}
                    />
                    <PanelBody
                      state={panelState('events', derived.signals.length === 0)}
                      {...failureProps('events')}
                      onRetry={() => runRead('events', sessionId)}
                      emptyText="This session has generated no signal yet."
                    >
                      <DataTable
                        caption="Simulated signal stream"
                        stacked={stackedTables}
                        rows={signalRows}
                        rowKey={(signal) => signal.eventId ?? `${signal.sequence}`}
                        columns={signalColumns}
                      />
                      {/* fontSize: 9 → --text-body (sentence). The zero-versus-unavailable statement for this
                          table, which §6 is written about: an absent price reads as absent, never as 0.0. */}
                      <div style={{ color: token.content.muted, fontSize: token.text.body, marginTop: 6 }}>
                        A signal recorded without a validated price shows “{NOT_REPORTED}” for its price
                        rather than a zero.
                      </div>
                    </PanelBody>
                  </Card>

                  <Card style={{ background: token.surface.raised, borderColor: token.line.default, minWidth: 0 }}>
                    <SectionHeader
                      level={3}
                      title={`Execution events (${formatCount(derived.executions.length) ?? '0'})`}
                      subtitle="Order and session updates, newest first"
                      right={<SimulatedTag />}
                    />
                    <PanelBody
                      state={panelState('events', derived.executions.length === 0)}
                      {...failureProps('events')}
                      onRetry={() => runRead('events', sessionId)}
                      emptyText="No execution event has been recorded for this session yet."
                    >
                      <DataTable
                        caption="Simulated execution events"
                        stacked={stackedTables}
                        rows={executionRows}
                        rowKey={(event) => event.eventId ?? `${event.sequence}-${event.type}`}
                        columns={executionColumns}
                      />
                      {derived.errors.length ? (
                        <div
                          role="alert"
                          style={{
                            marginTop: 8,
                            color: statusToken('loss').fg,
                            // fontSize: 10 → --text-body (sentence). The page's only `role="alert"`: it counts
                            // the error frames recorded on the session and prints the most recent code and
                            // message. An alert a reader has to squint at is an alert that does not arrive.
                            fontSize: token.text.body,
                          }}
                        >
                          {formatCount(derived.errors.length)} error frame(s) recorded on this session. The most
                          recent: {derived.errors[derived.errors.length - 1].code ?? NOT_REPORTED} —{' '}
                          {derived.errors[derived.errors.length - 1].message ?? NOT_REPORTED}
                        </div>
                      ) : null}
                    </PanelBody>
                  </Card>
                </div>
              </>
            ),
          },
        ]}
      />
    </div>
  );
}
