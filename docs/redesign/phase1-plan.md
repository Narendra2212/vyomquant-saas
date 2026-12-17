# Phase 1 plan: landing page (direction B, C's voice)

Status: **proposed, waiting for owner approval.** No landing code has been changed. The section-by-section mapping is in `inventory/landing.md`.

## Scope

In scope:
- `src/components/landing/**`;
- `public/theme-boot.js` and `src/theme.jsx` for D2 (dark on a first visit to `/` only);
- `ConsentBanner` layout on phones (F3, layout only);
- `docs/adr/` (motion and gradient exception), plus an update to the steering file;
- the landing tests listed below.

Out of scope, untouched:
- `Pricing.jsx` logic;
- `backend_app/`, auth, guards, `supabase.js` and `apiClient.js`;
- `/app/*`.

## Split into two PRs

1. **Phase 1a, structure and truth.** The new band order (inventory, "Target structure"). The hero rewritten with a **still** graph of the D9 strategy. Chapters 2–6 built from existing text. Fixes F1 (garbled footer text), F2 ("Limit + trailing" and stage names), F3 (banner layout) and D2 (first-visit dark). Eyebrow labels removed except where they mark a real state. The gradient headline goes.
2. **Phase 2, the motion.** The self-wiring animation of the same graph: the `motion` library under `components/landing/**` only, played once, honouring reduced motion. It needs the ADR first.

Doing the still version first means the page is complete and truthful without JavaScript and in the prerender. The animation is then only an enhancement.

## Tests whose wording or structure would change

Per the master prompt, here are each assertion and its proposed replacement. **Nothing changes until approved.** Every negative assertion stays as it is and is extended to the new chapter components. These are: no invented figures, no TWAP, Iceberg or FIX, no earnings outcome, no certification claim, no installer that isn't declared, and every scroll target resolves.

| Test (file › case) | Now asserts | Proposed |
| --- | --- | --- |
| `landingSections` › Navbar › five scroll targets | Buttons `Platform`, `How it works`, `Marketplace`, `Pricing`, `FAQ` | Buttons `Market data`, `Logic`, `Checks`, `Paper then live`, `Marketplace`, `Pricing`, `FAQ`, plus a `Download` link to `/download` |
| `landingSections` › Hero › badge, h1, CTA | h1 `Build It. Trade It. Earn From It.`; links `Build Your First Strategy Free`, `Explore Strategy Marketplace` | h1 `Build crypto strategies you can see.`; links `Build your first strategy free` (`/signup`), `Browse strategies` (`/marketplace`). The badge assertion is unchanged. |
| `landingSections` › Hero › three product paths | Text `Build`, `Discover`, `Earn` and `/Pro Quant and Business/` inside `<Hero/>` | Moved to the marketplace chapter: `Discover`, `Subscribe`, `Deploy`, plus the creator part's `/Pro Quant and Business/`. The plan qualifier stays wherever earnings appear. |
| `landingSections` › Hero › pipeline frame | Stage text `Market feed`, `Indicator`, `Logic gate`, `Risk gate`, `Order`, and `/a diagram of the node stages/` | Lane text `Market data`, `Transform`, `Logic`, `Model`, `Action`; node text `Buy (market)`; a `Connection refused` message; the illustrative-diagram disclaimer still present; **new:** `queryByText(/trailing/i)` is null |
| `landing_page_pricing_crash_regression` › leads with Build / Trade / Earn | `/Build It\. Trade It\./`, `Earn From It.`, `/Build your own systematic trading strategies, automate them/` | `Build crypto strategies you can see.` and `/Test them on paper first/` |
| `landingSections` › ProofStrip, HowItWorks, TrustSection, ProductTour, WorkflowSection | Each mounts its own component | Each mounts the chapter that now holds the content. **The same strings are asserted.** HowItWorks' heading `Four steps, and you cannot skip the third` is kept as chapter 5's heading. |
| `landingSections` › HowItWorks › one hue per step | `text-brand`, `text-status-warning`, `text-env-paper`, `text-status-profit` | Kept, on chapter 5's four steps |
| `landingSections` › ProductTour › tabs wired to panel | A `tablist` named `Product areas`, four tabs, one `tabpanel` | The tabs are removed (their content moves into chapters 3–5). Replaced by: every block family and all eight port types render in chapter 3 |
| `landingSections` › CreatorSection › split and plans | h2 `Turn Your Strategy Into Recurring Income`; `90%`, `10%`, the publishing-plans sentence | h2 `Publish a strategy. Subscribers pay for it.` (pending owner approval of the copy); all other assertions unchanged |
| `landingSections` › FinalCTA › single CTA | Link `/Start free/` | Link `/Build your first strategy free/`. The "no download links" check is unchanged. |
| `landing_live_execution_disclosure` › tells a visitor at step four | The step-4 sandbox sentence | **Unchanged.** The sentence moves verbatim. See Q1 for whether it is still true. |

## Verification per PR

Build, lint, vitest, and Playwright `layout` and `a11y`. Screenshots at 1440, 1280, 1024, 768, 430, 390 and 320 in both themes, with reduced motion on and off. An overflow check. LCP, CLS and bundle size compared with `AUDIT.md` §1. A separate reviewer agent. All results are reported as complete, partial or unverified.

## Open questions (blocking)

- **Q1. Sandbox disclosure.** The landing page says live orders reach exchange **sandbox** endpoints and that no venue is production-certified. This appears in HowItWorks step 4, the Pricing note and the FAQ. Production now runs `VYOMQUANT_MODE=live` (the real-money switch made earlier). If real-money orders are possible, that text is now untrue, and it is legal/risk text that I may not reword myself. Should it stay as is, or will you supply corrected wording? This decision is needed regardless of the redesign.
- **Q2. Download section.** D8 limits download links to the nav and footer, but the section's install warnings and SHA-256 checksums are safety text. Proposal: keep a short availability band on `/` ("Web platform available now; desktop beta for Windows, macOS and Linux"), with one link to `/download`. That page already exists and would hold all four installers with every warning and checksum, word for word. Before moving anything, I would check that `/download` carries every string.
- **Q3. Copy approvals.** The new H1 and subline, the CTA labels, the creator H2, and removing "Earn From It." from the headline.
- **Q4. "Optimize: Parameter search & ML nodes — Trader+".** Should it become "Parameter search (Trader+); ML nodes (Pro Quant+)", to match the pricing table? This changes a plan statement, so it needs your approval.
