/**
 * ═══════════════════════════════════════════════════════════════════════════
 * pages/Dashboard — the command center (`/app/dashboard`)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * vyomquant-ui-redesign task 19.1: the single read, the one failure state, tier 1 (part A)
 * and tier 2 (part B). design.md §7.1, §11.1. Requirements 3.1, 3.2, 3.4, 3.5, 3.6, 14.5.
 *
 * ONE READ, ONE FAILURE STATE
 * ---------------------------
 * `GET /api/dashboard` is a single aggregated read that 503s as a whole, so there is one
 * failure and the page renders ONE page-level `ds/ErrorState` with retry (§7.1,
 * Requirement 3.6). Per-panel error states would imply independent reads that do not
 * exist, and a per-panel fallback to a cached value is the previously-cached-as-live
 * rendering Requirement 14.5 forbids. Three things make that structural rather than
 * remembered:
 *
 *   1. `usePanelState` drops `data` on failure — see its docblock's three inversions of
 *      `usePolling`, which keeps the last payload and merely sets `error`. That is also
 *      why this page does not use `usePolling`: it lists `data` in its `fetch` dependency
 *      array, so its interval is torn down and re-created on every tick (§1.12).
 *   2. The projection effect below clears every derived view model when `data` is `null`,
 *      so no zone holds a value from a read that has since failed.
 *   3. The failure branch renders the error state INSTEAD of the body, so no zone, table
 *      or figure exists in the DOM at all while the read is broken.
 *
 * The period control belongs to the read, not to the chart. It sits in `PageHeader` beside
 * the environment switch because `equity_days` is a parameter of the one read: the
 * in-panel timeframe selector this replaces issued a SECOND `getDashboard` call and wrote
 * the equity series from it, which is two reads and two failure surfaces for one figure.
 *
 * TIER 1 — ONE CONTAINER, FOUR FIGURES
 * ------------------------------------
 * `design/pageHierarchy.js` declares which figure belongs to which tier and
 * `design/pageFields.js` declares where each one's value comes from and what a trader
 * reads when there is none. Neither is restated here: the row is rendered by walking the
 * declared tier-1 list, so a fifth figure cannot appear without being declared, and
 * `Metric tier={1}` appears nowhere else on the page. That is how Requirement 3.4 — one
 * row of equally-weighted figures, not two — is satisfied structurally (§7.1). The
 * container carries `data-page` + `data-page-tier` so the claim is decidable from the
 * rendered DOM (Property 4, task 19.5).
 *
 * §7.1 has no tier 3, and one is not invented here to fill the shape.
 *
 * TIER 2 — FIVE REGIONS, ONE CONTAINER, EVERY FIGURE DECLARED
 * ----------------------------------------------------------
 * Active strategies, open positions (top five and a link to the rest), system & exchange
 * health, recent signals, recent orders, and the equity curve — §7.1's tier 2, in one
 * `data-page-tier="2"` container that follows tier 1 in document order. Each declared
 * field carries `data-region` spelled as its `pageFields` key, so "the declared element
 * rendered, and it rendered below tier 1" is decidable from the DOM rather than from the
 * JSX (Property 4, task 19.5).
 *
 * Every zone is a `ds/Panel` driven by the ONE read's state, so a zone with nothing in it
 * is `empty` — an `ds/EmptyState` that says what is missing, why it matters and what to do
 * (Requirement 14.1) — and never a table with no rows or a figure reading `0`. None of them
 * is ever `error`: a per-zone error would imply a per-zone read (see above).
 *
 * BC-2 — `degraded` IS WHAT SEPARATES "NO POSITIONS" FROM "COULD NOT READ THEM"
 * ---------------------------------------------------------------------------
 * `positions: []` is what the server answers for an account holding nothing AND for a
 * positions read that failed, and the top-level `degraded` marker is the only thing that
 * tells the two apart (`pageFields`' `openPositions` / `positionsDegraded` notes,
 * Requirement 14.5). Both arms are rendered, and the marker is consulted BEFORE the list:
 *
 *   * `degraded === null` — every read behind the response succeeded. That is a HEALTHY
 *     reading, not an absent value, so it renders no not-available marker at all: `[]`
 *     means the account holds no open positions and the panel is `empty`.
 *   * `degraded.positions === "unreadable"` — the server's own `reason`, verbatim, in a
 *     `ds/Alert` above the panel, and the panel itself in `error` so no table exists in the
 *     DOM. An empty table here would state that the account holds nothing.
 *
 * `risk.open_positions_count` is BC-2's other channel and is `null` — never `0` — when the
 * positions could not be counted, because zero is the safest-looking figure a broken
 * positions read could publish. It is read from the server rather than from
 * `positions.length` so the figure on screen is the one the server computed, and because
 * only the reported field makes the `null` case reachable at all.
 *
 * ALL FOUR PER-VENUE FIELDS ARE REAL MEASUREMENTS NOW, AND ARE PRESENTED AS SUCH
 * -------------------------------------------------------------------------------
 * `exchange.exchanges[]` is `{exchange_id, status, latency_ms, last_sync}` built from the
 * caller's `exchange_keys` rows. `status` and `latency_ms` used to be a fixed `"connected"`
 * and a fixed `35` from no measurement at all; `dashboard_aggregation_service.get_exchange_data`
 * now derives both from a real per-venue Redis probe (`venue_status`, `measured_latency_ms`),
 * so they are passed to `ds/ExchangeStatus` as `connectionState` and `latencyMs` like any other
 * reading. A venue nobody has probed yet still reports honestly: `status` reads `"unknown"`
 * (never fabricated as `"connected"`) and `latency_ms` is `null`, which renders the
 * not-available marker with `ds/ExchangeStatus`'s own reason rather than `0 ms`. The
 * account-level `health.exchange_api_latency_ms` is a separate, independently-measured figure
 * and continues to render as its own `ds/Metric`.
 *
 * TICK ISOLATION — SUBSCRIBE LOW, NOT HIGH (task 19.3, §13.1, §13.2b, Requirements 2.6, 7.5)
 * ------------------------------------------------------------------------------------------
 * Until this task the page held SEVEN `wsClient` subscriptions in one page-root effect, each
 * writing page-level state, so one frame on any of them re-rendered the whole tree — four
 * tier-1 `ds/Metric`s, three `ds/DataTable`s and a recharts surface — to move one text node.
 * §13.2's fix is not a store. It is that the subscription belongs to the leaf that renders
 * the value, and the page root keeps only the STRUCTURAL data: which positions, strategies
 * and venues exist, which is a REST read's answer and not a tick's.
 *
 * The three leaves are declared together above the tier-2 projections, under TICK ISOLATION,
 * with the reasoning for each: `LivePositionPnl` on `pnl` filtered to its row's symbol,
 * `LiveStrategyState` on `STRATEGY_STATUS` filtered to its strategy id, `LiveVenueHealth` on
 * `exchange_health` filtered to its `exchange_id`. All three are `memo` with primitive props
 * only, and all three subscribe through `useLiveChannel`, which holds one
 * `wsClient.subscribe` per channel and compares the selected slice with `Object.is` before
 * enqueuing anything — so a frame for one symbol does not schedule a render for another.
 *
 * FOUR THINGS STAY AT THE PAGE ROOT, AND NONE OF THEM IS A TICK
 * ------------------------------------------------------------
 *   * `wsClient.onOpen` → `refetch`. Re-issuing the ONE read is the page's own business, and
 *     `usePanelState`'s `refetch` identity survives every payload, so this establishes the
 *     effect once (§1.12).
 *   * `wsClient.onStatusChange` → `wsStatus`. Not a channel and not per-row: it is one fact
 *     about THIS browser's socket, reported once in the health panel. It also cannot become
 *     `useConnectionStatus()` here without changing what the panel reports before the first
 *     transition, which is not this task's to change.
 *   * The two `risk.kill_switch_*` handlers. They write `riskState`, which the alert strip,
 *     the halt/resume trigger and the confirmation's review grid all read, so it is
 *     page-level by construction — and Requirement 19.1 freezes both handlers where they
 *     are. They fire on a risk transition, not on a price.
 *
 * A `notification` handler stood beside them and was DELETED rather than moved: its only
 * effect was `criticalAlerts`, which nothing has read since task 19.2a derived the strip
 * from `alertCondition`. See `setCriticalAlerts`'s declaration for the long form, including
 * why nothing reaches the trader less for it.
 *
 * `usePolling` is not on this page and has not been since task 19.1a — see ONE READ above.
 *
 * THE EQUITY CURVE IS THE ONE LAZY IMPORT, AND IT DOES NOT TICK
 * -----------------------------------------------------------
 * `ds/Chart` is imported with `lazy(() => import(...))` rather than by path, for the reason
 * its own docblock gives: it is the only module in `src/` that may import recharts, and a
 * static import ANYWHERE in the entry graph hoists `vendor-recharts` into it whatever the
 * chunk config says. This page held that import until now, so `Chart.test.jsx`'s pinned
 * importer list comes down by one with this change.
 *
 * The series is projected from `equity_curve` in the one place the payload is read, and no
 * WebSocket handler writes it. A recharts re-render is the most expensive thing on this
 * page and no requirement asks for a tick-live equity curve (§7.1, task 19.3).
 *
 * WHAT TIER 2 NO LONGER RENDERS, AND WHY
 * --------------------------------------
 *   * The Risk & Safety Matrix. Its three rows were a daily-loss bar defaulting to
 *     `$0.00 / $500.00` for an account nothing had been read for, an "Open Position
 *     Capacity" reading `positions.length / (max_positions || 10)`, and a second copy of
 *     the kill-switch state. None of the three is a §7.1 field, the first two stated limits
 *     the server never reported, and the third is already reported by the control itself.
 *     `/app/risk` owns those figures and the page links to it. No risk-control LOGIC is
 *     touched — see below.
 *   * The Operational Insights list. `recent_activity.insights` has no `pageFields` entry
 *     and no §7.1 row; the two of its three items that the service hardcodes ("Risk Circuit
 *     Breakers active", "n active strategy execution bot(s) running") are prose, not
 *     readings. Part A left its warning-and-worse subset feeding the alert banner; task
 *     19.2a took that away too, because the field is not one of the strip's three declared
 *     inputs — see THE REQUIREMENT 3.3 ALERT STRIP below.
 *   * The per-strategy Pause / Run button. It called no API: it rewrote local state, so the
 *     row said "paused" while the worker kept trading (Requirement 19.4's dead control, and
 *     the most dangerous kind). Deployment control belongs to `/app/strategies`, which the
 *     panel links to.
 *
 * THE REQUIREMENT 3.3 ALERT STRIP — DERIVED, ABOVE TIER 1 (task 19.2 part A)
 * -------------------------------------------------------------------------
 * `design/alertCondition.js` computes the condition from the three field sets `pageFields`
 * declares — `exchange.exchanges[].status`, `strategies.items[].status`,
 * `executions[].status` — and this page renders the result through `ds/Alert`, above tier 1
 * and outside both tier containers. Its three outcomes each have exactly one rendering, and
 * the third of them is the reason the module returns a record rather than a boolean: states
 * read with none firing is silence, while NOTHING readable at all is the declared
 * `absence: UNMEASURABLE` reason said out loud. Neither is an all-clear. The long form is at
 * THE REQUIREMENT 3.3 ALERT STRIP below, beside the strip's own constants.
 *
 * THE KILL SWITCH — PRESENTATION ONLY (task 19.2 part B, §8.4, Requirement 19.1)
 * -----------------------------------------------------------------------------
 * Requirement 19.1 forbids changing a risk control's logic, so part B changed the surface
 * and nothing behind it. Unchanged, byte for byte: the two `riskApi` calls and their
 * arguments, `handleConfirmKillSwitchAction`'s activate/recover branch with its
 * `res && res.kill_switch_active` / `res && !res.kill_switch_active` checks, its
 * `setRiskState` patches, its `setShowKillSwitchModal(false)` on success, its `catch` and its
 * `finally`; the `killSwitchAction` `"activate"｜"recover"` machine and which trigger sets
 * which; both `risk.kill_switch_*` subscriptions; and how `isKillSwitchActive` and
 * `isCircuitBreakerArmed` are read off `riskState`.
 *
 * What changed is the three surfaces those things drove:
 *
 *   * **The trigger** is a `ds/CommandButton intent="destructive"`, so the halt takes its
 *     hue from the intent rather than from a hand-written `rgba(239,68,68,0.15)` / `#ef4444`
 *     pair, and it gets the focus ring, the keyboard activation and the accessible name that
 *     primitive already owns.
 *   * **The confirmation** is `ds/ConfirmDialog intent="destructive"` — a focus trap, Escape,
 *     `role="dialog"`, initial focus on CANCEL, the single-overlay registry claim and the
 *     viewport clamp, none of which the hand-rolled `position: fixed` div had. The environment
 *     is the dialog's `environment` prop, which renders `ds/TradingEnvironmentBadge
 *     variant="strip"` in the header: the LIVE/PAPER distinction the old modal drew with a
 *     `#10b981`/`#818cf8` ternary on the words `LIVE TRADING (REAL CAPITAL)` and
 *     `PAPER SIMULATION` now differs on all four of §8.2's axes, and the review grid states
 *     `design/semantic.js`'s `ENVIRONMENT[…].long` beside it so the distinction is in prose
 *     too and not only in a hue.
 *   * **The diagnostics popover is gone.** Three of its five rows were tier-2 fields the
 *     System & exchange health panel already reports from the declaration —
 *     `health.exchange_api_latency_ms`, `health.order_state_sync_status` and the venue count —
 *     and reporting them twice is how two readings of one field end up disagreeing. The two
 *     that were only there, the WebSocket stream state and the circuit-breaker reading, moved
 *     into that panel. Two substituted readings went with the popover rather than moving:
 *     `exchange_api_latency_status || "optimal"` and `order_state_sync_status ||
 *     "Synchronized"` each stated a grade the server never sent (Requirement 14.5), and
 *     "Armed / 0 Breaches" reported a breach count no field carries.
 *
 * THE ACKNOWLEDGEMENT IS ON THE HALT AND NOT ON THE RECOVERY
 * ---------------------------------------------------------
 * §8.4's inventory gives "Activate kill switch" an acknowledgement — "**Yes** — halts all
 * trading" — and its preamble spends one on exactly two kinds of action: irreversible ones
 * ("Cancel all orders … it is bulk and irreversible") and real-funds ones (Requirement 8.2's
 * deploy). Recovery is neither. It places no order, moves no funds, and is reversible by the
 * halt itself, which is one control away — the same reversibility test §8.4 uses to refuse an
 * acknowledgement to "Delete / archive strategy" ("No — reversible via archive"). So the
 * gate is asymmetric on purpose: `acknowledgement` is constructed on the `"activate"` arm
 * only, and off it there is no object to hide. Gating the recovery would also put a checkbox
 * between a trader and the restoration of trading, which trains the box to be ticked without
 * being read — the failure mode Requirement 8.2's gate exists to avoid.
 *
 * It IS constructed on both ledgers, and the statement differs between them. §8.4's kill
 * switch row is not tagged Requirement 8.2, so this is not the real-funds acknowledgement
 * that §8.4 makes Live-only: it is the halts-all-trading one, and halting a paper ledger
 * halts all trading in that ledger. The paper statement therefore claims nothing about real
 * funds or connected venues.
 *
 * Two of the four figures are read exactly as the server states them, and the reason is in
 * `pageFields`' notes rather than here: `overview.today_pnl` is `today_realized_pnl +
 * unrealized_pnl` computed server-side and is NOT recomputed from the two parts, and
 * `overview.cumulative_pnl` includes mark-to-market on open positions and is therefore not
 * labelled a realised figure. `risk.current_drawdown_pct_v2` is BC-1's field: `null` —
 * never `0.0` — when the equity series is absent, one point long or has no positive peak,
 * and `null` renders the not-available marker with the declared reason. Its deprecated
 * neighbour `risk.current_drawdown_pct` publishes today's return and is read by nothing.
 *
 * @module pages/Dashboard
 */

import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import {
  Activity, ArrowRight, BarChart2,
  Layers, Plus, RefreshCw, Server, Wallet,
  ShieldAlert, AlertOctagon
} from "lucide-react";
import { dashboardApi } from "../api/modules/dashboard";
import { riskApi } from "../api/modules/risk";
import wsClient from "../websocketClient";
import { Accordion } from "../components/ds/Accordion";
import { Alert } from "../components/ds/Alert";
import { CommandButton } from "../components/ds/CommandButton";
import { ConfirmDialog } from "../components/ds/ConfirmDialog";
import { DataTable } from "../components/ds/DataTable";
import { EmptyState } from "../components/ds/EmptyState";
import { ErrorState } from "../components/ds/ErrorState";
import { ExchangeStatus } from "../components/ds/ExchangeStatus";
import { LoadingState } from "../components/ds/LoadingState";
import { Metric, NotAvailableMarker } from "../components/ds/Metric";
import { PageHeader } from "../components/ds/PageHeader";
import { Panel } from "../components/ds/Panel";
// MOBILE-RO-03. The gate's published decision, read for `viewport` only — this page does
// not re-measure the window. Same import `StrategyBuilder` uses for its review mode.
import { useViewportAccess } from "../components/shell/ResponsiveGate";
import { PnLDisplay } from "../components/ds/PnLDisplay";
import { StatusBadge } from "../components/ds/StatusBadge";
import { StrategyStatus } from "../components/ds/StrategyStatus";
import { armDetail, deriveAlertCondition } from "../design/alertCondition";
import { PAGES, PAGE_FIELDS_BY_PAGE } from "../design/pageFields";
import {
  PAGE_HIERARCHY_BY_PAGE,
  TIER_ATTRIBUTE,
  TIER_PAGE_ATTRIBUTE,
} from "../design/pageHierarchy";
import { fromNullable } from "../design/reported";
import { ENVIRONMENT } from "../design/semantic";
import { useLiveChannel } from "../hooks/useLiveChannel";
import { PANEL_STATES, usePanelState } from "../hooks/usePanelState";
import { REFRESH } from "../hooks/useAutoRefresh";
import { apiErrorMessage } from '../design/apiErrors';

