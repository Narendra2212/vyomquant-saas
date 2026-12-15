/**
 * â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
 * a11yRatchet.spec.ts â€” the runtime accessibility ratchet (@a11y)
 * â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
 *
 * A11Y-01. Requirements 18.1, 18.4. design.md Â§11.7, Â§19.
 *
 * â•â•â• WHY THIS EXISTS WHEN `a11y-ratchet.test.js` ALREADY DOES â•â•â•
 *
 * `tests/unit/guards/a11y-ratchet.test.js` is a STATIC ratchet: it runs the project's own
 * ESLint over `src/components/ds/**`, `src/pages/**`, `src/components/landing/**` and
 * `src/components/legal/**`, and holds every one of them at exactly zero `jsx-a11y` findings
 * with an empty waiver list. That debt is cleared and it stays cleared.
 *
 * It cannot see the class of defect this file exists for, and the four that shipped in
 * A11Y-01 are the proof:
 *
 *   * A `<select>` with no `<label>`, no `aria-label` and no `aria-labelledby` has no
 *     accessible name. `jsx-a11y` has no rule for it â€” `label-has-associated-control` fires
 *     on a `<label>` that labels nothing, not on a control that nothing labels. Three of
 *     these shipped on `/app/support` and axe reported them as CRITICAL.
 *   * An icon-only `<button>` with no name is the same gap, and one shipped on the same page.
 *   * CONTRAST cannot be linted at all. It is a function of the computed foreground, the
 *     computed background of whatever is actually painted behind it, the font size and the
 *     weight â€” four facts that exist only once a browser has laid the page out. The four
 *     instances fixed in A11Y-01 were `--color-content-muted` at 4.46:1, which `tokens.css`
 *     declares NON-TEXT ONLY and whose documented 4.8:1 was measured against a different
 *     surface (the panel, not the canvas).
 *   * A 14x14 hit area is geometry, and jsdom has none.
 *
 * So: lint holds the markup, this holds the rendered page. Neither replaces the other, and
 * the division is the same one `11-layout.yml` records for LAYOUT-01.
 *
 * â•â•â• THE BACKEND IS SIMPLY ABSENT, AND IS NOT INTERCEPTED â•â•â•
 *
 * No backend runs, so every `/api/**` call fails the same way on every run and each route
 * renders its unreachable-backend state. That is deterministic without this file doing
 * anything, and it is the same footing `11-layout.yml` already measures on.
 *
 * AN EARLIER VERSION BLOCKED THE CALLS WITH `page.route(â€¦, r => r.abort())`, reaching for
 * determinism it already had, and the shell never rendered at all: `main#main-content` timed
 * out after 180s on the first route and the other thirty did not run. A network-level abort
 * is not the same event as a connection that is refused, and the difference is enough to
 * stall the gate that fronts the shell. Recorded because it is a tempting change â€” it looks
 * like hardening â€” and it silently measures nothing.
 *
 * WHAT A GREEN RUN THEREFORE DOES NOT COVER, which matters more than what it does: no
 * populated table, no chart with a series, no form holding values, no dialog opened from a
 * row, no live P&L. Those surfaces are NOT measured here and nothing in a pass says they
 * are. It is the state a user with nothing connected sees â€” which is the state all four
 * A11Y-01 defects were in â€” and it is a fraction of the product. Covering the rest needs a
 * session against a seeded environment; this spec honours `TEST_BASE_URL`, so it can be
 * pointed at one without being rewritten.
 *
 * â•â•â• AXE GOES IN THROUGH `addInitScript`, NOT `addScriptTag` â•â•â•
 *
 * The app serves a real CSP with `script-src 'self'` and no `unsafe-inline`. An injected
 * `<script>` is refused by it â€” correctly â€” and the first version of this probe failed on
 * all fifteen routes for exactly that reason. `addInitScript` is delivered over CDP before
 * the page's own scripts run and is not subject to the page's CSP, so the policy under test
 * stays byte-for-byte what a visitor gets. Relaxing the CSP to measure the CSP'd page would
 * have been measuring a different page.
 *
 * â•â•â• EXACT, IN BOTH DIRECTIONS â•â•â•
 *
 * {@link KNOWN} is empty, and an empty list is the end state rather than a placeholder â€” the
 * same shape, and the same argument, as `a11y-ratchet.test.js`'s empty waiver map. A route
 * that gains a violation fails; a route that is recorded as having one and no longer does
 * fails too, so progress has to be written down to count. Do not raise a number to make a
 * run green.
 *
 * â•â•â• PROVEN TO FAIL ON THE DEFECT â•â•â•
 *
 * The only reason to trust a passing run. Reverting ONE of A11Y-01's three Profile chips
 * from `text-content-secondary` to `text-content-muted` failed
 * `/app/profile is accessible and fits its viewport` with:
 *
 *     /app/profile has 1 serious/critical violation node(s), 0 recorded.
 *       serious color-contrast x1
 *           4.46:1 (needs 4.5:1) #6b7280 on #f4f6f8 at 7.5pt (10px)
 *           .flex-wrap.gap-2 > .tracking-wide.gap-1.uppercase:nth-child(2)
 *
 * Restoring it returned all sixteen to green in 1.6 minutes. The ratio, both colours, the
 * font size and the selector are in the message because a contrast failure that names only
 * the rule sends the reader back to reproduce the run.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

import { test, expect, type Page } from '@playwright/test';

/*
 * `axe-core` is a DECLARED devDependency, not the copy `eslint-plugin-jsx-a11y-x` happens to
 * bring in. It was transitive when this file was written and reading it from there would be a
 * gate that silently stops gating the day that plugin changes its own dependency.
 */
