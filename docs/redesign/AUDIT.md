# VyomQuant frontend redesign — Phase 0 audit

Measured 2026-12-17 on `main` at `90b06a9f`, in the cloud container used for this work.
No application code was changed in Phase 0.

Status labels: **verified** (I ran it or saw it), **unverified** (I could not run or see it), and **not assessed**.

---

## 1. Baseline

### 1.1 Build, lint and tests

| Check | Command | Result | Notes |
| --- | --- | --- | --- |
| Dependencies | `npm ci` | pass | |
| Token and robots freshness | `npm run prebuild` | pass | |
| Build | `npm run build` | pass, 18.5 s | One warning: "Some chunks are larger than 500 kB" (the entry chunk). |
| Lint | `npm run lint` | **0 errors, 116 warnings** | Same count as the steering file. 3 warnings are auto-fixable. |
| Unit and component tests | `npx vitest run` | **241 files, 4,746 passed, 14 skipped, 0 failed**, 434 s | The steering file still says 4,333 / 1 skipped. That number is out of date. |
| Layout sweep | `npx playwright test --project=layout` | **21 passed** | See 1.4 for the browser workaround. |
| Accessibility ratchet | `npx playwright test --project=a11y` | **20 passed** | Run without `A11Y_STORAGE_STATE`, so the `/app/*` routes rendered their backend-unreachable state. The populated app UI is **unverified**. |

### 1.2 Bundle (from `dist/assets`, gzip level 9)

| Chunk | Raw | Gzip |
| --- | --- | --- |
| Entry `index-*.js` (loaded on every route, including `/`) | 795.1 kB | **239.1 kB** |
| `CartesianChart` (recharts, lazy) | 406.0 kB | 115.2 kB |
| `StrategyBuilder` (lazy) | 308.5 kB | 97.7 kB |
| `LandingPage` (lazy) | 75.5 kB | 20.1 kB |
| Global CSS `index-*.css` | 73.1 kB | 12.7 kB |
| **All 97 JS and CSS files** | 2,747 kB | 837 kB |

The landing page loads the entry chunk plus `LandingPage` and CSS, about **372 kB gzip of JS and CSS**. The browser measured a total transfer of 377–387 kB.

### 1.3 Landing LCP and CLS

Method: Playwright with Chromium and a `PerformanceObserver`. Cache disabled, median of 3 runs. These are lab figures from a shared container, not field data.

| Target | Profile | LCP (median) | FCP | CLS | Largest element on screen |
| --- | --- | --- | --- | --- | --- |
| Production `app.vyomquant.in` | Desktop 1440×900, unthrottled | 1,352 ms | 1,144 ms | 0.0002 | (unnamed: image or hero) |
| Production | Mobile 390×844, 4× CPU, 1.6 Mbps, 150 ms RTT | 1,872 ms | 1,872 ms | 0.0003 | **The cookie-banner paragraph** |
| Local `vite preview` of this build | Desktop, unthrottled | 232 ms | 232 ms | 0 | Cookie-banner paragraph |
| Local `vite preview` | Mobile profile above | 2,084 ms | 2,084 ms | 0 | Cookie-banner paragraph |

On mobile, the cookie banner is the largest thing painted on the first screen, so it is what LCP measures. That matches the screenshots in section 2.

Future PRs should compare against the **local preview** rows, which were measured in the same environment.

### 1.4 Environment note: the Playwright browser

The project pins `@playwright/test` 1.59.1, which looks for Chromium build 1217. This container only has build 1243, so every test failed at browser launch, after 2 ms.

I did not run `playwright install` and did not change the repository. Instead I ran both projects through a throwaway config. It imports `playwright.config.ts` unchanged and only adds `launchOptions.executablePath: '/opt/pw-browsers/chromium'`. CI uses its own browser install and is not affected.

---

## 2. Route screenshots

All public routes were captured from production at 1440×900 and 390×844, full page. First-screen crops are in `docs/redesign/baseline/` (`<route>_<width>.jpg`), plus the whole landing page at reduced scale (`home_*_fullpage.jpg`).

The theme was the browser default (light). See finding F8.

