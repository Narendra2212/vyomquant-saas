/**
 * StrategyGraph: the still diagram behind direction B (docs/redesign/IDENTITY.md, D9 and D11).
 *
 * WHAT IT SHOWS, AND WHY EVERY PIECE IS REAL
 * ------------------------------------------
 * One strategy, built only from blocks the registry publishes:
 *
 *   ohlcv_feed → ema (9), ema (21), rsi (14)          backend/strategy_dag/block_specs.py,
 *   ema × 2 → cross_above;  rsi → lt (right = 70)      backend/indicators_backend.py
 *   cross_above, lt → and → action_buy_market
 *
 * Every wire obeys `registry.COMPATIBILITY_MATRIX`: OHLCV_FRAME feeds PRICE_SERIES inputs,
 * indicators emit series, comparators and `and` emit BOOLEAN_SERIES, and BOOLEAN_SERIES may feed
 * the SIGNAL input of an action.
 *
 * The one dashed wire is the refusal the builder really makes. `rsi` emits a SCALAR_SERIES and
 * the matrix allows SCALAR_SERIES to feed only SCALAR_SERIES, so it cannot drive an order. There
 * is no trailing stop and no model block: the registry has no trailing-stop action, and this
 * strategy uses no model, so the Model lane is shown empty rather than filled with something
 * invented.
 *
 * Lanes and their hues come from `design/semantic.js` STAGE_BANDS (Market data, Transform,
 * Logic, Model, Action), so the diagram matches the real builder's lanes.
 *
 * HOW IT RENDERS
 * --------------
 * From 1024px up, an SVG drawn in a fixed viewBox. Below that, the same graph as a stacked list of
 * lanes, because a 1000-unit-wide diagram scales its labels below legibility at 768px. Both are in the DOM; CSS shows
 * one. The SVG carries a plain-language description for assistive technology.
 *
 * Still by design. The self-wiring motion is Phase 2 and must leave this exact final state.
 * Colours are `var(--color-…)` tokens and type sizes are token classes, so this file holds no
 * colour literal and no absolute font size.
 */


const LANES = [
  { id: 'data', label: 'Market data', x: 0, w: 170, hue: 'var(--color-status-neutral)' },
  { id: 'transform', label: 'Transform', x: 170, w: 190, hue: 'var(--color-brand)' },
  { id: 'logic', label: 'Logic', x: 360, w: 330, hue: 'var(--color-status-warning)' },
  { id: 'model', label: 'Model', x: 690, w: 140, hue: 'var(--color-status-neutral)' },
  { id: 'action', label: 'Action', x: 830, w: 170, hue: 'var(--color-status-live)' },
]

const NODE_W = 142
const NODE_H = 46

/** [x, y, title, detail, lane] */
const NODES = {
  feed: [18, 230, 'OHLCV feed', 'BTC/USDT, 1h', 'data'],
  ema9: [188, 110, 'EMA', 'period 9', 'transform'],
  ema21: [188, 230, 'EMA', 'period 21', 'transform'],
  rsi: [188, 350, 'RSI', 'period 14', 'transform'],
  cross: [378, 150, 'Cross above', 'fast over slow', 'logic'],
  lt: [378, 350, 'Less than', 'right: constant 70', 'logic'],
  and: [530, 250, 'And', 'both true', 'logic'],
  buy: [848, 250, 'Buy (market)', 'on signal', 'action'],
}

const EDGES = [
  ['feed', 'ema9'],
  ['feed', 'ema21'],
  ['feed', 'rsi'],
  ['ema9', 'cross'],
  ['ema21', 'cross'],
  ['rsi', 'lt'],
  ['cross', 'and'],
  ['lt', 'and'],
  ['and', 'buy'],
]

const hueOf = (laneId) => LANES.find((lane) => lane.id === laneId).hue

function port(key, out) {
  const [x, y] = NODES[key]
  return [x + (out ? NODE_W : 0), y + NODE_H / 2]
}

function wire(from, to) {
  const [x1, y1] = port(from, true)
  const [x2, y2] = port(to, false)
  const mid = (x2 - x1) / 2
  return `M${x1} ${y1}C${x1 + mid} ${y1} ${x2 - mid} ${y2} ${x2} ${y2}`
}

export const REFUSAL_TITLE = 'Connection refused'
export const REFUSAL_BODY = 'A number series can’t place an order. Use a signal.'

/** The mobile rendering: the same graph, read lane by lane. */
const STACK = [
  { lane: 'Market data', items: 'OHLCV feed (BTC/USDT, 1h)', hue: 'data' },
  { lane: 'Transform', items: 'EMA 9, EMA 21, RSI 14', hue: 'transform' },
  { lane: 'Logic', items: 'Cross above, and RSI less than 70', hue: 'logic' },
  { lane: 'Model', items: 'Not used in this strategy', hue: 'model' },
  { lane: 'Action', items: 'Buy (market) on signal', hue: 'action' },
]