const require = createRequire(import.meta.url);
const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

/*
 * A cold Vite dev server compiles the route graph on first request, and this spec visits
 * fifteen routes. Serial, with a suite timeout that absorbs the compile without masking a
 * hang â€” `strategyBuilderLayout.spec.ts`'s reasoning, scaled to the route count.
 */
test.describe.configure({ mode: 'serial', timeout: 600_000 });

/**
 * â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
 * A11Y-03 â€” THE PUBLIC LANDING PAGE IS NOW IN SCOPE
 * â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
 * {@link ROUTES} below is the authenticated shell, and for a long time it was the whole of
 * this gate. `/` was outside it, which is the wrong way round for a measurement of this kind:
 * the landing page is the surface the most people see, the only one reachable without an
 * account, and the one a search engine renders.
 *
 * The omission was not theoretical. Running axe over `/` for the first time found FIVE
 * serious `color-contrast` nodes, all in the light theme, all the same construct â€”
 * `text-status-warning` drawn on `bg-status-warning-wash`, a 10% wash of the same hue:
 *
 *     4.18:1 (needs 4.5:1)  #b45309 on #f1e9e3 at 10px  â€” the "v0.1.6 beta Â· unsigned" badge
 *     4.39:1 (needs 4.5:1)  #b45309 on #f8eee6 at 13px  â€” Ã—3, the platform caveat lines
 *
 * Fixed at the source rather than recorded in {@link KNOWN}: the hue moved to the border and
 * the icon, which are graphical objects held to 3:1, and the text took `content-primary`.
 * `components/download/PlatformArtifact.jsx` carries the reasoning, including why darkening
 * `--color-status-warning` was the wrong instrument. `/` measures zero now.
 *
 * WHY THE PUBLIC PAGE NEEDS ITS OWN BLOCK RATHER THAN A SIXTEENTH ENTRY IN `ROUTES`
 * -------------------------------------------------------------------------------
 * One of the three assertions `measure()` makes does not hold here, and silently relaxing it
 * for every route would have been the cheap way to add `/`.
 *
 * `docScroll` asserts the DOCUMENT does not scroll vertically, because in the authenticated
 * shell `<main>` owns `overflowY: auto` and a document-level scroll means a page sized itself
 * against the viewport â€” LAYOUT-01's signature. The landing page is a long marketing page
 * OUTSIDE the shell: the document scrolling is the entire design. Asserting it there would
 * fail correct behaviour, and deleting the assertion to accommodate `/` would drop a real
 * check on all fifteen shell routes.
 *
 * So the shell block keeps all three assertions unchanged, and the public block asserts the
 * two that transfer: zero serious/critical violations, and no HORIZONTAL overflow.
 *
 * THREE STATES, NOT ONE
 * ---------------------
 * axe measures the DOM as it stands, so a closed menu is a menu it cannot see. `/` is
 * measured at desktop width, at phone width, and at phone width with the navigation sheet
 * OPEN â€” which is the only state in which the mobile navigation's links, its close control
 * and its social row exist to be measured at all.
 */
