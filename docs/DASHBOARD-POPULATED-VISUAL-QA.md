# Dashboard Populated-State Visual QA

Evidence for the Dashboard release gate. Every number here came from a run recorded
in the commit it is attributed to; nothing is estimated.

**Suite:** `algo22-terminal/tests/e2e/dashboardPopulated.spec.ts`
**Fixtures:** `algo22-terminal/tests/e2e/fixtures/dashboardFixtures.ts`
**Branch:** `feat/dashboard-populated-qa` — PR #567

## 1. Why this suite had to exist

Every Dashboard screenshot taken before it showed the **disconnected state**, because
this workspace has no backend. That verifies panel chrome, headers, empty and error
states, and proves nothing at all about a populated interface.

The distinction is not academic. An unpopulated metric cell renders `—`, which fits
any width. The three defects in §4 were all invisible until real figures were in the
boxes, and two of them had been on screen, unnoticed, for the whole of this work.

## 2. The blocker, and why it was not the CSP

The first version of this suite reported its fixture as served while the page
rendered "No connection to VyomQuant".

Under `npm run dev` the app addresses the API at a localhost port, because dev is not
https and so has no served origin to take — `src/config.js` says as much, and notes
there is no vite proxy. The page's own CSP then refuses the call:

```
Connecting to 'http://localhost:8000/api/...' violates the following Content
Security Policy directive: "connect-src 'self' https://*.vyomquant.com"
```

**CSP is enforced in the renderer before the request is issued, and `page.route`
intercepts at the network stack.** A request that was never sent cannot be mocked.

The fix was configuration, not a policy change: `playwright.config.ts` sets
`VITE_API_URL: '/'` for the dev server, which `config.js` already honours, making
every call same-origin and relative — which `'self'` covers.

**No part of the CSP was relaxed.** The policy is a real security control and the
origin-first design behind it is correct: one bundle is served from three hosts, so
any baked host is wrong for two of them. Widening the policy would have fixed a
symptom and left the design wrong.

## 3. Scenarios and viewports

Ten scenarios × selected viewports = **34 cells**.

| Scenario | What it probes |
|---|---|
| `freshAccount` | New user. Zeros here are REAL zeros, not stand-ins. |
| `livePositive` | Populated live account, profitable day. All ten viewports. |
| `liveNegative` | Losing day. Negative figures must stay legible and labelled. |
| `paperTrading` | Paper ledger — must never be mistakable for live. |
| `positionsUnreadable` | The dangerous one. See §5. |
| `missingOptionalFields` | Optional fields absent entirely rather than null. |
| `extremeValues` | Very large and very small magnitudes together. |
| `longNames` | Long strategy and asset names, the classic row-widener. |
| `manyPositions` | 12 positions — the table that has to survive a phone. |
| `exchangeDisconnected` | Venue dropped, account figures still last-known. |

Viewports: **320, 360, 390, 430, 767, 768, 820, 1024, 1280, 1440**. The pairs either
side of 767/768 exist because that is the read-only tier boundary, and 820 because it
is the first width at which the header controls fit on one line.

## 4. Defects found, all by looking at screenshots

None of these widened the document. `scrollWidth`, document overflow and
`USER-SCROLLABLE-X` all read **zero** while the page was visibly wrong.

### 4.1 Money drawn over money

At 390px with `grid-cols-2` giving 117px cells:

| Figure | Box | Content | Over by |
|---|---|---|---|
| Portfolio value `128,450.75 USDT` | 117px | 202px | **85px** |
| Total P&L `19,265.05 USDT` | 117px | 185px | 68px |
| Today's P&L `1,284.50 USDT` | 117px | 168px | 51px |

Fixed in two steps: tier 1 goes single-column below `sm`, and tier-1 figures take one
step down the type scale on phones. At 320px the grid change alone left 22px, which
the type step closed.

### 4.2 The extreme-value overflow

`extremeValues @ 768px` failed by 14px. A 17-character figure measures 320px at
`--text-figure`; the tablet cell is 306px. A 10-character figure measures 202px in
that same cell.

Both are tier 1 at the same viewport, so **no breakpoint can separate them** — the
difference is the value, and a media query cannot see how many digits arrived. See
`DASHBOARD-RESPONSIVE-IMPLEMENTATION.md` §2 for the fix.

### 4.3 A badge drawn over a control

