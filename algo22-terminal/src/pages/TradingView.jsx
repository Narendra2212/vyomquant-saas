/**
 * pages/TradingView.jsx — F4. Trade from TradingView alerts.
 *
 * 1. Create a TradingView strategy (market, timeframe, entry size). It is saved through the
 *    ordinary `POST /api/strategies`, so plan quotas and the compiler apply.
 * 2. Get its alert URL. The URL holds a secret and is shown ONCE (create or rotate).
 * 3. Deploy the strategy (paper or live) as usual; alerts only reach a running deployment,
 *    and the bot places each order through its normal risk checks and kill switches.
 *
 * The alert log shows what arrived and what became of it.
 */
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';

import { api } from '../api';
import { Alert } from '../components/ds/Alert';
import { CommandButton } from '../components/ds/CommandButton';
import { PageHeader } from '../components/ds/PageHeader';
import { Panel } from '../components/ds/Panel';
import { apiErrorMessage } from '../design/apiErrors';
import { readRefusal } from '../design/entitlements';
import { UpgradePrompt } from '../components/gates/UpgradePrompt';
import { usePanelState } from '../hooks/usePanelState';

export const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
export const ALERT_MESSAGE_EXAMPLE = '{"action": "{{strategy.order.action}}", "id": "{{timenow}}"}';

const strategyIdOf = (created) => created?.id ?? created?.data?.id ?? created?.strategy?.id ?? null;

const INPUT = 'rounded-md border border-line-default bg-surface-inset px-2 py-1 font-mono text-body text-content-primary';

function NewUrl({ url, onDone }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Alert severity="warning" title="Copy your alert URL now">
      <p className="mb-2 text-body">It contains a secret and will not be shown again. Rotate it if it leaks.</p>
      <code className="block break-all rounded-md bg-surface-inset p-2 font-mono text-micro" data-testid="tv-url">{url}</code>
      <div className="mt-2 flex gap-2">
        <CommandButton intent="secondary" onClick={copy}>{copied ? 'Copied' : 'Copy URL'}</CommandButton>
        <CommandButton intent="secondary" onClick={onDone}>Done</CommandButton>
      </div>
    </Alert>
  );
}