const PUBLIC_STATES = [
  { label: '/ at 1280x800', viewport: { width: 1280, height: 800 }, openMenu: false },
  { label: '/ at 390x844', viewport: { width: 390, height: 844 }, openMenu: false },
  {
    label: '/ at 390x844 with the navigation sheet open',
    viewport: { width: 390, height: 844 },
    openMenu: true,
  },
] as const;

/** Every route the authenticated shell serves, in `App.jsx`'s order. */
const ROUTES = [
  '/app/dashboard',
  '/app/live-trading',
  '/app/strategies',
  '/app/signal-trace',
  '/app/builder',
  '/app/backtest',
  '/app/marketplace',
  '/app/exchange',
  '/app/risk',
  '/app/billing',
  '/app/profile',
  '/app/trades',
  '/app/paper-trading',
  '/app/support',
  '/app/notifications',
] as const;

/**
 * Routes with a recorded, serious-or-critical violation count, and the reason.
 *
 * EMPTY, and that is the state to keep it in. An entry is a deliberate, reviewable act and
 * needs a sentence saying what the violation is and what clears it â€” a bare number is a
 * number nobody will ever lower. See the header for why it is exact in both directions.
 */
const KNOWN: Readonly<Record<string, { count: number; why: string }>> = Object.freeze({});

/**
 * The tags A11Y-01 was measured against.
 *
 * WCAG 2.2 (`wcag22aa`) is deliberately absent. Its `target-size` rule fires on React Flow's
 * own attribution link inside the builder canvas, which is third-party markup and inline in a
 * sentence â€” so including it would open this gate with an exception for something the project
 * does not own and cannot fix. Add 2.2 when there is a decision about that link, not before.
 */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

type Violation = {
  id: string;
  impact: string;
  nodes: number;
  help: string;
  detail: string[];
};

type Measurement = {
  violations: Violation[];
  hOverflow: number;
  docScroll: number;
};

async function measure(page: Page, route: string): Promise<Measurement> {
  /*
   * The admission route `accountMenuAnchoring.spec.ts` and `strategyBuilderLayout.spec.ts`
   * both document: `AuthGuard` calls `getEffectiveToken()`, which discards a stored token
   * only when `isDemonstrablyExpiredJwt` PROVES it expired, and that helper returns `false`
   * for any string that is not three dot-separated segments. An opaque string is therefore
   * admitted into the shell â€” no real credential, no real session, and no network call
   * authorised by it. This spec asserts chrome, never data.
   */
  await page.addInitScript(() => {
    sessionStorage.setItem('token', 'e2e-a11y-probe-token');
    localStorage.removeItem('vyomquant-sidebar-collapsed');
  });
  await page.addInitScript({ content: AXE_SOURCE });

  // `domcontentloaded`, not `load`: `index.html` pulls webfonts from fonts.googleapis.com and
  // `load` waits for every subresource, so a slow CDN would fail this for a reason unrelated
  // to accessibility. The selector wait below is the real precondition.
  await page.goto(route, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('main#main-content', { state: 'visible', timeout: 180_000 });
  // The shell renders, then each page resolves its own lazy chunk and settles its request
  // states. Measuring mid-transition is how a ratchet becomes flaky.
  await page.waitForTimeout(3_500);

  return page.evaluate(
    async ({ tags }) => {
      const doc = document.documentElement;
      const scroller = document.scrollingElement ?? doc;

      const result = await (window as unknown as { axe: typeof import('axe-core') }).axe.run(
        document,
        { resultTypes: ['violations'], runOnly: { type: 'tag', values: tags } },
      );

      return {
        violations: result.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => ({
            id: v.id,
            impact: String(v.impact),
            nodes: v.nodes.length,
            help: v.help,
            // The numbers, so a failure is actionable from the log alone rather than needing
            // the run reproduced locally. A contrast finding without its ratio is a rule name.
            detail: v.nodes.slice(0, 5).map((n) => {
              const data = (n.any?.[0]?.data ?? {}) as Record<string, unknown>;
              const ratio = data.contrastRatio;
              const where = n.target.join(' ');
              const text = (n.html ?? '').replace(/<[^>]*>/g, '').trim().slice(0, 60);
              return ratio === undefined
                ? `${where} â€” "${text}"`
                : `${ratio}:1 (needs ${data.expectedContrastRatio}:1) ${data.fgColor} on `
                  + `${data.bgColor} at ${data.fontSize} â€” "${text}" ${where}`;
            }),
          })),
        hOverflow: doc.scrollWidth - doc.clientWidth,
        docScroll: scroller.scrollHeight - scroller.clientHeight,
      };
    },
    { tags: WCAG_TAGS },
  );
}