At exactly 768px the LIVE badge was painted on top of the environment chip group:

```
767px  clean    (selectors in the secondary row)
768px  HEADER-HIT  LIVE <-> Environment,  LIVE <-> Live
820px  clean
```

A 52px band: the rail leaves ~712px of content at 768px and ~764px at 820px, and that
difference is what two chip groups need.

**This had been on screen since the first populated capture.** The probe compared
overlaps against the `<h1>` only, the title was always fine, and so every run
reported it clean. It is the clearest case in this work of a measurement looking past
a defect it was supposed to catch.

## 5. The contract hazards, honoured in the fixtures

A fixture that gets these wrong proves the UI handles a case the server never sends.

| Field | Fixture behaviour |
|---|---|
| `current_drawdown_pct` | Present but **deprecated** — carries `today_return_pct`. Read by nothing; `pageFields.js` keeps it in a `DEPRECATED_PATHS` denylist. |
| `current_drawdown_pct_v2` | `null` when unmeasurable, **never `0.0`**. |
| `open_positions_count` | `null` when unreadable, **never `0`** — a count of zero is the safest-looking reading a broken read can publish. `risk_score` is `null` alongside it. |
| `positions: []` | Ambiguous on its own. `degraded` is what separates "no positions" from "positions unknown", which is the whole point of `positionsUnreadable`. |

The fixtures are mocks, served only by `page.route`, labelled as mocks inside the
payload. No exchange is contacted and no order is submitted.

## 6. Test-runner execution model

The suite ran `mode: 'serial'`, and the run that found §4.2 reported
**"1 failed, 7 did not run"** — eight cells had no result, so the matrix hid as much
as it showed. It is now `mode: 'parallel'`: each test builds its own fixture object,
installs its own route handler and gets its own page, so there is no shared mutable
state to serialise for.

Three assertions exist specifically to stop this suite reporting a false pass, each
added after an earlier version did exactly that:

| Assertion | The false pass it prevents |
|---|---|
| `populated` | The suite passed while rendering the disconnected state. A 64px header, no overlap and no scroll are all true of an error page. |
| `metricCount > 0` | A selector that matched nothing reported "0 collisions" on a visibly broken page. |
| `headerHits == []` | §4.3 — overlaps outside the `<h1>` were logged but unasserted. |

## 7. Final result

**34 of 34 cells pass.**

Per cell, at every viewport listed in §3: document overflow `0`, user-scrollable-X
`0`, metric collisions `0`, header overlaps `0`, primary header height `64px`.

| Scenario | Viewports | Result |
|---|---|---|
| `livePositive` | 320, 360, 390, 430, 767, 768, 820, 1024, 1280, 1440 | 10/10 pass |
| `liveNegative` | 390, 768, 1280 | 3/3 pass |
| `freshAccount` | 390, 768, 1280 | 3/3 pass |
| `positionsUnreadable` | 390, 768, 1280 | 3/3 pass |
| `manyPositions` | 390, 768, 1280 | 3/3 pass |
| `longNames` | 390, 768, 1280 | 3/3 pass |
| `extremeValues` | 390, 768, 1280 | 3/3 pass |
| `missingOptionalFields` | 390, 1280 | 2/2 pass |
| `exchangeDisconnected` | 390, 1280 | 2/2 pass |
| `paperTrading` | 390, 1280 | 2/2 pass |

Supporting suites: **1088 unit tests pass across 52 files** (`tests/unit/ds`,
`tests/unit/guards`, `tests/unit/shell`). Production build succeeds.

## 8. Limitations — read before trusting this

1. **Only tier 1 is covered by the collision probe.** It asserts on
   `[data-metric-tier]` elements and on header leaves. Panels, tables, charts and the
   equity curve are in the screenshots but are not assertion-backed.
2. **Chart dimensions are not asserted.** The equity curve renders from fixture data
   and was inspected visually; no test fails if it collapses.
3. **Keyboard interaction and axe-core are not in this suite.** The repository's
   `14 Accessibility` workflow covers fifteen shell routes in CI, but not these
   populated states.
4. **Landscape orientation is not covered.** Only widths were varied.
5. **The fixtures are a model of the contract, not the contract.** They were written
   from `src/api/modules/dashboard.js` typedefs. If the server's shape drifts, these
   pass while production breaks — a contract test against the real API would close
   that and does not exist.
