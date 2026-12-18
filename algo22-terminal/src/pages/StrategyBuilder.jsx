/**
 * StrategyBuilder.jsx — the authoring surface: palette, canvas, inspector, status strip.
 *
 * This file is where tasks 3.4, 3.6 and 3.9 land, and they land together because they are
 * one change wearing three names:
 *
 * * **3.4 — one serializer.** `src/utils/dagSerializer.js` and the inline
 *   `serializeReactFlowToDAG` that used to shadow it are gone. Every graph that leaves this
 *   page goes through `lib/canonicalGraph.js` (`toCanonical`), and every graph that arrives
 *   comes back through `fromCanonical`. The old serializers filtered on `node.type` and
 *   dropped every DATA, MATH and FEATURE_ENGINEERING node (SB-05); `toCanonical` emits every
 *   node of every category and *raises* rather than dropping one.
 * * **3.6 — one block catalogue.** The palette is rendered from the registry response
 *   (`lib/registryClient.js` → `GET /api/strategy-operations/registry/blocks`), grouped by
 *   `categories[].order`, so all seven categories populate (SB-03, SB-04). The deprecated
 *   `GET /api/strategies/blocks` call is gone, and so are the fail-closed
 *   `blockRegistry.BlockRegistry` shims that stood in for it. On any registry failure the
 *   palette shows an error panel with a retry button and **zero** block entries. There is no
 *   local fallback list: that fallback is the drift mechanism behind SB-03 and SB-04.
 * * **3.9 — no market or exchange identity invented on the save path.** `exchange: "binance"`,
 *   `|| "BTC/USDT"`, `|| "15m"` and the `ccxt_asset_feed` node lookup are gone. `symbol` and
 *   `timeframe` are read from the DATA node's own validated params, and a save with either
 *   unset fails with a structured issue naming the node and the field (SB-06).
 *
 * * **3.10 — the backend's verdict, on the canvas.** Every semantic edit marks the graph
 *   unvalidated at once and schedules one `POST /api/strategies/validate` 400 ms after the
 *   last edit (Requirement 8.10). The report that comes back marks each node and each edge
 *   it names with that node's or edge's severity and issue count, its `fix_hint` text is
 *   rendered verbatim, and an issue naming neither a node nor an edge is rendered as a
 *   graph-level issue rather than dropped (Requirements 8.8, 8.9). The state machine and its
 *   projections live in `lib/graphValidation.js`; this file owns the timer, the request and
 *   the write-back onto the canvas.
 *
 *   Two rules that matter more than they look:
 *   - A response is only accepted when both its request id **and** the graph key it was
 *     issued for still match, so an edit made while a request is in flight invalidates that
 *     request's answer instead of letting a stale report mark a newer graph.
 *   - The backend is authoritative. While a report describes the graph on the canvas, the
 *     local advisory checks in `ValidationContext` are not rendered at all, so the author is
 *     never shown two verdicts that disagree.
 *
 * Why they cannot ship separately: `toCanonical` reads `block_id` and `category` from
 * `data.block_id` / `data.category` and raises `BLOCK_ID_MISSING` / `CATEGORY_MISSING` rather
 * than guessing. Nodes only carry those fields because the palette now stamps the registry
 * descriptor onto every node it creates. Re-pointing the save path without the palette change
 * would raise on every save.
 *
 * * **24.7 — review mode below `LAPTOP`.** One boolean, `reviewMode`, read from
 *   `shell/ResponsiveGate`'s published `access` and never re-derived from a width here. It
 *   collapses the palette track to a disabled trigger, moves the inspector into a bottom
 *   `ds/Drawer` as a read-only form, and turns WRITING off while leaving pan, zoom, `fitView`
 *   and node selection on — which is the whole point: a trader on a tablet can still read what
 *   a strategy does (§11.6, Requirement 17.4).
 *
 *   Editing is off at the writes, not at the controls. Search this file for `reviewMode` and
 *   every hit is either a control's `disabled`/`draggable` or the function that would have
 *   performed the write: `onNodesChange`, `onEdgesChange`, `onConnect`, `isValidConnection`,
 *   `handleDragOver`, `handleDrop`, `handleDeleteNode`, `handleParamChange`, `handleUndo`,
 *   `handleRedo`, `handleSaveStrategy` and the `keydown` listener behind `Ctrl+S`, `Ctrl+Z`,
 *   `Ctrl+Shift+Z`, `Delete` and `Backspace`. A control that is merely hidden is not off, and
 *   none of those five shortcuts passes through a control at all.
 *
 *   The `status.guidance` strip §11.6 asks for is NOT rendered here. `shell/ResponsiveGate`
 *   renders it once for whichever route is restricted, and its own note forbids a second copy;
 *   the width refusal this page owns is the sentence on each disabled control, which is the
 *   half a shell-level strip cannot carry.
 *
 * Presentation note: this page still styles inline rather than with Tailwind classes, but every
 * value it names now comes from `design/tokens.js` or, for anything that depends on a state,
 * from `design/semantic.js`. The legacy `C` shim is no longer imported here at all (task 24.4),
 * so a colour cannot re-enter by copying a neighbouring line. The inspector's `ParameterForm`
 * is Tailwind-classed; that boundary is deliberate and left as is.
 *
 * ── retail-ui-simplification task 8.2: the family and the caps ───────────────────────────────
 *
 * This file carries **no absolute font size** and **no colour literal**, which is why its share
 * of that spec is typography-by-family rather than typography-by-size: 14 inline
 * `fontFamily: 'monospace'` declarations and 13 `textTransform: 'uppercase'` occurrences, each
 * classified at its call site under Requirements 3.1 and 3.3 rather than swept.
 *
 * **Monospace: 5 KEPT, 9 DROPPED**, and the kept five are now spelled `token.font.mono` rather
 * than the bare generic family, so the header sentence above — every value from `tokens.js` — is
 * true of the font too, and `StageLaneStrip` is no longer the only site on the page reading the
 * token. Kept: the port-type chips, the registry error code, the validation issue code, the
 * `expected … got …` JSON pair, and the palette entry's `block_id`. Dropped: the sync indicator
 * label, the retry button, the inspector's `Block` eyebrow, the no-descriptor sentence, the
 * palette search label, the search result count, the loading and empty lines, and — the largest
 * of the nine — the **status strip container**, where one declaration had set the family for five
 * status cells, four counts, a shortcut hint and a server sentence quoted verbatim.
 *
 * **Caps: 11 KEPT, 2 DROPPED.** Requirement 3.3's ceiling is three words, and the eleven that
 * stay are all at or under it: the stage names, the category names, `Validation issues`,
 * `Refused connections`, `Whole strategy`, `Block`, `Search blocks`, `Block palette unavailable`
 * (exactly three) and a one-word severity. The two that go are the per-marker issue headings —
 * `Block rsi-1 — 2 errors, 1 warning` is past the ceiling on word count and prints an id in a
 * case nothing else in the system uses. One keep is recorded as a **no-op** rather than a win:
 * on the node stage strip, `categoryName` derives from a constant the registry already serves in
 * capitals, so the class transforms nothing there.
 *
 * **Nothing else moved.** No node, connection rule, validation message, drag handler or
 * review-mode suppression; no `fontSize` introduced, no page-local token object, no new
 * primitive. Every rendered string is character-for-character what it was.
 */

import { isIdle } from '../hooks/useAutoRefresh';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import ReactFlow, {
  Background,
  ControlButton,
  Controls,
  Handle,
  Position,
  ReactFlowProvider,
  applyNodeChanges,
  applyEdgeChanges,
  MiniMap,
  useNodesInitialized,
  useReactFlow,
  useStore,
} from 'reactflow';
import 'reactflow/dist/style.css';
import '../components/builder/canvasChrome.css';
import {
  AlertTriangle, ArrowLeft, BarChart2, ChevronDown, ChevronRight, Maximize,
  PanelLeft, PanelRight, RefreshCw, Redo, Rocket, Save, Search, Trash2, Undo, ZoomIn, ZoomOut,
} from 'lucide-react';
import { Inp, Tag2 } from '../components/common/primitives';
import { Button } from '../components/ui/Button';
import { CommandButton } from '../components/ds/CommandButton';
import { ActionControl } from '../components/ds/ActionControl';
import { Field } from '../components/ds/Field';
import { SectionHeader } from '../components/ds/SectionHeader';
/*
  §11.6's bottom drawer for task 24.7's review-mode inspector. `placement="bottom"` is one of
  the two placements `ds/Drawer` exists for, and this page is the consumer its header names.

  `dismissOnScrim` is left at its default `true` on purpose: passing `false` makes the scrim a
  DISABLED `<button aria-label="Close">`, which puts a control named "Close" in the
  accessibility tree that cannot close anything. A drawer over a canvas is a navigational
  surface, not a decision point, so tapping outside it should close it anyway.
*/
import { Drawer } from '../components/ds/Drawer';
/*
  Task 10.5's deploy flow, mounted rather than reimplemented (task 24.8, Requirement 19.1).

  `components/deploy/DeployConfirmation.jsx` owns §8.3's Configure → Review → AckLive steps,
  the real-funds acknowledgement, the preflight gate and the single POST to
  `endpoints.strategies.deployVersion`. This page contributes the Configure step's target form
  and the strategy the flow is about, and nothing else: no endpoint, no wire field, no
  deployability verdict and no second submission path.
*/
import { DeployConfirmation } from '../components/deploy/DeployConfirmation';
/*
  §9.3's four surfaces (task 24.4b). Every band below is one of them: the page chooses the
  severity and the provenance and contributes no hue, no border, no icon and no role — and
  crucially no wording for "the backend has not validated this version yet", which the surface
  emits itself from `provenance="local"` so a provisional verdict cannot ship looking
  authoritative.
*/
import {
  DeployedLockNotice,
  LOCAL_CHECK_NOTE,
  ValidationSurface,
  provenanceRail,
  surfaceIcon,
  surfaceRole,
  surfaceTreatment,
} from '../components/builder/validationSurfaces';
/*
  Task 24.7 reads the shell's capability decision; it does not measure a width of its own.

  `shell/ResponsiveGate` already classifies the viewport against `ROUTE_MIN_VIEWPORT`, publishes
  `access === 'restricted'` for this route below `LAPTOP`, and renders §11.6's `status.guidance`
  strip once — that module's own note forbids this page rendering a second copy of it. Reading
  the decision rather than re-deriving it is what keeps the strip and the mode from disagreeing:
  a page that measured its own box would enter review mode at widths where the shell says
  nothing, and the trader would get a read-only canvas with no sentence explaining why.
*/
import {
  ACCESS,
  ROUTE_MIN_VIEWPORT,
  VIEWPORT,
  useViewportAccess,
} from '../components/shell/ResponsiveGate';
import { DECLARED_STAGE_BANDS, STAGE_BANDS, stageBandFor, statusToken } from '../design/semantic';
import { token } from '../design/tokens';
import { DataPipelineProvider } from '../contexts/DataPipelineContext';
import { IndicatorEngineProvider } from '../contexts/IndicatorEngineContext';
import { LogicEngineProvider } from '../contexts/LogicEngineContext';
import { StrategyEngineProvider } from '../contexts/StrategyEngineContext';
import { useUndoRedo, UndoRedoProvider } from '../contexts/UndoRedoContext';
import { useValidation, ValidationProvider } from '../contexts/ValidationContext';
import { getCategoryColor, getCategoryIcon } from '../lib/blockRegistry';
import { CanonicalGraphError, fromCanonical, toCanonical } from '../lib/canonicalGraph';
import {
  getDescriptor,
  getPaletteSections,
  getRegistrySnapshot,
  loadRegistry,
  refreshRegistry,
  subscribe,
} from '../lib/registryClient';
import {
  legalTargetsForDrag,
  reactFlowConnectionValidator,
} from '../lib/connectionLegality';
import { BEHAVIOUR_CHANGING_PARAMS, ParameterForm, blockingParamKeys } from '../components/builder/ParameterForm';
import { AssetSelector } from '../components/builder/AssetSelector';
import { TimeframeSelector } from '../components/builder/TimeframeSelector';
import { NodePreview } from '../components/builder/NodePreview';
import { NodeTrace } from '../components/builder/NodeTrace';
import { ModelPerformance } from '../components/builder/ModelPerformance';
import { CustomIndicatorPalette, SaveAsCustomIndicator } from '../components/builder/CustomIndicators';
import { instantiateDefinition, pendingInputs } from '../lib/customIndicators';
import {
  initialPreviewState,
  previewAvailability,
  previewError,
  previewKey,
  previewReducer,
  projectPreview,
} from '../lib/nodePreview';
import { traceFromPreviewBody, traceFromPreviewFailure } from '../lib/nodeTrace';
import {
  FEED_READ_STATES,
  FEED_STATES,
  SAVE_STATES,
  SEVERITY_ERROR,
  SEVERITY_WARNING,
  TRAINING_STATES,
  VALIDATION_DEBOUNCE_MS,
  VALIDATION_STATES,
  collectMarkers,
  deriveFeedState,
  deriveTrainingBlocks,
  deriveTrainingState,
  feedStateFromReport,
  initialValidationState,
  markerLabel,
  markerSignature,
  reportAppliesToCanvas,
  semanticGraphKey,
  validationReducer,
  validationSummary,
} from '../lib/graphValidation';
import { strategiesApi } from '../api/modules/strategies';
import { NodeCard } from '../components/builder/NodeCard';
import {
  REFUSAL_HEADLINE_PREFIX,
  REFUSAL_HINT_PREFIX,
  connectionRefusalLines,
} from '../lib/connectionRefusal';
import { readRefusal } from '../design/entitlements';
import { apiErrorDetail, apiErrorMessage } from '../design/apiErrors';
import { UpgradePrompt } from '../components/gates/UpgradePrompt';
import { dataQualityApi } from '../api/modules/dataQuality';
import { useBuilderRealtime } from '../hooks/useBuilderRealtime';
import {
  REALTIME_LABELS,
  REALTIME_STATES,
  deployedLockView,
  nodeRuntimeView,
  refusalList,
} from '../lib/builderRealtime';

/** The drag-and-drop payload key. It carries a `block_id`, never a display label. */
export const DRAG_BLOCK_ID_MIME = 'application/reactflow-block-id';

/** localStorage key for the recovered draft. Bumped: a v1 draft holds no `block_id`. */
export const AUTOSAVE_KEY = 'builder_autosave_v2';

/** The two DATA-node params that decide which market a saved strategy trades (SB-06). */
export const MARKET_IDENTITY_FIELDS = Object.freeze(['symbol', 'timeframe']);

/**
 * The two `ParamType`s whose option sets are not in the descriptor, and the controls that
 * fetch them (task 7.3, Requirements 11.7 and 11.8).
 *
 * `ParameterForm` renders every other type from the `ParamSpec` alone. These two cannot be:
 * SYMBOL's vocabulary is the live asset universe (`GET /api/strategy-operations/assets`) and
 * TIMEFRAME's is the registry's published interval set — and the DATA descriptor deliberately
 * publishes no `options` tuple for either, so there is nothing local to render them from and
 * nothing local that may be invented. Injected as a prop rather than imported by the form,
 * so the form itself still reaches no network and stays assertable without one.
 */
export const MARKET_PARAM_CONTROLS = Object.freeze({
  SYMBOL: AssetSelector,
  TIMEFRAME: TimeframeSelector,
});

/**
 * How often the feed reading is refreshed, in milliseconds (task 7.11).
 *
 * The route is `@limiter.limit("60/minute")` and answers `Cache-Control: no-store`, so the
 * budget is one request per second per caller and none of them may be served from a cache.
 * 15 s spends **4 of those 60** — a 15x margin, so a builder left open in several tabs, or a
 * refresh landing beside a save, still cannot approach the limit. The reads are single-flight
 * and the module deliberately bypasses `apiClient`'s retrying `get()` helper, so one tick can
 * never become three requests. It is not slower than the thing it measures either: the
 * shortest interval the platform publishes is 1m, and `DELAYED` begins at 1.5 intervals
 * (90 s), so a feed that stops is seen well inside the window in which it starts to matter.
 */
export const FEED_READ_INTERVAL_MS = 15000;

// ---------------------------------------------------------------------------
// The refused connection: its words, where they appear, and how long for
// (task 24.4a, design.md §9.3, Requirement 5.4)
// ---------------------------------------------------------------------------

// `REFUSAL_HEADLINE_PREFIX`, `REFUSAL_HINT_PREFIX` and `connectionRefusalLines` live in
// `lib/connectionRefusal.js`, so the landing page's builder showcase can word a refusal exactly as
// this page does without importing it. They are re-exported here for this page's own callers.
export { REFUSAL_HEADLINE_PREFIX, REFUSAL_HINT_PREFIX, connectionRefusalLines };

/**
 * How long the transient callout stays on screen after a refused drop, in milliseconds.
 *
 * Why a timer *and* the next drag, rather than one of them:
 *
 * * **The next drag alone is not enough.** An author who reads the reason, understands it and
 *   then goes to the palette instead of re-dragging would leave the callout pinned over the
 *   canvas indefinitely, at the exact coordinates they are about to drop a block on.
 * * **A timer alone is not enough.** An author mid-flow re-drags within a second, and a
 *   callout still fading at the old drop point is noise sitting on the new one. So
 *   `onConnectStart` clears it, and so does a connection that succeeds.
 * * **Nothing is lost when it goes.** The same refusal is also written to the validation
 *   issue list, which does not expire, so the callout can be aggressively transient without
 *   making a reason unrecoverable. That is why both surfaces exist rather than one.
 *
 * 6 s is roughly four times the time it takes to read two short lines, and it is well inside
 * the interval in which an author still remembers making the drag it is about.
 *
 * The callout is `pointer-events: none` and holds no control, so an expired timer never
 * strands focus and a live one never swallows the next drag.
 */
export const REFUSAL_CALLOUT_MS = 6000;

/**
 * How many distinct refusals the validation issue list keeps.
 *
 * Bounded because `isValidConnection` fires on every handle the pointer passes over, so an
 * unbounded list would grow by a dozen entries per drag. Newest first, de-duplicated by
 * {@link refusalSignature}: a trader who tried the same illegal edge three times has one
 * problem, not three.
 */
export const REFUSAL_HISTORY_LIMIT = 4;


/**
 * What makes two refusals the same refusal, for the issue list's de-duplication.
 *
 * The rule code plus the endpoints it was raised about. Two attempts at one illegal edge
 * collapse; the same code raised about a different pair of ports does not, because those are
 * two things to fix.
 */
export const refusalSignature = (issue) =>
  [
    issue.code || '',
    issue.node_id || '',
    issue.edge_id || '',
    issue.field || '',
    issue.message || '',
  ].join('\u0000');

/**
 * A pointer event's position **inside `element`'s own box**, in CSS pixels, or `null`.
 *
 * The same measurement `handleDrop` already makes for a dropped block — `clientX` minus the
 * canvas's own `left` — reused rather than re-derived, because a refusal callout that lands
 * somewhere other than where a dropped node would have landed is worse than no callout.
 *
 * Task 24.2a is what makes this two lines instead of a compensation calculation: the inspector
 * is a sibling grid track, so nothing is ever laid over the canvas and its bounding box IS the
 * drawable area. Nothing here reads a scroll offset or a panel width.
 *
 * `null` when there is nothing to measure against or the event carries no coordinates (a
 * keyboard-initiated connection, for one). A refusal with no anchor still reaches the issue
 * list; it just does not claim to know where the drop was.
 *
 * @param {MouseEvent|TouchEvent|null|undefined} event `onConnectEnd`'s argument — React Flow 11
 *   hands over the raw DOM event, not a React synthetic one.
 * @param {Element|null|undefined} element The canvas element.
 * @returns {{x: number, y: number}|null}
 */
export function canvasPointFromEvent(event, element) {
  if (!element || typeof element.getBoundingClientRect !== 'function') return null;
  if (event === null || event === undefined) return null;
  const touch =
    event.changedTouches && event.changedTouches.length > 0 ? event.changedTouches[0] : null;
  const source = typeof event.clientX === 'number' ? event : touch;
  if (
    source === null ||
    typeof source.clientX !== 'number' ||
    typeof source.clientY !== 'number'
  ) {
    return null;
  }
  const bounds = element.getBoundingClientRect();
  return { x: source.clientX - bounds.left, y: source.clientY - bounds.top };
}

// ---------------------------------------------------------------------------
// Save-path validation (SB-06)
// ---------------------------------------------------------------------------

/**
 * One structured issue, field for field with the backend's `schema.make_issue`, so a
 * client-side refusal and a server-side refusal read the same way and can be diffed.
 */
export const saveIssue = (code, message, { nodeId = null, field = null, expected = null, actual = null, fixHint = '' } = {}) => ({
  code,
  severity: 'error',
  node_id: nodeId,
  edge_id: null,
  field,
  message,
  expected,
  actual,
  fix_hint: fixHint,
});

/** A save refused locally. Carries the complete issue list, never just the first one. */
export class SaveValidationError extends Error {
  constructor(issues) {
    super(issues.map((issue) => issue.message).join(' '));
    this.name = 'SaveValidationError';
    this.issues = issues;
  }
}

/**
 * The traded market, read from the DATA node's own validated params (Requirements 12.3, 12.4).
 *
 * There is no fallback. The pre-fix path did
 * `serNodes.find((n) => n.type === 'ccxt_asset_feed')?.params?.symbol || 'BTC/USDT'`, against a
 * node type the palette never produced, so the fallback fired in normal operation and every
 * strategy that omitted a symbol was silently saved against BTC/USDT at 15m (SB-06). A missing
 * value is now a refusal that names the node and the field.
 *
 * @param {object} graph A canonical graph from `toCanonical`.
 * @returns {{symbol: string, timeframe: string}}
 * @throws {SaveValidationError}
 */
export function resolveMarketIdentity(graph) {
  const dataNodes = (graph.nodes || []).filter((node) => node.category === 'DATA');
  if (dataNodes.length === 0) {
    throw new SaveValidationError([
      saveIssue(
        'MISSING_REQUIRED_CATEGORY',
        'This strategy has no DATA block, so it names no market. The traded symbol and ' +
          'timeframe are read from a DATA block, never assumed.',
        {
          field: 'category',
          expected: 'at least one DATA block',
          actual: 'none',
          fixHint: 'Add a DATA block and set its symbol and timeframe.',
        },
      ),
    ]);
  }

  const issues = [];
  for (const node of dataNodes) {
    for (const field of MARKET_IDENTITY_FIELDS) {
      const value = node.params ? node.params[field] : undefined;
      if (typeof value !== 'string' || value.trim() === '') {
        issues.push(
          saveIssue(
            'PARAM_REQUIRED_MISSING',
            `DATA block '${node.id}' (${node.block_id}) has no ${field}. A saved strategy ` +
              `carries the market the author chose; no ${field} is substituted for it.`,
            {
              nodeId: node.id,
              field,
              expected: `a ${field} on '${node.id}'`,
              actual: value === undefined ? null : value,
              fixHint: `Select a ${field} on the '${node.block_id}' block in the inspector.`,
            },
          ),
        );
      }
    }
  }
  if (issues.length > 0) throw new SaveValidationError(issues);

  return {
    symbol: dataNodes[0].params.symbol,
    timeframe: dataNodes[0].params.timeframe,
  };
}

/**
 * The save payload.
 *
 * Deliberately holds **no** `exchange` key: exchange identity is a deployment binding and is
 * never persisted with a strategy (Requirement 12.1). `symbol` and `timeframe` are the DATA
 * node's values, passed through so the legacy `strategies.symbol` / `.timeframe` columns agree
 * with the graph; the graph itself remains the authority.
 */
export function buildSavePayload(graph, market, { name }) {
  return {
    name,
    graph_json: graph,
    nodes: graph.nodes,
    edges: graph.edges,
    symbol: market.symbol,
    timeframe: market.timeframe,
  };
}

// ---------------------------------------------------------------------------
// The header actions (task 24.8, Requirements 5.6, 5.7, 15.3, 19.1)
// ---------------------------------------------------------------------------

/**
 * The version label **the server stated**, or `null` when it stated none.
 *
 * ⚠️ THE HONESTY CLAUSE OF REQUIREMENT 5.7 ⚠️
 * ------------------------------------------
 * This function reads. It never derives, increments, defaults or formats a version. A save
 * confirmation that says "Saved as version 4" when the server said nothing is a sentence the
 * author will act on — they will believe a fourth immutable version exists and is the one a
 * deployment would bind — and nothing on this page knows whether that is true. Versioning is
 * the backend's (Requirement 19.1), so the only two honest answers are the label it sent and
 * no label at all.
 *
 * `POST /api/strategies` answers `{id, strategy_id, status, dag_hash?, warmup_bars?,
 * warnings?}` and carries **no** version label, so a first save toasts *"Saved"*.
 * `PUT /api/strategies/{id}` answers the stored row, which has a `version` column. Both are
 * read through the same reader, and so is the `strategy` envelope the clone and detail routes
 * wrap a row in, so a label that arrives is used and one that does not is not invented.
 *
 * A number is accepted because a version column may be numeric; it is stringified, not
 * arithmetic. `0` and `''` are absences — a version label with no characters names nothing.
 *
 * @param {unknown} response A save response, however the client shaped it.
 * @returns {string|null} The label, trimmed, or `null`.
 */
export function serverVersionLabel(response) {
  if (response === null || typeof response !== 'object' || Array.isArray(response)) return null;
  const envelope = response.strategy;
  const nested = envelope !== null && typeof envelope === 'object' && !Array.isArray(envelope)
    ? envelope
    : {};
  const candidates = [
    response.version,
    response.version_label,
    response.current_version,
    nested.version,
    nested.version_label,
    nested.current_version,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate !== 0) {
      return String(candidate);
    }
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
  }
  return null;
}

/**
 * The save confirmation, from the label the server sent (Requirement 5.7).
 *
 * The whole of the rule, in one place so the two callers cannot word it differently: a label
 * produces *"Saved as version {v}"*, and no label produces *"Saved"*. There is no third
 * branch, and in particular no branch that counts.
 *
 * @param {string|null} label {@link serverVersionLabel}'s answer.
 * @returns {string}
 */
export const saveConfirmation = (label) =>
  (label === null ? 'Saved' : `Saved as version ${label}`);

/**
 * This route's own path, and the pixel width `ROUTE_MIN_VIEWPORT` puts it at (§11.6).
 *
 * `ROUTE_MIN_VIEWPORT['/app/builder']` is `'LAPTOP'`, and `VIEWPORT.LAPTOP.min` is that tier's
 * first pixel, which `shell/ResponsiveGate` parses out of `token.breakpoint.laptop`. So the
 * number in every sentence below is the same number the gate switches on and the same number
 * `tokens.css` declares — there is no `1024` written on this page, and a breakpoint change moves
 * the gate, the strip and these refusals together.
 */
export const BUILDER_ROUTE_PATH = '/app/builder';
/** Phase 3d: the palette section the empty canvas's first action opens (the registry's `DATA`). */
const EMPTY_CANVAS_SECTION_ID = 'DATA';
/** Phase 3d: the F1 template quick start, the same destination the Wizard links to. */
const EMPTY_CANVAS_TEMPLATES_PATH = '/app/strategies?templates=1';

/** Phase 3b (B8): every fit of the canvas stops at natural size, the initial one included. */
const CANVAS_FIT_OPTIONS = Object.freeze({ maxZoom: 1, padding: 0.2 });

/** Whether the viewer asked for reduced motion; false where `matchMedia` is unavailable. */
const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const REVIEW_MODE_MIN_WIDTH_PX =
  VIEWPORT[ROUTE_MIN_VIEWPORT[BUILDER_ROUTE_PATH] ?? 'LAPTOP'].min;

