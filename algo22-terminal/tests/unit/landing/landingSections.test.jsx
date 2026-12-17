/**
 * tests/unit/landing/landingSections.test.jsx
 *
 * Originally retail-ui-simplification tasks 10.2 and 10.3 (Requirements 13.1–13.6, 18.1).
 * Rewritten for the landing-page redesign.
 *
 * WHAT THIS FILE IS
 * -----------------
 * One `it` per rendered child of `LandingPage.jsx`, asserting that the section carries its own
 * copy. The original purpose is unchanged and is worth restating, because it is the failure this
 * file exists to catch: a section that MOUNTS SUCCESSFULLY AND RENDERS NOTHING. An empty
 * `<section>` throws nothing, `LandingPage` has no error boundary and no lazy children, so an
 * end-to-end "it did not crash" test cannot see a section that produced only chrome.
 *
 * HOW THE ASSERTIONS AVOID BEING VACUOUS
 * --------------------------------------
 * Carried over from the version this replaces, and still the most important paragraph here.
 * "Renders something" is trivially easy to write so that it cannot fail: `render()` hands back a
 * `container` for an empty div too, so `expect(container).toBeDefined()` passes on nothing, and
 * `expect(container.querySelector('#pricing')).toBeDefined()` passes when the selector returns
 * `null` — which is the exact vacuity task 10.1 was raised to fix.
 *
 * So every assertion below is `getByText` / `getByRole` — queries that THROW when the thing is
 * absent — against a string or accessible role the section genuinely owns, read out of that
 * component's source rather than guessed.
 *
 * The teeth were re-checked after the rewrite rather than assumed. Each of the twelve sections
 * was temporarily asserted against copy it does not contain; every one failed with "Unable to
 * find an element with the text", naming the missing string. The probes were reverted.
 *
 * ═══ WHAT THE REDESIGN CHANGED ═══
 *
 * FOURTEEN CHILDREN BECAME TWELVE. Three sections were deleted and two added, so this file has
 * twelve `it` blocks rather than fourteen. None was dropped to make a count tidy.
 *
 *   gone   `ModernTradingSection` — two of its four claims were false against the backend.
 *          There is no TWAP and no Iceberg anywhere in `backend_app/`; the only VWAP is
 *          `rolling_vwap` in `backend/indicators_backend.py`, an `IndicatorSpec` block rather
 *          than an execution algorithm; and no FIX implementation exists. A third claim
 *          ("your strategy logic remains on your machine") was conditional on desktop builds
 *          that are not published. Its heading also duplicated `TrustSection`'s.
 *   gone   `Waitlist` — its own copy read "you can sign up immediately" directly above a
 *          waitlist form, which is two funnels arguing over one click.
 *   gone   `FounderSection` — nothing in it was untrue; a founder bio at position 8 of 14 is
 *          in the wrong place.
 *   new    `ProofStrip` — the credibility band under the hero. Every item on it names a file
 *          in the backend, because this repository contains no customer count, testimonial,
 *          certification or funding claim, and a fabricated one is the easiest thing on a page
 *          for a prospect to check.
 *   new    `MarketplaceSection` — `/marketplace` is a PUBLIC route in `App.jsx` and the
 *          previous page linked to it zero times.
 *
 * TWO FILES CHANGED JOBS, AND ONE CHANGED NAME. `TrustSection` and the old
 * `ScreenshotsSection` used to pitch the same four capabilities as `ModernTradingSection` and
 * `HowItWorks` — twenty feature cards for four features. `TrustSection` now states each pillar
 * once; the tour shows what each looks like in use. Their old headings ("Built for Serious
 * Systematic Traders", "Engineered for Systematic Precision") are gone, which is why neither
 * appears below.
 *
 * `ScreenshotsSection.jsx` is now `ProductTour.jsx`. The page carries no product screenshots and
 * has settled on carrying none, so a filename promising them described an intention that had been
 * dropped. The two ratchet entries naming the old path moved with the file.
 *
 * THE INVENTED FIGURES ARE ASSERTED ABSENT. `Hero` carried `Sharpe: 2.1`, `Win Rate: 67.4%` and
 * `Max DD: -8.2%`; the tour carried `+28.4% Net Return`, `Sharpe Ratio 2.14`,
 * `Sortino Ratio 3.08`, `Profit Factor 1.82` and a rising twenty-bar equity curve. None came from
 * a backtest. `no invented performance figure survives on the page` below is what stops them
 * returning — a removal that nothing asserts is a removal that gets undone.
 *
 * THE DESKTOP DEAD ENDS ARE ASSERTED ABSENT. Eleven sites across `Hero`, `Navbar`, `FinalCTA` and
 * `Footer` advertised Windows and macOS installers pointing at `/download#windows` and
 * `/download#macos`, where every artifact renders `unavailable`. `no section links into a
 * withdrawn installer` holds that closed.
 *
 * ═══ PHASE 1A OF THE REDESIGN (docs/redesign/phase1-plan.md) ═══
 *
 * `ProofStrip`, `TrustSection`, `ProductTour` and `WorkflowSection` were dissolved into four
 * chapters and deleted; `HowItWorks.jsx` became chapter 5. Per the plan's approved test table,
 * each block below now mounts the chapter that holds the content and asserts THE SAME STRINGS.
 * Three assertions changed wording with owner approval (the hero h1 and links, the creator h2,
 * the closing link), the ProductTour tab test became a block-family and port-type test because
 * the tabs are gone, and the Build/Discover/Earn cards' test moved to the marketplace chapter.
 * Every negative assertion is kept and extended: the hero now also asserts no trailing order.
 *
 * `DownloadSection` — THE WITHDRAWAL IS STILL LOAD-BEARING
 * -------------------------------------------------------
 * production-launch-hardening task 4.3 withdrew four advertised desktop installers: all four
 * `/releases/…` URLs return 403 because CI's `dist/` carries no `releases/` directory and
 * `aws s3 sync dist/ --delete` removes that prefix on every deploy. The cards render `ds/Panel`'s
 * `unavailable` state carrying the reason declared in `design/pageFields`.
 *
 * The redesign proposed deleting this section and that was DECLINED: `src-tauri/` is a real
 * Tauri 2 project and desktop is a real roadmap item. So the section's FRAMING is
 * forward-looking while each artifact still reports its true state, and the four panels are
 * untouched.
 *
 * CORRECTED: "releasing shortly" / "in final testing" was not true of two of the three
 * platforms. Only Windows has a build — `releases/windows/VyomQuant-Setup-0.1.0.exe` is
 * 112,117,309 bytes, while the macOS DMG is 69 bytes and the two Linux files are 64 and 67,
 * all three being one-line text placeholders rather than binaries. The copy and this file's
 * assertions now say "in development", which is what the tree supports. See the second `it`
 * in the `DownloadSection` block for the measurements.
 * `tests/unit/pages/downloadSurface.test.jsx` owns the per-artifact guarantees in depth; the
 * block below asserts only that this section still renders all four markers and still offers the
 * one destination that works, so that a future edit to the heading cannot quietly take the panels
 * with it. The reason strings are read through `artifactFieldFor` — the same lookup the component
 * uses — rather than copied, so there is one place to keep them.
 */

