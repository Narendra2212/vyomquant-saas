# UX Route Coverage

Route-by-route implementation and testing status for the UI/UX transformation programme.

**Branch:** `feat/mobile-readonly-pages`, cut from `origin/main` at `706cdea2`
**Already merged:** `feat/mobile-readonly-monitoring` → PR #557 → `main` at `706cdea2`
**Open:** PR #560 (draft)
**Workspace:** `C:\Users\aa\vq-canonical` — worktree of the canonical GitHub repository
**Frontend workspace:** `algo22-terminal` (Vite + React 18 + React Router + Tailwind 4) — verified, not assumed

## 1. How to read the status labels

The brief defines five labels. They are used here strictly, and the bar for
`Complete` is deliberately high: it requires transformation work *and* browser
verification of that work on this branch. A route that already worked before this
programme began and was not touched is **Not started**, not `Complete` — "it already
renders" is not the same claim as "it was transformed".

| Label | Meaning here |
|---|---|
| Complete | Changed on this branch and verified in a browser at the relevant viewports. |
| Implemented, testing incomplete | Changed on this branch; no browser verification yet. |
| Partially complete | Some surfaces changed, others outstanding. |
| Blocked | Cannot proceed; blocker named. |
| Not started | Discovered and inventoried; no transformation work on this branch. |

## 2. Route inventory

All 35 routes below were read directly from `src/App.jsx` (the `<Routes>` block at
lines 971–1074), not inferred from the navigation or the filesystem.

### 2.1 Public

| Path | Component | Status | Notes |
|---|---|---|---|
| `/` | `RootRoute` | Not started | Landing page. |
| `/download` | `DownloadPage` | Not started | Lazy. |
| `/legal` | → `/legal/terms` | Not started | Redirect only. |
| `/legal/privacy` | `LegalPageRoute` | Not started | |
| `/legal/terms` | `LegalPageRoute` | Not started | |
| `/legal/risk` | `LegalPageRoute` | Not started | |
| `/legal/refund` | `LegalPageRoute` | Not started | |
| `/marketplace` | `StrategyMarketplace` | Not started | Public view of the same component as `/app/marketplace`. |
| `/blog` | `BlogHome` | Not started | |
| `/blog/category/:category` | `BlogCategory` | Not started | |
| `/blog/:slug` | `BlogArticle` | Not started | |

### 2.2 Authentication and onboarding

| Path | Component | Guard | Status |
|---|---|---|---|
| `/signin` | `AuthPage mode="signin"` | `GuestGuard` | Not started |
| `/signup` | `AuthPage mode="signup"` | `GuestGuard` | Not started |
| `/reset-password` | `UpdatePasswordPage` | — | Not started |
| `/2fa` | `TwoFA` | — | Not started |
| `/wizard` | `Wizard` | — | Not started |

### 2.3 Admin

| Path | Component | Guard | Status |
|---|---|---|---|
| `/admin/waitlist` | `AdminDashboard` | `AdminGuard` | Not started |
| `/admin/marketplace` | `AdminMarketplaceReview` | `AdminGuard` | Not started |
| `/admin/payouts` | `AdminPayouts` | `AdminGuard` | Not started |

### 2.4 Authenticated application

All sit behind `AuthGuard` → `LoadingProvider` → `AppShell`.

The **Mobile read-only** column records the access tier
`shell/ResponsiveGate` grants below 768px. `READ_ONLY` means the page renders on a
phone with every mutating request refused at the `apiClient` interceptor;
`UNSUPPORTED` means the gate screen renders instead and `children` are absent from
the tree.

