/**
 * The builder showcase when something is wrong.
 *
 * - If the connection check stops agreeing with the picture, the section draws nothing rather
 *   than a strategy the builder would refuse (fail closed).
 * - If its lazy chunk fails to load, only the section is lost: the rest of the Logic chapter
 *   still renders, instead of the error reaching the app-level boundary and taking the whole
 *   landing page with it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

afterEach(() => {
  cleanup()
  vi.doUnmock('../../../src/components/landing/showcaseRegistry')
  vi.doUnmock('../../../src/components/landing/BuilderShowcase')
  vi.resetModules()
})

describe('fail closed', () => {
  it('draws nothing when a drawn wire stops being accepted', async () => {
    vi.resetModules()
    vi.doMock('../../../src/components/landing/showcaseRegistry', async (importOriginal) => {
      const real = await importOriginal()
      // EMA's SCALAR_SERIES no longer feeds the comparison's SCALAR_SERIES ports.
      return {
        ...real,
        SHOWCASE_COMPATIBILITY: { ...real.SHOWCASE_COMPATIBILITY, SCALAR_SERIES: [] },
      }
    })
    const { default: BuilderShowcase, evaluateShowcase } = await import(
      '../../../src/components/landing/BuilderShowcase'
    )
    expect(evaluateShowcase().accepted.some(({ verdict }) => !verdict.accepted)).toBe(true)
    const { container } = render(<BuilderShowcase />)
    expect(container.innerHTML).toBe('')
  })

  it('draws nothing when the shortcut wire stops being refused', async () => {
    vi.resetModules()
    vi.doMock('../../../src/components/landing/showcaseRegistry', async (importOriginal) => {
      const real = await importOriginal()
      return {
        ...real,
        // EMA may now feed an action, and a scalar series may feed a signal.
        SHOWCASE_BLOCKS: real.SHOWCASE_BLOCKS.map((block) =>
          block.block_id === 'ema'
            ? { ...block, allowed_successor_categories: [...block.allowed_successor_categories, 'ACTION'] }
            : block.block_id === 'action_buy_market'
              ? { ...block, allowed_predecessor_categories: ['LOGIC', 'INDICATOR'] }
              : block,
        ),
        SHOWCASE_COMPATIBILITY: {
          ...real.SHOWCASE_COMPATIBILITY,
          SCALAR_SERIES: ['SCALAR_SERIES', 'SIGNAL'],
        },
      }
    })
    const { default: BuilderShowcase, evaluateShowcase } = await import(
      '../../../src/components/landing/BuilderShowcase'
    )
    expect(evaluateShowcase().refused.accepted).toBe(true)
    const { container } = render(<BuilderShowcase />)
    expect(container.innerHTML).toBe('')
  })
})

describe('a failed chunk', () => {
  it('leaves the rest of the Logic chapter standing', async () => {
    vi.resetModules()
    vi.doMock('../../../src/components/landing/BuilderShowcase', () => {
      throw new Error('Failed to fetch dynamically imported module')
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { default: ChapterLogic } = await import('../../../src/components/landing/ChapterLogic')
    render(
      <MemoryRouter>
        <ChapterLogic />
      </MemoryRouter>,
    )
    // The placeholder shows while the import is pending, then the boundary removes it.
    await vi.waitFor(() => {
      expect(screen.queryByTestId('builder-showcase-placeholder')).toBeNull()
    })
    expect(screen.getByText('A canvas, not a code editor')).toBeTruthy()
    expect(screen.getByText('Block palette')).toBeTruthy()
    expect(document.querySelector('#build').children).toHaveLength(0)
    errors.mockRestore()
  })
})
