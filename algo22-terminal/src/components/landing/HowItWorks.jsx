/**
 * HowItWorks — chapter 5, "Paper, then live". Anchor `#paper-live`.
 *
 * This chapter is the page's one sequence. Phase 1a of the redesign (docs/redesign/phase1-plan.md)
 * folded four former parts into it, each word for word:
 *
 *   * the four steps that were this file's whole content, which are the chapter's spine;
 *   * `WorkflowSection.jsx`'s seven stages with their plan gates ("From Idea to Trading System");
 *   * `TrustSection.jsx`'s "Paper trading is the default" and "Risk gates run before the order";
 *   * the paper and risk tabs of the old `ProductTour.jsx`.
 *
 * The file keeps its name so the tests that pin step four
 * (`landing_live_execution_disclosure.test.jsx`) did not need to change.
 *
 * STEP FOUR IS A DISCLOSURE. Production runs `VYOMQUANT_LIVE_SANDBOX_ONLY=false`, so live orders
 * are real orders with real funds. A visitor should learn that at step four, not after
 * connecting keys (LIVE-DISC-01). `FAQ.jsx` and `Pricing.jsx` say so too.
 *
 * ONE CHANGE OF FACT, APPROVED BY THE OWNER (plan Q4). The Optimize stage read "Parameter search
 * & ML nodes" under a Trader+ gate. The capacity table gives Trader optimization runs but no ML
 * models, and the Pro Quant card lists ML strategy nodes, so the stage now names both gates.
 *
 * THE FOUR-COLOUR STAGE LANGUAGE is unchanged: cyan `brand` for build, amber `status-warning` for
 * research, indigo `env-paper` for paper (the app's own colour for simulated execution) and teal
 * `status-profit` for live. Class strings are written out in full because Tailwind v4 scans
 * source as text, so an interpolated `text-${hue}` would emit nothing.
 */

import React from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, GitBranch, LineChart, Rocket, ShieldAlert, ShieldCheck, SlidersHorizontal } from 'lucide-react'

import { Aside, Chapter, Panel, Pillar, TONES } from './chapterParts'

const STEPS = [
  {
    icon: GitBranch,
    title: 'Build the logic',
    description:
      'Drag market feeds, indicators, conditions and order blocks onto a canvas. Ports are typed, so an invalid connection is refused as you draw it.',
    tone: TONES.brand,
  },
  {
    icon: LineChart,
    title: 'Backtest and stress it',
    description:
      'Run the strategy over real historical data with VectorBT, then put it through Monte Carlo, walk-forward and sensitivity passes to see where it breaks.',
    tone: TONES.warning,
  },
  {
    icon: ShieldCheck,
    title: 'Forward-test on paper',
    description:
      'Deploy against live market data with simulated capital. Real prices, real order flow, no money at risk — and this is the default, not an opt-in.',
    tone: TONES.paper,
  },
  {
    icon: Rocket,
    title: 'Go live when ready',
    description:
      'Connect your own exchange keys and promote the strategy. Live orders are real orders, placed with real funds on your exchange account, and position caps and drawdown stops stay armed the whole time.',
    tone: TONES.profit,
  },
]

/** `availableOn` is the plan name as published in the pricing catalogue; `null` is every plan. */
const STAGES = [
  { label: 'Build', detail: 'Visual strategy canvas', availableOn: null },
  { label: 'Backtest', detail: 'VectorBT over real history', availableOn: null },
  { label: 'Paper trade', detail: 'Live prices, simulated capital', availableOn: null },
  { label: 'Automate', detail: 'Deploy to a connected exchange', availableOn: 'Trader' },
  { label: 'Optimize', detail: 'Parameter search (Trader+); ML nodes (Pro Quant+)', availableOn: 'Trader' },
  { label: 'Publish', detail: 'List on the marketplace', availableOn: 'Pro Quant' },
  { label: 'Earn', detail: '90% of subscription revenue', availableOn: 'Pro Quant' },
]

const ORDER_STATES = [
  { state: 'Signal', note: 'Graph evaluated on bar close' },
  { state: 'Risk preflight', note: 'Caps and drawdown checked' },
  { state: 'Submitted', note: 'Routed to the venue' },
  { state: 'Partially filled', note: 'Cumulative average tracked' },
  { state: 'Filled', note: 'Position and equity updated' },
]

const RISK_CONTROLS = [
  { control: 'Account drawdown killswitch', effect: 'Halts every strategy on breach' },
  { control: 'Per-trade position cap', effect: 'Rejects oversized intents' },
  { control: 'Leverage ceiling', effect: 'Caps notional exposure' },
  { control: 'Slippage tolerance', effect: 'Abandons a fill that drifts too far' },
]

