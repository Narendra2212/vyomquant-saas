# Inventory: Strategy Builder (`/app/builder`)

Written before any Phase 3 change, as the inventory rule requires. Everything here was measured on a local dev build on 2026-12-17.

**How it was captured:**
- **Registry:** the real backend registry, generated from `backend_app/backend/strategy_dag/registry.py` (`get_registry().to_dict()`, version `r_1efaf1e7`). It has 174 blocks: DATA 3, INDICATOR 105, MATH 18, LOGIC 21, FEATURE_ENGINEERING 15, ML_DL 3, ACTION 9. ML_DL shows 3 of 8 because torch was not installed in the capture environment; production may list more.
- **Timeframes:** mocked (`1m … 1d`).
- **Every other API:** refused. That is why "Network Error" and "Validation unavailable" appear in the screenshots.
- **Sign-in:** the opaque-token admission `strategyBuilderLayout.spec.ts` documents.
- **CSP:** bypassed in the throwaway capture context only. The app's CSP was not changed.

Screenshots are in `phase3/inventory-shots/`.

## Regions, top to bottom

| Region | What it holds | States seen | Pinned by tests |
|---|---|---|---|
| Header row | Back, strategy name field, "Not saved yet" and version chips | unsaved | `builder-save-chip`, `builder-version-chip` |
| Toolbar | Undo, redo, zoom out, zoom in, fit view, two panel toggles, Save, Backtest this version, Deploy. Below it, one refusal sentence per disabled action ("This canvas is empty. Add at least one block before saving", "Save this strategy before backtesting", "Save this strategy before deploying"). | empty, errors | `builder-header-actions`, `builder-action-refusals`, LAYOUT-02 note in `strategyBuilderLayout.spec.ts` |
| Validation banners | Full-width banners above the canvas: "5 errors: Node has no incoming connections (local check — …)" and "Validation unavailable … Network Error …". They appear as soon as the graph has an issue and push the whole builder down by about 120px. | errors, backend unreachable | `validationSurfaces.test.jsx` |
| Palette (left, 240px) | Search; "174 blocks"; "My indicators" (custom); then 7 categories, each collapsible with a count. Each block shows its name, `block_id`, the full description, then **one chip per port showing only `in/out TYPE`**. The port *name* is only in the chip's `title` (hover). | ready, error, empty search | `strategyBuilder.palette.test.jsx`, `palette.antifallback.test.jsx`, `palette.categories.test.jsx`, `strategyBuilder.stageGrammar.test.jsx` |
| Stage lane strip | 5 lanes: 1 Market data, 2 Transform, 3 Logic, 4 Model (dashed), 5 Action. A header only; nodes are not placed in lanes. | — | `stage-lane-strip` |
| Canvas | React Flow on a dotted background. Empty state: "Drag a block from the palette to start. A strategy needs a DATA block — its symbol and timeframe are the market this strategy trades." (monospace, centred). | empty, populated | `canvas`, three-column layout spec |
| Canvas controls | React Flow `<Controls />` (zoom in, out, fit, lock) at the bottom left; the "React Flow" attribution at the bottom right; a MiniMap above 15 nodes. | — | `strategyBuilder.reviewMode.test.jsx` (`react-flow__controls`) |
| Node card | `NodeCard` (moved out in PR #580): stage band strip, name, `block_id`, error/warning count and first message, and one handle per port. | ok, error, warning, selected | builder suites, `nodeRenderCounts` |
| Inspector (right) | Block id, category, port chips (type only), the issue count, then the parameter form (required badges, defaults, ranges, "Required · not set" messages), then Preview. | selected | `inspector` |
| Issue panel | `ValidationIssuePanel`, **collapsed by default**, between the canvas and the status strip. Its rows call `focusNode`, which selects the node and opens the inspector. | collapsed | `validation-issues*` |
| Status strip | validation, feed, save, training, realtime; then node and connection counts, registry state, unset required parameters, checks, "Ctrl+S Save". A live region. | — | `status-strip` and children |

## Measurements

| | 1440×900 | 1280×800 | 1024×768 | 768×1024 | 390×844 |
|---|---|---|---|---|---|
| Palette blocks visible at once (of 174) | 2 | 2 | 1 | 0 (palette is a drawer) | — |
| Palette block height, median / max | 156 / 372 px | 156 / 372 | 156 / 372 | — | — |
| Palette blocks reachable by keyboard | 0 | 0 | 0 | 0 | — |
| Port handles with any visible name | 0 of 23 | 0 of 23 | 0 of 23 | — | — |
| Canvas controls background, dark theme | `rgb(254,254,254)` | same | same | — | — |
| Attribution background | `rgba(255,255,255,.5)` | same | same | — | — |
| Zoom after dropping 5 blocks, before Fit | `scale(2)` | — | — | — | — |
| Horizontal overflow | 0 | 0 | 0 | 0 | — |

Below 768px every `/app` route, the builder included, is replaced by `ResponsiveGate`: "This screen is too narrow for the terminal … Minimum width 768px".

## Findings (evidence for the plan)

- **B1: the palette shows 1–2 blocks at a time.** Each block prints its full description and one chip per port. `pivot_camarilla` has 9 outputs, so its card is 372px.
- **B2: ports are anonymous everywhere.**
  - Palette and inspector chips read `out PRICE_SERIES` four times for OHLCV (open, high, low, close), and five unnamed outputs for Bollinger Bands.
  - Canvas handles are bare dots: Buy (market) has 4 inputs (`signal` plus 3 `SCALAR_SERIES`) and nothing says which is which.
  - The names exist (`data-port-name`, `title`); they are just not shown.
- **B3: the palette can only be used by mouse drag.** Blocks are `<div draggable>` with no `tabIndex`, no role and no keyboard alternative. A keyboard or screen-reader user cannot add a block at all.
- **B4: canvas chrome.**
  - React Flow's controls and the attribution are near-white on the dark canvas.
  - The toolbar duplicates zoom in, zoom out and fit view (the source comments admit this).
- **B5: the first drop zooms to 2×.** React Flow's one-time initial `fitView` runs when the first node is measured, so a single block fills the canvas and later drops land off-screen until Fit is pressed. Seen with scripted drops; it needs one manual check with a real drag before it is fixed.
- **B6: validation says *what* but not *where*.**
  - The banner collapses five issues into one headline ("5 errors: Node has no incoming connections") with no node names.
  - The list that does name nodes is collapsed below the canvas.
  - Its "jump" selects the node but does not move the viewport, so an off-screen node stays off-screen.
  - The banners push the canvas down by about 120px whenever the graph has an issue, which mid-edit is most of the time.
- **B7: the empty canvas has one way forward, and it is a drag.** The strategy templates (F1) exist at `/app/strategies?templates=1`, but the empty canvas does not mention them. The hint is in small monospace text.
- **B8: lane labels truncate** at 1280 and at 1440 with the inspector open ("1 · MARKET D…").

What was **not** seen:
- the builder with a real backend (save, backtest, deploy, backend validation verdicts);
- review mode;
- the training panel;
- more than 5 nodes;
- touch input;
- browsers other than Chromium.
