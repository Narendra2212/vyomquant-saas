/**
 * Payouts API module (PAY-AUTO-01).
 *
 * Where a creator's or referrer's money is sent (bank account or UPI ID, plus PAN),
 * their payout history, and the admin controls for automatic payouts.
 *
 *   GET  /api/payouts/beneficiary                         masked payout details
 *   PUT  /api/payouts/beneficiary                         save payout details
 *   GET  /api/payouts/history                             creator + referral payouts
 *   GET  /api/payouts/admin/queue?status=open|all         admin only
 *   POST /api/payouts/admin/{kind}/{id}/decision          admin only
 *   GET  /api/payouts/admin/settings                      admin only
 *   PUT  /api/payouts/admin/settings                      admin only
 *
 * The server never returns a full account number or PAN, only the last four characters.
 * Admin authorisation is `get_admin_user` server-side, never a client flag.
 */
import { get, post, put } from '../../apiClient';

const NO_CACHE = { cache: false };

export const payoutsApi = {
  getBeneficiary: () => get('/api/payouts/beneficiary', NO_CACHE),
  saveBeneficiary: (details) => put('/api/payouts/beneficiary', details),
  getHistory: (limit = 50) => get(`/api/payouts/history?limit=${encodeURIComponent(limit)}`, NO_CACHE),
  admin: {
    getQueue: (status = 'open') =>
      get(`/api/payouts/admin/queue?status=${encodeURIComponent(status)}`, NO_CACHE),
    decide: (kind, payoutId, decision, note) =>
      post(
        `/api/payouts/admin/${encodeURIComponent(kind)}/${encodeURIComponent(payoutId)}/decision`,
        note ? { decision, note } : { decision },
      ),
    getSettings: () => get('/api/payouts/admin/settings', NO_CACHE),
    saveSettings: (patch) => put('/api/payouts/admin/settings', patch),
  },
};

export default payoutsApi;
