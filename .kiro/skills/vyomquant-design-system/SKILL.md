---
name: vyomquant-design-system
description: Authoritative design-system rules for the VyomQuant frontend (algo22-terminal). Use whenever writing, reviewing or restyling any React component, page, chart or form in algo22-terminal/src — including picking colours, spacing, typography, radii, shadows, z-index, transitions or breakpoints, adding a new shared component, or deciding between a ds/ primitive and new markup. Enforces the generated token layer (src/styles/tokens.css to src/design/tokens.js), the 31 ds/ primitives and their barrel rules, the alpha() helper instead of hex concatenation, the lazy-import rule for ds/Chart, and the NOT_AVAILABLE marker for absent data. Read this before introducing any hex colour, px value, inline style or new design primitive.
license: Proprietary — VyomQuant / Aerora Dynamics Private Limited
metadata:
  author: VyomQuant frontend team
  version: 1.0.0
  applies_to: algo22-terminal/src
---

# VyomQuant Design System

The design system for `algo22-terminal` already exists, is generated, and is
CI-enforced. Your job is to **use** it, not to invent a parallel one.

## 0. Non-negotiables

1. **Never hand-edit `src/design/tokens.js`.** It is generated. Edit
   `src/styles/tokens.css`, then run `npm run tokens`. `npm run prebuild` runs
   `gen-tokens.mjs --check` and **the build fails if the generated file is stale.**
2. **Never write a raw hex colour** in a component. There are 107 tokens; one of
   them is the colour you want.
3. **Never concatenate alpha onto a token.** `token.status.profit.fg` resolves to
   `var(--color-status-profit)`. `` `${token.status.profit.fg}15` `` produces
   `var(--color-status-profit)15`, which is not a colour, so **the browser drops
   the declaration silently with no error.** Use `alpha()` from `src/design/alpha.js`.
4. **Never import `ds/Chart` from the barrel.** It is the only module importing
   recharts (~350 KB). See §4.
5. **Never invent a value for data you do not have.** Use `NOT_AVAILABLE`. See §6.

## 1. The token layer

Source of truth: `src/styles/tokens.css`. Consumed in JS as
`import { token } from '../design/tokens'`.

Colours are emitted as `var()` references so they follow the active theme
(`[data-theme="light"]` block in `tokens.css`). Everything else is a resolved
literal, because some tokens are **parsed as numbers** in JS — `ResponsiveGate`
reads `token.breakpoint.*` and `PaperTrading` reads `token.space`. Do not change
that split.

### Surfaces, lines, content

| Group | Tokens |
| --- | --- |
| `token.surface` | `canvas`, `panel`, `raised`, `inset`, `overlay` |
| `token.line` | `subtle`, `default`, `strong` |
| `token.content` | `primary`, `secondary`, `muted`, `inverse` |
| `token.brand` | `base`, `hover`, `wash` |

Elevation is expressed by **surface + line**, not by stacking shadows. `canvas`
is the page, `panel` is a card, `raised` is a popover, `overlay` is a modal.

### Semantic status

`token.status.*` each carry `.fg` and `.wash`:

`live`, `connected`, `profit`, `loss`, `error`, `warning`, `guidance`, `neutral`

`.fg` is for text, icons and borders. `.wash` is for the tinted background behind
them. Never use `.fg` as a background.

### Trading environment — the most important tokens in the product

`token.env.*` each carry `.fg` and `.wash`:

| Token | Meaning |
| --- | --- |
| `token.env.live` | Real money, real exchange, real orders |
| `token.env.paper` | Simulated |
| `token.env.backtest` | Historical replay |

These are **deliberately distinct from `token.status.*`**. `status.live` means "a
thing is running"; `env.live` means "this will spend real money". Do not
substitute one for the other. Always render environment through
`ds/TradingEnvironmentBadge`, never a bare coloured dot. See
`vyomquant-trading-safety-ux`.

### Typography

Two families only, loaded in `index.html`:

- `token.font.sans` — Inter
- `token.font.mono` — JetBrains Mono

**Do not add a third font.** Use the `font-mono` utility class rather than the
bare `monospace` keyword; the keyword resolves to the browser default and never
reaches JetBrains Mono.

Scale (`token.text.*`, each with a matching `token.text.lineHeight.*`):

