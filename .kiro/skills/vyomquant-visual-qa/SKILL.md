---
name: vyomquant-visual-qa
description: Browser-based visual and functional verification for VyomQuant frontend changes. Use after changing any page, component or style in algo22-terminal, and whenever asked to audit routes, capture before/after screenshots, check responsive layouts, verify accessibility, or confirm a redesign did not regress behaviour. Covers the existing Playwright setup (layout and a11y projects, dev server on port 1420), the full route inventory and viewport matrix, axe-core accessibility sweeps, keyboard and focus verification, adversarial content testing with long names and extreme numbers, stale and disconnected data states, and the evidence standard required before reporting a route verified. Read before claiming any VyomQuant route is visually or functionally verified.
license: Proprietary — VyomQuant / Aerora Dynamics Private Limited
metadata:
  author: VyomQuant frontend team
  version: 1.0.0
  applies_to: algo22-terminal
---

# VyomQuant Visual QA

**A successful build is not evidence that a UI is correct.** Compilation proves
the code parses. It says nothing about alignment, contrast, overflow, keyboard
access or whether a number is right.

## 0. Evidence standard

Never report a route as verified without naming:

1. **What was run** — exact command.
2. **Where it ran** — URL, viewport, authenticated or not, seeded or empty backend.
3. **What was observed** — the screenshot, the assertion, the axe result.
4. **What was not covered** — unreachable states, and why.

Forbidden: "verified", "all routes pass", "accessibility compliant" or a Core Web
Vitals figure without a measurement. If a check was not run, say it was not run.
Distinguish **completed**, **partially completed** and **unverified**.

## 1. Existing infrastructure — use it, don't rebuild it

| Asset | Location |
| --- | --- |
| Playwright config | `algo22-terminal/playwright.config.ts` |
| E2E specs | `algo22-terminal/tests/e2e` |
| Dev server | `npm run dev` → `http://localhost:1420` (auto-started by `webServer`) |
| Base URL override | `TEST_BASE_URL` |
| Unit/component tests | `npx vitest run` — 223 files, 4,333 tests |
| Lint (incl. jsx-a11y-x) | `npm run lint` |
| Build | `npm run build` |
| Bundle report | `bundle-analysis.html` (rollup-plugin-visualizer) |

Playwright projects:

- **`layout`** — `@layout` tagged, Chromium only. Asserts box geometry via
  `boundingBox()` and `scrollHeight`. CI: `.github/workflows/11-layout.yml`.
- **`a11y`** — `@a11y` tagged, Chromium only, axe-core 4.12.1. CI:
  `.github/workflows/14-a11y.yml`.
- **`chromium` / `firefox` / `webkit`** — everything else; both tags
  `grepInvert`-ed so each tagged sweep has exactly one owner.

```bash
npx playwright test --project=layout
npx playwright test --project=a11y
npx playwright test                 # untagged specs across three engines
```

### The authentication cap — state it every time

Without `A11Y_STORAGE_STATE`, sweeps run against a dev server **with no backend**,
so every `/app/*` route renders its unreachable-backend state. No populated table,
no chart with a series, no form holding values.

**A sweep in that mode has not verified the populated UI.** To lift the cap, point
`TEST_BASE_URL` at a seeded environment and `A11Y_STORAGE_STATE` at a logged-in
session:

```bash
npx playwright codegen --save-storage=./local.storage-state.json
```

A storage state is a **live credential**. Never commit it; `.gitignore` already
carries `*.storage-state.json`.

## 2. Viewport matrix

1440, 1280, 1024, 768, 430, 390, 320. Specs set their own viewport.

At every width check: no horizontal overflow, no overlap, no clipped text or
dialog, charts resized not squashed, tables degrading by declared column priority
(`DROPPED_PRIORITY`), navigation reachable, modals and drawers fully visible and
dismissible, touch targets ≥44px below 768, safe-area insets respected.

## 3. Route sweep

Public `/`, `/download`, `/legal/{terms,privacy,risk,refund}`, `/marketplace`;
auth `/signin`, `/signup`, `/reset-password`, `/2fa`, `/wizard`; app
`/app/{dashboard,live-trading,paper-trading,strategies,builder,backtest,signal-trace,trades,marketplace,exchange,risk,billing,profile,support,notifications}`
plus `/app/strategies/:strategyId` and `/app/signal-trace/:signalId`.

For each: screenshot at the matrix widths, axe scan, keyboard pass, and for every
data surface confirm all four states (loading, empty, error, populated) render.

Capture **before** screenshots prior to changes. A redesign without a before image
cannot be reviewed.