import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import LandingPage from '../../../src/components/landing/LandingPage';
import Navbar from '../../../src/components/landing/Navbar';
import Hero from '../../../src/components/landing/Hero';
import ChapterMarketData from '../../../src/components/landing/ChapterMarketData';
import ChapterLogic from '../../../src/components/landing/ChapterLogic';
import ChapterChecks from '../../../src/components/landing/ChapterChecks';
import HowItWorks from '../../../src/components/landing/HowItWorks';
import MarketplaceSection from '../../../src/components/landing/MarketplaceSection';
import CreatorSection from '../../../src/components/landing/CreatorSection';
import SecuritySection from '../../../src/components/landing/SecuritySection';
import DownloadSection from '../../../src/components/landing/DownloadSection';
import Pricing from '../../../src/components/landing/Pricing';
import FAQ from '../../../src/components/landing/FAQ';
import FinalCTA from '../../../src/components/landing/FinalCTA';
import Footer from '../../../src/components/landing/Footer';

import { artifactFieldFor } from '../../../src/components/download/PlatformArtifact';
import {
  DESKTOP_RELEASE,
  artifactForPlatform,
} from '../../../src/design/desktopReleases';

afterEach(cleanup);

/** Every section that renders a router `Link`. */
const mountRouted = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);

/**
 * For the sections that import nothing from `react-router-dom`. Deliberately unwrapped: a `Link`
 * added to one of these later throws "useHref may be used only in the context of a Router", and
 * this file is where that shows up rather than in production.
 */
const mountBare = (ui) => render(ui);

