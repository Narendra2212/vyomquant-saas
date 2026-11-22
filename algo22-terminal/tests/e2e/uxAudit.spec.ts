/**
 * UX audit capture — renders every surface a fresh FREE account reaches and writes a PNG.
 *
 * Not a test. It asserts almost nothing on purpose: its output is images for a human (or an
 * agent that can read images) to look at. It is tagged `@audit` so the three browser projects
 * in `playwright.config.ts`, which `grepInvert` the layout tag, do not pick it up as a check.
 *
 * WHY THE API IS STUBBED EMPTY RATHER THAN POPULATED
 * =================================================
 * The brief was "a fresh free account". That account has no strategies, no trades, no
 * positions, no tickets and no notifications, so EVERY read succeeds and returns nothing. That
 * is the state this stub produces, and it is the state most likely to be wrong in a product
 * built by people who always have test data: empty states are written last and reviewed least.
 *
 * It also keeps the audit off production. Signing up for real would need an inbox for the OTP
 * and would seed a junk user into a live database the day before launch.
 *
 * AUTH
 * ====
 * `AuthGuard` calls `getEffectiveToken()`, which accepts any opaque `sessionStorage.token`
 * that is not three dot-separated segments — documented in `accountMenuAnchoring.spec.ts`.
 * Injecting one is how the existing e2e specs reach `/app/*`, and this reuses it.
 */

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// `process.cwd()` is `algo22-terminal/` when Playwright runs, so this lands beside it rather
// than inside the package. `__dirname` is not available — this file is ESM.
const OUT = path.resolve(process.cwd(), '..', 'ux-audit');

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

/** Everything a signed-in free account can reach from the shell or the account menu. */
const APP_ROUTES = [
  'dashboard', 'live-trading', 'strategies', 'builder', 'backtest',
  'signal-trace', 'trades', 'paper-trading', 'marketplace',
  'exchange', 'risk', 'billing', 'profile', 'support', 'notifications',
];

/** Public surfaces, no token. */
const PUBLIC_ROUTES: Array<[string, string]> = [
  ['landing', '/'],
  ['download', '/download'],
  ['legal-terms', '/legal/terms'],
  ['signin', '/signin'],
  ['signup', '/signup'],
];

/**
 * A fresh free account's API: every read succeeds and is empty.
 *
 * The shapes are deliberately permissive — `items`, `data`, `results` and a bare array all
 * appear across this codebase's readers, so all of them are present and empty. A 200 with the
 * wrong key would make a page render its FAILED state and the screenshot would be auditing the
 * stub rather than the product.
 */
const EMPTY_BODY = JSON.stringify({
  items: [], data: [], results: [], notifications: [], tickets: [], faqs: [],
  strategies: [], positions: [], orders: [], executions: [], trades: [],
  exchanges: [], listings: [], invoices: [],
  unread_count: 0, total: 0, count: 0,
  entitlements: {}, limits: {}, usage: {},
});

async function stubFreshAccount(page) {
  // MATCHED BY PATHNAME PREFIX, NOT BY GLOB, and that is the whole trick.
  //
  // The first version used `'**/api/**'`, which also matches `/src/api/index.js` — the app's
  // OWN source module, served by the Vite dev server. Every one of those requests was answered
  // with JSON instead of JavaScript, the module graph never resolved, and the capture produced
  // 35 identical blank-white PNGs. The app was fine; the stub was eating it.
  //
  // `/api/` as a pathname prefix hits the real HTTP surface and nothing Vite serves.
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: EMPTY_BODY,
      });
    },
  );
  // Sockets never connect under the stub; silence them so a failed upgrade does not paint an
  // error banner that belongs to the harness rather than to the product.
  await page.route('**/ws/**', (route) => route.abort());
}

/**
 * Settle a route before shooting it.
 *
 * The first version of this used `networkidle` plus 600ms and produced 35 blank white PNGs.
 * The shell and the page chunk are both lazy, so 600ms lands before first paint — a diagnostic
 * run with 3.5s found 28kB of rendered `#root`. Waiting on a SELECTOR rather than a duration is
 * the actual fix; the trailing timeout is only for webfont and chart settle.
 *
 * The cookie banner is dismissed because it is `position: fixed` and overlays the bottom of
 * every single surface. Auditing 35 screenshots of the same consent notice is not an audit.
 */
async function settle(page) {
  // NO `networkidle` here, deliberately. The socket client retries on a loop under the stub,
  // so the network never goes idle and the wait burns its full timeout on every route — 15
  // routes × 30s blew the 300s test budget and left the run capturing stale files. A selector
  // plus a fixed settle is both correct and ~10× faster.
  await page.waitForSelector('#root *', { timeout: 20000 }).catch(() => {});
  const reject = page.getByRole('button', { name: /Reject analytics/i });
  if (await reject.count().catch(() => 0)) {
    await reject.first().click({ timeout: 3000 }).catch(() => {});
  }
  await page.waitForTimeout(2200);
}

test.describe('@audit UX capture', () => {
  test.beforeAll(() => {
    fs.mkdirSync(OUT, { recursive: true });
  });

  for (const [label, size] of Object.entries(VIEWPORTS)) {
    test(`app surfaces at ${label}`, async ({ page }) => {
      test.setTimeout(300000);
      await page.setViewportSize(size);
      await stubFreshAccount(page);
      await page.addInitScript(() => {
        sessionStorage.setItem('token', 'ux-audit-probe-token');
      });

      for (const route of APP_ROUTES) {
        await page.goto(`/app/${route}`, { waitUntil: 'domcontentloaded' });
        await settle(page);
        await page.screenshot({
          path: path.join(OUT, `${label}-app-${route}.png`),
          fullPage: label === 'desktop',
        });
      }
      expect(true).toBe(true);
    });
  }

  test('public surfaces at desktop', async ({ page }) => {
    test.setTimeout(300000);
    await page.setViewportSize(VIEWPORTS.desktop);
    await stubFreshAccount(page);

    for (const [name, url] of PUBLIC_ROUTES) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await settle(page);
      await page.screenshot({
        path: path.join(OUT, `desktop-public-${name}.png`),
        fullPage: true,
      });
    }
    expect(true).toBe(true);
  });
});