/** What the SVG says to assistive technology. The mobile list below is read as-is. */
const DESCRIPTION =
  'Strategy graph. An OHLCV feed goes into EMA 9, EMA 21 and RSI 14. EMA 9 crossing above EMA 21, ' +
  'and RSI 14 less than 70, both go into And, which goes into Buy (market). The Model lane is not ' +
  'used. A wire from RSI 14 straight to Buy (market) is refused: a number series can’t place an ' +
  'order.'

export default function StrategyGraph() {
  const [rx1, ry1] = port('rsi', true)
  const [rx2, ry2] = port('buy', false)

  return (
    <div>
      <svg
        className="hidden h-auto w-full lg:block"
        viewBox="0 0 1000 500"
        role="img"
        aria-label={DESCRIPTION}
        focusable="false"
      >
        {LANES.map((lane, index) => (
          <g key={lane.id}>
            <rect
              x={lane.x}
              y="0"
              width={lane.w}
              height="500"
              fill={index % 2 ? 'var(--color-surface-raised)' : 'var(--color-surface-panel)'}
            />
            <rect x={lane.x} y="0" width={lane.w} height="3" fill={lane.hue} />
            <text
              x={lane.x + 12}
              y="28"
              className="text-small font-semibold"
              fill="var(--color-content-secondary)"
            >
              {lane.label}
            </text>
          </g>
        ))}

        <text
          x="760"
          y="200"
          textAnchor="middle"
          className="text-small"
          fill="var(--color-content-secondary)"
        >
          not used
        </text>

        {EDGES.map(([from, to]) => (
          <path
            key={`${from}-${to}`}
            d={wire(from, to)}
            fill="none"
            stroke="var(--color-line-strong)"
            strokeWidth="2"
          />
        ))}

        <path
          d={`M${rx1} ${ry1 + 8}C${rx1 + 260} ${ry1 + 80} ${rx2 - 260} ${ry2 + 120} ${rx2} ${ry2 + 12}`}
          fill="none"
          stroke="var(--color-status-loss)"
          strokeWidth="2"
          strokeDasharray="6 6"
        />
        <g transform="translate(556 426)">
          <rect
            width="320"
            height="44"
            rx="6"
            fill="var(--color-status-loss-wash)"
            stroke="var(--color-status-loss)"
          />
          <text x="12" y="18" className="text-small font-bold" fill="var(--color-status-loss)">
            {REFUSAL_TITLE}
          </text>
          <text x="12" y="35" className="text-small" fill="var(--color-content-primary)">
            {REFUSAL_BODY}
          </text>
        </g>

        {Object.entries(NODES).map(([key, [x, y, title, detail, lane]]) => (
          <g key={key}>
            <rect
              x={x}
              y={y}
              width={NODE_W}
              height={NODE_H}
              rx="6"
              fill="var(--color-surface-inset)"
              stroke="var(--color-line-strong)"
            />
            <rect x={x} y={y} width="3" height={NODE_H} rx="1.5" fill={hueOf(lane)} />
            <text
              x={x + 12}
              y={y + 19}
              className="text-title font-semibold"
              fill="var(--color-content-primary)"
            >
              {title}
            </text>
            <text x={x + 12} y={y + 36} className="text-small" fill="var(--color-content-secondary)">
              {detail}
            </text>
            <circle cx={x + NODE_W} cy={y + NODE_H / 2} r="4" fill="var(--color-brand)" />
            <circle
              cx={x}
              cy={y + NODE_H / 2}
              r="4"
              fill="var(--color-surface-panel)"
              stroke="var(--color-brand)"
              strokeWidth="2"
            />
          </g>
        ))}
      </svg>

      {/* Below lg: the same strategy, lane by lane. */}
      <ol className="grid gap-2 lg:hidden">
        {STACK.map(({ lane, items, hue }) => (
          <li
            key={lane}
            className="rounded-md border border-line-default bg-surface-raised px-3 py-2"
            style={{ borderLeftWidth: 3, borderLeftColor: hueOf(hue) }}
          >
            <span className="block text-small text-content-secondary">{lane}</span>
            <span className="block text-body text-content-primary">{items}</span>
          </li>
        ))}
        <li className="rounded-md border border-dashed border-status-loss px-3 py-2 text-body text-status-loss">
          {REFUSAL_TITLE}: RSI 14 → Buy (market). {REFUSAL_BODY}
        </li>
      </ol>
    </div>
  )
}
