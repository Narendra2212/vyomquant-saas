/**
 * F3 — a marketplace listing's VERIFIED track record: paper, testnet and live, each computed
 * by the server from the fills the platform's own bots recorded (`backend/track_records.py`),
 * from every run the author made of the strategy. Nothing here is author-supplied.
 *
 * Environments are shown side by side and never combined. An environment with no fills says
 * so rather than showing zeros as a result.
 */
import { useCallback } from 'react';

import { api } from '../api';
import { Panel } from './ds/Panel';
import { usePanelState } from '../hooks/usePanelState';

export const RECORD_ENVIRONMENTS = [
  { key: 'paper', label: 'Paper' },
  { key: 'testnet', label: 'Testnet' },
  { key: 'live', label: 'Live' },
];

export const pct = (n) => (typeof n === 'number' && Number.isFinite(n) ? `${n > 0 ? '+' : ''}${n.toFixed(2)}%` : '—');
export const usd = (n) =>
  typeof n === 'number' && Number.isFinite(n)
    ? n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
    : '—';

function Sparkline({ curve }) {
  if (!Array.isArray(curve) || curve.length < 2) return null;
  const values = curve.map((p) => p.pnl_usd);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const points = values
    .map((v, i) => `${(i / (values.length - 1)) * 100},${30 - ((v - min) / span) * 30}`)
    .join(' ');
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-8 w-full text-brand" aria-hidden="true">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function RecordCard({ label, record }) {
  const empty = !record || !record.fills;
  return (
    <div className="rounded-lg border border-line-default bg-surface-inset p-3" data-record-environment={label}>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <span className="text-title font-semibold text-content-primary">{label}</span>
        {record?.running ? <span className="text-micro text-content-muted">Running</span> : null}
      </div>
      {empty ? (
        <p className="text-body text-content-muted">No trades yet.</p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-body">
            <dt className="text-content-secondary">Return</dt>
            <dd className="text-right font-mono text-content-primary">{pct(record.return_pct)}</dd>
            <dt className="text-content-secondary">Max drawdown</dt>
            <dd className="text-right font-mono text-content-primary">{pct(record.max_drawdown_pct ? -record.max_drawdown_pct : 0)}</dd>
            <dt className="text-content-secondary">Months running</dt>
            <dd className="text-right font-mono text-content-primary">{record.months_running}</dd>
            <dt className="text-content-secondary">Closed trades</dt>
            <dd className="text-right font-mono text-content-primary">{record.closed_trades}</dd>
            <dt className="text-content-secondary">Realised P&amp;L</dt>
            <dd className="text-right font-mono text-content-primary">{usd(record.realized_pnl_usd)}</dd>
          </dl>
          <Sparkline curve={record.curve} />
        </>
      )}
    </div>
  );
}

export default function TrackRecordPanel({ libraryId }) {
  const read = useCallback(() => api.trackRecords.forListing(libraryId), [libraryId]);
  const panel = usePanelState(read, { deps: [libraryId], enabled: Boolean(libraryId) });
  const records = panel.data?.records || {};
  return (
    <Panel
      title="Verified track record"
      state={panel.state}
      loading={{ kind: 'skeleton-cards', rows: 1, label: 'Loading the track record' }}
      error={{ error: panel.error, onRetry: panel.refetch }}
      unavailable={{ reason: 'The track record cannot be read right now.' }}
      unauthorised={{ error: panel.error }}
    >
      <p className="mb-3 text-body text-content-secondary">
        Computed by VyomQuant from every run the author made of this strategy. Realised results only.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {RECORD_ENVIRONMENTS.map(({ key, label }) => (
          <RecordCard key={key} label={label} record={records[key]} />
        ))}
      </div>
    </Panel>
  );
}
