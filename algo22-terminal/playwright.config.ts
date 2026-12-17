import { defineConfig, devices } from '@playwright/test';

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
// import dotenv from 'dotenv';
// import path from 'path';
// dotenv.config({ path: path.resolve(__dirname, '.env') });

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './tests/e2e',
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Opt out of parallel tests on CI. */
  workers: process.env.CI ? 1 : undefined,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  /*
   * Local behaviour is unchanged. On CI the `html` reporter alone puts the failure in a
   * zipped artifact and the log says only "To open last HTML report run…", so a red job
   * cannot be diagnosed from the log it prints. `list` restores that; `html` is kept
   * beside it, with `open: 'never'` because there is no browser to open it in.
   */
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }]]
    : 'html',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL: process.env.TEST_BASE_URL || 'http://localhost:1420',

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
  },

  /* Configure projects for major browsers */
  projects: [
    /*
     * T03's layout sweep, and the only project CI runs today (`.github/workflows/11-layout.yml`).
     *
     * SEPARATE, AND CHROMIUM-ONLY, ON PURPOSE. The specs it owns assert box geometry
     * against a container — `boundingBox()` arithmetic and the document's scrollHeight —
     * which is layout engine behaviour that CSS-grid-correct browsers agree on. Running it
     * three times would triple the browser download for three identical answers, and the
     * cost of a cold `playwright install` is the main thing that makes a browser job
     * expensive. Each spec sets its own viewport, so the sizes come from the spec rather
     * than from a project per size.
     *
     * The three browser projects below `grepInvert` both tagged sweeps, so each has exactly
     * one owner and `npx playwright test` does not quietly run it once per engine.
     */
    {
      name: 'layout',
      grep: /@layout/,
      use: { ...devices['Desktop Chrome'] },
    },

    /*
     * A11Y-01's runtime accessibility ratchet (`.github/workflows/14-a11y.yml`).
     *
     * SEPARATE FROM `layout`, AND CHROMIUM-ONLY, for the same two reasons that project is.
     * Separate because the two gate different things and a red one should name which: a
     * contrast failure and an overflowing column are not the same conversation. Chromium-only
     * because axe-core computes the accessibility tree and the resolved colours from the
     * engine's own output, and running it three times would produce three near-identical
     * answers for three browser downloads — the download being the expensive part.
     *
     * The spec sets its own viewport, so the size comes from the spec rather than from a
     * project per size.
     */
    {
      name: 'a11y',
      grep: /@a11y/,
      use: {
        ...devices['Desktop Chrome'],
        /*
         * A REAL SESSION, WHEN ONE IS SUPPLIED. `A11Y_STORAGE_STATE` names a Playwright
         * storage-state file; without it the sweep runs as it does in CI, against a local
         * dev server with no backend, and every route renders its unreachable-backend state.
         *
         * That state is a fraction of the product — no populated table, no chart with a
         * series, no form holding values — so the sweep's reach is capped by it. Pointing
         * `TEST_BASE_URL` at a seeded environment and this at a logged-in session lifts the
         * cap without the spec changing.
         *
         * An env var and not a committed path, because a storage state is a live credential:
         * it carries the session cookies and tokens of whoever produced it. It must never be
         * committed, and `.gitignore` carries `*.storage-state.json` so a slip is caught.
         * Produce one with `npx playwright codegen --save-storage=…` against the target.
         */
        storageState: process.env.A11Y_STORAGE_STATE || undefined,
      },
    },

    /*
     * The three engine projects `grepInvert` both tags, so each tagged sweep has exactly one
     * owner and a bare `npx playwright test` does not quietly run them once per engine.
     */
    {
      name: 'chromium',
      grepInvert: /@layout|@a11y/,
      use: { ...devices['Desktop Chrome'] },
    },

    {
      name: 'firefox',
      grepInvert: /@layout|@a11y/,
      use: { ...devices['Desktop Firefox'] },
    },

    {
      name: 'webkit',
      grepInvert: /@layout|@a11y/,
      use: { ...devices['Desktop Safari'] },
    },

    /* Test against mobile viewports. */
    // {
    //   name: 'Mobile Chrome',
    //   use: { ...devices['Pixel 5'] },
    // },
    // {
    //   name: 'Mobile Safari',
    //   use: { ...devices['iPhone 12'] },
    // },

    /* Test against branded browsers. */
    // {
    //   name: 'Microsoft Edge',
    //   use: { ...devices['Desktop Edge'], channel: 'msedge' },
    // },
    // {
    //   name: 'Google Chrome',
    //   use: { ...devices['Desktop Chrome'], channel: 'chrome' },
    // },
  ],

  /* Run your local dev server before starting the tests */
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:1420',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
    env: {
      /*
       * SAME-ORIGIN API FOR TESTS, so fixtures can be served by `page.route`.
       *
       * `src/config.js` falls through to a localhost API port under `npm run dev`, because
       * dev is not https and so has no served origin to take — and that file's own comment
       * notes there is no vite proxy to bridge it. The page's CSP then refuses the call,
       * naming `connect-src 'self'` and the product domain.
       *
       * CSP is enforced in the renderer BEFORE the request is issued, while `page.route`
       * intercepts at the network stack. A blocked request can therefore never be mocked,
       * which is why `dashboardPopulated.spec.ts` rendered the disconnected state while
       * reporting its fixture as served.
       *
       * `VITE_API_URL` is the override `config.js` already honours, and `/` makes every
       * call same-origin and relative — which `'self'` covers. NOTHING ABOUT THE CSP IS
       * RELAXED. The policy is a real security control and the origin-first design behind
       * it is correct; this only stops dev from addressing a port that policy was never
       * going to admit.
       *
       * Specs that want the DISCONNECTED state still get it: with nothing listening, a
       * same-origin `/api/*` call fails exactly as before unless a test mocks it.
       */
      VITE_API_URL: '/',
    },
  },
});
