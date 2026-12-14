/**
 * tests/e2e/landingResponsive.spec.ts — MOBILE-OVF-01's regression gate.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE DEFECT THIS EXISTS FOR, AND WHY NOTHING CAUGHT IT
 * ═══════════════════════════════════════════════════════════════════════════
 * `/` scrolled sideways by 381px at a 320px viewport: `documentElement.scrollWidth` measured
 * 701px. The cause was one `position: absolute` screen-reader label inside the pricing table's
 * `overflow-x-auto` container, escaping it because the container was not a positioned ancestor
 * and therefore not those spans' containing block. `components/landing/Pricing.jsx` carries the
 * full account at the call site.
 *
 * Nothing caught it because nothing measured it. `tests/e2e/overflowDiagnostic.spec.ts` is tagged
 * `@diag` and has NO assertions — its own header calls it "a hand-run investigative tool with no
 * assertions — never a gate". `routeSweep.spec.ts` reads `scrollWidth` but is `@sweep`, which no
 * workflow runs. So the project had two instruments that could see this and neither could fail.
 *
 * This one asserts.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * IT IS A CI GATE, VIA THE EXISTING `layout` PROJECT
 * ═══════════════════════════════════════════════════════════════════════════
 * Every test here carries `(@layout)` in its title, so `playwright.config.ts`'s `layout`
 * project picks it up and `.github/workflows/11-layout.yml` runs it with no change to either —
 * that workflow already runs `npx playwright test --project=layout`, chromium-only, with the
 * browser download cached on the lockfile's resolved Playwright version.
 *
 * NO NEW WORKFLOW. A second browser workflow would pay for a second chromium download to
 * answer a question the existing one is already configured to ask, and `11-layout.yml`'s own
 * header is explicit that the cold `playwright install` is the expensive part. The tag is also
 * what keeps this OUT of the `chromium`/`firefox`/`webkit` projects, which `grepInvert` every
 * tagged sweep — without it, a bare `npx playwright test` would run these nine widths three
 * times over for three identical answers.
 *
 * The tag is in the TITLE and not in a comment, because that is what Playwright's `grep`
 * matches: `strategyBuilderLayout.spec.ts` puts it in its `describe` title and
 * `overflowDiagnostic.spec.ts` in each `test` title. A tag mentioned only in a file header
 * reads as tagged and runs in the wrong project — measured while writing this: a naive scan
 * for the four tag strings reported `brandingSmoke.spec.ts` as carrying all four, because its
 * header discusses them in prose.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ONE TEST PER WIDTH, AND THAT IS NOT COSMETIC
 * ═══════════════════════════════════════════════════════════════════════════
 * The first version looped nine widths inside a single `test()` and died on Playwright's 30s
 * per-test timeout at the sixth — after reporting five passes, which is the worst possible
 * outcome: a green-looking log and four widths never measured. One `test()` per width gets each
 * its own timeout and its own line in the report, so a failure names the width.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * HOW A FAILURE EXPLAINS ITSELF
 * ═══════════════════════════════════════════════════════════════════════════
 * A bare "scrollWidth 701 > 320" sends the next reader to a bounding-box walk, and a
 * bounding-box walk is what produced the two WRONG answers this investigation started from: it
 * reports an element's LAYOUT box, so `Hero.jsx`'s 1152px ambient glow (clipped by
 * `overflow-hidden`) and the pricing table itself (clipped by `overflow-x-auto`) both look like
 * offenders while contributing nothing.
 *
 * So when the page overflows, this spec attributes by REMOVAL — hide a subtree, re-measure,
 * restore — and prints the chain down to the elements whose removal actually narrows the page.
 * That method is what found the real cause; it is built into the failure message so the next
 * person does not have to rediscover it.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * MEASURED TWICE: ON LOAD AND AFTER SETTLING
 * ═══════════════════════════════════════════════════════════════════════════
 * `Pricing` fetches a localized catalogue, so the plan columns and the currency `<select>`
 * re-render after first paint; the hero's web fonts land late too. A page can be inside the
 * viewport at `networkidle` and overflow a second later, which is the version a visitor sees.
 * Both readings are asserted.
 */

import { expect, test } from '@playwright/test'

/**
 * Phones, then the two breakpoints a previous fix already addressed, then desktop.
 *
 * 320 is the narrowest viewport in practical use (iPhone SE 1st gen, and the width Chrome's
 * device toolbar opens on). 360/375/390/414 are the four most common Android and iPhone widths.
 * 768 and 1024 are in the list because commit 42d3463 fixed clipping at exactly those two and
 * nothing has held them since.
 */
