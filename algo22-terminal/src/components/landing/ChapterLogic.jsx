/**
 * Chapter 3, "Logic": the blocks you build with, and how they connect.
 *
 * Holds the "A canvas, not a code editor" pillar and the "Machine learning as a node" and
 * "Signal tracing" cards (from `TrustSection.jsx`), plus the builder tab of the old
 * `ProductTour.jsx`: the seven block families with an example each, and the eight port types.
 * All of it is word for word.
 *
 * `BuilderShowcase` (`#build`) opens the chapter: the builder's own node cards and connection
 * check, over real registry blocks.
 *
 * The families are `registry.CATEGORY_ORDER`. Each example was checked against the backend
 * before it was reused: `supertrend` and `z_score` are in `indicators_backend.py`, lag and
 * normalise are feature-engineering specs, order-book data is a `block_specs.py` source, and the
 * XGBoost predictor is `ml_models.XGBoostStrategyBlock`. The port types are the keys of
 * `registry.COMPATIBILITY_MATRIX`.
 */

import { Component, Suspense, lazy } from 'react'
import { Boxes, Brain, Radar } from 'lucide-react'

import { Aside, Chapter, Fact, Panel, Pillar, TONES } from './chapterParts'

const NODE_CATEGORIES = [
  { group: 'Data', example: 'OHLCV feed · order book' },
  { group: 'Indicator', example: 'RSI · EMA · Supertrend' },
  { group: 'Math', example: 'Z-score · rolling ops' },
  { group: 'Logic', example: 'Crossover · AND / OR' },
  { group: 'Feature engineering', example: 'Lag · normalise' },
  { group: 'ML / DL', example: 'XGBoost predictor' },
  { group: 'Action', example: 'Order intent · sizing' },
]

/*
  Loaded on its own. The showcase runs the builder's real connection check, so it brings the
  builder's legality, validation and registry code with it: measured at about 20 kB gzip across
  three chunks when it was added, against 22 kB for the whole landing chunk. It sits in chapter
  three, well below the fold, so it can arrive after the page is usable. The fallback holds
  roughly its measured height at each breakpoint, so what is below it barely moves when it lands.
*/
const BuilderShowcase = lazy(() => import('./BuilderShowcase'))

/**
 * If the showcase's chunk fails to load (a tab left open across a deploy, a dropped mobile
 * connection), the section is left out. Without this the error would reach the app-level
 * boundary and replace the whole landing page, risk and pricing text included, with an error
 * screen.
 */
class ShowcaseBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}

export const PORT_TYPES = [
  'OHLCV frame',
  'Price series',
  'Scalar series',
  'Boolean series',
  'Feature matrix',
  'Prediction',
  'Signal',
  'Trade intent',
]

export default function ChapterLogic() {
  return (
    <Chapter
      id="logic"
      lit={['transform', 'logic', 'model']}
      title="What you actually work in"
      intro="The blocks you get, the tests that run, the states an order passes through, and the limits you can arm."
    >
      <div id="build" className="mt-12 scroll-mt-20">
        <ShowcaseBoundary>
          <Suspense
            fallback={
              <div
                data-testid="builder-showcase-placeholder"
                aria-hidden="true"
                className="min-h-[64rem] rounded-xl border border-line-default bg-surface-canvas sm:min-h-[56rem] xl:min-h-[23.5rem]"
              />
            }
          >
            <BuilderShowcase />
          </Suspense>
        </ShowcaseBoundary>
      </div>

      <div className="mt-8 grid items-start gap-8 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <Panel title="Block palette">
            <ul className="grid gap-2 sm:grid-cols-2">
              {NODE_CATEGORIES.map(({ group, example }) => (
                <li
                  key={group}
                  className="flex items-baseline justify-between gap-3 rounded-lg border border-line-default bg-surface-raised px-3 py-2"
                >
                  <span className="text-body font-semibold text-content-primary">{group}</span>
                  <span className="font-mono text-micro text-content-secondary">{example}</span>
                </li>
              ))}
            </ul>

            <p className="mb-2.5 mt-5 text-xs font-semibold uppercase tracking-wider text-content-secondary">
              Port types — connections are checked against these
            </p>
            <ul className="flex flex-wrap gap-1.5">
              {PORT_TYPES.map((port) => (
                <li
                  key={port}
                  className="rounded-md border border-brand/25 bg-brand-wash px-2 py-0.5 font-mono text-micro text-brand"
                >
                  {port}
                </li>
              ))}
            </ul>
          </Panel>
        </div>
        <div className="lg:col-span-2">
          <Aside
            title="Seven block families, connected by type"
            body="Because every port declares what it carries, the canvas can reject a wiring mistake at the moment you make it rather than failing at runtime. That is the difference between a diagram tool and a compiler."
            cta="Open the builder"
          />
        </div>
      </div>

      <div className="mt-8 grid items-start gap-5 lg:grid-cols-3">
        <div className="lg:col-span-1">
          <Pillar
            icon={Boxes}
            title="A canvas, not a code editor"
            body="Compose market feeds, indicators, maths, logic gates, feature engineering and order blocks as a graph. Ports are typed — an OHLCV frame will not connect to a boolean input — so structural mistakes surface while you are drawing, not mid-trade."
            points={['Drag-and-drop DAG builder', 'Validation as you build', 'No Python environment']}
            tone={TONES.brand}
          />
        </div>
        <div className="grid items-start gap-5 sm:grid-cols-2 lg:col-span-2">
          <Fact
            icon={Brain}
            title="Machine learning as a node"
            body="XGBoost training is configured through the visual interface and runs on managed infrastructure. Available from the Pro Quant tier."
          />
          <Fact
            icon={Radar}
            title="Signal tracing"
            body="Every signal keeps the chain from the bar that triggered it to the order that resulted, so an unexpected fill can be explained rather than guessed at."
          />
        </div>
      </div>
    </Chapter>
  )
}