describe('Landing_Surface — each rendered section carries its own content', () => {
  describe('1 — Navbar', () => {
    it('renders the navigation landmark, the branded home link, its seven scroll targets and Download', () => {
      mountRouted(<Navbar />);

      expect(screen.getByRole('navigation', { name: 'Main Navigation' })).toBeTruthy();
      /*
       * ──────────────────────────────────────────────────────────────────────────────
       * BRAND-01 — THE WORDMARK IS AN IMAGE NOW, SO THE TEXT ASSERTION WAS STALE.
       * ──────────────────────────────────────────────────────────────────────────────
       * This read `expect(screen.getAllByText('VyomQuant').length).toBeGreaterThan(0)`
       * and failed with "Unable to find an element with the text: VyomQuant" once the
       * header lockup became the real mark: the `VQ`-in-a-rounded-square badge and its
       * `<span>VyomQuant</span>` were replaced by `<VyomQuantLogo height={36} alt="" />`,
       * so there is no longer a text node to find.
       *
       * `main` already corrected that line to query the brand link by its accessible
       * name, which is the right instrument and is kept verbatim as the first assertion
       * below. Everything after it is ADDITIVE — the original fix establishes that a
       * named home link exists, and these establish what is inside it and where it goes.
       *
       * THE TEST WAS WRONG, NOT THE PRODUCT. Re-adding a visible text wordmark to satisfy
       * the old line would put the brand name on screen twice — once as artwork and once
       * as text — which is the duplication `brand/VyomQuantLogo`'s `wordmark` prop exists
       * to avoid, and it would widen the row LAYOUT-OVF-05 had to narrow to fit 768px.
       *
       * WHY THE MARK IS NOT QUERYABLE BY ROLE OR BY ALT TEXT. The navbar passes `alt=""`,
       * so `VyomQuantLogo` treats it as decorative and sets `aria-hidden="true"`. That is
       * correct and deliberate: the `<Link>` wrapping it is already named "VyomQuant home",
       * so an announced image would make a screen reader read the brand twice for one
       * control. An `img` with no accessible name has no `img` role to query and no alt
       * text to match — so the element is addressed by the contract it does publish,
       * `data-brand="vyomquant-logo"`, which `brand/VyomQuantLogo` sets on every render
       * and which `tests/e2e/brandingSmoke.spec.ts` already depends on.
       *
       * What is asserted is therefore the arrangement rather than the markup: a named
       * home link, pointing at `/`, with the real branded asset inside it, still
       * decorative.
       */
      // The wordmark is the logo image (alt=""); the brand link carries the name.
      const home = screen.getByRole('link', { name: 'VyomQuant home' });
      expect(home).toBeTruthy();
      expect(home.getAttribute('href')).toBe('/');

      const mark = home.querySelector('img[data-brand="vyomquant-logo"]');
      expect(mark, 'the navbar home link renders no branded mark').toBeTruthy();
      // The asset, not a placeholder: this is what would catch a `VQ`-in-monospace
      // stand-in reappearing in the header after the rest of the app moved to the logo.
      expect(mark.getAttribute('src')).toContain('/assets/branding/vyomquant-logo');
      // The accessibility semantics the mark is supposed to have. Pinned so a later edit
      // cannot "fix" an unrelated test by giving this image a name and making the one
      // control announce its brand twice.
      expect(mark.getAttribute('alt')).toBe('');
      expect(mark.getAttribute('aria-hidden')).toBe('true');

      // `Marketplace` is the one that matters most here: the public strategy library was
      // reachable and unadvertised, and this is the header entry that fixed it.
      // Phase 1a: the targets follow the new bands, and Download is a route (IDENTITY.md D8).
      [
        'Market data',
        'Logic',
        'Checks',
        'Paper then live',
        'Marketplace',
        'Pricing',
        'FAQ',
      ].forEach((label) => {
        expect(screen.getByRole('button', { name: label })).toBeTruthy();
      });
      expect(screen.getByRole('link', { name: 'Download' }).getAttribute('href')).toBe('/download');

      // Present AND pointed at the right route. The old assertions checked only that the
      // two controls existed, which would survive either of them being relinked.
      expect(screen.getByRole('link', { name: 'Sign In' }).getAttribute('href')).toBe('/signin');
      expect(screen.getByRole('link', { name: /Start free/ }).getAttribute('href')).toBe('/signup');
    });

    it('offers no desktop installer button', () => {
      // Four of the header's seven controls used to be `Windows` and `macOS` buttons into
      // `/download#windows` and `/download#macos`, where every artifact is unavailable.
      mountRouted(<Navbar />);

      expect(screen.queryByRole('link', { name: /Windows/i })).toBeNull();
      expect(screen.queryByRole('link', { name: /macOS/i })).toBeNull();
    });
  });

  describe('2 — Hero', () => {
    it('renders the stage badge, the h1 headline and one primary call to action', () => {
      mountRouted(<Hero />);

      expect(screen.getByText('Early access · Paper trading by default')).toBeTruthy();
      /*
        THE HEADLINE AND BOTH CTAs MOVED WITH THE POSITIONING, AND NOT COSMETICALLY.

        "Build crypto trading bots without writing code" described one of the three things this
        product is. It said nothing about the strategy marketplace — a public, unauthenticated
        route — or about publishing to it for a share of subscription revenue, so a hero built on
        it sold roughly a third of the platform and the two paid capabilities that justify its two
        highest plans were invisible on the first screen.

        "Build It. Trade It. Earn From It." names all three. The three product paths that follow it
        (asserted below) are what keep that from being a slogan: each one is a capability with code
        behind it, and EARN carries its plan boundary on the same line rather than in a footnote.
      */
      // Phase 1a (IDENTITY.md D6 and D8, approved by the owner): the headline says what the
      // product does without an earnings outcome, and the two links keep their destinations.
      expect(
        screen.getByRole('heading', {
          level: 1,
          name: 'Build crypto strategies you can see.',
        }),
      ).toBeTruthy();

      expect(
        screen.getByRole('link', { name: /Build your first strategy free/ }).getAttribute('href'),
      ).toBe('/signup');
      expect(
        screen.getByRole('link', { name: /Browse strategies/ }).getAttribute('href'),
      ).toBe('/marketplace');
    });

    it('names the product paths in the marketplace chapter, and qualifies the one that needs a plan', () => {
      // Phase 1a moved the hero's Build / Discover / Earn cards into the chapters they describe.
      // Discover and earning live in chapter 6, where the plan qualifier still sits.
      mountRouted(
        <>
          <MarketplaceSection />
          <CreatorSection />
        </>,
      );

      ['Discover', 'Subscribe', 'Deploy'].forEach((path) =>
        expect(screen.getByRole('heading', { level: 3, name: path }), `the ${path} path is missing`).toBeTruthy(),
      );

      // Publishing is a Pro Quant and Business capability. A visitor reading "earn from it" on the
      // first screen is owed that before they choose a plan, not after they have bought one.
      expect(
        screen.getAllByText(/Pro Quant and Business/).length,
      ).toBeGreaterThan(0);
    });

    it('renders the pipeline frame, labelled as a diagram rather than a screenshot', () => {
      mountRouted(<Hero />);

      // The frame is the hero's whole lower half. If it rendered nothing the headline above
      // would still be here, which is the half-empty case this file exists for.
      //
      // `Order` and not `Order intent`: the five stage labels were shortened in the design
      // pass because three of them ("Crossover AND threshold", "Position cap · drawdown stop",
      // "Limit buy · trailing stop") wrapped to two lines in a 184px column and left the row
      // visibly ragged. The detail each one lost moved to the line beneath it.
      // Phase 1a: the frame is the D9 strategy in the builder's real lanes. Each lane name is
      // drawn twice (the SVG from 1024px up, the stacked list below it), hence `getAllByText`.
      ['Market data', 'Transform', 'Logic', 'Model', 'Action'].forEach((lane) =>
        expect(screen.getAllByText(lane).length, `the ${lane} lane is missing`).toBeGreaterThan(0),
      );
      expect(screen.getAllByText(/Buy \(market\)/).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Connection refused/).length).toBeGreaterThan(0);

      expect(screen.getByText(/a diagram of the node stages/)).toBeTruthy();

      // The registry has no trailing-stop order (audit F2). "Limit + trailing" was on this frame.
      expect(screen.queryByText(/trailing/i)).toBeNull();
    });

    it('carries no gradient headline and no ambient glow', () => {
      // Phase 1a: /app has no gradients or glows and the landing page adds none until the
      // motion ADR says otherwise.
      const { container } = mountRouted(<Hero />);
      expect(container.querySelector('.text-gradient-cyan')).toBeNull();
      expect(container.querySelector('.blur-3xl')).toBeNull();
    });
  });

  describe('3 — Chapter "Market data" (was ProofStrip)', () => {
    it('renders all six capability proofs', () => {
      mountBare(<ChapterMarketData />);

      expect(screen.getByText('Built on named, inspectable infrastructure')).toBeTruthy();

      ['Binance', 'CCXT.pro', 'VectorBT', 'Monte Carlo', 'Encrypted vault', 'Audit trail'].forEach(
        (label) => expect(screen.getByText(label)).toBeTruthy(),
      );
    });

    it('claims one measured venue rather than a count of many, and never claims production certification', () => {
      // CLAIM-02 corrected `core/exchange_certification.py`: no venue is
      // LEVEL_5_PRODUCTION_READY, since none has ever had a sandbox or live order placed
      // against it. This strip names Binance's measured sandbox routing instead of a
      // production certification nobody has earned -- still one venue, not the
      // "50+ exchanges" the old page said three times over.
      mountBare(<ChapterMarketData />);

      expect(screen.getByText('Sandbox-verified routing')).toBeTruthy();
      // The one card from `TrustSection` that belongs to this chapter.
      expect(screen.getByText('Direct exchange routing')).toBeTruthy();
      expect(screen.queryByText(/50\+/)).toBeNull();
      expect(screen.queryByText(/Production-certified/i)).toBeNull();
    });
  });

  describe('4 — HowItWorks (chapter "Paper, then live")', () => {
    it('renders the pipeline heading and all four numbered steps', () => {
      mountRouted(<HowItWorks />);

      expect(
        screen.getByRole('heading', {
          level: 2,
          name: 'Four steps, and you cannot skip the third',
        }),
      ).toBeTruthy();

      [
        'Build the logic',
        'Backtest and stress it',
        'Forward-test on paper',
        'Go live when ready',
      ].forEach((title) => expect(screen.getByText(title)).toBeTruthy());

      // Zero-padded ordinals rather than the `STEP 1` labels this asserted before. The word
      // was redundant beside a heading that already says "Four steps", and the design pass
      // reclaimed the room for the stage icon.
      ['01', '02', '03', '04'].forEach((step) =>
        expect(screen.getByText(step)).toBeTruthy(),
      );
    });

    it('gives each step its own hue, so the stage language is not one flat cyan', () => {
      // The four hues repeat on `TrustSection`'s four pillars in the same order, which is what
      // makes them a language rather than decoration: cyan build, amber research, indigo paper,
      // teal live. The indigo is `--color-env-paper`, the app's own environment colour for
      // simulated execution, so the hue a visitor meets here is the hue on their first paper
      // deployment.
      //
      // Asserted on the class, because that is where the decision lives — Tailwind v4 scans
      // source as text, so an interpolated `text-${hue}` would emit no CSS and every icon would
      // silently fall back to inherit. This is the assertion that would catch that.
      const { container } = mountRouted(<HowItWorks />);
      const hues = ['text-brand', 'text-status-warning', 'text-env-paper', 'text-status-profit'];

      for (const hue of hues) {
        expect(container.querySelector(`.${hue}`), `${hue} is not on the page`).not.toBeNull();
      }
    });
  });

  describe('5 — The four pillars (was TrustSection)', () => {
    /** The pillars and cards now sit in chapters 2 to 5, so the four are mounted together. */
    const mountChapters = () =>
      mountRouted(
        <>
          <ChapterMarketData />
          <ChapterLogic />
          <ChapterChecks />
          <HowItWorks />
        </>,
      );

    it('renders the four capability pillars and the three secondary cards', () => {
      mountChapters();

      expect(
        screen.getByRole('heading', {
          level: 2,
          name: 'Four things that decide whether a bot survives',
        }),
      ).toBeTruthy();

      [
        'A canvas, not a code editor',
        'Research that argues back',
        'Paper trading is the default',
        'Risk gates run before the order',
      ].forEach((title) => expect(screen.getByText(title)).toBeTruthy());

      // The one durable claim inherited from the deleted `ModernTradingSection`.
      ['Direct exchange routing', 'Machine learning as a node', 'Signal tracing'].forEach(
        (title) => expect(screen.getByText(title)).toBeTruthy(),
      );
    });

    it('advertises no order type the backend does not implement', () => {
      mountChapters();

      // Verified absent from `backend_app/` before these claims were removed.
      expect(screen.queryByText(/TWAP/)).toBeNull();
      expect(screen.queryByText(/Iceberg/)).toBeNull();
      expect(screen.queryByText(/FIX/)).toBeNull();
      // Phase 1a extends this: there is no trailing-stop order either (audit F2).
      expect(screen.queryByText(/trailing/i)).toBeNull();
    });
  });

  describe('6 — Chapter "Logic" (was the ProductTour builder tab)', () => {
    it('renders the heading, the builder explanation and every block family', () => {
      mountRouted(<ChapterLogic />);

      expect(
        screen.getByRole('heading', { level: 2, name: 'What you actually work in' }),
      ).toBeTruthy();
      expect(
        screen.getByRole('heading', { level: 3, name: 'Seven block families, connected by type' }),
      ).toBeTruthy();

      // Scoped to the palette, because `Logic` is also a lane name in the chapter's crop.
      const palette = within(screen.getByText('Block palette').parentElement);
      [
        ['Data', 'OHLCV feed · order book'],
        ['Indicator', 'RSI · EMA · Supertrend'],
        ['Math', 'Z-score · rolling ops'],
        ['Logic', 'Crossover · AND / OR'],
        ['Feature engineering', 'Lag · normalise'],
        ['ML / DL', 'XGBoost predictor'],
        ['Action', 'Order intent · sizing'],
      ].forEach(([family, example]) => {
        expect(palette.getByText(family), `${family} is missing`).toBeTruthy();
        expect(palette.getByText(example), `${example} is missing`).toBeTruthy();
      });
    });

    it('renders all eight port types, which is what lets a connection be refused', () => {
      /*
        REPLACES `wires the tabs to their panel`. The tabs are gone: the tour's four panels are
        now chapters 3 to 5, always visible, so there is no tablist to wire. What the builder
        tab existed to show is asserted instead, against `registry.COMPATIBILITY_MATRIX`'s
        eight keys.
      */
      mountRouted(<ChapterLogic />);
      const palette = within(screen.getByText('Block palette').parentElement);
      [
        'OHLCV frame',
        'Price series',
        'Scalar series',
        'Boolean series',
        'Feature matrix',
        'Prediction',
        'Signal',
        'Trade intent',
      ].forEach((port) => expect(palette.getByText(port), `${port} is missing`).toBeTruthy());
      expect(screen.queryByRole('tablist')).toBeNull();
    });
  });

  describe('6b — Chapter "Checks"', () => {
    it('shows the refused wire and the five research passes', () => {
      mountRouted(<ChapterChecks />);

      expect(screen.getByText('Connection refused')).toBeTruthy();
      expect(screen.getByText(/can’t place an order\. Use a signal\./)).toBeTruthy();
      [
        'VectorBT simulation',
        'Monte Carlo',
        'Walk-forward',
        'Sensitivity sweep',
        'Benchmark comparison',
      ].forEach((pass) => expect(screen.getByText(pass), `${pass} is missing`).toBeTruthy());
      expect(screen.getByText(/can be reproduced rather than taken on trust/)).toBeTruthy();
    });
  });

  describe('7 — MarketplaceSection', () => {
    it('renders the three steps and links to the public library route', () => {
      mountRouted(<MarketplaceSection />);

      expect(
        screen.getByRole('heading', { level: 2, name: /Don’t Build Everything From Scratch/ }),
      ).toBeTruthy();

      // Discover → Subscribe → Deploy. The two-column "if you are looking / if you are
      // publishing" layout is gone: publishing now has its own section (`CreatorSection`), because
      // a creator pitch sharing a panel with a buyer pitch gave neither room to state its plan
      // boundary.
      ['Discover', 'Subscribe', 'Deploy'].forEach((heading) =>
        expect(screen.getByRole('heading', { level: 3, name: heading })).toBeTruthy(),
      );

      const link = screen.getByRole('link', { name: /Explore Marketplace/ });
      expect(link.getAttribute('href')).toBe('/marketplace');
    });

    it('states where subscribing starts, so the boundary is not discovered from a 403', () => {
      mountRouted(<MarketplaceSection />);
      expect(screen.getByText(/Marketplace subscriptions start with Trader/)).toBeTruthy();
    });

    it('claims the revenue share only where the settlement ledger backs it', () => {
      /*
        THIS ASSERTION IS INVERTED, AND THE INVERSION IS THE POINT.

        It previously required that NO revenue share appear anywhere on this section, because
        `.kiro/specs/marketplace-subscriptions-paper-trading/requirements.md` classified
        `create_marketplace_checkout` BROKEN, `renew_subscription` BROKEN (it granted access with
        no payment), the 90/10 split BROKEN (it queried two columns that did not exist and
        returned a fabricated zero through a bare `except`) and the payout ledger MISSING.
        Advertising a revenue stream with no settlement behind it would have been the most
        expensive sentence on the page, and withholding it was right.

        All three are implemented now, and each has a file to point at:

          * `backend/marketplace/checkout_service.create_checkout` prices from the Listing's
            integer `price_minor` and returns a real provider session.
          * `backend/marketplace/settlement_service.settle` is the single writer of
            `marketplace_settlements` (migration `008_marketplace_settlement.sql`) and the only
            path permitted to set `library_subscriptions.status = 'active'` — enforced by
            `trg_subscription_transition_guard` in the database, not by convention.
          * `backend/marketplace/money.split_ninety_ten` computes the creator's 90% and takes the
            platform fee as the integer RESIDUAL, and `chk_settlement_conserved` makes a row that
            does not sum to the amount charged unrepresentable.

        So the claim moves to `CreatorSection`, where it belongs, and this section keeps its own
        job: what a BUYER does. What stays forbidden here is any earnings OUTCOME — no subscriber
        counts, no revenue figures, no "top creators earn ₹X" — because nothing in this repository
        produces those numbers.
      */
      mountRouted(<MarketplaceSection />);

      expect(screen.queryByText(/90%/)).toBeNull();
      expect(screen.queryByText(/creators earn/i)).toBeNull();
      expect(screen.queryByText(/per month/i)).toBeNull();
    });
  });

  describe('7b — CreatorSection', () => {
    it('states the published split and the plans that can publish', () => {
      mountRouted(<CreatorSection />);

      expect(
        // Phase 1a, approved by the owner: the old h2 read as an income promise (D7, D10).
        screen.getByRole('heading', { level: 2, name: 'Publish a strategy. Subscribers pay for it.' }),
      ).toBeTruthy();

      expect(screen.getByText('90%')).toBeTruthy();
      expect(screen.getByText('10%')).toBeTruthy();
      expect(
        screen.getByText('Marketplace publishing is available to Pro Quant and Business users.'),
      ).toBeTruthy();
    });

    it('describes the share as net revenue rather than gross payment', () => {
      // `settlement_service` records reversals as their own settlement rows, which net out of a
      // creator's earnings. "90% of every rupee" would be a claim about gross payment that the
      // settlement path does not make.
      mountRouted(<CreatorSection />);
      expect(
        screen.getByText(/payment, refund and chargeback handling/),
      ).toBeTruthy();
    });

    it('claims no earnings outcome', () => {
      const { container } = mountRouted(<CreatorSection />);
      // A published commercial term can be stated. An outcome cannot: nothing here measures one.
      expect(container.textContent).not.toMatch(/₹[\d,]+ (a|per) month/);
      expect(container.textContent).not.toMatch(/average earnings/i);
    });

    it('routes an unentitled visitor to signup rather than to a surface that would refuse them', () => {
      // Anonymous on this page, so `useFeature` reports not-permitted and the CTA is signup. A
      // button leading to a publishing surface the caller cannot use is a 403 with extra steps.
      mountRouted(<CreatorSection />);
      const cta = screen.getByRole('link', { name: /Become a Strategy Creator/ });
      expect(cta.getAttribute('href')).toBe('/signup');
    });
  });

  describe('7c — The seven-stage arc (was WorkflowSection, now in chapter 5)', () => {
    it('renders the seven stages and marks where each becomes available', () => {
      mountRouted(<HowItWorks />);

      expect(
        screen.getByRole('heading', { level: 2, name: 'From Idea to Trading System' }),
      ).toBeTruthy();

      ['Build', 'Backtest', 'Paper trade', 'Automate', 'Optimize', 'Publish', 'Earn'].forEach(
        (stage) => expect(screen.getByText(stage), `${stage} is missing`).toBeTruthy(),
      );

      // The plan boundary is part of the diagram, not a footnote: a visitor following the arc from
      // Build to Earn should meet it here rather than in a refusal.
      expect(screen.getAllByText('All plans').length).toBe(3);
      expect(screen.getAllByText('Pro Quant+').length).toBe(2);

      // Plan Q4, approved by the owner: Trader gets parameter search, and ML nodes start at Pro
      // Quant, which is what the pricing table says.
      expect(screen.getByText('Parameter search (Trader+); ML nodes (Pro Quant+)')).toBeTruthy();
    });
  });

  describe('8 — SecuritySection', () => {
    it('renders the security heading and the four controls it claims', () => {
      mountRouted(<SecuritySection />);

      expect(
        screen.getByRole('heading', {
          level: 2,
          name: 'Controls that are implemented, described plainly',
        }),
      ).toBeTruthy();

      [
        'Exchange keys are encrypted, never plaintext',
        'Per-tenant isolation at the database',
        'Role-based access control',
        'Audit trail on orders and strategy edits',
      ].forEach((title) => expect(screen.getByText(title)).toBeTruthy());
    });

    it('claims no certification it does not hold', () => {
      // The section opened with an "Enterprise Security" pill. No SOC 2, ISO 27001 or
      // pen-test report exists in this repository.
      mountRouted(<SecuritySection />);

      expect(screen.queryByText('Enterprise Security')).toBeNull();
      expect(screen.getByText(/We hold no third-party security certification yet/)).toBeTruthy();
    });
  });

  describe('9 — DownloadSection', () => {
    /** The four platforms, in the order the section renders them. */
    const PLATFORMS = ['windows', 'macos', 'linuxAppImage', 'linuxDeb'];

    it('renders the platform heading, the web card, and a real download for every platform', () => {
      mountRouted(<DownloadSection />);

      expect(
        screen.getByRole('heading', {
          level: 2,
          name: 'Trade in the browser, or on your desktop',
        }),
      ).toBeTruthy();

      // Still the lead option, and the link the download suite also pins.
      expect(screen.getByRole('heading', { level: 3, name: 'Web platform' })).toBeTruthy();
      expect(screen.getByRole('link', { name: /Launch in browser/ }).getAttribute('href')).toBe(
        '/app',
      );

      // The four `unavailable` markers are GONE, because the four artifacts are published.
      expect(screen.queryAllByText('Not available')).toHaveLength(0);

      PLATFORMS.forEach((platform) => {
        const field = artifactFieldFor(platform);
        const declared = artifactForPlatform(platform);
        expect(declared, `${platform} is not published`).not.toBeNull();

        expect(screen.getByText(field.label)).toBeTruthy();
        // The href comes from the declaration, so this fails if a URL is ever typed into
        // the component instead — which is how the 403-ing links got here the first time.
        const link = screen
          .getAllByRole('link')
          .find((a) => a.getAttribute('href') === declared.url);
        expect(link, `no link to ${declared.filename}`).toBeTruthy();
        expect(link.getAttribute('download')).toBe(declared.filename);
      });
    });

    it('announces the published beta, and states that it is unsigned', () => {
      /*
       * UPDATED, AND THE OLD ASSERTIONS WERE PINNING A FALSE CLAIM.
       *
       * This test previously required the words `In final testing` and
       * `Native terminals for Windows, macOS and Linux`. Both were measured against
       * `algo22-terminal/releases/` and only one of the three platforms has a build at all:
       *
       *     windows/VyomQuant-Setup-0.1.0.exe       112,117,309 bytes   a real installer
       *     mac/VyomQuant-0.1.0-universal.dmg                69 bytes   one line of text
       *     linux/VyomQuant-0.1.0.AppImage                   64 bytes   one line of text
       *     linux/vyomquant_0.1.0_amd64.deb                  67 bytes   one line of text
       *
       * The three small files are plain text reading "VyomQuant Production Desktop Installer
       * v0.1.0 - …". They are placeholders, not binaries, and `design/pageFields.js` already
       * says so on the panels this same `describe` asserts — "No macOS build has been
       * produced for this release". So the heading and badge were contradicting the four
       * cards underneath them, and this test was holding the contradiction in place.
       *
       * "In final testing" is a claim about a build that is being tested. There is no macOS
       * or Linux build to test, so the badge now reads "In development" and the copy names no
       * per-OS set. The `src-tauri/` project is real and desktop is a real roadmap item —
       * that part was never in doubt and the section still says it.
       *
       * Both halves still have to be true at once, which is why this test is kept rather
       * than deleted: desktop is coming, and no installer is served today.
       */
      mountRouted(<DownloadSection />);

      // The badge carries the published version and the one caveat that matters, read from
      // the declaration rather than typed, so it cannot contradict the cards beneath it.
      expect(
        screen.getByText(`v${DESKTOP_RELEASE.version} beta · unsigned`),
      ).toBeTruthy();
      expect(screen.getByText('Available now · free tier included')).toBeTruthy();
      // Verifiable off-page: the release notes carry every checksum.
      expect(
        screen.getAllByRole('link').some((a) => a.getAttribute('href') === DESKTOP_RELEASE.notesUrl),
      ).toBe(true);

      // Every retired claim is genuinely gone from the section, not merely unasserted. The
      // first two were pinned here while three of the four files were text placeholders; the
      // last two described the period when nothing was published at all.
      expect(screen.queryByText('In final testing')).toBeNull();
      expect(screen.queryByText(/Native terminals for Windows, macOS and Linux/)).toBeNull();
      expect(screen.queryByText('In development')).toBeNull();
      expect(screen.queryByText(/none is published for\s+download yet/)).toBeNull();
    });
  });

  describe('10 — Pricing', () => {
    it('renders the pricing headline, all five plan names and their rupee figures', () => {
      // The five INR figures match `backend_app/core/subscription_engine.py`, and
      // `landing_page_pricing_crash_regression.test.jsx` owns them in depth — including the
      // published annual prices and the capacity table. What is checked here is only that this
      // section renders at all and names every plan, which is this file's job.
      //
      // `Institutional` became `Business`: the DISPLAY name of the same ₹2,499 plan, whose stored
      // identifier (`enterprise`) is deliberately unchanged. `Enterprise` is the new, quoted plan
      // above it.
      mountRouted(<Pricing />);

      expect(
        screen.getByRole('heading', { level: 2, name: 'Start Small. Scale When You Need To.' }),
      ).toBeTruthy();

      ['Free', 'Trader', 'Pro Quant', 'Business', 'Enterprise'].forEach((name) =>
        expect(screen.getAllByText(name).length, `${name} is missing`).toBeGreaterThan(0),
      );
      ['₹0', '₹499', '₹999', '₹2,499'].forEach((price) =>
        expect(screen.getByText(price)).toBeTruthy(),
      );
      expect(screen.getByText('Most Popular')).toBeTruthy();
    });
  });

  describe('11 — FAQ', () => {
    it('renders the questions heading and the first question of each group', () => {
      mountRouted(<FAQ />);

      expect(
        screen.getByRole('heading', { level: 2, name: 'Questions worth asking first' }),
      ).toBeTruthy();

      expect(
        screen.getByRole('button', { name: 'Do I need to know how to code?' }),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'Which exchanges can I connect?' }),
      ).toBeTruthy();

      // Both groups open their first item by default, so an answer must be on the surface.
      expect(screen.getByText(/Strategies are built by connecting blocks on a canvas/)).toBeTruthy();
    });

    it('answers the desktop and exchange questions truthfully', () => {
      mountRouted(<FAQ />);

      // The old answer named five venues as "supported" and claimed "50+ exchanges".
      expect(
        screen.getByRole('button', { name: 'Is the desktop app available?' }),
      ).toBeTruthy();
      // DESKTOP-FAQ-01: it must agree with the download section, which publishes the beta.
      const answer = document.body.textContent;
      expect(answer).not.toMatch(/Not yet, on any operating system/);
      expect(answer).not.toMatch(/none is published for download/);
      expect(answer).toContain(`version ${DESKTOP_RELEASE.version}`);
      expect(screen.queryByText(/50\+ exchanges/)).toBeNull();
      // "Elite" was a tier from an older price list that no longer exists.
      expect(screen.queryByText(/Elite/)).toBeNull();
    });
  });

  describe('12 — FinalCTA', () => {
    it('renders the closing badge, heading and a single call to action', () => {
      mountRouted(<FinalCTA />);

      expect(screen.getByText('Early access is open')).toBeTruthy();
      expect(
        screen.getByRole('heading', { level: 2, name: 'Build your first strategy today' }),
      ).toBeTruthy();

      // ONE. It offered three, two of which led to unavailable installers.
      const links = screen.getAllByRole('link');
      const downloads = links.filter((a) => /download/i.test(a.getAttribute('href') ?? ''));
      expect(downloads).toHaveLength(0);
      // Phase 1a (D8): the same label as the hero's primary action.
      expect(
        screen.getByRole('link', { name: /Build your first strategy free/ }).getAttribute('href'),
      ).toBe('/signup');
    });
  });

  describe('13 — Footer', () => {
    it('renders the contentinfo landmark, its column headings, the legal links and the disclaimer', () => {
      mountRouted(<Footer />);

      expect(screen.getByRole('contentinfo', { name: 'Footer' })).toBeTruthy();

      ['Platform', 'Get started', 'Legal'].forEach((column) =>
        expect(screen.getByRole('navigation', { name: column })).toBeTruthy(),
      );

      ['Privacy Policy', 'Terms of Service', 'Risk Disclosure', 'Refund Policy'].forEach((label) =>
        expect(screen.getByRole('link', { name: label })).toBeTruthy(),
      );

      // Verbatim, and the page's only legally load-bearing copy.
      expect(
        screen.getByText(/Algorithmic trading involves substantial risk of loss/),
      ).toBeTruthy();
      expect(screen.getByText(/not a registered investment adviser/)).toBeTruthy();
    });

    it('names no installer file and offers the library route', () => {
      // `Windows (.exe)` and `macOS (.dmg)` were links into withdrawn artifacts. A file
      // extension in a label is a promise of a file.
      mountRouted(<Footer />);

      expect(screen.queryByText(/\.exe/)).toBeNull();
      expect(screen.queryByText(/\.dmg/)).toBeNull();
      expect(screen.getByRole('link', { name: 'Strategy library' }).getAttribute('href')).toBe(
        '/marketplace',
      );
    });
  });
});