const WIDTHS = [320, 360, 375, 390, 414, 768, 1024, 1280, 1440] as const

/** Settling time for the catalogue read, the web fonts and the logo's `<picture>`. */
const SETTLE_MS = 1200

type Audit = {
  scrollWidth: number
  clientWidth: number
  attribution: string[]
  overflowingSections: string[]
  clipped: string[]
  pricing: null | {
    scrollable: boolean
    focusable: boolean
    named: boolean
    clientWidth: number
    scrollWidth: number
  }
}

/**
 * Everything measured in one `evaluate`, because each reading has to be taken against the same
 * layout. Splitting them into separate round trips would let a late re-render land between two
 * assertions and produce a pair of numbers that were never simultaneously true.
 */
async function audit(page: import('@playwright/test').Page): Promise<Audit> {
  return page.evaluate(() => {
    const doc = document.documentElement
    const scrollWidth = doc.scrollWidth
    const clientWidth = doc.clientWidth

    const describe = (el: Element) => {
      const cls =
        typeof el.className === 'string' && el.className.trim() !== ''
          ? '.' + el.className.trim().split(/\s+/).slice(0, 5).join('.')
          : ''
      return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}`
    }

    /** Hide `el`, re-read scrollWidth, restore. Returns how much the page narrowed. */
    const drop = (el: HTMLElement) => {
      const previous = el.style.display
      el.style.display = 'none'
      const measured = doc.scrollWidth
      el.style.display = previous
      return scrollWidth - measured
    }

    // Only walked when there is something to explain — it is O(n) `display` toggles, each
    // forcing a synchronous reflow, and on a page that fits there is nothing to attribute.
    const attribution: string[] = []
    if (scrollWidth > clientWidth) {
      const walk = (el: HTMLElement, depth: number, trail: string) => {
        if (depth > 18) return
        const contributing = (Array.from(el.children) as HTMLElement[]).filter((c) => drop(c) > 0)
        if (contributing.length === 0) {
          attribution.push(trail)
          return
        }
        for (const child of contributing) {
          walk(child, depth + 1, `${trail}\n    > ${describe(child)} [-${drop(child)}px]`)
        }
      }
      walk(document.body, 0, 'body')
    }

    const overflowingSections = Array.from(
      document.querySelectorAll<HTMLElement>('nav, main > section, footer, header'),
    )
      .map((el) => ({ label: describe(el), rect: el.getBoundingClientRect() }))
      .filter((s) => s.rect.width > 0 && (s.rect.right > clientWidth + 1 || s.rect.left < -1))
      .map((s) => `${s.label} left=${Math.round(s.rect.left)} right=${Math.round(s.rect.right)}`)

    /*
     * Anything a visitor has to read or press, crossing the viewport edge.
     *
     * Headings are in the list because a clipped `<h2>` is the defect commit 42d3463 fixed at
     * 768px and 1024px, and nothing has held those widths since.
     *
     * The pricing table's own cells are EXCLUDED by `closest('[role="region"]')`: they are
     * supposed to extend past the viewport — that is what the scroll region is for, and the
     * region's own containment is asserted separately below. Without this exclusion the check
     * would demand the exact layout the fix deliberately produces.
     */
    const clipped = Array.from(
      document.querySelectorAll<HTMLElement>('a, button, select, input, h1, h2, h3'),
    )
      .filter((el) => {
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) return false
        if (getComputedStyle(el).visibility === 'hidden') return false
        if (el.closest('[role="region"]') !== null) return false
        return r.right > clientWidth + 1 || r.left < -1
      })
      .map((el) => {
        const r = el.getBoundingClientRect()
        return (
          `${describe(el)} "${(el.textContent ?? '').trim().slice(0, 32)}" `
          + `left=${Math.round(r.left)} right=${Math.round(r.right)}`
        )
      })

    const region = document.querySelector<HTMLElement>('#pricing [role="region"]')
    const pricing =
      region === null
        ? null
        : {
            scrollable: region.scrollWidth > region.clientWidth,
            focusable: region.tabIndex === 0,
            named: region.getAttribute('aria-labelledby') !== null,
            clientWidth: region.clientWidth,
            scrollWidth: region.scrollWidth,
          }

    return { scrollWidth, clientWidth, attribution, overflowingSections, clipped, pricing }
  })
}

const explain = (width: number, label: string, a: Audit) =>
  `${label} at ${width}px: scrollWidth ${a.scrollWidth} > clientWidth ${a.clientWidth} `
  + `(+${a.scrollWidth - a.clientWidth}px).\n\n`
  + 'Attributed by removal — these subtrees really widen the document (a bounding-box walk\n'
  + 'would also name every element merely CLIPPED by an ancestor, which is how this\n'
  + "investigation's first two answers were both wrong):\n  "
  + (a.attribution.length === 0 ? '(nothing — the cause is out of flow or on <html>/<body>)' : a.attribution.join('\n  '))

for (const width of WIDTHS) {
  test(`(@layout) / fits a ${width}px viewport, on load and after settling`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/', { waitUntil: 'networkidle' })

    // FIRST READING. A page that fits only after its async reads resolve still showed a
    // sideways scrollbar to whoever arrived first.
    const onLoad = await audit(page)
    expect(onLoad.scrollWidth, explain(width, 'on load', onLoad)).toBeLessThanOrEqual(
      onLoad.clientWidth,
    )

    // SECOND READING, after the catalogue, the fonts and the logo have landed.
    await page.waitForTimeout(SETTLE_MS)
    const settled = await audit(page)

    expect(settled.scrollWidth, explain(width, 'after settling', settled)).toBeLessThanOrEqual(
      settled.clientWidth,
    )
    expect(
      settled.overflowingSections,
      `sections crossing the viewport edge at ${width}px`,
    ).toEqual([])
    expect(
      settled.clipped,
      `headings or controls clipped by the viewport edge at ${width}px`,
    ).toEqual([])
  })
}

test.describe('the pricing capacity table scrolls itself, not the page (@layout)', () => {
  // 320 is where it matters and 1440 is where it must NOT scroll — asserting only the narrow
  // case would pass just as well if the table had been shrunk to fit, which is the outcome the
  // fix deliberately avoided ("nine columns of figures compressed into 288px is not a readable
  // table").
  test('at 320px it is a contained, focusable, named scroll region', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 })
    await page.goto('/', { waitUntil: 'networkidle' })
    await page.waitForTimeout(SETTLE_MS)

    const { pricing, scrollWidth, clientWidth } = await audit(page)
    expect(pricing, 'no [role="region"] inside #pricing').not.toBeNull()
    // The table still measures its full width — it was not squashed to fit.
    expect(pricing!.scrollWidth).toBeGreaterThan(pricing!.clientWidth)
    // And the overflow is the REGION's, not the document's.
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
    // WCAG 2.1.1: a region that scrolls must be reachable and movable from a keyboard, and a
    // `role="region"` must carry an accessible name or it is an unnamed landmark.
    expect(pricing!.focusable, 'the scroll region is not in the tab order').toBe(true)
    expect(pricing!.named, 'the scroll region has no accessible name').toBe(true)
  })

  test('the region really scrolls when driven from the keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 })
    await page.goto('/', { waitUntil: 'networkidle' })
    await page.waitForTimeout(SETTLE_MS)

    // `focusable: true` only says `tabIndex === 0`. This is the behaviour behind it: focus the
    // region, drive it, and the content moves — without the DOCUMENT moving with it.
    //
    // `ArrowRight`, NOT `End`. The first version pressed `End` and measured `scrollLeft === 0`,
    // which read as "the region does not scroll" and was really "End is the wrong key": Chromium
    // maps Home/End to the BLOCK axis, so on a container that overflows only horizontally it
    // does nothing. The arrow keys are what move the inline axis.
    const region = page.locator('#pricing [role="region"]')
    await region.focus()
    for (let press = 0; press < 6; press += 1) await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(300)

    const after = await page.evaluate(() => ({
      regionScrollLeft: document.querySelector('#pricing [role="region"]')!.scrollLeft,
      pageScrollLeft: window.scrollX,
    }))
    expect(after.regionScrollLeft, 'the region did not scroll').toBeGreaterThan(0)
    expect(after.pageScrollLeft, 'the page scrolled sideways instead').toBe(0)
  })

  test('at 1440px the whole table fits and the region does not scroll', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'networkidle' })
    await page.waitForTimeout(SETTLE_MS)

    const { pricing } = await audit(page)
    expect(pricing).not.toBeNull()
    expect(
      pricing!.scrollWidth,
      'the capacity table overflows its container on a desktop viewport',
    ).toBeLessThanOrEqual(pricing!.clientWidth)
  })
})
