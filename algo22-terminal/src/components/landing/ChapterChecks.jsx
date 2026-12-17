/**
 * Chapter 4, "Checks": why a wire is refused, and the research that tries to break a strategy.
 *
 * Holds the heading and introduction that opened `TrustSection.jsx`, the "Research that argues
 * back" pillar, and the research tab of the old `ProductTour.jsx` (five passes and the
 * reproducibility line). All of it is word for word.
 *
 * The refused wire is the one from the hero graph (IDENTITY.md D9). It is a real refusal:
 * `rsi` emits a SCALAR_SERIES, and `registry.COMPATIBILITY_MATRIX` lets a SCALAR_SERIES feed
 * only another SCALAR_SERIES, so it cannot reach the SIGNAL input of `action_buy_market`.
 *
 * The "100 to 1,000 times" figure in the pillar is kept as written. It describes how many
 * re-runs the Monte Carlo pass makes, not a result.
 */

import React from 'react'
import { Radar } from 'lucide-react'

import { Aside, Chapter, Panel, Pillar, TONES } from './chapterParts'
import { REFUSAL_BODY, REFUSAL_TITLE } from './StrategyGraph'

const RESEARCH_PASSES = [
  {
    name: 'VectorBT simulation',
    detail: 'Vectorised fills over historical bars, with fees and slippage applied.',
  },
  {
    name: 'Monte Carlo',
    detail: '100–1,000 re-runs with randomised slippage and latency. Returns confidence intervals per metric, not a single flattering number.',
  },
  {
    name: 'Walk-forward',
    detail: 'Splits history into sequential train and test folds, so a parameter tuned on one era is scored on the next.',
  },
  {
    name: 'Sensitivity sweep',
    detail: 'Varies each parameter independently to show which ones your result actually depends on.',
  },
  {
    name: 'Benchmark comparison',
    detail: 'Scores the strategy against holding the underlying over the same window.',
  },
]

export default function ChapterChecks() {
  return (
    <Chapter
      id="checks"
      label="Checks and research"
      lit={['logic']}
      title="Four things that decide whether a bot survives"
      intro="Anyone can generate a strategy. Keeping it alive through a regime change takes honest research, a forward test, and risk limits that actually fire."
      tone="panel"
    >
      <div className="mt-12 grid items-start gap-5 lg:grid-cols-2">
        {/* The refusal from the hero graph, stated as the builder states it. */}
        <div className="rounded-2xl border border-dashed border-status-loss bg-surface-raised p-7 sm:p-8">
          <p className="font-mono text-small text-content-secondary">
            RSI 14 <span aria-hidden="true">→</span>
            <span className="sr-only">to</span> Buy (market)
          </p>
          <p className="mt-1 font-mono text-micro text-content-secondary">
            Scalar series <span aria-hidden="true">→</span>
            <span className="sr-only">to</span> Signal
          </p>
          <p className="mt-5 text-xl font-bold text-status-loss">{REFUSAL_TITLE}</p>
          <p className="mt-2 text-base leading-relaxed text-content-primary">{REFUSAL_BODY}</p>
        </div>

        <Pillar
          icon={Radar}
          title="Research that argues back"
          body="VectorBT runs the simulation; then Monte Carlo re-runs it 100 to 1,000 times with randomised slippage and latency, walk-forward splits it across time, and sensitivity analysis sweeps your parameters. The point is to find the regime where your edge disappears."
          points={['VectorBT engine', 'Monte Carlo confidence bands', 'Walk-forward & sensitivity']}
          tone={TONES.warning}
        />
      </div>

      <div className="mt-8 grid items-start gap-8 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <Panel title="Five passes">
            <ol className="space-y-2">
              {RESEARCH_PASSES.map(({ name, detail }, index) => (
                <li key={name} className="rounded-lg border border-line-default bg-surface-raised p-3.5">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono text-micro text-content-secondary">0{index + 1}</span>
                    <span className="text-body font-bold text-content-primary">{name}</span>
                  </div>
                  <p className="mt-1 pl-7 text-sm leading-relaxed text-content-secondary">{detail}</p>
                </li>
              ))}
            </ol>
            <p className="mt-4 rounded-lg border border-line-default bg-surface-panel p-3 text-sm leading-relaxed text-content-secondary">
              Results are recorded with the graph hash, dataset checksum and engine version, so a
              backtest can be reproduced rather than taken on trust.
            </p>
          </Panel>
        </div>
        <div className="lg:col-span-2">
          <Aside
            title="Designed to break your strategy, not flatter it"
            body="A single backtest is the easiest number in finance to fool yourself with. Monte Carlo re-runs it under randomised execution conditions and walk-forward refuses to score a parameter on the data that chose it."
            cta="Run a backtest"
          />
        </div>
      </div>
    </Chapter>
  )
}