/**
 * A11Y-03. The public landing page, measured in one of {@link PUBLIC_STATES}.
 *
 * DELIBERATELY NOT A BRANCH INSIDE `measure()`. That function sets a session token and asserts
 * shell invariants; threading an `isPublic` flag through it would put two different contracts
 * in one body and make the shell's three assertions conditional â€” which is exactly how a gate
 * stops gating. This shares the axe source, the tag list and the violation formatting, and
 * nothing else.
 *
 * NO SESSION TOKEN IS PLANTED. `measure()` stores one so `AuthGuard` admits it to the shell;
 * `/` is public and `RootRoute` renders the landing page regardless, so the token would be a
 * difference between what is measured and what a visitor gets, for no benefit.
 */
async function measurePublic(
  page: Page,
  state: (typeof PUBLIC_STATES)[number],
): Promise<{ violations: Violation[]; hOverflow: number; audit: PublicAudit }> {
  await page.addInitScript({ content: AXE_SOURCE });
  await page.setViewportSize(state.viewport);

  // `domcontentloaded` for the same reason `measure()` gives: `index.html` pulls webfonts from
  // fonts.googleapis.com and `load` waits for every subresource, so a slow CDN would fail this
  // for a reason unrelated to accessibility.
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('main#main-content', { state: 'visible', timeout: 180_000 });
  // `Pricing` resolves a localized catalogue after first paint and the logo's `<picture>`
  // decodes late. Measuring mid-transition is how a ratchet becomes flaky.
  await page.waitForTimeout(3_500);

  if (state.openMenu) {
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    await page.waitForTimeout(500);
  }

  return page.evaluate(
    async ({ tags }) => {
      const doc = document.documentElement;

      const result = await (window as unknown as { axe: typeof import('axe-core') }).axe.run(
        document,
        { resultTypes: ['violations'], runOnly: { type: 'tag', values: tags } },
      );

      /*
       * What axe cannot answer, gathered in the same pass so every number describes one layout.
       *
       * axe is thorough about markup it can inspect statically in the rendered tree â€” heading
       * order, landmarks, link and button names, image alt, form labels, contrast. It has NO
       * rule for whether a focus indicator is visible, and `link-name` only fires when a name
       * is entirely empty, so it cannot tell "VyomQuant on Instagram â€” @vyomquant" from "a".
       * These four readings cover that gap.
       */
      const text = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

      // 1. LANDMARKS. One `main`, at least one `navigation`, one `contentinfo`. axe's
      //    `landmark-one-main` covers the first; the other two are this page's own structure.
      const landmarks = {
        main: document.querySelectorAll('main').length,
        nav: document.querySelectorAll('nav, [role="navigation"]').length,
        contentinfo: document.querySelectorAll('footer, [role="contentinfo"]').length,
      };

      // 2. HEADINGS. Exactly one `<h1>`, and its text, so a page that loses its only heading
      //    fails here rather than only tripping axe's order rule.
      const headings = Array.from(document.querySelectorAll('h1')).map(text);

      // 3. IMAGES. Every `<img>` must carry an `alt` ATTRIBUTE â€” `alt=""` is a valid answer
      //    (decorative) and a MISSING attribute is not. The brand mark renders on this page
      //    several times at different sizes, some decorative and some the only statement of
      //    the name, so this is where a regression in that decision shows up.
      const imagesWithoutAlt = Array.from(document.querySelectorAll('img'))
        .filter((img) => !img.hasAttribute('alt'))
        .map((img) => img.getAttribute('src') ?? '(no src)');

      // 4. SOCIAL LINKS. Every profile link needs an accessible name that identifies BOTH the
      //    platform and the account. Five links named only "Instagram", "X", "YouTube"â€¦ say
      //    which network but not whose, on a page that also links to other companies â€” and
      //    they are icon-only, so the name is the whole of what a screen reader gets.
      const socialWithoutName = Array.from(
        document.querySelectorAll<HTMLAnchorElement>('a[data-social-platform]'),
      )
        .filter((a) => {
          const name = a.getAttribute('aria-label') ?? text(a);
          return name === '' || !name.includes('VyomQuant');
        })
        .map((a) => `${a.getAttribute('data-social-platform')} â€” "${a.getAttribute('aria-label') ?? text(a)}"`);

      return {
        violations: result.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => ({
            id: v.id,
            impact: String(v.impact),
            nodes: v.nodes.length,
            help: v.help,
            detail: v.nodes.slice(0, 5).map((n) => {
              const data = (n.any?.[0]?.data ?? {}) as Record<string, unknown>;
              const ratio = data.contrastRatio;
              const where = n.target.join(' ');
              const snippet = (n.html ?? '').replace(/<[^>]*>/g, '').trim().slice(0, 60);
              return ratio === undefined
                ? `${where} â€” "${snippet}"`
                : `${ratio}:1 (needs ${data.expectedContrastRatio}:1) ${data.fgColor} on `
                  + `${data.bgColor} at ${data.fontSize} â€” "${snippet}" ${where}`;
            }),
          })),
        hOverflow: doc.scrollWidth - doc.clientWidth,
        audit: { landmarks, headings, imagesWithoutAlt, socialWithoutName },
      };
    },
    { tags: WCAG_TAGS },
  );
}

