/**
 * Platform-listed strategies (migration 092).
 *
 * `PlatformListedBadge` marks a listing VyomQuant publishes itself. The server decides it
 * (`listing_source === 'platform'`, from `platform_accounts`); the client never infers it
 * from the creator alias, which any account could choose.
 *
 * `ListingDisclosures` renders the listing's published disclosure row (pairs, exchanges,
 * recommended capital, drawdown, risk class, leverage, limitations, investor notice). Every
 * value is a server-supplied text child; an absent value is omitted, never filled in.
 */
import React from 'react';
import { Panel } from '../ds/Panel';
import { StatusBadge } from '../ds/StatusBadge';

export const PLATFORM_LISTED_TITLE =
  'Built and published by VyomQuant. Its performance figures are backtests on historical data, '
  + 'not live trading. Subscription fees go to VyomQuant.';

export const isPlatformListing = (listing) => listing?.listing_source === 'platform';

export function PlatformListedBadge({ listing }) {
  if (!isPlatformListing(listing)) return null;
  return <StatusBadge state="selected" label="Platform listed" title={PLATFORM_LISTED_TITLE} />;
}

const RISK_LABELS = {
  conservative: 'Conservative',
  moderate: 'Moderate',
  aggressive: 'Aggressive',
  speculative: 'Speculative',
};

const asNumber = (value) => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

const list = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string' && v.trim()) : []);

export function disclosureRows(d) {
  if (!d || typeof d !== 'object') return [];
  const rows = [];
  const pairs = list(d.supported_pairs);
  if (pairs.length) rows.push(['Trading pairs', pairs.join(', ')]);
  const exchanges = list(d.supported_exchanges);
  if (exchanges.length) {
    rows.push(['Exchanges', exchanges.map((e) => e.charAt(0).toUpperCase() + e.slice(1)).join(', ')]);
  }
  const min = asNumber(d.min_recommended_capital);
  const max = asNumber(d.max_recommended_capital);
  const ccy = typeof d.capital_currency === 'string' ? d.capital_currency : '';
  if (min !== null && max !== null) rows.push(['Recommended capital', `${min.toLocaleString()} – ${max.toLocaleString()} ${ccy}`.trim()]);
  else if (min !== null) rows.push(['Recommended capital', `From ${min.toLocaleString()} ${ccy}`.trim()]);
  const dd = asNumber(d.declared_max_drawdown_pct);
  if (dd !== null) rows.push(['Worst backtest drawdown', `${dd.toFixed(2)}%`]);
  if (RISK_LABELS[d.risk_classification]) rows.push(['Risk class', RISK_LABELS[d.risk_classification]]);
  const lev = asNumber(d.max_leverage);
  if (lev !== null) rows.push(['Max leverage', `${lev}x`]);
  if (typeof d.leverage_disclosure === 'string' && d.leverage_disclosure.trim()) {
    rows.push(['Leverage', d.leverage_disclosure]);
  }
  if (typeof d.strategy_limitations === 'string' && d.strategy_limitations.trim()) {
    rows.push(['Limitations', d.strategy_limitations]);
  }
  return rows;
}

export function ListingDisclosures({ disclosures }) {
  const rows = disclosureRows(disclosures);
  const notice = typeof disclosures?.investor_disclosures === 'string'
    ? disclosures.investor_disclosures.trim()
    : '';
  if (rows.length === 0 && !notice) return null;
  return (
    <Panel title="Disclosures">
      <dl className="grid grid-cols-1 sm:grid-cols-[12rem_1fr] gap-x-4 gap-y-2 text-body">
        {rows.map(([label, value]) => (
          <React.Fragment key={label}>
            <dt className="text-content-secondary">{label}</dt>
            <dd className="text-content-primary">{value}</dd>
          </React.Fragment>
        ))}
      </dl>
      {notice ? (
        <p className="mt-4 text-body text-content-secondary leading-relaxed">{notice}</p>
      ) : null}
    </Panel>
  );
}
