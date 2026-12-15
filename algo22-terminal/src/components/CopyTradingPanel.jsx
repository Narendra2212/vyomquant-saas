/**
 * components/CopyTradingPanel.jsx — F5. Copy a marketplace strategy, or (for its seller)
 * offer it for copying.
 *
 * Renders nothing while copy trading is off (COPY_TRADING_ENABLED) or the offer cannot be
 * read, so the marketplace looks exactly as before until the flag is turned on.
 *
 * Follower: pick a symbol the seller is trading, a pricing option (the listing's monthly
 * subscription, or a profit share above a high-water mark — TEST MODE, nothing is charged),
 * a multiplier and a maximum entry size. That saves a copy strategy through the ordinary
 * `POST /api/strategies` and links it to the listing. Copied trades reach it once the
 * follower deploys it, and each one passes the follower's own risk limits and kill switches.
 *
 * Seller: switch copying on and set the profit-share rate.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { api } from '../api';
import { Alert } from './ds/Alert';
import { CommandButton } from './ds/CommandButton';
import { Panel } from './ds/Panel';
import { UpgradePrompt } from './gates/UpgradePrompt';
import { apiErrorMessage } from '../design/apiErrors';
import { readRefusal } from '../design/entitlements';

const INPUT = 'rounded-md border border-line-default bg-surface-inset px-2 py-1 font-mono text-body text-content-primary';
const strategyIdOf = (created) => created?.id ?? created?.data?.id ?? created?.strategy?.id ?? null;
const unwrap = (res) => res?.data ?? res;

export const pricingLabel = (option) => (option.model === 'subscription'
  ? `Monthly subscription${option.monthly_price != null ? ` (${option.monthly_price})` : ''}`
  : `Profit share: ${option.profit_share_pct}% of profit above your high-water mark${
    option.test_mode === false ? ', charged in INR each period' : ' (test mode)'}`);

function SellerSettings({ listingId, offer, onSaved }) {
  const share = offer.pricing?.options?.find((o) => o.model === 'profit_share');
  const [enabled, setEnabled] = useState(Boolean(offer.copy_enabled));
  const [subscription, setSubscription] = useState(
    offer.pricing?.options ? offer.pricing.options.some((o) => o.model === 'subscription') : true,
  );
  const [pct, setPct] = useState(share ? String(share.profit_share_pct) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.copyTrading.saveSettings(listingId, {
        copy_enabled: enabled,
        allow_subscription: subscription,
        profit_share_pct: pct === '' ? null : Number(pct),
      });
      onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, 'Copy settings were not saved.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-3" aria-label="Copy trading settings">
      <label className="flex items-center gap-2 text-body text-content-primary">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Let subscribers copy this strategy&apos;s testnet and live trades
      </label>
      <label className="flex items-center gap-2 text-body text-content-primary">
        <input type="checkbox" checked={subscription} onChange={(e) => setSubscription(e.target.checked)} />
        Include copying in the monthly subscription
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-body font-semibold text-content-primary">Profit share (% of profit, blank for none)</span>
        <input className={INPUT} type="number" min="1" max="50" step="any" value={pct}
          onChange={(e) => setPct(e.target.value)} />
      </label>
      {error ? <Alert severity="error" title="Not saved">{error}</Alert> : null}
      <div>
        <CommandButton type="submit" loading={busy} loadingLabel="Saving…">Save copy settings</CommandButton>
      </div>
    </form>
  );
}

function FollowForm({ listingId, offer, onFollowed }) {
  const options = offer.pricing?.options || [];
  const [symbol, setSymbol] = useState(offer.symbols?.[0] || '');
  const [model, setModel] = useState(options[0]?.model || '');
  const [multiplier, setMultiplier] = useState('1');
  const [maxEntry, setMaxEntry] = useState('10');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [refusal, setRefusal] = useState(null);

  if (!offer.symbols?.length) {
    return <p className="text-body text-content-secondary">The seller is not running this strategy on testnet or live right now.</p>;
  }

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setRefusal(null);
    try {
      const body = await api.copyTrading.strategyGraph(listingId, { symbol, maxEntryPct: Number(maxEntry) });
      const saved = await api.strategies.create(unwrap(body));
      const id = strategyIdOf(saved);
      if (!id) throw new Error('The copy strategy was not saved: the server returned no id.');
      await api.copyTrading.follow({ listingId, strategyId: id, pricingModel: model, multiplier: Number(multiplier) });
      onFollowed();
    } catch (err) {
      const plan = readRefusal(err);
      if (plan) setRefusal(plan);
      else setError(apiErrorMessage(err, 'Copying could not be started.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label="Copy this strategy">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-body font-semibold text-content-primary">Market</span>
          <select className={INPUT} value={symbol} onChange={(e) => setSymbol(e.target.value)}>
            {offer.symbols.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-body font-semibold text-content-primary">Multiplier</span>
          <input className={INPUT} type="number" min="0.1" max="5" step="0.1" value={multiplier}
            onChange={(e) => setMultiplier(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-body font-semibold text-content-primary">Max entry (% of equity)</span>
          <input className={INPUT} type="number" min="1" max="100" step="any" value={maxEntry}
            onChange={(e) => setMaxEntry(e.target.value)} />
        </label>
      </div>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-body font-semibold text-content-primary">Pricing</legend>
        {options.map((o) => (
          <label key={o.model} className="flex items-center gap-2 text-body text-content-primary">
            <input type="radio" name="copy-pricing" value={o.model} checked={model === o.model}
              onChange={() => setModel(o.model)} />
            {pricingLabel(o)}
          </label>
        ))}
      </fieldset>
      <label className="flex items-start gap-2 text-body text-content-secondary">
        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
        <span>{offer.disclosure}</span>
      </label>
      {error ? <Alert severity="error" title="Not started">{error}</Alert> : null}
      {refusal ? <UpgradePrompt refusal={refusal} /> : null}
      <div>
        <CommandButton
          type="submit"
          loading={busy}
          loadingLabel="Starting…"
          disabled={!accepted || !model}
          disabledReason={!model ? 'Choose a pricing option.' : 'Accept the risk disclosure first.'}
        >
          Start copying
        </CommandButton>
      </div>
    </form>
  );
}

export default function CopyTradingPanel({ listingId }) {
  const [offer, setOffer] = useState(null);
  const [followed, setFollowed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const status = unwrap(await api.copyTrading.status());
        if (!status?.enabled) return;
        const data = unwrap(await api.copyTrading.offer(listingId));
        if (live) setOffer(data);
      } catch {
        if (live) setOffer(null);
      }
    })();
    return () => { live = false; };
  }, [listingId, reload]);

  if (!offer || (!offer.is_seller && !offer.copy_enabled)) return null;

  return (
    <Panel title="Copy trading">
      {offer.is_seller ? (
        <SellerSettings listingId={listingId} offer={offer} onSaved={() => setReload((n) => n + 1)} />
      ) : followed ? (
        <Alert severity="info" title="Copy strategy created">
          Deploy it from <Link to="/app/strategies" className="underline">Strategies</Link> to start receiving the
          seller&apos;s trades. Manage it on <Link to="/app/copy-trading" className="underline">Copy trading</Link>.
        </Alert>
      ) : (
        <FollowForm listingId={listingId} offer={offer} onFollowed={() => setFollowed(true)} />
      )}
    </Panel>
  );
}