| Route | 1440 | 390 | Observations |
| --- | --- | --- | --- |
| `/` | verified | verified | 14,655 px tall at 1440 and 25,668 px at 390. 13 sections. Footer text is garbled (F1). Cookie banner covers about 40 % of the mobile first screen (F3). |
| `/marketplace` | verified | verified | The 18 platform listings render. Raw category slugs show (`trend_following`). A "Most cloned" ordering appears although cloning is disabled. A "0 featured" counter shows. The title is cut to "Strategy M…" at 390 (F9). |
| `/download` | verified | verified | Clear. Unsigned-build warnings are honest. |
| `/legal`, `/legal/terms`, `/privacy`, `/refund`, `/risk` | verified | **horizontal overflow, 495 px** | Caused by a decorative 600 px blurred circle that nothing clips (F4). `/legal` redirects to `/legal/terms`. |
| `/blog` | verified | verified | An honest empty state ("No research published yet"). No article or category route exists to capture. |
| `/signin`, `/signup` | verified | verified | The subtitle "Institutional Password + Email OTP Authentication" is jargon. The placeholder `trader@vyomquant.io` uses a domain that is not ours (F10). |
| `/reset-password` | verified | verified | Without a token, the form shows with no context (F13). |
| `/wizard` (signed out) | verified | verified | Shows **"Something went wrong … This has been reported"** instead of asking you to sign in (F5). |
| `/2fa`, `/app/dashboard`, `/app/builder` (signed out) | verified | verified | Redirect to `/signin`, as intended. |
| Unknown path | verified | verified | A good 404 page. |
| **All other `/app/*` routes** | **unverified** | **unverified** | They need a seeded test account (`TEST_BASE_URL` and `A11Y_STORAGE_STATE`). Not provided yet. |

The admin routes (`/admin/*`) are out of scope and were not captured.

---

## 3. Competitor comparison (public pages only)

Sources: each product's homepage, pricing page, builder or feature page, and signup or help page where reachable, fetched 2026-12-17. The fetches returned text, not rendered visuals, so animation and layout detail is mostly **not seen**.

| | Tradetron | AlgoTest | uTrade Algos | Composer | 3Commas | Cryptohopper |
| --- | --- | --- | --- | --- | --- | --- |
| Operating? | Yes. Live pricing, dated sample content | Yes. © 2026 | Yes. Live INR pricing | Yes. © 2026 | Yes. © 2026, posts from Jul 2026 | **Not assessed.** HTTP 403 to automated fetch |
| First screen | Outcome headline ("Build a trading algo without code. Run it in your own broker account."), two CTAs, trust bullets, a dashboard mock | Three bullets plus a one-line promise, "Get 25 Free Backtests", a broker logo strip | "AI-Powered Algo Trading…", Get Started / Download App, a broker strip | "Build trading algorithms with AI, backtest them, then execute", one CTA, a stat strip | Category headline, "Start Free Trial", no product visual | — |
| How the builder is shown | AI "strategy card" checklist, a static text sample, "See demo" tiles | One-line tile. The builder page body did not render | Static screenshots, template and form modes, an AI chat copilot | Chat mockup plus static editor mockups (weights, if/then, filters) | A video and static screenshots on the feature page, not on the homepage | — |
| Free or no-signup path | Free "Live Offline" deploy claimed with no card. Free tier for life | 25 free backtests | Annual "60 days free", coupon | $0 Starter | Free trial, demo account on all plans | — |
| Paper/sim the default? | Yes ("Live Offline", sends no orders) | No. Forward test costs credits | Not stated. Forward test costs credits | No paper trading mentioned | Demo account exists. Default not stated | — |
| Pricing public? | Yes, but ₹ on the homepage and USD on /pricing conflict | Yes, credit-based. Price per credit not shown | Yes, INR + GST, credits | Yes, USD | Yes, USD, monthly/annual | — |
| Risk disclosure | Near the bottom of the homepage, a signup checkbox, builder page | None found on the pages read | A single FAQ sentence | Full block in the footer, AI disclosure link | Footer "software only", in the FAQ | — |
| Mobile app | Claimed in JSON-LD. No store links seen | None seen | Store links plus a QR pop-up | None seen | Store links plus QR | — |
| Social proof | "405k+ traders", deploy counts, a "Verified live" badge with stated criteria | Usage stats, named testimonials, YC badge | Press logos, unverified reviews | Platform stats, testimonials **with disclosures** | "118,000+ members", Trustpilot, a user's self-reported returns | — |

