/**
 * tests/e2e/builderShowcase.spec.ts: the landing page's builder showcase (`#build`, audit F7),
 * in a real browser.
 *
 *   1. At every width it fits: no horizontal page scroll. Four 170px-minimum cards in a row
 *      overflowed at 1024px, which is why the row starts at `xl`.
 *   2. It arrives (it is lazy) and shows the refusal in the builder's words.
 *   3. It does not move: no animation inside it, and nothing changes under the pointer
 *      (ADR-0008). Cards have a real border at rest (the old `var()` + `90` was invalid CSS).
 *   4. The placeholder it replaces holds its height to within 12%.
 *
 * Tagged `(@layout)` in each title so the existing `layout` project runs it.
 */
import { test, expect, type Page } from '@playwright/test'

const WIDTHS = [1440, 1280, 1024, 768, 390, 320]

async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await page.addInitScript(() => {
    try {
      localStorage.setItem('vq.analyticsConsent.v1', 'denied')
    } catch {}
  })
  await page.goto('/')
  const figure = page.locator('#build figure')
  await figure.waitFor()
  await figure.scrollIntoViewIfNeeded()
  return figure
}

for (const width of WIDTHS) {
  test(`#build fits at ${width}px and shows the real refusal (@layout)`, async ({ page }) => {
    const figure = await open(page, width)

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow, `horizontal scroll at ${width}px`).toBe(0)

    await expect(figure.getByTestId('builder-showcase-canvas')).toHaveAttribute(
      'data-all-accepted',
      'true',
    )
    const refusal = figure.getByTestId('builder-showcase-refusal')
    await expect(refusal).toHaveAttribute('data-code', 'ILLEGAL_CATEGORY_FLOW')
    await expect(refusal).toContainText("Cannot connect: INDICATOR cannot feed ACTION: 'ema' may only feed")
    await expect(figure.locator('[data-testid="node-stage"]')).toHaveCount(5)

    const card = figure.locator('[data-showcase-node="feed"] > div').first()
    const read = () =>
      card.evaluate((el) => {
        const s = getComputedStyle(el)
        return {
          width: s.borderTopWidth,
          style: s.borderTopStyle,
          color: s.borderTopColor,
          h: el.getBoundingClientRect().height,
        }
      })
    const rest = await read()
    expect(rest.width).toBe('2px')
    expect(rest.style).toBe('solid')
    await card.hover()
    expect(await read()).toEqual(rest)

    const animations = await page.evaluate(
      () => document.querySelector('#build')!.getAnimations({ subtree: true }).length,
    )
    expect(animations).toBe(0)
  })
}

test('the placeholder holds the showcase height within 12% at each layout (@layout)', async ({
  page,
}) => {
  for (const width of [1440, 1024, 768, 390, 320]) {
    // Hold the lazy chunk so the fallback is what renders, then measure it.
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(/BuilderShowcase[^/]*\.jsx?(\?.*)?$/, async (route) => {
      await held
      await route.continue()
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    const placeholder = page.getByTestId('builder-showcase-placeholder')
    await placeholder.waitFor()
    const reserved = (await placeholder.boundingBox())!.height
    release()
    await page.locator('#build figure').waitFor()
    const real = (await page.locator('#build').boundingBox())!.height
    await page.unroute(/BuilderShowcase[^/]*\.jsx?(\?.*)?$/)
    expect(Math.abs(real - reserved) / real, `${width}px: reserved ${reserved}, real ${real}`).toBeLessThan(0.12)
  }
})