export default function HowItWorks() {
  return (
    <Chapter
      id="paper-live"
      label="How VyomQuant works"
      lit={['action']}
      title="Four steps, and you cannot skip the third"
      intro="Most losses in automated trading come from deploying an untested idea. The platform is ordered so that paper trading sits between your backtest and your capital."
    >
      <ol className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map(({ icon: Icon, title, description, tone }, index) => (
          <li
            key={title}
            className={`rounded-2xl border border-line-default bg-surface-raised p-6 transition-colors duration-150 ${tone.hover}`}
          >
            <div className="mb-6 flex items-center justify-between">
              <span className={`inline-flex h-12 w-12 items-center justify-center rounded-xl border ${tone.ring} ${tone.wash}`}>
                <Icon className={`h-5 w-5 ${tone.icon}`} aria-hidden="true" />
              </span>
              <span className="font-mono text-small font-bold tracking-wider text-content-secondary">
                0{index + 1}
              </span>
            </div>
            <h3 className="text-lg font-bold leading-snug text-content-primary">{title}</h3>
            <p className="mt-2.5 text-sm leading-relaxed text-content-secondary">{description}</p>
          </li>
        ))}
      </ol>

      <div className="mt-10">
        <Link
          to="/signup"
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand px-8 py-4 text-sm font-bold text-content-inverse shadow-raised transition-colors duration-150 hover:bg-brand-hover"
        >
          Start at step one
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>

      {/* The full arc, with the plan each stage needs. The gate is part of the diagram, not a
          footnote, so a visitor meets it here rather than in a refusal. */}
      <div className="mt-20 max-w-3xl">
        <h2 className="text-2xl font-black tracking-tight text-content-primary sm:text-3xl">
          From Idea to Trading System
        </h2>
        <p className="mt-4 text-lg leading-relaxed text-content-secondary">
          VyomQuant combines strategy building, backtesting, automated trading and a strategy
          marketplace into one quantitative trading platform.
        </p>
      </div>
      <ol className="mt-8 grid gap-2 sm:grid-cols-2 lg:grid-cols-7">
        {STAGES.map((stage, index) => (
          <li key={stage.label} className="min-w-0 rounded-xl border border-line-default bg-surface-panel/60 p-4">
            <div className="flex items-center gap-2">
              <span className="font-mono text-micro text-content-secondary" aria-hidden="true">
                {index + 1}
              </span>
              <p className="text-body font-bold uppercase tracking-wide text-content-primary">{stage.label}</p>
            </div>
            <p className="mt-2 text-small leading-relaxed text-content-secondary">{stage.detail}</p>
            <p className="mt-2.5 font-mono text-micro uppercase tracking-wide text-content-secondary">
              {stage.availableOn === null ? 'All plans' : `${stage.availableOn}+`}
            </p>
          </li>
        ))}
      </ol>
      <p className="mt-6 text-body text-content-secondary">
        Publishing to the marketplace and earning from subscribers is available to Pro Quant and
        Business.
      </p>

      {/* Paper. */}
      <div className="mt-20 grid items-start gap-8 lg:grid-cols-2">
        <Pillar
          icon={ShieldAlert}
          title="Paper trading is the default"
          body="Strategies deploy against live market data with simulated capital before they can touch real funds. Accounting is decimal, not floating point, and positions are persisted — so a restart does not quietly reset your forward test."
          points={['Real prices, simulated capital', 'Decimal accounting', 'Separate from live state']}
          tone={TONES.paper}
        />
        <div className="space-y-6">
          <Panel title="Order lifecycle">
            <ol className="space-y-1.5">
              {ORDER_STATES.map(({ state, note }, index) => (
                <li
                  key={state}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line-default bg-surface-raised px-3.5 py-2.5"
                >
                  <span className="font-mono text-micro text-content-secondary" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span className="font-mono text-small font-bold uppercase tracking-wider text-brand">{state}</span>
                  <span className="text-body text-content-secondary">{note}</span>
                </li>
              ))}
            </ol>
            <p className="mt-4 rounded-lg border border-env-paper/25 bg-env-paper-wash p-3 text-sm leading-relaxed text-env-paper">
              Paper balances, positions and trades are held separately from live state and
              persisted, so a restart does not reset your forward test.
            </p>
          </Panel>
          <Aside
            title="Real market data, simulated capital"
            body="The strategy sees the same prices and the same order flow it would see live, and its accounting is kept in decimals so a long forward test does not accumulate float drift. Nothing about promotion to live is automatic."
            cta="Start a paper run"
          />
        </div>
      </div>

      {/* Risk. */}
      <div className="mt-12 grid items-start gap-8 lg:grid-cols-2">
        <Pillar
          icon={SlidersHorizontal}
          title="Risk gates run before the order"
          body="Account drawdown stops, per-trade position caps and leverage ceilings are evaluated in the execution path, not reported after the fact. A strategy that breaches its own limit is halted rather than logged."
          points={['Drawdown circuit breaker', 'Position size ceilings', 'Pre-trade preflight']}
          tone={TONES.profit}
        />
        <div className="space-y-6">
          <Panel title="Pre-trade">
            <ul className="grid gap-2 sm:grid-cols-2">
              {RISK_CONTROLS.map(({ control, effect }) => (
                <li key={control} className="rounded-lg border border-line-default bg-surface-raised p-3.5">
                  <p className="text-body font-bold text-content-primary">{control}</p>
                  <p className="mt-1 text-sm leading-relaxed text-content-secondary">{effect}</p>
                </li>
              ))}
            </ul>
            {/* `content-primary` on the wash, not `status-warning`: amber text on an amber wash
                measured 4.07:1 in the light theme. The border and wash keep the warning reading,
                as `DownloadSection`'s badge does (A11Y-03). */}
            <p className="mt-4 rounded-lg border border-status-warning/25 bg-status-warning-wash p-3 text-sm leading-relaxed text-content-primary">
              Limits are evaluated in the execution path. A breach stops the strategy rather than
              appearing in a report afterwards.
            </p>
          </Panel>
          <Aside
            title="Limits that act, not limits that log"
            body="Set an account drawdown ceiling and a per-trade cap once, and they apply to every strategy you deploy. The check happens before the order is sized, which is the only point at which it can still prevent something."
            cta="Configure limits"
          />
        </div>
      </div>
    </Chapter>
  )
}
