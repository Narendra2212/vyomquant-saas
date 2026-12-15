/**
 * Risk Management API Module
 * 
 * Endpoints: /api/risk/*
 */
import { get, post, put } from '../../apiClient';

/**
 * @typedef {Object} RiskConfig
 * @property {number} max_daily_loss
 * @property {number} max_positions
 * @property {number} max_leverage
 * @property {Array} kill_switches
 */

/**
 * @typedef {Object} RiskConfigUpdate
 * @property {number} max_daily_loss
 * @property {number} max_positions
 * @property {number} max_leverage
 * @property {Object} kill_switches
 */

/**
 * @typedef {Object} MarginHealth
 * @property {number} margin_ratio
 * @property {number} free_margin
 * @property {number} risk_score
 */

export const riskApi = {
  /**
   * Get risk configuration
   * @returns {Promise<RiskConfig>}
   */
  getConfig: () => get('/api/risk/settings'),

  /**
   * Update risk configuration
   * @param {RiskConfigUpdate} config
   * @returns {Promise<{status: string, message: string}>}
   */
  updateConfig: (config) => put('/api/risk/settings', config),

  /**
   * Get strategy-level limits
   * @returns {Promise<any[]>}
   */
  getStrategyLimits: () => get('/api/risk/strategy-limits'),

  /**
   * Update strategy limit
   * @param {number} strategyId
   * @param {Object} payload
   * @returns {Promise<{status: string}>}
   */
  updateStrategyLimit: (strategyId, payload) =>
    put(`/api/risk/strategy-limits/${strategyId}`, payload),

  /**
   * Get margin health metrics.
   *
   * ⚠️ PATH CORRECTION ⚠️
   * ---------------------
   * This read used to address `/api/risk/account-health`, which no router declares — a 404
   * on every call. `routers/risk.py` declares `GET /margin-health` (and `GET /status`), so
   * the correct address is the one below. `pages/RiskSettings.jsx` is the caller and renders
   * `margin_ratio`, `free_margin` and `risk_score`, which is exactly the body
   * `get_margin_health` returns; the read is real and was simply not being reached.
   *
   * Its sibling `getAccountHealth` addressed the same dead path and was deleted rather than
   * repointed: it had no caller, and there is no `/account-health` endpoint for it to mean.
   *
   * @returns {Promise<MarginHealth>}
   */
  getMarginHealth: () => get('/api/risk/margin-health'),

  /**
   * RISK-05: the real figures the "Consecutive Loss Protection" and "Capital
   * Utilization Limit" guards evaluate (`{consecutive_losses, consecutive_loss_limit,
   * capital_utilization_pct, capital_utilization_limit_pct}`), PAPER accounts only.
   * Either figure is `null` when it is not yet measurable rather than a fabricated `0` —
   * see `routers/risk.py`'s `GET /guard-status` docstring.
   *
   * @returns {Promise<{consecutive_losses: number|null, consecutive_loss_limit: number, capital_utilization_pct: number|null, capital_utilization_limit_pct: number}>}
   */
  getGuardStatus: () => get('/api/risk/guard-status'),

  /**
   * F2: the user's portfolio-level limits, one set across every running bot.
   * `{available: false, limits: null}` until the backing table is provisioned.
   * @returns {Promise<{available: boolean, limits: {max_total_exposure_usd: number|null, max_daily_loss_usd: number|null, max_asset_concentration_pct: number|null}|null}>}
   */
  getPortfolioLimits: () => get('/api/risk/portfolio-limits'),

  /**
   * F2: replace the whole set. A `null` field clears that limit.
   * @param {{max_total_exposure_usd: number|null, max_daily_loss_usd: number|null, max_asset_concentration_pct: number|null}} limits
   */
  updatePortfolioLimits: (limits) => put('/api/risk/portfolio-limits', limits),

  /**
   * F2: the book the limits are judged on, paper and live separately.
   * @returns {Promise<{limits: Object, paper: Object, live: Object}>}
   */
  getPortfolio: () => get('/api/risk/portfolio'),

  /**
   * Activate kill switch
   * @param {Object} [params]
   * @param {string} [params.reason]
   * @returns {Promise<{status: string, kill_switch_active: boolean, message: string}>}
   */
  killSwitch: (params = {}) => post('/api/risk/kill-switch', params),

  /**
   * Deactivate emergency kill switch and resume operations
   * @returns {Promise<{status: string, kill_switch_active: boolean, message: string}>}
   */
  recoverKillSwitch: () => post('/api/risk/kill-switch/recover'),

  /**
   * Get audit history of risk violations
   * @param {Object} [params]
   * @param {number} [params.limit=50]
   * @returns {Promise<Array>}
   */
  getViolations: (params = {}) => {
    const limit = params.limit || 50;
    return get(`/api/risk/violations?limit=${limit}`);
  },
};

// Legacy compatibility
export const riskEndpoints = riskApi;