/**
 * Why review mode refuses a write, or `null` when the width is not the problem (Req 17.4, 15.3).
 *
 * One sentence, composed into BOTH refusal functions below rather than sitting on a disabled
 * path of its own, so there is exactly one place a control's reason can come from. It is stated
 * first in both, because it is the only cause in either list that no amount of editing can
 * clear: telling a trader on a tablet to "fix 2 validation errors" when the parameter fields are
 * read-only would be an instruction they cannot follow.
 *
 * The strip above the shell already says *why* the page is in review mode; this says what that
 * means for the control the trader just reached for, which is the half a strip cannot carry.
 *
 * @param {string} gerund The action in the trader's words — `'saving'`, `'deploying'`.
 * @param {number|null} minimumWidthPx {@link REVIEW_MODE_MIN_WIDTH_PX} in review mode, `null`
 *   outside it. A non-finite value answers `null`: an unmeasured width is not a refusal.
 * @returns {string|null}
 */
export function reviewModeRefusal(gerund, minimumWidthPx) {
  if (typeof minimumWidthPx !== 'number' || !Number.isFinite(minimumWidthPx)) return null;
  return `Open this strategy on a screen at least ${minimumWidthPx}px wide before ${gerund}`;
}

/**
 * Why a header action is refused, or `null` when it is not (Requirement 15.3).
 *
 * `disabled` without a stated reason is the dead affordance this redesign removes: a disabled
 * button cannot be hovered, focused or interrogated, so the author cannot tell an unfinished
 * graph from a bug. `ds/CommandButton` refuses to render one in development, and this is where
 * the sentence it demands comes from.
 *
 * The count is passed in rather than computed here, because the page has two authorities for it
 * and only the page knows which one applies — see `validationErrorCount` at the call site.
 *
 * @param {string} gerund `'backtesting'` or `'deploying'`, the action in the author's words.
 * @param {{unsaved: boolean, errorCount: number, reviewMinimumWidthPx?: number|null}} state
 * @returns {string|null}
 */
export function headerActionRefusal(gerund, { unsaved, errorCount, reviewMinimumWidthPx = null }) {
  const width = reviewModeRefusal(gerund, reviewMinimumWidthPx);
  if (width !== null) return width;
  if (unsaved) return `Save this strategy before ${gerund}`;
  if (errorCount > 0) {
    return `Fix ${errorCount} validation error${errorCount === 1 ? '' : 's'} before ${gerund}`;
  }
  return null;
}

/**
 * Why a save is refused, or `null` when it is not (Requirement 15.3).
 *
 * The precedence is the one `saveRefused` evaluates, so the sentence always names the *first*
 * thing standing in the way rather than an arbitrary one of several.
 *
 * An unset required parameter is deliberately absent from this list. It does not disable the
 * control: clicking through produces the structured refusal that names the node and the field,
 * which is the whole point of the SB-06 fix and strictly more useful than a greyed button.
 *
 * Review mode is checked before the lock (task 24.7): both are true refusals, and both already
 * have their explanation on screen, but review mode is the one that refuses all THREE header
 * actions at once — Save saying something the other two do not would read as three unrelated
 * problems rather than one width.
 *
 * @param {Object} state
 * @param {boolean} state.locked The backend's `read_only` verdict (Requirement 9.9).
 * @param {string} state.lockReason The backend's own sentence for it, or `''`.
 * @param {boolean} state.registryReady
 * @param {number} state.nodeCount
 * @param {boolean} state.serializerRefused `canonical.graph === null`.
 * @param {number} state.errorCount Local advisory errors.
 * @param {number|null} [state.reviewMinimumWidthPx] {@link reviewModeRefusal}'s width, or `null`.
 * @returns {string|null}
 */
export function saveRefusal({
  locked,
  lockReason,
  registryReady,
  nodeCount,
  serializerRefused,
  errorCount,
  reviewMinimumWidthPx = null,
}) {
  const width = reviewModeRefusal('saving', reviewMinimumWidthPx);
  if (width !== null) return width;
  if (locked) {
    // The backend's wording when it sent one. This page does not paraphrase a verdict it did
    // not reach; the fallback is only for a lock reported without a reason.
    return typeof lockReason === 'string' && lockReason.trim() !== ''
      ? lockReason.trim()
      : 'This version is deployed, so its graph is frozen and the write would be refused';
  }
  if (!registryReady) {
    return 'The block registry has not loaded, so this graph cannot be compiled or saved yet';
  }
  if (nodeCount === 0) return 'This canvas is empty. Add at least one block before saving';
  if (serializerRefused) {
    return 'This graph could not be serialised, so there is nothing to save — the refusal is '
      + 'stated on the canvas';
  }
  if (errorCount > 0) {
    return `Fix ${errorCount} validation error${errorCount === 1 ? '' : 's'} before saving`;
  }
  return null;
}

/**
 * The deploy target vocabulary, byte-for-byte the pair `pages/Strategies.jsx` offers.
 *
 * The two `value`s are the strings `deployPreflight.deploymentModeOf` reads as the binding's
 * `mode` and `lib/deployFlow.resolveDeployEnvironment` maps onto `design/semantic.js`'s
 * `ENVIRONMENT`, so this control states the request rather than describing it. Only the labels
 * are presentation. Anything outside this pair resolves to no environment at all, and
 * `deployFlow` then holds every forward edge shut rather than assuming the dangerous one.
 *
 * No default is selected. §8.3's step 1 is the target, and a builder that pre-picked one would
 * be answering the only question the flow refuses to answer for the author.
 */
export const DEPLOY_TARGET_OPTIONS = Object.freeze([
  Object.freeze({ value: 'paper', label: 'Paper Simulation (Virtual Execution)' }),
  Object.freeze({ value: 'live', label: 'Live Execution (Master Executor)' }),
]);

/**
 * Deploy's third refusal: the server has named no version to bind.
 *
 * The other face of Requirement 5.7's honesty clause. `lib/deployFlow.js` already refuses this
 * case — `BLOCKER.NO_VERSION`, "a deployment always binds one immutable version" — and that
 * refusal stays the backstop. Saying it on the control as well is Requirement 15.3: an enabled
 * button that opens a dialog only to say no is the same dead affordance as a disabled one that
 * says nothing, and the fix for both is to state the reason where the author is looking.
 *
 * No remedy is offered, because none is knowable from here: whether a version label appears is
 * the backend's business (Requirement 19.1) and this page will not guess one to fill the field.
 */
export const NO_NAMED_VERSION_REFUSAL =
  'The server has not named a version for this strategy, and a deployment binds one immutable '
  + 'version';

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

/**
 * Does this descriptor match a palette query (Requirement 4.13)?
 *
 * Matches display name, block id, description and category — for every category, not only the
 * three the old search knew about.
 */
export function matchesPaletteQuery(descriptor, query, categoryName = '') {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (needle === '') return true;
  const haystack = [
    descriptor.display_name,
    descriptor.block_id,
    descriptor.description,
    descriptor.category,
    categoryName,
  ]
    .filter((part) => typeof part === 'string' && part !== '')
    .join(' ')
    .toLowerCase();
  return haystack.includes(needle);
}

/**
 * The parameter values a newly dropped node starts with.
 *
 * A declared default is copied so the author sees the block's real default (Requirement 5.5).
 * A behaviour-changing parameter is **never** prefilled: `symbol`, `timeframe`, `quantity` and
 * the rest are published `required` with no default precisely so the author must choose
 * (Requirement 5.4), and a prefilled `quantity` is a position size nobody picked.
 */
export function defaultParamsFor(descriptor) {
  const params = {};
  for (const spec of descriptor.params || []) {
    if (!spec || typeof spec.key !== 'string') continue;
    if (BEHAVIOUR_CHANGING_PARAMS.includes(spec.key)) continue;
    if (spec.default === null || spec.default === undefined) continue;
    params[spec.key] = spec.default;
  }
  return params;
}

/**
 * A canvas node built from a registry descriptor.
 *
 * `data.block_id` and `data.category` are copied from the descriptor, which is the whole point:
 * `toCanonical` reads them from there and refuses to guess. `data.inputs` / `data.outputs` carry
 * the descriptor's ports so edges are port-addressed, and `type` is the React Flow renderer
 * selector only — no semantics are ever read back out of it.
 */
export function createNodeFromDescriptor(descriptor, { id, position }) {
  return {
    id,
    type: descriptor.block_id,
    position,
    data: {
      block_id: descriptor.block_id,
      category: descriptor.category,
      label: descriptor.display_name || descriptor.block_id,
      params: defaultParamsFor(descriptor),
      inputs: descriptor.inputs || [],
      outputs: descriptor.outputs || [],
      descriptor,
    },
  };
}

// ---------------------------------------------------------------------------
// Registry state
// ---------------------------------------------------------------------------

/** The registry snapshot, live. Zero blocks unless the state is `ready` — fail closed. */
function useRegistry() {
  const [snapshot, setSnapshot] = useState(getRegistrySnapshot);
  useEffect(() => {
    const unsubscribe = subscribe(setSnapshot);
    loadRegistry();
    return unsubscribe;
  }, []);
  return snapshot;
}

/** The registry payload shape `connectionLegality.js` reads: served blocks plus the matrix. */
const legalityPayload = (snapshot) => ({
  registry_version: snapshot.registryVersion,
  blocks: snapshot.blocks,
  compatibility_matrix: snapshot.compatibilityMatrix,
});

/**
 * The legality verdicts for the edge currently being dragged, or null when nothing is dragging.
 * Read by every handle so what is dimmed during the drag is what the drop would refuse.
 */
const DragLegalityContext = createContext(null);

// ---------------------------------------------------------------------------
// Canvas presentation
// ---------------------------------------------------------------------------

/*
  `token.content.muted` twice, from two different shim names: the dot's inactive fill was
  `C.t3` and the label's was `C.t4`, and the shim resolves both to the same value. The two
  names were never two greys, so this is the retoken recording that rather than inventing a
  fourth text tone to keep them apart.
*/
const ApiSyncIndicator = ({ color, text, active = true }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '10px', paddingTop: 6, borderTop: `1px dashed ${token.line.default}` }}>
    <div style={{ width: 6, height: 6, borderRadius: '50%', background: active ? color : token.content.muted, boxShadow: active ? `0 0 8px ${color}` : 'none', transition: 'all 0.3s' }} />
    {/* Requirement 3.1 — the monospace is DROPPED: `text` is the indicator's own word for a
        sync state, a human-readable label rather than a value whose characters are compared.
        `uppercase` STAYS under Requirement 3.3: this is a chip, and the construct admits a
        status word, not a sentence. RECORDED, not resolved: `text` is a prop and this component
        has no call site in `src/` at all, so its word count cannot be measured from the tree —
        the three-word ceiling is unverifiable here rather than satisfied. */}
    <span className="text-micro" style={{ color: active ? token.content.secondary : token.content.muted, letterSpacing: 1, textTransform: 'uppercase', fontWeight: 700 }}>{text}</span>
  </div>
);

/**
 * The stage lane header strip (§9.1, Requirement 5.1).
 *
 * Persistent and in a fixed left-to-right order, so the five stages read as a pipeline before
 * a single block is dropped. Colour is spent on each lane's bottom edge and its icon only —
 * the strip itself is `surface.raised`, exactly like the node bodies it labels.
 *
 * `bands` is `STAGE_BANDS` minus the neutral sixth band unless the canvas actually holds a
 * node that resolved there. A permanently empty lane would be SB-03 in miniature: the palette
 * carried an always-empty `FEATURE_ENGINEERING` section for years for exactly that reason. The
 * lane appears when it has something to label, and the node it labels is never hidden.
 *
 * Each lane's icon is its band's first category's icon — `Activity` for Transform, whose three
 * categories keep their own icons on the nodes themselves (`Activity`, `Sigma`, `Cpu`).
 */
/*
 * Phase 3b (B5): no lane label is cut short. A lane wide enough for its label shows it whole;
 * a lane too narrow for it (1024 with both side panels open) shows its icon and number only,
 * and the name moves into visually hidden text and the lane's `title`, so nothing is
 * ellipsised into "1 · MARKET D…" and a screen reader still hears "1 · Market data". The
 * switch is a CSS container query on each lane (`canvasChrome.css`), so the strip neither
 * scrolls nor takes a tab stop.
 */
const StageLaneStrip = ({ bands }) => (
  <ul
    data-testid="stage-lane-strip"
    aria-label="Strategy stages, in data-flow order"
    style={{
      display: 'flex',
      alignItems: 'stretch',
      gap: '1px',
      listStyle: 'none',
      margin: 0,
      padding: 0,
      background: token.surface.raised,
      borderBottom: `1px solid ${token.line.default}`,
      flexShrink: 0,
    }}
  >
    {bands.map((band) => {
      // `band.categories[0]` is `undefined` for the Unresolved band, which is exactly the
      // input `getCategoryIcon` answers with the fallback glyph for.
      const LaneIcon = getCategoryIcon(band.categories[0]);
      return (
        <li
          key={band.id}
          data-testid="stage-lane"
          data-stage-id={band.id}
          data-stage-order={band.order}
          data-categories={band.categories.join(' ')}
          className="vq-stage-lane"
          title={`${band.order} · ${band.label}`}
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '6px 10px',
            borderBottom: `2px ${band.border} ${band.fg}`,
          }}
        >
          <LaneIcon size={12} aria-hidden="true" style={{ color: band.fg, flexShrink: 0 }} />
          {/* Requirement 3.3 — `uppercase` STAYS: the longest label `DECLARED_STAGE_BANDS` holds is
              `Market data`, two words, and the other five are one. The transform is real work
              rather than a no-op, since `semantic.js` declares them in sentence case.

              RECORDED, not resolved: the `token.font.mono` on the next line is NOT one of this
              tasks 14 sites — the 14 are the inline `'monospace'` literals, and this one already
              reads the token. Keyed on role, a stage name is a label and Requirement 3.1 would
              reach it; it is left alone because it sits outside the population 3.2 counts, and
              editing it here would put the diff out of step with the recorded numbers. */}
          <span
            className="text-micro"
            style={{
              color: token.content.secondary,
              fontFamily: token.font.mono,
              fontWeight: 700,
              letterSpacing: 1,
              textTransform: 'uppercase',
              whiteSpace: 'nowrap',
            }}
          >
            {band.order}
            <span className="vq-stage-lane__name"> · {band.label}</span>
          </span>
        </li>
      );
    })}
  </ul>
);

/** The stroke a reported edge is drawn with — its own severity's colour (Requirement 8.10). */
const markerStroke = (marker) =>
  marker.severity === SEVERITY_ERROR ? token.status.error.fg : token.status.warning.fg;

/**
 * The stroke one edge is drawn with (§9.1): `line.strong` at rest, `brand` when the edge's
 * source or its target is the selected node.
 *
 * A backend verdict outranks both. A severity is a fact about the connection; a selection is a
 * fact about where the cursor is, and recolouring a failing edge because it happens to touch
 * the selected block would hide the verdict at the moment the author is looking straight at it.
 *
 * Pure and exported because React Flow renders no edge path until both endpoints have been
 * measured, which jsdom never does — so this is the only place the rule is checkable.
 */
export const edgeStrokeFor = (edge, selectedNodeId) => {
  const marker = edge && edge.data ? edge.data.validation || null : null;
  if (marker !== null) return markerStroke(marker);
  const touchesSelection = selectedNodeId !== null
    && selectedNodeId !== undefined
    && (edge.source === selectedNodeId || edge.target === selectedNodeId);
  return touchesSelection ? token.brand.base : token.line.strong;
};

/**
 * The builder shell's three tracks (§9.2): palette, canvas, inspector.
 *
 * Spelled once and exported because the numbers are the layout's contract: the two outer
 * tracks are fixed, the canvas track takes everything else, and a closed outer track
 * collapses to `0` instead of being pulled out of the grid — that is what lets the canvas
 * *grow into* the space rather than have a panel laid over it (Requirement 5.3).
 */
export const PALETTE_TRACK_PX = 240;
export const INSPECTOR_TRACK_PX = 320;

/**
 * The shell's `grid-template-columns`.
 *
 * An explicit template rather than a `grid-cols-*` utility: fixed-pixel outer tracks around a
 * fluid middle are not a shape `grid-cols-*` can express, and this build's Tailwind emits no
 * bare `grid-cols-5` and up in any case. The middle is `minmax(0, 1fr)` so a wide node row
 * inside the canvas cannot push the two fixed tracks off the shell.
 */
export const shellTemplateColumns = (paletteShown, inspectorShown) => [
  `${paletteShown ? PALETTE_TRACK_PX : 0}px`,
  'minmax(0, 1fr)',
  `${inspectorShown ? INSPECTOR_TRACK_PX : 0}px`,
].join(' ');


/**
 * One canvas node, drawn from the descriptor recorded on the node.
 *
 * The card itself is `components/builder/NodeCard.jsx`, shared with the landing page's builder
 * showcase so the two cannot drift. This wrapper adds what only a live canvas has: one React Flow
 * `Handle` per declared port, carrying the port name as its `id`, which is what makes
 * `sourceHandle` / `targetHandle` — and therefore `source_port` / `target_port` — real. During a
 * drag, an input handle that cannot accept the dragged port is dimmed *and* marked
 * `aria-disabled` with the rejecting reason in its accessible name, so the state is not carried
 * by colour alone (Requirement 6.1).
 */
const DynamicNode = React.memo(function DynamicNode({ id, data, selected }) {
  const drag = useContext(DragLegalityContext);
  return (
    <NodeCard
      id={id}
      data={data}
      selected={selected}
      renderInputPort={(port, index, total, color, top) => {
        const verdict = drag ? drag.verdictFor(id, port.port) : null;
        const dimmed = drag !== null && (verdict === null || !verdict.legal);
        const reason = verdict && verdict.message ? verdict.message : 'not compatible with the connection being dragged';
        return (
          <Handle
            key={`in-${port.port}`}
            id={port.port}
            type="target"
            position={Position.Left}
            isConnectable={!dimmed}
            aria-label={`Input port ${port.port} of type ${port.type}${dimmed ? ` — unavailable: ${reason}` : ''}`}
            aria-disabled={dimmed ? 'true' : undefined}
            title={dimmed ? reason : `${port.port}: ${port.type}`}
            data-port-name={port.port}
            data-port-type={port.type}
            data-port-legal={drag === null ? undefined : String(!dimmed)}
            style={{
              top,
              background: dimmed ? token.content.muted : color,
              opacity: dimmed ? 0.3 : 1,
              border: `1px solid ${token.surface.panel}`,
              width: '0.625rem',
              height: '0.625rem',
            }}
          />
        );
      }}
      renderOutputPort={(port, index, total, color, top) => (
        <Handle
          key={`out-${port.port}`}
          id={port.port}
          type="source"
          position={Position.Right}
          aria-label={`Output port ${port.port} of type ${port.type}`}
          title={`${port.port}: ${port.type}`}
          data-port-name={port.port}
          data-port-type={port.type}
          style={{
            top,
            background: color,
            border: `1px solid ${token.surface.panel}`,
            width: '0.625rem',
            height: '0.625rem',
          }}
        />
      )}
    />
  );
});

/**
 * A block's input and output ports, as chips (Requirement 4.14).
 *
 * The direction, the port's name and its type are all spelled out in text, so nothing here
 * depends on colour.
 */
const PortChips = ({ ports, direction }) => {
  if (!Array.isArray(ports) || ports.length === 0) return null;
  const label = direction === 'in' ? 'in' : 'out';
  /*
    Phase 3 (B2): each chip names its port — `close · PRICE_SERIES` — where it used to say only
    `out PRICE_SERIES`, so a block with five outputs read as five copies of the same chip. The
    name is the registry's own `port` field. The direction moved from every chip to one label in
    front of the list, so it is still in the text, once.
  */
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, margin: '4px 0 0' }}>
      <span className="text-micro" style={{ color: token.content.secondary, flex: 'none', minWidth: '1.75em' }}>
        {label}
      </span>
      <ul
        aria-label={direction === 'in' ? 'Input ports' : 'Output ports'}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 4, listStyle: 'none', margin: 0, padding: 0, minWidth: 0 }}
      >
        {ports.map((port) => (
          <li
            key={`${label}-${port.port}`}
            className="text-micro"
            data-testid="port-chip"
            data-port-direction={label}
            data-port-name={port.port}
            data-port-type={port.type}
            title={`${direction === 'in' ? 'Input' : 'Output'} port "${port.port}": ${port.type}${port.required ? ', required' : ''}${port.variadic ? ', accepts several connections' : ''}`}
            style={{
              border: `1px solid ${token.line.default}`,
              borderRadius: '0.25rem',
              padding: '1px 4px',
              color: token.content.secondary,
              // Requirement 3.1 — monospace KEPT: the port name and the type are the registry's
              // own literals, and the author compares the type against the other end of the
              // connection. `token.font.mono` is what `StageLaneStrip` and `ds/Chart` resolve to.
              fontFamily: token.font.mono,
              background: token.surface.raised,
              overflowWrap: 'anywhere',
            }}
          >
            {port.port} · {port.type}
          </li>
        ))}
      </ul>
    </div>
  );
};

/**
 * One palette entry, as a compact row (Phase 3, B1).
 *
 * The old entry printed the full description and every port chip, so at 1440x900 the palette
 * showed about two blocks. The row keeps what a scan needs — name, `block_id`, how many ports
 * each side — and the description and the named ports are one click away behind a disclosure.
 * They stay in the DOM (`hidden`), so nothing the entry said was deleted, only folded.
 *
 * The row's main area is the keyboard path to a block (Q3): a button that adds it at the centre
 * of the canvas. Drag still works from anywhere on the row. In review mode the button is
 * `aria-disabled` and refuses, as a drop does. It also refuses while the deployed version is
 * locked; a drop does NOT check that lock today (the drag source and `handleDrop` read review
 * mode only), which is recorded as an open question rather than changed here.
 */
