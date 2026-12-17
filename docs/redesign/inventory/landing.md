# Inventory: landing page (`/`)

Written before any Phase 1 edit, as the master prompt requires. Source: the rendered text of a local `vite preview` build of `main` at 1440 px (`#root` sections in DOM order), checked against `src/components/landing/*.jsx`.

How to read the "Goes to" column:
- **verbatim** means the text moves unchanged and stays visible;
- **merge** means it joins another item that says the same thing;
- **rewrite** means a new wording that keeps the same fact, shown to the owner first.

Nothing is deleted. Legal, risk, pricing and safety text is marked 🔒 and stays word for word.

## Target structure (direction B, D11)

| # | Band | Replaces |
| --- | --- | --- |
| 1 | Hero: headline, the two calls to action, the self-wiring graph | Hero, plus the Build/Discover/Earn cards |
| 2 | Chapter "Market data": where prices come from, how orders reach the exchange | ProofStrip, plus the "Direct exchange routing" pillar |
| 3 | Chapter "Logic": blocks you can read | "A canvas, not a code editor", the ProductTour builder tab, "Machine learning as a node", "Signal tracing" |
| 4 | Chapter "Checks": why a wire is refused, and research that argues back | Typed ports, plus "Research that argues back" |
| 5 | Chapter "Paper, then live": the one sequence | HowItWorks (4 steps), WorkflowSection (7 stages), the paper and risk pillars, the ProductTour paper and risk tabs |
| 6 | Chapter "Marketplace", with the creator sub-part | MarketplaceSection, plus CreatorSection |
| 7 | Security | SecuritySection (verbatim) |
| 8 | Availability | DownloadSection (**open question Q2**) |
| 9 | Pricing | Pricing (verbatim, untouched component) |
| 10 | FAQ | FAQ (verbatim) |
| 11 | Final call to action | FinalCTA |

That is 11 bands, down from 15. The direction page estimated "about 8". The honest number is 11, because Security, Availability, Pricing and FAQ each keep their own band.

## Section by section

### Cookie banner (`ConsentBanner`, outside `landing/`) 🔒
- Text: "We use cookies that are necessary to keep you signed in. With your agreement we also use Google Analytics and Microsoft Clarity, which measure how the product is used and record page interactions such as clicks and scrolling. They are not loaded unless you agree, and you can change your mind at any time."
- Controls: "Privacy Policy" (link to `/legal/privacy`), "Reject analytics", "Accept analytics". The two choices carry equal weight.
- **Goes to:** verbatim. Audit F3 (the banner covers about 40% of a phone screen) is solved by layout only: a compact bottom bar on phones. The wording, the controls, their equal weight and `--consent-banner-height` stay.

### Navbar (`Navbar.jsx`; also used by `DownloadPage.jsx`)
- Links: VyomQuant home; Platform, How it works, Marketplace, Pricing and FAQ (in-page scroll buttons); Sign In (`/signin`); Start free (`/signup`); a mobile menu.
- **Goes to:** the scroll targets are renamed to the new bands: Market data, Logic, Checks, Paper then live, Marketplace, Pricing, FAQ. A text link to Download is added (D8). Every target must resolve; the test `resolves every in-page scroll target` stays. DownloadPage keeps working.

### Hero (`Hero.jsx`)
- Badge: "Early access · Paper trading by default". → **verbatim**; it is a required disclosure.
- H1: "Build It. Trade It. Earn From It." → **rewrite** (D6), with "Earn From It." as a gradient fragment. Proposed H1: "Build crypto strategies you can see." Proposed subline: "Test them on paper first. Connect an exchange only when you decide to."
- Subtitle: "Build your own systematic trading strategies, automate them, or discover and subscribe to strategies created by other traders." → **merge** into the subline and the marketplace chapter.
- Calls to action: "Build Your First Strategy Free" (`/signup`) and "Explore Strategy Marketplace" (`/marketplace`). → **rewrite** to the D8 labels "Build your first strategy free" and "Browse strategies". The destinations are unchanged.
- Cards: Build, Discover, and Earn ("Publish your own and keep 90% of marketplace revenue. Pro Quant and Business."). → **merge** into chapters 3, 6 and 6. The plan qualifier "Pro Quant and Business" stays next to every earnings mention.
- Reassurances: "Paper trading is the default mode", "Your exchange keys, encrypted", "10-day trial on every paid plan", "Cancel any time". → **verbatim**, as a single line under the calls to action.
- Graph frame: Market feed, Indicator, Logic gate, Risk gate, Order; "Limit + trailing"; "Illustrative graph — a diagram of the node stages, not a screenshot and not a backtest result." This is replaced by the D9 graph. **"Limit + trailing" is removed as false** (audit F2; the registry has no trailing stop). The stage names become the real lanes. The illustrative-diagram disclaimer stays, reworded only if the owner approves.

