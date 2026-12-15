/**
 * pages/CopyTrading.jsx — F5. The strategies you copy, and (as a seller) who copies yours.
 *
 * Each follow can be paused, resumed or stopped. Stopping only stops new copied trades: an
 * open position stays with your own bot, its risk limits and its kill switch. A profit-share
 * follow shows what would accrue above its high-water mark — TEST MODE, nothing is charged.
 * Start copying from a listing in the marketplace.
 */
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';

import { api } from '../api';
import { Alert } from '../components/ds/Alert';
import { CommandButton } from '../components/ds/CommandButton';
import { PageHeader } from '../components/ds/PageHeader';
import { Panel } from '../components/ds/Panel';
import { apiErrorMessage } from '../design/apiErrors';
import { usePanelState } from '../hooks/usePanelState';

const unwrap = (res) => res?.data ?? res;
const money = (value) => (value == null ? '—' : Number(value).toFixed(2));

function ProfitShare({ followId }) {
  const read = useCallback(() => api.copyTrading.profitShare(followId), [followId]);
  const share = usePanelState(read, { deps: [followId] });
  const current = unwrap(share.data)?.current;
  if (!current) return null;
  return (
    <div className="mt-2 text-micro text-content-secondary" data-testid="profit-share">
      Realised P&amp;L {money(current.realised_pnl)} · high-water mark {money(current.high_water_mark)} ·
      profit share due {money(current.fee)} {current.currency} (test mode, not charged)
    </div>
  );
}

function Follow({ follow, onChanged, onError }) {
  const change = async (action) => {
    onError(null);
    try {
      await api.copyTrading.changeFollow(follow.id, action);
      onChanged();
    } catch (err) {
      onError(apiErrorMessage(err, 'The follow was not changed.'));
    }
  };
  const paused = follow.status === 'paused';
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-line-default bg-surface-inset p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-title font-semibold text-content-primary">{follow.listing_name || 'Marketplace strategy'}</div>
          <div className="text-micro text-content-muted">
            {follow.symbol} · {follow.multiplier}x · {follow.pricing_model === 'profit_share'
              ? `${follow.profit_share_pct}% profit share`
              : 'subscription'} · {follow.status}
          </div>
        </div>
        <div className="flex gap-2">
          <CommandButton intent="secondary" onClick={() => change(paused ? 'resume' : 'pause')}>
            {paused ? 'Resume' : 'Pause'}
          </CommandButton>
          <CommandButton
            intent="destructive"
            onClick={() => change('stop')}
            confirm={{
              title: 'Stop copying?',
              description: 'No new trades will be copied. An open position stays with your bot and its risk limits.',
              confirmLabel: 'Stop copying',
            }}
          >
            Stop
          </CommandButton>
        </div>
      </div>
      {follow.pricing_model === 'profit_share' ? <ProfitShare followId={follow.id} /> : null}
    </li>
  );
}

function Following({ follows, onChanged }) {
  const [error, setError] = useState(null);
  return (
    <>
      {error ? <Alert severity="error" title="Unchanged">{error}</Alert> : null}
      <ul className="flex flex-col gap-2">
        {follows.map((f) => <Follow key={f.id} follow={f} onChanged={onChanged} onError={setError} />)}
      </ul>
    </>
  );
}

export default function CopyTrading() {
  const readStatus = useCallback(() => api.copyTrading.status(), []);
  const status = usePanelState(readStatus, { deps: [] });
  const enabled = unwrap(status.data)?.enabled === true;

  const readFollows = useCallback(() => (enabled ? api.copyTrading.listFollows() : Promise.resolve({ follows: [] })), [enabled]);
  const readSeller = useCallback(() => (enabled ? api.copyTrading.sellerFollowers() : Promise.resolve({ listings: {} })), [enabled]);
  const follows = usePanelState(readFollows, { deps: [enabled] });
  const seller = usePanelState(readSeller, { deps: [enabled] });
  const sellerListings = Object.entries(unwrap(seller.data)?.listings || {});

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Copy trading" subtitle="Copy a marketplace strategy's real trades with your own size and risk limits." />

      {status.data && !enabled ? (
        <Alert severity="info" title="Copy trading is not available yet">
          It is being prepared. You can still subscribe to and run marketplace strategies.
        </Alert>
      ) : null}

      {enabled ? (
        <>
          <Panel
            title="Strategies you copy"
            state={follows.state}
            loading={{ kind: 'skeleton-cards', rows: 2, label: 'Loading your copied strategies' }}
            empty={{
              headline: 'You are not copying anything yet',
              body: 'Open a strategy in the marketplace and choose Start copying.',
            }}
            error={{ error: follows.error, onRetry: follows.refetch }}
            unavailable={{ reason: 'Your copied strategies cannot be read right now.' }}
            unauthorised={{ error: follows.error }}
          >
            <Following follows={unwrap(follows.data)?.follows || []} onChanged={follows.refetch} />
          </Panel>

          <Panel title="How copying works">
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-body text-content-secondary">
              <li>
                Pick a strategy in the <Link to="/app/marketplace" className="underline">marketplace</Link> and choose
                Start copying.
              </li>
              <li>Deploy the copy strategy it creates (paper, testnet or live).</li>
              <li>
                Each of the seller&apos;s testnet or live fills becomes an order on your bot, sized from your equity, capped by
                your max entry, and checked by your own risk limits and kill switch.
              </li>
            </ol>
          </Panel>

          {sellerListings.length ? (
            <Panel title="Your listings being copied">
              <ul className="flex flex-col divide-y divide-line-default text-body">
                {sellerListings.map(([listingId, counts]) => (
                  <li key={listingId} className="flex flex-wrap justify-between gap-2 py-2">
                    <span className="font-mono text-micro text-content-muted">{listingId}</span>
                    <span>{counts.active || 0} active · {counts.paused || 0} paused</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-micro text-content-muted">
                Profit share accrued (test mode, not charged): {money(unwrap(seller.data)?.profit_share_accrued_test)}
              </p>
            </Panel>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
