/**
 * pages/Leaderboard.jsx — F3. Marketplace strategies ranked by their VERIFIED realised
 * return in one environment (paper, testnet or live, never mixed). The server ranks only
 * records with enough closed trades and enough time running, so a lucky first trade cannot
 * top the board; those thresholds come back in the response and are stated on the page.
 */
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';

import { api } from '../api';
import { PageHeader } from '../components/ds/PageHeader';
import { Panel } from '../components/ds/Panel';
import { RECORD_ENVIRONMENTS, pct } from '../components/TrackRecordPanel';
import { usePanelState } from '../hooks/usePanelState';

export default function Leaderboard() {
  const [environment, setEnvironment] = useState('paper');
  const read = useCallback(() => api.trackRecords.leaderboard(environment), [environment]);
  const board = usePanelState(read, { deps: [environment] });
  const items = board.data?.items || [];
  const minTrades = board.data?.min_closed_trades;
  const minDays = board.data?.min_days_running;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Leaderboard" subtitle="Marketplace strategies ranked by verified results." />

      <div role="tablist" aria-label="Environment" className="flex gap-2">
        {RECORD_ENVIRONMENTS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={environment === key}
            onClick={() => setEnvironment(key)}
            className={
              environment === key
                ? 'rounded-md border border-line-strong bg-surface-raised px-3 py-1 text-body font-semibold text-content-primary'
                : 'rounded-md border border-line-default px-3 py-1 text-body text-content-secondary'
            }
          >
            {label}
          </button>
        ))}
      </div>

      <Panel
        title="Rankings"
        state={board.state}
        loading={{ kind: 'skeleton-table', rows: 5, columns: 6 }}
        empty={{
          headline: 'No strategy qualifies in this environment yet',
          body: 'A strategy is ranked once it has at least 10 closed trades over 30 days.',
          action: { label: 'Browse the marketplace', to: '/app/marketplace' },
        }}
        error={{ error: board.error, onRetry: board.refetch }}
        unavailable={{ reason: 'The leaderboard cannot be read right now.' }}
        unauthorised={{ error: board.error }}
      >
        {minTrades ? (
          <p className="mb-3 text-body text-content-secondary">
            {`Ranked: at least ${minTrades} closed trades over ${minDays} days.`}
          </p>
        ) : null}
        {items.length === 0 ? (
          <p className="text-body text-content-muted">No strategy qualifies in this environment yet.</p>
        ) : (
          // A horizontally scrollable region must be reachable by keyboard (axe
          // scrollable-region-focusable), the same reason as components/blog/mdxComponents.jsx.
          // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex
          <div className="overflow-x-auto" role="region" aria-label="Leaderboard table" tabIndex={0}>
            <table className="w-full text-body">
              <caption className="sr-only">Strategies ranked by verified return</caption>
              <thead>
                <tr className="text-left text-content-secondary">
                  <th scope="col" className="py-2 pr-3">#</th>
                  <th scope="col" className="py-2 pr-3">Strategy</th>
                  <th scope="col" className="py-2 pr-3 text-right">Return</th>
                  <th scope="col" className="py-2 pr-3 text-right">Max drawdown</th>
                  <th scope="col" className="py-2 pr-3 text-right">Months</th>
                  <th scope="col" className="py-2 text-right">Trades</th>
                </tr>
              </thead>
              <tbody>
                {items.map(({ rank, listing, record }) => (
                  <tr key={listing.id} className="border-t border-line-default">
                    <td className="py-2 pr-3 font-mono">{rank}</td>
                    <td className="py-2 pr-3">
                      <Link
                        to={`/app/marketplace?listing_id=${encodeURIComponent(listing.id)}`}
                        className="text-content-primary underline-offset-2 hover:underline"
                      >
                        {listing.name || 'Untitled strategy'}
                      </Link>
                      {listing.symbol ? (
                        <span className="ml-2 font-mono text-micro text-content-muted">{listing.symbol}</span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono">{pct(record.return_pct)}</td>
                    <td className="py-2 pr-3 text-right font-mono">{pct(-record.max_drawdown_pct)}</td>
                    <td className="py-2 pr-3 text-right font-mono">{record.months_running}</td>
                    <td className="py-2 text-right font-mono">{record.closed_trades}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
