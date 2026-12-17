/**
 * The builder showcase (audit F7): a crop of the builder canvas, drawn with the builder's own
 * parts, on the landing page's Logic chapter.
 *
 * Nothing here is a picture of the product. The cards are `builder/NodeCard`, the card the
 * builder canvas draws. The blocks and the port compatibility matrix are the backend registry's
 * (`showcaseRegistry.js`, checked against the backend-generated fixture). Every wire below is
 * passed through `lib/connectionLegality.checkConnection`, the check the builder runs while you
 * drag, and the refused one is worded by `lib/connectionRefusal.connectionRefusalLines` and shown
 * in the builder's own `ValidationSurface`. If the registry or the rules change, this section
 * changes with them, or its test fails.
 *
 * Four cards sit in a row from `xl` up; below that the card minimum (170px) would overflow, so
 * they stack, with the wires between them pointing down.
 *
 * It does not move. The landing page has one signature moment (ADR-0008), and it is the hero.
 */

import React from 'react'

import { NodeCard, handleOffset } from '../builder/NodeCard'
import { ValidationSurface } from '../builder/validationSurfaces'
import { buildRegistryIndex, checkConnection } from '../../lib/connectionLegality'
import { connectionRefusalLines } from '../../lib/connectionRefusal'
import { SHOWCASE_BLOCKS, SHOWCASE_COMPATIBILITY } from './showcaseRegistry'

const descriptor = (blockId) => SHOWCASE_BLOCKS.find((block) => block.block_id === blockId)

/** The canvas: an EMA crossover that buys at market. Ids are what the builder would key them by. */
export const SHOWCASE_NODES = Object.freeze([
  { id: 'feed', blockId: 'ohlcv_feed', label: 'OHLCV Feed' },
  { id: 'ema_fast', blockId: 'ema', label: 'EMA (fast)' },
  { id: 'ema_slow', blockId: 'ema', label: 'EMA (slow)' },
  { id: 'fast_above_slow', blockId: 'gt', label: 'Greater than' },
  { id: 'buy', blockId: 'action_buy_market', label: 'Buy (market)' },
])

const edge = (id, source, sourcePort, target, targetPort) =>
  Object.freeze({ id, source, source_port: sourcePort, target, target_port: targetPort })

/** The five wires the strategy needs. Each one is checked, not assumed. */
export const SHOWCASE_EDGES = Object.freeze([
  edge('feed-fast', 'feed', 'close', 'ema_fast', 'series'),
  edge('feed-slow', 'feed', 'close', 'ema_slow', 'series'),
  edge('fast-left', 'ema_fast', 'value', 'fast_above_slow', 'left'),
  edge('slow-right', 'ema_slow', 'value', 'fast_above_slow', 'right'),
  edge('cross-buy', 'fast_above_slow', 'out', 'buy', 'signal'),
])

/** The shortcut a first-time author tries: the indicator straight into the order. */
export const SHOWCASE_REFUSED_EDGE = edge('fast-buy', 'ema_fast', 'value', 'buy', 'signal')

const graphNode = ({ id, blockId }) => {
  const block = descriptor(blockId)
  return { id, block_id: blockId, category: block.category, params: {}, inputs: [], outputs: [], ui: {} }
}

/**
 * Run the builder's connection check over the showcase. Pure, so the test asserts the same
 * verdicts the section renders.
 */
export function evaluateShowcase() {
  const registry = buildRegistryIndex({
    blocks: SHOWCASE_BLOCKS.map((block) => ({ ...block, params: [] })),
    compatibility_matrix: SHOWCASE_COMPATIBILITY,
  })
  const graph = { nodes: SHOWCASE_NODES.map(graphNode), edges: [] }
  const accepted = SHOWCASE_EDGES.map((candidate) => ({
    edge: candidate,
    verdict: checkConnection(graph, candidate, registry),
  }))
  const refused = checkConnection(graph, SHOWCASE_REFUSED_EDGE, registry)
  return { accepted, refused, refusalLines: connectionRefusalLines(refused.issue) }
}