| Path | Component | Mobile read-only | Status |
|---|---|---|---|
| `/app` | → `/app/dashboard` | n/a | Not started |
| `/app/dashboard` | `Dashboard` | READ_ONLY | **Partially complete** — header and tier 1 verified against populated data at 10 viewports (34/34 cells); tier 2 panels, tables and charts have no mobile IA and are not assertion-backed. See `DASHBOARD-POPULATED-VISUAL-QA.md`. |
| `/app/live-trading` | `LiveTrading` | READ_ONLY | Partially complete — header done, body not |
| `/app/paper-trading` | `PaperTrading` | READ_ONLY | Partially complete — header done, body not |
| `/app/strategies` | `Strategies` | READ_ONLY | Partially complete — header done, body not |
| `/app/strategies/:strategyId` | `StrategyDetail` | READ_ONLY | Not started — shares no header change |
| `/app/trades` | `TradeHistory` | READ_ONLY | Partially complete — header done, body not |
| `/app/signal-trace` | `SignalTrace` | READ_ONLY | Partially complete — header done, filters moved to body; `<h1>` still truncates |
| `/app/signal-trace/:signalId` | `SignalTrace` | READ_ONLY | Partially complete — shares the header; detail body not reviewed |
| `/app/builder` | `StrategyBuilder` | UNSUPPORTED | Not started |
| `/app/backtest` | `Backtester` | UNSUPPORTED | Not started |
| `/app/backtester` | `Backtester` | UNSUPPORTED | Not started — duplicate path, same component |
| `/app/marketplace` | `StrategyMarketplace` | UNSUPPORTED | Not started |
| `/app/leaderboard` | `Leaderboard` | UNSUPPORTED | Not started |
| `/app/copy-trading` | `CopyTrading` | UNSUPPORTED | Not started |
| `/app/tradingview` | `TradingView` | UNSUPPORTED | Not started |
| `/app/exchange` | `ExchangeManager` | UNSUPPORTED | Not started |
| `/app/risk` | `RiskSettings` | UNSUPPORTED | Not started |
| `/app/billing` | `Billing` | UNSUPPORTED | Not started |
| `/app/profile` | `Profile` | UNSUPPORTED | Not started |
| `/app/2fa` | `TwoFA` | UNSUPPORTED | Not started |
| `/app/support` | `SupportCenter` | UNSUPPORTED | Not started |
| `/app/notifications` | `NotificationCenter` | UNSUPPORTED | Not started |
| `/app/portfolio/*` | → `/app/trades` | n/a | Not started — redirect only |
| `/app/*` | `NotFound variant="app"` | n/a | Not started |

### 2.5 Catch-all

| Path | Component | Status |
|---|---|---|
| `*` | `NotFound` | Not started |

## 3. What "Partially complete" covers on the six read-only routes

The tier exists, refuses writes, and all six now have a correct phone HEADER.
Below the header they still render their desktop composition, which is why none of
them is `Complete`.

1. **`19e2519b` — read-only access tier.** `ACCESS.READ_ONLY` plus
   `READ_ONLY_ROUTES`, reachable only from the branch that previously returned
   `UNSUPPORTED`, so tablet and wider are unchanged by construction. Enforcement is
   `assertMutationAllowed` as the first statement of the `apiClient` request
   interceptor, ahead of the token read. Fails closed on an unknown path and on an
   unmeasurable viewport. 231 shell tests pass.
2. **`7ea024a9` — mobile secondary header row.** Requirement 2.2 amended with a
   40px mobile-only row whose height is reserved unconditionally, so
   `ShellRouteFallback` and the resolved page match by construction. Opt-in
   `secondary` prop; nothing is duplicated into it. 26 PageHeader tests pass.
3. **`a9078d70` — header control group no longer clips.** The trailing `meta`/`actions`
   group was `shrink-0`, so on a phone it left the box rather than adapting. It now
   scrolls below `md`; `md:` restores the previous box byte-for-byte.
4. **`8ed58fe9` — Dashboard phone header.** Subtitle withheld below `md`, the two
   selectors moved to the secondary row, Refresh reduced to its icon, and the
   Emergency Halt disabled with the width named. See §5.2.
5. **`6abdc57e` — the other five routes.** Same treatment on Live Trading, Paper
   Trading, Strategies, Trade History and Signal Trace. Reads relabelled; controls
   that cannot work disabled or withheld with the reason stated once; Signal Trace's
   filters relocated into the page body.

**Still outstanding on all six:** mobile information architecture BELOW the header.
Dense tables, multi-panel grids and chart containers still lay out as they do on a
desktop. The brief asks for mobile IA rather than shrunken desktop layouts, and only
the header has had it.

A caveat on how far that can currently be verified: the tables and charts render
from live reads, and this workspace has no backend, so every screenshot shows the
disconnected state. Panel chrome, headers, empty and error states are therefore
verified; populated table and chart behaviour at phone width is **not**, and should
not be claimed until it is seen with data.

## 4. Branch history

The first six commits were cut from `a31a172e`, while `main` advanced underneath
them to `b443c69b` and then `706cdea2`. None of those upstream commits touched a
file this work changes — they are `Dockerfile`, `backend_app/migrations/*`,
`scripts/*`, Python tests, an SPA-rewrite harness test and the SEO robots work — so
the branch merged cleanly without a rebase. Nothing here has been rebased, per the
standing instruction against unreviewed rebases.

