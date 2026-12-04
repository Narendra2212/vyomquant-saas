/**
 * AdminPayouts — the operator's view of creator and referral payouts (PAY-AUTO-01).
 *
 * Mounted at `/admin/payouts` behind `AdminGuard`; every route it calls is admin-only
 * server-side as well (`get_admin_user`), so this page is never the control.
 *
 *   queue     `GET  /api/payouts/admin/queue?status=open|all`
 *   decide    `POST /api/payouts/admin/{kind}/{id}/decision`  approved | held | clear
 *   settings  `GET|PUT /api/payouts/admin/settings`
 *
 * The automatic-payout switch can only be turned on once the RazorpayX rail is configured
 * on the server; the server answers 409 otherwise and this page shows why. Approve is for
 * payouts above the manual-approval threshold; Hold stops one payout being sent until cleared.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Alert } from '../components/ds/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Tag2 } from '../components/common/primitives';
import { token } from '../design/tokens';
import { formatMinor, formatRate } from '../components/payouts/PayoutDetailsPanel';

const body = { color: token.content.secondary, fontSize: token.text.body };
const cell = { padding: '6px 8px', borderTop: `1px solid ${token.line.default}`, textAlign: 'left', verticalAlign: 'top' };
const input = {
  background: token.surface.inset,
  color: token.content.primary,
  border: `1px solid ${token.line.default}`,
  borderRadius: 6,
  padding: '4px 6px',
  fontSize: token.text.body,
  width: 120,
};
const fmt = (v) => (v == null ? '—' : String(v).replace('T', ' ').slice(0, 16));
const errorText = (err, fallback) =>
  err?.response?.data?.detail || err?.data?.detail || err?.detail || err?.message || fallback;

const statusOf = (p) => {
  if (p.dispatch?.status === 'queued' || p.dispatch?.status === 'sent') return ['Sending', 'accent'];
  if (p.payout_status === 'completed') return ['Paid', 'profit'];
  if (p.payout_status === 'rejected') return ['Returned', 'loss'];
  if (p.decision === 'held') return ['Held', 'warning'];
  if (!p.automatic) return ['Manual', 'accent'];
  if (!p.beneficiary) return ['No payout details', 'warning'];
  return ['Waiting', 'accent'];
};

export default function AdminPayouts() {
  const [filter, setFilter] = useState('open');
  const [queue, setQueue] = useState({ status: 'loading', items: [], error: null });
  const [settings, setSettings] = useState({ status: 'loading', data: null, error: null });
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);

  const loadQueue = useCallback(async () => {
    setQueue((prev) => ({ ...prev, status: 'loading' }));
    try {
      const res = await api.payouts.admin.getQueue(filter);
      setQueue({ status: 'ready', items: res?.payouts ?? [], error: null });
    } catch (err) {
      setQueue({ status: 'error', items: [], error: errorText(err, 'The payout queue could not be read.') });
    }
  }, [filter]);

  const loadSettings = useCallback(async () => {
    try {
      const data = await api.payouts.admin.getSettings();
      setSettings({ status: 'ready', data, error: null });
      setDraft({
        hold_days: data?.hold_days ?? 14,
        min_payout_inr: data?.min_payout_inr ?? 100,
        manual_approval_above_inr: data?.manual_approval_above_inr ?? 10000,
      });
    } catch (err) {
      setSettings({ status: 'error', data: null, error: errorText(err, 'Payout settings could not be read.') });
    }
  }, []);

  useEffect(() => { loadQueue(); }, [loadQueue]);
  useEffect(() => { loadSettings(); }, [loadSettings]);

  const saveSettings = async (patch, label) => {
    setBusy(label);
    setNotice(null);
    try {
      const data = await api.payouts.admin.saveSettings(patch);
      setSettings({ status: 'ready', data, error: null });
      setNotice({ kind: 'ok', text: 'Payout settings saved.' });
    } catch (err) {
      setNotice({ kind: 'error', text: errorText(err, 'Payout settings could not be saved.') });
    } finally {
      setBusy(null);
    }
  };

  const decide = async (p, decision) => {
    setBusy(`${p.kind}-${p.id}-${decision}`);
    setNotice(null);
    try {
      await api.payouts.admin.decide(p.kind, p.id, decision);
      await loadQueue();
    } catch (err) {
      setNotice({ kind: 'error', text: errorText(err, 'The decision could not be saved.') });
    } finally {
      setBusy(null);
    }
  };

  const s = settings.data;

  return (
    <div style={{ background: token.surface.canvas, minHeight: '100vh', padding: 24, color: token.content.primary }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <h1 style={{ fontSize: token.text.section, fontWeight: 800, margin: 0 }}>Payouts</h1>
        <Link to="/app/dashboard" style={{ color: token.content.muted, fontSize: token.text.body }}>Back to the app</Link>
      </div>

      {notice && (
        <div data-testid="admin-payout-notice" style={{ marginBottom: 12 }}>
          <Alert
            severity={notice.kind === 'error' ? 'error' : 'info'}
            title={notice.text}
            onDismiss={() => setNotice(null)}
            dismissLabel="Dismiss this message"
          />
        </div>
      )}

      <Card className="p-3" style={{ marginBottom: 12 }}>
        <div style={{ fontWeight: 700, marginBottom: 6 }}>Automatic payouts</div>
        {settings.status === 'loading' && <div style={body}>Loading…</div>}
        {settings.status === 'error' && <Alert severity="error" title={settings.error} />}
        {settings.status === 'ready' && s && (
          <div style={{ display: 'grid', gap: 8 }} data-testid="payout-settings">
            <div style={body}>
              Status: <Tag2 c={s.auto_enabled ? 'profit' : 'accent'}>{s.auto_enabled ? 'ON' : 'OFF'}</Tag2>{' '}
              RazorpayX:{' '}
              <Tag2 c={s.rail_configured ? 'profit' : 'warning'}>
                {s.rail_configured ? (s.rail_test_mode ? 'configured (test mode)' : 'configured (live)') : 'not configured'}
              </Tag2>
              {s.last_referral_sweep_at && <> · last referral sweep {fmt(s.last_referral_sweep_at)}</>}
            </div>
            {!s.rail_configured && (
              <div style={body}>
                Automatic payouts cannot be switched on until RazorpayX keys, account number and webhook
                secret are set on the API server and RAZORPAYX_PAYOUTS_ENABLED is true.
              </div>
            )}
            <div>
              <Button
                variant={s.auto_enabled ? 'danger' : 'primary'}
                size="sm"
                disabled={busy !== null || (!s.auto_enabled && !s.rail_configured)}
                onClick={() => saveSettings({ auto_enabled: !s.auto_enabled }, 'toggle')}
              >
                {s.auto_enabled ? 'Switch automatic payouts off' : 'Switch automatic payouts on'}
              </Button>
            </div>
            {draft && (
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
                <label style={body}>Hold (days)<br />
                  <input style={input} type="number" min={0} max={180} value={draft.hold_days}
                    onChange={(e) => setDraft({ ...draft, hold_days: e.target.value })} aria-label="Hold days" />
                </label>
                <label style={body}>Minimum payout (₹)<br />
                  <input style={input} type="number" min={1} value={draft.min_payout_inr}
                    onChange={(e) => setDraft({ ...draft, min_payout_inr: e.target.value })} aria-label="Minimum payout" />
                </label>
                <label style={body}>Needs approval above (₹)<br />
                  <input style={input} type="number" min={0} value={draft.manual_approval_above_inr}
                    onChange={(e) => setDraft({ ...draft, manual_approval_above_inr: e.target.value })} aria-label="Approval threshold" />
                </label>
                <Button variant="outline" size="sm" disabled={busy !== null}
                  onClick={() => saveSettings({
                    hold_days: Number(draft.hold_days),
                    min_payout_inr: Number(draft.min_payout_inr),
                    manual_approval_above_inr: Number(draft.manual_approval_above_inr),
                  }, 'limits')}>
                  Save limits
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>

      <div role="tablist" aria-label="Payout filter" style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        {[['open', 'Open'], ['all', 'All']].map(([value, text]) => (
          <Button key={value} role="tab" aria-selected={filter === value}
            variant={filter === value ? 'primary' : 'outline'} size="xs" onClick={() => setFilter(value)}>
            {text}
          </Button>
        ))}
      </div>

      <Card className="p-3">
        {queue.status === 'loading' && <div style={body}>Loading…</div>}
        {queue.status === 'error' && (
          <Alert severity="error" title={queue.error}>
            <Button variant="outline" size="xs" onClick={loadQueue}>Retry</Button>
          </Alert>
        )}
        {queue.status === 'ready' && queue.items.length === 0 && <div style={body}>No payouts to show.</div>}
        {queue.status === 'ready' && queue.items.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table data-testid="admin-payout-queue" style={{ width: '100%', borderCollapse: 'collapse', fontSize: token.text.body }}>
              <thead>
                <tr style={{ color: token.content.muted }}>
                  <th style={cell}>Created</th><th style={cell}>Type</th><th style={cell}>User</th>
                  <th style={cell}>Amount</th><th style={cell}>Destination</th><th style={cell}>Status</th>
                  <th style={cell}>Bank reference</th><th style={cell}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {queue.items.map((p) => {
                  const [text, colour] = statusOf(p);
                  const open = p.payout_status === 'pending' && !(p.dispatch && ['queued', 'sent'].includes(p.dispatch.status));
                  const key = `${p.kind}-${p.id}`;
                  return (
                    <tr key={key} data-testid={`payout-row-${p.id}`}>
                      <td style={cell}>{fmt(p.created_at)}</td>
                      <td style={cell}>{p.kind === 'creator' ? 'Creator' : 'Referral'}</td>
                      <td style={cell} title={p.user_id}>{String(p.user_id).slice(0, 8)}…</td>
                      <td style={cell}>
                        {formatMinor(p.amount_minor, p.currency)}
                        {p.dispatch && p.dispatch.status !== 'failed' && p.dispatch.currency && p.dispatch.currency !== p.currency && (
                          <div style={{ color: token.content.muted }}>
                            Sent {formatMinor(p.dispatch.amount_minor, p.dispatch.currency)}
                            {p.dispatch.fx_rate ? ` at ${formatRate(p.dispatch.fx_rate)} per ${p.currency}` : ''}
                          </div>
                        )}
                      </td>
                      <td style={cell}>{p.beneficiary?.destination ?? '—'}</td>
                      <td style={cell}>
                        <Tag2 c={colour}>{text}</Tag2>
                        {p.decision === 'approved' && <> <Tag2 c="profit">Approved</Tag2></>}
                        {p.dispatch?.failure_reason && <div style={{ color: token.content.muted }}>{p.dispatch.failure_reason}</div>}
                      </td>
                      <td style={cell}>{p.dispatch?.utr || '—'}</td>
                      <td style={cell}>
                        {open && p.automatic && (
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {p.decision !== 'approved' && (
                              <Button size="xs" variant="primary" disabled={busy !== null} onClick={() => decide(p, 'approved')}>Approve</Button>
                            )}
                            {p.decision !== 'held' && (
                              <Button size="xs" variant="danger" disabled={busy !== null} onClick={() => decide(p, 'held')}>Hold</Button>
                            )}
                            {p.decision && (
                              <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => decide(p, 'clear')}>Clear</Button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
