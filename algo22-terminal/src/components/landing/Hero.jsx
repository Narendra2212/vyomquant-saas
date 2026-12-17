/**
 * Hero — the landing page's first screen (direction B, docs/redesign/IDENTITY.md D6, D8, D9).
 *
 * WHAT IS ON IT
 * -------------
 * The stage badge (a required disclosure, word for word), the headline and subline the owner
 * approved, ONE primary action into signup and one secondary into the public marketplace, the
 * four reassurances, and the strategy graph the rest of the page is organised around.
 *
 * WHAT LEFT, AND WHY
 * ------------------
 * * "Build It. Trade It. Earn From It." with a gradient on its last line. "Earn From It." on a
 *   trading product's first screen reads as an outcome, which D7 rules out, and the gradient
 *   was a decoration with no meaning.
 * * The Build / Discover / Earn cards. Their content now lives in the chapters it describes:
 *   building in "Logic", discovering and earning in "Marketplace", where the Pro Quant and
 *   Business qualifier still sits next to every earnings mention.
 * * The ambient blur blobs. /app has no gradients or glows, and Phase 1a adds none.
 * * The five-card pipeline, whose last card read "Limit + trailing". The registry has no trailing
 *   order (`block_specs.py` actions are market, limit, stop-market, stop-limit and the two
 *   take-profit types), so that card was false. The graph below is built only from real blocks.
 *
 * Still by design: the self-wiring animation is Phase 2 and must end on exactly this frame.
 * No figure in this file is a performance number (D5).
 */

import React from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Check, ShieldCheck } from 'lucide-react'

import StrategyGraph from './StrategyGraph'

const REASSURANCES = [
  'Paper trading is the default mode',
  'Your exchange keys, encrypted',
  '10-day trial on every paid plan',
  'Cancel any time',
]

export default function Hero() {
  return (
    <section
      className="bg-surface-canvas pt-28 pb-16 sm:pt-36 sm:pb-20 lg:pt-40"
      aria-label="VyomQuant overview"
    >
      <div className="section-container">
        <div className="section-inner">
          <div className="max-w-3xl">
            {/* `Early access` is a fact — there is an `/admin/waitlist` surface and the desktop
                app is still on a 0.1.x version — not a growth claim. */}
            <span className="mb-8 inline-flex items-center gap-2.5 rounded-full border border-brand/25 bg-brand-wash px-4 py-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-brand" aria-hidden="true" />
              <span className="text-xs font-semibold tracking-wide text-brand">
                Early access · Paper trading by default
              </span>
            </span>

            <h1 className="text-4xl font-black leading-[1.05] tracking-tight text-content-primary sm:text-5xl lg:text-6xl">
              Build crypto strategies you can see.
            </h1>

            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-content-secondary sm:text-xl">
              Test them on paper first. Connect an exchange only when you decide to.
            </p>

            <div className="mt-10 flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
              <Link
                to="/signup"
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand px-8 py-4 text-base font-bold text-content-inverse shadow-raised transition-colors duration-150 hover:bg-brand-hover sm:w-auto"
              >
                Build your first strategy free
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <Link
                to="/marketplace"
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-line-strong bg-surface-raised px-6 py-4 text-base font-semibold text-content-primary transition-colors duration-150 hover:border-brand/40 hover:bg-surface-inset sm:w-auto"
              >
                Browse strategies
              </Link>
            </div>

            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2.5">
              {REASSURANCES.map((item) => (
                <li key={item} className="flex items-center gap-2 text-sm text-content-secondary">
                  <Check className="h-4 w-4 shrink-0 text-status-profit" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          {/* The graph. Captioned as a diagram, never as a screenshot or a result. */}
          <div className="mt-14 overflow-hidden rounded-2xl border border-line-default bg-surface-panel lg:mt-16">
            <div className="flex flex-wrap items-center gap-3 border-b border-line-default bg-surface-raised px-5 py-3">
              <p className="text-sm text-content-secondary">
                Every strategy compiles to a typed graph — each stage validated before it runs.
              </p>
              <span className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-env-paper/30 bg-env-paper-wash px-2 py-0.5">
                <ShieldCheck className="h-3 w-3 text-env-paper" aria-hidden="true" />
                <span className="font-mono text-micro font-semibold uppercase tracking-wider text-env-paper">
                  Paper
                </span>
              </span>
            </div>
            <div className="p-4 sm:p-6">
              <StrategyGraph />
              <p className="mt-5 border-t border-line-subtle pt-4 text-xs text-content-secondary">
                Illustrative graph — a diagram of the node stages, not a screenshot and not a
                backtest result.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