const PaletteBlockRow = ({ block, reviewMode, addLocked, expanded, onToggle, onAdd }) => {
  const name = block.display_name || block.block_id;
  const inputCount = Array.isArray(block.inputs) ? block.inputs.length : 0;
  const outputCount = Array.isArray(block.outputs) ? block.outputs.length : 0;
  const summary = [
    inputCount > 0 ? `in ${inputCount}` : null,
    outputCount > 0 ? `out ${outputCount}` : null,
  ].filter(Boolean).join(' · ');
  const detailsId = `palette-block-details-${block.block_id}`;
  const add = () => {
    if (!addLocked) onAdd();
  };
  return (
    /*
      Task 24.7: the drag SOURCE is off in review mode too, not merely inside a collapsed track.
      `display: none` on the palette track already makes these unreachable by pointer, and that
      is exactly the kind of "hidden, not off" guarantee that stops holding the moment a layout
      changes — so the attribute goes false and `dragstart` is cancelled.
    */
    <div
      draggable={!reviewMode}
      data-testid="palette-block"
      data-block-id={block.block_id}
      data-category={block.category}
      onDragStart={(e) => {
        if (reviewMode) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.setData(DRAG_BLOCK_ID_MIME, block.block_id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      style={{
        background: token.surface.inset,
        border: `1px solid ${token.line.default}`,
        borderRadius: '0.375rem',
        cursor: reviewMode ? 'not-allowed' : 'grab',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'stretch', minWidth: 0 }}>
        <div
          role="button"
          tabIndex={0}
          data-testid="palette-block-add"
          aria-disabled={addLocked ? 'true' : undefined}
          aria-label={`${name} (${block.block_id}), add to canvas`}
          title={addLocked ? 'Blocks cannot be added while the canvas is read-only.' : 'Press Enter to add to the canvas, or drag'}
          onClick={add}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              add();
            }
          }}
          style={{ flex: 1, minWidth: 0, padding: '4px 4px 4px 10px', borderRadius: '0.375rem' }}
        >
          <div
            className="text-small"
            style={{ fontWeight: 600, color: token.content.primary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {name}
          </div>
          {/* Requirement 3.1 — monospace KEPT on the `block_id`: it is the identifier the drag
              payload carries and the one string that must match the registry exactly. The port
              summary beside it is prose and takes the row's family. */}
          <div
            className="text-micro"
            style={{ display: 'flex', gap: 6, color: token.content.secondary, minWidth: 0 }}
          >
            <span style={{ fontFamily: token.font.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
              {block.block_id}
            </span>
            {summary ? <span data-testid="palette-block-ports" style={{ flex: 'none' }}>{summary}</span> : null}
          </div>
        </div>
        <button
          type="button"
          data-testid="palette-block-toggle"
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={`Details for ${name}`}
          onClick={onToggle}
          style={{
            flex: 'none',
            width: 28,
            minHeight: 28,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'transparent',
            border: 'none',
            borderRadius: '0.375rem',
            color: token.content.secondary,
            cursor: 'pointer',
          }}
        >
          {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        </button>
      </div>
      <div
        id={detailsId}
        hidden={!expanded}
        data-testid="palette-block-details"
        style={{ padding: '0 10px 8px' }}
      >
        {block.description ? (
          <div className="text-micro" style={{ color: token.content.secondary }}>{block.description}</div>
        ) : null}
        <PortChips ports={block.inputs} direction="in" />
        <PortChips ports={block.outputs} direction="out" />
      </div>
    </div>
  );
};

/**
 * The palette failure state (Requirement 4.12).
 *
 * An explicit panel, a real focusable `<button>` for the retry, and zero block entries. The
 * retry is a genuine refetch: `registryClient` drops its cached payload on any error, so it
 * cannot serve a registry the backend has since disowned.
 *
 * The hue is asked of `statusToken('error')` rather than named here — the registry being
 * unreachable is a state, and this is the same entry §9.3's error surface reads, so the panel
 * cannot drift away from the bands above it.
 *
 * The wash stays `${fg}12` — an 8-digit-hex 7% tint — and is deliberately NOT
 * `token.status.error.wash`. There is no token for a 7% error wash: `status.error.wash` is 12%,
 * so swapping it in would visibly strengthen this panel, and this is a retoken.
 */
const PaletteErrorPanel = ({ error, onRetry, retrying }) => {
  const { fg } = statusToken('error');
  return (
    <div
      role="alert"
      data-testid="palette-error"
      data-error-code={error ? error.code : undefined}
      style={{ border: `1px solid ${fg}`, background: `${fg}12`, borderRadius: '0.375rem', padding: '10px', display: 'flex', flexDirection: 'column', gap: '6px' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: fg }}>
        <AlertTriangle size={14} />
        {/* Requirement 3.3 — `uppercase` STAYS at exactly the ceiling: `Block palette
            unavailable` is three words. The four sentences under it are where this panel does its
            explaining and none of them is transformed. */}
        <span className="text-micro" style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1 }}>
          Block palette unavailable
        </span>
      </div>
      <p className="text-micro" style={{ color: token.content.secondary, margin: 0 }}>
        {error ? error.message : 'The block registry could not be loaded.'}
      </p>
      {/* Requirement 3.1 — monospace KEPT: a registry error code and an HTTP status are
          server-supplied literals, and this is the line a trader quotes when reporting that the
          palette is empty. The sentence above it and the three below it are prose and carry no
          family of their own. */}
      <p className="text-micro" style={{ color: token.content.muted, margin: 0, fontFamily: token.font.mono }}>
        {error ? error.code : 'REGISTRY_UNAVAILABLE'}
        {error && error.status ? ` · HTTP ${error.status}` : ''}
      </p>
      {error && error.authExpired ? (
        <p className="text-micro" style={{ color: token.content.secondary, margin: 0 }}>
          This session is no longer signed in. Signing in again is the fix; the registry itself may
          be healthy.
        </p>
      ) : null}
      <p className="text-micro" style={{ color: token.content.muted, margin: 0 }}>
        No blocks are shown while the registry is unreachable. The palette never substitutes a
        local list, because a stale catalogue is how a block the engine cannot run reaches a
        strategy.
      </p>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        data-testid="palette-retry"
        style={{
          alignSelf: 'flex-start',
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          background: token.surface.inset,
          border: `1px solid ${token.line.strong}`,
          borderRadius: '0.375rem',
          padding: '6px 10px',
          color: token.content.primary,
          // Requirement 3.1 — monospace DROPPED: `Retry` and `Retrying…` are a control's name,
          // and a button label is found by word shape. Nothing else about the button moves; it
          // is the same `<button>`, the same handler and the same accessible name.
          cursor: retrying ? 'wait' : 'pointer',
        }}
      >
        <RefreshCw size={12} />
        {retrying ? 'Retrying…' : 'Retry'}
      </button>
    </div>
  );
};

/** The empty marker set. Built once, so "no report" has a stable identity. */
const NO_MARKERS = collectMarkers(null);

/**
 * severity → the hue §9.3 gives that surface (task 24.4b).
 *
 * Asked of `surfaceTreatment` rather than spelled here, so an issue row and the band that
 * summarises the same verdict cannot come to disagree about which hue an error is. Built once:
 * the mapping is static, and `statusToken` resolves the same value on every call.
 */
const SEVERITY_COLOUR = {
  [SEVERITY_ERROR]: statusToken(surfaceTreatment(SEVERITY_ERROR).tokenState).fg,
  [SEVERITY_WARNING]: statusToken(surfaceTreatment(SEVERITY_WARNING).tokenState).fg,
};

/**
 * One issue row.
 *
 * The text is the backend's own: `fix_hint` first, `message` second, both verbatim
 * (Requirement 8.9). Every row that names a node or a connection is a real `<button>`, so the
 * list is keyboard-navigable and each entry is a way to reach the thing it is complaining
 * about. Severity is spelled out in text and in `data-severity`, never colour alone.
 */
const ValidationIssueRow = ({ issue, onFocus, nodeLabel = null }) => {
  const severity = issue.severity;
  /*
    `token.content.secondary` for a severity word this build does not know — NOT the hue
    `surfaceTreatment` would fall back to. That fallback is `warning` (see its
    `FALLBACK_SURFACE`), which is right for a *surface* that must still announce itself, and
    wrong here: this row already prints the severity as text, so painting an unrecognised word
    amber would assert a severity the backend never sent. A neutral text tone says only what is
    true, which is that the row is being shown and its severity is unclassified.
  */
  const colour = SEVERITY_COLOUR[severity] || token.content.secondary;
  const target = issue.edge_id
    ? `connection ${issue.edge_id}`
    : issue.node_id
      ? (nodeLabel ? `${nodeLabel} (${issue.node_id})` : `block ${issue.node_id}`)
      : 'the whole strategy';
  /*
    Requirements 3.1 and 3.3 across this row, which holds three of the pages 14 monospace sites
    and one of its 13 uppercase sites, and resolves them four different ways:

    * `severity` KEEPS `uppercase`. `SEVERITY_ERROR` is the string `error` and `SEVERITY_WARNING`
      is `warning`, so the transform is doing real work on a ONE-word chip. Inside 3.3s ceiling.
    * `issue.code` KEEPS monospace. A code is the backends own literal and is what an author
      quotes when a refusal is not self-explanatory.
    * `expected …  got …` KEEPS monospace. Both sides are `JSON.stringify` output, read against
      each other character by character, which is the case 3.1 reserves the family for.
    * `fix_hint`, `message` and the override sentence carry NO family and gain none. They are
      the backends prose, rendered verbatim (Requirement 8.9), and prose is skimmed by word
      shape. Not a character of any of the three strings changes here.
  */
  const body = (
    <>
      <span className="text-micro" style={{ color: colour, fontWeight: 700, textTransform: 'uppercase' }}>
        {severity}
      </span>{' '}
      <span className="text-micro" style={{ color: token.content.muted, fontFamily: token.font.mono }}>{issue.code}</span>{' '}
      <span style={{ color: token.content.primary }}>{issue.fix_hint ? issue.fix_hint : issue.message}</span>
      {issue.fix_hint && issue.message && issue.fix_hint !== issue.message ? (
        <span style={{ display: 'block', color: token.content.secondary }}>{issue.message}</span>
      ) : null}
      {issue.expected !== null && issue.expected !== undefined ? (
        <span style={{ display: 'block', color: token.content.muted, fontFamily: token.font.mono }}>
          expected {JSON.stringify(issue.expected)} · got {JSON.stringify(issue.actual ?? null)}
        </span>
      ) : null}
      {issue.server_override ? (
        <span style={{ display: 'block', color: statusToken('warning').fg }} data-testid="server-override">
          The server recomputed this value; the strategy will run with the server's version.
        </span>
      ) : null}
    </>
  );

  const attributes = {
    'data-testid': 'validation-issue',
    'data-code': issue.code || undefined,
    'data-severity': severity,
    'data-node-id': issue.node_id || undefined,
    'data-edge-id': issue.edge_id || undefined,
    'data-field': issue.field || undefined,
    'data-scope': issue.edge_id ? 'edge' : issue.node_id ? 'node' : 'graph',
    'data-server-override': issue.server_override ? 'true' : undefined,
  };

  return (
    <li style={{ borderTop: `1px solid ${token.line.default}`, padding: '4px 0' }} className="text-micro">
      {onFocus ? (
        <button
          type="button"
          onClick={onFocus}
          aria-label={`${severity}: ${issue.fix_hint || issue.message} — go to ${target}`}
          {...attributes}
          style={{ display: 'block', width: '100%', textAlign: 'left', background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', color: token.content.primary }}
        >
          {body}
        </button>
      ) : (
        <div {...attributes}>{body}</div>
      )}
    </li>
  );
};

/**
 * A refused connection, in the issue list (task 24.4a, Requirement 5.4).
 *
 * The persistent half of the pair. The callout at the drop point is transient by design, so
 * without this a reason that has faded is gone — and the author who looked away for three
 * seconds is back to drawing the same illegal edge to find out why it was illegal.
 *
 * The words are {@link connectionRefusalLines}', so both surfaces quote the server the same
 * way and neither can drift from the other. Not a `<button>`, unlike its siblings: a refused
 * edge is not in the graph, so there is nothing on the canvas to focus.
 */
const RefusedConnectionRow = ({ issue }) => {
  const lines = connectionRefusalLines(issue);
  if (lines.length === 0) return null;
  return (
    <li
      data-testid="refused-connection"
      data-code={issue.code || undefined}
      data-node-id={issue.node_id || undefined}
      data-field={issue.field || undefined}
      data-has-fix-hint={lines.length > 1 ? 'true' : 'false'}
      className="text-micro"
      style={{
        // The same rail and rhythm as `ValidationIssueRow`, and now literally the same
        // expression — that row read the shim for this line until task 24.4's follow-up, so
        // the two rows sit in one list without a seam by construction rather than by
        // coincidence.
        borderTop: `1px solid ${token.line.default}`,
        padding: '4px 0',
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
      }}
    >
      <span data-testid="refused-connection-message" style={{ color: token.status.guidance.fg }}>
        {lines[0]}
      </span>
      {lines.length > 1 ? (
        <span data-testid="refused-connection-hint" style={{ color: token.content.secondary }}>
          {lines[1]}
        </span>
      ) : null}
    </li>
  );
};

/**
 * The issue list (Requirements 8.9, 8.10, 5.4).
 *
 * Three groups from the report, because it has three kinds of subject and the third one is the
 * one a naive per-node projection loses: `MISSING_REQUIRED_CATEGORY` and the other graph-level
 * codes name neither a node nor an edge, so they get their own group rather than being dropped.
 *
 * Plus a fourth group the report cannot supply: refused connections. A refused edge was never
 * added to the graph, so no `POST /api/strategies/validate` will ever mention it — the only
 * record of it is the client-side refusal that stopped it, and `§9.3` asks for that record to
 * outlive the transient callout that announced it.
 */
const ValidationIssuePanel = ({
  markers,
  stale,
  refusals,
  onFocusNode,
  onFocusEdge,
  nodeLabels = {},
  collapsed,
  onCollapsedChange,
}) => {
  /*
    `useState` runs BEFORE the early-return guard below, on purpose: React's Rules of
    Hooks require every hook to execute on every render of this component, and the guard
    returns null on some renders (no issues, no refusals) and not others - a hook placed
    after it would run a different number of times depending on the graph's state, which
    is exactly what the rule forbids.

    Collapsed by default so the report cannot cover the canvas the moment a graph has an
    issue (which, mid-edit, is most of the time). The panel STAYS MOUNTED either way -
    `data-testid="validation-issues"` and everything inside it are always in the DOM, so a
    reader (this file's own tests included) that asks "what does the report say" gets the
    same answer whether the author has looked at it or not. Only the BODY's visibility
    changes, via `display: none`, which leaves `.textContent` intact on a hidden node -
    collapsing must never look like the report going stale or disappearing.

    The small always-visible piece is the header: the two counts and a chevron, so an
    author who has not opened it can still see the total at a glance without the list
    itself claiming any canvas space.
  */
  /*
    Phase 3c: the collapse is the page's, not this panel's, so the validation summary line in
    the header can open the list. Still collapsed by default — the page's state starts `true`.
  */
  if (markers.issues.length === 0 && refusals.length === 0) return null;
  const setCollapsed = (update) => onCollapsedChange(typeof update === 'function' ? update(collapsed) : update);
  const nodeMarkers = Object.values(markers.nodes);
  const edgeMarkers = Object.values(markers.edges);


  return (
    <div
      data-testid="validation-issues"
      data-stale={stale ? 'true' : 'false'}
      data-error-count={markers.errorCount}
      data-warning-count={markers.warningCount}
      data-graph-issue-count={markers.graph.length}
      data-override-count={markers.overrides.length}
      data-refusal-count={refusals.length}
      data-collapsed={collapsed ? 'true' : 'false'}
      style={{ borderTop: `1px solid ${token.line.default}` }}
    >
      <button
        type="button"
        data-testid="validation-issues-toggle"
        onClick={() => setCollapsed((current) => !current)}
        aria-expanded={!collapsed}
        aria-controls="validation-issues-body"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          width: '100%',
          padding: '8px 12px',
          background: 'transparent',
          border: 'none',
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        {collapsed ? (
          <ChevronRight size={14} style={{ color: token.content.muted, flexShrink: 0 }} />
        ) : (
          <ChevronDown size={14} style={{ color: token.content.muted, flexShrink: 0 }} />
        )}
        <h3 className="text-micro" style={{ color: token.content.secondary, margin: 0, textTransform: 'uppercase', letterSpacing: 1 }}>
          Validation issues
        </h3>
        {markers.errorCount > 0 && (
          <span
            data-testid="validation-issues-error-badge"
            className="text-micro"
            style={{ color: SEVERITY_COLOUR[SEVERITY_ERROR], fontWeight: 600 }}
          >
            {markers.errorCount} error{markers.errorCount === 1 ? '' : 's'}
          </span>
        )}
        {markers.warningCount > 0 && (
          <span
            data-testid="validation-issues-warning-badge"
            className="text-micro"
            style={{ color: SEVERITY_COLOUR[SEVERITY_WARNING], fontWeight: 600 }}
          >
            {markers.warningCount} warning{markers.warningCount === 1 ? '' : 's'}
          </span>
        )}
        {markers.errorCount === 0 && markers.warningCount === 0 && (
          <span className="text-micro" style={{ color: token.content.muted }}>
            No issues
          </span>
        )}
      </button>
      <div
        id="validation-issues-body"
        style={{
          display: collapsed ? 'none' : 'block',
          padding: '0 12px 8px',
          overflowY: 'auto',
          maxHeight: 260,
        }}
      >
      {/*
        Only when a report exists. With refusals alone there is no report for this sentence to
        be about, and telling an author their report is one edit old when they have never had
        one is a worse lie than saying nothing.
      */}
      {stale && markers.issues.length > 0 ? (
        <ValidationSurface
          surface="guidance"
          provenance="local"
          variant="block"
          title="This report describes an earlier version of this graph."
          data-testid="validation-issues-stale"
          className="mb-1"
        >
          The canvas has changed since, so these markers are not shown on it.
        </ValidationSurface>
      ) : null}

      {/*
        Refused connections first: it is the thing the author did most recently, and the
        transient callout that announced it may already be gone.
      */}
      {refusals.length > 0 && (
        <section aria-label="Connections that were refused" data-testid="refused-connections">
          {/* All four group headings in this panel read `token.content.muted`. Task 24.4a wrote
              this one that way while its three siblings still went through the shim; the
              follow-up moved them onto the same token, so the four are now one decision.

              On the CAPS axis they are not one decision, and Requirement 3.3 is what separates
              them. The two fixed headings — `Refused connections` and `Whole strategy`, two words
              each, plus a parenthesised count — keep `uppercase`. The two per-marker headings
              below do not: `Block rsi-1 — 2 errors, 1 warning` is six words before the count is
              even read, which is past the ceiling, and the first of those words is an identifier
              the transform would print in a case the graph does not use. */}
          <h4 className="text-micro" style={{ color: token.content.muted, margin: '4px 0 0', textTransform: 'uppercase' }}>
            Refused connections ({refusals.length})
          </h4>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {refusals.map((issue) => (
              <RefusedConnectionRow key={refusalSignature(issue)} issue={issue} />
            ))}
          </ul>
        </section>
      )}

      {markers.graph.length > 0 && (
        <section aria-label="Issues with the whole strategy" data-testid="graph-issues">
          <h4 className="text-micro" style={{ color: token.content.muted, margin: '4px 0 0', textTransform: 'uppercase' }}>
            Whole strategy ({markers.graph.length})
          </h4>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {markers.graph.map((issue, index) => (
              <ValidationIssueRow key={`graph-${issue.code}-${index}`} issue={issue} onFocus={null} />
            ))}
          </ul>
        </section>
      )}

      {nodeMarkers.map((marker) => (
        <section key={`node-${marker.id}`} aria-label={`Issues with block ${marker.id}`}>
          <h4
            className="text-micro"
            data-testid="node-issue-group"
            data-node-id={marker.id}
            data-severity={marker.severity}
            data-issue-count={marker.count}
            // Requirement 3.3 — `uppercase` DROPPED. `markerLabel` returns `2 errors, 1 warning`,
            // so the shortest form of this heading is five words and the usual one is more. The
            // second reason is the stronger one: `marker.id` is a node id, and all-caps rendered
            // it in a case the canvas, the payload and the backend report never use.
            style={{ color: token.content.secondary, margin: '4px 0 0' }}
          >
            {/* Phase 3c (B6): the block's name on the canvas, then the id the report keys it by,
                so a row says WHERE as well as what. A node the canvas no longer holds (a stale
                report) keeps the bare id rather than borrowing a label it does not have. */}
            {nodeLabels[marker.id] ? `${nodeLabels[marker.id]} (${marker.id})` : `Block ${marker.id}`} — {markerLabel(marker)}
          </h4>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {marker.issues.map((issue, index) => (
              <ValidationIssueRow
                key={`${marker.id}-${issue.code}-${index}`}
                issue={issue}
                nodeLabel={nodeLabels[marker.id]}
                onFocus={() => onFocusNode(marker.id)}
              />
            ))}
          </ul>
        </section>
      ))}

      {edgeMarkers.map((marker) => (
        <section key={`edge-${marker.id}`} aria-label={`Issues with connection ${marker.id}`}>
          <h4
            className="text-micro"
            data-testid="edge-issue-group"
            data-edge-id={marker.id}
            data-severity={marker.severity}
            data-issue-count={marker.count}
            // Requirement 3.3 — `uppercase` DROPPED, for the same two reasons as the node heading
            // above, and harder: an edge id is `reactflow__edge-rsi-1out-logic-2in`, which caps
            // turns into a string that matches nothing the author can look up.
            style={{ color: token.content.muted, margin: '4px 0 0' }}
          >
            Connection {marker.id} — {markerLabel(marker)}
          </h4>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {marker.issues.map((issue, index) => (
              <ValidationIssueRow
                key={`${marker.id}-${issue.code}-${index}`}
                issue={issue}
                onFocus={() => onFocusEdge(marker.id)}
              />
            ))}
          </ul>
        </section>
      ))}
      </div>
    </div>
  );
};

/**
 * The validation summary line (Phase 3c, B6).
 *
 * Replaces the two full-width banners — the local advisory ("6 errors: Node has no incoming
 * connections") and "Validation unavailable" — which together pushed the canvas down about
 * 120px whenever a graph had an issue, which mid-edit is most of the time. This is one line in
 * the header's refusal row, which is always there, so an issue appearing moves nothing.
 *
 * It says WHAT (the counts and the first message, verbatim), WHERE (the block's name on the
 * canvas) and offers the jump: "Go to <block>" selects the block, centres the canvas on it and
 * moves focus to the inspector; pressed again it steps to the next block with an issue. "Show
 * list" opens the issue panel when there is a report to list.
 *
 * One source at a time, as before: the backend's verdict when it applies to this graph, the
 * local advisory check otherwise — never both (design.md, advisory vs authority). A local
 * verdict still carries {@link LOCAL_CHECK_NOTE} verbatim, once for the whole line.
 */
const ValidationSummaryLine = ({
  provenance,
  errorCount,
  warningCount,
  firstMessage,
  targets,
  onGoTo,
  onShowList,
  unavailable,
  localNoteShown,
}) => {
  const [cursor, setCursor] = useState(0);
  const signature = targets.map((target) => target.id).join('\u0000');
  const [seenSignature, setSeenSignature] = useState(signature);
  if (seenSignature !== signature) {
    // The set of blocks with issues changed: start again from the first.
    setSeenSignature(signature);
    setCursor(0);
  }
  const hasIssues = errorCount + warningCount > 0;
  if (!hasIssues && !unavailable) return null;

  const surface = errorCount > 0 ? 'error' : 'warning';
  const IssueIcon = surfaceIcon(surface);
  const issueFg = statusToken(surfaceTreatment(surface).tokenState).fg;
  const UnavailableIcon = surfaceIcon('warning');
  const warningFg = statusToken(surfaceTreatment('warning').tokenState).fg;
  const index = targets.length === 0 ? 0 : cursor % targets.length;
  const next = targets[index] || null;
  const linkStyle = {
    background: 'transparent',
    border: 'none',
    padding: 0,
    cursor: 'pointer',
    color: token.brand.base,
    textDecoration: 'underline',
    textUnderlineOffset: 2,
    font: 'inherit',
  };

  return (
    <div
      data-testid="validation-summary"
      data-provenance={provenance}
      className="text-micro"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        columnGap: 12,
        rowGap: 2,
        minWidth: 0,
        flex: '1 1 24rem',
        paddingLeft: 8,
        borderLeft: `2px ${provenanceRail(provenance)} ${hasIssues ? issueFg : warningFg}`,
        color: token.content.secondary,
      }}
    >
      {hasIssues ? (
        <span
          role={surfaceRole(surface)}
          data-testid={provenance === 'local' ? 'local-advisory' : 'confirmed-verdict'}
          data-surface={surface}
          data-error-count={errorCount}
          data-warning-count={warningCount}
          style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 6 }}
        >
          <IssueIcon size={12} aria-hidden="true" style={{ color: issueFg, alignSelf: 'center' }} />
          <span style={{ color: issueFg, fontWeight: 700 }}>
            {errorCount > 0 ? `${errorCount} error${errorCount === 1 ? '' : 's'}` : null}
            {errorCount > 0 && warningCount > 0 ? ' · ' : null}
            {warningCount > 0 ? `${warningCount} warning${warningCount === 1 ? '' : 's'}` : null}
          </span>
          {firstMessage ? <span style={{ color: token.content.primary }}>— {firstMessage}</span> : null}
          {localNoteShown ? <span data-ds="validation-provenance-note">{LOCAL_CHECK_NOTE}</span> : null}
        </span>
      ) : null}
      {hasIssues && next ? (
        <button
          type="button"
          data-testid="validation-summary-goto"
          data-node-id={next.id}
          onClick={() => {
            onGoTo(next.id);
            setCursor(index + 1);
          }}
          style={linkStyle}
        >
          {index === 0 ? `Go to ${next.label}` : `Next: ${next.label}`}
          {targets.length > 1 ? ` (${index + 1} of ${targets.length})` : ''}
        </button>
      ) : null}
      {hasIssues && onShowList ? (
        <button type="button" data-testid="validation-summary-show-list" onClick={onShowList} style={linkStyle}>
          Show list
        </button>
      ) : null}
      {unavailable ? (
        <span
          role="status"
          data-testid="validation-unavailable"
          data-code={unavailable.code}
          data-status={unavailable.status}
          style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 6 }}
        >
          <UnavailableIcon size={12} aria-hidden="true" style={{ color: warningFg, alignSelf: 'center' }} />
          <span style={{ color: warningFg, fontWeight: 700 }}>{unavailable.headline}</span>
          {unavailable.detail ? <span>{unavailable.detail}</span> : null}
          {localNoteShown && !hasIssues ? <span data-ds="validation-provenance-note">{LOCAL_CHECK_NOTE}</span> : null}
        </span>
      ) : null}
      {/* The note sits INSIDE whichever announced span carries the verdict, so a screen reader
          hears the provenance with the counts, not as a stray sibling. */}
    </div>
  );
};

/**
 * The transient refusal callout, anchored at the refused drop point (task 24.4a, `§9.3`).
 *
 * WHY IT IS HERE AND NOT AT THE TOP OF THE PAGE
 * ---------------------------------------------
 * The reason used to be a full-width banner above the palette, canvas and inspector. A drop is
 * made at the pointer; the explanation appeared several hundred pixels away, above the fold of
 * attention, so reading it meant looking away from the cursor and then finding the port again.
 * This sits where the drop was refused.
 *
 * HOW IT IS ANCHORED
 * ------------------
 * `left` / `top` are pixel offsets **inside the canvas element's own box**, measured exactly the
 * way `handleDrop` measures a dropped block: `event.clientX - bounds.left`, with `bounds` from
 * `reactFlowWrapper`'s `getBoundingClientRect()`. That measurement is only safe because task
 * 24.2a made the inspector a sibling grid track rather than an overlay — nothing floats over
 * the canvas, so a client coordinate minus the canvas's own origin is the canvas's own
 * coordinate, with no compensation for a panel that may or may not be covering it.
 *
 * The callout is placed in CSS pixels, not React Flow graph coordinates, and deliberately so:
 * it is annotating a *gesture*, which happened at a place on screen, not a *node*, which lives
 * at a place in the graph. Panning the canvas afterwards should not drag the note along.
 *
 * `transform: translate(-50%, -100%)` puts it centred just above the pointer rather than under
 * it, and `pointerEvents: 'none'` guarantees it can neither swallow the next drag nor take
 * focus — it holds no control, so there is nothing in it to reach.
 *
 * The `guidance` surface is `§9.3`'s guidance row: `status.guidance`, a dashed border, the
 * `Info` icon and `role="status"`. Dashed and polite is what makes a refused drag read as "not
 * yet" rather than "broken" — the author is mid-action, and nothing is wrong with their saved
 * strategy.
 *
 * `provenance="local"` because it is: `lib/connectionLegality.js` stamps every refusal
 * `provisional: true / authority: 'client-provisional'` and lets `reconcileWithBackend()`
 * override it. So the callout carries the provisional sentence as well as the dashed rail. That
 * is not hedging — the backend has genuinely not seen this edge, because a refused edge was
 * never added to the graph any validation request describes.
 */
const ConnectionRefusalCallout = ({ issue, point }) => {
  const lines = connectionRefusalLines(issue);
  if (lines.length === 0 || point === null) return null;
  return (
    <div
      data-testid="connection-refusal-callout"
      data-anchor-x={Math.round(point.x)}
      data-anchor-y={Math.round(point.y)}
      data-has-fix-hint={lines.length > 1 ? 'true' : 'false'}
      style={{
        position: 'absolute',
        left: point.x,
        top: point.y,
        transform: 'translate(-50%, -100%)',
        maxWidth: 320,
        // Above the canvas and the empty-state hint, below nothing: it is the newest thing
        // said and the only thing said about this gesture.
        zIndex: 12,
        pointerEvents: 'none',
        background: token.surface.panel,
        borderRadius: token.radius.md,
        boxShadow: token.shadow.raised,
      }}
    >
      <ValidationSurface
        surface="guidance"
        provenance="local"
        variant="block"
        title={lines[0]}
        data-testid="connection-refusal-alert"
      >
        {lines.length > 1 ? (
          <span data-testid="connection-refusal-hint">{lines[1]}</span>
        ) : null}
      </ValidationSurface>
    </div>
  );
};

/** One status-strip cell. `known={false}` renders the honest unknown, never a passing state. */
const StatusCell = ({ testId, label, state, text, detail, known = true, tone = null }) => (
  <span
    data-testid={testId}
    data-state={state}
    data-known={known ? 'true' : 'false'}
    title={detail || undefined}
    style={{
      color: tone || (known ? token.content.secondary : token.content.muted),
      display: 'inline-flex',
      gap: 4,
    }}
  >
    <span style={{ color: token.content.muted }}>{label}</span>
    <span style={{ fontWeight: 700 }}>{text}</span>
    {known ? null : <span style={{ color: token.content.muted }}>(unknown)</span>}
  </span>
);

/*
  ── The status strip's five tone maps (Requirement 8.11, §4.1) ───────────────────────────
  Five cells, five state vocabularies, one mechanism. Each cell used to decide its hue with a
  ternary chain naming `C.red` / `C.green` / `C.gold` directly; the hue now comes from
  `statusToken`, and the only thing spelled here is which of its groups a state belongs to.

  Written as data, not as conditionals, for one reason worth the extra lines: a state this
  build deliberately does NOT colour is visibly ABSENT from its map, rather than being the
  tail of an `else` that nobody can tell apart from an oversight. `validating` taking no hue
  and `COMPLETED` taking no green are decisions, and this is where they are legible.

  An unmapped state gives `null`, which is `StatusCell`'s own tone — `content.secondary` when
  the cell knows its state, `content.muted` when it does not. Neither is a passing colour,
  which is what Requirement 8.11 asks for a state nobody has measured.
*/
const cellTone = (map, state) =>
  (Object.prototype.hasOwnProperty.call(map, state) ? statusToken(map[state]).fg : null);

/**
 * `validationSummary`'s five states. `unvalidated` and `validating` take no hue: a check that
 * has not run, or is in flight, is not a verdict and must not read as one.
 */
const VALIDATION_TONE = Object.freeze({
  [VALIDATION_STATES.INVALID]: 'error',
  [VALIDATION_STATES.VALID]: 'ok',
  [VALIDATION_STATES.UNAVAILABLE]: 'warning',
});

/**
 * `deriveFeedState`'s six words. `UNKNOWN` is the only one absent, and that absence is exactly
 * the `feed.known` test it replaces: `graphValidation.js` returns `known: false` in precisely
 * the branches that return `UNKNOWN`.
 *
 * The four measured-but-not-live states share the WARNING hue rather than each taking the group
 * `statusToken` would give its own name — `statusToken('stale')` and `statusToken('disconnected')`
 * are both the error hue. That is preserved from before this retoken, not chosen here: a delayed
 * or dropped market feed is a condition of the DATA, and this strip keeps the error hue for a
 * verdict about the strategy. Escalating it is a design decision, not a retoken.
 */
const FEED_TONE = Object.freeze({
  [FEED_STATES.LIVE]: 'live',
  [FEED_STATES.DELAYED]: 'warning',
  [FEED_STATES.STALE]: 'warning',
  [FEED_STATES.DISCONNECTED]: 'warning',
  [FEED_STATES.INSUFFICIENT_DATA]: 'warning',
});

/**
 * `SAVE_STATES`. `UNSAVED` and `SAVING` take no hue — neither is an outcome, and a save in
 * flight coloured green is a save the author will believe happened.
 */
const SAVE_TONE = Object.freeze({
  [SAVE_STATES.SAVED]: 'ok',
  [SAVE_STATES.REFUSED]: 'rejected',
  [SAVE_STATES.FAILED]: 'failed',
});

/**
 * `TRAINING_STATES`. Only `FAILED` carries a hue, as before this retoken: `COMPLETED`
 * deliberately takes no green, because a finished training run is not a statement that the
 * strategy will run.
 */
const TRAINING_TONE = Object.freeze({
  [TRAINING_STATES.FAILED]: 'failed',
});

/**
 * `REALTIME_STATES`. `DISCONNECTED` takes the warning hue and not the error hue
 * `statusToken('disconnected')` would give it, for the reason {@link FEED_TONE} states: the
 * socket dropping is a fact about the transport, the cell says so in words, and
 * `REALTIME_LABELS` is what a screen reader receives. `CONNECTING` and `UNAVAILABLE` take none
 * — one is mid-flight and the other never had a connection to lose.
 */
