/**
 * The hero graph's one wiring sequence (docs/adr/ADR-0008-landing-signature-motion.md).
 *
 * These pin the ADR's limits at the source:
 *   - every animation rule sits inside `prefers-reduced-motion: no-preference`;
 *   - `--motion-signature-step` is used by the hero graph's stylesheet and nothing else;
 *   - the markup is the still graph plus the step order, and a re-mount over a prerendered copy
 *     continues the sequence (or shows the still) instead of restarting it.
 * What the browser actually draws is measured in tests/e2e/landingSignatureMotion.spec.ts.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import StrategyGraph, { startOffset } from '../../../src/components/landing/StrategyGraph.jsx'

const ROOT = join(__dirname, '../../..')
const CSS = readFileSync(join(ROOT, 'src/components/landing/strategyGraph.css'), 'utf8')

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(jsx?|tsx?|css)$/.test(name)) out.push(path)
  }
  return out
}

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute('data-sg-played')
})

describe('the stylesheet', () => {
  it('declares nothing outside prefers-reduced-motion: no-preference', () => {
    const css = stripComments(CSS).trim()
    const open = '@media (prefers-reduced-motion: no-preference) {'
    expect(css.startsWith(open)).toBe(true)
    // The media block is the whole file: its closing brace is the last character.
    let depth = 0
    let closedAt = -1
    for (let i = css.indexOf('{'); i < css.length; i += 1) {
      if (css[i] === '{') depth += 1
      if (css[i] === '}') depth -= 1
      if (depth === 0) {
        closedAt = i
        break
      }
    }
    expect(closedAt).toBe(css.length - 1)
  })

  it('animates only opacity, transform and stroke-dashoffset, once', () => {
    const css = stripComments(CSS)
    const props = [...css.matchAll(/@keyframes[^{]+\{([\s\S]*?\}\s*)\}/g)]
      .flatMap(([, body]) => [...body.matchAll(/([a-z-]+)\s*:/g)].map(([, p]) => p))
    expect(new Set(props)).toEqual(new Set(['opacity', 'transform', 'stroke-dashoffset']))
    expect(css).toMatch(/animation-iteration-count:\s*1;/)
    expect(css).not.toMatch(/infinite/)
  })

  it('takes its duration from the token, with no duration of its own', () => {
    const css = stripComments(CSS)
    expect(css).toMatch(/animation-duration:\s*var\(--motion-signature-step\)/)
    // The only time literal allowed is the `0ms` fallback for `--sg-offset`.
    expect([...css.matchAll(/\b\d+(\.\d+)?m?s\b/g)].map(([m]) => m)).toEqual(['0ms'])
  })
})

describe('--motion-signature-step', () => {
  it('is used by the hero graph stylesheet and nowhere else in src/', () => {
    const allowed = new Set([
      'src/styles/tokens.css',
      'src/design/tokens.js',
      'src/components/landing/strategyGraph.css',
    ])
    const users = walk(join(ROOT, 'src'))
      .filter((f) => /motion-signature-step|signatureStep/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f))
    expect(new Set(users)).toEqual(allowed)
  })
})

describe('startOffset', () => {
  const doc = (played) => {
    const el = document.createElement('html')
    if (played) el.setAttribute('data-sg-played', '')
    return { documentElement: el }
  }
  const perf = (fcp, now) => ({
    now: () => now,
    getEntriesByName: (name) => (name === 'first-contentful-paint' && fcp != null ? [{ startTime: fcp }] : []),
  })

  it('plays from the start on the first mount of a page load', () => {
    expect(startOffset(doc(false), perf(300, 900))).toBe('0ms')
  })

  it('continues a prerendered copy from first contentful paint', () => {
    expect(startOffset(doc(true), perf(300, 900))).toBe('-600ms')
  })

  it('renders still when it cannot tell how far a prerendered copy got', () => {
    expect(startOffset(doc(true), perf(null, 900))).toBeNull()
    expect(startOffset({}, perf(300, 900))).toBeNull()
  })
})

describe('the markup', () => {
  it('is the still graph, with each element placed in the order', () => {
    const { container } = render(<StrategyGraph />)
    const svg = container.querySelector('svg')
    expect(svg.classList.contains('sg-graph')).toBe(true)
    expect(svg.style.getPropertyValue('--sg-offset')).toBe('0ms')

    const nodes = svg.querySelectorAll('[data-sg-kind="node"]')
    const wires = svg.querySelectorAll('[data-sg-kind="wire"]')
    expect(nodes).toHaveLength(9) // 8 blocks + the refusal message
    expect(wires).toHaveLength(10) // 9 wires + the refused wire's reveal mask
    for (const el of [...nodes, ...wires]) {
      expect(el.style.getPropertyValue('--sg-step')).toMatch(/^[0-7]$/)
    }
    for (const el of wires) expect(el.getAttribute('pathLength')).toBe('1')
    // The refusal is last, after its wire.
    const last = Math.max(...[...nodes, ...wires].map((el) => Number(el.style.getPropertyValue('--sg-step'))))
    expect(last).toBe(7)
  })

  it('drops the motion class once the sequence is over, so a resize cannot replay it', () => {
    vi.useFakeTimers()
    try {
      const { container } = render(<StrategyGraph />)
      const svg = container.querySelector('svg')
      expect(svg.classList.contains('sg-graph')).toBe(true)
      act(() => vi.advanceTimersByTime(2599))
      expect(svg.classList.contains('sg-graph')).toBe(true)
      act(() => vi.advanceTimersByTime(1))
      expect(svg.classList.contains('sg-graph')).toBe(false)
      expect(svg.style.getPropertyValue('--sg-offset')).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives the refused wire a mask id of its own', () => {
    const { container } = render(
      <>
        <StrategyGraph />
        <StrategyGraph />
      </>,
    )
    const ids = [...container.querySelectorAll('mask')].map((m) => m.id)
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) {
      expect(container.querySelector(`path[mask="url(#${id})"]`)).not.toBeNull()
    }
  })

  it('marks the page as played, so a later mount does not restart it', () => {
    render(<StrategyGraph />)
    expect(document.documentElement.hasAttribute('data-sg-played')).toBe(true)
    cleanup()
    // jsdom records no paint, so a re-mount cannot place itself and renders still.
    const { container } = render(<StrategyGraph />)
    expect(container.querySelector('svg').classList.contains('sg-graph')).toBe(false)
  })
})
