# VyomQuant design identity

This is the output of the grill-me interview. It was approved by the owner on 2026-12-17. The rules in `.kiro/steering/vyomquant-frontend-excellence.md` and the `vyomquant-*` skills still apply. Where this file is stricter, this file wins.

## Settled decisions

| # | Decision | Date |
| --- | --- | --- |
| D1 | **Audience.** Indian retail crypto traders who trade by hand today and want to automate without code come first. Strategy creators get one separate section. Quant developers are not a target for the landing page. | 2026-12-17 |
| D2 | **Theme.** First-time visitors to `/` get the dark theme, even on a light OS. A saved choice always wins. `/app` keeps the current OS-following behaviour. This resolves audit F8. | 2026-12-17 |
| D3 | **Fonts.** Inter and JetBrains Mono only. Larger display sizes are allowed on public pages only, never inside `/app`. | 2026-12-17 |
| D4 | **Imagery.** Real product interface only (builder canvas, marketplace card, risk and paper panels), built in code from real components. No stock photos, illustrations, mascots or fetched logos. Exchanges are named in text. | 2026-12-17 |
| D5 | **No performance numbers on the landing page.** The landing page says validated platform strategies exist and links to `/marketplace`. Figures stay on the marketplace, labelled as backtests and next to the risk disclosure. | 2026-12-17 |
| D6 | **Core idea.** "You can see exactly how your strategy works, and it runs on paper until you decide otherwise." The working headline is "Build crypto strategies you can see. Test them on paper first." Final wording comes in Phase 1, for the owner to approve. | 2026-12-17 |
| D7 | **Voice.** Precise, calm and candid, in plain English with Indian context (₹, INR, Indian exchanges where that is true). Banned words: "AI-powered", "institutional", "revolutionary", "10x" and any profit promise. Use short sentences and state the limits openly. | 2026-12-17 |
| D8 | **Calls to action.** The primary is "Build your first strategy free", linking to `/signup` (paper by default). The secondary is "Browse strategies", linking to `/marketplace`. Download appears in the nav and footer only. | 2026-12-17 |
| D9 | **Signature moment.** The real-block graph `ohlcv_feed` → EMA 9 and EMA 21 → `cross_above` → `and` (with RSI 14 < 70) → `action_buy_market`. It sits in the real builder lanes and shows one refused wire with a type-mismatch message. It plays once and ends static; under reduced motion it shows the final state. There is no trailing stop and no model block. | 2026-12-17 |
| D10 | **Creator section.** It explains the mechanics, not income: list a strategy, subscribers pay, the creator gets 90% and the platform 10%. The logic stays private and must pass validation before listing. No example earnings. | 2026-12-17 |
| D11 | **Direction B, written in C's voice.** The hero graph is the page's outline: later sections open on still crops of it with one part lit, and about 13 sections become 8 with no fact lost. Copy uses short, plain, checkable claims, each next to the real UI that proves it. Motion happens once, in the hero; there is no scroll animation. On phones the graph stacks by lane below 768 px. | 2026-12-17 |

## Open

- None. The identity step is complete. Next is Phase 1, starting with `inventory/landing.md`.

## Directions (proposed 2026-12-17)

The mockups are on a private claude.ai page that the owner can open. All three follow D1–D10.

| | A. Instrument | B. One graph | C. Plain-spoken |
| --- | --- | --- | --- |
| Idea | A split hero: the promise on the left, the builder panel at working size on the right. Sections below are tight ruled rows, not card grids. | A short headline over a full-width canvas. Each later section opens on a still crop of the same graph with one part lit: market data, logic, checks, paper then live, marketplace. | Large type in a single column. The page is about eight plain claims, each with the real UI fragment that proves it. |
| Boldness | The builder panel at real scale | The structure: one diagram carries the whole story | Typography and copy |
| Fixes F6 (repetition) | No. The sequences must be merged by hand | Yes. One sequence replaces four; about 13 sections become 8 | Partly |
| Risks | Closest to competitor heroes | The most work; the graph must stack by lane below 768 px | The builder is less prominent; depends on copy quality |

**Recommendation: B, written in C's voice.**

Wording check: the kill switch is described only as "blocks new trades". The code shows it sets the risk state to BLOCKED. There is no evidence that it stops running strategies.