/**
 * `ds/Chart`, lazily — the one primitive on this page not imported by path.
 *
 * See the module docblock and `Chart.jsx`'s: it is the only module in `src/` that may
 * import recharts, it is deliberately absent from `ds/index.js`, and a static import here
 * would hoist `vendor-recharts` into this route's chunk graph. `lazy()` needs a module
 * whose `default` is the component, which `Chart.jsx` provides for exactly this call site.
 */
const Chart = lazy(() => import("../components/ds/Chart"));

// Safe float conversion helper
export function floatVal(v) {
  const num = parseFloat(v);
  if (isNaN(num) || !isFinite(num)) return 0.00;
  return num;
}

// Compute Liquidation Distance % for derivatives
export function computeLiquidationDistance(markPrice, liqPrice, side, marketType) {
  if (marketType === "spot" || liqPrice == null || liqPrice <= 0 || markPrice <= 0) {
    return null;
  }
  if (side === "long") {
    return ((markPrice - liqPrice) / markPrice) * 100;
  } else {
    return ((liqPrice - markPrice) / markPrice) * 100;
  }
}

/* ══════════════════════════════════════════════════════════════════════════
 * THE DECLARATION — read, never restated
 * ══════════════════════════════════════════════════════════════════════════ */

const DASHBOARD_FIELDS = PAGE_FIELDS_BY_PAGE[PAGES.DASHBOARD] ?? [];

/** §7.1's tiers. There are two of them; the layout has no tier 3 and none is invented. */
const TIERS = PAGE_HIERARCHY_BY_PAGE[PAGES.DASHBOARD]?.tiers ?? [];

/** §7.1's tier 1, in declaration order: portfolio value, today's P&L, total P&L, drawdown. */
const TIER_ONE = TIERS.filter((entry) => entry.tier === 1);

/** One field's declaration. */
const fieldEntry = (field) => DASHBOARD_FIELDS.find((entry) => entry.field === field) ?? null;

/**
 * How each tier-1 figure is formatted. The ONLY per-field thing this page decides.
 *
 * Not in `pageFields.js` because a format is a rendering choice and that module holds none.
 * `precision: 2` on the three money figures is a balance; the drawdown is already in percent
 * units on the wire and `ds/Metric` does not multiply by 100 — a 3.2% drawdown rendered as
 * 320% would be read as a wiped-out account.
 */
const TIER_ONE_FORMAT = Object.freeze({
  portfolioValue: Object.freeze({ format: "currency", precision: 2 }),
  todayPnl: Object.freeze({ format: "currency", precision: 2 }),
  totalPnl: Object.freeze({ format: "currency", precision: 2 }),
  currentDrawdown: Object.freeze({ format: "percent", precision: 2 }),
});

/** A dotted path off a response body, or `undefined`. Every tier-1 path is a scalar. */
const readPath = (body, dottedPath) =>
  dottedPath.split(".").reduce(
    (node, key) => (node && typeof node === "object" ? node[key] : undefined),
    body,
  );

/**
 * `GET /api/dashboard` → the tier-1 view model: one `Reported<T>` per declared field.
 *
 * Nothing here defaults and nothing substitutes. A field the response did not carry becomes
 * the unavailable arm with the entry's own reason, which `ds/Metric` renders as the marker
 * plus that sentence — never as `0` (Requirements 14.5, 19.3). `floatVal` is deliberately
 * NOT used: it answers `0.00` for an absent field, which is the fabricated zero this whole
 * declaration exists to keep off the page.
 *
 * @param {unknown} body A resolved `GET /api/dashboard` body, or `null`.
 * @returns {Object<string, {available: boolean}>}
 */
const buildTierOne = (body) => {
  const model = {};
  for (const { key } of TIER_ONE) {
    const entry = fieldEntry(key);
    model[key] = fromNullable(readPath(body, entry.path), entry.reason ?? undefined);
  }
  return model;
};

/**
 * `overview.currency`, or `null`.
 *
 * The denomination of the money figures in the same `overview` block, rendered beside them
 * as `ds/Metric`'s `unit`. It replaces the `ov.currency || (env === "paper" ? "USD" :
 * "USDT")` fallback, which stated a denomination the response did not report. `ds/Metric`
 * renders a unit only beside a real figure, so an absent currency costs nothing.
 */
const readCurrency = (body) => {
  const value = readPath(body, "overview.currency");
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
};

/* ══════════════════════════════════════════════════════════════════════════
 * PAGE CHROME — the two controls that select what the one read asks for
 * ══════════════════════════════════════════════════════════════════════════ */

/** The two ledgers, and the `ds/Panel` environment each one declares. */
const LEDGERS = Object.freeze([
  Object.freeze({ value: "live", label: "Live", environment: "LIVE" }),
  Object.freeze({ value: "paper", label: "Paper", environment: "PAPER" }),
]);

/**
 * The equity window, which is a parameter of the ONE read (`equity_days`).
 *
 * The same five options the in-panel selector offered, with the same day counts, so no
 * period a trader had disappears — only the second request behind it.
 */
const PERIODS = Object.freeze([
  Object.freeze({ value: "1D", label: "1D", days: 1 }),
  Object.freeze({ value: "1W", label: "1W", days: 7 }),
  Object.freeze({ value: "1M", label: "1M", days: 30 }),
  Object.freeze({ value: "3M", label: "3M", days: 90 }),
  Object.freeze({ value: "ALL", label: "ALL", days: 365 }),
]);

const DEFAULT_PERIOD = "1M";

const periodOf = (value) => PERIODS.find((entry) => entry.value === value) ?? PERIODS[2];

/**
 * The one empty list, shared.
 *
 * Every zone's state starts here rather than at a fresh `[]`, so "no read has answered" has
 * a stable identity and a re-render does not change the input of every derived value.
 */
const NO_ROWS = Object.freeze([]);

const CHIP_CLASSES =
  "inline-flex cursor-pointer items-center rounded-sm border border-line-default px-2 py-0.5 "
  + "text-micro font-mono font-bold uppercase tracking-wide text-content-secondary "
  + "transition-colors hover:border-line-strong hover:text-content-primary "
  + "peer-checked:border-brand peer-checked:bg-brand-wash peer-checked:text-brand "
  // The radio is `sr-only`, so the focus ring is drawn on the chip the trader can see.
  + "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 "
  + "peer-focus-visible:outline-brand";

/**
 * A labelled radio group rendered as chips.
 *
 * `Portfolio.jsx`'s control for the same job, in the same markup: a `<fieldset>` with a
 * `<legend>` and one `<input type="radio">` per option, which gets arrow-key movement,
 * single selection, one tab stop and a real label association from the browser. It replaces
 * this page's two hand-styled LIVE/PAPER `<button>`s, where the selected one was a control
 * that did nothing when pressed (Requirement 19.4), and the five timeframe buttons that were
 * the same shape. A shared `ds/` primitive is the right eventual home for it; §5's primitive
 * list does not have one yet, and adding one is not part of this task.
 */
