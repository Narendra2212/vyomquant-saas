/**
 * overflowDiagnostic.spec.ts — name the element causing horizontal overflow (@diag)
 *
 * A DIAGNOSTIC, not a gate. `routeSweep.spec.ts` reports THAT a route scrolls
 * sideways and by how much; this reports WHICH element does it, which is the part
 * that takes a human ten minutes of bisecting otherwise.
 *
 * Not in CI, not tagged into any other project. Point it at a route and a width:
 *
 *     npx playwright test --project=diag --workers=1
 *
 * Edit `TARGETS` for the route/viewport pair under investigation.
 */
import { test } from '@playwright/test';

/*
 * MOBILE-RO-01. The six routes `READ_ONLY_ROUTES` approves, at the four phone widths the
 * brief names. These render the authenticated shell, so they need the probe token below.
 */
const TARGETS = [
  { route: '/app/dashboard', width: 320 },
  { route: '/app/dashboard', width: 360 },
  { route: '/app/dashboard', width: 390 },
  { route: '/app/dashboard', width: 430 },
  { route: '/app/live-trading', width: 390 },
  { route: '/app/paper-trading', width: 390 },
  { route: '/app/strategies', width: 390 },
  { route: '/app/trades', width: 390 },
  { route: '/app/signal-trace', width: 390 },
] as const;

/** Routes behind `AuthGuard` need the shell-admitting probe token. */
const NEEDS_SHELL = (route: string) => route.startsWith('/app/');

test.describe.configure({ mode: 'parallel', timeout: 600_000 });