type PublicAudit = {
  landmarks: { main: number; nav: number; contentinfo: number };
  headings: string[];
  imagesWithoutAlt: string[];
  socialWithoutName: string[];
};

/**
 * Sub-pixel layout is normal: a `1fr` grid row on an odd viewport resolves to a fractional
 * pixel and the DOM reports it faithfully. 1px absorbs that and nothing a user would see.
 */
const SUBPIXEL_PX = 1;

test.describe('Every route is accessible and fits its viewport (@a11y)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  /*
   * ONE test per route, asserting three things, rather than one test per assertion.
   *
   * `measure()` navigates and waits for the page to settle, which is the expensive part â€”
   * several seconds a route, and on the first route a cold Vite route-graph compile. Two
   * tests per route meant doing all of that twice for the same page to read two numbers off
   * it, for thirty navigations instead of fifteen. A soft assertion keeps the diagnosis a
   * split would have bought: all three report, so one run tells you everything wrong with
   * the route instead of only the first thing.
   */
  for (const route of ROUTES) {
    test(`${route} is accessible and fits its viewport`, async ({ page }) => {
      const { violations, hOverflow, docScroll } = await measure(page, route);

      const total = violations.reduce((sum, v) => sum + v.nodes, 0);
      const recorded = KNOWN[route]?.count ?? 0;

      const report = violations
        .map((v) => `  ${v.impact} ${v.id} x${v.nodes} â€” ${v.help}\n${v.detail.map((d) => `      ${d}`).join('\n')}`)
        .join('\n');

      expect
        .soft(
          total,
          total > recorded
            ? `${route} has ${total} serious/critical violation node(s), ${recorded} recorded.\n`
              + `A ratchet is a ceiling coming down, not a licence â€” fix the new finding rather\n`
              + `than raising the number in KNOWN.\n${report}`
            : `${route} is down to ${total} from the ${recorded} recorded in KNOWN. Record it:\n`
              + `lower the count, or delete the entry entirely now the route is clean.\n`
              + `Progress has to be written down or the next contributor can put it back.`,
        )
        .toBe(recorded);

      // A horizontal document scrollbar in an app shell is always a defect: `<main>` is the
      // `1fr` row of a `min-content 1fr` grid and nothing is supposed to be wider than it.
      expect
        .soft(
          hOverflow,
          `${route} scrolls sideways by ${hOverflow}px. Something inside <main> is wider than\n`
            + `the column â€” usually a row that cannot wrap, or a flex item left with the\n`
            + `default \`min-width: auto\`.`,
        )
        .toBeLessThanOrEqual(SUBPIXEL_PX);

      // `<main>` owns `overflowY: auto` (App.jsx), so a document-level scroll means a page
      // sized itself against the viewport instead of its container â€” LAYOUT-01's signature.
      expect
        .soft(
          docScroll,
          `${route} scrolls the DOCUMENT by ${docScroll}px. <main> owns the vertical scroll\n`
            + `for authenticated pages, so this means something escaped it: a \`vh\` length, or\n`
            + `a height that does not account for the chrome above it.`,
        )
        .toBeLessThanOrEqual(SUBPIXEL_PX);
    });
  }

  test('KNOWN names only routes this spec visits', () => {
    // `/` is deliberately NOT a key here. It is measured by the public block below, which
    // holds it at zero unconditionally â€” there is no waiver mechanism for the landing page
    // and the five contrast findings it opened with were fixed rather than recorded.
    // A typo in KNOWN would silently waive nothing while looking like a waiver, and the
    // route it was meant to cover would be held at zero â€” failing for a reason nobody
    // connects to the typo. `a11y-ratchet.test.js` closes the same hole in its waiver list.
    const unknown = Object.keys(KNOWN).filter((r) => !(ROUTES as readonly string[]).includes(r));
    expect(
      unknown,
      `KNOWN names routes that are not in ROUTES: ${unknown.join(', ')}`,
    ).toEqual([]);

    for (const [route, entry] of Object.entries(KNOWN)) {
      expect(Number.isInteger(entry.count), `${route}: count must be an integer`).toBe(true);
      expect(entry.count, `${route}: a recorded 0 must be deleted, not kept`).toBeGreaterThan(0);
      expect(entry.why.trim(), `${route} needs a reason that says what clears it`).not.toBe('');
    }
  });
});