const REALTIME_TONE = Object.freeze({
  [REALTIME_STATES.CONNECTED]: 'connected',
  [REALTIME_STATES.DISCONNECTED]: 'warning',
});

// ---------------------------------------------------------------------------
// The builder
// ---------------------------------------------------------------------------

/**
 * @param {object} props
 * @param {object} [props.feedObservation] A **direct** observation of the market feed held by
 *   a caller: `{ connected, lastEventAt, timeframe, expectedIntervalMs, availableBars,
 *   warmupBars }`. Normally absent, and then the strip's feed reading comes from the backend:
 *   task 7.11 polls `GET /strategy-operations/strategies/{id}/data-quality` for a saved
 *   strategy and renders the server's own state and `display` sentence. An unsaved canvas has
 *   no version to report on, a read in flight or a failed read is reported as an explicit
 *   unknown, and none of those is ever shown as `LIVE` (Requirements 19.7-19.10). When this
 *   prop *is* supplied it wins, because a direct observation is closer to the feed than a
 *   report about the saved version.
 * @param {object} [props.trainingJob] One training job as `GET /training/jobs/{job_id}`
 *   reports it (task 6.6): `{ job_id, status, epoch_current, epochs_total, progress,
 *   eta_seconds, eta_state, failure_reason, ... }`. Absent means unknown, not trained.
 * @param {object} [props.trainingBlock] A blocked training half — either the save
 *   response's `training` field with `state: 'BLOCKED'`, or the 422 `detail` from
 *   `POST /training/jobs`. Rendered with its required and available quantities
 *   (Requirement 14.9). A save made from this page sets it from its own response; the prop
 *   exists so a caller that already holds one can hand it over.
 * @param {string} [props.deploymentId] The running deployment this canvas is watching, if
 *   any (task 8.5). Supplied rather than discovered because a deployment is not a property
 *   of the canvas: one saved strategy can have several, and the runtime state on screen has
 *   to be attributable to the one the caller opened. Absent means the `deployment.*` and
 *   `execution.*` channels are not subscribed — not that there is no deployment.
 * @param {boolean} [props.realtimeEnabled] Switch the realtime subscription off for a view
 *   that does not want one. The 30 s status poll still runs, so the strip stays honest.
 */
