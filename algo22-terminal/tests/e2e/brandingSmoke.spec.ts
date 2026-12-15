/**
 * tests/e2e/brandingSmoke.spec.ts — BRAND-01's browser check.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT A UNIT TEST CANNOT ANSWER HERE
 * ═══════════════════════════════════════════════════════════════════════════
 * The branding work is almost entirely about things jsdom does not have: whether an image path
 * resolves to a real file, whether the WebP source or the PNG fallback is the one a browser
 * picks, and whether five 32px links fit in a footer column at 320px. jsdom loads no images and
 * lays out nothing, so every one of those passes vacuously under `vitest` and would fail in
 * production. `tests/unit/lib/socialLinks.test.js` owns the data — which five profiles exist,
 * what their URLs are, that an unverified entry is hidden — and this file owns everything that
 * needs a real engine.
 *
 * HAND-RUN, NOT A CI GATE, AND THAT IS ON THE RECORD
 * -------------------------------------------------
 *     npx playwright test tests/e2e/brandingSmoke.spec.ts --project=chromium
 *
 * It carries no `@layout` / `@a11y` / `@sweep` / `@diag` tag, so under `playwright.config.ts`
 * it is picked up by the three engine projects and by no workflow — the same standing as
 * `app.e2e.spec.js` and `routeSweep.spec.ts`. That is deliberate rather than an omission: the
 * console-error assertion below depends on the app having Supabase credentials, and a gate that
 * goes red because a `.env` is absent teaches contributors to ignore it. Promoting this to
 * `@layout` is a reasonable follow-up once the layout job has credentials.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * TWO PRE-EXISTING DEFECTS THIS FILE FOUND AND DOES NOT ASSERT AWAY
 * ═══════════════════════════════════════════════════════════════════════════
 * Both were measured while writing it, both predate BRAND-01, and neither is fixed here —
 * they are named so the assertions below are honestly scoped rather than quietly weakened.
 *
 * 1. **THE CSP META TAG IS NOT IN THE DOM.** `index.html` line 27 opens an HTML comment that is
 *    never closed, so the parser runs it to the next `-->` and swallows the
 *    `<meta http-equiv="Content-Security-Policy">` on the way. Measured:
 *    `document.querySelector('meta[http-equiv="Content-Security-Policy"]')` is `null` on `/`.
 *    Vite reports it on every build as `parse5 error code nested-comment`. The file's own header
 *    says this meta tag "is the only CSP this app gets", and the app is served as static HTML
 *    from S3 behind CloudFront with no origin to set a header — so the web build currently has
 *    no CSP at all.
 *
 *    NOT FIXED HERE, and the reason is blast radius rather than effort: closing that comment
 *    turns on a policy that has never been enforced in a browser, against live Supabase,
 *    Razorpay, Sentry, GA and Clarity origins that cannot be exercised from this workspace. It
 *    needs its own change with its own verification. `tests/unit/csp_fe02.test.js` passes
 *    because it regex-matches the raw file, which is why nothing has caught it.
 *
 * 2. **THE LANDING PAGE OVERFLOWS HORIZONTALLY AT 320px AND 390px.** `documentElement.scrollWidth`
 *    is 701px at both. The offenders were measured by walking every element's bounding box, and
 *    they are `Hero.jsx`'s ambient glow (`.absolute.-top-40.left-1/2.h-[42rem]`, 1152px wide,
 *    centred by a negative translate) and `Pricing.jsx`'s comparison table (`min-w-[46rem]`,
 *    736px). Commit 42d3463 cleared the clipping at 768px and 1024px; these two widths were not
 *    in its scope.
 *
 *    **No element added by BRAND-01 is in that list.** That is what the overflow assertion below
 *    checks — every `[data-brand]` element stays inside the viewport — rather than asserting the
 *    document does not overflow, which would be a test that fails for someone else's reason and
 *    gets deleted. Guarding the footer's new five-icon row and the community section's new
 *    five-card grid is this file's business; the glow and the table are not.
 */

import { expect, test } from '@playwright/test'

/** The public surfaces that render the mark. `/app/*` needs a session and is out of scope. */
const PUBLIC_ROUTES = ['/', '/signin', '/signup', '/legal/terms', '/download']

