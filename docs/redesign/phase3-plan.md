# Phase 3 plan: Strategy Builder and app shell

The evidence is in `inventory/builder.md` (B1–B8) and `inventory/app-shell.md` (S1–S6), with screenshots in `phase3/inventory-shots/`. Nothing here is built yet. **This plan needs approval, and the questions at the end need answers, before any code.**

## Scope

**In:**
- the builder page (`pages/StrategyBuilder.jsx`, `components/builder/*`);
- the shell: Sidebar, TopBar, AccountMenu, `navigation.js`, and a shared page-header component.

**Out:**
- page bodies (Phase 4);
- the backend and the API;
- the graph model (`canonicalGraph.js`);
- registry fail-closed behaviour;
- `graphValidation.js` rules;
- review mode's behaviour (only its look follows the shared chrome);
- every confirmation dialog and MFA step.

**Rules:**
- No rule, validation message or registry text is reworded. The builder shows the backend's words; Phase 3 changes where and how they appear, not what they say.
- No new dependency. React Flow's `<Controls />` and attribution are restyled with CSS on their documented class names; the attribution stays.

## Proposed changes, in PRs

### PR 3a: palette density and named ports (B1, B2, B3)

- **Compact palette rows.**
  - Each block becomes one row: name, `block_id`, and a one-line port summary such as `in 1 · out 5`.
  - The full description and the named port list open in place (a disclosure on the row) and also appear in a details panel on hover or focus.
  - Target: about 10–12 blocks visible at 1440×900 instead of 2.
  - Search, categories, counts and "My indicators" stay as they are.
- **Port names visible.**
  - Chips read `close · PRICE_SERIES` instead of `out PRICE_SERIES`, in the palette and the inspector.
  - On the canvas, each handle gets a small name label beside it on blocks with two or more ports on that side; a single port stays unlabelled.
  - Names come from the registry (`port.port`), so nothing is invented.