## 4. Accessibility verification

Automated first, then manual — axe catches roughly a third of real issues.

```bash
npx playwright test --project=a11y
npm run lint        # eslint-plugin-jsx-a11y-x
```

Manual passes that automation cannot replace:

- **Keyboard only.** Tab through every interactive element. Focus must be visible
  (`token.focusRing`), order must follow reading order, nothing may be reachable
  but invisible, and no keyboard trap outside an intentional dialog.
- **Dialogs.** `ds/ConfirmDialog` and `ds/Drawer` must trap focus, close on Escape,
  and **restore focus to the trigger**. Verify `overlayRegistry` prevents a second
  simultaneous overlay.
- **Sticky chrome.** Confirm the sidebar, page header and toasts never cover the
  focused element.
- **Headings.** No skipped levels; one `h1` per page.
- **Status without colour.** Every status conveyed by colour must also carry text
  or an icon — check `StatusBadge`, `StrategyStatus`, `ExchangeStatus`, `PnLDisplay`.
- **Live regions.** Connection changes, stale-data flags and submission results
  must announce. A blank loading screen needs `role="status"` and an `sr-only` name.
- **Charts.** Every chart needs a text alternative.
- **Reduced motion.** Set `prefers-reduced-motion: reduce` and confirm transitions
  degrade rather than disappear mid-interaction.

## 5. Adversarial content — break it on purpose

Apply the `break-ui` and `interrupt-ui` skills.

**Content:** 120-character strategy names; long exchange and pair names; very
large notionals (`123,456,789.12345678`); eight-decimal small prices; negative P&L
in every column; zero vs unknown side by side; multi-paragraph exchange error
messages; empty lists; single-row lists; thousands of rows; missing optional
fields; non-ASCII and RTL text.

**Conditions:** throttled network; backend 500s and timeouts; WebSocket
disconnect mid-session, then reconnect; expired session mid-action; failed exchange
connection; interrupted MFA; rapid repeated clicks on every submit (**must not
double-submit**); modal and drawer transitions interrupted by a second trigger;
browser back during a pending request; tab backgrounded for an hour then restored.

Each must produce a comprehensible state. A blank screen, a raw stack trace, an
infinite spinner or a frozen layout is a defect.

## 6. Functional verification

Run real journeys against a **sandbox or paper environment**:

sign-in → dashboard → connect exchange (incl. MFA) → create strategy → edit and
save → run backtest → deploy to paper → pause and resume → inspect signal trace →
filter trade history → review billing → sign out.

**Never place a real live order to test a visual change.** Never substitute a fake
success message for a real operation. If a path cannot be exercised, record it as
unverified and say why.

## 7. Regression and performance

Before reporting done:

```bash
npm run lint        # compare warning count to baseline — no NEW warnings
npx vitest run      # must stay green (4,333 tests; full run ~25 min)
npm run build       # must succeed; prebuild checks token freshness
```

The Vitest suite asserts current UI behaviour, including an importer ratchet on
`ds/Chart`. **A failing test after a redesign is a signal, not an obstacle** —
read the assertion before changing it, and never weaken a test to make a redesign
pass.

Performance, measured not asserted: Chrome DevTools performance trace and Lighthouse
for LCP / INP / CLS (targets ≤2.5 s, ≤200 ms, ≤0.1 at p75); React DevTools profiler
or `react-doctor` for render counts during streaming; `bundle-analysis.html` for
chunk growth. Baseline for comparison: build currently emits a ~801 KB
(≈242 KB gzip) `index` chunk plus a ~416 KB `CartesianChart` chunk, with
route-based code splitting already in place.

Record a baseline **before** changes so any claim of improvement is a delta.

## 8. Reporting format

Per route: viewports checked, screenshots captured, axe result, keyboard result,
states observed, defects found, defects fixed, and what remains unverified.

```
| Route | Design | UX | A11y | Responsive | Tests | Status |
```

Use **complete / partial / unverified** — never "done" for a route whose populated
state was never rendered.

## 9. Checklist

- [ ] Before screenshots captured
- [ ] Every route visited at every matrix width
- [ ] Auth cap stated, or lifted with a seeded session
- [ ] axe sweep run; result recorded per route
- [ ] Keyboard pass done manually, incl. dialog focus restore
- [ ] All four data states observed per surface
- [ ] Adversarial content and interrupted interactions exercised
- [ ] Double-submit confirmed impossible on every mutating action
- [ ] `npm run lint`, `npx vitest run`, `npm run build` all run and reported
- [ ] Performance measured against a recorded baseline
- [ ] Unverified work labelled unverified