`feat/mobile-readonly-monitoring` was merged into `main` as PR **#557**. The current
branch, `feat/mobile-readonly-pages`, is cut from the resulting `706cdea2` and is
open as draft PR **#560**.

## 5. Verification evidence

Measured with `tests/e2e/overflowDiagnostic.spec.ts` (`@diag`), run under the
`chromium` project. Authenticated routes are reached with the non-JWT probe token
that `AuthGuard` admits because `isDemonstrablyExpiredJwt` cannot prove a non-JWT
expired; it authorises no request and the backend never sees it.

**Before** — header box overflow at 390px against a 284px content column:

| Route | Header overflow |
|---|---|
| `/app/signal-trace` | 344px |
| `/app/trades` | 234px |
| `/app/dashboard` | 139px |
| `/app/strategies` | 65px |
| `/app/paper-trading` | 11px |
| `/app/live-trading` | 0px |

**After** — all nine targets, and still clean after every subsequent change:

| Target | Document overflow | User-scrollable X | Unclipped elements |
|---|---|---|---|
| `/app/dashboard` @ 320px | 0px | 0px | 0 |
| `/app/dashboard` @ 360px | 0px | 0px | 0 |
| `/app/dashboard` @ 390px | 0px | 0px | 0 |
| `/app/dashboard` @ 430px | 0px | 0px | 0 |
| `/app/live-trading` @ 390px | 0px | 0px | 0 |
| `/app/paper-trading` @ 390px | 0px | 0px | 0 |
| `/app/strategies` @ 390px | 0px | 0px | 0 |
| `/app/trades` @ 390px | 0px | 0px | 0 |
| `/app/signal-trace` @ 390px | 0px | 0px | 0 |

The `page-header` box no longer appears in the diagnostic's "overflows its own box"
list at 390px or 430px on any of the six.

**Not yet verified:** that a user can reach the last control by scrolling the header
group. The diagnostic proves the document does not scroll sideways and nothing is
clipped off; it does not assert reachability inside the nested scrollport. The
residual `OVERFLOWS-SELF` entries reported with `client=1` are text-truncation
boxes (`truncate` → `overflow: hidden`), which are intentional and pre-existing.

### 5.2 What the diagnostic could not see

This is the most useful thing learned in this work, and it is a limit of the metric
rather than of the implementation.

**Six defects were found by screenshot. Three were invisible to every numeric
check** — `overflow`, `scrollWidth` and `USER-SCROLLABLE-X` all read zero while the
page was visibly wrong, because none of the three widened the document:

| Defect | Route | Why the metric missed it |
|---|---|---|
| `<h1>` overlapping the environment chips | Dashboard | A collision is not an overflow. Nothing extended past the viewport. |
| `<h1>` squeezed to `C..`, then `S...` | Dashboard, Strategies | A truncated box is inside its bounds by definition. |
| Two `Field`s drawn on top of the environment badge; second select sliced in half | Signal Trace | Vertical clipping inside a fixed-height row. The metric measures width. |

Two of those were introduced by earlier commits in this same series and found only
on the next screenshot pass. The diagnostic remains worth running — it is what
proved the document never scrolls sideways — but it must not be read as "the page
looks right".

### 5.3 Test suites

| Suite | Result |
|---|---|
| `tests/unit/ds`, `shell`, `guards` | 1088 passed (52 files) |
| `guards`, `pages`, signal trace, strategy, live trading | 772 passed (48 files) |
| `tests/unit/pages` + dashboard + liveTrading | 519 passed (38 files) |
| `npm run build` | succeeds |
| `@diag` overflow spec | 9 passed |

Page tests required no changes, because `useViewportAccess` returns `DESKTOP` with
no provider above it — a page mounted outside the shell behaves exactly as before,
which is what `DEFAULT_CONTEXT` exists for.

A full-suite regression has **not** been run.

## 6. Known pre-existing failure

`tests/unit/analyticsPageViews.test.jsx` › "records exactly one page_view per
navigation" fails roughly one run in three in isolation. It renders its own local
`TestApp` with `MemoryRouter` and never imports `src/App.jsx`, so it is not a
regression from this branch and has deliberately not been "fixed" here.

## 7. Environment constraint

Free disk on the host sat between 0.23 and 0.27 GB throughout. Temp is pinned by
in-use files (DISM providers, a `swap.vhdx`), so it is not reclaimable. This
permits unit tests, production builds and targeted Playwright runs, and rules out
full-route screenshot sweeps and repeated full regressions. Work was sequenced
around it rather than reported as passing without being run.
