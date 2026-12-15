/**
 * ═══════════════════════════════════════════════════════════════════════════
 * UNIFIED API LAYER - Single Source of Truth
 * ═══════════════════════════════════════════════════════════════════════════
 * 
 * Consolidates api.js and endpoints.js into one clean architecture.
 * 
 * Usage:
 *   import { api } from './api';
 *   const data = await api.strategies.backtest(payload);
 * 
 * Or import specific modules:
 *   import { strategiesApi } from './api/modules/strategies';
 * 
 * ═══════════════════════════════════════════════════════════════════════════
 */

// Re-export HTTP client for direct access
export { get, post, put, del, publicGet, getMetrics, logout, isAuthenticated, getToken } from '../apiClient';

// Export all API modules
export { assetsApi } from './modules/assets';
export { authApi } from './modules/auth';
export { dataQualityApi } from './modules/dataQuality';
export { exchangeApi } from './modules/exchange';
export { marketApi } from './modules/market';
export { ordersApi } from './modules/orders';
export { strategiesApi } from './modules/strategies';
export { riskApi } from './modules/risk';
export { trackRecordsApi } from './modules/trackRecords';
export { billingApi } from './modules/billing';
export { userApi } from './modules/user';
export { referralApi } from './modules/referral';
export { dashboardApi } from './modules/dashboard';
export { healthApi } from './modules/health';
export { supportApi } from './modules/support';
export { paperApi } from './modules/paper';
export { libraryApi } from './modules/library';
export { notificationsApi } from './modules/notifications';
export { legalApi } from './modules/legal';
export { securityApi } from './modules/security';
export { payoutsApi } from './modules/payouts';
export { customIndicatorsApi } from './modules/customIndicators';
export { tradingviewApi } from './modules/tradingview';
export { copyTradingApi } from './modules/copyTrading';
export { strategyTemplatesApi } from './modules/strategyTemplates';

// Import all modules for consolidated export
import { assetsApi } from './modules/assets';
import { authApi } from './modules/auth';
import { dataQualityApi } from './modules/dataQuality';
import { exchangeApi } from './modules/exchange';
import { marketApi } from './modules/market';
import { ordersApi } from './modules/orders';
import { strategiesApi } from './modules/strategies';
import { riskApi } from './modules/risk';
import { billingApi } from './modules/billing';
import { userApi } from './modules/user';
import { referralApi } from './modules/referral';
import { dashboardApi } from './modules/dashboard';
import { healthApi } from './modules/health';
import { supportApi } from './modules/support';
import { paperApi } from './modules/paper';
import { libraryApi } from './modules/library';
import { notificationsApi } from './modules/notifications';
import { legalApi } from './modules/legal';
import { securityApi } from './modules/security';
import { payoutsApi } from './modules/payouts';
import { customIndicatorsApi } from './modules/customIndicators';
import { tradingviewApi } from './modules/tradingview';
import { copyTradingApi } from './modules/copyTrading';
import { strategyTemplatesApi } from './modules/strategyTemplates';
import { trackRecordsApi } from './modules/trackRecords';

/**
 * Consolidated API object - single entry point for all API calls
 */
export const api = {
  assets: assetsApi,
  auth: authApi,
  // Task 7.11: the builder's feed strip. Read-only, uncached, one saved strategy at a time.
  dataQuality: dataQualityApi,
  exchange: exchangeApi,
  market: marketApi,
  orders: ordersApi,
  strategies: strategiesApi,
  paper: paperApi,
  library: libraryApi,
  risk: riskApi,
  billing: billingApi,
  user: userApi,
  referral: referralApi,
  dashboard: dashboardApi,
  health: healthApi,
  support: supportApi,
  notifications: notificationsApi,
  // LEGAL-01: records which version of the Terms/Privacy/Risk/Refund documents
  // a user accepted. The signup checkbox used to be React state that was never
  // sent anywhere, so the platform could not answer that for any account.
  legal: legalApi,
  // SEC-23: lost-2FA-device recovery via backup codes.
  security: securityApi,
  // PAY-AUTO-01: payout details (bank/UPI/PAN), payout history, admin payout controls.
  payouts: payoutsApi,
  // CI-01: saved groups of builder blocks (custom indicators).
  customIndicators: customIndicatorsApi,
  // F4: TradingView alerts as a strategy's signal source.
  tradingview: tradingviewApi,
  // F5: copy trading from marketplace strategies (behind COPY_TRADING_ENABLED).
  copyTrading: copyTradingApi,
  // F1: starter strategy templates (read-only; saved through `strategies.create`).
  strategyTemplates: strategyTemplatesApi,
  // F3: verified track records and the leaderboard.
  trackRecords: trackRecordsApi,
};

/**
 * Legacy compatibility export - maintains backward compatibility
 * @deprecated Use 'api' or specific module imports instead
 */
const endpoints = api;
export { endpoints };
export default api;