function StrategyBuilderCanvas({
  initialStrategy,
  strategyProp,
  onBackProp,
  onBacktestProp,
  feedObservation = null,
  trainingJob = null,
  trainingBlock = null,
  deploymentId = '',
  realtimeEnabled = true,
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const strategy = strategyProp ?? location.state?.strategy ?? null;
  const onBack = onBackProp ?? (() => navigate('/app/strategies'));
  /*
    Task 24.8, Requirement 5.6. The default hands off by ROUTE, which is the whole of Property
    24's structural half — this page never imports the page it hands off to.

    `payload.route` carries `?strategy_id=`, the parameter that page actually reads, so the
    handoff survives a bookmark and a reload. Route state is still passed as well, because that
    page names the strategy from whichever of its three entry paths answered first and a handed
    over record spares it a read. A caller that injects `onBacktestProp` receives the same
    `route`, so it can navigate wherever it likes without re-deriving the address.
  */
  const onBacktest = useMemo(
    () => onBacktestProp
      ?? ((payload) => navigate(payload.route ?? '/app/backtest', { state: { strategy: payload } })),
    [onBacktestProp, navigate],
  );

  const { zoomIn, zoomOut, fitView, screenToFlowPosition, setCenter, getZoom, getNode } = useReactFlow();
  const nodesInitialized = useNodesInitialized();

  /* ── Task 24.7: the tablet review mode (§11.6, Requirements 17.4, 15.3) ─────────────────
   *
   * REPLACES A BLANKET GATE, NOT A LAYER ON TOP OF ONE. Below `LAPTOP` this route used to get
   * the shell's restricted branch and nothing else: `shell/ResponsiveGate` stated the
   * restriction in a strip and then rendered this page completely unchanged, so every editing
   * control was live at a width the three-track shell cannot lay out — 240px of palette plus
   * 320px of inspector out of 712–967px leaves the canvas under 400px. (Before task 8.5 the
   * answer below 1000px was `DesktopOnlyOverlay`'s blur over the whole app, which §11.6 calls
   * the absence of behaviour rather than a behaviour.) This is the defined behaviour both were
   * missing: the canvas takes the full width and reading stays on, writing stops.
   *
   * ONE BOOLEAN, READ FROM THE GATE. Everything below branches on `reviewMode` and nothing
   * re-derives a breakpoint. The page does not measure its own box for this decision — see the
   * import comment on `shell/ResponsiveGate` for why a second measurement would put the mode
   * and the strip that explains it at different widths.
   */
  const { access: viewportAccessState } = useViewportAccess();
  const reviewMode = viewportAccessState === ACCESS.RESTRICTED;
  /** `REVIEW_MODE_MIN_WIDTH_PX` in review mode, `null` outside it. Feeds every refusal. */
  const reviewMinimumWidthPx = reviewMode ? REVIEW_MODE_MIN_WIDTH_PX : null;

  const { pushState, undo, redo, canUndo, canRedo } = useUndoRedo();
  // Local checks are advisory. They render only while the backend has no verdict for the
  // graph currently on the canvas; see `backendAuthoritative` below.
  const { errors, warnings, isValid, validateGraph } = useValidation();

  const registry = useRegistry();
  const [retryingRegistry, setRetryingRegistry] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [isSavingStrategy, setIsSavingStrategy] = useState(false);
  const [saveState, setSaveState] = useState('');
  const [saveStatus, setSaveStatus] = useState(SAVE_STATES.UNSAVED);
  const [saveIssues, setSaveIssues] = useState([]);
  // A save refused by the PLAN (403 `{code, message, required_plan, …}` from
  // `check_strategy_quota`), rendered as an upgrade prompt rather than a status-line string.
  const [planRefusal, setPlanRefusal] = useState(null);
  // A blocked training half observed by this page's own save. Separate from `saveIssues`
  // because the two say different things: a save issue means nothing was persisted, while a
  // training block means the version WAS saved and only training was refused (Requirements
  // 14.3, 14.4, 14.7, 14.8 — and no job row exists either way).
  const [observedTrainingBlock, setObservedTrainingBlock] = useState(null);
  /** Whether task 10.5's deploy flow is open, and the target its Configure step has been given. */
  const [deployOpen, setDeployOpen] = useState(false);
  const [deployTarget, setDeployTarget] = useState('');
  const [collapsedCategories, setCollapsedCategories] = useState({});
  const [inspectorOpen, setInspectorOpen] = useState(true);
  /** A pending "go to": move focus to the inspector once it shows this node (Phase 3c). */
  const [inspectorFocusRequest, setInspectorFocusRequest] = useState(null);
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [canvasNotice, setCanvasNotice] = useState(null);
  // CI-01: bumped after a custom indicator is saved, so the palette re-reads the library.
  const [customIndicatorRefresh, setCustomIndicatorRefresh] = useState(0);
  /*
    The two surfaces a refusal reaches (task 24.4a, §9.3).

    `connectionRefusal` is the transient callout: `{ issue, point }`, where `point` is a pixel
    offset inside the canvas box. `refusalHistory` is the persistent issue-list entry, newest
    first and bounded — it is what makes a faded callout recoverable.

    Both are written once per drag, on `onConnectEnd`, from `pendingRefusalRef`. There is no
    `connectionIssue` state any more: it existed to feed the full-width banner this task
    removed, and React Flow calls `isValidConnection` for every handle the pointer crosses, so
    holding the mid-drag verdict in state re-rendered the whole page several times per drag to
    move a band nobody was looking at. The ref carries it instead. The author's mid-drag signal
    is the dimmed ports (`dragLegality`), which is the right one — it is on the ports.
  */
  const [connectionRefusal, setConnectionRefusal] = useState(null);
  const [refusalHistory, setRefusalHistory] = useState([]);
  const [dragLegality, setDragLegality] = useState(null);
  const [inspectorBlocking, setInspectorBlocking] = useState({});

  const reactFlowWrapper = useRef(null);
  const nodeSeq = useRef(0);
  const loadedStrategy = initialStrategy || strategy || null;
  const [strategyIdState, setStrategyIdState] = useState(loadedStrategy?.id || null);
  const [strategyName, setStrategyName] = useState(loadedStrategy?.name || 'Untitled Strategy');
  /*
    Task 24.8. The version label the SERVER last stated, and the graph it stated it for.

    `savedVersion` is written from {@link serverVersionLabel} and from nowhere else — seeded from
    the record this canvas was opened with, which is a server record, and replaced by each save
    response. So it is either a label a server sent or `null`. It is never incremented, never
    defaulted and never written by an edit; the header chip and the save toast both read it, which
    is what makes them agree by construction rather than by coincidence (Requirement 5.7).

    `savedGraphKey` is the `semanticGraphKey` of the graph a successful save sent. It exists so
    that "unsaved" is an observation rather than a flag somebody has to remember to set: the graph
    on the canvas either hashes to what was last sent or it does not. It stays `null` until this
    session saves, and a graph loaded from the server counts as saved, because it is — see
    `unsaved` at the header.
  */
  const [savedVersion, setSavedVersion] = useState(() => serverVersionLabel(loadedStrategy));
  const [savedGraphKey, setSavedGraphKey] = useState(null);

  // The canvas starts empty. It used to be seeded with a `ccxt_asset_feed` node carrying
  // `symbol: "BTC/USDT"` and `timeframe: "15m"` — a market nobody chose, which is SB-06 — and
  // that node carried no registry descriptor, so it could not be serialized at all.
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);

  // -- registry-derived views ---------------------------------------------

  const paletteSections = useMemo(
    () => (registry.isReady ? getPaletteSections() : []),
    [registry],
  );

  const registryPayload = useMemo(
    () => (registry.isReady ? legalityPayload(registry) : null),
    [registry],
  );

  /** React Flow renderer selectors, one per served block id (`fromCanonical` sets `type`). */
  const nodeTypes = useMemo(() => {
    const map = {};
    for (const block of registry.blocks) map[block.block_id] = DynamicNode;
    return map;
  }, [registry]);

  // -- the one serialization path -----------------------------------------

  /**
   * The canvas as a canonical graph, or the `CanonicalGraphError` that stopped it.
   *
   * Held rather than recomputed per call site so the save path, the connection validator and
   * the drag-time dimming all judge exactly the same graph.
   */
  const canonical = useMemo(() => {
    try {
      return {
        graph: toCanonical(nodes, edges, {
          name: strategyName,
          strategy_id: strategyIdState || '',
        }),
        error: null,
      };
    } catch (error) {
      if (error instanceof CanonicalGraphError) return { graph: null, error };
      throw error;
    }
  }, [nodes, edges, strategyName, strategyIdState]);

  const canonicalRef = useRef(canonical.graph);
  canonicalRef.current = canonical.graph;

  /**
   * The identity of what is on the canvas, semantically.
   *
   * `ui` is excluded, so dragging a node is not an edit: it neither marks the graph
   * unvalidated nor spends a request (Property 4 — the identity hash is invariant under
   * presentation-only change). Critically, marker write-back also lives outside the key
   * (`node.data.validation`), which is what stops the marker effect from re-triggering the
   * validation that produced the marker.
   */
  const graphKey = useMemo(() => semanticGraphKey(canonical.graph), [canonical.graph]);

  // -- validation: local advisory, backend authoritative ------------------

  useEffect(() => {
    validateGraph(nodes, edges);
  }, [nodes, edges, validateGraph]);

  const [validation, dispatchValidation] = useReducer(validationReducer, undefined, initialValidationState);

  /** Monotonic request id. Keyed against, so a late answer can be recognised as late. */
  const requestSeq = useRef(0);

  /**
   * Ask the backend. Never throws: every outcome is a dispatch, so a rejected request cannot
   * leave the machine stuck in `validating`.
   *
   * The call goes through `strategiesApi`, i.e. the shared authenticated axios instance. No
   * token is read or stored here.
   */
  const requestValidation = useCallback(async (key, graph) => {
    const requestId = requestSeq.current + 1;
    requestSeq.current = requestId;
    dispatchValidation({ type: 'request', requestId, graphKey: key });
    try {
      const report = await strategiesApi.validate(graph);
      // The endpoint answers 200 for an invalid graph, so a body without a boolean `valid`
      // is not "invalid" — it is a broken contract, and saying "invalid" would be a verdict
      // the backend never gave.
      if (report === null || typeof report !== 'object' || typeof report.valid !== 'boolean') {
        dispatchValidation({
          type: 'failed',
          requestId,
          error: {
            code: 'VALIDATION_MALFORMED',
            message:
              'The validation endpoint answered with a body that carries no verdict, so this ' +
              'graph has not been validated.',
          },
        });
        return;
      }
      dispatchValidation({ type: 'report', requestId, graphKey: key, report, at: Date.now() });
    } catch (error) {
      dispatchValidation({
        type: 'failed',
        requestId,
        error: {
          code: error?.code || 'VALIDATION_REQUEST_FAILED',
          status: error?.status ?? error?.response?.status ?? null,
          message: error?.message || 'The validation request failed.',
        },
      });
    }
  }, []);

  // Requirement 8.10, first half: the graph is unvalidated the moment it changes. This runs
  // before the debounce below, so there is no window in which an edited graph still reads as
  // valid.
  useEffect(() => {
    if (graphKey === null) {
      dispatchValidation({
        type: 'unserializable',
        issue: canonical.error
          ? saveIssue(canonical.error.code, canonical.error.message)
          : saveIssue('GRAPH_UNSERIALIZABLE', 'This canvas cannot be serialized.'),
      });
      return;
    }
    dispatchValidation({ type: 'edit', graphKey });
  }, [graphKey, canonical.error]);

  // Requirement 8.10, second half: one request, 400 ms after the *last* edit. The cleanup
  // cancels the pending timer on every further edit, so ten rapid edits cost one request.
  useEffect(() => {
    if (graphKey === null || nodes.length === 0) return undefined;
    const timer = setTimeout(() => {
      const graph = canonicalRef.current;
      if (graph === null) return;
      requestValidation(graphKey, graph);
    }, VALIDATION_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // `nodes.length` rather than `nodes`: a marker write-back changes the array identity but
    // not the count, and must not restart the debounce.
  }, [graphKey, nodes.length, requestValidation]);

  /** The report, but only while it describes the graph on the canvas. */
  const liveReport = reportAppliesToCanvas(validation) ? validation.report : null;

  /** True while the backend has an opinion about exactly this graph. It then owns the UI. */
  const backendAuthoritative = liveReport !== null;

  /**
   * Markers from the last report received, whether or not it still applies. The issue list
   * renders these labelled stale after an edit, because throwing away the only report the
   * author has seen is worse than telling them it is one edit old.
   */
  const heldMarkers = useMemo(() => collectMarkers(validation.report), [validation.report]);

  /** Markers that may be drawn on the canvas: only ever from a report for *this* graph. */
  const markers = backendAuthoritative ? heldMarkers : NO_MARKERS;

  /**
   * The advisory local checks, in marker shape — used only when the backend has not spoken
   * about this graph. Two verdicts are never rendered at once (design.md → advisory vs
   * authority): the moment a report lands for this graph it replaces these entirely.
   */
  const localNodeMarkers = useMemo(() => {
    const collected = {};
    const add = (entry, severity) => {
      if (!entry || !entry.nodeId) return;
      const marker =
        collected[entry.nodeId] ||
        (collected[entry.nodeId] = {
          scope: 'node',
          id: entry.nodeId,
          severity: null,
          errorCount: 0,
          warningCount: 0,
          count: 0,
          overrideCount: 0,
          codes: [],
          issues: [],
          source: 'local',
        });
      marker.count += 1;
      if (severity === SEVERITY_ERROR) marker.errorCount += 1;
      else marker.warningCount += 1;
      marker.severity = marker.errorCount > 0 ? SEVERITY_ERROR : SEVERITY_WARNING;
      const code = String(entry.type || 'ADVISORY').toUpperCase();
      if (!marker.codes.includes(code)) marker.codes.push(code);
      marker.issues.push({
        code,
        severity,
        node_id: entry.nodeId,
        edge_id: null,
        field: null,
        message: entry.message,
        expected: null,
        actual: null,
        // The local checks have no backend hint to quote, and this file does not invent one.
        fix_hint: '',
        advisory: true,
      });
    };
    for (const error of errors) add(error, SEVERITY_ERROR);
    for (const warning of warnings) add(warning, SEVERITY_WARNING);
    return collected;
  }, [errors, warnings]);

  const nodeMarkers = backendAuthoritative ? markers.nodes : localNodeMarkers;
  const graphUnvalidated =
    validation.state === VALIDATION_STATES.UNVALIDATED ||
    validation.state === VALIDATION_STATES.VALIDATING;

  /**
   * Stamp markers onto the nodes React Flow draws (Requirement 8.10).
   *
   * A new node object is produced **only** when that node's marker signature or unvalidated
   * flag actually changed; otherwise the same object, and the same array, come back. An
   * effect of this shape that returns a fresh array unconditionally is what caused the render
   * loop the previous task had to fix: new nodes → new canonical graph → new report → new
   * nodes, forever.
   */
  useEffect(() => {
    setNodes((current) => {
      let changed = false;
      const next = current.map((node) => {
        const marker = nodeMarkers[node.id] || null;
        const signature = markerSignature(marker);
        const held = node.data.validationSignature || '';
        if (held === signature && Boolean(node.data.unvalidated) === graphUnvalidated) return node;
        changed = true;
        return {
          ...node,
          data: {
            ...node.data,
            validation: marker,
            validationSignature: signature,
            unvalidated: graphUnvalidated,
            hasError: marker !== null && marker.severity === SEVERITY_ERROR,
            errorMessage: marker && marker.issues[0] ? marker.issues[0].message : undefined,
          },
        };
      });
      return changed ? next : current;
    });
  }, [nodeMarkers, graphUnvalidated]);

  /**
   * The same for edges (Requirement 8.10, the connection half).
   *
   * The marker rides in `edge.data.validation`; `data.port_type` is untouched, so this cannot
   * change what `toCanonical` serializes. `ariaLabel` is React Flow's accessible name for the
   * edge, and `label` puts the count on the path as text — the issues panel below lists the
   * same markers as reachable rows, because an SVG path is not a good place to read from.
   */
  useEffect(() => {
    const edgeMarkers = backendAuthoritative ? markers.edges : {};
    setEdges((current) => {
      let changed = false;
      const next = current.map((edge) => {
        const marker = edgeMarkers[edge.id] || null;
        const signature = markerSignature(marker);
        const data = edge.data && typeof edge.data === 'object' ? edge.data : {};
        if ((data.validationSignature || '') === signature) return edge;
        changed = true;
        const stroke = marker === null ? token.line.strong : markerStroke(marker);
        return {
          ...edge,
          animated: marker === null,
          label: marker === null ? undefined : markerLabel(marker),
          ariaLabel:
            marker === null
              ? `Connection ${edge.id}`
              : `Connection ${edge.id}: ${markerLabel(marker)}`,
          style: { ...(edge.style || {}), stroke, strokeWidth: 2, strokeDasharray: marker === null ? undefined : '6 3' },
          data: { ...data, validation: marker, validationSignature: signature },
        };
      });
      return changed ? next : current;
    });
  }, [markers, backendAuthoritative]);

  /**
   * Every required parameter still unset, per node — the save gate (Requirement 5.4).
   *
   * Computed for the whole graph rather than only the selected node, because a blocking
   * parameter on a node nobody has clicked blocks the save just the same. The inspector's
   * `onBlockingChange` is folded in on top, so what the form shows and what the gate enforces
   * cannot disagree.
   */
  const blockingParams = useMemo(() => {
    const collected = [];
    for (const node of nodes) {
      const descriptor = node.data.descriptor || getDescriptor(node.data.block_id);
      const fromDescriptor = descriptor ? blockingParamKeys(descriptor.params, node.data.params) : [];
      const fromInspector = inspectorBlocking[node.id] || [];
      const keys = [...new Set([...fromDescriptor, ...fromInspector])];
      for (const key of keys) {
        collected.push({ nodeId: node.id, blockId: node.data.block_id, field: key });
      }
    }
    return collected;
    // `registry` is a dependency because a descriptor arriving later changes the answer: a
    // node loaded before the registry answered has no parameter specs to be judged against.
  }, [nodes, inspectorBlocking, registry]);

  // -- canvas events ------------------------------------------------------

  // The history push stays outside the state updater: an updater may run twice, and a
  // side effect inside one would record the same edit twice.
  //
  // `select` changes are dropped rather than applied (§9.2, the structural guarantee behind
  // P8). React Flow reports a click as a node change, and applying it would write `selected`
  // into the `nodes` state — the array `toCanonical` serialises and the array the undo stack
  // holds — so a selection would become an edit and would land a "selected a block" entry in
  // the undo history. Selection lives in `selectedNodeId`; `renderedNodes` draws it from
  // there, so nothing is lost by not storing it. A change list that is nothing but selection
  // returns without a write at all, so no re-render and no history entry follow a click.
  //
  // Task 24.7 refuses the remaining edits at the WRITE, not at the control. `nodesDraggable`
  // and `nodesConnectable` are already false in review mode, so React Flow should not report a
  // position or an `add`/`remove` change at all — and if it ever did (a programmatic change, a
  // library regression, a future `NodeResizer`) this is the line that decides whether it lands
  // in the array `toCanonical` serialises. Node DIMENSIONS are refused with the rest: React
  // Flow keeps its own measured copy in the store, which is what `fitView` and `MiniMap` read,
  // so nothing here needs them and a read-only canvas should write nothing at all.
  const onNodesChange = useCallback((changes) => {
    const edits = changes.filter((change) => change.type !== 'select');
    if (edits.length === 0) return;
    if (reviewMode) return;
    const next = applyNodeChanges(edits, nodes);
    setNodes(next);
    pushState({ nodes: next, edges });
  }, [nodes, edges, pushState, reviewMode]);

  const onEdgesChange = useCallback((changes) => {
    if (reviewMode) return;
    const next = applyEdgeChanges(changes, edges);
    setEdges(next);
    pushState({ nodes, edges: next });
  }, [nodes, edges, pushState, reviewMode]);

  /*
    The refusal waiting for a drop point, and whether this drag produced an edge.

    A ref, not state, because React Flow calls `isValidConnection` for **every** handle the
    pointer passes over: the latest reason changes many times during one drag, and none of those
    intermediate values is worth a render. The reason is read once, on `onConnectEnd`, and
    placed at the point where the drop actually happened.

    `dragProducedEdgeRef` exists because React Flow calls `onConnect` *before* `onConnectEnd` on
    a successful drop, and by then the ref may still hold the reason a handle the pointer merely
    crossed on the way was illegal. Explaining a refusal after an accepted connection would be a
    plain lie about what just happened.
  */
  const pendingRefusalRef = useRef(null);
  const dragProducedEdgeRef = useRef(false);
  const refusalTimerRef = useRef(null);

  /** Take the transient callout down now, and cancel its timer. */
  const clearRefusalCallout = useCallback(() => {
    if (refusalTimerRef.current !== null) {
      clearTimeout(refusalTimerRef.current);
      refusalTimerRef.current = null;
    }
    setConnectionRefusal(null);
  }, []);

  // A pending timer outliving the page would call `setConnectionRefusal` on an unmounted tree.
  useEffect(
    () => () => {
      if (refusalTimerRef.current !== null) clearTimeout(refusalTimerRef.current);
    },
    [],
  );

  /** Record a refusal for `onConnectEnd` to place. No render: see `pendingRefusalRef`. */
  const noteRefusal = useCallback((issue) => {
    pendingRefusalRef.current = issue;
  }, []);

  /**
   * React Flow's `isValidConnection`: the R1–R8 gate from `connectionLegality.js`.
   *
   * The client check is UX latency only — the backend re-validates every graph it is sent —
   * but it fails closed: with no registry there is no compatibility matrix to judge against,
   * and "I cannot evaluate the rules" is not "the edge is legal".
   */
  const connectionValidator = useMemo(() => {
    if (registryPayload === null) return null;
    try {
      return reactFlowConnectionValidator({
        // A getter, so the validator stays correct as the canvas changes without being rebuilt
        // on every edit.
        graph: () => canonicalRef.current,
        registry: registryPayload,
        onReject: (issue) => noteRefusal(issue),
      });
    } catch {
      return null;
    }
  }, [registryPayload, noteRefusal]);

  const isValidConnection = useCallback(
    (connection) => {
      if (reviewMode) {
        // Review mode refuses through the SAME surface every other refusal uses, so a drag that
        // somehow started (a synthetic event, a pointer device React Flow's `nodesConnectable`
        // does not cover) is told why rather than silently doing nothing.
        noteRefusal(
          saveIssue(
            'REVIEW_MODE_READ_ONLY',
            'This screen is in review mode, so connections cannot be drawn here.',
            {
              fixHint: `Open this strategy on a screen at least ${REVIEW_MODE_MIN_WIDTH_PX}px wide `
                + 'to edit the graph.',
            },
          ),
        );
        return false;
      }
      if (connectionValidator === null) {
        noteRefusal(
          saveIssue(
            'REGISTRY_UNAVAILABLE',
            'Connections cannot be checked while the block registry is unavailable.',
            { fixHint: 'Retry the block palette, then draw the connection again.' },
          ),
        );
        return false;
      }
      if (canonicalRef.current === null) {
        noteRefusal(
          saveIssue(
            canonical.error ? canonical.error.code : 'GRAPH_UNSERIALIZABLE',
            canonical.error ? canonical.error.message : 'This canvas cannot be serialized.',
            { fixHint: 'Remove the block reported below and add it again from the palette.' },
          ),
        );
        return false;
      }
      const accepted = connectionValidator(connection);
      if (accepted) pendingRefusalRef.current = null;
      return accepted;
    },
    [connectionValidator, canonical.error, noteRefusal, reviewMode],
  );

  /** Dim every input port that cannot accept the port being dragged, before the drop. */
  const onConnectStart = useCallback(
    (_, { nodeId, handleId, handleType }) => {
      // The next drag is one of the two things that dismisses the callout (the other is its
      // timer). A note about the last drop point is noise sitting on the new one.
      pendingRefusalRef.current = null;
      dragProducedEdgeRef.current = false;
      clearRefusalCallout();
      if (handleType !== 'source' || registryPayload === null || canonicalRef.current === null) return;
      try {
        setDragLegality(
          legalTargetsForDrag(canonicalRef.current, { nodeId, handleId }, registryPayload),
        );
      } catch {
        // A drag whose origin port cannot be resolved dims nothing rather than dimming
        // everything: `isValidConnection` still refuses the drop.
        setDragLegality(null);
      }
    },
    [registryPayload, clearRefusalCallout],
  );

  /**
   * The drop landed. If it was refused, this is where the reason is placed and recorded.
   *
   * Both surfaces are written here and only here (`§9.3`): the transient callout at the drop
   * point, and the persistent entry in the validation issue list. The list entry is what makes
   * the callout safe to expire — see {@link REFUSAL_CALLOUT_MS}.
   */
  const onConnectEnd = useCallback((event) => {
    setDragLegality(null);

    const issue = pendingRefusalRef.current;
    const produced = dragProducedEdgeRef.current;
    pendingRefusalRef.current = null;
    dragProducedEdgeRef.current = false;
    if (produced || issue === null || issue === undefined) return;
    if (connectionRefusalLines(issue).length === 0) return;

    setConnectionRefusal({ issue, point: canvasPointFromEvent(event, reactFlowWrapper.current) });
    setRefusalHistory((current) => {
      const signature = refusalSignature(issue);
      return [issue, ...current.filter((entry) => refusalSignature(entry) !== signature)].slice(
        0,
        REFUSAL_HISTORY_LIMIT,
      );
    });

    if (refusalTimerRef.current !== null) clearTimeout(refusalTimerRef.current);
    refusalTimerRef.current = setTimeout(() => {
      refusalTimerRef.current = null;
      setConnectionRefusal(null);
    }, REFUSAL_CALLOUT_MS);
  }, []);

  const onConnect = useCallback((params) => {
    // Task 24.7. `isValidConnection` already refuses in review mode and React Flow only calls
    // this after that gate passes, so this is the second of two locks on the same door — the
    // one that holds if a caller reaches `onConnect` without going through the gate.
    if (reviewMode) return;
    const edge = {
      id: `e-${params.source}:${params.sourceHandle || ''}-${params.target}:${params.targetHandle || ''}`,
      source: params.source,
      sourceHandle: params.sourceHandle ?? null,
      target: params.target,
      targetHandle: params.targetHandle ?? null,
      animated: true,
      style: { stroke: token.line.strong, strokeWidth: 2 },
    };
    // Set before the duplicate guard: React Flow only calls this when the connection passed
    // `isValidConnection`, so the drag succeeded either way and there is no refusal to explain.
    dragProducedEdgeRef.current = true;
    pendingRefusalRef.current = null;
    if (edges.some((existing) => existing.id === edge.id)) return;
    const next = [...edges, edge];
    setEdges(next);
    pushState({ nodes, edges: next });
    clearRefusalCallout();
  }, [nodes, edges, pushState, clearRefusalCallout, reviewMode]);

  const onNodeClick = useCallback((_, node) => {
    setSelectedNodeId(node.id);
  }, []);

  /*
    Task 24.7 turns the DROP TARGET off, not just the palette.

    Withholding `preventDefault()` here is what does it: the HTML drag-and-drop model only fires
    `drop` on an element whose `dragover` handler cancelled the event, so in review mode the
    browser never delivers a drop to this canvas at all. `dropEffect = 'none'` makes the cursor
    say so mid-drag. `handleDrop` refuses as well — a drag that originated somewhere this page
    does not control still has to be declined — but this is the lock that holds first.
  */
  const handleDragOver = useCallback((event) => {
    if (reviewMode) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  }, [reviewMode]);

  const mintNodeId = useCallback(() => {
    const taken = new Set(nodes.map((node) => node.id));
    let candidate;
    do {
      nodeSeq.current += 1;
      candidate = `n-${nodeSeq.current}`;
    } while (taken.has(candidate));
    return candidate;
  }, [nodes]);

  /**
   * Create a node from a block id, at a flow position. The one insertion path: a drop and the
   * palette's keyboard "add" both end here, so they create the same node, and review mode refuses
   * both here. (The keyboard row also refuses while the deployed version is locked; see
   * `PaletteBlockRow`.)
   *
   * The descriptor comes from the registry — the only place block shape is read from — and a
   * block id the registry does not publish creates nothing at all. Inventing a node for it
   * would produce a strategy the engine cannot run.
   *
   * @returns {object|null} The node created, or `null` when nothing was added.
   */
  const insertBlock = useCallback((blockId, position) => {
    if (reviewMode) return null;
    const descriptor = getDescriptor(blockId);
    if (!descriptor) {
      setCanvasNotice(
        `The block registry publishes no descriptor for '${blockId}', so no block was added. ` +
          'Reload the palette and try again.',
      );
      return null;
    }

    const newNode = createNodeFromDescriptor(descriptor, { id: mintNodeId(), position });

    setCanvasNotice(null);
    const next = [...nodes, newNode];
    setNodes(next);
    pushState({ nodes: next, edges });
    setSelectedNodeId(newNode.id);
    return newNode;
  }, [nodes, edges, mintNodeId, pushState, reviewMode]);

  /** Create a node from the dropped block id, where it was dropped. */
  const handleDrop = useCallback((event) => {
    event.preventDefault();
    if (reviewMode) return;
    const bounds = reactFlowWrapper.current?.getBoundingClientRect();
    const blockId = event.dataTransfer.getData(DRAG_BLOCK_ID_MIME);
    if (!blockId || !bounds) return;

    insertBlock(blockId, {
      x: event.clientX - bounds.left - 85,
      y: event.clientY - bounds.top - 25,
    });
  }, [insertBlock, reviewMode]);

  /*
    Phase 3 (B3, Q3 approved): the keyboard path to a block. Drag was the only way to add one,
    which left keyboard and switch users without a builder. Enter or Space on a palette row adds
    the block at the centre of what the canvas is showing — converted through the viewport, so it
    lands in view at any pan or zoom — and a second add of the same spot steps down and right
    instead of stacking exactly on the first. Review mode refuses here as it does on a drop.
  */
  const [paletteAddStatus, setPaletteAddStatus] = useState('');
  const [expandedPaletteBlocks, setExpandedPaletteBlocks] = useState({});
  const handleAddBlock = useCallback((blockId) => {
    if (reviewMode) return;
    const bounds = reactFlowWrapper.current?.getBoundingClientRect();
    if (!bounds) return;
    const centre = screenToFlowPosition({
      x: bounds.left + bounds.width / 2,
      y: bounds.top + bounds.height / 2,
    });
    let position = { x: centre.x - 85, y: centre.y - 25 };
    const occupied = (point) => nodes.some((node) =>
      Math.abs((node.position?.x ?? NaN) - point.x) < 4 && Math.abs((node.position?.y ?? NaN) - point.y) < 4);
    for (let step = 0; step < 50 && occupied(position); step += 1) {
      position = { x: position.x + 24, y: position.y + 24 };
    }
    const created = insertBlock(blockId, position);
    // Cleared first so a second add of the same block is announced again: a live region whose
    // text does not change is not re-read.
    setPaletteAddStatus('');
    if (created) {
      const message = `Added ${created.data?.label || blockId} to the canvas.`;
      window.requestAnimationFrame(() => setPaletteAddStatus(message));
    }
  }, [insertBlock, nodes, reviewMode, screenToFlowPosition]);

  /**
   * CI-01: paste a copy of a saved custom indicator's blocks to the right of the canvas.
   * They are ordinary registry blocks from here on; `ui.group` only labels them.
   */
  const handleInsertCustomIndicator = useCallback((indicator) => {
    if (reviewMode) return;
    const taken = new Set(nodes.map((node) => node.id));
    const mint = () => {
      let candidate;
      do {
        nodeSeq.current += 1;
        candidate = `n-${nodeSeq.current}`;
      } while (taken.has(candidate));
      taken.add(candidate);
      return candidate;
    };
    const maxX = nodes.reduce((acc, node) => Math.max(acc, node.position?.x ?? 0), 0);
    const minY = nodes.reduce((acc, node) => Math.min(acc, node.position?.y ?? 0), Infinity);
    const origin = nodes.length === 0 ? { x: 80, y: 80 } : { x: maxX + 260, y: Number.isFinite(minY) ? minY : 80 };
    let inserted;
    try {
      inserted = instantiateDefinition(indicator, {
        mintNodeId: mint,
        instanceId: `ci-${Date.now().toString(36)}`,
        origin,
      });
    } catch (error) {
      setCanvasNotice(`'${indicator.name}' could not be inserted: ${error.message}`);
      return;
    }
    const nextNodes = [...nodes, ...inserted.nodes];
    const nextEdges = [...edges, ...inserted.edges];
    setNodes(nextNodes);
    setEdges(nextEdges);
    pushState({ nodes: nextNodes, edges: nextEdges });
    const open = pendingInputs(indicator, inserted.idMap);
    setCanvasNotice(
      open.length === 0
        ? `Inserted '${indicator.name}'.`
        : `Inserted '${indicator.name}'. Connect its input${open.length === 1 ? '' : 's'}: ` +
            `${open.map((input) => input.label).join(', ')}.`,
    );
    if (inserted.nodes.length > 0) setSelectedNodeId(inserted.nodes[inserted.nodes.length - 1].id);
  }, [nodes, edges, pushState, reviewMode]);

  const handleDeleteNode = useCallback(() => {
    if (!selectedNodeId || reviewMode) return;
    setNodes((nds) => nds.filter((node) => node.id !== selectedNodeId));
    setEdges((eds) => eds.filter((edge) => edge.source !== selectedNodeId && edge.target !== selectedNodeId));
    setSelectedNodeId(null);
    pushState({
      nodes: nodes.filter((node) => node.id !== selectedNodeId),
      edges: edges.filter((edge) => edge.source !== selectedNodeId && edge.target !== selectedNodeId),
    });
  }, [selectedNodeId, nodes, edges, pushState, reviewMode]);

  // Undo and redo REWRITE the graph from the history stack, so they are edits like any other
  // and review mode refuses both (task 24.7). The toolbar's two buttons are disabled with them,
  // but the refusal is here because `Ctrl+Z` / `Ctrl+Shift+Z` never touch a button.
  const handleUndo = useCallback(() => {
    if (reviewMode) return;
    const previousState = undo();
    if (previousState) {
      setNodes(previousState.nodes);
      setEdges(previousState.edges);
    }
  }, [undo, reviewMode]);

  const handleRedo = useCallback(() => {
    if (reviewMode) return;
    const nextState = redo();
    if (nextState) {
      setNodes(nextState.nodes);
      setEdges(nextState.edges);
    }
  }, [redo, reviewMode]);

  const handleFitView = useCallback(() => {
    fitView({ ...CANVAS_FIT_OPTIONS, duration: prefersReducedMotion() ? 0 : 400 });
  }, [fitView]);
  // The same limits React Flow's built-in buttons read, so Zoom in and Zoom out still say when
  // they can do nothing more, to sight and to a screen reader.
  const atMaxZoom = useStore((state) => state.transform[2] >= state.maxZoom);
  const atMinZoom = useStore((state) => state.transform[2] <= state.minZoom);
  const handleZoomIn = useCallback(() => zoomIn({ duration: prefersReducedMotion() ? 0 : 200 }), [zoomIn]);
  const handleZoomOut = useCallback(() => zoomOut({ duration: prefersReducedMotion() ? 0 : 200 }), [zoomOut]);

  /*
    §11.6's "`fitView` on mount" for the review surface.

    The `fitView` PROP on `<ReactFlow>` is React Flow's initial fit and it is spent the first
    time a node is measured, so it cannot answer this on its own: entering review mode WIDENS
    the canvas (the palette track collapses and the inspector leaves the grid for a drawer), and
    a graph fitted to the old 3-track width would then sit off to one side of the only thing
    this mode exists to do — read it.

    It is gated on `useNodesInitialized()` because `fitView` needs measured nodes to compute
    bounds; a strategy loaded from the server arrives after mount, so "on mount" in practice
    means "once there is something to fit". The ref makes it once per entry into the mode.

    THIS IS NOT THE FIT TASK 24.2a FORBADE. P8 says SELECTION must not call `fitView`, and
    `selectedNodeId` is deliberately absent from these dependencies — a click changes neither
    `reviewMode` nor `nodesInitialized`, so no selection can reach this line.
  */
  const reviewFittedRef = useRef(false);
  useEffect(() => {
    if (!reviewMode) {
      reviewFittedRef.current = false;
      return;
    }
    if (reviewFittedRef.current || !nodesInitialized) return;
    reviewFittedRef.current = true;
    fitView({ ...CANVAS_FIT_OPTIONS, duration: 0 });
  }, [reviewMode, nodesInitialized, fitView]);

  const handleRetryRegistry = useCallback(async () => {
    setRetryingRegistry(true);
    try {
      await refreshRegistry();
    } finally {
      setRetryingRegistry(false);
    }
  }, []);

  // Parameter editing is off in review mode (task 24.7). `ParameterForm` is handed
  // `disabled={reviewMode}` as well — Requirement 9.9's read-only form, reused — but that
  // disables CONTROLS, and this is the write those controls would reach. A form rendered
  // read-only whose `onChange` still applied would be the "merely hidden" failure.
  const handleParamChange = useCallback((key, value) => {
    if (reviewMode) return;
    setNodes((nds) => nds.map((node) => (
      node.id === selectedNodeId
        ? { ...node, data: { ...node.data, params: { ...node.data.params, [key]: value } } }
        : node
    )));
  }, [selectedNodeId, reviewMode]);

  const handleInspectorBlocking = useCallback((keys) => {
    if (!selectedNodeId) return;
    setInspectorBlocking((current) => {
      const previous = current[selectedNodeId] || [];
      if (previous.length === keys.length && previous.every((key, index) => key === keys[index])) {
        return current;
      }
      return { ...current, [selectedNodeId]: keys };
    });
  }, [selectedNodeId]);

  // -- save ---------------------------------------------------------------

  /**
   * The product's notification mechanism, as `AppShell` installs it (Requirement 20.10).
   *
   * Read at call time rather than captured, and silent when absent: mounted outside the shell
   * — an inline embed, a test — there is no host to speak to, and the outcome is on screen
   * anyway in the status strip, so a missing toast loses nothing. This is a page announcing
   * its OWN action, not a backend event, so it does not belong to `useNotificationStream`.
   */
  const notify = useCallback((type, message) => {
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast(type, message);
    }
  }, []);

  const handleSaveStrategy = useCallback(async () => {
    // Task 24.7. The Save button is disabled in review mode with the width as its stated reason,
    // and `Ctrl+S` is swallowed without reaching here — but a save is a WRITE TO THE SERVER, so
    // it gets the same refusal at the function that performs it and not only at its two callers.
    if (reviewMode) return;
    const trimmedName = strategyName.trim() || 'Untitled Strategy';
    setIsSavingStrategy(true);
    setSaveIssues([]);
    setPlanRefusal(null);
    setObservedTrainingBlock(null);
    setSaveStatus(SAVE_STATES.SAVING);
    setSaveState('Compiling...');

    try {
      // One serializer. Nothing is filtered, and an unexpressible node raises here rather
      // than being silently dropped from the saved strategy (SB-05).
      const graph = toCanonical(nodes, edges, {
        name: trimmedName,
        strategy_id: strategyIdState || '',
      });

      const blockers = blockingParams;
      if (blockers.length > 0) {
        throw new SaveValidationError(
          blockers.map((blocker) =>
            saveIssue(
              'PARAM_REQUIRED_MISSING',
              `'${blocker.nodeId}' (${blocker.blockId}) has no ${blocker.field}, and that ` +
                'parameter has no default because it changes how the strategy trades.',
              {
                nodeId: blocker.nodeId,
                field: blocker.field,
                fixHint: `Set ${blocker.field} on '${blocker.nodeId}' in the inspector.`,
              },
            ),
          ),
        );
      }

      // Market identity comes from the DATA node's own params, or the save fails naming the
      // node and the field. No literal is ever substituted (SB-06, Requirement 12.4).
      const market = resolveMarketIdentity(graph);

      const compileResponse = await strategiesApi.compile({
        blueprint: graph,
        version: 'v1.0',
        metadata: { name: trimmedName },
      });
      if (!compileResponse || compileResponse.error) {
        throw new Error(compileResponse?.error || 'Compilation failed');
      }

      setSaveState('Saving...');
      const payload = buildSavePayload(graph, market, { name: trimmedName });

      const response = strategyIdState
        ? await strategiesApi.update(strategyIdState, payload)
        : await strategiesApi.create(payload);

      if (response && (response.strategy || response.strategy_id || response.id)) {
        setStrategyIdState(response.strategy?.id || response.strategy_id || response.id);
      }
      // Requirement 15.12: the save response STATES what happened to the training half, and
      // a `BLOCKED` one is rendered rather than dropped. The version was still saved, so this
      // is not a save failure — it is a saved strategy that cannot train yet, and the author
      // is told by exactly how much (Requirement 14.9).
      setObservedTrainingBlock(response?.training ?? null);
      setSaveStatus(SAVE_STATES.SAVED);
      setSaveState(`Saved · ${market.symbol} ${market.timeframe}`);

      /*
        Task 24.8, Requirement 5.7. The confirmation and the header chip are the SAME value,
        read once from the response: `serverVersionLabel` either finds a label the server sent
        or answers `null`, and `saveConfirmation` turns that into "Saved as version {v}" or
        "Saved". Nothing here counts, and no versioning logic changes (Requirement 19.1) — a
        first save through `POST /api/strategies` genuinely carries no label, and saying "Saved"
        is the honest report of that.

        `savedGraphKey` records WHICH graph this was, so `Backtest this version` and `Deploy`
        can tell a saved canvas from one that has moved on since.
      */
      const versionLabel = serverVersionLabel(response);
      setSavedVersion(versionLabel);
      setSavedGraphKey(graphKey);
      notify('success', saveConfirmation(versionLabel));
    } catch (err) {
      // A 422 from `POST /training/jobs` carries the same block payload on `detail`. Read
      // where the API client put it, without assuming which client shape delivered it.
      const blockedDetail = err?.detail ?? err?.response?.data?.detail ?? null;
      if (blockedDetail && blockedDetail.error === 'TRAINING_BLOCKED') {
        setObservedTrainingBlock(blockedDetail);
      }
      if (err instanceof SaveValidationError) {
        setSaveIssues(err.issues);
        setSaveStatus(SAVE_STATES.REFUSED);
        setSaveState(`Save refused: ${err.issues.length} problem${err.issues.length === 1 ? '' : 's'}`);
      } else if (err instanceof CanonicalGraphError) {
        setSaveIssues([saveIssue(err.code, err.message, { nodeId: err.details?.node || null, field: err.details?.field || null })]);
        setSaveStatus(SAVE_STATES.REFUSED);
        setSaveState(`Save refused: ${err.code}`);
      } else {
        /*
          LAUNCH AUDIT (Builder save). A server refusal used to land here as
          `Save Failed: ${err.message}` in the status strip and nowhere else — no toast, no
          panel — so a trader at their plan's strategy limit clicked Save and saw nothing
          happen. `ApiError` carries the body on `err.data` (`design/apiErrors.js`), so each
          refusal the server actually sends is now read and shown where the author looks:
            * a PLAN refusal (403 from `check_strategy_quota`) → the upgrade prompt;
            * a GRAPH refusal (422 STRATEGY_GRAPH_INVALID / _UNREADABLE) → the same
              "not saved" issue panel a client-side refusal uses, node by node;
            * anything else → the server's own sentence, as a toast and in the strip.
        */
        const refusal = readRefusal(err);
        const detail = apiErrorDetail(err);
        if (refusal) {
          setPlanRefusal(refusal);
          setSaveStatus(SAVE_STATES.REFUSED);
          setSaveState(`Save refused: ${refusal.message}`);
          notify('error', refusal.message);
        } else if (detail && typeof detail === 'object' && Array.isArray(detail.errors) && detail.errors.length > 0) {
          setSaveIssues(detail.errors);
          setSaveStatus(SAVE_STATES.REFUSED);
          setSaveState(`Save refused: ${detail.errors.length} problem${detail.errors.length === 1 ? '' : 's'}`);
        } else if (detail && typeof detail === 'object' && typeof detail.error === 'string' && detail.error.startsWith('STRATEGY_GRAPH_')) {
          setSaveIssues([saveIssue(detail.error, detail.message || 'The graph could not be read.', { fixHint: detail.hint || '' })]);
          setSaveStatus(SAVE_STATES.REFUSED);
          setSaveState(`Save refused: ${detail.error}`);
        } else {
          const message = apiErrorMessage(err, err?.message || 'Unknown error');
          setSaveStatus(SAVE_STATES.FAILED);
          setSaveState(`Save Failed: ${message}`);
          notify('error', `Strategy not saved: ${message}`);
        }
      }
    } finally {
      setIsSavingStrategy(false);
    }
  }, [strategyName, nodes, edges, strategyIdState, blockingParams, graphKey, notify, reviewMode]);

  // -- keyboard -----------------------------------------------------------

  /*
    Review mode has to reach the SHORTCUTS, not only the buttons (task 24.7).

    `Ctrl+S`, `Ctrl+Z`, `Ctrl+Shift+Z`, `Delete` and `Backspace` never touch a control, so
    disabling Save, Undo, Redo and Delete Node leaves all five live. Each one is declined here.

    `Ctrl+S` and `Ctrl+Z` keep their `preventDefault()` in review mode even though nothing
    follows: unswallowed, `Ctrl+S` opens the browser's "save page" dialog over the canvas, which
    is a worse answer to "editing is off" than doing nothing at all.

    `Escape` is untouched. Clearing the selection closes the inspector, and reading is the mode's
    entire purpose — so is the only key here that still does what it says.
  */
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey) {
        switch (e.key) {
          case 's':
            e.preventDefault();
            if (!reviewMode) handleSaveStrategy();
            break;
          case 'z':
            e.preventDefault();
            if (reviewMode) break;
            if (e.shiftKey) handleRedo();
            else handleUndo();
            break;
          default:
            break;
        }
        return;
      }
      switch (e.key) {
        case 'Delete':
        case 'Backspace': {
          /*
            A key typed INTO a field edits the field. Without this, Backspace in the palette
            search or in an inspector parameter deleted the selected node — and the keyboard
            "add block" path (Phase 3a) selects the node it adds, then the author tabs back to
            the search to look for the next one.
          */
          const target = e.target;
          const editing = target instanceof Element && (
            target.isContentEditable ||
            target.closest('input, textarea, select, [contenteditable="true"]') !== null
          );
          if (editing) break;
          if (selectedNodeId && !reviewMode) {
            e.preventDefault();
            handleDeleteNode();
          }
          break;
        }
        case 'Escape':
          setSelectedNodeId(null);
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedNodeId, handleDeleteNode, handleUndo, handleRedo, handleSaveStrategy, reviewMode]);

  // -- load and autosave --------------------------------------------------

  /** A canonical graph carried by a loaded strategy record, or null. */
  const canonicalFromRecord = (record) => {
    if (!record || typeof record !== 'object') return null;
    if (record.graph_json && typeof record.graph_json === 'object') return record.graph_json;
    if (record.schema_version === 2 && Array.isArray(record.nodes)) return record;
    if (Array.isArray(record.nodes) && record.nodes.some((node) => node && node.block_id)) {
      return { schema_version: 2, nodes: record.nodes, edges: record.edges || [] };
    }
    return null;
  };

  useEffect(() => {
    if (!loadedStrategy) return;
    if (loadedStrategy.name) setStrategyName(loadedStrategy.name);

    const graph = canonicalFromRecord(loadedStrategy);
    if (graph === null) {
      if (Array.isArray(loadedStrategy.nodes) && loadedStrategy.nodes.length > 0) {
        // A pre-canonical record. It is reported rather than loaded: guessing a block id from
        // a display label is the SB-05 defect this rework removed.
        setCanvasNotice(
          'This strategy was saved in an older format that does not record which block each ' +
            'node is. It cannot be opened on the canvas; re-create it from the palette.',
        );
      }
      return;
    }

    try {
      const restored = fromCanonical(graph);
      setNodes(restored.nodes);
      setEdges(restored.edges);
      setCanvasNotice(null);
    } catch (error) {
      setCanvasNotice(
        `This strategy could not be opened: ${error.message}`,
      );
    }
  }, [loadedStrategy]);

  useEffect(() => {
    const autosaveInterval = setInterval(() => {
      if (canonicalRef.current === null) return;
      try {
        window.localStorage.setItem(
          AUTOSAVE_KEY,
          JSON.stringify({ graph: canonicalRef.current, strategyName }),
        );
      } catch {
        // A full or unavailable localStorage is not worth a user-facing error.
      }
    }, 30000);
    return () => clearInterval(autosaveInterval);
  }, [strategyName]);

  useEffect(() => {
    if (loadedStrategy) return;
    let saved;
    try {
      saved = window.localStorage.getItem(AUTOSAVE_KEY);
    } catch {
      return;
    }
    if (!saved) return;
    try {
      const draft = JSON.parse(saved);
      const restored = fromCanonical(draft.graph);
      setNodes(restored.nodes);
      setEdges(restored.edges);
      if (draft.strategyName) setStrategyName(draft.strategyName);
    } catch {
      // An unreadable draft is discarded rather than partially applied.
      try {
        window.localStorage.removeItem(AUTOSAVE_KEY);
      } catch {
        /* nothing further to do */
      }
    }
  }, [loadedStrategy]);

  // -- palette rendering --------------------------------------------------

  const toggleCategory = useCallback((category) => {
    setCollapsedCategories((prev) => ({ ...prev, [category]: !prev[category] }));
  }, []);

  const visibleSections = useMemo(
    () =>
      paletteSections
        .map((section) => ({
          ...section,
          matches: section.blocks.filter((block) =>
            matchesPaletteQuery(block, searchQuery, section.display_name),
          ),
        }))
        .filter((section) => searchQuery.trim() === '' || section.matches.length > 0),
    [paletteSections, searchQuery],
  );

  const totalMatches = useMemo(
    () => visibleSections.reduce((count, section) => count + section.matches.length, 0),
    [visibleSections],
  );

  const selectedNode = useMemo(
    () => nodes.find((node) => node.id === selectedNodeId) || null,
    [nodes, selectedNodeId],
  );

  /**
   * ML-01. The model version bound to the selected node, if any — read straight off
   * `trainingJob`, which already carries `model_versioning.public_model_version()`
   * under `model_version` (`training_status.public_training_job`, task 6.6). No second
   * fetch: `trainingJob` is the one report of "what came out of training this canvas
   * holds", the same report the training progress UI reads, so a second request here
   * could disagree with it about which job's model is current.
   *
   * `null` when there is no training job prop, when it names a different node (one
   * canvas can hold several ML_DL nodes; only the job for the selected one applies), or
   * when that job completed with no bound model (`model_bound: false` — a failed or
   * cancelled run). `ModelPerformance` renders that absence honestly rather than
   * inventing a figure for it.
   */
  const selectedNodeModelVersion = useMemo(() => {
    if (!selectedNode || !trainingJob) return null;
    if (String(trainingJob.node_id || '') !== String(selectedNode.id)) return null;
    return trainingJob.model_version || null;
  }, [selectedNode, trainingJob]);

  /*
    Requirement 5.3: the inspector track exists for a selected node and for nothing else. With
    no selection it is `display: none` at width `0`, so the canvas track takes the room back
    rather than sharing the shell with an empty panel. The toolbar's toggle can still close it
    over a selection — an author who wants the whole width says so — but it can never open it
    onto nothing.
  */
  const inspectorShown = inspectorOpen && selectedNode !== null;

  /*
    Where the inspector goes, and whether the palette track exists at all (task 24.7, §11.6).

    In review mode the two outer tracks are gone and the canvas takes the whole shell: the
    palette because nothing can be dragged out of it, and the inspector because a 320px column
    beside a canvas in 712–967px of shell leaves neither readable. The inspector becomes a bottom
    `Drawer` over the full width instead, which is the placement §11.6 names.

    `paletteShown` is composed from `libraryOpen` rather than replacing it, so the author's own
    toggle state survives a rotation back to laptop width — a trader who had the palette closed
    does not find it open again on the way back.
  */
  const paletteShown = libraryOpen && !reviewMode;
  const inspectorTrackShown = inspectorShown && !reviewMode;

  /*
    Where a "go to" from the issue list or the summary line lands keyboard focus: the inspector's
    heading, once it shows the node that was asked for. In the drawer (narrow widths), the
    drawer moves focus itself.
  */
  const inspectorHeadingRef = useRef(null);
  useEffect(() => {
    if (!inspectorFocusRequest) return;
    // A request that cannot be honoured now is dropped, never parked: a parked one would fire on a
    // later mouse selection and move focus as a side effect of a click.
    if (!inspectorTrackShown || !selectedNode || selectedNode.id !== inspectorFocusRequest.nodeId) {
      setInspectorFocusRequest(null);
      return;
    }
    if (inspectorHeadingRef.current) inspectorHeadingRef.current.focus();
    setInspectorFocusRequest(null);
  }, [inspectorFocusRequest, inspectorTrackShown, selectedNode]);
  const inspectorDrawerOpen = reviewMode && inspectorShown;

  /*
    Phase 3d (B7): the empty canvas's "Add a data block". It opens the library, shows the Market
    Data section (clearing a search that hides it and expanding it if it was collapsed) and puts
    keyboard focus on that section's first add button, so Enter is the next keystroke that puts a
    block on the canvas (the keyboard path from 3a). Focus waits for the render that shows the
    section; a request that still cannot be honoured after that render is dropped, never parked.
  */
  const paletteRef = useRef(null);
  const [paletteFocusRequest, setPaletteFocusRequest] = useState(null);
  const requestDataBlockFocus = useCallback(() => {
    setLibraryOpen(true);
    setSearchQuery('');
    setCollapsedCategories((prev) => ({ ...prev, [EMPTY_CANVAS_SECTION_ID]: false }));
    setPaletteFocusRequest({ sectionId: EMPTY_CANVAS_SECTION_ID });
  }, []);
  useEffect(() => {
    if (!paletteFocusRequest) return;
    const root = paletteRef.current;
    const target = paletteShown && root
      ? root.querySelector(
        `[data-category-id="${paletteFocusRequest.sectionId}"] [data-testid="palette-block-add"]:not([aria-disabled="true"])`,
      )
      : null;
    if (target) {
      target.scrollIntoView?.({ block: 'nearest' });
      // A pointer click on the action moves focus without `:focus-visible`, so the browser draws
      // no ring and the jump is invisible. This marker draws one (canvasChrome.css) until the
      // button loses focus, whichever device asked.
      target.dataset.arrived = 'true';
      target.addEventListener('blur', () => { delete target.dataset.arrived; }, { once: true });
      target.focus();
    }
    setPaletteFocusRequest(null);
  }, [paletteFocusRequest, paletteShown, visibleSections, collapsedCategories]);

  const selectedDescriptor = useMemo(() => {
    if (!selectedNode) return null;
    return selectedNode.data.descriptor || getDescriptor(selectedNode.data.block_id);
  }, [selectedNode, registry]);

  /**
   * The selected node's backend issues, handed to `ParameterForm` (Requirement 8.9).
   *
   * The form matches them to fields by `issue.field` and renders `fix_hint` verbatim. Only
   * backend issues travel: the local advisory checks carry no `field` and no hint, and
   * feeding them in would build the second message path this requirement forbids.
   */
  const selectedNodeIssues = useMemo(() => {
    if (!selectedNodeId || !backendAuthoritative) return [];
    const marker = markers.nodes[selectedNodeId];
    return marker ? marker.issues : [];
  }, [selectedNodeId, backendAuthoritative, markers]);

  // -- node preview (task 5.7, Requirements 24.7, 24.8) -------------------
  //
  // The values are computed by the backend, through the same executors the runtime uses.
  // Nothing here evaluates a block; the page owns the timer, the request and the React state,
  // exactly as it does for validation, and `lib/nodePreview.js` owns the rules.

  const [preview, dispatchPreview] = useReducer(previewReducer, undefined, initialPreviewState);

  /** Monotonic request id, so a late answer can be recognised as late. */
  const previewSeq = useRef(0);

  /**
   * Which strategy, which node, which graph. Null when no preview is possible at all — an
   * unsaved strategy, no selection, or a canvas that will not serialize.
   */
  const activePreviewKey = useMemo(
    () => previewKey(strategyIdState, selectedNodeId, graphKey),
    [strategyIdState, selectedNodeId, graphKey],
  );

  /** Why the preview cannot be asked for, when it cannot. Rendered as a sentence. */
  const previewAvailable = useMemo(
    () =>
      previewAvailability({
        strategyId: strategyIdState,
        nodeId: selectedNodeId,
        graphKey,
        validationState: validation.state,
      }),
    [strategyIdState, selectedNodeId, graphKey, validation.state],
  );

  // -- the execution trace (task 9.3, Requirement 24.6) --------------------
  //
  // The trace rides the preview response on both of its outcomes, so there is no second
  // request, no second ownership resolution and no third trace store: `ExecutionTracer` and
  // `signal_trace_engine` recorded it, `_node_trace_payload` published it and
  // `lib/nodeTrace.js` projects it. The 422 branch is the one that matters most — a run that
  // produced nothing is exactly the run whose recorded inputs, duration and failure answer
  // "why did nothing happen?".
  //
  // Held beside the preview rather than inside it: the preview reducer is task 5.7's, and the
  // trace has to survive the *failed* path, where that reducer correctly drops the preview.
  const [nodeTrace, setNodeTrace] = useState(() => ({ key: null, trace: null }));

  // Selecting a different node, or editing the graph, drops the held preview. A series of
  // numbers under the wrong block's name has no residual value, so it is not kept and
  // labelled stale the way a validation report is. The trace goes with it, for the same
  // reason and one more: a trace is a statement about one run of one graph.
  useEffect(() => {
    dispatchPreview({ type: 'select', key: activePreviewKey });
    setNodeTrace({ key: null, trace: null });
  }, [activePreviewKey]);

  /**
   * Ask the backend. Never throws: every outcome is a dispatch, so a rejected request cannot
   * leave the panel stuck on "computing".
   *
   * The canvas graph travels as `blueprint`, because the canvas is usually ahead of the saved
   * version and previewing the saved one would answer a question the author did not ask. No
   * `bars` is sent: the window is the server's to choose and to cap.
   */
  const requestPreview = useCallback(async () => {
    const key = activePreviewKey;
    if (key === null) return;
    const graph = canonicalRef.current;
    if (graph === null) return;

    const requestId = previewSeq.current + 1;
    previewSeq.current = requestId;
    dispatchPreview({ type: 'request', requestId, key });
    try {
      const body = await strategiesApi.previewNode(strategyIdState, selectedNodeId, {
        blueprint: graph,
      });
      // The trace is taken from the body before the projection can throw on it: a preview body
      // this client cannot read is exactly the case where the run's own account of itself is
      // worth keeping.
      const trace = traceFromPreviewBody(body);
      if (previewSeq.current === requestId) setNodeTrace({ key, trace });
      dispatchPreview({
        type: 'result',
        requestId,
        key,
        preview: projectPreview(body),
        at: Date.now(),
      });
    } catch (error) {
      // Same staleness rule the reducer applies: a late answer for a selection nobody is
      // looking at is dropped rather than rendered under another block's name.
      //
      // A failure replaces the held trace only when it carries one. A refused validation and a
      // transport error executed nothing, so they invalidate nothing — and the branch above
      // stores the trace before `projectPreview` can throw, so a body this client could not
      // read still leaves the run's own account of itself on screen.
      if (previewSeq.current === requestId) {
        const failureTrace = traceFromPreviewFailure(error);
        if (failureTrace !== null) setNodeTrace({ key, trace: failureTrace });
      }
      dispatchPreview({ type: 'failed', requestId, key, error: previewError(error) });
    }
  }, [activePreviewKey, strategyIdState, selectedNodeId]);

  /**
   * The held trace, but only while it still describes the selection on screen.
   *
   * The same rule `previewAppliesToSelection` states for the preview: the key it was recorded
   * for has to be the key that is selected now, or the panel would be reporting one block's
   * run under another block's name.
   */
  const selectedNodeTrace = useMemo(
    () =>
      nodeTrace.key !== null && nodeTrace.key === activePreviewKey ? nodeTrace.trace : null,
    [nodeTrace, activePreviewKey],
  );

  // -- feed state, read from the backend (task 7.11, Requirements 19.7-19.10) ----------
  //
  // The page owns the request, the timer and the React state; `feed_state.py` owns the
  // classification and `lib/graphValidation.js` → `feedStateFromReport` owns the projection.
  // Nothing here compares an age to an interval, so the strip cannot disagree with the
  // classifier that decides.

  const [feedRead, setFeedRead] = useState(() => ({
    status: FEED_READ_STATES.NOT_APPLICABLE,
    body: null,
    error: null,
  }));

  /**
   * The in-flight-safe status read, exposed for task 8.5's snapshot and safety poll.
   *
   * Requirement 23.5 wants a state snapshot on reconnect and 23.6 wants a status poll every
   * 30 s while the connection is down. Both are "read the current status over the
   * authenticated REST surface", and this page already has exactly one such read: 7.11's
   * data-quality poll, which is single-flight, abort-aware and deliberately bypasses
   * `apiClient`'s 60 s response cache — so a snapshot taken through it cannot be answered
   * with a stale reading, which is the one thing a snapshot must not be. Adding a second
   * read for the same job would be two things to keep in agreement.
   */
  const readFeedNowRef = useRef(null);

  useEffect(() => {
    const strategyId = typeof strategyIdState === 'string' ? strategyIdState.trim() : '';
    if (strategyId === '') {
      // An unsaved canvas has no version, so there is no configured data source to report
      // on. Not applicable, and no request: asking with `undefined` in the path would be a
      // 404 dressed up as a feed failure.
      setFeedRead({ status: FEED_READ_STATES.NOT_APPLICABLE, body: null, error: null });
      return undefined;
    }

    let cancelled = false;
    let inFlight = false;
    const controller = new AbortController();

    setFeedRead({ status: FEED_READ_STATES.LOADING, body: null, error: null });

    const read = async () => {
      // Single-flight: a slow answer must not let the interval stack requests on top of it,
      // which is what would turn a 15 s poll into a burst against a 60/minute route.
      if (inFlight) return;
      inFlight = true;
      try {
        const { data } = await dataQualityApi.forStrategy(strategyId, {
          signal: controller.signal,
        });
        if (cancelled) return;
        setFeedRead({ status: FEED_READ_STATES.REPORTED, body: data, error: null });
      } catch (error) {
        if (cancelled) return;
        setFeedRead({
          status: FEED_READ_STATES.FAILED,
          body: null,
          error: {
            status: Number.isFinite(error?.status) ? error.status : null,
            message: typeof error?.message === 'string' ? error.message : '',
          },
        });
      } finally {
        inFlight = false;
      }
    };

    readFeedNowRef.current = read;
    read();
    // REFRESH-02: no reads while the tab is hidden or the trader is idle; nobody is looking,
    // and the reading is taken again on the next tick after they return.
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (isIdle()) return;
      read();
    }, FEED_READ_INTERVAL_MS);
    return () => {
      cancelled = true;
      readFeedNowRef.current = null;
      controller.abort();
      clearInterval(timer);
    };
  }, [strategyIdState]);

  // -- realtime (task 8.5, Requirements 20.12, 21.6, 23.1-23.6) ------------
  //
  // One connection for the whole browser session, shared and ref-counted, over the
  // platform's existing `websocketClient`. This page is a consumer: it subscribes the
  // channels its view needs, renders the frames, and unsubscribes on unmount. It classifies
  // nothing — the runtime labels are `dag_engine`'s, the deployed lock is
  // `strategy_lifecycle`'s, and a refused subscription is the server's refusal, reported
  // rather than swallowed.

  const requestStatusSnapshot = useCallback(() => {
    const read = readFeedNowRef.current;
    if (typeof read === 'function') read();
  }, []);

  const { realtime, status: realtimeStatus, channels: realtimeChannels, reason: realtimeReason } =
    useBuilderRealtime({
      strategyId: typeof strategyIdState === 'string' ? strategyIdState : '',
      deploymentId,
      trainingJobIds: trainingJob && trainingJob.job_id ? [String(trainingJob.job_id)] : [],
      onSnapshot: requestStatusSnapshot,
      enabled: realtimeEnabled,
    });

  const deployedLock = useMemo(() => deployedLockView(realtime), [realtime]);
  const subscriptionRefusals = useMemo(() => refusalList(realtime), [realtime]);

  /**
   * Stamp the runtime state and the deployed lock onto the nodes (task 8.5,
   * Requirements 20.12 and 9.9).
   *
   * Same discipline as the validation-marker effect above, and for the same reason: a new
   * node object is produced only when that node's rendered runtime reading actually changed.
   * A `deployment.runtime_state` frame arrives on every evaluated bar, so an effect that
   * returned a fresh array unconditionally would re-render the whole canvas — and, through
   * the canonical-graph memo, re-validate it — once per bar.
   *
   * The signature is the rendered reading, not the frame: two frames that say the same thing
   * about a node are the same thing on screen.
   */
  useEffect(() => {
    setNodes((current) => {
      let changed = false;
      const next = current.map((node) => {
        const runtime = nodeRuntimeView(realtime, node.id);
        const signature = runtime.known ? `${runtime.state}|${runtime.detail}` : '';
        const lockSignature = deployedLock.locked ? deployedLock.reason || 'locked' : '';
        if (
          (node.data.runtimeSignature || '') === signature &&
          (node.data.deployedLockSignature || '') === lockSignature
        ) {
          return node;
        }
        changed = true;
        return {
          ...node,
          data: {
            ...node.data,
            runtime,
            runtimeSignature: signature,
            deployedLock: deployedLock.locked,
            deployedLockReason: deployedLock.reason,
            deployedLockSignature: lockSignature,
          },
        };
      });
      return changed ? next : current;
    });
  }, [realtime, deployedLock]);

  // -- the status strip (Requirement 8.11) --------------------------------

  const summary = useMemo(() => validationSummary(validation, markers), [validation, markers]);

  /*
    Phase 3c: what the header's validation summary line reports. One source, chosen by the
    page's standing rule — the backend's report when it applies to this graph, the local advisory
    check otherwise — so the line can never show two verdicts at once.
  */
  const [issuesCollapsed, setIssuesCollapsed] = useState(true);
  const nodeLabels = useMemo(() => {
    const labels = {};
    for (const node of nodes) labels[node.id] = node.data?.label || node.data?.block_id || node.id;
    return labels;
  }, [nodes]);
  const summaryLine = useMemo(() => {
    const ordered = backendAuthoritative
      ? [
          // Errors first, as the local check orders them, so the quoted message never names a
          // warning while errors exist. The sort is stable: report order holds within a severity.
          ...markers.issues.filter((issue) => issue.severity === 'error'),
          ...markers.issues.filter((issue) => issue.severity !== 'error'),
        ].map((issue) => ({ nodeId: issue.node_id, text: issue.fix_hint || issue.message }))
      : [...errors, ...warnings].map((entry) => ({ nodeId: entry.nodeId, text: entry.message }));
    const seen = new Set();
    const targets = [];
    for (const { nodeId } of ordered) {
      if (!nodeId || seen.has(nodeId) || !nodeLabels[nodeId]) continue;
      seen.add(nodeId);
      targets.push({ id: nodeId, label: nodeLabels[nodeId] });
    }
    return {
      provenance: backendAuthoritative ? 'confirmed' : 'local',
      errorCount: backendAuthoritative ? markers.errorCount : errors.length,
      warningCount: backendAuthoritative ? markers.warningCount : warnings.length,
      firstMessage: ordered.length > 0 ? ordered[0].text : '',
      targets,
    };
  }, [backendAuthoritative, markers, errors, warnings, nodeLabels]);
  const summaryUnavailable = validation.state === VALIDATION_STATES.UNAVAILABLE
    ? {
      headline: summary.headline,
      detail: summary.detail,
      code: validation.error ? validation.error.code : undefined,
      status: validation.error && validation.error.status !== null ? validation.error.status : undefined,
    }
    : null;
  const summaryLineVisible =
    summaryUnavailable !== null || summaryLine.errorCount + summaryLine.warningCount > 0;
  /** "Show list": open the issue panel and put focus on its header, where the list starts. */
  const showIssueList = useCallback(() => {
    setIssuesCollapsed(false);
    window.requestAnimationFrame(() => {
      const toggle = document.querySelector('[data-testid="validation-issues-toggle"]');
      if (toggle) {
        toggle.focus();
        toggle.scrollIntoView?.({ block: 'nearest' });
      }
    });
  }, []);

  /**
   * The market the graph names, read from the first DATA node's params. Unlike
   * `resolveMarketIdentity` this one does not refuse — the strip reports what is known, and
   * "nothing yet" is a legitimate answer while the author is still wiring.
   */
  const market = useMemo(() => {
    const dataNode = nodes.find((node) => node.data.category === 'DATA');
    const params = dataNode ? dataNode.data.params || {} : {};
    return {
      symbol: typeof params.symbol === 'string' ? params.symbol : null,
      timeframe: typeof params.timeframe === 'string' ? params.timeframe : null,
    };
  }, [nodes]);

  /**
   * Feed state, as the backend reports it (task 7.11, Requirements 19.7-19.10).
   *
   * The reading is the data-quality response, projected without reinterpretation: the state
   * word, the two thresholds, the age and the sentence on screen are all the server's. Every
   * branch that is not a report — unsaved canvas, read in flight, failed read, unreadable
   * body, an unrecognised state word, or a reading about a different market — is `UNKNOWN`
   * with `known: false`, so a feed nobody has measured is never a green light.
   *
   * A caller-supplied `feedObservation` still wins, because a direct observation of the feed
   * is closer to it than a report about the saved version; the warmup requirement then comes
   * from the validation report, so `INSUFFICIENT_DATA` is judged against a real number.
   */
  const feed = useMemo(() => {
    if (feedObservation) {
      const reportWarmup = liveReport && liveReport.summary ? liveReport.summary.warmup_bars : null;
      return deriveFeedState(
        { warmupBars: Number.isFinite(reportWarmup) ? reportWarmup : undefined, ...feedObservation },
        { market },
      );
    }
    return feedStateFromReport(feedRead, { market });
  }, [feedObservation, liveReport, market, feedRead]);

  const mlNodeCount = useMemo(
    () => nodes.filter((node) => node.data.category === 'ML_DL').length,
    [nodes],
  );

  const training = useMemo(
    () => deriveTrainingState({ mlNodeCount, job: trainingJob }),
    [mlNodeCount, trainingJob],
  );

  // Requirement 14.9. The quantities are the server's; nothing here recomputes a threshold,
  // because the gate that refused the request owns that arithmetic and a second copy of it
  // in the client would eventually disagree with it.
  const trainingBlocks = useMemo(
    () => deriveTrainingBlocks(observedTrainingBlock ?? trainingBlock),
    [observedTrainingBlock, trainingBlock],
  );

  /**
   * Go to the node an issue names, so every issue row is a way to reach the problem.
   *
   * Phase 3c (B6): it selects the node, CENTRES the canvas on it at the current zoom — an
   * off-screen node used to stay off-screen — and asks for focus to move to the inspector, whose
   * heading now names the block. This is an explicit "go to", never a side effect of selection:
   * clicking a node on the canvas still selects without moving the view (task 24.2a, P8).
   */
  const focusNode = useCallback((nodeId) => {
    setSelectedNodeId(nodeId);
    setInspectorOpen(true);
    const node = getNode(nodeId);
    if (node) {
      const origin = node.positionAbsolute || node.position || { x: 0, y: 0 };
      const reduceMotion = prefersReducedMotion();
      setCenter(origin.x + (node.width ?? 170) / 2, origin.y + (node.height ?? 60) / 2, {
        zoom: getZoom(),
        duration: reduceMotion ? 0 : 300,
      });
    }
    // Only a node the canvas holds, and only where the inspector is a track (the drawer moves
    // focus itself in review mode).
    if (node && !reviewMode) setInspectorFocusRequest({ nodeId });
  }, [getNode, getZoom, setCenter, reviewMode]);

  /** Select a connection: the edge is marked selected and its source node is inspected. */
  const focusEdge = useCallback((edgeId) => {
    const target = edges.find((candidate) => candidate.id === edgeId);
    setEdges((current) =>
      current.map((edge) =>
        Boolean(edge.selected) === (edge.id === edgeId) ? edge : { ...edge, selected: edge.id === edgeId },
      ),
    );
    if (target) focusNode(target.source);
  }, [edges, focusNode]);

  /**
   * The lanes the header strip draws (§9.1).
   *
   * The five declared stages always, plus the neutral sixth band only once the canvas holds a
   * node that resolved there. The node is drawn either way — the lane is the label, not the
   * permission.
   */
  const laneBands = useMemo(
    () => (
      nodes.some((node) => stageBandFor(node.data ? node.data.category : null).id === 'UNRESOLVED')
        ? STAGE_BANDS
        : DECLARED_STAGE_BANDS
    ),
    [nodes],
  );

  /**
   * The edges as drawn (§9.1): `line.strong` at rest, `brand` when the edge's source or its
   * target is the selected node.
   *
   * Derived for rendering, never written back. `edges` state is what `toCanonical` serializes
   * and what the undo stack holds, so a selection must not reach it — the same reason selection
   * does not touch the `nodes` array. An edge the backend has reported on keeps its marker
   * stroke: that is the other place colour is spent on this canvas (Requirement 8.10).
   */
  const renderedEdges = useMemo(
    () => edges.map((edge) => {
      const stroke = edgeStrokeFor(edge, selectedNodeId);
      const style = edge.style || {};
      // An unchanged edge is returned by identity, so a selection re-renders no path it
      // did not recolour.
      if (style.stroke === stroke && style.strokeWidth === 2) return edge;
      return { ...edge, style: { ...style, stroke, strokeWidth: 2 } };
    }),
    [edges, selectedNodeId],
  );

  /**
   * The nodes as drawn (§9.2): the selected one carries React Flow's `selected` flag, which is
   * what `PremiumNodeWrapper` reads for its ring.
   *
   * Derived here for the same reason `renderedEdges` is, and the reason matters more for nodes:
   * `nodes` is the array `toCanonical` serializes and the array the undo stack holds, so a
   * `selected` flag written into it would make clicking a block an edit to the strategy. The
   * flag is presentation, so it lives on the rendered copy only — nothing about a node's id, its
   * position, its params or its data changes when the selection moves, and React Flow's viewport
   * is never touched at all.
   *
   * An unchanged node is returned by identity, so selecting one block re-renders that block and
   * the one it was taken from, not the graph.
   */
  const renderedNodes = useMemo(
    () => nodes.map((node) => {
      const selected = node.id === selectedNodeId;
      return Boolean(node.selected) === selected ? node : { ...node, selected };
    }),
    [nodes, selectedNodeId],
  );

  // An unset required parameter deliberately does **not** disable the button. A disabled
  // control says "no" without saying why; clicking through produces the structured refusal that
  // names the node and the field, which is the whole point of the SB-06 fix.
  //
  // The deployed lock is the one case where disabling IS right (task 8.5, Requirement 9.9):
  // the reason is already on screen as a sentence from the backend, so the control is not
  // saying "no" silently — and the write it would attempt is one migration 004c's trigger
  // refuses, so offering it would be offering an edit that cannot land. Until a
  // `canvas_state` verdict arrives, `locked` is false and nothing changes.
  //
  // `isSavingStrategy` is NOT part of this: a save in flight is `ds/CommandButton`'s `loading`,
  // which explains itself through `loadingLabel`. Folding it in here would demand a second
  // explanation and push this page towards `disabledReason="Saving"`, which explains nothing.
  //
  // Task 24.7 adds review mode as a CAUSE in this list rather than a second disabled path
  // beside it. `saveRefusal` states it first, so `saveRefused` and `saveDisabledReason` stay the
  // pair `ds/CommandButton` demands — disabled implies a sentence, and there is still exactly
  // one function that can produce that sentence.
  const saveRefused =
    !isValid ||
    !registry.isReady ||
    canonical.graph === null ||
    nodes.length === 0 ||
    deployedLock.locked ||
    reviewMode;

  const saveDisabledReason = saveRefusal({
    locked: deployedLock.locked,
    lockReason: deployedLock.reason,
    registryReady: registry.isReady,
    nodeCount: nodes.length,
    serializerRefused: canonical.graph === null,
    errorCount: errors.length,
    reviewMinimumWidthPx,
  });

  /* ── Task 24.8: the three header actions and what refuses them ─────────────────────────
   *
   * `[ Save ] [ Backtest this version ] [ Deploy ]` — three DISTINCT actions, which is the
   * reconciliation this task asks for. This header used to carry two buttons, `Save` and
   * `Compile`, both calling `handleSaveStrategy`: the same request behind two labels, one of
   * which named an internal step of the other. `handleSaveStrategy` compiles and then saves,
   * so `Compile` was never a separate operation and its removal takes nothing away.
   */

  /**
   * How many errors stand between this graph and a downstream action.
   *
   * Counted where this page already counts, and only once. When a backend report applies to the
   * graph on the canvas the backend's own `errorCount` is the number — that is the page's
   * standing rule (advisory vs authority: once a report applies, its verdict is the only verdict
   * on screen, so the author is never shown two answers that disagree). Otherwise the local
   * advisory count plus the unset required parameters the save gate holds, which the local
   * validator does not report and which refuse a save on their own. The two halves are never
   * added to a backend count: when the backend has spoken it has already judged the parameters.
   */
  const validationErrorCount = backendAuthoritative
    ? markers.errorCount
    : errors.length + blockingParams.length;

  /**
   * The canvas differs from what was last saved, or was never saved at all.
   *
   * An observation, not a flag: `savedGraphKey` is the `semanticGraphKey` a successful save
   * sent, and `graphKey` is the one on screen now. A strategy opened from the server counts as
   * saved — it is, and `savedGraphKey` is `null` only because THIS session has not saved it —
   * so the second clause is gated on a key having been recorded. Without an id there is no
   * saved version to backtest or deploy at all, whatever the canvas holds.
   */
  const unsaved =
    strategyIdState === null
    || strategyIdState === ''
    || (savedGraphKey !== null && savedGraphKey !== graphKey);

  const backtestRefusal = headerActionRefusal('backtesting', {
    unsaved,
    errorCount: validationErrorCount,
    reviewMinimumWidthPx,
  });
  const deployRefusal =
    headerActionRefusal('deploying', {
      unsaved,
      errorCount: validationErrorCount,
      reviewMinimumWidthPx,
    })
    ?? (savedVersion === null ? NO_NAMED_VERSION_REFUSAL : null);

  /* ── LAYOUT-02: the refusal sentences are a strip, not toolbar furniture ───────────────
   *
   * THE DEFECT. `ds/CommandButton` renders `disabledReason` as a sibling span beside the
   * control, which is right for a lone button. All three header actions are refused at once
   * for most of a strategy's life — a new canvas is unsaved and invalid, so Save states the
   * validation error and Backtest and Deploy each state the missing save — so the cluster
   * held three buttons AND three sentences inside a toolbar ROW. Capped at `46ch` it wrapped
   * to six lines and the row grew to fit: 241px at 1280x720, 177px at 1536x864. Everything
   * else in the row (Back, the name field, the save and version chips) is
   * `alignItems: 'center'`, so it floated in the middle of that band with ~90px of nothing
   * above it — which is the "extra space" this was reported as. The canvas paid for it: 362px
   * of a 664px page.
   *
   * MEASURED AFTER, same states and viewports: 131px at 1280x720 and at 1536x864, 85px at
   * 1920x1080, and 1px of blank above the Back button rather than ~90px. The canvas band goes
   * from 362px to 473px at 1280x720 — 55% of the page to 71%.
   *
   * STILL CROWDED BELOW ~1100px, and it is worth being plain about why rather than implying
   * this fixed it. The toolbar's own inventory is 371px of identity, 447px of canvas chrome
   * and 379px of commands against 1022px of row at 1280 and ~790px at 1024, so the row wraps
   * to two lines at 1280 and three at 1024 (169px). Every line now carries controls instead
   * of sentences, and nothing overflows or scrolls, but the real remedy at 1024 is fewer
   * controls in the row — the three zoom buttons duplicate React Flow's own `<Controls />`
   * cluster inside the canvas — and that is a product decision, not a layout one.
   *
   * It is NOT the same bug as LAYOUT-01 and the earlier fix did not miss it. LAYOUT-01 was
   * the root element claiming `100vh` inside `<main>`, so the COLUMN overflowed its container
   * and the surplus fell between the toolbar and the canvas. This is the toolbar itself being
   * tall, with every pixel inside the column. `tests/e2e/strategyBuilderLayout.spec.ts` passes
   * either way: its invariant is that the column's children tile it with no gap, and a 241px
   * toolbar tiles perfectly.
   *
   * THE FIX. The sentences move out of the row and into a strip under it, and each button
   * points `aria-describedby` at its sentence there (`CommandButton`'s `reasonId`). Nothing is
   * hidden, nothing is truncated and nothing is paraphrased: the same strings, in the same
   * order, with the full toolbar width to sit on instead of `46ch`. The strip exists only
   * while something is refused, so a saved valid strategy gets a plain one-line toolbar.
   *
   * ONE LIST DRIVES BOTH, which is the part that matters. A button is handed `reasonId` only
   * when this array carries its sentence, so the id a control points at and the element that
   * holds the text cannot disagree. Where a refusal is somehow unstated — `saveRefused` can be
   * true with `saveRefusal` answering `null` if `isValid` is false with no counted errors — no
   * entry is produced, no `reasonId` is passed, and `CommandButton` falls back to its own span
   * and its own dev-time throw, exactly as before this change.
   *
   * Regression: tests/unit/strategyBuilder.reviewMode.test.jsx, tests/unit/pages/
   * strategyBuilder.layout.test.js, tests/e2e/strategyBuilderLayout.spec.ts.
   */
  const headerActionRefusals = useMemo(
    () =>
      [
        { action: 'save', reason: saveRefused ? saveDisabledReason : null },
        { action: 'backtest', reason: backtestRefusal },
        { action: 'deploy', reason: deployRefusal },
      ].filter((entry) => typeof entry.reason === 'string' && entry.reason.trim() !== ''),
    [saveRefused, saveDisabledReason, backtestRefusal, deployRefusal],
  );

  /**
   * The id of the element carrying one action's refusal, or `undefined` when the strip does
   * not carry it.
   *
   * Namespaced by `useId` rather than written as a literal: two builders in one document —
   * which is what a test file that renders the page twice without unmounting produces —
   * would otherwise emit duplicate ids and `aria-describedby` would resolve to whichever came
   * first.
   */
  const refusalIdPrefix = useId();
  const refusalReasonId = useCallback(
    (action) =>
      headerActionRefusals.some((entry) => entry.action === action)
        ? `${refusalIdPrefix}-refusal-${action}`
        : undefined,
    [refusalIdPrefix, headerActionRefusals],
  );

  /**
   * The market the graph names, or `null` when it does not name one yet.
   *
   * Requirement 8.1's `Market` row for the deploy review, read from the DATA node's own params
   * through the one function that resolves them. `resolveMarketIdentity` raises when the market
   * is unset, and that refusal belongs to the save path, not to a review grid — so an unset
   * market becomes `null` here and `lib/deployFlow.js` renders the not-available marker with its
   * own reason. No literal is substituted (SB-06, Requirement 12.4).
   */
  const graphMarket = useMemo(() => {
    if (canonical.graph === null) return null;
    try {
      return resolveMarketIdentity(canonical.graph);
    } catch {
      return null;
    }
  }, [canonical.graph]);

  /**
   * The deployment task 10.5's flow is asked to confirm.
   *
   * Three fields decide whether the flow can be *addressed* — `strategyId`, `version` and a
   * resolvable `environment` — and all three are read, never derived: the id the server issued,
   * the version label the server stated, and the target the author picked on the Configure step.
   * `null` on the version is a real state and `deployFlow` refuses on it in words ("Save a
   * version first"), which is the correct answer for a strategy whose save response carried no
   * label rather than a number invented to fill the field.
   *
   * Capital, sizing, the exchange account and the risk configuration are not on this page and
   * are not fabricated here: the review grid renders each as the not-available marker with its
   * own reason, and `deployPreflight` — not this page — decides whether the deployment is
   * permitted (Requirement 19.1).
   */
  const deployConfig = useMemo(
    () => ({
      strategyId: strategyIdState ? String(strategyIdState) : null,
      version: savedVersion,
      environment: deployTarget,
      strategyName: strategyName.trim() || null,
      market: graphMarket ? graphMarket.symbol : null,
    }),
    [strategyIdState, savedVersion, deployTarget, strategyName, graphMarket],
  );

  /**
   * `Backtest this version` (Requirement 5.6).
   *
   * ⚠️ THE QUERY PARAMETER IS `strategy_id`, NOT `strategy` ⚠️
   * Task 23.1 rebuilt that page to read `searchParams.get("strategy_id")` and nothing else, so
   * `?strategy=` would arrive and be ignored — a deep link that silently loses its subject. The
   * name here is the one the code on the other side reads.
   *
   * And there is no version parameter, because that page takes no version from the URL: it reads
   * the strategy's versions and runs the one the backend marks `is_current`, so the version is
   * pre-selected BY THE SERVER. Appending `&version=` would be a parameter nothing reads, and a
   * URL that appears to pin a version while the run binds whichever one is current is worse than
   * no parameter at all. `route` is handed to the injected `onBacktest` so a host can replace the
   * navigation without re-deriving the address.
   */
  const handleBacktestVersion = useCallback(() => {
    const id = strategyIdState ? String(strategyIdState) : '';
    onBacktest({
      id: strategyIdState,
      name: strategyName,
      nodes,
      edges,
      route: `/app/backtest?strategy_id=${encodeURIComponent(id)}`,
    });
  }, [onBacktest, strategyIdState, strategyName, nodes, edges]);

  /*
    The inspector's body, defined ONCE and rendered in whichever container this width gets: the
    sibling grid track at laptop width and up (§9.2, Requirement 5.3), or task 24.7's bottom
    `ds/Drawer` in review mode (§11.6).

    One definition rather than two is what makes "read-only form" true rather than approximate.
    A second copy written for the drawer would be a second set of fields to keep in step with
    `ParameterForm`'s specs, the backend's per-field issues, and the preview and trace regions —
    and the copy nobody edits is the copy that drifts. The read-only surface IS the editable
    surface with `disabled` set and the write refused behind it.
  */
  const inspectorFields = selectedNode === null ? null : (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div>
        {/* Requirement 3.1 — monospace DROPPED: this is the eyebrow naming the section, not the
            identifier. The identifier is the `Tag2` on the next line, which is where the family
            belongs. Requirement 3.3 — `uppercase` STAYS: one word. */}
        <div className="text-micro" style={{ color: token.content.secondary, letterSpacing: 1, textTransform: 'uppercase', marginBottom: '8px' }}>
          Block
        </div>
        <Tag2>{selectedNode.data.block_id}</Tag2>
        <div className="text-micro" style={{ color: token.content.secondary, marginTop: '4px' }}>
          {selectedNode.data.category}
        </div>
        <PortChips ports={selectedNode.data.inputs} direction="in" />
        <PortChips ports={selectedNode.data.outputs} direction="out" />

        {/*
          Node status: the same marker the canvas draws, in words — and now the same
          hue, because the severity goes through `surfaceTreatment` rather than
          through a ternary of its own. This is the last severity lookup on the page.

          `surfaceTreatment`'s fallback surface is `warning`, which is exactly the
          `: C.gold` arm this replaces: a severity word the build does not recognise
          keeps the amber it has today instead of gaining a hue. No validation at all
          is `content.muted`, unchanged — "nothing has been said about this block" is
          not a verdict.
        */}
        <p
          className="text-micro"
          data-testid="inspector-node-status"
          data-node-id={selectedNode.id}
          data-severity={selectedNode.data.validation ? selectedNode.data.validation.severity : undefined}
          data-issue-count={selectedNode.data.validation ? selectedNode.data.validation.count : 0}
          style={{
            color: selectedNode.data.validation
              ? statusToken(surfaceTreatment(selectedNode.data.validation.severity).tokenState).fg
              : token.content.muted,
            margin: '6px 0 0',
          }}
        >
          {selectedNode.data.validation
            ? markerLabel(selectedNode.data.validation)
            : backendAuthoritative
              ? 'No issues reported for this block'
              : 'Not validated yet'}
        </p>
      </div>

      {selectedDescriptor ? (
        <ParameterForm
          params={selectedDescriptor.params}
          values={selectedNode.data.params}
          onChange={handleParamChange}
          /*
            Requirement 9.9's read-only form, reused for §11.6's read-only inspector (task
            24.7). Every control the form renders goes `disabled`, and `handleParamChange`
            refuses the write behind them — the control and the write, not one or the other.
          */
          disabled={reviewMode}
          // Requirement 8.9: the backend's own issues, matched to fields by
          // `issue.field` and rendered with `fix_hint` verbatim by the form.
          issues={selectedNodeIssues}
          nodeId={selectedNode.id}
          blockId={selectedNode.data.block_id}
          // Requirements 11.7 / 11.8: the symbol and timeframe controls are
          // populated from the discovery and registry endpoints. No symbol or
          // interval list exists in this client to fall back to.
          controls={MARKET_PARAM_CONTROLS}
          onBlockingChange={handleInspectorBlocking}
        />
      ) : (
        /* Requirement 3.1 — monospace DROPPED: this is a whole sentence, and it is the reason an
           inspector has no fields to show. It is the one text a trader reads when a block cannot
           be inspected, so it is the last string on the page that should be set in a family that
           suppresses word shape. The sentence itself is untouched, quoted id included: the id is
           already rendered on its own, in the `Tag2` and the eyebrow above, where mono is kept. */
        <p className="text-micro" style={{ color: token.content.muted }}>
          The registry publishes no descriptor for “{selectedNode.data.block_id}”, so its
          parameters cannot be shown.
        </p>
      )}

      {/*
        ML-01. A trained model's real quality, in the backend's own numbers, for a
        trader deciding whether to deploy it — not just whether training finished.
        Shown for every ML_DL node, whether or not a model happens to be bound yet,
        because "no model bound" is itself a fact this inspector should state rather
        than silently omit the whole section for.
      */}
      {selectedNode.data.category === 'ML_DL' && (
        <ModelPerformance modelVersion={selectedNodeModelVersion} />
      )}

      {/*
        Requirements 24.7 / 24.8: the last values this block produces, computed by
        the executors that run it, over a window the server bounds. A
        FEATURE_ENGINEERING node's produced column names come with it.
      */}
      <NodePreview
        state={preview.state}
        preview={preview.preview}
        error={preview.error}
        availability={previewAvailable}
        onRequest={requestPreview}
      />

      {/*
        Requirement 24.6: the trace the run already recorded for this block — its
        bound inputs, its output, its duration and every recorded failure — read
        out of `dag_engine.ExecutionTracer` and `signal_trace_engine`, which is
        what makes "why did nothing happen?" answerable. `runtime` is task 8.5's
        reading, already stamped onto the node by the canvas effect: a block that
        is warming never ran, and that is a different answer from one that failed.
      */}
      <NodeTrace
        trace={selectedNodeTrace}
        runtime={selectedNode.data.runtime || null}
      />

      {/*
        §9.3's destructive TREATMENT, and deliberately NOT its dialog. Deleting a
        node mutates local React state, pushes the result onto the undo stack and
        reaches no endpoint — the saved version on the server is immutable and
        untouched until the author presses Save. A modal on a reversible local edit
        is friction that trains the dismiss-reflex the live-deploy dialog depends on
        not existing. `intent` is where the hue comes from; this takes no colour prop.
      */}
      <SaveAsCustomIndicator
        nodes={nodes}
        edges={edges}
        selectedNodeId={selectedNodeId}
        disabled={reviewMode}
        disabledReason={reviewModeRefusal('saving a custom indicator', reviewMinimumWidthPx) ?? undefined}
        onSaved={(created) => {
          setCustomIndicatorRefresh((n) => n + 1);
          setCanvasNotice(`Saved '${created?.name ?? 'custom indicator'}' to My indicators.`);
        }}
      />

      <CommandButton
        intent="destructive"
        size="sm"
        icon={Trash2}
        disabled={reviewMode}
        disabledReason={reviewModeRefusal('deleting a block', reviewMinimumWidthPx) ?? undefined}
        onClick={handleDeleteNode}
        style={{ width: '100%' }}
      >
        Delete Node
      </CommandButton>
    </div>
  );

  return (
    /*
      LAYOUT-01 (2026-11-15). `flex: 1` + `minHeight: 0`, NOT `height: '100vh'`.

      This element does not own the viewport. Both routes that mount the builder --
      `/app/builder` (App.jsx) and the `view === 'builder'` branch of `pages/Strategies.jsx`
      -- render it inside the authenticated shell's `<main>`, which App.jsx declares as the
      `1fr` row of a `min-content 1fr` grid with `minHeight: 0; overflowY: 'auto'`. The
      height actually available to a page is therefore the viewport MINUS the TopBar row and
      its disconnected-state strip.

      `height: '100vh'` asked for the whole viewport inside that remainder, so this column
      was taller than its container by exactly the height of the chrome above it. The
      toolbar sat at the top of the over-tall column, the canvas below is a `flex: 1` child
      measured against the over-tall box, and the surplus rendered as a large empty band
      between the toolbar and the canvas plus a document-level scroll.

      It is also why the gap appeared to depend on browser zoom: zoom changes the CSS-pixel
      height of the fixed chrome but not the definition of `vh`, so the mismatch grew and
      shrank with the zoom level instead of staying put. That is the signature of this bug,
      not a second one.

      App.jsx already states the rule on the shell grid itself: "`100%` rather than `100dvh`
      -- the gate's outer element is already the viewport height and this is the remainder
      after its restriction strip, so `100dvh` here would overflow the document by the
      strip's height." The builder was violating a convention its own shell documents.

      `flex: 1` rather than `height: '100%'` because this element IS a flex item of `<main>`
      (`<Suspense>` renders no DOM node, so nothing sits between them): growing to fill the
      free main-axis space does not depend on a percentage resolving against a definite
      container height. `minHeight: 0` is the companion guard -- a flex item's default
      `min-height: auto` refuses to shrink below its content, which is what lets an
      over-tall child push the document into a scroll instead of letting the canvas size
      itself to what is actually visible.

      Regression: tests/unit/pages/strategyBuilder.layout.test.js
    */
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: token.surface.panel }}>
      {/*
        Toolbar (LAYOUT-02 — see `headerActionRefusals` above for the defect and the fix).

        A COLUMN of two things, not one row: the controls, which fit on a line, and the strip
        of refusal sentences, which does not and used to stretch the line to fit. The padding,
        the raised surface and the bottom border stay on this element so the toolbar still
        reads as one band whether or not the strip is there.
      */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: '12px 16px', background: token.surface.raised, borderBottom: `1px solid ${token.line.default}` }}>
        {/*
          The control row. `flexWrap` with a `rowGap` because the inventory genuinely does not
          fit at every width this route serves: measured at 1280, the row is 1022px wide and
          holds 1196px of content — 371px of identity (Back, the name field, two chips), 447px
          of canvas chrome (undo/redo, three zoom controls, two panel toggles and their
          dividers) and 379px of commands. Something must move to a second line there.

          Wrapping HERE puts the whole right-hand group on that second line, right-aligned,
          once. The alternative the page used to do was wrap inside the smallest group, which
          stacked the three commands into three lines and each of their sentences beside them —
          the 241px toolbar. The name field still shrinks first (`minWidth: 0` below), so wide
          viewports keep everything on one line.
        */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: '8px', rowGap: '8px' }}>
          {/* `minWidth: 0` so the name field is what gives way when the row is tight, rather
              than the row overflowing: a flex item defaults to `min-width: auto` and an
              `<input>`'s intrinsic width is wide enough to push the actions off the end. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
            <Button variant="ghost" size="sm" Icon={ArrowLeft} onClick={onBack}>Back</Button>
            {/*
              The name is part of the record a save writes, so review mode disables it with the
              rest of the editing surface (task 24.7). Leaving it live would let a trader retype
              the strategy's name on a tablet and lose it, with the only Save on the page refused.
            */}
            <Inp
              id="strategy-name"
              aria-label="Strategy name"
              ph="Strategy Name"
              val={strategyName}
              disabled={reviewMode}
              onChange={(e) => setStrategyName(e.target.value)}
            />
            {/*
              The version chip (task 24.8, Requirement 5.7). It reads `savedVersion` — the label a
              save response carried — and nothing else, so it and the save toast cannot disagree.

              When the server has stated no label the chip says so rather than showing a number:
              `POST /api/strategies` genuinely answers without one, and "no version label yet"
              is a true sentence where "version 1" would be a guess the author would then deploy.
            */}
            {/*
              LAUNCH AUDIT: the save state, in words, next to the name. After a successful save the
              only confirmation was a toast that disappears and a small status line at the bottom
              of the page, so an author could not tell at a glance whether the canvas was stored.
              One observation of the same values the Backtest and Deploy refusals read: no id yet →
              "Not saved yet"; an id and an unchanged graph → "Saved"; an id and a changed graph →
              "Unsaved changes"; a save in flight → "Saving…".
            */}
            <span
              data-testid="builder-save-chip"
              data-save-state={
                isSavingStrategy
                  ? 'saving'
                  : !strategyIdState
                    ? 'unsaved-new'
                    : unsaved
                      ? 'unsaved-changes'
                      : 'saved'
              }
              className="text-micro"
              style={{
                padding: '2px 8px',
                borderRadius: '4px',
                border: `1px solid ${token.line.default}`,
                background: token.surface.panel,
                color:
                  !isSavingStrategy && strategyIdState && !unsaved
                    ? token.content.primary
                    : token.content.muted,
                whiteSpace: 'nowrap',
              }}
            >
              {isSavingStrategy
                ? 'Saving…'
                : !strategyIdState
                  ? 'Not saved yet'
                  : unsaved
                    ? 'Unsaved changes'
                    : 'Saved'}
            </span>
            <span
              data-testid="builder-version-chip"
              data-version={savedVersion === null ? undefined : savedVersion}
              className="text-micro"
              style={{
                padding: '2px 8px',
                borderRadius: '4px',
                border: `1px solid ${token.line.default}`,
                background: token.surface.panel,
                color: savedVersion === null ? token.content.muted : token.content.secondary,
                whiteSpace: 'nowrap',
              }}
            >
              {savedVersion === null ? 'No version label yet' : `Version ${savedVersion}`}
            </span>
          </div>

          {/* Right-aligned and allowed to wrap within itself, so that at a width where the
              canvas chrome and the three commands cannot share a line the commands drop below
              the chrome instead of the row overflowing. `minWidth: 0` for the same reason it
              is on the identity group. */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', columnGap: '8px', rowGap: '8px', minWidth: 0 }}>
            {/*
              Undo and redo replay graph edits, so review mode disables both (task 24.7).

              Phase 3b (B5, Q4): the toolbar's zoom out, zoom in and fit view are gone. They
              duplicated the cluster inside the canvas, which is where canvas tools are expected
              and which now carries the same three names ("Zoom in", "Zoom out", "Fit view"). §11.6's
              zoom control cluster in review mode is that one; zooming a canvas writes nothing.
            */}
            <Button variant="ghost" size="sm" Icon={Undo} onClick={handleUndo} disabled={!canUndo || reviewMode} title="Undo (Ctrl+Z)" aria-label="Undo" />
            <Button variant="ghost" size="sm" Icon={Redo} onClick={handleRedo} disabled={!canRedo || reviewMode} title="Redo (Ctrl+Shift+Z)" aria-label="Redo" />
            <div style={{ width: 1, height: 24, background: token.line.default }} />
            {/*
              §11.6's "the palette collapses into a disabled trigger". The trigger stays on screen
              and stays named, because a control that vanished would leave a trader wondering where
              the blocks went; disabled, with the reason in its accessible name, says which it is.
            */}
            <Button
              variant="ghost"
              size="sm"
              Icon={PanelLeft}
              onClick={() => setLibraryOpen(!libraryOpen)}
              disabled={reviewMode}
              data-testid="palette-trigger"
              title={reviewMode ? reviewModeRefusal('adding blocks', reviewMinimumWidthPx) : 'Toggle Library'}
              aria-label={
                reviewMode
                  ? `Block palette unavailable. ${reviewModeRefusal('adding blocks', reviewMinimumWidthPx)}`
                  : 'Toggle Library'
              }
            />
            <Button variant="ghost" size="sm" Icon={PanelRight} onClick={() => setInspectorOpen(!inspectorOpen)} title="Toggle Inspector" aria-label="Toggle Inspector" />
            <div style={{ width: 1, height: 24, background: token.line.default }} />
            {/*
              §5.6's three header actions (task 24.8). Each is a `ds/CommandButton`, which refuses
              in development to render an inoperable control without a visible reason, and each
              disabled one carries the sentence `headerActionRefusal` / `saveRefusal` composed
              (Requirement 15.3).

              Buttons only. Each refused one states its reason in `builder-action-refusals`
              below and points `aria-describedby` at it, because three sentences beside three
              controls is what grew this row to 241px (LAYOUT-02).

              `nowrap` and `flexShrink: 0`: these three stay together on one line and keep
              their labels. Measured, they need 379px — 83 + 183 + 97 and two gaps — and the
              row has 1022px at 1280 against 1196px of content, so SOMETHING has to give way
              at that width. With `wrap` here it was this cluster, which stacked the three
              commands into three lines and took the toolbar to 175px; the row above wraps as
              a whole instead, which costs one line rather than two (131px) and keeps the
              three commands reading as one group.
            */}
            <div
              data-testid="builder-header-actions"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                flexWrap: 'nowrap',
                flexShrink: 0,
                gap: '8px',
              }}
            >
              <CommandButton
                intent="primary"
                size="sm"
                icon={Save}
                loading={isSavingStrategy}
                loadingLabel="Saving…"
                disabled={saveRefused}
                disabledReason={saveDisabledReason ?? undefined}
                reasonId={refusalReasonId('save')}
                onClick={handleSaveStrategy}
                title="Save (Ctrl+S)"
              >
                Save
              </CommandButton>
              <CommandButton
                intent="secondary"
                size="sm"
                icon={BarChart2}
                disabled={backtestRefusal !== null}
                disabledReason={backtestRefusal ?? undefined}
                reasonId={refusalReasonId('backtest')}
                onClick={handleBacktestVersion}
              >
                Backtest this version
              </CommandButton>
              <CommandButton
                intent="secondary"
                size="sm"
                icon={Rocket}
                disabled={deployRefusal !== null}
                disabledReason={deployRefusal ?? undefined}
                reasonId={refusalReasonId('deploy')}
                onClick={() => setDeployOpen(true)}
              >
                Deploy
              </CommandButton>
            </div>
          </div>
        </div>

        {/*
          The refusal strip (Requirement 15.3, LAYOUT-02).

          One sentence per refused action, in the order the buttons stand, right-aligned under
          the cluster they belong to. No labels are prefixed and no sentence is shortened: each
          one already names its own action — "…before saving", "…before backtesting",
          "…before deploying" — so a prefix would repeat the verb and cost the width that
          keeps this on one line.

          Plain text with no `role`: it is referenced by `aria-describedby`, so a screen reader
          reads it as part of the control the trader reached for. A `status` or `alert` here
          would announce the same three sentences a second time, unprompted.
        */}
        {/*
          Phase 3c: the row is shared. The validation summary sits on the left, the refusal
          sentences keep their place on the right, and the row exists whenever either does — so
          an issue appearing mid-edit adds words to a line, not a band above the canvas.
        */}
        {(headerActionRefusals.length > 0 || summaryLineVisible) && (
          <div
            data-testid="builder-header-status-row"
            style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: '16px', rowGap: '4px' }}
          >
            <ValidationSummaryLine
              provenance={summaryLine.provenance}
              errorCount={summaryLine.errorCount}
              warningCount={summaryLine.warningCount}
              firstMessage={summaryLine.firstMessage}
              targets={summaryLine.targets}
              onGoTo={focusNode}
              onShowList={backendAuthoritative && markers.issues.length > 0 ? showIssueList : null}
              unavailable={summaryUnavailable}
              localNoteShown={
                summaryLine.provenance === 'local' &&
                (summaryUnavailable !== null || summaryLine.errorCount + summaryLine.warningCount > 0)
              }
            />
            {headerActionRefusals.length > 0 && (
              <div
                data-testid="builder-action-refusals"
                data-refusal-count={headerActionRefusals.length}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'flex-end',
                  marginLeft: 'auto',
                  columnGap: '16px',
                  rowGap: '2px',
                }}
              >
                {headerActionRefusals.map(({ action, reason }) => (
                  <span
                    key={action}
                    id={`${refusalIdPrefix}-refusal-${action}`}
                    data-action={action}
                    className="text-micro text-content-secondary"
                  >
                    {reason}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/*
        Task 10.5's deploy flow (Requirement 5.6). Mounted only while open, so no flow is
        constructed — and in particular no real-funds acknowledgement is constructed — for a
        deployment nobody has asked for.

        Everything about the deployment is that component's and `lib/deployFlow.js`'s: the step
        list, the review grid, the acknowledgement, the preflight gate and the single POST. This
        page supplies §8.3 step 1's target form as `children`, which is where a page's own form
        belongs, and the strategy the flow is about. No second deploy path exists here.
      */}
      {deployOpen && (
        <DeployConfirmation
          open
          config={deployConfig}
          onCancel={() => setDeployOpen(false)}
          onDeployed={() => {
            setDeployOpen(false);
            notify('success', 'Deployment submitted. Its state is reported on the Strategies page.');
          }}
        >
          <Field
            id="builder-deploy-target"
            label="Deployment target"
            value={deployTarget}
            onChange={(event) => setDeployTarget(event.target.value)}
            options={DEPLOY_TARGET_OPTIONS}
            placeholder="Choose a target…"
            hint={
              'Nothing is assumed. An unchosen target holds every forward step shut rather than '
              + 'defaulting to paper, because defaulting would place real orders without the '
              + 'real-funds step if the value were ever misread.'
            }
            required
          />
        </DeployConfirmation>
      )}

      {/*
        Blocking states, each stated in words with the node and field named.

        The local advisory banner and the "Validation unavailable" banner that stood here are now
        one line in the header's refusal row — `ValidationSummaryLine` (Phase 3c, B6). The same
        rules hold there: the local verdict renders only while the backend has no verdict for
        this graph, and a failed request is a warning, not an error.
      */}

      {/* The frontend serializer refused the graph, so nothing was sent — the verdict is this
          build's, which is exactly what `provenance="local"` says. */}
      {canonical.error && (
        <ValidationSurface
          surface="error"
          provenance="local"
          title={`${canonical.error.code}: ${canonical.error.message}`}
          data-testid="serializer-error"
        />
      )}

      {/* Warning rather than guidance: all three messages this can carry report a canvas action
          that FAILED — a dropped block the registry publishes no descriptor for, a draft that
          could not be restored, a graph that could not be loaded. Guidance means "not yet, keep
          going", and none of them is that. */}
      {canvasNotice && (
        <ValidationSurface
          surface="warning"
          provenance="local"
          title={canvasNotice}
          data-testid="canvas-notice"
        />
      )}

      {/*
        The deployed lock (task 8.5, Requirement 9.9). The verdict, the sentence and the list
        of frozen fields are all task 8.3's `canvas_state`, forwarded — this banner formats
        nothing and decides nothing. That is the point of the backend publishing the block: the
        canvas cannot offer an edit that migration 004c's immutability trigger would then
        reject, and it cannot lock a canvas the backend says is editable either.

        `DeployedLockNotice` (§9.4) owns the treatment: the confirmed warning surface, a real
        `Lock` glyph where the emoji was, and `data-frozen-fields` emitted from the list rather
        than passed in — which is also how the frozen fields became readable on screen instead of
        reachable only through dev tools.
      */}
      {deployedLock.locked && (
        <DeployedLockNotice
          reason={deployedLock.reason}
          frozenFields={deployedLock.frozenFields}
          data-testid="deployed-lock"
          data-lifecycle-state={deployedLock.lifecycleState || undefined}
        />
      )}

      {/*
        A refused realtime subscription, reported (Requirement 21.6).

        The server refuses the subscription and keeps the connection, so the honest thing on
        screen is "this channel is not carrying updates, and here is the server's reason" —
        not silence, which is indistinguishable from a channel with nothing to say, and not a
        disconnect, which is not what happened. The reason is the server's sentence verbatim.
      */}
      {subscriptionRefusals.length > 0 && (
        <div data-testid="subscription-refusals" data-refusal-count={subscriptionRefusals.length}>
          {/*
            One surface PER refusal rather than one band listing them, so `data-channel` and
            `data-code` sit on the element that carries the `role` and the sentence. A wrapper
            holding the whole list would announce every channel as one message and would put the
            channel identity on a child of the announced element instead of on it.

            `confirmed`: the refusal, its code and its wording are the server's own frame. And
            `status` rather than the old `alert` — the connection is up and the strategy is
            unaffected, so interrupting a screen reader for it is the noise §9.3 moves off the
            assertive channel.
          */}
          {subscriptionRefusals.map((refusal) => (
            <ValidationSurface
              key={refusal.channel}
              surface="warning"
              provenance="confirmed"
              title={`Live updates for ${refusal.channel} are unavailable — ${refusal.reason}`}
              data-testid="subscription-refusal"
              data-channel={refusal.channel}
              data-code={refusal.code}
            />
          ))}
        </div>
      )}

      {/*
        The refused-connection banner that used to live here is gone (task 24.4a, §9.3). Its two
        replacements are `ConnectionRefusalCallout`, anchored inside the canvas box at the drop
        point, and the "Refused connections" group in the validation issue list. A full-width band
        at the top of the page is the furthest point on screen from the cursor that refused the
        drop, which is why a trader had to look away from it to find out what happened.
      */}

      {/*
        A save that was refused. The error surface and `role="alert"` are right here and stay:
        the author asked for something, it did not happen, and nothing on the canvas says so.
      */}
      {/* A save the PLAN refused: the server's own reason and the plan that would allow it. */}
      {planRefusal && (
        <div data-testid="save-refusal">
          <UpgradePrompt refusal={planRefusal} variant="banner" />
        </div>
      )}

      {saveIssues.length > 0 && (
        <ValidationSurface
          surface="error"
          provenance="confirmed"
          title={`This strategy was not saved — ${saveIssues.length} issue${saveIssues.length !== 1 ? 's' : ''}`}
          data-testid="save-issues"
        >
          {saveIssues.map((issue, index) => (
            <div
              key={`${issue.code}-${issue.node_id || 'graph'}-${issue.field || index}`}
              data-code={issue.code}
              data-node-id={issue.node_id || undefined}
              data-field={issue.field || undefined}
            >
              {issue.message} {issue.fix_hint}
            </div>
          ))}
        </ValidationSurface>
      )}

      {/*
        Blocking training messages (Requirement 14.9). Each one is rendered with its
        required quantity AND its available quantity, both taken from the payload the
        admission gate produced — this panel formats, it does not measure.

        The WARNING surface rather than the error one is deliberate and matches what happened:
        the strategy IS saved, and the version is a real immutable version; it is training that
        was refused, and no training job row exists (Requirements 14.3, 14.4, 14.7, 14.8). Gold,
        not red — and `role="status"` rather than the old `alert` follows from that, because the
        thing the author asked to be persisted was persisted.

        `confirmed`: every quantity, sentence and fix hint here is the admission gate's.
      */}
      {trainingBlocks.length > 0 && (
        <ValidationSurface
          surface="warning"
          provenance="confirmed"
          title="Training was refused. This version is saved; no model was trained."
          data-testid="training-blocks"
          data-block-count={trainingBlocks.length}
        >
          {trainingBlocks.map((block) => (
            <div
              key={`${block.reason}-${block.nodeId || 'graph'}`}
              data-testid="training-block"
              data-reason={block.reason}
              data-node-id={block.nodeId || undefined}
              data-block-id={block.blockId || undefined}
              data-quantity-count={block.quantities.length}
              style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}
            >
              <span data-testid="training-block-message">
                Training blocked — {block.reason}: {block.message}
              </span>
              {block.quantities.map((quantity) => (
                <span
                  key={quantity.label}
                  data-testid="training-block-quantity"
                  data-label={quantity.label}
                  data-required={quantity.required}
                  data-available={quantity.available}
                  style={{ paddingLeft: '12px' }}
                >
                  {quantity.text}
                </span>
              ))}
              {block.issues.map((issue) => (
                <span
                  key={issue.key}
                  data-testid="training-block-issue"
                  data-code={issue.code || undefined}
                  style={{ paddingLeft: '12px', color: token.content.muted }}
                >
                  {issue.message}
                  {issue.quantity ? ` (${issue.quantity.text})` : ''}
                  {issue.fixHint ? ` ${issue.fixHint}` : ''}
                </span>
              ))}
              {block.fixHint ? (
                <span data-testid="training-block-fix" style={{ paddingLeft: '12px', color: token.content.muted }}>
                  {block.fixHint}
                </span>
              ) : null}
              {block.jobCreated ? null : (
                <span data-testid="training-block-no-job" style={{ paddingLeft: '12px', color: token.content.muted }}>
                  No training job was created, so nothing is queued or running for this graph.
                </span>
              )}
            </div>
          ))}
        </ValidationSurface>
      )}

      {/*
        The shell (§9.2): three sibling grid tracks — palette 240px, canvas `minmax(0, 1fr)`,
        inspector 320px. A closed outer track collapses to width `0` and `display: none`, and
        because the middle track is `1fr` the canvas simply occupies the space; nothing is ever
        laid over it.

        Sibling rather than overlay is a functional requirement, not a stylistic one. An
        absolutely positioned inspector would sit inside or on top of the canvas element and
        would shift the drop coordinates off the canvas's own box — the same failure task 24.1's
        lane strip avoids by being a sibling above the canvas rather than an overlay on it.

        The three children are always rendered AND each is pinned to its column with
        `gridColumn`. Rendering them was not enough on its own: a `display: none` track leaves
        grid placement just as a removed one does, and with auto-placement the canvas slid into
        the palette's 0px column in review mode (fixed in Phase 3b).
      */}
      <div
        data-testid="builder-shell"
        data-review-mode={reviewMode ? 'true' : 'false'}
        style={{
          flex: 1,
          display: 'grid',
          gridTemplateColumns: shellTemplateColumns(paletteShown, inspectorTrackShown),
          overflow: 'hidden',
        }}
      >
        {/* Palette track */}
        <div
          ref={paletteRef}
          data-testid="palette"
          data-open={paletteShown ? 'true' : 'false'}
          style={{
            gridColumn: 1,
            gridRow: 1,
            width: paletteShown ? '100%' : 0,
            minWidth: 0,
            background: token.surface.panel,
            borderRight: `1px solid ${token.line.default}`,
            display: paletteShown ? 'flex' : 'none',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
            <div style={{ padding: '12px', borderBottom: `1px solid ${token.line.default}` }}>
              {/* Requirement 3.1 — monospace DROPPED: a form label is prose. Requirement 3.3 —
                  `uppercase` STAYS: `Search blocks` is two words. The `htmlFor` pairing, the
                  `aria-describedby` on the input and the live count below it are untouched. */}
              <label
                htmlFor="palette-search"
                className="text-micro"
                style={{ color: token.content.secondary, letterSpacing: 1, textTransform: 'uppercase', display: 'block', marginBottom: '6px' }}
              >
                Search blocks
              </label>
              <div style={{ position: 'relative' }}>
                <Search size={14} aria-hidden="true" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: token.content.muted }} />
                <input
                  id="palette-search"
                  type="search"
                  placeholder="name, block id, description or category"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-describedby="palette-search-result-count"
                  className="text-small"
                  style={{
                    width: '100%',
                    background: token.surface.inset,
                    border: `1px solid ${token.line.default}`,
                    borderRadius: '0.375rem',
                    padding: '8px 12px 8px 32px',
                    color: token.content.primary,
                    outline: 'none',
                  }}
                />
              </div>
              {/* Requirement 3.1 — monospace DROPPED, and this is the pages one mixed-role
                  container on the family axis, so the reasoning is written down rather than
                  implied. Two of the three arms are prose announced by a live region — `Loading
                  the block registry…` and `0 blocks` — and the third is a count plus the registry
                  version. The one literal in it is that version string. It is not split onto a
                  span of its own: the count is inline, wrapping, and aligned against nothing, so
                  the alignment 3.1 reserves the family for is not available here to be bought,
                  and splitting the text nodes of a `role="status"` region to set a family on four
                  characters is a cost with no reading behind it. Resolved to the dominant role. */}
              <p
                id="palette-search-result-count"
                role="status"
                className="text-micro"
                style={{ color: token.content.secondary, margin: '6px 0 0' }}
              >
                {registry.isReady
                  ? `${totalMatches} block${totalMatches === 1 ? '' : 's'}`
                  : registry.isLoading
                    ? 'Loading the block registry…'
                    : '0 blocks'}
              </p>
              <p role="status" className="sr-only" data-testid="palette-add-status">{paletteAddStatus}</p>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '12px' }}>
              {registry.isReady ? (
                <CustomIndicatorPalette
                  reviewMode={reviewMode || deployedLock.locked}
                  refreshKey={customIndicatorRefresh}
                  onInsert={handleInsertCustomIndicator}
                  searchQuery={searchQuery}
                />
              ) : null}
              {registry.isError ? (
                <PaletteErrorPanel error={registry.error} onRetry={handleRetryRegistry} retrying={retryingRegistry} />
              ) : registry.isLoading && !registry.isReady ? (
                // Requirement 3.1 — monospace DROPPED on both of the next two: a loading line and
                // an empty-palette line are prose, and the second of them quotes what the author
                // typed back at them, which is a sentence about their search rather than a value.
                <p className="text-micro" style={{ color: token.content.muted }}>Loading blocks…</p>
              ) : visibleSections.length === 0 ? (
                <p className="text-micro" style={{ color: token.content.muted }} data-testid="palette-empty">
                  {searchQuery.trim() === '' ? 'No blocks available.' : `Nothing matches “${searchQuery}”.`}
                </p>
              ) : (
                visibleSections.map((section) => {
                  const CategoryIcon = getCategoryIcon(section.id);
                  const isCollapsed = Boolean(collapsedCategories[section.id]) && searchQuery.trim() === '';
                  const sectionId = `palette-section-${section.id}`;
                  return (
                    <div key={section.id} style={{ marginBottom: '16px' }} data-testid="palette-category" data-category-id={section.id} data-category-order={section.order}>
                      <button
                        type="button"
                        onClick={() => toggleCategory(section.id)}
                        aria-expanded={!isCollapsed}
                        aria-controls={sectionId}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '8px',
                          width: '100%',
                          background: 'transparent',
                          border: 'none',
                          cursor: 'pointer',
                          color: token.content.secondary,
                          textAlign: 'left',
                        }}
                      >
                        {isCollapsed ? <ChevronRight size={14} aria-hidden="true" style={{ color: token.content.muted }} /> : <ChevronDown size={14} aria-hidden="true" style={{ color: token.content.muted }} />}
                        <CategoryIcon size={14} aria-hidden="true" style={{ color: getCategoryColor(section.id) }} />
                        {/* Requirement 3.3 — `uppercase` STAYS: the registry serves seven category
                            display names and the longest, `ML / DL Models`, is three words. A
                            category name is the skimmable thing in the palette, which is the case
                            3.3 keeps caps for. */}
                        <span className="text-micro" style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1 }}>
                          {section.display_name}
                        </span>
                        <span className="text-micro" style={{ marginLeft: 'auto', color: token.content.secondary }} data-testid="palette-category-count">
                          {section.matches.length}
                        </span>
                      </button>

                      {!isCollapsed && (
                        <div id={sectionId} style={{ display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '4px' }}>
                          {section.matches.map((block) => (
                            /*
                              Task 24.7: the drag SOURCE is off in review mode too, not merely
                              inside a collapsed track. `display: none` on the track above already
                              makes these unreachable by pointer, and that is exactly the kind of
                              "hidden, not off" guarantee that stops holding the moment a layout
                              changes — so the attribute goes false and `dragstart` is cancelled.
                            */
                            <PaletteBlockRow
                              key={block.block_id}
                              block={block}
                              reviewMode={reviewMode}
                              addLocked={reviewMode || deployedLock.locked}
                              expanded={Boolean(expandedPaletteBlocks[block.block_id])}
                              onToggle={() => setExpandedPaletteBlocks((current) => ({
                                ...current,
                                [block.block_id]: !current[block.block_id],
                              }))}
                              onAdd={() => handleAddBlock(block.block_id)}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
        </div>

        {/*
          Canvas track: the persistent stage lane header strip, then the canvas itself. The
          strip is a sibling above the canvas rather than an overlay on it, so it cannot cover
          a node and the drop coordinates stay measured from the canvas's own box.
        */}
        <div
          data-testid="canvas-track"
          /*
            Pinned to the middle column. The palette track is `display: none` in review mode,
            which takes it out of grid placement just as removing it would, so with
            auto-placement the canvas slid into the palette's 0px column and rendered 0px wide
            at every review-mode width (768–1023). Explicit columns keep each track in its own.
          */
          style={{ gridColumn: 2, gridRow: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
        >
          <StageLaneStrip bands={laneBands} />

          <div
            className="vq-builder-canvas"
            style={{ flex: 1, position: 'relative' }}
            ref={reactFlowWrapper}
            data-testid="canvas"
            onDragOver={handleDragOver}
            onDrop={handleDrop}
          >
            <DragLegalityContext.Provider value={dragLegality}>
              <ReactFlow
                /*
                  The drawn copies, not the state. `renderedNodes` carries the selection flag
                  and `renderedEdges` the selection stroke, both derived; the `nodes` and
                  `edges` arrays behind them are untouched by a click (§9.2, P8).
                */
                nodes={renderedNodes}
                edges={renderedEdges}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onConnectStart={onConnectStart}
                onConnectEnd={onConnectEnd}
                isValidConnection={isValidConnection}
                onNodeClick={onNodeClick}
                nodeTypes={nodeTypes}
                /*
                  `fitView` here is React Flow's *initial* fit and nothing else. Selection never
                  fits: the only two callers of `fitView()` are the canvas's Fit view control and
                  task 24.7's review-mode effect, which runs on the mode edge and takes no
                  dependency on `selectedNodeId`. The inspector track appearing resizes the canvas
                  without re-fitting it, because the initial fit is spent the first time a node is
                  measured. So the viewport an author panned and zoomed to survives every
                  selection (§9.2, P8).
                */
                fitView
                /*
                  Phase 3b (B8): the initial fit stops at 100%. Uncapped, a canvas holding one or
                  two blocks was fitted at React Flow's 2x maximum, so a first block landed at
                  double size with its handles and labels oversized. The Fit view control uses
                  the same cap.
                */
                fitViewOptions={CANVAS_FIT_OPTIONS}
                deleteKeyCode={null}
                /*
                  `design.md` → Visual states, the Deployed row: "lock affordance, read-only
                  canvas". Selection and panning stay on — reading a locked version is exactly
                  what an author does with one, and the inspector, the previews and the issue
                  panel all still work. What stops is editing.

                  Task 24.7 adds review mode to the SAME three props rather than a parallel
                  read-only path, because the two states want the identical canvas: a version
                  the backend froze and a screen too narrow to author on are both "read this,
                  do not change it". `nodesDraggable` off is what makes a drag on a node pan
                  the canvas instead of moving the node, so pan gets better in this mode, not
                  worse.
                */
                nodesDraggable={!deployedLock.locked && !reviewMode}
                nodesConnectable={!deployedLock.locked && !reviewMode}
                edgesFocusable={!deployedLock.locked && !reviewMode}
                /*
                  §11.6's "pan and pinch/scroll zoom … scrollable and zoomable, never clipped".
                  These are React Flow's defaults, and they are stated because the mode's whole
                  promise rests on them — a library default that changed would take the
                  requirement with it silently.
                */
                panOnDrag
                zoomOnScroll
                zoomOnPinch
                /*
                  Selection and node focus stay ON in review mode, deliberately. Tapping a node
                  to read its parameters in the bottom drawer IS the mode, and selection is
                  already a no-write path (task 24.2a): it lives in `selectedNodeId`, and
                  `onNodesChange` drops `select` changes before they can reach the array.
                */
                elementsSelectable
                nodesFocusable
              >
                <Background color={token.line.default} gap={16} />
                {/*
                  Phase 3b (B4, B5): the one zoom cluster. React Flow's built-in buttons are
                  replaced by the same three with sentence-case names, so a screen reader hears
                  "Zoom in", not "zoom in", and Fit view honours the 100% cap and reduced motion.

                  `showInteractive` is OFF. React Flow's lock button writes `nodesDraggable` and
                  `nodesConnectable` straight into its store, and the store only re-reads a prop
                  when the prop changes, so two presses turned dragging and connecting back on
                  under a deployed version's read-only lock, which is enforced by those props
                  alone. The builder's own state decides what is editable; a canvas toggle
                  must not.
                */}
                <Controls showZoom={false} showFitView={false} showInteractive={false}>
                  <ControlButton onClick={handleZoomIn} disabled={atMaxZoom} title="Zoom in" aria-label="Zoom in">
                    <ZoomIn aria-hidden="true" />
                  </ControlButton>
                  <ControlButton onClick={handleZoomOut} disabled={atMinZoom} title="Zoom out" aria-label="Zoom out">
                    <ZoomOut aria-hidden="true" />
                  </ControlButton>
                  <ControlButton onClick={handleFitView} title="Fit view" aria-label="Fit view">
                    <Maximize aria-hidden="true" />
                  </ControlButton>
                </Controls>
                {nodes.length > 15 && <MiniMap nodeColor={token.brand.base} nodeStrokeWidth={3} zoomable pannable />}
              </ReactFlow>
            </DragLegalityContext.Provider>

            {nodes.length === 0 && (
              /*
                Phase 3d (B7): an empty canvas offers the next step instead of describing it. Two
                actions — add a data block (opens the library on Market Data and focuses its first
                add button) and start from a template (the F1 quick start) — then the DATA sentence,
                word for word. The layer itself ignores the pointer so drops still land on the
                canvas under it; only the actions take clicks.

                The hint names the action the author can actually take. In review mode there is
                no palette to drag from, so telling them to drag from one would be an instruction
                that cannot be followed (task 24.7), and review mode keeps its own sentence.
              */
              <div
                data-testid="canvas-empty"
                style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', pointerEvents: 'none', color: token.content.secondary, textAlign: 'center', padding: '0 24px' }}
                className="text-small"
              >
                {reviewMode ? (
                  <p style={{ margin: 0 }}>
                    {'This strategy has no blocks to review. Open it on a screen at least '
                      + `${REVIEW_MODE_MIN_WIDTH_PX}px wide to build one.`}
                  </p>
                ) : (
                  <>
                    <div
                      data-testid="canvas-empty-actions"
                      style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '8px', pointerEvents: 'auto' }}
                    >
                      {/*
                        Offered only when it can land: with the registry loaded (before that the
                        library shows "Loading blocks…" and there is nothing to focus) and not
                        under a deployed version's read-only lock, whose add buttons refuse.
                      */}
                      {registry.isReady && !deployedLock.locked && (
                        <ActionControl action={{ label: 'Add a data block', onClick: requestDataBlockFocus }} intent="primary" />
                      )}
                      <ActionControl action={{ label: 'Start from a template', to: EMPTY_CANVAS_TEMPLATES_PATH }} intent="secondary" />
                    </div>
                    <p style={{ margin: 0, maxWidth: 420 }}>
                      {'Drag a block from the palette to start. A strategy needs a DATA block — its '
                        + 'symbol and timeframe are the market this strategy trades.'}
                    </p>
                  </>
                )}
              </div>
            )}

            {/*
              The refused drop, explained where it happened (Requirement 5.4, §9.3). Inside this
              element because its coordinates are measured from this element's box — see
              `canvasPointFromEvent`.
            */}
            {connectionRefusal !== null && (
              <ConnectionRefusalCallout
                issue={connectionRefusal.issue}
                point={connectionRefusal.point}
              />
            )}
          </div>
        </div>

        {/*
          Inspector track (Requirement 5.3). The third grid column: 320px with a selected node,
          width `0` and `display: none` without one. It stays in the DOM as a collapsed track so
          the grid keeps three columns for three children, and it holds nothing while it is
          collapsed — a hidden panel has no content to offer.

          In review mode the track is collapsed for a third reason and the same body goes into the
          bottom drawer below (task 24.7, §11.6). It is the same three children either way, so the
          grid never loses a column to a mode change.
        */}
        <aside
          data-testid="inspector"
          data-open={inspectorTrackShown ? 'true' : 'false'}
          aria-label="Inspector"
          aria-hidden={inspectorTrackShown ? undefined : 'true'}
          style={{
            gridColumn: 3,
            gridRow: 1,
            width: inspectorTrackShown ? '100%' : 0,
            minWidth: 0,
            background: token.surface.panel,
            borderLeft: `1px solid ${token.line.default}`,
            display: inspectorTrackShown ? 'flex' : 'none',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {selectedNode && inspectorTrackShown && (
            <>
              <div
                ref={inspectorHeadingRef}
                tabIndex={-1}
                data-testid="inspector-heading"
                style={{ padding: '12px', borderBottom: `1px solid ${token.line.default}` }}
              >
                <SectionHeader title="Inspector" subtitle={selectedNode.data.label} level={3} />
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: '12px' }}>
                {inspectorFields}
              </div>
            </>
          )}
        </aside>
      </div>

      {/*
        §11.6's tablet inspector: the same body, in a bottom `ds/Drawer` instead of a side track
        (task 24.7). The drawer is the placement `ds/Drawer` was given for this page, and its
        clamp — `max-height: calc(100dvh - 2 * --spacing-8)` with one internal scroll region — is
        what keeps a long parameter list from pushing the panel past the viewport (Req 17.3, P34).

        `onClose` clears the SELECTION rather than a local `open` flag. Closing the inspector on a
        tablet means "done reading this node", and if it only flipped a flag the next tap on a
        node would select it and open nothing. It also makes the drawer's Escape and its scrim do
        exactly what the page's own Escape handler already does, so there is one way out and not
        three that differ.

        Mounted unconditionally with `open` as a prop, because `ds/Drawer` renders `null` when it
        is not active and claims the single-overlay slot from an effect — a conditionally mounted
        drawer would claim and release that slot on every selection change.
      */}
      <Drawer
        open={inspectorDrawerOpen}
        onClose={() => setSelectedNodeId(null)}
        placement="bottom"
        title={selectedNode === null ? 'Inspector' : `Inspector · ${selectedNode.data.label}`}
        closeLabel="Close the inspector"
      >
        {inspectorFields}
      </Drawer>

      {/*
        The report, listed: node issues, connection issues and graph-level issues — plus the
        refusals the report cannot contain, because a refused edge was never added to the graph
        the report describes (task 24.4a).
      */}
      <ValidationIssuePanel
        markers={heldMarkers}
        stale={!backendAuthoritative}
        refusals={refusalHistory}
        onFocusNode={focusNode}
        onFocusEdge={focusEdge}
        nodeLabels={nodeLabels}
        collapsed={issuesCollapsed}
        onCollapsedChange={setIssuesCollapsed}
      />

      {/*
        Status strip (Requirement 8.11): validation summary, feed state, save state, training
        state. A live region, so a verdict arriving after a 400 ms debounce is announced rather
        than only appearing. Each cell states what it knows; where a state is genuinely unknown
        it says so instead of showing a passing colour.
      */}
      <div
        role="status"
        aria-live="polite"
        aria-label="Builder status"
        data-testid="status-strip"
        className="text-micro"
        /*
          Requirement 3.1 — monospace DROPPED, and this is the largest single reading win in the
          file, because the declaration was on the CONTAINER: one property set the family for five
          `StatusCell`s, the feed sentence, four counts and the shortcut hint. What it actually
          rendered was the strips words — `validation`, `feed`, `save`, `training`, `realtime`,
          `nodes`, `connections`, `checks`, `registry`, `(unknown)`, `required parameters unset` —
          plus `feed.display`, a whole sentence quoted verbatim from the server under Requirement
          19.8. The strip is a wrapping inline row, not a column: nothing in it is aligned against
          anything, so the family was buying the terminal look Requirement 3 names as the thing to
          stop spending on, and nothing else. Every cell keeps its text, its `title`, its data
          attributes and the live region around it.
        */
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 16px', background: token.surface.raised, borderTop: `1px solid ${token.line.default}`, color: token.content.muted, gap: 12, flexWrap: 'wrap' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <StatusCell
            testId="validation-state"
            label="validation"
            state={summary.state}
            text={summary.headline}
            detail={summary.detail}
            known={
              summary.state === VALIDATION_STATES.VALID ||
              summary.state === VALIDATION_STATES.INVALID
            }
            tone={cellTone(VALIDATION_TONE, summary.state)}
          />
          <StatusCell
            testId="feed-state"
            label="feed"
            state={feed.state}
            text={feed.label}
            detail={feed.detail}
            known={feed.known}
            tone={cellTone(FEED_TONE, feed.state)}
          />
          {/*
            Requirement 19.8's display clause: the age of the last event together with the
            expected interval, on screen as figures. The sentence is the server's `display`
            field **verbatim** — the same convention as `ParameterForm`'s `fix_hint` and
            `NodePreview`'s `detail.message` — because the classifier that decided the state
            is the one that must be quoted. It is text inside the strip's live region, so a
            screen reader receives it and the state is never carried by colour alone. The
            figures behind the sentence ride along as data attributes for the same reason the
            report carries them: a rendered state must be checkable against its numbers.
          */}
          {feed.display ? (
            <span
              data-testid="feed-display"
              data-feed-state={feed.state}
              data-age-seconds={feed.ageSeconds === null ? '' : String(feed.ageSeconds)}
              data-expected-interval-seconds={
                feed.expectedIntervalSeconds === null ? '' : String(feed.expectedIntervalSeconds)
              }
              style={{ color: token.content.muted }}
            >
              {feed.display}
            </span>
          ) : null}
          <StatusCell
            testId="save-state"
            label="save"
            state={saveStatus}
            text={saveState || 'Not saved yet'}
            detail={saveIssues.length ? `${saveIssues.length} refusal(s)` : undefined}
            known={saveStatus !== SAVE_STATES.UNSAVED}
            tone={cellTone(SAVE_TONE, saveStatus)}
          />
          <StatusCell
            testId="training-state"
            label="training"
            state={training.state}
            text={training.label}
            detail={training.detail}
            known={training.known}
            tone={cellTone(TRAINING_TONE, training.state)}
          />
          {/*
            The realtime connection, reported literally (task 8.5, Requirement 23.4).

            A SEPARATE cell from `feed`, deliberately. The feed cell is a measurement of
            market data — 7.4 classifies it and 7.11 reads it from the data-quality endpoint —
            and this one is the state of the push connection. Folding the two would let a
            dropped socket overwrite a true reading about the market with a statement about
            the transport, and would hide a genuinely stale feed behind a healthy socket. Both
            are in the strip's live region, so both are announced.
          */}
          <StatusCell
            testId="realtime-state"
            label="realtime"
            state={realtimeStatus}
            text={REALTIME_LABELS[realtimeStatus] || realtimeStatus}
            detail={realtimeReason || `${realtimeChannels.length} channel(s)`}
            known={realtimeStatus === REALTIME_STATES.CONNECTED}
            tone={cellTone(REALTIME_TONE, realtimeStatus)}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span>{nodes.length} nodes</span>
          <span>{edges.length} connections</span>
          <span data-testid="registry-state">registry {registry.state}</span>
          {/*
            `blocked` rather than `error`: an unset required parameter is a graph the engine will
            refuse to run, which is `statusToken`'s own word for it, and it resolves to the same
            error hue the strip already used here.
          */}
          {blockingParams.length > 0 && (
            <span style={{ color: statusToken('blocked').fg }} data-testid="blocking-count">
              {blockingParams.length} required parameter{blockingParams.length === 1 ? '' : 's'} unset
            </span>
          )}
          <span
            data-testid="validation-requests"
            data-requests={validation.requests}
            data-discarded={validation.discarded}
            style={{ color: token.content.muted }}
          >
            {validation.requests} check{validation.requests === 1 ? '' : 's'}
            {validation.discarded > 0 ? `, ${validation.discarded} superseded` : ''}
          </span>
          <span>Ctrl+S Save</span>
        </div>
      </div>
    </div>
  );
}

function StrategyBuilderWrapper(props) {
  return (
    <ReactFlowProvider>
      <DataPipelineProvider mode="backtest">
        <IndicatorEngineProvider>
          <LogicEngineProvider>
            <StrategyEngineProvider>
              <UndoRedoProvider>
                <ValidationProvider>
                  <StrategyBuilderCanvas {...props} />
                </ValidationProvider>
              </UndoRedoProvider>
            </StrategyEngineProvider>
          </LogicEngineProvider>
        </IndicatorEngineProvider>
      </DataPipelineProvider>
    </ReactFlowProvider>
  );
}

export { StrategyBuilderCanvas, ApiSyncIndicator, DynamicNode, PortChips, PaletteErrorPanel };
export default StrategyBuilderWrapper;
