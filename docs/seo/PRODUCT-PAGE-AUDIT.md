# SEO-04 — product page audit

**Purpose:** decide which of the proposed commercial pages describe something that actually
exists, and what has to change before any of them can be served at all.

**Audited:** 2026-12-17, against `origin/main`.

**Nothing in this document is a page.** No routes were added and no copy was written. The
brief asks for pages built only on confirmed functionality, so confirming comes first.

---

## 1. The finding that gates everything else

**The proposed pages cannot be routed as currently designed.** `spa-rewrite-v2.js` resolves
prerendered routes from an **enumerated map**, and the budget does not hold eleven more
entries.

Measured, not estimated:

```
spa-rewrite-v2.js            9,645 bytes      595 free of 10,240

enumerating all 11 pages       641 bytes  ->  DOES NOT FIT, over by 46
  admits only the first 9, then silently stops
```

Per-entry cost, because each map row carries the path twice:

| Entry | Bytes |
| --- | --- |
| `'/features/automated-trading': '/features/automated-trading/index.html',` | 75 |
| `'/features/strategy-builder': '/features/strategy-builder/index.html',` | 73 |
| `'/features/risk-management': '/features/risk-management/index.html',` | 71 |
| `'/integrations/tradingview': '/integrations/tradingview/index.html',` | 71 |
| `'/about': '/about/index.html',` | 33 |

**This is the same defect the blog routing already hit**, in this same file: enumeration
there admitted exactly one article against 324 bytes of headroom, and was replaced with a
computed rule. The fix is the same.

```
computed prefix rule           343 bytes  ->  FITS, 252 left
  admits any number of /features/* and /integrations/* pages
```

```js
// ES5.1 — cloudfront-js-2.0 allows regex literals but not const, let or arrows.
if (/^\/(features|integrations)\/[a-z0-9-]+$/.test(uri)) {
  return uri + '/index.html';
}
```

The four flat pages still need map entries (`/pricing` 37, `/security` 39, `/about` 33,
`/methodology` 45 = **154 bytes**), leaving **98 bytes free**. Tight but sufficient — and
most of the 343 is the explanatory comment, which can be shortened if a later change needs
the room.

**Consequence: the routing change is a prerequisite, and it ships last.** Per the release
rules, a CloudFront mapping is published only after its document exists as a verified
non-empty S3 object. So the order for every page is:

1. React route + content + metadata in `canonical.js`
2. `npm run prerender` produces `dist/<path>/index.html`
3. deploy to S3, **verify the object is present and non-empty**
4. only then publish the CloudFront rule

Adding a path to `canonical.js` alone would put it in the sitemap and advertise a URL that
CloudFront still sends to the SPA shell.

## 2. Capability verdicts

Evidence is code that is mounted and reachable, not merely present.

| Proposed page | Verdict | Evidence |
| --- | --- | --- |
| `/features/strategy-builder` | **Real** | `pages/StrategyBuilder.jsx`, `lib/blockRegistry.js`, reactflow canvas; backend `dag_engine.py`, `strategy_compiler` (17 files) |
| `/features/backtesting` | **Real** | `pages/Backtester.jsx`; `vectorbt` in 15 files; 70 backend files reference backtest |
| `/features/paper-trading` | **Real** | 59 frontend / 87 backend files; `paper_trading.router` mounted at `/api/paper` |
| `/features/automated-trading` | **Real, with caveats** | `strategy_deployment` (49 files), `master_executor.py`. See §3 |
| `/features/risk-management` | **Real** | `pages/RiskSettings.jsx` (55 KB), `risk.router` at `/api/risk`, drawdown/limit logic in 64 backend files |
| `/integrations/exchanges` | **Real** | `exchange.router` at `/api/exchanges`; ccxt/venue references in 76 backend files |
| `/integrations/tradingview` | **Real** | `routers/tradingview.py` at `/api/tradingview`, 7 routes incl. `POST /hook/{token}`; `backend/tradingview.py` 15 KB |
| `/pricing` | **Real** | `subscription_engine.py`, `PRICE_BASE_CURRENCY = "INR"` |
| `/security` | **Real** | `security.router` at `/api/security`; key vault, 2FA/TOTP in 22 files |
| `/about` | **Real** | Aerora Dynamics named in `legal/documents.js` |
| `/methodology` | **Real** | slippage / look-ahead / walk-forward / out-of-sample across 60 files |