function ChipRadioGroup({ legend, options, value, onChange, name }) {
  const groupId = useId();

  return (
    <fieldset className="flex min-w-0 flex-col gap-1 border-0 p-0">
      <legend className="p-0 text-micro font-medium uppercase tracking-wider text-content-secondary">
        {legend}
      </legend>
      <div className="flex items-center gap-1">
        {options.map((option) => {
          const optionId = `${groupId}-${option.value}`;
          return (
            <div key={option.value} className="relative">
              <input
                type="radio"
                id={optionId}
                name={`${groupId}-${name}`}
                value={option.value}
                checked={value === option.value}
                onChange={() => onChange(option.value)}
                className="peer sr-only"
              />
              <label htmlFor={optionId} className={CHIP_CLASSES}>
                {option.label}
              </label>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * A panel's "the rest of these are over there" link.
 *
 * A real `<Link>`, not a `<button onClick={navigate}>`: it is a navigation, so it belongs in
 * the tab order as a link, opens in a new tab on the modifier the browser already knows, and
 * announces as one. The four buttons this replaces each re-implemented that badly.
 *
 * The label always names the destination — `anchor-ambiguous-text` (task 6.27's addition to
 * the a11y ratchet) rejects "View all" standing alone, and rightly: a link whose text names
 * nothing tells a screen-reader user nothing about where it goes.
 */
const PANEL_LINK_CLASSES =
  "inline-flex shrink-0 items-center gap-1 text-micro font-semibold uppercase tracking-wide "
  + "text-brand hover:text-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 "
  + "focus-visible:outline-brand";

function PanelLink({ to, children, "aria-label": ariaLabel }) {
  return (
    <Link to={to} className={PANEL_LINK_CLASSES} aria-label={ariaLabel}>
      {children}
      <ArrowRight size={12} aria-hidden="true" />
    </Link>
  );
}

/**
 * One labelled account-wide state in the System & exchange health panel.
 *
 * Three of them: the account's trade permission, the WebSocket stream and the risk circuit
 * breaker. The last two are what task 19.2b folded out of the diagnostics popover.
 *
 * `data-health-reading` and not `data-region`: `data-region` is spelled as a `pageFields` key
 * everywhere else on this page, and these three are states rather than declared §7.1 fields.
 * Reusing it here would make "the declared element rendered" undecidable from the DOM, which
 * is the whole reason that attribute exists (Property 4, task 19.5).
 */
function HealthReading({ label, reading, children }) {
  return (
    <div className="flex min-w-0 items-center gap-2" data-health-reading={reading}>
      <span className="text-micro uppercase tracking-wide text-content-secondary">{label}</span>
      {children}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * READING A FIELD — the two total helpers every tier-2 projection ends with
 * ══════════════════════════════════════════════════════════════════════════
 *
 * These replace the `?? 0`, `|| "UNKNOWN"` and `floatVal(x || 0)` chains the tier-2 zones
 * used to end their field reads with. Those chains turned "the server sent no such field"
 * into a displayed quantity — a size of 0, an entry price of 0.00, a venue called
 * `binance` for a row that named none — which is exactly what Requirement 14.5 forbids.
 * `null` travels to the cell instead, and `ds/DataTable` renders the marker.
 */

/**
 * The first candidate that is a finite number, or `null`.
 *
 * @param {...unknown} candidates Field readings, in precedence order.
 * @returns {number|null}
 */
const firstNumber = (...candidates) => {
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined || candidate === "") continue;
    if (typeof candidate === "boolean") continue;
    const parsed = typeof candidate === "number" ? candidate : Number(String(candidate).trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

/** The first candidate that is a non-empty string, or `null`. Never a guessed venue. */
const firstText = (...candidates) => {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim();
  }
  return null;
};

/** A declared field's rendered label, from the declaration rather than retyped here. */
const labelOf = (field) => fieldEntry(field)?.label ?? field;

/** A declared field's not-available sentence (Requirement 19.3). */
const reasonOf = (field) => fieldEntry(field)?.reason ?? undefined;

/* ══════════════════════════════════════════════════════════════════════════
 * TICK ISOLATION — the three leaves that subscribe (task 19.3, §13.2b)
 * ══════════════════════════════════════════════════════════════════════════
 *
 * §13.1's defect, on this page: seven `wsClient.subscribe` handlers in ONE page-root
 * effect, each writing page-level state, so a single frame on any of them re-rendered
 * 2187 lines of JSX — the four tier-1 `ds/Metric`s, three `ds/DataTable`s and a recharts
 * surface — to move one text node. §13.2b's fix is not a store: it is that the
 * subscription lives in the leaf that renders the value, and the page root keeps only the
 * STRUCTURAL data (which positions exist, which strategies exist, which venues are
 * connected), which changes on a REST read and never on a tick.
 *
 * The three leaves below are that, one per channel §7.1 has a tier-2 field for:
 *
 *   | leaf                | channel            | filtered to        | renders             |
 *   | ------------------- | ------------------ | ------------------ | ------------------- |
 *   | `LivePositionPnl`   | `pnl`              | its row's symbol   | `ds/PnLDisplay`     |
 *   | `LiveStrategyState` | `STRATEGY_STATUS`  | its strategy id    | `ds/StrategyStatus` |
 *   | `LiveVenueHealth`   | `exchange_health`  | its `exchange_id`  | `ds/ExchangeStatus` |
 *
 * EVERY ONE OF THEM IS `memo` WITH PRIMITIVE PROPS ONLY (§13.2c)
 * -------------------------------------------------------------
 * A leaf whose props are strings and numbers has a `memo` that actually holds: the page
 * re-rendering for an unrelated reason re-renders none of them, and a frame re-renders
 * exactly the one whose selector answered. Passing a row object instead would defeat both
 * — the projection rebuilds every row object on every read, so identity moves when no
 * value did. That is the same reason `ds/DataTable` excludes `row` from its own row memo,
 * and the reason `observe` exists to carry the rest of what a cell reads.
 *
 * `useLiveChannel` IS WHAT MAKES SUBSCRIBING PER LEAF AFFORDABLE
 * -------------------------------------------------------------
 * Its module registry holds ONE `wsClient.subscribe` per channel and fans each frame out
 * to the listeners, so five position rows watching `pnl` produce one handler on the client
 * rather than five. And it compares the selected slice with `Object.is` BEFORE enqueuing a
 * state update, so a `pnl` frame for BTC/USDT does not even schedule a render for the row
 * watching ETH/USDT. Both properties are the hook's; nothing here re-implements them.
 *
 * A SELECTOR DECLINES A FRAME BY RETURNING `undefined`
 * ---------------------------------------------------
 * The hook reads `undefined` as "nothing for me in this frame" and leaves the previous
 * value standing — see its docblock. Every selector below therefore returns `undefined`
 * for a frame that is not this leaf's, AND for a frame that is this leaf's but carries no
 * such field: a `pnl` frame naming this row's symbol and no `unrealized_pnl` must not blank
 * a figure the read reported (Requirement 14.5). Nothing below can return `null`, so no
 * leaf can be talked into rendering the not-available marker by a push.
 *
 * WHAT SEEDS A LEAF, AND WHAT SUPERSEDES IT
 * ----------------------------------------
 * The ONE read seeds every leaf through its ordinary props; a frame that passes the
 * freshness test supersedes that seed for as long as the leaf is mounted. That ordering is
 * the point of pushing the figure at all — a mark is a more recent observation of the same
 * quantity than the read that preceded it — and `isFreshFrame` is what stops it from being
 * the wrong way round.
 */

/**
 * How far behind the last read a frame's own timestamp may be and still be read.
 *
 * The page root's `isEventFresh` uses this same one-second slack, and for the same reason:
 * the frame's clock is the server's and the read's is this browser's, so a frame published
 * a moment before the read completed must not be discarded for being a moment behind it.
 */
const FRAME_CLOCK_SLACK_MS = 1000;

/**
 * Whether one pushed frame may be read by a leaf on this ledger, seeded by this read.
 *
 * The module-scope, prop-driven form of the page root's `isEventFresh` (2D.4), which is a
 * closure over `environment` and a ref and therefore cannot be handed to a leaf. Both tests
 * are the same two:
 *
 *   * **The ledger.** A frame that names an environment other than the one on screen is not
 *     about the row it appears to be about. A paper fill may not move a live figure.
 *   * **The clock.** A frame older than the read that seeded this leaf is a replay, and
 *     rendering it would put a superseded figure back on screen (Requirement 14.5).
 *
 * A frame that names no environment and carries no timestamp passes, exactly as it does at
 * the page root: the server has told us nothing that would rule it out.
 *
 * @param {unknown} frame
 * @param {string|undefined} environment The ledger on screen — `"live"` or `"paper"`.
 * @param {number|undefined} syncedAt When the read that seeded this leaf was projected.
 * @returns {boolean}
 */
const isFreshFrame = (frame, environment, syncedAt) => {
  if (!frame || typeof frame !== "object") return false;
  if (frame.environment && frame.environment !== environment) return false;
  if (frame.timestamp && Number.isFinite(syncedAt)) {
    const publishedAt = new Date(frame.timestamp).getTime();
    if (Number.isFinite(publishedAt) && publishedAt < syncedAt - FRAME_CLOCK_SLACK_MS) {
      return false;
    }
  }
  return true;
};

/**
 * `pnl` — the per-symbol P&L stream (`wsClient.subscribePnL`'s channel, §7.1).
 *
 * `STRATEGY_STATUS` is spelled as `wsClient.subscribeStrategyStatus` spells it, which is
 * upper case. The page root subscribed to a lower-case `strategy_status` until this task;
 * nothing publishes that name, so the handler could not fire — moving the subscription into
 * the leaf is also what fixes which channel it is on.
 */
const PNL_CHANNEL = "pnl";
const STRATEGY_STATUS_CHANNEL = "STRATEGY_STATUS";
const EXCHANGE_HEALTH_CHANNEL = "exchange_health";

/**
 * One numeric field off a frame for this leaf's subject, or `undefined` to decline it.
 *
 * @param {unknown} frame
 * @param {{environment: string|undefined, syncedAt: number|undefined,
 *   idField: string, id: string|null, valueField: string}} contract
 * @returns {number|undefined}
 */
const selectFrameNumber = (frame, { environment, syncedAt, idField, id, valueField }) => {
  if (id === null || id === undefined) return undefined;
  if (!isFreshFrame(frame, environment, syncedAt)) return undefined;
  if (firstText(frame[idField]) !== id) return undefined;
  // `firstNumber` answers `null` for an absent field, and `null` is how the hook is told a
  // figure is GONE. Declining is the right reading of a frame that simply did not carry it.
  return firstNumber(frame[valueField]) ?? undefined;
};

/** The same, for a text field. Never `null`, for the reason above. */
const selectFrameText = (frame, { environment, syncedAt, idField, id, valueField }) => {
  if (id === null || id === undefined) return undefined;
  if (!isFreshFrame(frame, environment, syncedAt)) return undefined;
  if (firstText(frame[idField]) !== id) return undefined;
  return firstText(frame[valueField]) ?? undefined;
};

/**
 * ONE position row's unrealised P&L, live off `pnl` and filtered to that row's symbol.
 *
 * §13.2b's worked example, in the cell that renders the figure. Two selectors on one
 * channel rather than one selector returning a pair: the hook gates on `Object.is`, so an
 * object would fail the comparison on every frame and re-render the cell for every symbol
 * on the socket — which is the defect this leaf exists to remove. Two selected primitives
 * are two independent gates, and `useLiveChannel`'s registry still holds ONE
 * `wsClient.subscribe` for the channel however many of either there are.
 *
 * The amount and the percentage are the two figures `ds/PnLDisplay` renders together, and
 * each falls back to the read's own projection until a frame supersedes it. `pnl` and
 * `pnlPct` are the seeds; they are named for what they are rather than `value`, because
 * `value` in this file means "what the cell was handed" and the cell now decides.
 */
const LivePositionPnl = memo(function LivePositionPnl({
  symbol,
  environment,
  syncedAt,
  currency,
  pnl,
  pnlPct,
}) {
  const pickPnl = useCallback(
    (frame) => selectFrameNumber(frame, {
      environment, syncedAt, idField: "symbol", id: symbol, valueField: "unrealized_pnl",
    }),
    [environment, syncedAt, symbol],
  );

  const pickPnlPct = useCallback(
    (frame) => selectFrameNumber(frame, {
      environment, syncedAt, idField: "symbol", id: symbol, valueField: "unrealized_pnl_pct",
    }),
    [environment, syncedAt, symbol],
  );

  // A row that reported no market has nothing to filter on, so it subscribes to nothing:
  // `useLiveChannel` treats a falsy channel as no subscription and returns `initial`.
  const channel = symbol === null || symbol === undefined ? null : PNL_CHANNEL;
  const livePnl = useLiveChannel(channel, pickPnl, undefined);
  const livePnlPct = useLiveChannel(channel, pickPnlPct, undefined);

  return (
    <PnLDisplay
      value={livePnl === undefined ? pnl : livePnl}
      percentValue={livePnlPct === undefined ? pnlPct : livePnlPct}
      showPercent
      currency={currency ?? undefined}
      precision={2}
      label="Unrealised P&L"
    />
  );
});

/**
 * ONE strategy's status, live off `STRATEGY_STATUS` and filtered to its id.
 *
 * The status, the health and the server's account of a failure are the three fields the
 * page-root handler used to patch into `strategies`, and they are the three this leaf
 * renders — so the fleet list's `<li>` is no longer rebuilt to change a badge. `ds/Panel`'s
 * §11.1 state is not one of them: whether a strategy EXISTS is structural, and a push that
 * could add or remove a row would be a REST read's answer, not this leaf's.
 *
 * `ds/StrategyStatus` is already `memo`, and takes each field verbatim: it says "Status not
 * reported" for an absent one rather than substituting a default, which is why an
 * unreported field can travel all the way to it.
 */
const LiveStrategyState = memo(function LiveStrategyState({
  strategyId,
  environment,
  syncedAt,
  status,
  health,
  errorMessage,
}) {
  const pickStatus = useCallback(
    (frame) => selectFrameText(frame, {
      environment, syncedAt, idField: "strategy_id", id: strategyId, valueField: "status",
    }),
    [environment, syncedAt, strategyId],
  );

  const pickHealth = useCallback(
    (frame) => selectFrameText(frame, {
      environment, syncedAt, idField: "strategy_id", id: strategyId, valueField: "health",
    }),
    [environment, syncedAt, strategyId],
  );

  const pickError = useCallback(
    (frame) => selectFrameText(frame, {
      environment, syncedAt, idField: "strategy_id", id: strategyId, valueField: "error",
    }),
    [environment, syncedAt, strategyId],
  );

  const channel = strategyId === null || strategyId === undefined
    ? null
    : STRATEGY_STATUS_CHANNEL;
  const liveStatus = useLiveChannel(channel, pickStatus, undefined);
  const liveHealth = useLiveChannel(channel, pickHealth, undefined);
  const liveError = useLiveChannel(channel, pickError, undefined);

  const reportedError = liveError === undefined ? errorMessage : liveError;

  return (
    <>
      <StrategyStatus
        status={liveStatus === undefined ? status : liveStatus}
        health={liveHealth === undefined ? health : liveHealth}
        compact
      />
      {/* The server's own account of the failure, verbatim — it is the only thing on
          screen that says WHY a strategy stopped. */}
      {reportedError === null || reportedError === undefined ? null : (
        <p className="text-micro text-content-secondary">{reportedError}</p>
      )}
    </>
  );
});

/**
 * ONE venue's health, live off `exchange_health` and filtered to its `exchange_id`.
 *
 * `last_sync` is the only field taken from the LIVE FRAME, and that is a decision rather
 * than an omission: the channel's payload is undeclared, so its `status` and `latency_ms`
 * could not be presented as measurements the way the REST read's can. `connectionState` and
 * `latencyMs` instead come from the structural `GET /api/dashboard` read that built this
 * row (`toVenueRow`), where `dashboard_aggregation_service.get_exchange_data` now derives
 * both from a real per-venue Redis probe rather than a constant — see the module docblock.
 *
 * So `ds/ExchangeStatus` IS passed `connectionState` and `latencyMs`, and renders them as
 * readings; it falls back to its own "not reported" markers only when the probe genuinely
 * measured nothing for that venue.
 */
const LiveVenueHealth = memo(function LiveVenueHealth({
  exchangeId,
  exchange,
  connectionState,
  latencyMs,
  environment,
  syncedAt,
  lastSync,
}) {
  const pickLastSync = useCallback(
    (frame) => selectFrameText(frame, {
      environment, syncedAt, idField: "exchange_id", id: exchangeId, valueField: "last_sync",
    }),
    [environment, syncedAt, exchangeId],
  );

  const liveLastSync = useLiveChannel(
    exchangeId === null || exchangeId === undefined ? null : EXCHANGE_HEALTH_CHANNEL,
    pickLastSync,
    undefined,
  );

  return (
    <>
      <ExchangeStatus
        exchange={exchange}
        connectionState={connectionState ?? undefined}
        latencyMs={latencyMs ?? undefined}
      />
      <VenueLastSync lastSync={liveLastSync === undefined ? lastSync : liveLastSync} />
    </>
  );
});

/* ══════════════════════════════════════════════════════════════════════════
 * TIER 2 — OPEN POSITIONS (`positions`, `degraded`, `risk.open_positions_count`)
 * ══════════════════════════════════════════════════════════════════════════ */

/** §7.1 draws the top five and a link to the rest, on the Live / Paper Trading page. */
const POSITIONS_LIMIT = 5;

/**
 * One `NormalizedPosition` → one table row. Every field is `null`-able.
 *
 * The names are the ones `dashboard_aggregation_service` publishes, per `pageFields`'
 * `openPositions` note: `symbol side contracts entry_price mark_price notional leverage
 * unrealized_pnl unrealized_pnl_pct liquidation_price margin margin_type exchange_id
 * environment timestamp`. A field the response did not carry stays `null` and its cell
 * renders the marker — nothing here defaults, and `market_type` in particular is NOT
 * defaulted to `"spot"`, because a market type is what decides whether a position can be
 * liquidated at all.
 *
 * @param {unknown} position
 * @param {number} index
 * @returns {Object}
 */
const toPositionRow = (position, index) => {
  const source = position && typeof position === "object" ? position : {};
  const side = firstText(source.side);
  const marketType = firstText(source.market_type);
  const markPrice = firstNumber(source.mark_price, source.markPrice);
  const liquidationPrice = firstNumber(source.liquidation_price, source.liquidationPrice);

  return {
    id: firstText(source.id, source.position_id) ?? `position-${index}`,
    market: firstText(source.symbol, source.market),
    marketType,
    // The venue as the row reported it. The old cell fell back to `"binance"` on live and
    // `"paper"` on paper, naming a venue for a row that may have named a different one.
    venue: firstText(source.exchange_id),
    marginType: firstText(source.margin_type),
    side: side === null ? null : side.toLowerCase(),
    size: firstNumber(source.contracts, source.quantity, source.size),
    entryPrice: firstNumber(source.entry_price, source.entryPrice),
    markPrice,
    unrealisedPnl: firstNumber(source.unrealized_pnl, source.unrealized_pnl_usd),
    unrealisedPnlPct: firstNumber(source.unrealized_pnl_pct),
    liquidationPrice,
    /*
     * Derived, and only from operands that are real: `computeLiquidationDistance` answers
     * `null` for a spot market, for an absent liquidation level and for an absent mark, so
     * a distance is never computed against a price nobody reported. The threshold hues the
     * old cell painted (red under 10%, amber under 20%) and its ⚠️ prefix are gone with
     * Requirement 1.5's calm default; the figure is the reading.
     */
    liquidationDistancePct: computeLiquidationDistance(
      markPrice, liquidationPrice, side === null ? null : side.toLowerCase(), marketType,
    ),
  };
};

/** `long` / `short` as a `ds/StatusBadge` state — `semantic.js` maps them to profit/loss. */
function SideCell({ value }) {
  if (value === null || value === undefined) {
    return <NotAvailableMarker label="Side" reason="The position did not report a side." />;
  }
  return <StatusBadge state={value} size="sm" />;
}

/** `buy` / `sell`, the same way. An order with no side is not an order to act on. */
function OrderSideCell({ value }) {
  if (value === null || value === undefined) {
    return <NotAvailableMarker label="Side" reason="The execution did not report a side." />;
  }
  return <StatusBadge state={value} size="sm" />;
}

/**
 * The liquidation distance, as a percentage of the mark.
 *
 * One decimal place, which is the precision the level itself is quoted to; `null` is the
 * marker with the reason, because a spot position and a futures position whose venue
 * reported no level are both blank cells and a trader needs to know which.
 */
const NO_LIQUIDATION_DISTANCE_REASON =
  "No liquidation distance can be computed — the position is spot, or the venue reported "
  + "no liquidation price or no mark price.";

function LiquidationDistanceCell({ value }) {
  if (value === null || value === undefined) {
    return (
      <NotAvailableMarker
        label="Liquidation distance"
        reason={NO_LIQUIDATION_DISTANCE_REASON}
      />
    );
  }
  return <span>{`${value.toFixed(1)}%`}</span>;
}

/**
 * §7.1's position columns, built once per denomination.
 *
 * `align: 'numeric'` on the six quantities is Requirement 11.3 — alignment is a column
 * property, so it cannot be decided per cell and cannot be inconsistent. `priority: 3` on
 * the venue and the margin mode takes them out of the row below `--breakpoint-laptop` and
 * into `ds/DataTable`'s per-row expander (Requirement 17.2); the DOM is the same at every
 * width, the reduction is CSS.
 *
 * No column is `sortable`. Five rows chosen by the server are not a set to sort, and
 * `ds/DataTable` renders a header as text rather than as a dead button when no
 * `onSortChange` is given (Requirement 19.4). Sorting the full ledger is the trading page's.
 *
 * @param {string|null} currency The denomination `overview.currency` reported, or `null`.
 */
const positionColumns = (currency) => Object.freeze([
  { key: "market", header: "Market", align: "text", format: "symbol", priority: 1 },
  { key: "marketType", header: "Type", align: "text", format: "text", priority: 2 },
  { key: "venue", header: "Venue", align: "text", format: "text", priority: 3 },
  { key: "marginType", header: "Margin", align: "text", format: "text", priority: 3 },
  { key: "side", header: "Side", align: "text", format: "text", render: SideCell, priority: 1 },
  { key: "size", header: "Size", align: "numeric", format: "number", priority: 1 },
  { key: "entryPrice", header: "Entry", align: "numeric", format: "currency", priority: 2 },
  { key: "markPrice", header: "Mark", align: "numeric", format: "currency", priority: 1 },
  {
    key: "unrealisedPnl",
    header: "Unrealised P&L",
    align: "numeric",
    format: "currency",
    priority: 1,
    /*
     * THE CELL IS A SEAM, NOT A RENDERER (task 19.3).
     *
     * It reads the three things the live leaf needs and hands them over as primitives:
     * the row's symbol — a PROJECTED column, so the row memo already compares it — and the
     * two page-level values it cannot get from `row`, which come through `observe`.
     * `LivePositionPnl` is what subscribes and what re-renders; this function does neither.
     *
     * The percentage comes from `observed`, not from `row`. `ds/DataTable`'s row memo
     * compares the PROJECTED cell values, so a `render` that reads an unprojected field off
     * `row` can hold a stale figure when a read rebuilds the array — and `observe` is the
     * declared way for a cell to name the rest of what it reads. See the table below.
     */
    render: function UnrealisedPnlCell({ value, row, observed }) {
      return (
        <LivePositionPnl
          symbol={row?.market ?? null}
          environment={observed?.environment}
          syncedAt={observed?.syncedAt}
          currency={currency ?? undefined}
          pnl={value}
          pnlPct={observed?.unrealisedPnlPct}
        />
      );
    },
  },
  { key: "liquidationPrice", header: "Liquidation", align: "numeric", format: "currency", priority: 2 },
  {
    key: "liquidationDistancePct",
    header: "Liq. distance",
    align: "numeric",
    format: "number",
    render: LiquidationDistanceCell,
    priority: 2,
  },
]);

/**
 * BC-2's `degraded` marker off a `GET /api/dashboard` body → the server's reason, or `null`.
 *
 * Exported for `pages/LiveTrading.jsx` (task 20.1b), which gates its tier-2 position figure
 * on this same marker: `positions: []` means "flat" there for exactly the reason it does
 * here, and two readings of `degraded` would be two chances to get that distinction wrong.
 *
 * `null` means every read behind the response succeeded, which is a HEALTHY reading and not
 * an absent value: it renders no marker anywhere. Anything else is
 * `{positions: "unreadable", environment, reason}`, and the reason is rendered verbatim
 * because the server knows which environment failed and why, and `translateError` carries no
 * free-form message by design (Requirement 14.4).
 *
 * @param {unknown} body
 * @returns {string|null}
 */
export const readPositionsDegradation = (body) => {
  const degraded = body && typeof body === "object" ? body.degraded : null;
  if (!degraded || typeof degraded !== "object") return null;
  if (degraded.positions !== "unreadable") return null;
  const reason = firstText(degraded.reason);
  return reason
    ?? "The server reported this positions read as unreadable and gave no reason.";
};

/* ══════════════════════════════════════════════════════════════════════════
 * TIER 2 — ACTIVE STRATEGIES (`strategies.active`, `.paused`, `.items[].status`)
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * One `strategies.items[]` entry → one row of the fleet list.
 *
 * `status` and `health` are passed to `ds/StrategyStatus` verbatim: it renders "Status not
 * reported" for an absent status rather than the `|| "paused"` this projection used to
 * substitute, which is a claim that a running strategy is stopped.
 */
const toStrategyRow = (item, index) => {
  const source = item && typeof item === "object" ? item : {};
  return {
    id: firstText(source.id) ?? `strategy-${index}`,
    name: firstText(source.name),
    market: firstText(source.pair, source.symbol),
    status: firstText(source.status),
    health: firstText(source.health),
    errorMessage: firstText(source.error_message, source.error, source.reason),
  };
};

/* ══════════════════════════════════════════════════════════════════════════
 * TIER 2 — RECENT SIGNALS AND ORDERS
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * One `recent_activity.signals[]` entry → one row.
 *
 * `get_recent_signals` publishes `{id, time, text, type}`, where `text` is the sentence the
 * service composes from the signal's decision, market, venue and risk verdict. It is
 * rendered as it arrives — recomposing it here would be a second definition of one line.
 */
const toSignalRow = (signal, index) => {
  const source = signal && typeof signal === "object" ? signal : {};
  return {
    id: firstText(source.id) ?? `signal-${index}`,
    time: firstText(source.time, source.generated_at),
    text: firstText(source.text),
  };
};

const SIGNAL_COLUMNS = Object.freeze([
  { key: "time", header: "Time", align: "text", format: "timestamp", priority: 1 },
  { key: "text", header: "Signal", align: "text", format: "text", priority: 1 },
]);

/**
 * One execution → one row.
 *
 * From the top-level `executions` and NOT from `recent_activity.executions`: `pageFields`'
 * `recentOrders` note records that they are the same list, so one of them is read.
 */
const toOrderRow = (execution, index) => {
  const source = execution && typeof execution === "object" ? execution : {};
  const side = firstText(source.side);
  return {
    id: firstText(source.id, source.order_id) ?? `execution-${index}`,
    time: firstText(source.timestamp, source.executed_at),
    market: firstText(source.symbol),
    venue: firstText(source.exchange_id),
    side: side === null ? null : side.toLowerCase(),
    price: firstNumber(source.price),
    amount: firstNumber(source.amount, source.quantity),
    realisedPnl: firstNumber(source.realized_pnl),
  };
};

/** @param {string|null} currency */
const orderColumns = (currency) => Object.freeze([
  { key: "time", header: "Time", align: "text", format: "timestamp", priority: 1 },
  { key: "market", header: "Market", align: "text", format: "symbol", priority: 1 },
  { key: "venue", header: "Venue", align: "text", format: "text", priority: 3 },
  { key: "side", header: "Side", align: "text", format: "text", render: OrderSideCell, priority: 1 },
  { key: "price", header: "Price", align: "numeric", format: "currency", priority: 1 },
  { key: "amount", header: "Amount", align: "numeric", format: "number", priority: 1 },
  {
    key: "realisedPnl",
    header: "Realised P&L",
    align: "numeric",
    format: "currency",
    priority: 2,
    render: function RealisedPnlCell({ value }) {
      return (
        <PnLDisplay
          value={value}
          currency={currency ?? undefined}
          precision={2}
          label="Realised P&L"
        />
      );
    },
  },
]);

/* ══════════════════════════════════════════════════════════════════════════
 * TIER 2 — SYSTEM & EXCHANGE HEALTH
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * One `exchange.exchanges[]` entry → one venue row.
 *
 * `status` and `latency_ms` are now read: `dashboard_aggregation_service.get_exchange_data`
 * derives both from a real per-venue Redis probe (`venue_status`, `measured_latency_ms`)
 * rather than publishing a constant — see the module docblock. `status` is a non-empty
 * string on every row (`"unknown"` rather than absent, when nothing was measured), so
 * `firstText` is not needed for it; `latency_ms` is `null` on a row the probe measured
 * nothing for, and `firstNumber` carries that `null` through rather than inventing a figure.
 */
const toVenueRow = (venue, index) => {
  const source = venue && typeof venue === "object" ? venue : {};
  return {
    id: firstText(source.exchange_id, source.id, source.name) ?? `venue-${index}`,
    exchange: firstText(source.exchange_id, source.name),
    status: firstText(source.status),
    latencyMs: firstNumber(source.latency_ms),
    lastSync: firstText(source.last_sync),
  };
};

/** A venue row's `last_sync`, or the marker. Not a guessed time and not \"just now\". */
function VenueLastSync({ lastSync }) {
  return (
    <span className="flex min-w-0 items-center gap-1 text-micro text-content-secondary">
      <span>Last sync</span>
      {lastSync === null ? (
        <NotAvailableMarker
          label="Last sync"
          reason="The exchange connection record carries no last-sync time."
        />
      ) : (
        <time dateTime={lastSync} className="font-mono tabular-nums">{lastSync}</time>
      )}
    </span>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * TIER 2 — THE EQUITY CURVE
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * `equity_curve[]` → the chart's series, in the order it arrived.
 *
 * NOT re-sorted: `pageFields`' `equityCurve` note says why — the drawdown of a resorted
 * series is the drawdown of a different series, and tier 1's `currentDrawdown` is computed
 * from this one server-side.
 *
 * A row missing either operand is dropped from the SERIES rather than plotted: the old
 * projection read `parseFloat(row.equity ?? row.value ?? 0)`, which put an account at zero
 * equity on the chart for a point the server could not value. `timestamp` is handed over as
 * the server wrote it, because `ds/Chart`'s `format: 'date'` renders it in UTC and a
 * locale-formatted string on the axis is a string the tooltip cannot reinterpret.
 *
 * @param {unknown} body
 * @returns {Array<{timestamp: string, equity: number}>}
 */
const readEquitySeries = (body) => {
  const raw = Array.isArray(body?.equity_curve) ? body.equity_curve : NO_ROWS;
  const points = [];
  for (const row of raw) {
    const source = row && typeof row === "object" ? row : {};
    const timestamp = firstText(source.timestamp, source.date);
    const equity = firstNumber(source.equity, source.value);
    if (timestamp === null || equity === null) continue;
    points.push({ timestamp, equity });
  }
  return points.length === 0 ? NO_ROWS : points;
};

/**
 * The equity curve, behind its own `memo` boundary and its own `Suspense` boundary.
 *
 * `memo` with primitive-plus-stable-array props is §13.2's tick isolation applied to the
 * most expensive thing on the page: `rows` is a `useMemo`'d array whose identity changes
 * only when the ONE read completes, and no WebSocket handler writes it, so nothing short of
 * a REST read re-enters recharts (task 19.3).
 *
 * The `Suspense` fallback is `skeleton-chart`, which is the height `ds/Chart` lays out at,
 * so the panel does not resize when the recharts chunk lands (Requirement 14.2).
 */
const EquityCurveChart = memo(function EquityCurveChart({ rows, currency }) {
  return (
    <Suspense fallback={<LoadingState kind="skeleton-chart" label="Loading equity curve" />}>
      <Chart
        kind="area"
        data={rows}
        xAxis={{ key: "timestamp", label: "Date", format: "date" }}
        yAxis={{ label: currency ? `Equity (${currency})` : "Equity", format: "currency" }}
        series={[{ key: "equity", name: "Equity", token: "brand" }]}
        emptyMessage="No equity history for this period"
      />
    </Suspense>
  );
});

/* ══════════════════════════════════════════════════════════════════════════
 * THE FIVE EMPTY STATES — what is missing, why it matters, what to do (Req 14.1)
 * ══════════════════════════════════════════════════════════════════════════ */

const POSITIONS_EMPTY = Object.freeze({
  icon: Wallet,
  headline: "No open positions",
  body: "This account holds nothing right now, so there is no exposure to manage. A "
    + "deployed strategy opens positions on its own signals.",
  action: Object.freeze({ label: "Deploy a strategy", to: "/app/strategies" }),
});

const STRATEGIES_EMPTY = Object.freeze({
  icon: Layers,
  headline: "No strategies deployed",
  body: "Nothing is trading this account. A strategy has to be deployed before any signal "
    + "or order can appear on this page.",
  action: Object.freeze({ label: "Build a strategy", to: "/app/builder" }),
});

const HEALTH_EMPTY = Object.freeze({
  icon: Server,
  headline: "No exchange connected",
  body: "No venue is connected to this account, so no connection or latency can be "
    + "reported and no live order can be placed.",
  action: Object.freeze({ label: "Connect an exchange", to: "/app/exchange" }),
});

const SIGNALS_EMPTY = Object.freeze({
  icon: Activity,
  headline: "No signals yet",
  body: "A deployed strategy records a signal every time it evaluates its entry conditions. "
    + "None has been recorded for this account.",
  action: Object.freeze({ label: "Open Signal Trace", to: "/app/signal-trace" }),
});

const ORDERS_EMPTY = Object.freeze({
  headline: "No orders filled",
  body: "No execution has been recorded for this account, so there is nothing to reconcile "
    + "against the exchange.",
  action: Object.freeze({ label: "Open trade history", to: "/app/trades" }),
});

const EQUITY_EMPTY = Object.freeze({
  icon: BarChart2,
  headline: "No equity history",
  body: "The curve is drawn from account snapshots. None fell inside the selected period, "
    + "so there is nothing to plot.",
  action: Object.freeze({ label: "Open trade history", to: "/app/trades" }),
});

/* ══════════════════════════════════════════════════════════════════════════
 * ONE NEXT ACTION ON A FRESH ACCOUNT — Requirements 8.1, 8.2 (task 12.6)
 * ══════════════════════════════════════════════════════════════════════════
 *
 * Six of this page's seven panels carry an empty branch, and on an account that has done
 * nothing all six resolve at once. Every one of them already NAMES an action — `ds/EmptyState`
 * throws in development without one (Requirement 14.1) — so the defect Requirement 8.1
 * describes is not missing copy. It is that six actions are offered identically, and six
 * things marked the same mark nothing.
 *
 * WHICH ONE IS EMPHASISED, AND WHY IT IS NOT "CONNECT AN EXCHANGE"
 * ---------------------------------------------------------------
 * The emphasised action is the one a brand-new account can complete with no prior setup, at
 * no risk to real money, that unlocks the most of the rest of the product. Of the six:
 * "Deploy a strategy" needs a strategy that does not exist yet; "Open Signal Trace", "Open
 * trade history" and "Open portfolio" each lead to another page with nothing on it; and
 * "Connect an exchange" is the step that makes real-money trading possible, which is the
 * wrong first ask of a trader who has not seen the product work yet. It stays present and
 * reachable in the health panel — it is simply not the emphasised one.
 *
 * `STRATEGIES_EMPTY`'s "Build a strategy" is the one that survives all three tests, so the
 * fleet panel carries the page's single `ds/CommandButton intent="primary"`. Its label
 * differs from the empty state's on purpose, the way `Strategies.jsx`'s "New strategy"
 * differs from its own `NO_STRATEGIES_STATE` action: one is the page's emphasised next step,
 * the other is the panel explaining itself, and giving both the same words would read as the
 * same control rendered twice.
 *
 * THE OTHER FIVE KEEP EVERYTHING EXCEPT THE EMPHASIS
 * --------------------------------------------------
 * No empty branch is edited, no action is removed and no state is renamed. Requirement 19.4:
 * reduced weight is not collapse — the state name, its copy and its action all stay, and each
 * of the five keeps the accessible name and keyboard path it has today (Requirement 6.4).
 * What changes is that exactly one control is now marked as the next thing to do, so the
 * other five read as what they are: the account's remaining absences, in their own panels.
 */

/**
 * The three tier-2 zones that cannot fill until something is running, collapsed together.
 *
 * Requirement 8.2 caps simultaneously-visible `empty` panels at three and this page shows
 * six. These are the three that go behind a disclosure, and they are the three that are
 * empty as a CONSEQUENCE of the first three rather than as a fact of their own: a signal is
 * recorded by a deployed strategy, an order is filled against a signal, and the equity curve
 * is drawn from snapshots of what those produced. A trader with no strategy learns nothing
 * from three panels restating it, and each one's action only leads to another empty page.
 *
 * Collapsed, not dropped, and only when all three are empty at once — `ds/Accordion` keeps
 * the toggle in a heading and in the tab order, so every one of the three panels, its state
 * name, its copy and its action are one keypress away (Requirement 6.4). The moment any of
 * the three has a row, all three render in place exactly as they did before.
 *
 * `countNoun` because the default noun is `'setting'` and there is no setting in here.
 */
const DOWNSTREAM_FIELDS = Object.freeze(["recentSignals", "recentOrders", "equityCurve"]);

const DOWNSTREAM_SUMMARY =
  "Nothing has been recorded on this account yet, which is why all three are empty — no read "
  + "failed. Each one still says what is missing and what to do.";

/**
 * The three downstream zones, in place or behind one disclosure.
 *
 * A composition of `ds/Accordion`, not a variant of it and not a second collapsed treatment:
 * the primitive holds the toggle, the heading, the count and the unmount, and this decides
 * only WHETHER the account is in the state that warrants collapsing (Requirement 17.2).
 *
 * `level={2}` rather than the primitive's default `3`. The zones inside are `ds/Panel`s whose
 * titles are `h2`, and this disclosure is their sibling in the tier-2 column — an `h3` here
 * would put two `h2`s inside an `h3`.
 *
 * Unmounted while closed rather than hidden, which is `ds/Accordion`'s own decision and the
 * right one: a `hidden` subtree is still tabbable in some engines and still answers every DOM
 * query, so "collapsed" would stop being decidable. The toggle is in the tab order and in the
 * heading list, which is the keyboard path Requirement 6.4 asks for.
 *
 * @param {{collapsed: boolean, children: React.ReactNode}} props
 */
function DownstreamZones({ collapsed, children }) {
  if (!collapsed) return <>{children}</>;

  return (
    <Accordion
      title="Signals, orders and equity"
      fields={DOWNSTREAM_FIELDS}
      countNoun="panel"
      summary={DOWNSTREAM_SUMMARY}
      level={2}
    >
      {children}
    </Accordion>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * THE REQUIREMENT 3.3 ALERT STRIP (task 19.2 part A)
 * ══════════════════════════════════════════════════════════════════════════
 *
 * `design/alertCondition.js` computes the condition and this page renders it. The split is
 * the one every derivation on this page uses: the module is pure, total and testable apart
 * from React, and the call site chooses nothing about the data — it chooses a CONSTANT
 * severity and hands `ds/Alert` the sentences the derivation composed.
 *
 * THREE OUTCOMES, THREE RENDERINGS
 * --------------------------------
 *   * `{evaluated: true,  firing: true }` — the summary is the `ds/Alert` title and each
 *     fired arm is named beneath it with the subjects and the server's own status
 *     spellings, through `armDetail`.
 *   * `{evaluated: true,  firing: false}` — NOTHING renders. States were read and none of
 *     them fired, and silence is the only honest rendering of that: an all-clear band would
 *     be a positive assertion the derivation did not make (see the exchange arm below).
 *   * `{evaluated: false, firing: false}` — `pageFields`' `absence: UNMEASURABLE` case. The
 *     declared `reason` is rendered verbatim as the title, because "no state was reported"
 *     is a reading a trader has to see and is emphatically not an all-clear. Gated on the
 *     read having answered, so a page still waiting on `GET /api/dashboard` says nothing
 *     rather than announcing that nothing was reported.
 *
 * WHY THE SEVERITIES ARE CONSTANTS
 * --------------------------------
 * `ds/Alert` takes the hue, the icon, the border style and the live-region role from
 * `severity`, and this page passes a literal for each case. The derivation deliberately
 * does not rank its three arms against each other, so there is no reading here that could
 * choose between `warning` and `critical` — and a severity computed from data is exactly
 * the client-invented severity `pageFields`' `alertCondition` entry rules out.
 *
 * THE DERIVED STRIP CARRIES NO ACTION, AND §7.1's MOCK DRAWS ONE
 * -------------------------------------------------------------
 * A deliberate departure. The disjunction has up to three subjects living on three different
 * pages, so a single `[Review]` would have to guess which one the trader meant. Giving each
 * fired arm its own link instead puts a second, identically-named link to `/app/exchange`,
 * `/app/strategies` and `/app/trades` on a page whose tier-2 panels already link to all
 * three — two links with one accessible name pointing at one place, above and below the same
 * fold. So the strip does what Requirement 3.3 actually asks: it SUMMARISES the condition,
 * naming the arm, the subjects and the states, and the navigation stays where it already is,
 * on the panel that reports the subject. The two risk bands DO carry actions, because their
 * conditions have exactly one subject each and one of them is the page's only route to
 * `/app/risk`.
 *
 * `recent_activity.insights` IS GONE FROM THIS SURFACE
 * ---------------------------------------------------
 * `readInsights` / `readCriticalAlerts` stood here and fed the banner's third row from
 * `recent_activity.insights`. That field has no `pageFields` entry, is not one of the three
 * declared inputs, and two of its three items are prose `dashboard_aggregation_service`
 * hardcodes ("Risk Circuit Breakers active", "n active strategy execution bot(s) running").
 * Rendering hardcoded prose in a live region states a finding nothing measured, so it is
 * removed rather than migrated — the declaration's "No fourth input" is the whole point of
 * deriving the condition instead of collecting banners.
 */

/** The `pageFields` key the strip renders under, so its placement is decidable in the DOM. */
const ALERT_CONDITION_REGION = "alertCondition";

/**
 * The severity a FIRED condition renders at. A constant — see the docblock above.
 *
 * `warning` and not `critical`: the derivation does not rank a disconnected venue against a
 * rejected order, so nothing here knows how bad the condition is. `ds/Alert`'s own doctrine
 * for that case is this exact value — visible, polite, and carrying the icon that says
 * "look at this" without interrupting a trader mid-sentence (Requirement 16.2).
 */
const CONDITION_SEVERITY = "warning";

/* ══════════════════════════════════════════════════════════════════════════
 * THE KILL SWITCH's CONFIRMATION (task 19.2 part B) — §8.4, Requirements 7.6, 19.1
 * ══════════════════════════════════════════════════════════════════════════
 *
 * Copy only. Nothing in this block reads `riskState`, calls `riskApi` or knows what the
 * `killSwitchAction` machine does — it is the words `ds/ConfirmDialog` renders, keyed by the
 * machine's own two arm names so a new arm cannot silently inherit another arm's sentence.
 * The two arms are spelled `"activate"` and `"recover"` because those are the values the
 * frozen state machine sets; this file does not rename them.
 */

/** The dialog's title and confirm label, per arm. Both are the old modal's, verbatim. */
const KILL_SWITCH_TITLE = Object.freeze({
  activate: "Activate Emergency Kill Switch",
  recover: "Deactivate Emergency Kill Switch",
});

const KILL_SWITCH_CONFIRM_LABEL = Object.freeze({
  activate: "Yes, HALT TRADING IMMEDIATELY",
  recover: "Resume Operations",
});

/**
 * What confirming does, per arm and — on the halt — per ledger.
 *
 * The halt's two sentences are the modal's own, minus its `⚠️` glyph: `intent="destructive"`
 * carries the alarm through the dialog's accent and its acknowledgement wash, so the copy no
 * longer has to draw one. The recovery has ONE sentence for both ledgers, as the modal did —
 * the ledger is stated by the header badge and by the review grid, and writing a second
 * recovery sentence per ledger would be copy no previous surface carried.
 */
const HALT_DESCRIPTION = Object.freeze({
  LIVE: "WARNING: This IMMEDIATELY blocks every new live order from your strategies on "
    + "connected exchanges. Orders already resting at an exchange are not cancelled.",
  PAPER: "Activating the Emergency Kill Switch will freeze all paper strategy execution "
    + "loops and prevent new simulated trades.",
});

const RECOVER_DESCRIPTION =
  "Deactivating the Emergency Kill Switch will resume normal algorithmic execution and "
  + "order submissions.";

/**
 * §8.4's acknowledgement, in the shape `ds/ConfirmDialog`'s `acknowledgement` prop takes.
 *
 * Constructed for the HALT only — see the module docblock for why the recovery does not earn
 * one — and per ledger, so the paper statement claims nothing about real funds or connected
 * venues. The label is the same sentence on both, because it states what §8.4 spends the
 * acknowledgement on: the switch halts all trading on this account.
 */
const HALT_ACKNOWLEDGEMENT_LABEL = "I understand this halts all trading on this account";

const HALT_ACKNOWLEDGEMENT = Object.freeze({
  LIVE: Object.freeze({
    statement: "Confirming halts every live strategy execution loop on this account and "
      + "blocks all new order submissions on connected live exchanges.",
    label: HALT_ACKNOWLEDGEMENT_LABEL,
    control: "checkbox",
  }),
  PAPER: Object.freeze({
    statement: "Confirming freezes every paper strategy execution loop on this account and "
      + "blocks all new simulated order submissions.",
    label: HALT_ACKNOWLEDGEMENT_LABEL,
    control: "checkbox",
  }),
});

/** A list off the body, projected row by row, or the one shared empty list. */
const readList = (raw, project) => {
  if (!Array.isArray(raw) || raw.length === 0) return NO_ROWS;
  return raw.map(project);
};

export default function Dashboard() {
  // The two page controls, and the only two things that select what the one read asks for.
  const [environment, setEnvironment] = useState("live");
  const [timeframe, setTimeframe] = useState(DEFAULT_PERIOD);
  const equityDays = periodOf(timeframe).days;

  /*
   * The WebSocket connection state, as `wsClient` reports it.
   *
   * `showStatusModal` stood beside this and drove the diagnostics popover, which task 19.2b
   * deleted. This state survives because it is one of the two readings that popover was the
   * only home for; it now renders in the System & exchange health panel, through
   * `ds/StatusBadge`, as the word the client itself used. The popover's two-way
   * `"Live Connected" : "Reconnecting..."` ternary is not carried across: `wsClient` reports
   * five states (`connecting disconnected connected error failed`), and collapsing four of
   * them onto "Reconnecting..." told a trader a retry was in progress when the client had
   * given up.
   */
  const [wsStatus, setWsStatus] = useState("connected");

  // Authoritative sync timestamp to prevent stale WebSocket overwrites (2D.4)
  const lastSyncTimestampRef = useRef(Date.now());

  /*
   * THE SAME FLOOR, AS A VALUE A LEAF CAN BE HANDED (task 19.3).
   *
   * `lastSyncTimestampRef` is read by the two frozen `risk.kill_switch_*` handlers through
   * `isEventFresh`, and it has to stay a ref for them: their effect is established ONCE and
   * must not be torn down and rebuilt every time a read completes (Requirement 19.1 freezes
   * those two subscriptions, and re-subscribing them per read would change when they are
   * live). A leaf needs the opposite — a prop, so that a new read re-renders it and its
   * selectors close over the new floor.
   *
   * So it is one clock reading with two carriers and ONE writer: the projection effect
   * assigns both from the same `Date.now()`. Deriving one from the other is not possible in
   * either direction — a ref cannot cause a render, and state cannot be read by an effect
   * that does not depend on it.
   */
  const [syncedAt, setSyncedAt] = useState(() => Date.now());

  /*
   * Emergency Halt state (P0.1 / 2D.5). Task 19.2b changed the surface these four drive and
   * none of the four: `showKillSwitchModal` is now `ds/ConfirmDialog`'s `open`,
   * `isKillSwitchProcessing` its `busy`, `killSwitchError` a `ds/Alert` inside it, and
   * `killSwitchAction` still the `"activate"｜"recover"` machine both triggers set.
   */
  const [showKillSwitchModal, setShowKillSwitchModal] = useState(false);
  const [killSwitchAction, setKillSwitchAction] = useState("activate"); // "activate" or "recover"
  const [isKillSwitchProcessing, setIsKillSwitchProcessing] = useState(false);
  const [killSwitchError, setKillSwitchError] = useState(null);

  /*
   * Operational Critical Alerts State (P0.2 / 2D.2) — WRITTEN, AND DELIBERATELY UNREAD.
   *
   * TWO subscriptions write this list, and they are the two `risk.kill_switch_*` handlers
   * Requirement 19.1 forbids this task from touching. Nothing renders it, because the
   * Requirement 3.3 strip is derived from the three declared field sets and a pushed frame is
   * not one of them.
   *
   * The kill-switch condition those two handlers announce is still on screen: they also set
   * `riskState.kill_switch_active`, which is what `isKillSwitchActive` reads and what the
   * strip below renders. So the halt reaches the trader from the state reading rather than
   * from the frame's prose, and no condition is lost by nobody reading this array. The
   * binding is a hole rather than a name so the unused reader is not merely unused but
   * absent — the setter is what the frozen handlers need.
   *
   * THE THIRD WRITER IS GONE (task 19.3). A `notification` handler stood beside them and
   * pushed `severity: "critical"｜"warning"` frames onto this same unread list. Its only
   * effect was a state nobody reads, which makes it a dead subscription — and a dead
   * subscription still costs a page-root re-render on every frame, which is exactly what
   * this task is removing. It is deleted rather than relocated because there is no leaf to
   * relocate it to: no element on this page renders a pushed notification.
   *
   * Nothing reaches the trader less for it. `hooks/useNotificationStream` is the ONE toast
   * transport for backend events (task 10.1, §11.5) and is mounted once in the shell, so
   * every `notification` frame is already classified by `design/notificationPolicy`'s
   * default-closed allowlist and raised there. This handler was a second, unfiltered
   * consumer of that same channel whose output went nowhere — the arrangement Requirement
   * 16.2 exists to prevent, minus even the toast.
   */
  const [, setCriticalAlerts] = useState(NO_ROWS);

  /*
   * TIER 2's view models — STRUCTURAL, and written in exactly ONE place (task 19.3).
   *
   * Which positions exist, which strategies exist, which venues are connected, what the
   * server counted: every one of these changes on a REST read and none of them on a tick.
   * The projection effect below is now their only writer — no WebSocket handler patches any
   * of them any more — which is what makes "a tick re-renders one text node" true of this
   * page rather than aspirational. The three channels that used to write here are in
   * `LivePositionPnl`, `LiveStrategyState` and `LiveVenueHealth` (§13.2b).
   *
   * They stay `useState` rather than becoming `useMemo` because the projection is an effect:
   * `projectedFrom` below is the flag that makes the one-commit gap between a payload
   * arriving and these models describing it decidable, and a memo would not need it because
   * a memo would not have it.
   */
  const [positions, setPositions] = useState(NO_ROWS);
  // BC-2's two channels, kept apart from the list they qualify.
  const [positionsDegraded, setPositionsDegraded] = useState(null);
  const [openPositionsCount, setOpenPositionsCount] = useState(null);
  const [strategies, setStrategies] = useState(NO_ROWS);
  const [strategyCounts, setStrategyCounts] = useState(null);
  const [signals, setSignals] = useState(NO_ROWS);
  const [executions, setExecutions] = useState(NO_ROWS);
  const [venues, setVenues] = useState(NO_ROWS);
  const [systemHealth, setSystemHealth] = useState(null);
  const [equityCurve, setEquityCurve] = useState(NO_ROWS);

  /*
   * WHICH PAYLOAD THE MODELS ABOVE WERE PROJECTED FROM.
   *
   * The models are written in an EFFECT, so there is a commit in between where `payload` is
   * in hand and they still hold the previous read's contents — for a first read, nothing.
   * Without this, `zoneState` reads that commit as "the read succeeded and this zone has no
   * rows" and every tier-2 panel renders its `ds/EmptyState`: on a body with two positions,
   * "No open positions" is painted once, before the table replaces it. That is a claim about
   * the account made from a payload that had not been read yet, which is the same fabrication
   * Requirement 14.5 forbids in its cached-as-live direction, one commit earlier.
   *
   * It is STATE and not a ref because it has to be able to force the commit that clears it:
   * a ref written in the effect would leave a payload whose projection happens to set every
   * model to the value it already held with no re-render at all, and the zones would stay in
   * the state this flag selects for good. `payload` is the identity compared, not a copy of
   * its contents — the question is which object was projected, not what was in it.
   */
  const [projectedFrom, setProjectedFrom] = useState(null);

  // The risk block, for the kill switch and the circuit breaker — task 19.2's two readings.
  const [riskState, setRiskState] = useState(null);

  /*
   * THE ONE READ (§7.1).
   *
   * `usePanelState` rather than `usePolling`: the hook drops `data` on failure, so no zone
   * can render a value from a read that has since broken (Requirement 14.5), and its
   * `refetch` identity survives every payload, so nothing this page does re-creates a timer
   * (§1.12). `deps` is the question being asked — a different environment or a different
   * equity window is a NEW question, and the previous answer is discarded rather than shown
   * under the new controls.
   */
  const readDashboard = useCallback(
    () => dashboardApi.getDashboard({ environment, equity_days: equityDays }),
    [environment, equityDays],
  );
  const dashboard = usePanelState(readDashboard, {
    deps: [environment, equityDays],
    intervalMs: REFRESH.ACCOUNT,
  });
  // `payload`, not `data`: the WebSocket handlers below already name their frame `data`, and
  // one identifier meaning "the REST body" in one scope and "this tick" in another is how a
  // tick ends up written where a read belongs.
  const { data: payload, error: readError, refetch, state: readState } = dashboard;

  /*
   * THE PROJECTION — one payload, one place it is read (Requirement 14.5).
   *
   * `data` is `null` in every state except `ready` and `refreshing`, and the null arm clears
   * every zone rather than leaving the previous read's rows behind: a figure from a read that
   * has since failed is exactly the cached-as-live rendering Requirement 14.5 forbids, and
   * `usePanelState` has already dropped the payload at the hook. The WebSocket handlers below
   * patch these same view models, which is why they are state and not memos — task 19.3 moves
   * those subscriptions down into the leaves that render the value.
   */
  useEffect(() => {
    // First, and in both arms: the models below are about to describe THIS payload, and the
    // render that follows is the first one allowed to present them as its zones' contents.
    setProjectedFrom(payload ?? null);

    if (payload === null || payload === undefined) {
      setPositions(NO_ROWS);
      setPositionsDegraded(null);
      setOpenPositionsCount(null);
      setStrategies(NO_ROWS);
      setStrategyCounts(null);
      setSignals(NO_ROWS);
      setExecutions(NO_ROWS);
      setVenues(NO_ROWS);
      setEquityCurve(NO_ROWS);
      setCriticalAlerts(NO_ROWS);
      setRiskState(null);
      setSystemHealth(null);
      return;
    }

    // The freshness floor every WebSocket frame is measured against (2D.4). One clock
    // reading, written to both carriers — the ref the frozen root handlers read through
    // `isEventFresh`, and the state the leaves receive as a prop (see its declaration).
    const readAt = Date.now();
    lastSyncTimestampRef.current = readAt;
    setSyncedAt(readAt);

    const risk = payload.risk ?? null;

    /*
     * BC-2 IS READ BEFORE THE LIST IT QUALIFIES.
     *
     * `positions: []` is what the server answers for an account holding nothing AND for a
     * failed positions read, so the marker is what decides which of the two the panel
     * renders. The list is projected either way and the panel's state — not this
     * projection — is what keeps a table out of the DOM on the degraded arm.
     */
    setPositionsDegraded(readPositionsDegradation(payload));
    setPositions(readList(payload.positions, toPositionRow));
    // The server's own count, `null` when it could not be taken. Never `positions.length`:
    // a count derived on the client cannot report that the count is unknown.
    setOpenPositionsCount(
      firstNumber(risk && typeof risk === "object" ? risk.open_positions_count : null),
    );

    const strategyBlock = payload.strategies ?? null;
    setStrategies(readList(strategyBlock?.items, toStrategyRow));
    setStrategyCounts(strategyBlock && typeof strategyBlock === "object"
      ? {
        active: firstNumber(strategyBlock.active),
        paused: firstNumber(strategyBlock.paused),
      }
      : null);

    setSignals(readList(payload.recent_activity?.signals, toSignalRow));
    // The top-level list, not `recent_activity.executions` — they are the same rows.
    setExecutions(readList(payload.executions, toOrderRow).slice(0, POSITIONS_LIMIT));
    setVenues(readList(payload.exchange?.exchanges, toVenueRow));
    setEquityCurve(readEquitySeries(payload));

    setRiskState(risk);
    setSystemHealth(payload.health ?? null);
  }, [payload]);

  /** Tier 1's four figures, as `Reported<T>`s. A `null` payload is four markers, not zeros. */
  const tierOne = useMemo(() => buildTierOne(payload), [payload]);

  /*
   * REQUIREMENT 3.3's CONDITION — the three declared field sets, read off the ONE payload.
   *
   * Straight from `payload` and not from the projected view models above, for the reason
   * `pageFields`' `alertCondition` entry gives: the declared inputs are
   * `exchange.exchanges[].status`, `strategies.items[].status` and `executions[].status`, and
   * a projection that dropped or renamed a status would quietly change what the disjunction
   * is over. `deriveAlertCondition` is total, so a `null` payload and a body of the wrong
   * shape both answer "nothing was readable" rather than throwing.
   */
  const alertCondition = useMemo(
    () => deriveAlertCondition({
      exchanges: payload?.exchange?.exchanges,
      strategies: payload?.strategies?.items,
      executions: payload?.executions,
    }),
    [payload],
  );

  /** The arms that fired, in declaration order — exchange · strategy · execution. */
  const firedArms = useMemo(
    () => alertCondition.arms.filter((arm) => arm.fired),
    [alertCondition],
  );

  /** The denomination the server reported, or `null`. Never a guessed one. */
  const currency = useMemo(() => readCurrency(payload), [payload]);

  // Real-time WebSocket Subscriptions & Reconnect Reconciliation (2D.4)
  useEffect(() => {
    // Helper to filter out stale WebSocket events
    const isEventFresh = (data) => {
      if (!data) return true;
      if (data.environment && data.environment !== environment) return false;
      if (data.timestamp) {
        const eventTime = new Date(data.timestamp).getTime();
        if (!isNaN(eventTime) && eventTime < lastSyncTimestampRef.current - 1000) {
          console.warn("[WS/Dashboard] Discarding stale event:", data);
          return false;
        }
      }
      return true;
    };

    // 1. Reconnect & Open Reconciliation Handler (2D.4)
    // `refetch` re-issues the ONE read. Its identity survives every payload, so this effect
    // is not re-run by a read completing and the subscriptions are established once.
    const unsubOpen = typeof wsClient.onOpen === "function"
      ? wsClient.onOpen(() => {
          console.log("[WS/Dashboard] Connection re-established. Reconciling with authoritative server state...");
          refetch();
        })
      : null;

    // 2. Connection Status Tracker
    const unsubStatus = typeof wsClient.onStatusChange === "function"
      ? wsClient.onStatusChange((status) => {
          setWsStatus(status);
        })
      : null;

    // 3. Risk Kill Switch Activated Event
    const unsubRiskActivated = wsClient.subscribe("risk.kill_switch_activated", (data) => {
      if (!isEventFresh(data)) return;
      console.log("[WS/Dashboard] Risk kill switch activated event received:", data);
      setRiskState(prev => ({
        ...prev,
        kill_switch_active: true,
        risk_level: "blocked"
      }));
      setCriticalAlerts(prev => [
        {
          id: `ks_${Date.now()}`,
          severity: "critical",
          title: "Emergency Kill Switch Activated",
          message: data?.message || "Emergency Kill Switch is ACTIVE. All trading executions are halted.",
          timestamp: "Just now",
          actionPath: "/app/risk",
          actionText: "Risk Controls"
        },
        ...prev
      ]);
    });

    // 4. Risk Kill Switch Recovered Event
    const unsubRiskRecovered = wsClient.subscribe("risk.kill_switch_recovered", (data) => {
      if (!isEventFresh(data)) return;
      console.log("[WS/Dashboard] Risk kill switch recovered event received");
      setRiskState(prev => ({
        ...prev,
        kill_switch_active: false,
        risk_level: "low"
      }));
      setCriticalAlerts(prev => prev.filter(a => !a.title.includes("Kill Switch")));
    });

    /*
     * THE THREE TICK CHANNELS THAT USED TO BE HERE ARE IN THE LEAVES NOW (task 19.3).
     *
     *   * `strategy_status` patched `strategies` — now `LiveStrategyState`, on
     *     `STRATEGY_STATUS`, the channel `wsClient.subscribeStrategyStatus` actually names.
     *   * `exchange_health` patched `venues[].lastSync` — now `LiveVenueHealth`, filtered to
     *     its own `exchange_id`.
     *   * `notification` pushed onto `criticalAlerts`, which nothing reads — DELETED rather
     *     than moved. See `setCriticalAlerts`'s declaration above.
     *
     * There was never a `pnl` handler at this root: the per-position figure was whatever the
     * last read said, refreshed only by another read. `LivePositionPnl` is the channel's
     * first consumer on this page, and it is one text node wide.
     *
     * What stays is what is not a tick. `onOpen` re-issues the ONE read, which is the page
     * root's own business; `onStatusChange` is a fact about this browser's socket, reported
     * once for the account rather than per row; and the two `risk.kill_switch_*` handlers
     * write `riskState`, which is page-level because the strip, the trigger and the
     * confirmation's review grid all read it — and Requirement 19.1 freezes them where they
     * are. None of the four writes a per-row figure, so none of them fires on a tick.
     */
    return () => {
      if (unsubOpen) unsubOpen();
      if (unsubStatus) unsubStatus();
      if (unsubRiskActivated) unsubRiskActivated();
      if (unsubRiskRecovered) unsubRiskRecovered();
    };
  }, [environment, refetch]);

  /*
   * The two page controls.
   *
   * `handleTimeframeChange` used to be an async second read: it called `getDashboard` again
   * with a different `equity_days` and wrote `equityCurve` from the result, swallowing its
   * own failure into a `console.error`. The period is now a dependency of the one read, so
   * changing it re-asks the whole question and its failure is the page's one failure state.
   */
  const handleEnvironmentChange = useCallback((next) => setEnvironment(next), []);
  const handlePeriodChange = useCallback((next) => setTimeframe(next), []);

  /*
   * MOBILE-RO-03. Which header row the two selectors live in. See the `<PageHeader>` call.
   *
   * `viewport === 'BELOW'` rather than a `window.innerWidth` read of our own: the gate
   * already measures this once, through `matchMedia` with a `resize` fallback, and
   * publishes the answer. A second measurement here could disagree with the one that
   * decided whether this page may render at all.
   *
   * `BELOW` is exactly Tailwind's `md` floor (768px), which is the breakpoint the two
   * `md:` classes in `ds/PageHeader` compile against, so the JS branch and the CSS cannot
   * drift apart about where the row changes.
   */
  const { viewport } = useViewportAccess();
  /*
   * MOBILE-RO-05. NOW THE WHOLE NARROW RANGE, not just the phone.
   *
   * This was `viewport === 'BELOW'`, which handed the selectors back to the 64px row at
   * exactly 768px — and they do not fit there until about 820px, so the LIVE badge was
   * painted over the environment chip group across that 52px band. `TABLET` is included so
   * the selectors stay in the secondary row until `lg`, matching the `lg:hidden` the row
   * itself now carries. Laptop and desktop are unaffected.
   *
   * The name changed with the meaning: it is no longer "is this a phone".
   */
  const isNarrow = viewport === 'BELOW' || viewport === 'TABLET';
  // The read-only tier is still strictly below tablet — a capability question, not a layout
  // one — so controls are withheld on that, never on `isNarrow`.
  const isPhone = viewport === 'BELOW';

  /*
   * Built ONCE and handed to exactly one of `meta` or `secondary`. Defined here rather than
   * inline in both props so that it is structurally impossible to pass it to both and
   * mount two live instances — the hazard the `secondary` prop's doc describes.
   */
  const headerSelectors = (
    <div className="flex items-center gap-3">
      <ChipRadioGroup
        legend="Environment"
        name="environment"
        options={LEDGERS}
        value={environment}
        onChange={handleEnvironmentChange}
      />
      <ChipRadioGroup
        legend="Equity period"
        name="period"
        options={PERIODS}
        value={timeframe}
        onChange={handlePeriodChange}
      />
    </div>
  );

  /*
   * A `handleToggleStrategy` stood here. It called no API: it rewrote `status` and `health`
   * in local state, so pressing Pause left the row reading "paused" while the deployment
   * kept trading, and a refresh silently undid it. That is Requirement 19.4's dead control
   * in its most dangerous form — a risk action that appears to have been taken. Deployment
   * control belongs to `/app/strategies`, which the fleet panel links to.
   */

  // Emergency Halt / Kill Switch Actions (P0.1 / 2D.5)
  const handleConfirmKillSwitchAction = async () => {
    setIsKillSwitchProcessing(true);
    setKillSwitchError(null);
    try {
      if (killSwitchAction === "activate") {
        const res = await riskApi.killSwitch({
          reason: `Emergency manual halt triggered from Dashboard (${environment.toUpperCase()})`
        });
        if (res && res.kill_switch_active) {
          setRiskState(prev => ({
            ...prev,
            kill_switch_active: true,
            risk_level: "blocked"
          }));
          setShowKillSwitchModal(false);
        }
      } else {
        const res = await riskApi.recoverKillSwitch();
        if (res && !res.kill_switch_active) {
          setRiskState(prev => ({
            ...prev,
            kill_switch_active: false,
            risk_level: "low"
          }));
          setShowKillSwitchModal(false);
        }
      }
    } catch (err) {
      console.error("Kill switch operation failed:", err);
      setKillSwitchError(apiErrorMessage(err, "Operation failed. Please check network or risk settings."));
    } finally {
      setIsKillSwitchProcessing(false);
    }
  };

  // The two risk readings the panels below still report. `risk_level` and `risk_score` left
  // with the Risk Guard hero card: both were rendered with a substituted default — `"low"`
  // and `25` for an account nothing had been read for — and neither is a §7.1 field.
  const isCircuitBreakerArmed = riskState?.circuit_breaker_armed ?? true;
  const isKillSwitchActive = riskState?.kill_switch_active ?? false;

  /*
   * The strip's `Resume Trading` affordance.
   *
   * The same three writes the `RESUME TRADING` trigger makes, so the strip and the trigger
   * open ONE confirmation and there is one place the recovery is authorised. It changes no
   * risk-control logic: `killSwitchAction`, `handleConfirmKillSwitchAction` and
   * `riskApi.recoverKillSwitch()` are untouched, and this only asks the existing state
   * machine for the state it already has.
   */
  const openResumeTradingConfirmation = useCallback(() => {
    setKillSwitchAction("recover");
    setKillSwitchError(null);
    setShowKillSwitchModal(true);
  }, []);

  /*
   * The confirmation's `onCancel`, which is the one write the old modal's Cancel button made.
   *
   * `killSwitchError` is deliberately NOT cleared here: the two triggers clear it when they
   * open the dialog, which is where the frozen machine clears it, and clearing it on the way
   * out as well would be a second place that decides when a failure stops being shown.
   * `ds/ConfirmDialog` refuses cancel while `busy`, which is what the old button's
   * `disabled={isKillSwitchProcessing}` did.
   */
  const closeKillSwitchConfirmation = useCallback(() => setShowKillSwitchModal(false), []);

  /*
   * THE PAGE'S THREE RENDERINGS, from the one read's state.
   *
   * `error` and `unauthorised` are the failure: one read failed, so the page has one failure
   * state (§7.1). `empty` is NOT among them — a 2xx that carried no account state is a
   * successful read of nothing, and it renders the four tier-1 markers with their declared
   * reasons rather than a failure the server did not report. `refreshing` keeps the previous
   * figures on screen with `ds/Panel`'s inline affordance, and §11.1 makes it reachable only
   * from `ready`, so it can never be a stale render over a failure.
   */
  const isReading = readState === PANEL_STATES.LOADING
    || readState === PANEL_STATES.IDLE
    || readState === PANEL_STATES.REFRESHING;
  const pageFailed = readState === PANEL_STATES.ERROR
    || readState === PANEL_STATES.UNAUTHORISED;
  const tierOneState = readState === PANEL_STATES.IDLE || readState === PANEL_STATES.LOADING
    ? PANEL_STATES.LOADING
    : (readState === PANEL_STATES.REFRESHING ? PANEL_STATES.REFRESHING : PANEL_STATES.READY);

  /*
   * THE STRIP's TWO RENDERABLE OUTCOMES (Requirement 3.3).
   *
   * `readAnswered` is what separates "nothing was reported" from "nothing has been read
   * yet". `usePanelState` holds `data` at `null` in every state except `ready` and
   * `refreshing`, so a body in hand IS the read having answered — and without this gate the
   * UNMEASURABLE strip would announce that no state was reported while the request was still
   * in flight, which is a claim about the account made before the account was read.
   *
   * The third outcome — states read, none fired — is neither of these two and renders
   * nothing. It is the only outcome that may be silent, and it is still not an all-clear:
   * the page says nothing rather than saying everything is fine.
   */
  const readAnswered = payload !== null && payload !== undefined;

  /**
   * True on the commit where `payload` has arrived and the projection effect has not run yet.
   *
   * The tier-1 figures are derived during render straight off `payload`, so they are correct
   * on that commit; every tier-2 zone reads a projected model and is one commit behind. This
   * is the gap, named once, so `zoneState` and `positionsState` below can both refuse to
   * describe a zone from models that do not belong to the payload on screen.
   */
  const projectionPending = readAnswered && projectedFrom !== payload;
  const conditionFiring = readAnswered && alertCondition.firing;

  /**
   * One tier-2 zone's §11.1 state, from the ONE read's state and whether the zone has rows.
   *
   * `error` is deliberately unreachable: one read means one failure, and that failure is the
   * page-level branch below. So a zone is `loading` while the read is in flight, `empty` when
   * the read succeeded and the zone has nothing — which `ds/Panel` renders as an
   * `ds/EmptyState` and NOT as a table with no rows — and `ready` otherwise. `refreshing`
   * needs children on screen (§11.1), so a zone that had nothing to show falls back to
   * `loading` for the duration.
   *
   * @param {boolean} hasContent
   * @returns {string}
   */
  const zoneState = (hasContent) => {
    if (readState === PANEL_STATES.IDLE || readState === PANEL_STATES.LOADING) {
      return PANEL_STATES.LOADING;
    }
    // The body is in hand and the projection effect has not run for it yet, so this zone's
    // rows are the PREVIOUS read's — or, on a first read, none. `loading` is the honest name
    // for that commit: from the zone's side nothing has arrived, and `empty` here would state
    // that the account holds nothing on the strength of a payload nobody has read. Not
    // `refreshing` either, which §11.1 defines as content on screen with a read behind it,
    // and the content on screen is not this payload's.
    if (projectionPending) return PANEL_STATES.LOADING;
    if (readState === PANEL_STATES.REFRESHING) {
      return hasContent ? PANEL_STATES.REFRESHING : PANEL_STATES.LOADING;
    }
    return hasContent ? PANEL_STATES.READY : PANEL_STATES.EMPTY;
  };

  /*
   * BC-2's two arms, as one state each.
   *
   * The degraded arm outranks everything: it is the one case where `positions` being `[]`
   * must NOT read as an account holding nothing, so the panel goes to `error` — `ds/Panel`
   * renders no children there, so no table exists in the DOM — and the server's own reason
   * is rendered above it. The healthy arm is the ordinary empty/ready pair.
   *
   * `projectionPending` gates the degraded arm for the same reason `zoneState` reads it: on
   * that commit `positionsDegraded` is the PREVIOUS payload's, so a read that recovered would
   * spend a commit reporting the failure it just cleared.
   */
  const positionsState = (positionsDegraded !== null && !projectionPending)
    ? PANEL_STATES.ERROR
    : zoneState(positions.length > 0);

  /*
   * THE FOUR ZONE STATES REQUIREMENT 8 READS, NAMED RATHER THAN INLINED
   *
   * Each was `state={zoneState(...)}` at its call site. They are hoisted because two of this
   * page's renderings now depend on the STATE a zone resolved to and not on whether its list
   * has rows: the fleet panel carries the page's one primary action while it is `empty`, and
   * the three downstream zones collapse while all three are `empty`. Reading `.length` for
   * either would decide during `loading` — before the read has answered — and collapse a
   * panel that has not yet said whether it has anything, which is `zoneState`'s whole subject.
   *
   * `empty` is the only state either condition accepts. A zone that is `error` or
   * `unavailable` is not a zone the trader has nothing in (Requirements 8.3, 19.4), so
   * neither condition can reach one, and `positionsState`'s degraded arm is untouched.
   */
  const strategiesState = zoneState(strategies.length > 0);
  const signalsState = zoneState(signals.length > 0);
  const ordersState = zoneState(executions.length > 0);
  const equityState = zoneState(equityCurve.length > 0);

  /**
   * Requirement 8.1: the fleet panel is the one that carries a primary action, and only on
   * the account Requirement 8.1 describes. With a strategy on the books the fleet panel is
   * reporting rather than asking, and a primary control there would be competing with tier 1.
   */
  const fleetEmpty = strategiesState === PANEL_STATES.EMPTY;

  /**
   * Requirement 8.2: six empty panels minus the three that only echo the first three.
   *
   * All three, not any: with a signal recorded but no fill, "no orders filled" is a fact of
   * its own and belongs on screen beside the signal that produced none.
   */
  const downstreamEmpty = signalsState === PANEL_STATES.EMPTY
    && ordersState === PANEL_STATES.EMPTY
    && equityState === PANEL_STATES.EMPTY;

  /** The top five §7.1 draws. The link beside them is where the rest are. */
  const positionRows = useMemo(() => positions.slice(0, POSITIONS_LIMIT), [positions]);
  const positionCols = useMemo(() => positionColumns(currency), [currency]);
  const orderCols = useMemo(() => orderColumns(currency), [currency]);

  /** The count the server reported, and the reason it gives when it could not take one. */
  const reportedPositionCount = fromNullable(openPositionsCount, reasonOf("openPositionsCount"));
  const activeStrategies = fromNullable(
    strategyCounts?.active ?? null,
    "The server did not report how many strategies are active.",
  );
  const pausedStrategies = fromNullable(
    strategyCounts?.paused ?? null,
    "The server did not report how many strategies are paused.",
  );

  /*
   * The two `health` figures §7.1 names, each read from its declared path.
   *
   * `exchange_api_latency_ms` is genuinely `null` when nothing measured a round trip, and
   * `health.exchange_api_latency_status` reads `"unavailable"` beside it. It renders the
   * marker with the declared reason and NEVER `0 ms`: a zero-latency exchange call is not a
   * thing, so the figure would be read as a claim about a working connection.
   */
  const exchangeLatency = fromNullable(
    firstNumber(systemHealth?.exchange_api_latency_ms),
    reasonOf("exchangeApiLatencyMs"),
  );
  const orderStateSync = fromNullable(
    firstText(systemHealth?.order_state_sync_status),
    "The engine did not report an order-state sync status.",
  );
  /** `exchange.can_trade` — one flag for the ACCOUNT, so it is reported once, not per venue. */
  const canTrade = typeof payload?.exchange?.can_trade === "boolean"
    ? payload.exchange.can_trade
    : null;

  const healthState = zoneState(systemHealth !== null || venues.length > 0);

  /** The ledger's `ds/Panel` / `ds/TradingEnvironmentBadge` environment (§8.2). */
  const panelEnvironment = (LEDGERS.find((entry) => entry.value === environment) ?? LEDGERS[0])
    .environment;

  /*
   * §8.4's review grid for the kill-switch confirmation: three readings, no prose.
   *
   * The ledger's own long form from `design/semantic.js` — the text axis of the distinction
   * the header badge draws in hue, icon and border style — then the two figures that say how
   * much the switch is about to act on. Both are read from the SAME state the panels below
   * render, not recomputed: `strategies.active` and BC-2's `risk.open_positions_count`, each
   * `null` when the server did not report it, which `ConfirmDialog` renders as its
   * not-available marker rather than as a fabricated `0` (its safety decision 3).
   *
   * The `reason` string `riskApi.killSwitch` sends is deliberately NOT a row here. It is
   * built inside `handleConfirmKillSwitchAction`, which is frozen byte for byte, and a second
   * copy of that template in this grid would be free to drift from the sentence actually
   * written to the audit trail.
   */
  const killSwitchReview = useMemo(() => [
    { label: "Execution environment", value: ENVIRONMENT[panelEnvironment]?.long ?? null },
    { label: labelOf("activeStrategyCount"), value: strategyCounts?.active ?? null },
    { label: labelOf("openPositionsCount"), value: openPositionsCount },
  ], [panelEnvironment, strategyCounts, openPositionsCount]);

  return (
    // The page shell, on tokens: `bg-surface-canvas` and `text-content-primary` replace the
    // `#080a0e` / `#e2e8f0` pair this page set by hand, and the `1.25rem 1.75rem` padding
    // becomes `p-5` so the spacing comes from the scale rather than from a literal.
    //
    // Task 3.3's TEMPORARY page-level `font-mono` moved down to the tier-2 grid, which is
    // the part of the page that inherited mono from the old shell wrapper. This component
    // also serves /app/live-trading until task 20.1 gives that route its own page.
    <div className="flex min-w-0 flex-col gap-4 overflow-y-auto bg-surface-canvas p-5 text-content-primary">

      {/* ═══ PAGE CHROME — the title, the environment switch, the period, the refresh ═══
          §7.1's header row. The environment switch and the period are the two inputs of
          the ONE read, which is why both live here rather than beside the figures they
          change: `equity_days` is a parameter of `GET /api/dashboard`, not a chart
          setting. `PageHeader` renders the page's only `<h1>` and, from `environment`,
          the `TradingEnvironmentBadge` that replaces the two hand-styled
          REAL CAPITAL ACTIVE / SIMULATED EXECUTION spans (§8.2). */}
      {/* MOBILE-RO-03. THE TWO SELECTORS MOVE ROWS ON A PHONE, and are rendered in exactly
          ONE of the two slots — never both. Below `md` they go to `PageHeader`'s mobile
          secondary row; at `md` and wider they stay in `meta`, where they have always been,
          so tablet and desktop are unchanged.

          WHY THEY MOVE. The 64px header row has to hold the `<h1>`, the environment badge,
          the subtitle and these two chip groups inside a 284px content column at 390px.
          Something has to lose, and when every box was allowed to shrink the loser was the
          title: "Command Center" rendered as "C..".

          WHY NOT JUST HIDE THEM. Both are READS — which ledger the figures describe, and the
          equity window. The first is the more important of the two: a phone user who cannot
          see whether they are looking at live or paper capital is a safety problem, not a
          layout one. The read-only tier withholds writes; withholding the reader's ability
          to tell which account they are reading would defeat the point of the tier.

          ONE TERNARY, TWO SLOTS, NEVER A DUPLICATE. Passing this to both props would trip
          `standing-prose` (which counts `display:none` text) and would mount two live
          instances. See the `secondary` prop's doc in `ds/PageHeader`. */}
      <PageHeader
        title="Command Center"
        subtitle="Capital, exposure and execution across this account"
        environment={panelEnvironment}
        meta={isNarrow ? undefined : headerSelectors}
        secondary={isNarrow ? headerSelectors : undefined}
        /* MOBILE-RO-03. ICON-ONLY BELOW `md`, and still the same control doing the same
           thing. The word "Refresh" costs about 60px of a 284px row, and with the selectors
           moved to the secondary row this was the last box still squeezing the `<h1>` —
           the title read "Comma..." until the label came off.

           `aria-label` carries the name the visible text used to, so the accessible name is
           unchanged and the button is not reduced to an unlabelled glyph for a screen
           reader. `loadingLabel` still announces the in-flight state.

           NOT WITHHELD, because it is a READ: it re-issues this page's own GETs, which is
           the single most useful thing a phone can do on a monitoring surface. Only writes
           are withheld at this tier. */
        actions={(
          <CommandButton
            intent="secondary"
            icon={RefreshCw}
            loading={isReading}
            loadingLabel="Refreshing"
            onClick={refetch}
            aria-label={isPhone ? 'Refresh' : undefined}
          >
            {isPhone ? undefined : 'Refresh'}
          </CommandButton>
        )}
      />
      {/* ═══ THE KILL SWITCH's TRIGGER (task 19.2b, §8.4, Requirement 19.1) ════════
          ONE control in one of two states, and now the only thing on this row: the
          diagnostics popover that stood beside it is deleted, and the two readings it was
          the only home for are in the System & exchange health panel below (see the module
          docblock for the other three, which that panel already reported).

          Both arms are `ds/CommandButton intent="destructive"`, so the hue, the focus ring,
          the Enter/Space activation and the accessible name come from the primitive instead
          of from an inline `rgba(239,68,68,0.15)` / `#ef4444` pair on a bare `<button>`. The
          intent is `destructive` on both arms because this is one risk control with one
          confirmation surface, and §8.4 puts the kill switch in the destructive inventory;
          `neutral` would paint resuming automated order submission as a routine action.

          The three writes each arm makes are the frozen ones, copied across unchanged: the
          arm's own `killSwitchAction`, `killSwitchError` cleared so a previous failure is not
          shown against a new attempt, and the confirmation opened. Which trigger sets which
          is exactly as it was. */}
      {/* MOBILE-RO-03. BOTH ARMS ARE DISABLED BELOW `md`, WITH THE REASON STATED.
          
          This control was fully operable-LOOKING on a phone and could not actually work.
          Pressing it opened the confirmation, and only AFTER the trader confirmed did
          `assertMutationAllowed` refuse the write — a refusal delivered at the worst
          possible moment, after they believed they had acted. The read-only strip at the
          top of the shell already says that stopping actions are withheld at this width;
          this makes the two agree.
          
          DISABLING CHANGES NOTHING ABOUT WHAT IS POSSIBLE. The interceptor refuses this
          write at this width either way, and the server remains the authoritative boundary.
          What changes is honesty: the button now reports the state it is already in, rather
          than inviting an action it will then decline. This is Requirement 19.4's rule about
          controls that cannot do what they offer, applied to the most consequential control
          on the page.
          
          `disabledReason` is mandatory alongside `disabled` — `CommandButton` throws
          without it (Requirement 15.3) — and it names the width, not a vague
          "unavailable", so the trader knows the remedy is a bigger screen.
          
          NOT HIDDEN. A trader who knows this control exists must still find it, and learn
          why it is unavailable here, rather than conclude the kill switch is gone. */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!isKillSwitchActive ? (
          <CommandButton
            intent="destructive"
            icon={ShieldAlert}
            disabled={isPhone}
            disabledReason={
              isPhone
                ? 'Halting trading needs a screen at least 768px wide. Open the terminal on a tablet or larger.'
                : undefined
            }
            onClick={() => {
              setKillSwitchAction("activate");
              setKillSwitchError(null);
              setShowKillSwitchModal(true);
            }}
          >
            EMERGENCY HALT
          </CommandButton>
        ) : (
          <CommandButton
            intent="destructive"
            icon={AlertOctagon}
            disabled={isPhone}
            disabledReason={
              isPhone
                ? 'Resuming trading needs a screen at least 768px wide. Open the terminal on a tablet or larger.'
                : undefined
            }
            onClick={() => {
              setKillSwitchAction("recover");
              setKillSwitchError(null);
              setShowKillSwitchModal(true);
            }}
          >
            RESUME TRADING
          </CommandButton>
        )}
      </div>

      {/* ═══ THE KILL SWITCH's CONFIRMATION — `ds/ConfirmDialog` (§8.4) ════════════
          The hand-rolled `position: fixed` div this replaces had no focus trap, no Escape,
          no `role="dialog"`, no `aria-modal`, no registry claim, a `z-index: 1000` outside
          the token scale, and initial focus wherever the browser put it — which on this
          surface means a trader who opened the halt and hit Enter out of habit could reach
          `Yes, HALT TRADING IMMEDIATELY`. `ConfirmDialog` puts initial focus on CANCEL and
          gates confirm in two independent places (its `disabled` attribute AND a guard
          inside its handler), which is what makes the acknowledgement a precondition rather
          than a rendering. It held 23 of this page's 24 remaining colour literals.

          `onConfirm` is `handleConfirmKillSwitchAction`, unchanged and still the only caller
          of either `riskApi` method. This component issues no request and knows nothing about
          the switch (Requirement 19.1).

          THE LEDGER, ON FOUR AXES INSTEAD OF ONE HUE. `environment` makes the dialog render
          `ds/TradingEnvironmentBadge variant="strip"` in its header, so live and paper differ
          in hue, label, icon AND border style (§8.2, Requirement 8.5). The modal drew that
          distinction with one `#10b981` / `#818cf8` ternary on the words
          `LIVE TRADING (REAL CAPITAL)` and `PAPER SIMULATION`; the review grid below states
          `design/semantic.js`'s own long form for the resolved ledger, so the distinction
          survives in prose for a trader who cannot tell the two hues apart.

          THE ACKNOWLEDGEMENT IS ON THE HALT ONLY. §8.4 gives one to "Activate kill switch"
          and to nothing that is reversible; recovery is reversible by the halt itself. Off
          the halt arm there is no acknowledgement object at all — it is not constructed and
          hidden, it does not exist (§8.4's own reading of "SHALL NOT display"). */}
      <ConfirmDialog
        open={showKillSwitchModal}
        onCancel={closeKillSwitchConfirmation}
        onConfirm={handleConfirmKillSwitchAction}
        intent="destructive"
        title={KILL_SWITCH_TITLE[killSwitchAction]}
        environment={panelEnvironment}
        description={killSwitchAction === "activate"
          ? HALT_DESCRIPTION[panelEnvironment]
          : RECOVER_DESCRIPTION}
        review={killSwitchReview}
        acknowledgement={killSwitchAction === "activate"
          ? HALT_ACKNOWLEDGEMENT[panelEnvironment]
          : undefined}
        confirmLabel={KILL_SWITCH_CONFIRM_LABEL[killSwitchAction]}
        cancelLabel="Cancel"
        /* `isKillSwitchProcessing`, unchanged, expressed as the dialog's in-flight state:
           both actions disable and Escape goes inert, because cancelling cannot un-send a
           POST already on the wire and closing the dialog would hide its outcome. */
        busy={isKillSwitchProcessing}
        busyLabel="Processing…"
      >
        {/* `killSwitchError` is already the message the server sent — the frozen `catch`
            reads `err?.response?.data?.message` before `err?.message` — so it goes through
            `ds/Alert` rather than through the dialog's `error` prop. That prop renders
            `translateError`, which by design never reads `error.message` (Requirement 14.4),
            and handing it a string would replace the server's own account of why the switch
            did not move with generic copy. This is `pages/Strategies.jsx`'s treatment of
            `deployError`, for the same reason. */}
        {killSwitchError === null || killSwitchError === undefined ? null : (
          <Alert
            severity="error"
            title="The kill switch did not move"
            data-testid="kill-switch-error"
          >
            {killSwitchError}
          </Alert>
        )}
      </ConfirmDialog>

      {/* ═══ THE ONE FAILURE STATE (§7.1, Requirements 3.6, 14.5) ══════════════════
          One read means one failure, so the whole body is replaced by ONE `ds/ErrorState`
          with retry rather than by a per-panel error in each zone: per-panel errors would
          imply independent reads that do not exist. Because this is a branch and not a
          banner, no zone, table or figure exists in the DOM at all while the read is
          broken — there is no markup that could render the previous payload under an error
          indicator. `ds/ErrorState` reads only `translateError` output, and offers the
          retry only when the failure is retryable (a 503 is; an expired session is not). */}
      {pageFailed ? (
        <ErrorState
          error={readError}
          context="dashboard"
          onRetry={refetch}
          data-region="page-error"
        />
      ) : (
        <>

      {/* ═══ THE REQUIREMENT 3.3 ALERT STRIP (task 19.2 part A) ════════════════════
          ABOVE tier 1 and OUTSIDE both tier containers. `design/pageHierarchy.js` registers
          `alertCondition` as UNTIERED for that reason: Requirement 3.3 puts the strip above
          the primary figures, so any tier number would make Property 4 false — tier 2
          precedes tier 1 in document order, and tier 1 would put a conditional full-width
          band inside the single four-figure container Requirement 3.4 is about. The
          `data-region` makes the placement decidable from the DOM rather than from this JSX.

          The three bands this replaces were hand-painted: a `rgba(239,68,68,0.15)` /
          `#ef4444` kill-switch strip, a `rgba(234,179,8,0.15)` / `#eab308` circuit-breaker
          strip, and one `alert.severity === "critical" ? … : …` ternary per insight row.
          `ds/Alert` takes the hue, the icon, the border style and — the part that matters —
          the live-region role from `severity`, so the assertive/polite choice is no longer
          made by whichever branch of a ternary drew the border (Requirement 16.2).

          THE FIRST TWO BANDS ARE `riskState` READINGS, NOT THE DERIVED CONDITION. They are
          NOT folded into `deriveAlertCondition`: `risk.kill_switch_active` and
          `risk.circuit_breaker_armed` are not among the three declared inputs, and adding
          them would be the fourth arm `pageFields`' `alertCondition` entry rules out and
          would make `summary` state something the derivation never computed. They stay here,
          each as its own alert, because they are the two conditions carrying this page's only
          live risk affordances — the `Resume Trading` path into the existing confirmation, and
          the page's only link to `/app/risk`, which task 19.1b's removal of the Risk & Safety
          Matrix promised would still exist. Neither reading's derivation is touched. */}
      {(isKillSwitchActive || !isCircuitBreakerArmed || conditionFiring) && (
        <div className="flex min-w-0 flex-col gap-2">

          {isKillSwitchActive ? (
            <Alert
              severity="critical"
              title="Emergency kill switch active — all executions halted"
              action={{ label: "Resume Trading", onClick: openResumeTradingConfirmation }}
              data-region="kill-switch-active"
            >
              Every algorithmic order placement is blocked until the switch is released.
            </Alert>
          ) : null}

          {isCircuitBreakerArmed ? null : (
            <Alert
              severity="warning"
              title="Risk circuit breaker triggered"
              action={{ label: "Review Risk Settings", to: "/app/risk" }}
              data-region="circuit-breaker"
            >
              {/* The old copy read "Daily loss threshold or max drawdown reached", which
                  named a cause the response does not carry: `circuit_breaker_armed` is one
                  boolean and says nothing about which limit moved. */}
              The engine reports the breaker is no longer armed. It did not report which limit
              was reached, so the account&apos;s risk settings are where to look.
            </Alert>
          )}

          {conditionFiring ? (
            <Alert
              severity={CONDITION_SEVERITY}
              title={alertCondition.summary}
              data-region={ALERT_CONDITION_REGION}
              data-alert-condition="firing"
            >
              <ul className="flex min-w-0 flex-col gap-1">
                {firedArms.map((arm) => {
                  const detail = armDetail(arm);
                  return (
                    /* The subjects, then the server's OWN status spellings — a trader reads
                       the word the subsystem used, not one this client chose. */
                    <li key={arm.arm} data-alert-arm={arm.arm} className="min-w-0">
                      {detail === null ? arm.summary : `${arm.summary}: ${detail}`}
                    </li>
                  );
                })}
              </ul>
            </Alert>
          ) : null}

          {/* The `unevaluable` band ("No exchange, strategy or execution state was
              reported… Nothing was checked, so nothing is known.") is no longer rendered,
              at the owner's request: it appeared on every fresh account with nothing
              connected yet, and read as an error. Its absence is NOT an all-clear — no
              green "all healthy" band is shown in its place, and a firing condition above
              is unaffected. */}
        </div>
      )}

      {/* ═══ TIER 1 — Requirements 3.1 and 3.4 (task 19.1) ═════════════════════════
          ONE container, four figures, and no second row of equally-weighted cards.

          Requirement 3.4 is satisfied STRUCTURALLY, not by review: the row is rendered by
          walking `design/pageHierarchy.js`'s tier-1 list, so a figure cannot appear here
          without being declared and cannot be declared twice; `Metric tier={1}` appears
          nowhere else on this page; and `data-page-tier="1"` marks the single container
          Property 4 (task 19.5) asserts every tier-1 figure is inside.

          The five hero cards this replaces were Total Equity, Available Liquidity, Today's
          Total P&L, Market Exposure and Risk Guard State — five equally weighted cards in a
          `repeat(auto-fit, minmax(200px, 1fr))` grid that wrapped to a second row below
          about 1100px, which is the two-rows-of-tier-1 arrangement Requirement 3.4 rules
          out. Liquidity and exposure are §7.6's figures and are on Portfolio; the risk guard
          state stays on this page in the Risk & Safety panel below, where it was already
          reported. Every figure that was `?? 0` is now a declared `Reported<T>`: absent
          renders the marker with the field's own reason, never a zero (Requirement 14.5). */}
      <Panel
        title="Account summary"
        money
        environment={panelEnvironment}
        state={tierOneState}
        loading={{ kind: "skeleton-metric", rows: 1, columns: 4 }}
        data-region="tier-1"
      >
        <div
          {...{ [TIER_PAGE_ATTRIBUTE]: PAGES.DASHBOARD, [TIER_ATTRIBUTE]: 1 }}
          /* Four figures across at every width meant four ~180px columns at 1024px,
             where "CURRENT DRAWDOWN" wrapped to two lines beside three that did not.
             Two-up below xl keeps each label on one line; the four-across reading
             returns at the width that fits it. The figures, their order and their
             tier-1 container are unchanged — Requirement 3.4 and Property 4 (task 19.5)
             both key off this single `data-page-tier="1"` element, not its columns. */
          /* MOBILE-RO-04. ONE FIGURE PER ROW ON A PHONE.
             
             `grid-cols-2` here gave each cell 117px at 390px, and a tier-1 currency figure
             needs up to 202px: "Portfolio value 128,450.75 USDT" overflowed its own box by
             85px, "Total P&L" by 68px and "Today's P&L" by 51px, so each was painted over
             its neighbour. The boxes tiled correctly — it was the GLYPHS that collided,
             which is why no width or overflow metric reported it and why every empty-state
             screenshot looked fine: an unpopulated cell renders "—" and fits anything.
             
             NOT SOLVED BY `truncate`. An ellipsised balance is a misread balance, and this
             is the tier the account's money is reported in. The cell gets the width instead.
             
             `sm:` restores the two-up reading at 640px, where 2×~290px cells hold a figure
             comfortably, so only the phone pays for this. The `xl:grid-cols-4` reading and
             the `data-page-tier="1"` container are untouched — Requirement 3.4 and Property
             4 key off that element, not its column count. */
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          {TIER_ONE.map(({ key, label }) => {
            const { format, precision } = TIER_ONE_FORMAT[key];
            return (
              <Metric
                key={key}
                tier={1}
                label={label}
                value={tierOne[key]}
                format={format}
                precision={precision}
                // The denomination as the server reported it, and only beside a real figure.
                unit={format === "currency" ? currency ?? undefined : undefined}
                hint={fieldEntry(key)?.tooltip ?? undefined}
              />
            );
          })}
        </div>
      </Panel>

      {/* ═══ TIER 2 — Requirements 3.2, 3.5, 14.5 (task 19.1 part B) ════════════════
          §7.1's five regions, in ONE container that follows tier 1 in document order:
          active strategies, open positions, system & exchange health, recent signals,
          recent orders, and the equity curve. Every region is a `ds/Panel` driven by the
          ONE read's state through `zoneState`, so a region with nothing in it says so
          (Requirement 14.1) instead of rendering a table with no rows or a figure at `0`.

          Each declared field carries `data-region` spelled as its `pageFields` key, so
          "the declared element rendered, and it rendered below tier 1" is decidable from
          the DOM (Property 4, task 19.5). §7.1 has no tier 3 and none is invented.

          The eight hand-styled zone shells this replaces each set their own `#0c1017`
          background, `#1e293b` border, radius and padding, and each drew its own heading
          and "view all" button; the page-level `font-mono` that held them together is gone
          too, because `ds/DataTable` puts mono on the numeric columns that should carry it
          and nowhere else. */}
      <div
        {...{ [TIER_PAGE_ATTRIBUTE]: PAGES.DASHBOARD, [TIER_ATTRIBUTE]: 2 }}
        className="flex min-w-0 flex-col gap-4"
      >

        {/* ── ROW 1: the fleet, the positions, the venues ───────────────────────────
            `grid-cols-4` was unconditional, so the 1|2|1 split held at EVERY width.
            At 1024px that gives the two outer panels ~200px each, which is why
            `Panel`'s header (`truncate`, Panel.jsx) rendered the right-hand title as
            "System & exchang…" and the metric labels inside it wrapped onto three
            lines. Below about 900px the `col-span-2` middle cell cannot hold the
            positions table and the row overflows horizontally.

            So the dense split is now scoped to `xl` (80rem/1280px) and the row stacks
            to one full-width column below it. Stacking rather than an intermediate
            two-column step is deliberate: DOM order here is strategies → positions →
            health, and a 2-column grid would place the `col-span-2` positions panel on
            its own row, leaving an empty cell beside strategies and another beside
            health — reintroducing exactly the dead space this task removes.

            `lg:`/`xl:` rather than the `--breakpoint-laptop`/`-desktop` tokens because
            those tokens are read through `var()` (see tokens.css) and the 167 existing
            responsive classes in `src/` are all built on Tailwind's own scale. */}
        <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-4">

          {/* ── ACTIVE STRATEGIES — `strategies.active`, `.paused`, `.items[].status` ──
              `items` IS the fleet: the aggregation service builds `total` as
              `len(strategies)` and `items` as the same list, so a "total" figure beside
              the rows would be the same count said twice. An empty `items` is therefore
              the empty state rather than a row of zeros — "nothing is trading this
              account" is the whole of what `active: 0` means, said in words a trader can
              act on. */}
          <Panel
            title={labelOf("activeStrategyCount")}
            state={strategiesState}
            loading={{ kind: "skeleton-cards", rows: 3 }}
            empty={STRATEGIES_EMPTY}
            /* THE PAGE'S ONE PRIMARY ACTION (Requirement 8.1, task 12.6). See the note
               beside `DOWNSTREAM_FIELDS` for why this action and not one of the other five.

               `ds/CommandButton intent="primary"` is the only "this is the next thing to do"
               the design system publishes — `data-ds-intent` on the rendered control — and it
               is published as an attribute rather than inferred from a class string, which is
               what makes "exactly one" countable in `freshAccount.test.jsx`. `to` rather than
               `onClick={() => navigate(...)}`: this is a navigation, so it belongs in the DOM
               as a link and announces where it goes, which is `PanelLink`'s argument and the
               reason `ui/Button`'s `to` exists. No new intent, no new variant, no new
               primitive (Requirement 17.2).

               "Manage strategies" is NOT displaced by it. A fresh account manages nothing, but
               removing a control because it currently has little to do is how a page loses a
               route (Requirements 16.2-16.5), so both stand and only one is emphasised. */
            actions={(
              <>
                {fleetEmpty ? (
                  <CommandButton intent="primary" icon={Plus} to="/app/builder">
                    New strategy
                  </CommandButton>
                ) : null}
                <PanelLink to="/app/strategies" aria-label="Manage strategies">Manage</PanelLink>
              </>
            )}
            data-region="activeStrategyCount"
          >
            <div className="mb-4 grid grid-cols-2 gap-4">
              <Metric
                tier={2}
                label={labelOf("activeStrategyCount")}
                value={activeStrategies}
                format="integer"
                hint="Strategies the server reports as active on this account."
              />
              <Metric
                tier={2}
                label="Paused strategies"
                value={pausedStrategies}
                format="integer"
                hint="Strategies the server reports as paused. A paused strategy holds its
                  positions and stops acting on signals."
              />
            </div>

            {/* One row per deployment. `ds/StrategyStatus` takes the server's `status` and
                `health` verbatim and says "Status not reported" for an absent one — the
                `|| "paused"` / `|| "idle"` defaults this list used to substitute claimed a
                running strategy was stopped. */}
            {/* BOUNDED HEIGHT, NOT A TRUNCATED LIST (task 02 — dashboard layout).
                This list was unbounded, and it is the only region on the page whose
                height grows with account size: one `<li>` per deployment at ~52px, so
                an account with 13 strategies made this panel ~900px tall. Row 1 is a
                grid, and a grid row is as tall as its tallest cell, so that one list
                stretched "Open positions" and "System & exchange health" to ~900px of
                mostly empty panel beside it — and pushed Recent signals, Recent orders
                and the equity curve a full screen below the fold.

                `max-h-72` with `overflow-y-auto` bounds the REGION, not the DATA: every
                deployment is still rendered and still reachable, which is why this is
                preferred over showing the top five. The "top five + link" shape the
                positions panel uses is right THERE because the full ledger is another
                page's subject; here the panel IS the fleet, and silently dropping eight
                of thirteen strategies from the one place that lists them would be a
                change in what the page reports, not in how it is laid out.

                `pr-1` keeps the scrollbar off the card borders. The scroll container is
                the list rather than the panel so the two count metrics above stay put
                while the fleet scrolls under them. */}
            <ul className="flex min-w-0 flex-col gap-2 max-h-72 overflow-y-auto pr-1">
              {strategies.map((strategy) => (
                <li
                  key={strategy.id}
                  className="flex min-w-0 flex-col gap-1 rounded-sm border border-line-subtle bg-surface-inset px-3 py-2"
                >
                  <div className="flex min-w-0 items-baseline justify-between gap-2">
                    <span className="truncate text-body font-semibold text-content-primary">
                      {strategy.name === null ? (
                        <NotAvailableMarker
                          label="Strategy name"
                          reason="This deployment reported no name."
                        />
                      ) : strategy.name}
                    </span>
                    {strategy.market === null ? null : (
                      <span className="shrink-0 font-mono text-micro text-content-secondary">
                        {strategy.market}
                      </span>
                    )}
                  </div>
                  {/* The badge and the failure sentence are the live pair, so they are ONE
                      memoised leaf subscribing to `STRATEGY_STATUS` for this deployment
                      (task 19.3). The `<li>` around it holds the structural half — that
                      this strategy exists, and what it is called — which only a read
                      changes. */}
                  <LiveStrategyState
                    strategyId={strategy.id}
                    environment={environment}
                    syncedAt={syncedAt}
                    status={strategy.status}
                    health={strategy.health}
                    errorMessage={strategy.errorMessage}
                  />
                </li>
              ))}
            </ul>
          </Panel>

          {/* ── OPEN POSITIONS — BC-2's two arms, then the top five ───────────────────
              The wrapper is the region: it renders in BOTH arms, carries the read state as
              an attribute, and holds the degraded alert ABOVE the panel so the server's
              account of the failure precedes the panel it explains. */}
          <div
            /* `xl:col-span-2` matches the row's breakpoint above: below xl the row is a
               single column and a span would be meaningless. `gap-4` rather than the
               `gap-3` this carried, so the distance between the degraded alert and the
               panel it explains equals every other gap on the page — this was the one
               12px gap in a 16px layout. */
            className="flex min-w-0 flex-col gap-4 xl:col-span-2"
            data-region="positionsDegraded"
            data-positions-read={positionsDegraded === null ? "complete" : "degraded"}
          >
            {positionsDegraded === null ? null : (
              <Alert
                severity="warning"
                title="The server could not read your open positions"
                action={{ label: "Try again", onClick: refetch }}
                data-region="positions-degraded"
              >
                {/* Verbatim, and not paraphrased: the server knows which environment failed
                    and why, `translateError` carries no free-form message by design
                    (Requirement 14.4), and this is the only place that account reaches the
                    screen. Without it, `positions: []` and a failed read look identical. */}
                {positionsDegraded}
              </Alert>
            )}

            <Panel
              /* The other two panels in row 1 are direct grid children, so the grid's
                 default `align-items: stretch` already squares their bottoms off against
                 the row. This one is nested inside the wrapper above (it has to be — the
                 degraded alert sits above it), and a flex child sizes to its content, so
                 without `flex-1` it ended short and the row's three cards finished at two
                 different heights. */
              className="flex-1"
              title={labelOf("openPositions")}
              money
              environment={panelEnvironment}
              state={positionsState}
              loading={{ kind: "skeleton-table", rows: 5, columns: 8 }}
              empty={POSITIONS_EMPTY}
              // No error object to translate: nothing rejected. `ds/ErrorState` renders the
              // `dashboard` context copy beneath the server's own reason above.
              error={{ error: null, context: "dashboard", onRetry: refetch }}
              actions={
                // PORTFOLIO-REMOVED-01: the full positions list (with close/flatten) is the
                // trading page of the ledger this panel is showing.
                environment === "paper"
                  ? <PanelLink to="/app/paper-trading">View all in Paper Trading</PanelLink>
                  : <PanelLink to="/app/live-trading">View all in Live Trading</PanelLink>
              }
              data-region="openPositions"
            >
              <div className="mb-4">
                <Metric
                  tier={2}
                  label={labelOf("openPositionsCount")}
                  value={reportedPositionCount}
                  format="integer"
                  hint="The count the server reported. It is `null` — never zero — when the
                    positions could not be read, because a count of zero is the
                    safest-looking figure a broken read could publish."
                  data-region="openPositionsCount"
                />
              </div>

              {/* The top five §7.1 draws, in the order the server returned them. The
                  remaining rows are the trading page's, which is what the link above is
                  for — a truncated list with no way to the rest is a truncated list. */}
              <DataTable
                columns={positionCols}
                rows={positionRows}
                getRowId={(row) => row.id}
                /* WHAT THE P&L CELL READS THAT THE PROJECTION DOES NOT CARRY (§13.2c).
                   `observe`'s RESULT is what the row memo compares — the closure's identity
                   is not — so this may be rebuilt every render and still re-renders a `<tr>`
                   only when one of the named values actually moved. All three change on a
                   REST read and none of them on a tick, which is the point: the tick is
                   `LivePositionPnl`'s to receive, one text node below this row. */
                observe={(row) => ({
                  // Not a projected column, so the cell that shows it beside the P&L has to
                  // name it or risk holding a figure nothing observed changing.
                  unrealisedPnlPct: row.unrealisedPnlPct,
                  // Page state, not row state: the ledger a frame must name to be read, and
                  // the read floor a frame must not predate.
                  environment,
                  syncedAt,
                })}
                caption={currency
                  ? `Open positions, ${panelEnvironment} account, in ${currency}`
                  : `Open positions, ${panelEnvironment} account`}
                density="compact"
                totalCount={positionRows.length}
              />
            </Panel>
          </div>

          {/* ── SYSTEM & EXCHANGE HEALTH — the measured figures, then the venues ───── */}
          <Panel
            title="Exchange health"
            state={healthState}
            loading={{ kind: "skeleton-cards", rows: 3 }}
            empty={HEALTH_EMPTY}
            actions={<PanelLink to="/app/exchange" aria-label="Manage exchange connections">Manage</PanelLink>}
            data-region="exchangeHealth"
          >
            <div className="mb-4 grid grid-cols-2 gap-4">
              <Metric
                tier={2}
                label={labelOf("exchangeApiLatencyMs")}
                value={exchangeLatency}
                format="integer"
                unit="ms"
                hint="A measured round trip to the exchange API. Absent means nobody has
                  measured one — not that the link is instant."
                data-region="exchangeApiLatencyMs"
              />
              <Metric
                tier={2}
                label={labelOf("orderStateSync")}
                value={orderStateSync}
                format="raw"
                hint="Whether the engine's order records are in step with the exchange's."
                data-region="orderStateSync"
              />
            </div>

            {/* ── THE THREE ACCOUNT-WIDE STATES ─────────────────────────────────────
                `exchange.can_trade` is ONE flag for the account, not one per venue, so it
                is reported once here rather than as a chip on every row — which would read
                as a per-venue permission the response does not carry.

                The stream and the breaker are what task 19.2b folded out of the diagnostics
                popover. They are here because this panel is where §7.1 puts account-wide
                health, and they are the only two of that popover's five rows that were not
                already reported from the declaration: latency and order-state sync are the
                two `ds/Metric`s above, and the venue count is the list below. Both of the
                readings that moved are `ds/StatusBadge`, so the hue comes from
                `design/semantic.js` through the state word rather than from a ternary
                picking a hex. */}
            {/* `mb-4` to match every other vertical gap in this panel and on the page;
                this was the one 12px step in a 16px rhythm. */}
            <div className="mb-4 flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2">
              <HealthReading label="Trade permission" reading="canTrade">
                <StatusBadge
                  state={canTrade === true ? "ok" : (canTrade === false ? "blocked" : "unknown")}
                  label={canTrade === true
                    ? "Can trade"
                    : (canTrade === false ? "Cannot trade" : "Not reported")}
                  size="sm"
                />
              </HealthReading>

              {/* The client's own state word, verbatim and humanised by `ds/StatusBadge`.
                  The popover printed `"Live Connected" : "Reconnecting..."`, which claimed a
                  retry was under way for `error` and for `failed` — the two states where the
                  client has stopped trying. */}
              <HealthReading label="Real-time stream" reading="realtimeStream">
                <StatusBadge state={wsStatus} size="sm" />
              </HealthReading>

              {/* `Armed / 0 Breaches` was the popover's label for the armed case. The breach
                  count is dropped, not carried: no field in the response reports one, so the
                  `0` was a figure the server never sent (Requirement 14.5). */}
              <HealthReading label="Risk circuit breaker" reading="circuitBreaker">
                <StatusBadge
                  state={isCircuitBreakerArmed ? "ok" : "error"}
                  label={isCircuitBreakerArmed ? "Armed" : "Triggered"}
                  size="sm"
                />
              </HealthReading>
            </div>

            {venues.length === 0 ? (
              <EmptyState {...HEALTH_EMPTY} />
            ) : (
              <>
                <ul className="flex min-w-0 flex-col gap-2">
                  {venues.map((venue) => (
                    <li
                      key={venue.id}
                      className="flex min-w-0 flex-col gap-1 rounded-sm border border-line-subtle bg-surface-inset px-3 py-2"
                    >
                      {/* The venue's own leaf, subscribing to `exchange_health` filtered to
                          this `exchange_id` (task 19.3) for `last_sync` only.
                          `connectionState` and `latencyMs` come from the structural REST read
                          (`toVenueRow`): `dashboard_aggregation_service.get_exchange_data`
                          now measures both per venue, so `ds/ExchangeStatus` renders them as
                          readings and falls back to its own "not reported" markers only
                          where the probe genuinely measured nothing. See the module
                          docblock. */}
                      <LiveVenueHealth
                        exchangeId={venue.id}
                        exchange={venue.exchange ?? venue.id}
                        connectionState={venue.status}
                        latencyMs={venue.latencyMs}
                        environment={environment}
                        syncedAt={syncedAt}
                        lastSync={venue.lastSync}
                      />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Panel>
        </div>

        {/* ── ROWS 2 AND 3, IN PLACE OR BEHIND ONE DISCLOSURE ─────────────────────────
            Requirement 8.2 caps simultaneously-visible `empty` panels at three; row 1 is
            already three. So when — and only when — all three of these have nothing, the
            three go behind `ds/Accordion` and row 1 is what a fresh account reads: the
            strategy to build, the exposure it would open, and the venue it would need. The
            three collapsed panels keep their state, their copy and their action, one keypress
            away. See `DOWNSTREAM_FIELDS` for why these three and not another three. */}
        <DownstreamZones collapsed={downstreamEmpty}>

        {/* ── ROW 2: what the engine decided, and what the venue filled ───────────────
            Two panels rather than the one box §7.1 draws, because signals and orders are
            two lists that arrive and empty independently: one panel would have to pick a
            single §11.1 state for both, and the first empty list would either suppress the
            other or be described by a message that is only true of half the panel. */}
        {/* Two tables side by side needs width for both: at 1024px each got ~470px and
            the signal column ("Signal BUY: BTC/USDC on BINANCE (Risk: APPROVED)") had no
            room beside its timestamp. They pair from `lg` up and stack below it. */}
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">

          <Panel
            title={labelOf("recentSignals")}
            state={signalsState}
            loading={{ kind: "skeleton-table", rows: 5, columns: 2 }}
            empty={SIGNALS_EMPTY}
            actions={<PanelLink to="/app/signal-trace">Open Signal Trace</PanelLink>}
            data-region="recentSignals"
          >
            <DataTable
              columns={SIGNAL_COLUMNS}
              rows={signals}
              getRowId={(row) => row.id}
              caption="Recent signals, most recent first"
              density="compact"
              totalCount={signals.length}
            />
          </Panel>

          <Panel
            title={labelOf("recentOrders")}
            money
            environment={panelEnvironment}
            state={ordersState}
            loading={{ kind: "skeleton-table", rows: 5, columns: 6 }}
            empty={ORDERS_EMPTY}
            actions={<PanelLink to="/app/trades">Open trade history</PanelLink>}
            data-region="recentOrders"
          >
            <DataTable
              columns={orderCols}
              rows={executions}
              getRowId={(row) => row.id}
              caption={currency
                ? `Recent order executions, ${panelEnvironment} account, in ${currency}`
                : `Recent order executions, ${panelEnvironment} account`}
              density="compact"
              totalCount={executions.length}
            />
          </Panel>
        </div>

        {/* ── ROW 3: the equity curve ─────────────────────────────────────────────────
            One `ds/Chart`, imported lazily, behind its own `memo` and `Suspense`
            boundaries. The period that selects the window is in `PageHeader`, because
            `equity_days` is a parameter of the page's ONE read and not a chart setting:
            the in-panel selector this replaces issued a SECOND `getDashboard` and wrote
            the series from it, which is two reads and two failure surfaces for one
            figure. */}
        <Panel
          title={labelOf("equityCurve")}
          money
          environment={panelEnvironment}
          state={equityState}
          loading={{ kind: "skeleton-chart" }}
          empty={EQUITY_EMPTY}
          data-region="equityCurve"
        >
          <EquityCurveChart rows={equityCurve} currency={currency} />
        </Panel>

        </DownstreamZones>
      </div>

        </>
      )}

    </div>
  );
}
