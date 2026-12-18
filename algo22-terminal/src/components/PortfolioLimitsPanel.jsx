/**
 * F2 — portfolio-level limits: one cap on total exposure, daily loss and single-asset
 * concentration across EVERY running bot, not per strategy.
 *
 * The server enforces these in the bot's order path (`backend/portfolio_risk.py`, called by
 * `master_executor` before the per-strategy check). This panel only edits the three numbers
 * and shows the book they are judged on, paper and live separately, because the two are
 * never mixed when a limit is checked.
 *
 * An empty field means "no limit". Saving sends the whole set, so what the trader sees
 * after a save is exactly what was stored.
 */
import { useCallback, useEffect, useState } from 'react';

import { api } from '../api';
import { CommandButton } from './ds/CommandButton';
import { Panel } from './ds/Panel';
import { usePanelState } from '../hooks/usePanelState';

const FIELDS = [
  {
    key: 'max_total_exposure_usd',
    label: 'Total exposure (USD)',
    hint: 'Cost of everything your bots hold, plus the new order.',
  },
  {
    key: 'max_daily_loss_usd',
    label: 'Daily loss (USD)',
    hint: "Open losses plus today's realised losses. New entries stop when reached.",
  },
  {
    key: 'max_asset_concentration_pct',
    label: 'One asset (% of exposure limit)',
    hint: 'How much of the exposure limit a single coin may take.',
  },
];

const EMPTY_FORM = { max_total_exposure_usd: '', max_daily_loss_usd: '', max_asset_concentration_pct: '' };

const usd = (n) =>
  typeof n === 'number' && Number.isFinite(n)
    ? n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
    : '—';

export function formFromLimits(limits) {
  const out = { ...EMPTY_FORM };
  for (const { key } of FIELDS) {
    const v = limits?.[key];
    out[key] = v === null || v === undefined ? '' : String(v);
  }
  return out;
}

/** The PUT body, or an error message when a field is not a positive number. */
export function limitsFromForm(form) {
  const body = {};
  for (const { key, label } of FIELDS) {
    const raw = String(form[key] ?? '').trim();
    if (raw === '') {
      body[key] = null;
      continue;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return { error: `${label} must be a positive number.` };
    if (key === 'max_asset_concentration_pct' && n > 100) return { error: `${label} cannot exceed 100.` };
    body[key] = n;
  }
  if (body.max_asset_concentration_pct !== null && body.max_total_exposure_usd === null) {
    return { error: 'Set a total exposure limit before a single-asset limit.' };
  }
  return { body };
}

function Book({ name, book }) {
  if (!book) {
    return (
      <div className="rounded-lg border border-line-default bg-surface-inset p-3">
        <div className="text-title font-semibold text-content-primary">{name}</div>
        <p className="text-body text-content-secondary">Could not be read.</p>
      </div>
    );
  }
  const assets = Object.entries(book.exposure_by_asset || {}).sort((a, b) => b[1] - a[1]);
  return (
    <div className="rounded-lg border border-line-default bg-surface-inset p-3">
      <div className="mb-2 text-title font-semibold text-content-primary">{name}</div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-body">
        <dt className="text-content-secondary">Exposure</dt>
        <dd className="text-right font-mono text-content-primary">{usd(book.exposure_usd)}</dd>
        <dt className="text-content-secondary">Loss today</dt>
        <dd className="text-right font-mono text-content-primary">{usd(book.daily_loss_usd)}</dd>
      </dl>
      {assets.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-2 text-micro text-content-secondary" aria-label={`${name} exposure by asset`}>
          {assets.map(([asset, value]) => (
            <li key={asset} className="font-mono">{`${asset} ${usd(value)}`}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default function PortfolioLimitsPanel() {
  const read = useCallback(
    () => Promise.all([api.risk.getPortfolioLimits(), api.risk.getPortfolio()])
      .then(([limits, book]) => ({ limits, book })),
    [],
  );
  const panel = usePanelState(read, { deps: [] });
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const available = panel.data?.limits?.available !== false;
  useEffect(() => {
    if (panel.data?.limits?.limits) setForm(formFromLimits(panel.data.limits.limits));
  }, [panel.data]);

  const save = async (event) => {
    event.preventDefault();
    const { body, error } = limitsFromForm(form);
    if (error) {
      setMessage({ kind: 'error', text: error });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.risk.updatePortfolioLimits(body);
      setForm(formFromLimits(res?.limits));
      setMessage({ kind: 'ok', text: 'Portfolio limits saved.' });
      panel.refetch();
    } catch (err) {
      const text = typeof err?.getUserMessage === 'function' ? err.getUserMessage() : null;
      setMessage({ kind: 'error', text: text || 'Your portfolio limits were not saved.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel
      title="Portfolio limits (all bots)"
      state={panel.state}
      loading={{ kind: 'skeleton-cards', rows: 1, label: 'Loading your portfolio limits' }}
      error={{ error: panel.error, onRetry: panel.refetch }}
      unavailable={{ reason: 'Your portfolio limits cannot be read right now.' }}
      unauthorised={{ error: panel.error }}
    >
      {!available ? (
        <p className="text-body text-content-secondary">Portfolio limits are not available yet.</p>
      ) : (
        <form onSubmit={save} noValidate>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {FIELDS.map(({ key, label, hint }) => (
              <label key={key} className="flex flex-col gap-1">
                <span className="text-body font-semibold text-content-primary">{label}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  placeholder="No limit"
                  value={form[key]}
                  onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                  className="rounded-md border border-line-default bg-surface-inset px-2 py-1 font-mono text-body text-content-primary"
                />
                <span className="text-micro text-content-muted">{hint}</span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-3">
            <CommandButton type="submit" loading={saving} loadingLabel="Saving…">
              Save portfolio limits
            </CommandButton>
            {message ? (
              <span
                role={message.kind === 'error' ? 'alert' : 'status'}
                className={message.kind === 'error' ? 'text-body text-status-error' : 'text-body text-content-secondary'}
              >
                {message.text}
              </span>
            ) : null}
          </div>
        </form>
      )}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Book name="Paper bots" book={panel.data?.book?.paper} />
        <Book name="Live bots" book={panel.data?.book?.live} />
      </div>
    </Panel>
  );
}
