/**
 * The landing page's builder showcase (audit F7) shows the real product, not a picture of it.
 *
 * - The four blocks and the compatibility matrix are the backend registry's: every value in
 *   `showcaseRegistry.js` deep-matches the backend-generated fixture.
 * - Every wire it draws is accepted, and the refused wire is refused, by the builder's own
 *   connection check, run over the fixture's full registry as well as the slice.
 * - The refusal agrees with the backend's own verdict for that edge (fixture case "R5 rejects
 *   INDICATOR feeding ACTION"): same code, same permitted categories, same fix hint. The
 *   headline is the builder's wording of it; the backend prints the list as a Python list.
 * - The refusal on screen is `connectionRefusalLines` of that verdict, character for character.
 * - If the check ever stops agreeing with the picture, nothing is drawn (fail closed).
 * - The cards are `builder/NodeCard`, the card the builder canvas draws.
 * - It carries no motion of its own (ADR-0008: one signature moment, the hero).
 */

import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'

import fixture from '../../fixtures/backend_edge_verdicts.json'
import BuilderShowcase, {
  SHOWCASE_EDGES,
  SHOWCASE_NODES,
  SHOWCASE_REFUSED_EDGE,
  evaluateShowcase,
} from '../../../src/components/landing/BuilderShowcase'
import {
  SHOWCASE_BLOCKS,
  SHOWCASE_COMPATIBILITY,
} from '../../../src/components/landing/showcaseRegistry'
import { buildRegistryIndex, checkConnection } from '../../../src/lib/connectionLegality'
import { connectionRefusalLines } from '../../../src/lib/connectionRefusal'
import {
  REFUSAL_HEADLINE_PREFIX,
  connectionRefusalLines as builderRefusalLines,
} from '../../../src/pages/StrategyBuilder'

const SRC = path.resolve(__dirname, '../../../src')
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')

const backendBlock = (blockId) => fixture.registry.blocks.find((block) => block.block_id === blockId)
const portsOf = (ports) => ports.map(({ port, type }) => ({ port, type }))

describe('showcaseRegistry matches the backend registry', () => {
  it.each(SHOWCASE_BLOCKS.map((block) => [block.block_id, block]))('%s', (blockId, block) => {
    const backend = backendBlock(blockId)
    expect(backend, `${blockId} is not in the backend registry`).toBeTruthy()
    expect(block.display_name).toBe(backend.display_name)
    expect(block.category).toBe(backend.category)
    expect(block.inputs.map((p) => ({ ...p }))).toEqual(portsOf(backend.inputs))
    expect(block.outputs.map((p) => ({ ...p }))).toEqual(portsOf(backend.outputs))
    expect([...block.allowed_predecessor_categories]).toEqual(backend.allowed_predecessor_categories)
    expect([...block.allowed_successor_categories]).toEqual(backend.allowed_successor_categories)
    expect(block.execution_semantics).toBe(backend.execution_semantics)
  })

  it('the compatibility matrix is the backend one, whole', () => {
    expect(JSON.parse(JSON.stringify(SHOWCASE_COMPATIBILITY))).toEqual(
      fixture.registry.compatibility_matrix,
    )
  })
})

describe('the connection verdicts are the builder check', () => {
  const graph = {
    nodes: SHOWCASE_NODES.map(({ id, blockId }) => ({
      id,
      block_id: blockId,
      category: backendBlock(blockId).category,
      params: {},
      inputs: [],
      outputs: [],
      ui: {},
    })),
    edges: [],
  }
  const fullRegistry = buildRegistryIndex(fixture.registry)

  it('every drawn wire is accepted, against the slice and the full backend registry', () => {
    const { accepted } = evaluateShowcase()
    expect(accepted).toHaveLength(SHOWCASE_EDGES.length)
    accepted.forEach(({ edge, verdict }) => {
      expect(verdict.accepted, edge.id).toBe(true)
      expect(checkConnection(graph, edge, fullRegistry).accepted, edge.id).toBe(true)
    })
  })

  it('the shortcut wire is refused, identically against the full registry', () => {
    const { refused, refusalLines } = evaluateShowcase()
    const fullRegistryVerdict = checkConnection(graph, SHOWCASE_REFUSED_EDGE, fullRegistry)
    expect(refused.accepted).toBe(false)
    expect(refused.code).toBe('ILLEGAL_CATEGORY_FLOW')
    expect(fullRegistryVerdict.issue).toEqual(refused.issue)
    expect(refusalLines).toEqual(connectionRefusalLines(refused.issue))
    expect(refusalLines).toHaveLength(2)
  })

  it('agrees with the backend verdict for the same edge', () => {
    const backend = fixture.cases.find((c) => c.name === 'R5 rejects INDICATOR feeding ACTION')
    expect(backend, 'fixture case missing').toBeTruthy()
    expect(backend.edge.source_port).toBe(SHOWCASE_REFUSED_EDGE.source_port)
    expect(backend.edge.target_port).toBe(SHOWCASE_REFUSED_EDGE.target_port)
    const { refused } = evaluateShowcase()
    expect(refused.code).toBe(backend.verdict.code)
    expect(refused.issue.severity).toBe(backend.verdict.severity)
    expect([...refused.issue.expected]).toEqual(backend.verdict.expected)
    expect(refused.issue.actual).toBe(backend.verdict.actual)
    expect(refused.issue.fix_hint).toBe(backend.verdict.fix_hint)
  })

  it('the builder page re-exports the same wording function', () => {
    expect(builderRefusalLines).toBe(connectionRefusalLines)
    expect(REFUSAL_HEADLINE_PREFIX).toBe('Cannot connect: ')
  })
})