| Token | Size | Use |
| --- | --- | --- |
| `micro` | 0.625rem | Dense table metadata, badge text |
| `small` | 0.6875rem | Secondary labels, timestamps |
| `body` | 0.8125rem | Default body and table cells |
| `title` | 0.875rem | Panel and card titles |
| `section` | 1.125rem | Section headings |
| `page` | 1.5rem | Page title (`ds/PageHeader`) |
| `figure` | 1.75rem | Headline metric figures only |

This is an operational terminal. The base size is intentionally small and the
scale is intentionally compressed. **Do not introduce display-sized headings
inside `/app/*`.** `figure` is the ceiling, and it belongs to numbers.

**All financial values use tabular numerals.** Prices, quantities, P&L,
percentages and any column of numbers must align on the decimal. Use the mono
family or `font-variant-numeric: tabular-nums`.

### Spacing, radius, shadow

- `token.space['1'…'12']` — 0.25rem steps to 3rem. Nothing else.
- `token.radius` — `xs` 2px, `sm` 4px, `md` 6px, `lg` 8px, `xl` 12px, `full`.
  Panels use `lg`/`xl`; controls use `sm`/`md`. Avoid pill-shaped containers for
  data.
- `token.shadow` — `panel`, `raised`, `overlay`. Three only. Shadow communicates
  layer, not decoration.

### Motion

Exactly two durations:

- `token.transition.fast` — `120ms cubic-bezier(0.4, 0, 0.2, 1)`
- `token.transition.base` — `180ms cubic-bezier(0.4, 0, 0.2, 1)`

Rules:
- **Never `transition: all`.** Name the properties.
- Animate `opacity` and `transform` only. Never `width`, `height`, `top` or `left`.
- **Never animate a price or a streaming number.** See
  `vyomquant-live-interface-engineering`.
- Respect `prefers-reduced-motion`.

### Layout, z-index, focus

- `token.breakpoint` — `tablet` 768, `laptop` 1024, `desktop` 1440, `wide` 1920.
  Read through `shell/ResponsiveGate`'s `useViewportAccess`, not by re-parsing.
- `token.zIndex` — `base` 0, `sticky` 10, `dropdown` 100, `drawer` 200,
  `modal` 300, `toast` 400, `devtool` 500. **Never write a literal z-index.**
- `token.focusRing` — 2px width, 2px offset, themed colour. Every interactive
  element needs a visible focus ring. Never `outline: none` without a replacement.

## 2. Use a `ds/` primitive before writing markup

31 primitives live in `src/components/ds/`, exported from `components/ds/index.js`:

**Layout & structure** — `Panel` (+ `MONEY_CONTENT`), `PageHeader`
(+ `PAGE_HEADER_HEIGHT_PX`), `SectionHeader`, `Tabs`, `Accordion`, `Breadcrumb`, `Drawer`

**Data** — `DataTable`, `Metric` (+ `formatFigure`, `METRIC_FORMATS`,
`METRIC_TIERS`), `PnLDisplay`, `RiskIndicator`, `Chart` *(lazy only)*

**Status** — `StatusBadge`, `StrategyStatus`, `ExchangeStatus`,
`TradingEnvironmentBadge`, `Alert`

**Input & action** — `Field`, `FilterBar`, `CommandButton`, `ConfirmDialog`,
`OverflowMenu`, `Tooltip`

**States** — `EmptyState`, `ErrorState`, `LoadingState`, `Skeleton`

Before adding a component, check the barrel. If something close exists, extend it
with a variant rather than forking it.

### Four modules are deliberately NOT in the barrel

| Module | Why |
| --- | --- |
| `devAssert.js` | Internal contract enforcement; primitives import it directly |
| `overlayRegistry.js` | Internal single-overlay rule, shared by `ConfirmDialog` and `Drawer` |
| `ActionControl.jsx` | Reached only through `EmptyState` / `ErrorState` |
| `Spinner` | Named export of `LoadingState.jsx`, for `CommandButton` only |

Do not add them to the barrel to make an import shorter.

## 3. Inline styles are legacy, not the pattern

The codebase contains roughly **1,100 `style={{…}}` sites and ~210 hardcoded hex
values**. That is migration debt, not precedent. Heaviest concentrations:
`components/SupportCenter.jsx`, `pages/StrategyDetail.jsx`,
`components/NotificationCenter.jsx`, `pages/ExchangeManager.jsx`,
`pages/StrategyMarketplace.jsx`, `components/common/primitives.jsx`.

When you touch a file:

1. Prefer a Tailwind utility backed by a token (`bg-surface-canvas`,
   `text-content-muted`).
2. If no utility exists, use an inline style **referencing a token**
   (`style={{ color: token.content.muted }}`).