**I was wrong about TradingView in my previous report.** I said its backend might not exist,
because my first search matched route decorators containing the literal string. The routes
are declared relative to a router mounted at `/api/tradingview`, so the integration is real
and a page for it is justified. Correcting that here rather than leaving the earlier claim
standing.

## 3. What a page must disclose, per the repo's own records

`src/design/pageFields.js` is an existing per-field availability audit with explicit
`AVAILABLE` / `UNAVAILABLE` verdicts and a stated reason for every absence. **Product copy
must not claim a figure that file declares unavailable.** It is the strongest existing
defence against this product overstating itself, and a marketing page is exactly where that
defence gets bypassed.

Feature flags found in the tree, which constrain what may be claimed as generally working:

| Flag | State |
| --- | --- |
| `DAG_TRADING_ENABLED` | **false** |
| `EVENT_LOOP_TRADING_ENABLED` | **false** |
| `LIVE_TRADING_ENABLED` | both values present — environment dependent |
| `PAPER_TRADING_ENABLED` | both values present — environment dependent |
| `VYOMQUANT_LIVE_SANDBOX_ONLY` | both values present — environment dependent |

A page about automated or live trading has to be written against what production actually
runs, which these flags make a question rather than an assumption. **Resolving them needs
the deployed configuration, not the repository.**

Already-established constraints that product copy inherits:

- **Paper trading is the default**, and the free tier requires no card — both already stated
  in `canonical.js`.
- **The desktop build is an unsigned early beta.** `index.html` records that the
  `operatingSystem` claim was corrected to `"Web"` once already because no signed installer
  is downloadable; the macOS DMG is a 69-byte placeholder.
- **Pricing is INR-based**; every other currency is an FX conversion (`price_source: "fx"`).
- **No reviews or ratings exist**, which is why SEO-02 refuses `aggregateRating`. A product
  page must not reintroduce one.

## 4. Recommended scope

Eleven pages is too many to write well at once, and the brief warns against
near-identical keyword landing pages. Suggested order, highest commercial intent with the
firmest evidence first:

1. `/features/backtesting` — strongest differentiator (vectorbt), clearest evidence
2. `/features/strategy-builder` — the visual canvas is the product's distinguishing feature
3. `/features/paper-trading` — already the default, so the honest story is easy
4. `/security` — API key handling and 2FA, a genuine purchase objection
5. `/integrations/exchanges` — needs the supported-venue list verified against production

`/features/automated-trading` is deliberately **not** first: it is the page most likely to
overclaim, and the flags in §3 need resolving against deployed configuration before it can
be written honestly.

`/pricing` may not need a standalone page at all — the landing page already carries a pricing
section, and a second page competing for the same query is a duplicate rather than an
addition. Worth deciding before building.

## 5. Open questions needing a human

1. **Which venues are actually connectable in production?** The backend references several;
   the page must list only those a user can connect today.
2. **What is `LIVE_TRADING_ENABLED` in production?** Determines whether live trading can be
   described as available.
3. **Are product screenshots permitted?** Real screenshots require a populated account; the
   brief forbids inventing UI, so these must be captured from the real application.
4. **Is a standalone `/pricing` page wanted**, given the landing page already has one?

## 6. What this audit does not establish

- That any page will rank. Routing capacity and honest copy are prerequisites, not outcomes.
- That the features work *well*, only that they exist and are reachable in code.
- Anything about production configuration. Every flag in §3 was read from the repository;
  the deployed values were not checked, and the distinction matters for what may be claimed.