### ProofStrip (`ProofStrip.jsx`): "Built on named, inspectable infrastructure"
- Binance "Sandbox-verified routing"; CCXT.pro "Unified exchange connectivity"; VectorBT "Vectorised backtest engine"; Monte Carlo "Walk-forward & sensitivity"; Encrypted vault "API keys never in plaintext"; Audit trail "Every order and edit logged".
- **Goes to:** chapter 2 (Binance, CCXT.pro), chapter 4 (VectorBT, Monte Carlo) and chapter 7 (vault, audit trail), each verbatim as a short fact line. "Sandbox-verified routing" stays word for word; see **Q1**.

### HowItWorks (`HowItWorks.jsx`), `#workflow`: "Four steps, and you cannot skip the third"
- Intro: "Most losses in automated trading come from deploying an untested idea. The platform is ordered so that paper trading sits between your backtest and your capital."
- Steps (01–04 here are a real sequence, so numbering is allowed):
  - "Build the logic: Drag market feeds, indicators, conditions and order blocks onto a canvas. Ports are typed, so an invalid connection is refused as you draw it."
  - "Backtest and stress it: Run the strategy over real historical data with VectorBT, then put it through Monte Carlo, walk-forward and sensitivity passes to see where it breaks."
  - "Forward-test on paper: Deploy against live market data with simulated capital. Real prices, real order flow, no money at risk — and this is the default, not an opt-in."
  - "Go live when ready: Connect your own exchange keys and promote the strategy. Orders route to the exchange sandbox during early access, and position caps and drawdown stops stay armed the whole time." 🔒 (pinned by `landing_live_execution_disclosure.test.jsx` "tells a visitor at step four")
- Link: "Start at step one" (`/signup`).
- **Goes to:** chapter 5 becomes **the** sequence, and these four steps are its spine, verbatim. Step 4 keeps its sandbox sentence word for word (see **Q1**).

### WorkflowSection (`WorkflowSection.jsx`), `#workflow-full`: "From Idea to Trading System"
- Seven stages with plan gates:
  1. Build: Visual strategy canvas (All plans)
  2. Backtest: VectorBT over real history (All plans)
  3. Paper trade: Live prices, simulated capital (All plans)
  4. Automate: Deploy to a connected exchange (Trader+)
  5. Optimize: Parameter search & ML nodes (Trader+)
  6. Publish: List on the marketplace (Pro Quant+)
  7. Earn: 90% of subscription revenue (Pro Quant+)
- Note: "Publishing to the marketplace and earning from subscribers is available to Pro Quant and Business."
- **Goes to:** **merge** into chapter 5. Each of the four steps carries its plan gate (stages 1–4), and Optimize, Publish and Earn become a short continuation with their gates. No gate is lost.
- Note: "Optimize: Parameter search & ML nodes (Trader+)" is half right. The capacity table gives Trader 3 optimization runs a month, but ML models are 0 for Trader and 3 for Pro Quant, and the Pro Quant card lists "ML strategy nodes & XGBoost training". Not fixed silently; see **Q4**.

### TrustSection (`TrustSection.jsx`), `#platform`: "Four things that decide whether a bot survives"
- Intro: "Anyone can generate a strategy. Keeping it alive through a regime change takes honest research, a forward test, and risk limits that actually fire."
- Pillars, each body verbatim, plus three tags:
  - "A canvas, not a code editor" (→ ch. 3)
  - "Research that argues back" (→ ch. 4; its "100 to 1,000 times" figure was not re-verified in Phase 0 and is kept as written)
  - "Paper trading is the default" (→ ch. 5)
  - "Risk gates run before the order" (→ ch. 5)
- Secondary cards:
  - "Direct exchange routing" (→ ch. 2)
  - "Machine learning as a node: … Available from the Pro Quant tier." (→ ch. 3)
  - "Signal tracing" (→ ch. 3)

