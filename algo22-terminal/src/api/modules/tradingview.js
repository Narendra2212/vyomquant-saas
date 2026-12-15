/**
 * src/api/modules/tradingview.js — F4: TradingView alerts as a strategy's signal source.
 *
 * A TradingView strategy is saved through the ordinary `strategiesApi.create`
 * (`POST /api/strategies`) from the body `strategyGraph` returns, so plan quotas and the
 * compiler apply. Its alert URL carries a secret and is returned ONCE, by `createWebhook`
 * and `rotateWebhook`; it is never readable again.
 */
import { del, get, post } from '../../apiClient';

export const tradingviewApi = {
  /** A ready-to-save `POST /api/strategies` body. Writes nothing. */
  strategyGraph: ({ symbol, timeframe, entryPct, name } = {}) => {
    const query = new URLSearchParams();
    if (symbol) query.set('symbol', symbol);
    if (timeframe) query.set('timeframe', timeframe);
    if (entryPct) query.set('entry_pct', String(entryPct));
    if (name) query.set('name', name);
    return get(`/api/tradingview/strategy-graph?${query.toString()}`);
  },
  /** `{available, webhooks: [{id, strategy_id, strategy_name, created_at, last_alert_at}]}` */
  listWebhooks: () => get('/api/tradingview/webhooks'),
  /** `{webhook, url}` — the only time the URL is shown. */
  createWebhook: (strategyId) => post('/api/tradingview/webhooks', { strategy_id: strategyId }),
  /** `{webhook, url}` — the old URL stops working. */
  rotateWebhook: (webhookId) => post(`/api/tradingview/webhooks/${encodeURIComponent(webhookId)}/rotate`),
  revokeWebhook: (webhookId) => del(`/api/tradingview/webhooks/${encodeURIComponent(webhookId)}`),
  /** `{available, alerts: [{action, outcome, reason, received_at, ...}]}` */
  listAlerts: () => get('/api/tradingview/alerts?limit=50'),
};
