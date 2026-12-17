/**
 * The four registry descriptors the builder showcase draws, and the port compatibility matrix.
 *
 * Copied from the backend-generated fixture `tests/fixtures/backend_edge_verdicts.json`
 * (`scripts/generate_connection_legality_fixture.py` runs the real validator over the real
 * registry). `tests/unit/design/builderShowcase.test.jsx` fails if any value here stops matching
 * that fixture, so this slice cannot drift from what the backend serves.
 *
 * Only the fields the canvas or the connection check reads are kept: id, name, category, typed
 * ports, the allowed predecessor and successor categories (rule R5) and the execution semantics
 * (rule R6, terminal blocks).
 */

const port = (name, type) => Object.freeze({ port: name, type })

export const SHOWCASE_BLOCKS = Object.freeze([
  Object.freeze({
    block_id: 'ohlcv_feed',
    display_name: 'OHLCV Feed',
    category: 'DATA',
    inputs: Object.freeze([]),
    outputs: Object.freeze([
      port('frame', 'OHLCV_FRAME'),
      port('open', 'PRICE_SERIES'),
      port('high', 'PRICE_SERIES'),
      port('low', 'PRICE_SERIES'),
      port('close', 'PRICE_SERIES'),
      port('volume', 'SCALAR_SERIES'),
    ]),
    allowed_predecessor_categories: Object.freeze([]),
    allowed_successor_categories: Object.freeze(['FEATURE_ENGINEERING', 'INDICATOR', 'LOGIC', 'MATH', 'ML_DL']),
    execution_semantics: 'SERIES_MAP',
  }),
  Object.freeze({
    block_id: 'ema',
    display_name: 'Exponential Moving Average',
    category: 'INDICATOR',
    inputs: Object.freeze([port('series', 'PRICE_SERIES')]),
    outputs: Object.freeze([port('value', 'SCALAR_SERIES')]),
    allowed_predecessor_categories: Object.freeze(['DATA', 'INDICATOR']),
    allowed_successor_categories: Object.freeze(['FEATURE_ENGINEERING', 'INDICATOR', 'LOGIC', 'MATH']),
    execution_semantics: 'STATEFUL',
  }),
  Object.freeze({
    block_id: 'gt',
    display_name: 'Greater than',
    category: 'LOGIC',
    inputs: Object.freeze([port('left', 'SCALAR_SERIES'), port('right', 'SCALAR_SERIES')]),
    outputs: Object.freeze([port('out', 'BOOLEAN_SERIES')]),
    allowed_predecessor_categories: Object.freeze(['DATA', 'INDICATOR', 'MATH', 'ML_DL']),
    allowed_successor_categories: Object.freeze(['ACTION', 'LOGIC', 'MATH']),
    execution_semantics: 'SERIES_MAP',
  }),
  Object.freeze({
    block_id: 'action_buy_market',
    display_name: 'Buy (market)',
    category: 'ACTION',
    inputs: Object.freeze([port('signal', 'SIGNAL')]),
    outputs: Object.freeze([]),
    allowed_predecessor_categories: Object.freeze(['LOGIC']),
    allowed_successor_categories: Object.freeze([]),
    execution_semantics: 'TERMINAL',
  }),
])

export const SHOWCASE_COMPATIBILITY = Object.freeze({
  OHLCV_FRAME: ['OHLCV_FRAME', 'PRICE_SERIES'],
  PRICE_SERIES: ['PRICE_SERIES', 'SCALAR_SERIES'],
  SCALAR_SERIES: ['SCALAR_SERIES'],
  BOOLEAN_SERIES: ['BOOLEAN_SERIES', 'SIGNAL'],
  FEATURE_MATRIX: ['FEATURE_MATRIX'],
  PREDICTION: ['PREDICTION', 'SCALAR_SERIES'],
  SIGNAL: ['SIGNAL', 'TRADE_INTENT'],
  TRADE_INTENT: [],
  SCALAR: ['SCALAR', 'SCALAR_SERIES'],
})
