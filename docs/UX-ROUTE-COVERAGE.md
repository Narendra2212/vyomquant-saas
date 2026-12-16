# UX Route Coverage

Route-by-route implementation and testing status for the UI/UX transformation programme.

**Branch:** `feat/mobile-readonly-monitoring`
**Base:** `origin/main` at `a31a172e` (main has since advanced to `b443c69b`; see §4)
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
| `/app/dashboard` | `Dashboard` | READ_ONLY | Partially complete |
| `/app/live-trading` | `LiveTrading` | READ_ONLY | Partially complete |
| `/app/paper-trading` | `PaperTrading` | READ_ONLY | Partially complete |
| `/app/strategies` | `Strategies` | READ_ONLY | Partially complete |
| `/app/strategies/:strategyId` | `StrategyDetail` | READ_ONLY | Not started |
| `/app/trades` | `TradeHistory` | READ_ONLY | Partially complete |
| `/app/signal-trace` | `SignalTrace` | READ_ONLY | Partially complete |
| `/app/signal-trace/:signalId` | `SignalTrace` | READ_ONLY | Not started |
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

Three things landed on this branch, and none of them is a visual redesign of the
six pages. The pages still render their desktop composition on a phone; what changed
is that the tier exists, refuses writes, and no longer clips its header.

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
3. **`a9078d70` — header control group no longer clips.** See §5.

**Still outstanding on all six:** a genuine mobile presentation. The brief asks for
mobile information architecture rather than shrunken desktop layouts, and these six
pages have not had it. Dense tables, multi-panel compositions and chart containers
still lay out as they do on a desktop.

## 4. Base divergence

This branch was cut from `a31a172e`. `origin/main` has since advanced seven commits
to `b443c69b`. Those seven touch `Dockerfile`, `backend_app/migrations/*`,
`scripts/*`, Python tests and one SPA-rewrite harness test — **no overlap** with the
nine frontend files this branch changes, so it merges cleanly. The branch has not
been rebased, per the standing instruction against unreviewed rebases.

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

**After** — all nine targets, 9 passed in 54.1s:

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

Test suites on this branch:

| Suite | Result |
|---|---|
| `tests/unit/shell` | 231 passed (9 files) |
| `tests/unit/ds/PageHeader.test.jsx` | 26 passed |
| `tests/unit/guards` | 251 passed (16 files) |
| `npm run build` | succeeds, 44.68s |
| `@diag` overflow spec | 9 passed |

A full-suite regression has **not** been run on this branch.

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