**Not seen for any product:** the logged-in builder, empty and error states, and onboarding after signup. AlgoTest's `/register` body did not render, and Composer's FAQ answers were collapsed. Cryptohopper refused the automated fetch, so nothing about it is verified.

### 3.1 Lessons to take (patterns, not designs)

1. **Lead with an outcome in plain words, then a visual of the real product.** Tradetron and Composer put a product mock beside the promise. Our hero shows a five-box diagram that does not match our own builder (F2).
2. **One clear free path, stated as an action.** For example "Get 25 Free Backtests" or "Run it in Live Offline free". Ours is "Build Your First Strategy Free", which is good. The paper-default fact is in a small pill.
3. **Simulation as the default is rare among these products.** Only Tradetron makes it the default. VyomQuant makes paper the default, and that is a real differentiator worth a stronger position.
4. **Gate badges on stated criteria.** Tradetron's "Verified live" (3 months, 25+ trades, broker-confirmed, re-checked monthly) is a model for honest marketplace trust signals.
5. **Testimonials carry disclosures** (Composer). We currently have none, and that is right until real ones exist.
6. **Avoid what they get wrong.** Conflicting currencies (Tradetron), stale structured data (uTrade), counters that render "0" without JavaScript (3Commas), and unsourced user counts.

---

## 4. Where VyomQuant is stronger

- **Honesty in disclosures.** "We hold no third-party security certification yet", sandbox-only live routing, per-exchange certification level, unsigned-build warnings with checksums, and an early-access badge. None of the competitors read were this candid.
- **Paper trading is the default** and is stated in the hero, the workflow, the FAQ and the final CTA.
- **Pricing transparency.** A per-plan capacity table ("enforced by the platform"), currency selector, trial terms on each button, and no "contact us" pricing below Enterprise.
- **A distinctive concept no competitor has:** typed ports that refuse bad wiring, and five stages from data to action. Competitors show forms, templates or AI chat.
- **No fabricated social proof**, and the risk text in the footer is substantive.
- **Quality floor.** Strict token CI, 4,746 tests, layout and a11y sweeps, a good 404, and an honest empty state on the blog.

## 5. Where VyomQuant is weaker

- **The real builder is never shown.** The hero diagram uses invented stage names and a false "Limit + trailing" order. The product tour shows a block list, not a canvas.
- **The page is very long and repeats itself.** There are four separate step sequences: "Four steps" (4), "From idea to trading system" (7), "Discover / Subscribe / Deploy" (3) and "Build / Validate / List / Earn" (4). The hero also has three cards. On mobile the page is about 30 screens.
- **AI-template visual tells**, all flagged in the brief:
  - a gradient on part of the headline ("Earn From It.");
  - an all-caps eyebrow above nearly every heading (32 `uppercase tracking` uses in `landing/`);
  - `01/02/03` numbering on unordered cards;
  - rows of identical rounded cards in most sections.
- **The cookie banner dominates mobile.** It covers about 40 % of every first screen and is the LCP element.
- **Polish defects on production:**
  - garbled footer text;
  - legal pages overflow sideways at 390 px;
  - `/wizard` shows an error page when signed out;
  - raw slugs on the marketplace.
- **Social proof:** none (correct for now). Competitors use stats and press. Our substitute has to be verifiable product truth (the builder itself, published capacity, disclosures).
- **Mobile apps:** none. Desktop builds are beta and unsigned. Not a frontend fix. Noted only.

---

## 6. Ranked fixes

Effort: S < 1 day, M 1–3 days, L > 3 days. Risk is the chance of breaking something or needing a decision. Phase is where it belongs.