3. If you need translucency, `alpha(token.x.y, 7)`.
4. Only a hardcoded hex is forbidden outright.

Do not launch a repo-wide style migration as a side effect of an unrelated change.
Reduce debt in files you are already editing.

## 4. `ds/Chart` — the lazy-import rule

`ds/Chart` is the only module in `src/` importing recharts. Three pages chart:
Dashboard, Backtester, and the portfolio view. Strategies, Trade History and
Signal Trace do not, and **must not pay for it**.

A barrel re-export would defeat this: a static import anywhere in the entry graph
pulls the chunk in regardless of whether any binding is used, and bundlers cannot
tree-shake it away.

```js
const Chart = lazy(() => import('../components/ds/Chart'));
// render inside <Panel> + <Suspense fallback={<LoadingState kind="skeleton-chart" />}>
```

`Chart.jsx` carries a default export for exactly this reason. Its test holds an
importer ratchet — **adding a static import will fail that test.** That is the
guard working, not a broken test.

## 5. Loading, empty and error states are mandatory

Every data surface needs all four states: loading, empty, error, populated.

- **Loading** — `LoadingState` with the `kind` matching the final content
  (`skeleton-table`, `skeleton-chart`, `page`). `SKELETON_GEOMETRY` holds the
  dimensions. The skeleton must occupy the **same height** as the real content.
  Never stack a real `PageHeader` and a `page` skeleton: `PageSkeleton` renders
  its own 64px header block, so doing both shifts content down 64px when the
  chunk resolves.
- **Empty** — `EmptyState`. `REQUIRED_EMPTY_FIELDS` is enforced; an empty state
  must say what is absent and offer a next action.
- **Error** — `ErrorState`, with copy from `design/errorCopy.js` and
  `design/apiErrors.js`. Never print a raw exception. Say what happened and what
  the user can do.

## 6. Absent data: `NOT_AVAILABLE`

`NOT_AVAILABLE` is `'—'`, re-exported from `Metric` (both `DataTable` and
`Metric` define it; the barrel exports it once from `Metric`).

Use it, plus `NotAvailableMarker` / `NotAvailable`, whenever a value is genuinely
unknown. **Never substitute `0`, `--`, `N/A`, an empty string or a guess for a
missing financial value.** A zero P&L and an unknown P&L are different facts and
must look different.

## 7. Responsive behaviour

Targets: 1440, 1280, 1024, 768, 430, 390, 320.

`DataTable` already implements responsive column priority via `DROPPED_PRIORITY`
and density via `DENSITIES`. Declare column priority rather than hiding the table
or letting it scroll horizontally off-screen.

The shell is gated by `shell/ResponsiveGate` (`SIDEBAR_WIDTH_PX`,
`useViewportAccess`). Navigation comes from the single table in
`shell/navigation.js` (`NAV_ENTRIES`, `routeTitle`). **Never hardcode a second
route list** — a stale copy silently redirects users to the dashboard.

## 8. Accessibility baseline

`eslint-plugin-jsx-a11y-x` lints and `axe-core` 4.12.1 runs in the `@a11y`
Playwright project. Target WCAG 2.2 AA.

- Semantic HTML first; ARIA only to fill a real gap.
- Heading order must not skip levels.
- Every input needs a programmatically associated label — use `ds/Field`.
- Dialogs trap focus and restore it on close — use `ds/ConfirmDialog` / `ds/Drawer`,
  which coordinate through `overlayRegistry`.
- Status must never be colour-only. Pair colour with text or an icon;
  `StatusBadge` and `StrategyStatus` already do.
- A blank loading screen announces nothing: give it `role="status"` and an
  `sr-only` name.
- Touch targets ≥44px at mobile widths.

## 9. Checklist before you finish

- [ ] No new hex colour, literal z-index, or raw px outside the scale
- [ ] No hex digits concatenated onto a `var()` token — `alpha()` used instead
- [ ] `tokens.js` regenerated if `tokens.css` changed (`npm run tokens`)
- [ ] A `ds/` primitive reused rather than re-implemented
- [ ] `ds/Chart` still lazy-imported
- [ ] Loading / empty / error states all present
- [ ] Missing values render `NOT_AVAILABLE`, never a fabricated number
- [ ] Only `opacity`/`transform` animated, with a named property and a token duration
- [ ] Focus visible on every interactive element
- [ ] `npm run lint` clean of **new** warnings and `npx vitest run` still green
