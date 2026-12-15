/**
 * src/api/modules/copyTrading.js — F5: copy trading from marketplace strategies.
 *
 * A follower's copy strategy is saved through the ordinary `strategiesApi.create`
 * (`POST /api/strategies`) from the body `strategyGraph` returns, then linked to the listing
 * with `follow`. The follower's own bot places every copied order through the follower's own
 * risk limits and kill switches. Behind COPY_TRADING_ENABLED: while it is off, `status`
 * answers `{enabled: false}` and every other call is a 404 COPY_TRADING_DISABLED.
 * Profit share is TEST MODE (nothing charged) until COPY_PROFIT_SHARE_BILLING_ENABLED is on;
 * then each period's statement is paid through Razorpay with `payProfitShare`.
 */
import { get, post, put } from '../../apiClient';

const id = (value) => encodeURIComponent(value);

export const copyTradingApi = {
  /** `{enabled, billing_test_mode}` */
  status: () => get('/api/copy-trading/status'),
  /** `{copy_enabled, pricing: {options}, symbols, is_seller, disclosure}` for one listing. */
  offer: (listingId) => get(`/api/copy-trading/listings/${id(listingId)}`),
  /** Seller only. `{copy_enabled, allow_subscription, profit_share_pct}` */
  saveSettings: (listingId, body) => put(`/api/copy-trading/listings/${id(listingId)}/settings`, body),
  /** A ready-to-save `POST /api/strategies` body. Writes nothing. */
  strategyGraph: (listingId, { symbol, timeframe, maxEntryPct } = {}) => {
    const query = new URLSearchParams();
    if (symbol) query.set('symbol', symbol);
    if (timeframe) query.set('timeframe', timeframe);
    if (maxEntryPct) query.set('max_entry_pct', String(maxEntryPct));
    return get(`/api/copy-trading/listings/${id(listingId)}/strategy-graph?${query.toString()}`);
  },
  /** `{follow}` */
  follow: ({ listingId, strategyId, pricingModel, multiplier }) => post('/api/copy-trading/follows', {
    library_id: listingId,
    strategy_id: strategyId,
    pricing_model: pricingModel,
    multiplier,
    accept_disclosure: true,
  }),
  /** `{follows: [...]}` — the caller's live follows. */
  listFollows: () => get('/api/copy-trading/follows'),
  /** action: 'pause' | 'resume' | 'stop' */
  changeFollow: (followId, action) => post(`/api/copy-trading/follows/${id(followId)}/${action}`),
  signals: (followId) => get(`/api/copy-trading/follows/${id(followId)}/signals?limit=20`),
  /** `{applies, current: {realised_pnl, high_water_mark, fee, test_mode}, statements}` */
  profitShare: (followId) => get(`/api/copy-trading/follows/${id(followId)}/profit-share`),
  /**
   * The Razorpay order for one due statement: `{order_id, razorpay_key, amount, currency}`.
   * The amount comes from the statement on the server, never from the browser.
   */
  payProfitShare: (followId, statementId) => post(
    `/api/copy-trading/follows/${id(followId)}/profit-share/${id(statementId)}/pay`,
  ),
  /** Seller: follower counts per listing and profit-share accruals. Never follower identities. */
  sellerFollowers: () => get('/api/copy-trading/seller/followers'),
};