- **Keyboard path to add a block.**
  - Each palette row becomes a focusable button. Enter adds the block at the centre of the visible canvas, through the same code path a drop uses (`handleDrop`'s insertion), with the same review-mode refusal.
  - Drag stays.
  - This is an addition to the interaction model, so it is question Q3.

### PR 3b: canvas chrome and first drop (B4, B5, B8)

- **Controls and attribution.**
  - React Flow's controls are restyled to tokens: surface panel, line border, content icons, both themes.
  - The attribution becomes a token-coloured, low-contrast but legible label. It is kept, not hidden.
- **One set of zoom controls.**
  - Remove the duplicate zoom in, zoom out and fit view from the toolbar, keeping React Flow's on-canvas set, which is where canvas tools are expected; or the reverse.
  - Proposal: keep the canvas set, and keep Undo/Redo and the panel toggles in the toolbar.
  - Q4 asks before anything is removed.
- **First drop.**
  - Cap the zoom of React Flow's initial fit (`fitViewOptions.maxZoom: 1`) so a first block lands at natural size.
  - Verified first with a real drag, as the inventory says it is not yet.
- **Lane labels.**
  - Shorten to the number plus name with an `aria-label` carrying the full text, or let the strip scroll, so "1 · MARKET D…" stops truncating at 1280.

### PR 3c: validation that says where, and jumps (B6)

- **One summary, not two banners.**
  - The two full-width banners become one compact summary line that does not push the canvas down: "5 errors · 1 warning — show". It opens the issue panel.
  - "Validation unavailable" folds into the same line as its provenance note.
  - The text of each message is unchanged.
- **Issue rows name the node.** Each row reads `Bollinger Bands (bollinger_bands): Node has no incoming connections`, using the `node_id` the report carries and that node's label on the canvas.
- **Jump moves the view.**
  - `focusNode` also centres the canvas on the node (`setCenter` with the current zoom), and moves focus to the inspector heading.
  - Today it only selects.
- **The panel stays collapsed by default.** Its header is reachable from the summary line and from the status strip's check count.

### PR 3d: an obvious next step on an empty canvas (B7)

- The empty canvas shows two actions instead of a monospace hint:
  1. **Add a data block:** focuses the palette's Market data section; it is the keyboard path from 3a.
  2. **Start from a template:** links to `/app/strategies?templates=1`, the F1 quick start.
- The existing sentence about the DATA block stays, word for word, under the actions.
- Review mode keeps its own empty text.

### PR 3e: shell (S1–S5)

- **Navigation:** Copy Trading, Leaderboard and TradingView alerts get entries (Q1 decides where).
- **Shared `PageHeader`** in `components/ds/`:
  - title, optional mode chip (LIVE, PAPER, BACKTEST via the existing environment tokens), subtitle, actions on the right, an optional secondary row;
  - one font: Paper Trading's monospace title becomes the shared sans.
  - In this PR it is applied to the shell-level pages only: Dashboard, Strategies, Backtester, Paper Trading, Live Trading, Risk, Marketplace, Billing, Profile, Notifications.
  - Each page keeps its own words and actions. Bodies wait for Phase 4.
- **The "live" word on Paper Trading:** "LIVE UPDATES DISCONNECTED" becomes "PRICE STREAM DISCONNECTED". This is a wording change on an app page, so it is Q5.
- **Document scroll on Profile and Live Trading:**
  - Find what escapes `<main>` and fix it at source.
  - This also fixes the pre-existing CI a11y failure on `/app/live-trading`, so the sweep can reach the landing tests again.
- **Icon rail:** check that every icon at 768–1023 has a visible tooltip and an accessible name; add what is missing.

## Tests whose wording or structure would change

Each is shown to you, with its replacement, before it is edited.
- `strategyBuilder.palette.test.jsx` asserts chip text contains the type (`PRICE_SERIES`). It still passes with `close · PRICE_SERIES`, but any test counting block height or reading the description inside the block will need its replacement shown.
- `strategyBuilder.reviewMode.test.jsx` reads `react-flow__controls`. The class stays; only styling changes.
- `navigation.test.js`, `sidebar.test.jsx` and `responsiveGate.test.jsx` pin the nav table. Adding entries changes the counts there.
- The three-column layout spec (`strategyBuilderLayout.spec.ts`) must keep passing unchanged. The collapsed issue summary is designed so the toolbar and builder shell still tile the column.

## Verification per PR

Same list as every phase:
- build, lint (no new warnings), vitest, Playwright layout and a11y;
- screenshots at 1440/1280/1024/768 in both themes (below 768 is the gate), reduced motion on and off;
- overflow;
- axe;
- a reviewer agent.

The builder screenshots use the real registry as in the inventory. `/app/*` stays **unverified against a real backend** until the seeded test account exists (save, backtest, deploy, backend verdicts).

## Open questions (blocking)

- **Q1. Navigation for Copy Trading, Leaderboard and TradingView alerts.** Proposal:
  - Leaderboard and Copy Trading under "Practise & Discover", after Marketplace;
  - TradingView alerts under "Build & Test", after Backtester.
  - Or keep them reachable only from their parent pages?
- **Q2. The 768px gate.** Phase 4 asks for readable tables on mobile, but every `/app` page is blocked below 768px. Keep the gate, so Phase 4 mobile work is moot, or plan to lift it for some read-only pages (Dashboard, Trade History, Notifications) in Phase 4?
- **Q3. Keyboard "add block".** Adding a block with Enter is new behaviour (drag is the only way today). OK to add?
- **Q4. Duplicate zoom controls.** Keep the on-canvas set and remove the toolbar's zoom in, zoom out and fit view?
- **Q5. Paper Trading chip wording.** "LIVE UPDATES DISCONNECTED" → "PRICE STREAM DISCONNECTED"?
- **Q6. Order.** Proposed: 3e's scroll fix first, since it unblocks CI for every PR; then 3a, 3c, 3b, 3d; then the rest of 3e.