| # | Finding | Evidence | Effort | Risk | Phase |
| --- | --- | --- | --- | --- | --- |
| F1 | **Garbled characters in the footer**: "Web platform â€" available now", "Windows, macOS & Linux â€" beta downloads", "Â© 2026". The source file holds double-encoded UTF-8. | `landing/Footer.jsx` lines 196, 203, 247. Visible on `/` and `/download`. Comment-only occurrences also exist in `apiClient.js` and `ds/index.js`, not user-visible. | S | Low | 1 |
| F2 | **False and inconsistent builder claims in the hero.** "Limit + trailing" (the registry has no trailing stop). Stage names (Market feed / Indicator / Logic gate / **Risk gate** / Order) do not match the builder's lanes (Market data / Transform / Logic / Model / Action). | `Hero.jsx` lines 59–88; `design/semantic.js` `STAGE_BANDS`; `strategy_dag/registry.py` | S | Low | 1–2 |
| F3 | **The cookie banner covers content.** About 40 % of the mobile first screen on every public page, and it is the mobile LCP element. Reject and Accept are already equal in weight; keep that. | Screenshots `*_390.jpg`; section 1.3 | M | Medium. Consent text must stay word for word, and `--consent-banner-height` must keep working | 1 |
| F4 | **Legal pages overflow sideways at ≤ 495 px** because of a decorative `w-[600px] … blur` circle with no clipping. | `legal_*_390.jpg`; computed overflow at 390 px | S | Low | 4 (legal) or 1 if shared |
| F5 | **`/wizard` signed out shows "Something went wrong"** and says the error was reported, instead of redirecting to sign in. | `wizard_*.jpg` | S–M | **Needs a decision.** It may touch a route guard, which is outside UI scope | 4 (auth and wizard) |
| F6 | **Landing length and repetition**: 13 sections and four step sequences. Inventory first, then merge into one sequence without losing any fact. | Section 5; `home_*_fullpage.jpg` | L | Medium (inventory rule) | 1 |
| F7 | **The builder is not shown as itself.** Build the `#build` showcase from our real canvas language. | Section 5 | L | Medium (truth rules, motion budget) | 2 |
| F8 | **First visit follows the OS theme**, so a light-mode OS gets a light landing page. The brief wants dark on `/` for first visits, while keeping a saved choice. | `public/theme-boot.js` `preferred()` | S | Medium. `theme-boot.js` and `theme.jsx` must agree, and `/app` must not change | 1 |
| F9 | **Public marketplace polish.** Slugs shown raw. "Most cloned / ordered by how many traders cloned" although `source_cloning_enabled` is false. A "0 featured" counter. "1263.00 INR/mo" formatting. Title truncated at 390. | `marketplace_*.jpg` | M | Low–Medium. Must check what "cloned" counts in the backend before rewording | 4 |
| F10 | **Auth copy.** "Institutional Password + Email OTP Authentication" is jargon. The placeholder `trader@vyomquant.io` uses a domain we do not own. | `signin_*.jpg`, `signup_*.jpg` | S | Low (copy only, no auth logic) | 4 |
| F11 | **AI-look patterns**: gradient headline fragment, an eyebrow on every heading, numbered unordered cards, identical card grids. | Section 5 | M | Low | Identity, then 1 |
| F12 | **Entry chunk is 239 kB gzip on every route**, landing included. Investigate what `/` pulls in that it does not need. | Section 1.2 | M–L | Medium. Must not regress `/app` or Tauri | 1 (measure), later |
| F13 | **`/reset-password` without a token** shows the form with no explanation or next step. | `reset-password_*.jpg` | S | Low (no auth logic change) | 4 |
| F14 | `ScreenshotComingSoon.jsx` **is still imported** by `ProductTour.jsx`, so it cannot be deleted until the product tour changes. | `grep` | S | Low | 1 |

---

## 7. What I could not see or did not run

- The populated `/app/*` UI. It needs a seeded test account.
- Cryptohopper (refused automated access). Logged-in competitor products, their onboarding, empty and error states, and their animation.
- Field (real-user) Core Web Vitals. Only lab figures are given.
- Dark-theme screenshots of public routes (the default was light). These will be taken in Phase 1 alongside F8.
- Viewports other than 1440 and 390 (the brief asks only for these two in Phase 0; the per-PR checks will cover all seven).
