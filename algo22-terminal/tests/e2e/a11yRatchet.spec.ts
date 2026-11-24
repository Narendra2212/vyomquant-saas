/**
 * ═══════════════════════════════════════════════════════════════════════════
 * a11yRatchet.spec.ts — the runtime accessibility ratchet (@a11y)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A11Y-01. Requirements 18.1, 18.4. design.md §11.7, §19.
 *
 * ═══ WHY THIS EXISTS WHEN `a11y-ratchet.test.js` ALREADY DOES ═══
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
 *     accessible name. `jsx-a11y` has no rule for it — `label-has-associated-control` fires
 *     on a `<label>` that labels nothing, not on a control that nothing labels. Three of
 *     these shipped on `/app/support` and axe reported them as CRITICAL.
 *   * An icon-only `<button>` with no name is the same gap, and one shipped on the same page.
 *   * CONTRAST cannot be linted at all. It is a function of the computed foreground, the
 *     computed background of whatever is actually painted behind it, the font size and the
 *     weight — four facts that exist only once a browser has laid the page out. The four
 *     instances fixed in A11Y-01 were `--color-content-muted` at 4.46:1, which `tokens.css`
 *     declares NON-TEXT ONLY and whose documented 4.8:1 was measured against a different
 *     surface (the panel, not the canvas).
 *   * A 14x14 hit area is geometry, and jsdom has none.
 *
 * So: lint holds the markup, this holds the rendered page. Neither replaces the other, and
 * the division is the same one `11-layout.yml` records for LAYOUT-01.
 *
 * ═══ THE BACKEND IS SIMPLY ABSENT, AND IS NOT INTERCEPTED ═══
 *
 * No backend runs, so every `/api/**` call fails the same way on every run and each route
 * renders its unreachable-backend state. That is deterministic without this file doing
 * anything, and it is the same footing `11-layout.yml` already measures on.
 *
 * AN EARLIER VERSION BLOCKED THE CALLS WITH `page.route(…, r => r.abort())`, reaching for
 * determinism it already had, and the shell never rendered at all: `main#main-content` timed
 * out after 180s on the first route and the other thirty did not run. A network-level abort
 * is not the same event as a connection that is refused, and the difference is enough to
 * stall the gate that fronts the shell. Recorded because it is a tempting change — it looks
 * like hardening — and it silently measures nothing.
 *
 * WHAT A GREEN RUN THEREFORE DOES NOT COVER, which matters more than what it does: no
 * populated table, no chart with a series, no form holding values, no dialog opened from a
 * row, no live P&L. Those surfaces are NOT measured here and nothing in a pass says they
 * are. It is the state a user with nothing connected sees — which is the state all four
 * A11Y-01 defects were in — and it is a fraction of the product. Covering the rest needs a
 * session against a seeded environment; this spec honours `TEST_BASE_URL`, so it can be
 * pointed at one without being rewritten.
 *
 * ═══ AXE GOES IN THROUGH `addInitScript`, NOT `addScriptTag` ═══
 *
 * The app serves a real CSP with `script-src 'self'` and no `unsafe-inline`. An injected
 * `<script>` is refused by it — correctly — and the first version of this probe failed on
 * all fifteen routes for exactly that reason. `addInitScript` is delivered over CDP before
 * the page's own scripts run and is not subject to the page's CSP, so the policy under test
 * stays byte-for-byte what a visitor gets. Relaxing the CSP to measure the CSP'd page would
 * have been measuring a different page.
 *
 * ═══ EXACT, IN BOTH DIRECTIONS ═══
 *
 * {@link KNOWN} is empty, and an empty list is the end state rather than a placeholder — the
 * same shape, and the same argument, as `a11y-ratchet.test.js`'s empty waiver map. A route
 * that gains a violation fails; a route that is recorded as having one and no longer does
 * fails too, so progress has to be written down to count. Do not raise a number to make a
 * run green.
 *
 * ═══ PROVEN TO FAIL ON THE DEFECT ═══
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
 * hang — `strategyBuilderLayout.spec.ts`'s reasoning, scaled to the route count.
 */
test.describe.configure({ mode: 'serial', timeout: 600_000 });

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
 * needs a sentence saying what the violation is and what clears it — a bare number is a
 * number nobody will ever lower. See the header for why it is exact in both directions.
 */
const KNOWN: Readonly<Record<string, { count: number; why: string }>> = Object.freeze({});

/**
 * The tags A11Y-01 was measured against.
 *
 * WCAG 2.2 (`wcag22aa`) is deliberately absent. Its `target-size` rule fires on React Flow's
 * own attribution link inside the builder canvas, which is third-party markup and inline in a
 * sentence — so including it would open this gate with an exception for something the project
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
   * admitted into the shell — no real credential, no real session, and no network call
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
                ? `${where} — "${text}"`
                : `${ratio}:1 (needs ${data.expectedContrastRatio}:1) ${data.fgColor} on `
                  + `${data.bgColor} at ${data.fontSize} — "${text}" ${where}`;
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
 * Sub-pixel layout is normal: a `1fr` grid row on an odd viewport resolves to a fractional
 * pixel and the DOM reports it faithfully. 1px absorbs that and nothing a user would see.
 */
const SUBPIXEL_PX = 1;

test.describe('Every route is accessible and fits its viewport (@a11y)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  /*
   * ONE test per route, asserting three things, rather than one test per assertion.
   *
   * `measure()` navigates and waits for the page to settle, which is the expensive part —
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
        .map((v) => `  ${v.impact} ${v.id} x${v.nodes} — ${v.help}\n${v.detail.map((d) => `      ${d}`).join('\n')}`)
        .join('\n');

      expect
        .soft(
          total,
          total > recorded
            ? `${route} has ${total} serious/critical violation node(s), ${recorded} recorded.\n`
              + `A ratchet is a ceiling coming down, not a licence — fix the new finding rather\n`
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
            + `the column — usually a row that cannot wrap, or a flex item left with the\n`
            + `default \`min-width: auto\`.`,
        )
        .toBeLessThanOrEqual(SUBPIXEL_PX);

      // `<main>` owns `overflowY: auto` (App.jsx), so a document-level scroll means a page
      // sized itself against the viewport instead of its container — LAYOUT-01's signature.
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
    // A typo in KNOWN would silently waive nothing while looking like a waiver, and the
    // route it was meant to cover would be held at zero — failing for a reason nobody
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