describe('<BuilderShowcase />', () => {
  it('renders the refusal exactly as the check words it, in the builder surface', () => {
    const { refusalLines } = evaluateShowcase()
    render(<BuilderShowcase />)
    const refusal = screen.getByTestId('builder-showcase-refusal')
    expect(refusal.getAttribute('data-code')).toBe('ILLEGAL_CATEGORY_FLOW')
    expect(within(refusal).getByText(refusalLines[0])).toBeTruthy()
    expect(within(refusal).getByText(refusalLines[1])).toBeTruthy()
    expect(refusalLines[0]).toBe(
      "Cannot connect: INDICATOR cannot feed ACTION: 'ema' may only feed FEATURE_ENGINEERING, INDICATOR, LOGIC, MATH.",
    )
    expect(refusalLines[1]).toBe(
      '→ Insert a block of a permitted category between the two, or connect to a different block.',
    )
  })

  it('draws every node with the builder card, and marks the canvas all-accepted', () => {
    render(<BuilderShowcase />)
    expect(screen.getByTestId('builder-showcase-canvas').getAttribute('data-all-accepted')).toBe(
      'true',
    )
    const stages = screen.getAllByTestId('node-stage')
    expect(stages.map((el) => el.getAttribute('data-node-id'))).toEqual(
      SHOWCASE_NODES.map((node) => node.id),
    )
    SHOWCASE_NODES.forEach((node) => {
      expect(screen.getByText(node.label)).toBeTruthy()
    })
  })

  it('draws one dot per declared port, typed', () => {
    const { container } = render(<BuilderShowcase />)
    const expected = SHOWCASE_NODES.reduce((sum, node) => {
      const block = SHOWCASE_BLOCKS.find((b) => b.block_id === node.blockId)
      return sum + block.inputs.length + block.outputs.length
    }, 0)
    expect(container.querySelectorAll('[data-port-type]')).toHaveLength(expected)
  })

  it('has no motion of its own and no colour literals', () => {
    const source = read('components/landing/BuilderShowcase.jsx')
    expect(source).not.toMatch(/from ['"]motion/)
    expect(source).not.toMatch(/animate-|@keyframes|transition-/)
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
  })

  it('the Logic chapter places it first, under #build', () => {
    const source = read('components/landing/ChapterLogic.jsx')
    const build = source.slice(source.indexOf('id="build"'))
    expect(build.indexOf('<Suspense')).toBeGreaterThan(-1)
    expect(build.indexOf('<BuilderShowcase />')).toBeGreaterThan(build.indexOf('<Suspense'))
    expect(build.indexOf('<ShowcaseBoundary>')).toBeLessThan(build.indexOf('<Suspense'))
    // Lazy, so the builder's legality code stays out of the landing chunk.
    expect(source).toMatch(/lazy\(\(\) => import\('\.\/BuilderShowcase'\)\)/)
    expect(source).not.toMatch(/import BuilderShowcase from/)
  })

  it('the cards are shown, not interactive: no hover state, no transition, a valid border', async () => {
    const { container } = render(<BuilderShowcase />)
    const frame = container.querySelector('[data-showcase-node="feed"] > div')
    const before = frame.getAttribute('style')
    expect(frame.style.cursor).toBe('default')
    expect(frame.style.transition).toBe('')
    // The resting border is real CSS: a `var()` token with `90` appended was not.
    expect(before).toMatch(/border: 2px solid color-mix\(in srgb, var\(--[a-z-]+\) 56%, transparent\)/)
    const { fireEvent } = await import('@testing-library/react')
    fireEvent.mouseEnter(frame)
    expect(frame.getAttribute('style')).toBe(before)
  })
})
