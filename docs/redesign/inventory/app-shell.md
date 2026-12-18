# Inventory: app shell, navigation and page headers (`/app/*`)

Written before any Phase 3 change. It covers a local dev build on 2026-12-17, captured the same way as `builder.md`: opaque-token admission, every API refused, and the dark theme unless noted.

Because every API was refused, each page shows its offline state. This inventory covers **chrome only**; page bodies belong to Phase 4.

## Structure

- **`ResponsiveGate`:** below 768px every `/app` route is replaced by "This screen is too narrow for the terminal … Minimum width 768px".
- **Sidebar** (`components/Sidebar.jsx`, entries in `components/shell/navigation.js`), 216px wide, has four groups and nine entries:
  - **Monitor:** Dashboard, Live Trading.
  - **Build & Test:** Strategies, Strategy Builder, Backtester.
  - **Review:** Signal Trace, Trade History.
  - **Practise & Discover:** Paper Trading, Marketplace.
  - "Collapse sidebar" at the top and the account menu ("Signed in") at the bottom.
  - At 768–1023 it is an icon-only rail with no group labels.
- **Account menu** (`shell/AccountMenu.jsx`): Risk, Exchange, Billing, Profile, Support.
- **TopBar** (`components/TopBar.jsx`): breadcrumb (group › page), notifications bell, theme toggle.
- **`<main id="main-content">`** owns vertical scroll. `paddingBottom: var(--consent-banner-height)`.

## Routes and how they are reached

| Route | Sidebar | Account menu | Elsewhere |
|---|---|---|---|
| dashboard, live-trading, strategies, builder, backtest(er), signal-trace, trades, paper-trading, marketplace | yes | — | — |
| risk, exchange, billing, profile, support | — | yes | — |
| notifications | — | — | TopBar bell |
| 2fa | — | — | Profile, Exchange, MFA step-up dialog, Wizard |
| **copy-trading** | **no** | **no** | only `CopyTradingPanel` |
| **leaderboard** | **no** | **no** | only a link on the Marketplace page |
| **tradingview** | **no** | **no** | only a link on the Strategies page |
| portfolio/* | — | — | redirects to `/app/trades` (intended) |

## Page headers (1440, measured)

Every page has exactly one `h1`.

| Page | Breadcrumb | h1 | Header pattern |
|---|---|---|---|
| Dashboard | Monitor › Dashboard | Command Center | title + LIVE chip + subtitle inline; filters and Refresh right; Emergency halt below |
| Strategies | Build & Test › Strategies | Strategies | title + subtitle inline; Refresh, 2 icon buttons, New strategy |
| Backtester | Build & Test › Backtester | Backtester | title + BACKTEST chip + subtitle; "Back to strategies" |
| Paper Trading | Practise & Discover › Paper Trading | Paper Trading | **title in monospace**; amber "LIVE UPDATES DISCONNECTED" chip on a paper page |
| Live Trading | Monitor › Live Trading | Live Trading | title + subtitle; Refresh; full-width LIVE strip |
| Risk | Risk settings | Risk Management | title + subtitle; Reset, Save Changes and a hint sentence on one line |
| Marketplace | Practise & Discover › Marketplace | Strategy Marketplace | **subtitle below the title, not beside it**; "0 featured · 0 trending · 0 on this page" counters |
| Billing | Billing & plan | Subscription & Billing | title + subtitle; Refresh; region picker below |
| Profile | Profile | Profile & Account | title + subtitle; three label/value pairs; Refresh |
| Notifications | Notifications | Notifications | **centred, icon-led, narrow column**, unlike every other page |

Offline and error states take at least three forms:
1. "No connection to VyomQuant" with a support reference (most pages);
2. a red banner "Ownership list unavailable / Network connection failed" with Retry (Strategies);
3. a red strip "Failed to load notifications. Please try again." (Notifications).

## Findings

- **S1: three shipped features have no navigation entry.** Copy Trading, Leaderboard and TradingView alerts (F3–F5) can only be reached through a link inside another page.
- **S2: page headers have no shared component.** Title font, subtitle placement, action order and status chips vary per page (table above). The chips are LIVE, BACKTEST, PAPER and the amber "LIVE UPDATES …" chip.
- **S3: the word "live" on Paper Trading's connection chip** ("LIVE UPDATES DISCONNECTED") conflicts with the live/paper/backtest labelling rule.
- **S4: `/app/profile` scrolls the document** by 274px at 1024 and 58px at 768. It is the same class of defect as `/app/live-trading` (398px, the pre-existing CI a11y failure). The shell contract is that `<main>` scrolls.
- **S5: the icon rail at 768–1023 has no group labels.** Whether each icon has a visible tooltip was not checked.
- **S6:** the collapsed-sidebar state at desktop width was **not captured** (the stored flag did not take effect in the capture). Unverified.
