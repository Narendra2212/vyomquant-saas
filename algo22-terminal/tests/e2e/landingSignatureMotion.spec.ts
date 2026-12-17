/**
 * tests/e2e/landingSignatureMotion.spec.ts: the hero graph's one wiring sequence (ADR-0008).
 *
 * What the ADR promises, measured in a real browser:
 *
 *   1. Under reduced motion nothing animates, and the graph is the still graph from the first frame.
 *   2. Without it, the sequence runs once, ends within 2.4s, and its last frame is that same
 *      still graph: every element in the same place, fully opaque, every wire fully drawn.
 *   3. Below 1024px (the stacked list) nothing animates.
 *   4. Once it has ended, crossing 1024px and back does not replay it.
 *
 * Tagged `(@layout)` in each title so the existing `layout` project and its workflow run it, as
 * `landingResponsive.spec.ts` explains.
 */
import { test, expect, type Page } from '@playwright/test'

const GRAPH = 'svg.sg-graph, svg[role="img"][aria-label^="Strategy graph"]'

async function settle(page: Page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('vq.analyticsConsent.v1', 'denied')
    } catch {}
  })
  await page.goto('/')
  // The mark is set by the client mount, so this is the copy React owns, not a prerendered one.
  await page.locator('html[data-sg-played]').waitFor({ state: 'attached' })
  await page.locator(GRAPH).first().waitFor({ state: 'attached' })
}

/** Every element the sequence touches: geometry, opacity and dash state. */
async function frame(page: Page) {
  return page.evaluate((selector) => {
    const svg = document.querySelector(selector)
    if (!svg) return null
    return [...svg.querySelectorAll('[data-sg-kind]')].map((el) => {
      const style = getComputedStyle(el)
      const box = el.getBoundingClientRect()
      return {
        kind: el.getAttribute('data-sg-kind'),
        box: [box.x, box.y, box.width, box.height].map((n) => Math.round(n)),
        opacity: style.opacity,
        dashoffset: style.strokeDashoffset,
      }
    })
  }, GRAPH)
}

async function graphAnimations(page: Page) {
  return page.evaluate((selector) => {
    const svg = document.querySelector(selector)
    return document
      .getAnimations()
      .filter((a) => svg?.contains((a.effect as KeyframeEffect | null)?.target ?? null))
      .map((a) => {
        const t = a.effect!.getTiming()
        return {
          delay: Number(t.delay),
          duration: Number(t.duration),
          iterations: t.iterations,
          state: a.playState,
        }
      })
  }, GRAPH)
}

test.describe('the landing hero graph wires itself once (@layout)', () => {
  test('(@layout) under reduced motion it is the still graph from the first frame', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await settle(page)

    expect(await graphAnimations(page)).toEqual([])
    const still = await frame(page)
    expect(still?.length).toBe(19) // 8 nodes, the refusal, 9 wires, the refused wire's mask
    for (const el of still!) {
      expect(el.opacity).toBe('1')
      if (el.kind === 'wire') expect(el.dashoffset).toMatch(/^0(px)?$/)
    }
  })

  test('(@layout) without it, the sequence plays once, ends by 2.4s, and ends on the still graph', async ({
    browser,
  }) => {
    const reduced = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    await settle(reduced)
    const still = await frame(reduced)
    await reduced.close()

    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'no-preference',
    })
    await settle(page)

    const timings = await graphAnimations(page)
    expect(timings.length).toBe(19)
    for (const t of timings) expect(t.iterations).toBe(1)
    const end = Math.max(...timings.map((t) => t.delay + t.duration))
    expect(end).toBeLessThanOrEqual(2400)

    await page.evaluate(async (selector) => {
      const svg = document.querySelector(selector)
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => svg?.contains((a.effect as KeyframeEffect | null)?.target ?? null))
          .map((a) => a.finished),
      )
    }, GRAPH)

    // At rest the motion class comes off, so the graph is the plain still markup.
    await page.locator('svg.sg-graph').waitFor({ state: 'detached' })
    expect(await graphAnimations(page)).toEqual([])
    expect(await frame(page)).toEqual(still)
    await page.close()
  })

  test('(@layout) after it ends, crossing 1024px and back does not replay it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await settle(page)
    await page.locator('svg.sg-graph').waitFor({ state: 'detached' })

    await page.setViewportSize({ width: 768, height: 900 })
    await page.setViewportSize({ width: 1440, height: 900 })
    expect(await graphAnimations(page)).toEqual([])
  })

  test('(@layout) below 1024px the stacked list does not animate', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await settle(page)

    const moving = await page.evaluate(() =>
      document
        .getAnimations()
        .map((a) => (a.effect as KeyframeEffect | null)?.target)
        .filter((el): el is Element => !!el && !!el.closest('svg[role="img"]'))
        .filter((el) => el.getClientRects().length > 0).length,
    )
    expect(moving).toBe(0)
  })
})