### ProductTour (`ProductTour.jsx`), `#tour`: "What you actually work in"
- Tabs: Strategy builder, Research, Paper trading, Risk controls. The builder tab lists seven block families and examples, and eight port types.
- "Seven block families, connected by type …" and "That is the difference between a diagram tool and a compiler."
- Link: "Open the builder" (`/signup`). The other tabs' bodies are rendered on selection; they get their own pass in the implementation PR (they live in `ProductTour.jsx`). They use `ScreenshotComingSoon.jsx` (audit F14).
- **Goes to:** the tabs are dissolved. Builder → ch. 3; Research → ch. 4; Paper and Risk → ch. 5. Every block family, example and port type is kept. `ScreenshotComingSoon.jsx` is deleted only if it then has no importers.
- Example check: "Supertrend", "Z-score", "Lag · normalise", "XGBoost predictor" and the eight port types are to be checked against `block_specs.py` and `indicators_backend.py` before they are reused.

### MarketplaceSection (`MarketplaceSection.jsx`), `#marketplace`: "Don’t Build Everything From Scratch."
- Discover / Subscribe / Deploy, verbatim bodies, including "Marketplace subscriptions start with Trader" and "the creator never touches your exchange keys". Link: "Explore Marketplace" (`/marketplace`).
- **Goes to:** ch. 6, verbatim. Per D5 there are no performance numbers. The 01/02/03 numbering is a real sequence here and stays.

### CreatorSection (`CreatorSection.jsx`), `#creators`: "Turn Your Strategy Into Recurring Income"
- Build / Validate / List / Earn, verbatim bodies. The revenue share box shows 90% for the creator and 10% for VyomQuant, then: "Calculated on marketplace subscription revenue, after the marketplace’s payment, refund and chargeback handling. Reversals net out of earnings." 🔒 Then "Marketplace publishing is available to Pro Quant and Business users." 🔒
- Link: "Become a Strategy Creator" (`/signup`).
- **Goes to:** ch. 6, the creator sub-part, verbatim (D10). The H2 "Turn Your Strategy Into Recurring Income" reads as an income promise against D7 and D10. The proposed rewrite is "Publish a strategy. Subscribers pay for it.", for the owner to approve.

### SecuritySection (`SecuritySection.jsx`), `#security` 🔒
- The four controls with verbatim bodies, "We hold no third-party security certification yet, and we would rather say that than imply one.", and the link "Read the full risk disclosure before connecting an exchange."
- **Goes to:** band 7, verbatim. The visual style changes; the content does not.

### DownloadSection (`DownloadSection.jsx`), `#download` 🔒 (safety text)
- Web platform card ("Launch in browser", `/app`). Four installers, each with size, filename, requirements, an unsigned-build warning and its first-launch steps, and a SHA-256. Release notes link. Closing paragraph.
- **Goes to:** **Q2**. D8 says download links appear in the nav and footer only, but the install warnings and checksums are safety text that must stay visible.

### Pricing (`Pricing.jsx`), `#pricing` 🔒
- Everything: five plans, trial terms, the currency selector, the capacity table, run limits, and the sandbox disclosure ("Live execution reaches exchange sandbox endpoints today. No venue has completed production certification yet …").
- **Goes to:** band 9. **The component is untouched** in Phase 1, apart from inheriting surrounding layout. It is covered by `landing_page_pricing_crash_regression`, `landing_pricing_trial_offer` and `landing_live_execution_disclosure`.

### FAQ (`FAQ.jsx`), `#faq` 🔒
- Twelve questions in two groups, verbatim, including trial, refund, exchange-certification and risk answers. Link to the risk disclosure.
- **Goes to:** band 10, verbatim.

### FinalCTA (`FinalCTA.jsx`)
- "Early access is open"; "Build your first strategy today"; the body text; "Start free"; "No card required", "Paper trading by default" and "Your keys stay encrypted"; "Already have an account? Sign in".
- **Goes to:** band 11. The button label follows D8 ("Build your first strategy free"). The reassurances stay verbatim.

### Footer (`Footer.jsx`; also used by `DownloadPage.jsx`) 🔒
- Tagline, five social links, Platform and Get started columns, Legal links, the web and desktop availability lines, **the risk disclaimer** (verbatim), "Cookie settings", and the copyright line.
- **Goes to:** unchanged in content. **Fix the garbled characters (F1):** "â€”" becomes "—" and "Â©" becomes "©". The Platform column links follow the new band ids.

## Facts checked for this inventory

- The registry has seven block categories and the listed port types (`registry.py` `CATEGORY_ORDER` and `COMPATIBILITY_MATRIX`). There are no trailing-stop actions: actions are market, limit, stop-market, stop-limit, take-profit market and take-profit limit (`block_specs.py`).
- The kill switch puts risk state into BLOCKED (`ds/RiskIndicator.jsx`). Nothing on the landing page currently claims more than that.