for (const { route, width } of TARGETS) {
  test(`overflow culprits on ${route} at ${width}px (@diag)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });

    if (NEEDS_SHELL(route)) {
      // Not a credential: `isDemonstrablyExpiredJwt` cannot prove a non-JWT expired, so
      // `AuthGuard` admits it to the shell. Authorises no request — the backend never
      // sees it. Same technique as `a11yRatchet.spec.ts`; see STAGING-VERIFICATION-SETUP §1.
      await page.addInitScript(() => {
        sessionStorage.setItem('token', 'e2e-diag-probe-token');
        localStorage.removeItem('vyomquant-sidebar-collapsed');
      });
    }

    await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 120_000 });
    await page.waitForSelector('body', { state: 'visible' });
    // The read-only shell resolves a lazy route chunk and settles its request states.
    await page.waitForTimeout(NEEDS_SHELL(route) ? 3_000 : 2_000);

    const report = await page.evaluate((vw) => {
      const doc = document.documentElement;
      const overflow = doc.scrollWidth - doc.clientWidth;

      /*
       * THE ONLY TEST THAT MATTERS TO A USER: can the page actually be scrolled
       * sideways?
       *
       * `scrollWidth - clientWidth` is a layout fact, and on `/` it reported a
       * constant 701px at 320/360/390/430 even after every unclipped element was
       * fixed. A box inside an `overflow-hidden` ancestor still contributes to
       * `documentElement.scrollWidth` in Chromium while being completely
       * unreachable — so the metric can report "overflow" for something no user can
       * ever scroll to. Attempting the scroll and reading back `scrollX`
       * distinguishes the two, and it is the behaviour the brief actually asks about
       * ("zero unintended horizontal scrolling").
       */
      const before = window.scrollX;
      window.scrollTo(99_999, window.scrollY);
      const reachable = window.scrollX;
      window.scrollTo(before, window.scrollY);
      const culprits: Array<Record<string, unknown>> = [];

      for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        // Anything whose right edge sits past the viewport, or whose left edge
        // sits before it, is contributing to the document's scroll width.
        if (r.right > vw + 1 || r.left < -1) {
          /*
           * SKIP anything an ancestor already clips or scrolls.
           *
           * `getBoundingClientRect` reports an element's FULL extent even when a
           * scroll container is visually clipping it, so a correctly-contained wide
           * table (`overflow-x-auto` + `min-w-[46rem]`, which is the right way to
           * put a comparison table on a phone) looked identical to a genuine
           * document-widening overflow. The first run of this diagnostic reported
           * the pricing table as the top culprit on `/` for exactly that reason.
           * Only an element with NO clipping ancestor can widen the document.
           */
          let clipped = false;
          for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
            const pcs = getComputedStyle(p);
            if (pcs.overflowX !== 'visible' || pcs.overflowY !== 'visible') { clipped = true; break; }
          }
          if (clipped) continue;

          const cs = getComputedStyle(el);
          culprits.push({
            tag: el.tagName.toLowerCase(),
            cls: (el.className || '').toString().slice(0, 110),
            left: Math.round(r.left),
            right: Math.round(r.right),
            width: Math.round(r.width),
            position: cs.position,
            overflowX: cs.overflowX,
            parentTag: el.parentElement?.tagName.toLowerCase() ?? null,
            parentOverflowX: el.parentElement ? getComputedStyle(el.parentElement).overflowX : null,
          });
        }
      }

      /*
       * SEPARATELY: the elements whose right edge lands within 6px of the
       * document's own scroll width, regardless of clipping ancestors.
       *
       * The clipping filter above answers "what is unclipped", which is the right
       * question when overflow scales with the viewport. It is the WRONG question
       * when `scrollWidth` is CONSTANT across viewports — 701px at 320/360/390/430
       * on `/` — because that signature means one fixed-width box is setting the
       * document's width, and a scroll container in its ancestry will hide it from
       * the filter while it still drags the page.
       */
      /*
       * SECTION-LEVEL BISECT. The `atEdge` and unclipped lists both describe
       * elements; neither says which PAGE SECTION owns the problem. An element
       * list cannot distinguish "this box drags the document" from "this box sits
       * inside a scroll container and is correctly clipped", and on `/` the two
       * looked identical for three diagnostic rounds.
       *
       * Any element whose own `scrollWidth` exceeds its `clientWidth` is
       * overflowing its own box. Walking the top-level landmarks finds the owner
       * directly instead of inferring it from a leaf.
       */
      const sections: Array<Record<string, unknown>> = [];
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        if (el.scrollWidth <= el.clientWidth + 1) continue;
        if (el.clientWidth === 0) continue;
        const cs = getComputedStyle(el);
        // Only report boxes that are NOT intentional scrollports.
        if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue;
        sections.push({
          tag: el.tagName.toLowerCase(),
          cls: (el.className || '').toString().slice(0, 90),
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
          excess: el.scrollWidth - el.clientWidth,
          overflowX: cs.overflowX,
          depth: (() => { let d = 0; for (let p = el.parentElement; p; p = p.parentElement) d++; return d; })(),
        });
      }
      sections.sort((a, b) => (a.depth as number) - (b.depth as number));

      const edge = doc.scrollWidth;
      const atEdge: Array<Record<string, unknown>> = [];
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
        const r = el.getBoundingClientRect();
        if (Math.abs(r.right - edge) > 6) continue;
        const cs = getComputedStyle(el);
        const chain: string[] = [];
        for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
          const pcs = getComputedStyle(p);
          chain.push(`${p.tagName.toLowerCase()}:${pcs.overflowX}`);
          if (chain.length >= 5) break;
        }
        atEdge.push({
          tag: el.tagName.toLowerCase(),
          cls: (el.className || '').toString().slice(0, 100),
          width: Math.round(r.width),
          right: Math.round(r.right),
          minWidth: cs.minWidth,
          overflowX: cs.overflowX,
          chain: chain.join(' < '),
        });
      }

      // Widest first — the deepest offender is usually a child of the real cause,
      // so the biggest box is the one to read.
      culprits.sort((a, b) => (b.width as number) - (a.width as number));
      return {
        overflow,
        reachableScrollX: reachable,
        total: culprits.length,
        top: culprits.slice(0, 6),
        scrollWidth: edge,
        atEdge: atEdge.slice(0, 4),
        sections: sections.slice(0, 12),
      };
    }, width);

    console.log(
      `\n=== ${route} @ ${width}px — overflow ${report.overflow}px, scrollWidth ${report.scrollWidth}px, `
        + `USER-SCROLLABLE-X ${report.reachableScrollX}px, ${report.total} unclipped ===`,
    );
    for (const c of report.top) {
      console.log(
        `  UNCLIPPED ${String(c.tag).padEnd(6)} w=${String(c.width).padStart(5)} right=${String(c.right).padStart(5)} `
          + `ovx=${c.overflowX}\n            .${c.cls}`,
      );
    }
    for (const s of report.sections) {
      console.log(
        `  OVERFLOWS-SELF d=${String(s.depth).padStart(2)} ${String(s.tag).padEnd(7)} client=${String(s.clientWidth).padStart(5)} `
          + `scroll=${String(s.scrollWidth).padStart(5)} excess=${String(s.excess).padStart(4)} ovx=${s.overflowX}\n            .${s.cls}`,
      );
    }
    for (const c of report.atEdge) {
      console.log(
        `  AT-EDGE   ${String(c.tag).padEnd(6)} w=${String(c.width).padStart(5)} right=${String(c.right).padStart(5)} `
          + `min-w=${c.minWidth} ovx=${c.overflowX}\n            .${c.cls}\n            chain: ${c.chain}`,
      );
    }
  });
}