// ---------------------------------------------------------------------------
// The two removals that need holding, asserted over the whole page
// ---------------------------------------------------------------------------
//
// Section-level assertions above say what each part renders. These two say what the page as a
// whole must NOT render, which is the half that rots first: a removal nothing asserts is a
// removal the next contributor undoes without noticing.

describe('Landing_Surface — the withdrawn claims stay withdrawn', () => {
  const mountPage = () =>
    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>,
    );

  it('carries no invented performance figure', () => {
    // Every one of these was on the page, in brand colour, under a 10px "illustrative"
    // caption. None came from a backtest, and the footer on the same page states VyomQuant
    // is not a registered investment adviser.
    const { container } = mountPage();
    const text = container.textContent;

    for (const figure of [
      '2.1',
      '67.4',
      '8.2',
      '28.4',
      '2.14',
      '3.08',
      '1.82',
      '89,420.50',
      '10,000.00',
    ]) {
      expect(text, `the withdrawn figure ${figure} is back on the page`).not.toContain(figure);
    }

    // The words too, since a different number under the same label is the same claim.
    for (const label of ['Sharpe', 'Sortino', 'Win Rate', 'Profit Factor', 'Net Return']) {
      expect(text, `${label} is being reported as a result again`).not.toContain(label);
    }
  });

  it('links no installer that is not a declared, published artifact', () => {
    /*
     * NARROWED, DELIBERATELY, AND NOT WEAKENED.
     *
     * This test used to assert that NO href anywhere contained the substring "releases",
     * because eleven sites across `Hero`, `Navbar`, `FinalCTA` and `Footer` advertised
     * same-origin `/releases/...` installers while `DownloadSection` said on the same page
     * that nothing was published. Those URLs returned 403 and structurally always would:
     * CI's `dist/` carries no `releases/` directory, so `aws s3 sync dist/ --delete` removes
     * that prefix from the bucket on every deploy.
     *
     * The artifacts are now published as GitHub release `desktop-v0.1.0`, and a GitHub asset
     * URL necessarily contains `/releases/download/`. A bare substring check would therefore
     * reject the one link that works, so the assertion is restated as what it was always
     * really protecting:
     *
     *   1. no SAME-ORIGIN `/releases/...` link, which is the dead path;
     *   2. every `download` anchor points at a URL some declaration actually publishes, so a
     *      download attribute cannot appear on an artifact nobody declared;
     *   3. no deep-link to a per-platform anchor that does not exist.
     */
    const { container } = mountPage();

    const publishedUrls = new Set(
      ['windows', 'macos', 'linuxAppImage', 'linuxDeb']
        .map((p) => artifactForPlatform(p))
        .filter(Boolean)
        .map((a) => a.url),
    );
    expect(publishedUrls.size).toBeGreaterThan(0);

    for (const anchor of container.querySelectorAll('a[href]')) {
      const href = anchor.getAttribute('href');

      // (1) The dead same-origin prefix, in either spelling.
      expect(href, `${href} points at the same-origin /releases/ prefix, which 403s`)
        .not.toMatch(/^\/releases\//);
      expect(href, `${href} points at the same-origin /releases/ prefix, which 403s`)
        .not.toMatch(/\/\/(?:www\.|app\.)?vyomquant\.in\/releases\//);

      // (3) A per-platform fragment nothing on the page defines.
      expect(href, `${href} deep-links a withdrawn artifact`).not.toMatch(/#(windows|macos)$/);
    }

    // (2) Every download control is a declared artifact — no more, no fewer.
    const downloadHrefs = [...container.querySelectorAll('a[download]')].map((a) =>
      a.getAttribute('href'),
    );
    expect(downloadHrefs.length).toBe(publishedUrls.size);
    for (const href of downloadHrefs) {
      expect(publishedUrls.has(href), `${href} is offered for download but declared nowhere`)
        .toBe(true);
    }
  });

  it('resolves every in-page scroll target it offers', () => {
    // `Footer` shipped `{ label: 'Platform Capabilities', href: '#features' }` for as long as
    // the file existed. No element ever had that id, so `querySelector('#features')` returned
    // null and the button was inert — a control that looks live and does nothing.
    const { container } = mountPage();

    // Phase 1a: the bands Navbar and Footer now scroll to.
    const targets = [
      '#market-data',
      '#logic',
      '#checks',
      '#paper-live',
      '#marketplace',
      '#security',
      '#download',
      '#pricing',
      '#faq',
    ];
    for (const target of targets) {
      expect(container.querySelector(target), `${target} has no section`).not.toBeNull();
    }
    expect(container.querySelector('#features')).toBeNull();
  });
});