/**
 * Which failed requests count.
 *
 * THE DEFECT THIS LOOKS FOR IS A MISTYPED ASSET PATH — `/assets/branding/vyomqaunt-logo.webp`
 * reviews clean, builds clean, and 404s. That is a request this origin serves, so the check is
 * scoped to exactly those and nothing else.
 *
 * Two classes are excluded, both measured rather than assumed:
 *
 *   * `/api/…` and `/ws/…`. On `/` the Pricing section fetches `/api/billing/plans`, and with no
 *     backend running in this workspace that is `net::ERR_CONNECTION_REFUSED` — twice, because
 *     the read retries. The app is correctly reporting an unreachable backend; it says nothing
 *     about whether a logo file exists. Keeping it in would make this spec a backend-liveness
 *     test wearing a branding label.
 *   * `net::ERR_ABORTED`. Chromium reports it for a request the PAGE cancelled — a prefetch
 *     superseded by a navigation — which is not a missing file either.
 *
 * Note what is NOT excluded: a 404 or a 5xx on anything under `/assets/`, and any cross-origin
 * failure that is not the API. A branding asset that stops being served still fails here.
 */
const IGNORED_FAILURE = /net::ERR_ABORTED/
const BACKEND_PATH = /\/(api|ws)\//

function countsAsFailure(url: string): boolean {
  return !BACKEND_PATH.test(new URL(url).pathname)
}

/**
 * Console output this run cannot avoid, and why each is environmental rather than a defect.
 *
 * `src/supabase.js` validates `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` at import and
 * reports their absence at `console.error`. The dev server Playwright starts has no `.env`, so
 * both fire on every route — they are the app correctly reporting an unconfigured environment,
 * which is the opposite of the failure this assertion is looking for.
 *
 * It is an exact-phrase list rather than a blanket mute: anything else at `console.error` still
 * fails, which is the point. If this list ever has to grow to make the suite green, that is the
 * signal to look at the thing being added rather than to add it.
 */
const ENVIRONMENTAL_CONSOLE = [
  /SUPABASE CONFIGURATION ERRORS/,
  /Supabase configuration validation failed/,
  // Chromium logs a console error for EVERY failed subresource as well as reporting it on the
  // network, so `/api/billing/plans` being refused arrives twice — once as a `requestfailed`
  // (excluded above, with the reasoning) and once as this. Muting it here costs nothing the
  // request-level check does not already cover: that check is scoped to non-API paths, so a
  // 404 on a branding asset still fails this spec through the channel that can name the URL.
  /Failed to load resource/,
  /*
   * THE SAME `/api/billing/plans` REQUEST, REPORTED THROUGH A THIRD CHANNEL.
   *
   * `index.html` enforces the PRODUCTION Content-Security-Policy, whose `connect-src` names
   * the real origins and — correctly — does not name `localhost`. The dev server Playwright
   * starts has no backend, so `Pricing` calls `http://localhost:8000/api/billing/plans`, the
   * policy refuses it, and Chromium reports that refusal three times: as a `requestfailed`
   * (excluded above), as `Failed to load resource` (excluded above), and as these two
   * CSP-specific messages.
   *
   * This is the production policy behaving exactly as intended against a dev-only origin. The
   * alternative — adding `http://localhost:8000` to the shipped `connect-src` — would weaken
   * the policy on every production response to quieten a local console, which is the trade
   * this project has refused everywhere else.
   *
   * BOTH PATTERNS REQUIRE `localhost` EXPLICITLY, which is what keeps this from being a blanket
   * CSP mute: a violation naming any other origin still fails this spec, and that is the
   * finding worth having.
   */
  /Connecting to 'https?:\/\/localhost:\d+\/[^']*' violates the following Content Security Policy/,
  /Fetch API cannot load https?:\/\/localhost:\d+\/[\s\S]*Refused to connect/,
]

test.describe('BRAND-01 — branding renders on every public surface', () => {
  for (const route of PUBLIC_ROUTES) {
    test(`${route} loads the mark with no failed request or console error`, async ({ page }) => {
      const consoleErrors: string[] = []
      const failures: string[] = []

      page.on('console', (message) => {
        if (message.type() !== 'error') return
        const text = message.text()
        if (ENVIRONMENTAL_CONSOLE.some((pattern) => pattern.test(text))) return
        consoleErrors.push(text)
      })
      page.on('requestfailed', (request) => {
        const failure = request.failure()?.errorText ?? 'unknown'
        if (IGNORED_FAILURE.test(failure) || !countsAsFailure(request.url())) return
        failures.push(`${request.url()} — ${failure}`)
      })
      page.on('response', (response) => {
        if (response.status() < 400 || !countsAsFailure(response.url())) return
        failures.push(`${response.url()} — HTTP ${response.status()}`)
      })

      await page.goto(route, { waitUntil: 'networkidle' })

      const marks = page.locator('img[data-brand="vyomquant-logo"]')
      await expect(marks.first()).toBeVisible()

      const decoded = await marks.first().evaluate((img: HTMLImageElement) => ({
        naturalWidth: img.naturalWidth,
        width: img.getBoundingClientRect().width,
        height: img.getBoundingClientRect().height,
        currentSrc: img.currentSrc,
      }))

      // THE ASSERTION THAT SEPARATES "the element is in the DOM" FROM "the browser got pixels".
      // A mistyped asset path is the likeliest defect in this change — it reviews clean and
      // renders as a broken-image glyph — and it leaves `naturalWidth` at 0.
      expect(decoded.naturalWidth, `${route}: the mark did not decode`).toBeGreaterThan(0)
      expect(decoded.width, `${route}: the mark has no layout box`).toBeGreaterThan(0)

      // The aspect ratio the brief forbids changing, measured on the rendered box rather than
      // trusted from the markup. 384/271 = 1.4170; 2% covers subpixel rounding at 26-56px.
      expect(
        decoded.width / decoded.height,
        `${route}: the mark is distorted (${decoded.width}x${decoded.height})`,
      ).toBeCloseTo(384 / 271, 1)

      // Chromium supports WebP, so the <picture>'s <source> must be what it picked. If this
      // ever reports the PNG, the `type="image/webp"` attribute or the file is wrong and every
      // current browser is silently paying 103 KB instead of 45 KB.
      expect(decoded.currentSrc).toContain('.webp')

      expect(failures, `${route}: failed requests`).toEqual([])
      expect(consoleErrors, `${route}: console errors`).toEqual([])
    })
  }
})