const portType = (nodeId, portName, side) => {
  const node = SHOWCASE_NODES.find((candidate) => candidate.id === nodeId)
  const ports = descriptor(node.blockId)[side]
  const found = ports.find((candidate) => candidate.port === portName)
  return found ? found.type : null
}

/** A port as a plain dot. The builder draws a React Flow handle here; the landing page has no canvas. */
const portDot = (side) => (port, index, total, color) => (
  <span
    key={`${side}-${port.port}`}
    aria-hidden="true"
    data-port={port.port}
    data-port-type={port.type}
    className="absolute size-2.5 -translate-y-1/2 rounded-full border-2 border-surface-canvas"
    style={{ top: handleOffset(index, total), [side === 'in' ? 'left' : 'right']: -6, background: color }}
  />
)

function Card({ node }) {
  const block = descriptor(node.blockId)
  return (
    <div data-showcase-node={node.id}>
      <NodeCard
        id={node.id}
        data={{
          category: block.category,
          label: node.label,
          block_id: block.block_id,
          inputs: block.inputs,
          outputs: block.outputs,
        }}
        renderInputPort={portDot('in')}
        renderOutputPort={portDot('out')}
        interactive={false}
      />
    </div>
  )
}

/** What travels between two columns, named by its port type: the thing the check reads. */
function Wire({ edges }) {
  const types = [...new Set(edges.map((wire) => portType(wire.source, wire.source_port, 'outputs')))]
  return (
    <div
      className="flex items-center justify-center gap-1 font-mono text-micro text-content-secondary xl:flex-col"
      data-showcase-wire={edges.map((wire) => wire.id).join(' ')}
    >
      <span aria-hidden="true" className="text-content-muted">
        <span className="xl:hidden">↓</span>
        <span className="hidden xl:inline">→</span>
      </span>
      <span>{types.join(', ')}</span>
    </div>
  )
}

const COLUMNS = [['feed'], ['ema_fast', 'ema_slow'], ['fast_above_slow'], ['buy']]

export default function BuilderShowcase() {
  const { accepted, refused, refusalLines } = evaluateShowcase()
  const allAccepted = accepted.every(({ verdict }) => verdict.accepted)
  const byId = (id) => SHOWCASE_NODES.find((node) => node.id === id)
  const wiresInto = (column) =>
    SHOWCASE_EDGES.filter((wire) => COLUMNS[column].includes(wire.target))

  // Fail closed. The section claims the builder checked this strategy; if the check stops
  // accepting a drawn wire, or stops refusing the shortcut, the claim is false, so nothing is
  // drawn rather than a picture of a strategy the builder would not build.
  if (!allAccepted || refused.accepted || refusalLines.length === 0) return null

  return (
    <figure
      className="rounded-xl border border-line-default bg-surface-canvas p-5 sm:p-6"
    >
      <figcaption
        className="mb-4 text-xs font-semibold uppercase tracking-wider text-content-secondary"
      >
        The builder, checking a strategy as it is drawn
      </figcaption>

      <div
        data-testid="builder-showcase-canvas"
        data-all-accepted="true"
        className="flex flex-col items-stretch gap-3 xl:flex-row xl:items-center xl:gap-4"
      >
        {COLUMNS.map((column, index) => (
          <React.Fragment key={column.join('+')}>
            {index > 0 ? <Wire edges={wiresInto(index)} /> : null}
            <div className="flex flex-col gap-3 sm:mx-auto sm:w-64 xl:mx-0 xl:w-auto xl:flex-1">
              {column.map((id) => (
                <Card key={id} node={byId(id)} />
              ))}
            </div>
          </React.Fragment>
        ))}
      </div>

      <div className="mt-6" data-testid="builder-showcase-refusal" data-code={refused.code || undefined}>
        <p className="mb-2 text-body text-content-secondary">
          Wire <span className="font-mono text-content-primary">EMA (fast) · value</span> straight
          into <span className="font-mono text-content-primary">Buy (market) · signal</span>, and
          the builder refuses it:
        </p>
        <ValidationSurface surface="guidance" provenance="local" variant="block" title={refusalLines[0]}>
          {refusalLines.length > 1 ? <span>{refusalLines[1]}</span> : null}
        </ValidationSurface>
      </div>
    </figure>
  )
}