/**
 * A11Y-03 â€” the public landing page.
 *
 * A SEPARATE `describe`, sharing the axe source and the tag list and nothing else. See the
 * note on {@link PUBLIC_STATES} for why `docScroll` cannot transfer: `<main>` owns the
 * vertical scroll inside the authenticated shell and the document owns it on a marketing page,
 * so one of the shell block's three assertions is false here by design. Relaxing it there to
 * admit `/` would have dropped a real check on fifteen routes.
 *
 * Held at ZERO with no waiver map. `/` is one route, not fifteen, and the five findings it
 * opened with were all one construct with one fix â€” there was never a case for a ratchet with
 * a resting position.
 */
test.describe('The public landing page is accessible (@a11y)', () => {
  for (const state of PUBLIC_STATES) {
    test(`${state.label} is accessible and fits its viewport`, async ({ page }) => {
      const { violations, hOverflow, audit } = await measurePublic(page, state);

      const total = violations.reduce((sum, v) => sum + v.nodes, 0);
      const report = violations
        .map(
          (v) =>
            `  ${v.impact} ${v.id} x${v.nodes} â€” ${v.help}\n`
            + v.detail.map((d) => `      ${d}`).join('\n'),
        )
        .join('\n');

      /*
       * Soft, for the reason the shell block gives: `measurePublic()` navigates and waits 3.5s
       * for the page to settle, so splitting these into a test each would pay that cost several
       * times for several readings off one layout. A soft assertion keeps the diagnosis a split
       * would have bought â€” every finding reports, so one run says everything wrong with the
       * state instead of only the first thing.
       */
      expect
        .soft(
          total,
          `${state.label} has ${total} serious/critical violation node(s), 0 allowed.\n`
            + `There is no KNOWN map for the landing page: fix the finding. The five this gate\n`
            + `opened with were one construct â€” warning-hued text on a wash of the same hue â€”\n`
            + `and were fixed at source, not recorded.\n${report}`,
        )
        .toBe(0);

      expect
        .soft(
          hOverflow,
          `${state.label} scrolls sideways by ${hOverflow}px. `
            + `tests/e2e/landingResponsive.spec.ts attributes this by removal across nine `
            + `widths and will name the subtree.`,
        )
        .toBeLessThanOrEqual(SUBPIXEL_PX);

      // The structure axe checks only partially. `landmark-one-main` covers the first of
      // these; a page that loses its `<nav>` or its `<footer>` landmark trips no axe rule at
      // all, and both are how a screen-reader user skips to navigation or to the legal text.
      expect.soft(audit.landmarks.main, `${state.label}: expected exactly one <main>`).toBe(1);
      expect
        .soft(audit.landmarks.nav, `${state.label}: no navigation landmark`)
        .toBeGreaterThanOrEqual(1);
      expect
        .soft(audit.landmarks.contentinfo, `${state.label}: no contentinfo landmark`)
        .toBeGreaterThanOrEqual(1);

      // Exactly one `<h1>`. axe's `page-has-heading-one` is a best-practice rule outside the
      // WCAG tag set this gate runs, so without this the page could lose its only heading and
      // still pass.
      expect
        .soft(audit.headings.length, `${state.label}: expected one <h1>, found ${audit.headings.length} (${audit.headings.join(' | ')})`)
        .toBe(1);

      // `alt=""` is a valid answer; a MISSING attribute is not. The brand mark renders several
      // times on this page at several sizes, some decorative and some the only statement of the
      // name, so this is where a regression in that decision surfaces.
      expect
        .soft(audit.imagesWithoutAlt, `${state.label}: <img> with no alt attribute`)
        .toEqual([]);

      // axe's `link-name` fires only on an EMPTY name, so it cannot tell "VyomQuant on
      // Instagram â€” @vyomquant" from "a". These links are icon-only: the name is the whole of
      // what a screen reader gets, and it has to identify the account and not just the network.
      expect
        .soft(audit.socialWithoutName, `${state.label}: social links whose accessible name does not name the brand`)
        .toEqual([]);
    });
  }

  /**
   * Focus visibility and keyboard reach â€” the two things axe has no rule for at all.
   *
   * WCAG 2.4.7 asks for a VISIBLE focus indicator and 2.1.1 for keyboard operability, and
   * both are properties of the rendered page under interaction rather than of its markup. axe
   * inspects a static tree: it cannot press Tab, and it has no rule that reads the computed
   * outline of a focused element. `tokens.css` applies `:focus-visible` once to
   * `a, button, input, select, textarea, summary, [tabindex]` â€” "so no control can omit it" â€”
   * and that single declaration is what this verifies is still in force.
   *
   * ONE VIEWPORT, DESKTOP. The indicator is a token-level declaration, not a per-breakpoint
   * one, so measuring it at three widths would be the same answer three times.
   */
  test('the keyboard path is reachable and its focus indicator is visible', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('main#main-content', { state: 'visible', timeout: 180_000 });
    await page.waitForTimeout(3_500);

    // The hero's primary action. `focus()` rather than repeated Tab presses: the number of
    // stops before it is a layout detail that would make this test fail on an unrelated
    // change, and what is being asserted is that a focused control SHOWS focus.
    const cta = page.getByRole('link', { name: /Build Your First Strategy Free/i }).first();
    await cta.focus();
    await expect(cta).toBeFocused();

    const indicator = await cta.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
        boxShadow: s.boxShadow,
      };
    });

    // A visible indicator is an outline that is drawn, or a box-shadow standing in for one.
    // `outline: none` with nothing replacing it is the failure WCAG 2.4.7 is about, and it is
    // what a stray `focus:outline-none` utility produces.
    const visible =
      (indicator.outlineStyle !== 'none' && Number.parseFloat(indicator.outlineWidth) > 0)
      || (indicator.boxShadow !== 'none' && indicator.boxShadow !== '');
    expect(
      visible,
      `the focused primary call to action shows no focus indicator: `
        + `outline ${indicator.outlineStyle} ${indicator.outlineWidth}, box-shadow ${indicator.boxShadow}. `
        + `tokens.css applies :focus-visible once, to a, button, input, select, textarea, `
        + `summary and [tabindex] â€” check that declaration before touching this test.`,
    ).toBe(true);

    // Tab from the document start must reach SOMETHING interactive. A page whose first stop is
    // the browser chrome has no keyboard path into it at all â€” the failure mode a `tabindex=-1`
    // on a wrapper, or a focus trap in fixed chrome, produces.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Tab');
    const firstStop = await page.evaluate(() => {
      const el = document.activeElement;
      return el === null || el === document.body
        ? null
        : {
            tag: el.tagName.toLowerCase(),
            name: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40),
          };
    });
    expect(firstStop, 'Tab from the top of the document reached nothing focusable').not.toBeNull();
  });
});