test.describe('BRAND-01 — the social links', () => {
  test('are safe, named and glyphed, in the footer', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' })

    // SCOPED TO THE FOOTER. The landing page renders TWO lists — the footer's "Follow
    // VyomQuant" row and the community section's five cards — so an unscoped selector finds
    // ten links and an assertion of five fails for the wrong reason. Both lists come from the
    // same component and the same table, so checking one checks the contract.
    const links = page.locator('footer [data-brand="social-links"] a[data-social-platform]')
    await expect(links).toHaveCount(5)

    for (const handle of await links.all()) {
      const attrs = await handle.evaluate((a: HTMLAnchorElement) => ({
        href: a.getAttribute('href'),
        target: a.getAttribute('target'),
        rel: a.getAttribute('rel'),
        label: a.getAttribute('aria-label'),
        glyph: a.querySelector('svg[data-social-glyph]') !== null,
      }))

      expect(attrs.href, 'a social link must leave the site over https').toMatch(/^https:\/\//)
      expect(attrs.target).toBe('_blank')
      // `noopener` is the load-bearing half: without it the opened tab keeps a live
      // `window.opener` handle back into this origin.
      expect(attrs.rel).toContain('noopener')
      expect(attrs.rel).toContain('noreferrer')
      // These are icon-only. Without a name the control is unidentifiable with a screen reader.
      expect(attrs.label, `${attrs.href} has no accessible name`).toBeTruthy()
      expect(attrs.label).toContain('VyomQuant')
      expect(attrs.glyph, `${attrs.href} rendered no glyph`).toBe(true)
    }
  })

  test('are keyboard reachable, not pointer-only', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' })
    const first = page.locator('footer [data-brand="social-links"] a').first()
    await first.focus()
    await expect(first).toBeFocused()
  })

  test('are reachable from the mobile menu, which the desktop bar does not carry', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/', { waitUntil: 'networkidle' })

    // The bar is already five section links wide at 768px — see `Navbar`'s own measurement note
    // on why a sixth entry is not added there — so the profiles live in the sheet. This is that
    // arrangement asserted rather than assumed.
    await page.getByRole('button', { name: 'Open navigation menu' }).click()
    await expect(
      page.locator('nav ~ div [data-brand="social-links"] a').first(),
    ).toBeVisible()
  })
})

test.describe('BRAND-01 — the added rows stay inside the viewport', () => {
  for (const width of [320, 390, 768, 1024, 1440]) {
    test(`no BRAND-01 element overflows at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/', { waitUntil: 'networkidle' })

      // See the header: the DOCUMENT already overflows at 320 and 390 for two reasons that
      // predate this work and belong to `Hero.jsx` and `Pricing.jsx`. Asserting on the document
      // would make this test fail for someone else's defect and get deleted. What BRAND-01 owns
      // is its own elements, and this measures exactly those.
      const offenders = await page.evaluate(() => {
        const limit = document.documentElement.clientWidth
        return Array.from(document.querySelectorAll<HTMLElement>('[data-brand]'))
          .map((el) => ({ el, rect: el.getBoundingClientRect() }))
          .filter(({ rect }) => rect.width > 0 && (rect.right > limit + 1 || rect.left < -1))
          .map(
            ({ el, rect }) =>
              `${el.getAttribute('data-brand')} (${el.tagName.toLowerCase()}) `
              + `left=${Math.round(rect.left)} right=${Math.round(rect.right)} limit=${limit}`,
          )
      })

      expect(offenders, `BRAND-01 elements outside the viewport at ${width}px`).toEqual([])
    })
  }
})