function CreateStrategy({ onCreated }) {
  const [symbol, setSymbol] = useState('BTC/USDT');
  const [timeframe, setTimeframe] = useState('1m');
  const [entryPct, setEntryPct] = useState('10');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [refusal, setRefusal] = useState(null);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setRefusal(null);
    try {
      const body = await api.tradingview.strategyGraph({ symbol, timeframe, entryPct: Number(entryPct) });
      const saved = await api.strategies.create(body?.data ?? body);
      const id = strategyIdOf(saved);
      if (!id) throw new Error('The strategy was not saved: the server returned no id.');
      const hook = await api.tradingview.createWebhook(id);
      onCreated(hook?.url ?? null);
    } catch (err) {
      const plan = readRefusal(err);
      if (plan) setRefusal(plan);
      else setError(apiErrorMessage(err, 'The TradingView strategy could not be created.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-body font-semibold text-content-primary">Market</span>
          <input className={INPUT} value={symbol} onChange={(e) => setSymbol(e.target.value)} maxLength={30} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-body font-semibold text-content-primary">Timeframe</span>
          <select className={INPUT} value={timeframe} onChange={(e) => setTimeframe(e.target.value)}>
            {TIMEFRAMES.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-body font-semibold text-content-primary">Entry size (% of equity)</span>
          <input className={INPUT} type="number" min="1" max="100" step="any" value={entryPct}
            onChange={(e) => setEntryPct(e.target.value)} />
        </label>
      </div>
      {error ? <Alert severity="error" title="Not created">{error}</Alert> : null}
      {refusal ? <UpgradePrompt refusal={refusal} /> : null}
      <div>
        <CommandButton type="submit" loading={busy} loadingLabel="Creating…">Create strategy and alert URL</CommandButton>
      </div>
    </form>
  );
}

export default function TradingView() {
  const [newUrl, setNewUrl] = useState(null);
  const [actionError, setActionError] = useState(null);
  const readHooks = useCallback(() => api.tradingview.listWebhooks(), []);
  const readAlerts = useCallback(() => api.tradingview.listAlerts(), []);
  const hooks = usePanelState(readHooks, { deps: [] });
  const alerts = usePanelState(readAlerts, { deps: [] });
  const notProvisioned = hooks.data?.available === false;

  const shown = (url) => {
    setNewUrl(url);
    hooks.refetch();
  };

  const rotate = async (id) => {
    setActionError(null);
    try {
      const res = await api.tradingview.rotateWebhook(id);
      shown(res?.url ?? null);
    } catch (err) {
      setActionError(apiErrorMessage(err, 'The alert URL was not rotated.'));
    }
  };

  const revoke = async (id) => {
    setActionError(null);
    try {
      await api.tradingview.revokeWebhook(id);
      hooks.refetch();
    } catch (err) {
      setActionError(apiErrorMessage(err, 'The alert URL was not revoked.'));
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="TradingView alerts" subtitle="Trade a running strategy from TradingView alerts." />

      {newUrl ? <NewUrl url={newUrl} onDone={() => setNewUrl(null)} /> : null}
      {actionError ? <Alert severity="error" title="Alert URL unchanged">{actionError}</Alert> : null}

      <Panel title="New TradingView strategy">
        {notProvisioned ? (
          <p className="text-body text-content-secondary">TradingView alerts are not available yet.</p>
        ) : (
          <CreateStrategy onCreated={shown} />
        )}
      </Panel>

      <Panel title="How to connect">
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-body text-content-secondary">
          <li>In TradingView, create an alert and paste your alert URL into Webhook URL.</li>
          <li>Set the message to the line below (or just buy, sell or exit).</li>
          <li>
            Deploy the strategy from <Link to="/app/strategies" className="underline">Strategies</Link>.
            Alerts reach running deployments only, and each order passes your risk limits and kill switches.
          </li>
        </ol>
        <code className="mt-2 block break-all rounded-md bg-surface-inset p-2 font-mono text-micro">{ALERT_MESSAGE_EXAMPLE}</code>
      </Panel>

      <Panel
        title="Alert URLs"
        state={hooks.state}
        loading={{ kind: 'skeleton-cards', rows: 1, label: 'Loading your alert URLs' }}
        empty={{ headline: 'No alert URL yet', body: 'Create a TradingView strategy above to get one.' }}
        error={{ error: hooks.error, onRetry: hooks.refetch }}
        unavailable={{ reason: 'Your alert URLs cannot be read right now.' }}
        unauthorised={{ error: hooks.error }}
      >
        <ul className="flex flex-col gap-2">
          {(hooks.data?.webhooks || []).map((h) => (
            <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-default bg-surface-inset p-3">
              <div>
                <div className="text-title font-semibold text-content-primary">{h.strategy_name || 'TradingView strategy'}</div>
                <div className="text-micro text-content-muted">
                  {h.last_alert_at ? `Last alert ${new Date(h.last_alert_at).toLocaleString()}` : 'No alerts yet'}
                </div>
              </div>
              <div className="flex gap-2">
                <CommandButton intent="secondary" onClick={() => rotate(h.id)}>Rotate URL</CommandButton>
                <CommandButton
                  intent="destructive"
                  onClick={() => revoke(h.id)}
                  confirm={{ title: 'Revoke this alert URL?', description: 'Alerts sent to it will be refused.', confirmLabel: 'Revoke' }}
                >
                  Revoke
                </CommandButton>
              </div>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel
        title="Recent alerts"
        state={alerts.state}
        loading={{ kind: 'skeleton-table', rows: 4, columns: 4 }}
        empty={{ headline: 'No alerts received yet', body: 'Alerts appear here as TradingView sends them.' }}
        error={{ error: alerts.error, onRetry: alerts.refetch }}
        unavailable={{ reason: 'Your alerts cannot be read right now.' }}
        unauthorised={{ error: alerts.error }}
      >
        <ul className="flex flex-col divide-y divide-line-default text-body">
          {(alerts.data?.alerts || []).map((a) => (
            <li key={a.id} className="flex flex-wrap justify-between gap-2 py-2">
              <span className="font-mono">{a.action || '—'}</span>
              <span className={a.outcome === 'queued' ? 'text-content-primary' : 'text-status-warning'}>
                {a.outcome}{a.reason ? ` · ${a.reason}` : ''}
              </span>
              <span className="text-micro text-content-muted">{new Date(a.received_at).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
