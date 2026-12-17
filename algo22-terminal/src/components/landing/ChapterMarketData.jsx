/**
 * Chapter 2, "Market data": where prices come from and how an order reaches an exchange.
 *
 * Holds what was `ProofStrip.jsx` (the six named-infrastructure facts, word for word) and the
 * "Direct exchange routing" card that was in `TrustSection.jsx`. The six facts stay together
 * because they read as one statement: every name on them is a file in the backend, and this
 * repository contains no customer count, testimonial or certification to put in their place.
 *
 * "Sandbox-verified routing" is still the true claim for Binance. `core/exchange_certification.py`
 * has no venue at production certification, so nothing here says "production-certified".
 */

import React from 'react'
import { Activity, Fingerprint, KeyRound, Plug, ScrollText, Sigma, Waypoints } from 'lucide-react'

import { Chapter, Fact } from './chapterParts'

const PROOF = [
  { icon: Fingerprint, label: 'Binance', detail: 'Sandbox-verified routing', tone: 'text-brand' },
  { icon: Plug, label: 'CCXT.pro', detail: 'Unified exchange connectivity', tone: 'text-brand' },
  { icon: Activity, label: 'VectorBT', detail: 'Vectorised backtest engine', tone: 'text-status-warning' },
  { icon: Sigma, label: 'Monte Carlo', detail: 'Walk-forward & sensitivity', tone: 'text-status-warning' },
  { icon: KeyRound, label: 'Encrypted vault', detail: 'API keys never in plaintext', tone: 'text-status-profit' },
  { icon: ScrollText, label: 'Audit trail', detail: 'Every order and edit logged', tone: 'text-status-profit' },
]

export default function ChapterMarketData() {
  return (
    <Chapter
      id="market-data"
      label="Market data and exchange routing"
      lit={['data']}
      title="Built on named, inspectable infrastructure"
      tone="panel"
    >
      <ul className="mt-12 grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-3 lg:grid-cols-6">
        {PROOF.map(({ icon: Icon, label, detail, tone }) => (
          <li key={label} className="flex flex-col gap-2">
            <Icon className={`h-5 w-5 ${tone}`} aria-hidden="true" />
            <span className="text-base font-bold text-content-primary">{label}</span>
            <span className="text-xs leading-snug text-content-secondary">{detail}</span>
          </li>
        ))}
      </ul>

      <div className="mt-12 max-w-xl">
        <Fact
          icon={Waypoints}
          title="Direct exchange routing"
          body="Orders go from your strategy to your exchange over CCXT.pro websockets using your own API keys. No third-party trading platform sits in the path."
        />
      </div>
    </Chapter>
  )
}
