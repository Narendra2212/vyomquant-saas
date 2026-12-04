/**
 * PayoutDetailsPanel — where a creator's or referrer's earnings are sent (PAY-AUTO-01).
 *
 *   read   `GET /api/payouts/beneficiary`  (masked: last four digits only)
 *   save   `PUT /api/payouts/beneficiary`
 *   list   `GET /api/payouts/history`
 *
 * The full account number and PAN are typed here once and sent to the server, which
 * stores them encrypted. They are never read back: the form shows the last four
 * characters and asks for the whole number again to change it. Changing the details
 * pauses automatic payouts for 48 hours, so a hijacked session cannot redirect money
 * straight away; the panel says so before and after saving.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import { Alert } from '../ds/Alert';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { token } from '../../design/tokens';

const label = { color: token.content.secondary, fontSize: token.text.body, fontWeight: 600 };
const muted = { color: token.content.muted, fontSize: token.text.body };
const input = {
  background: token.surface.inset,
  color: token.content.primary,
  border: `1px solid ${token.line.default}`,
  borderRadius: 6,
  padding: '6px 8px',
  fontSize: token.text.body,
  width: '100%',
};
const cell = { padding: '6px 8px', borderTop: `1px solid ${token.line.default}`, textAlign: 'left' };

export const STATUS_TEXT = {
  scheduled: 'Scheduled',
  sending: 'Sending',
  paid: 'Paid',
  returned_to_balance: 'Returned to balance',
};

const KIND_TEXT = { creator: 'Marketplace earnings', referral: 'Referral commission' };

export const formatMinor = (minor, currency) => {
  const value = Number(minor ?? 0) / 100;
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: currency || 'INR' }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency || ''}`.trim();
  }
};

export const formatRate = (rate) =>
  `₹${Number(rate).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

const fmtDate = (v) => (v ? String(v).replace('T', ' ').slice(0, 16) : '—');

const errorText = (err, fallback) =>
  err?.response?.data?.detail || err?.data?.detail || err?.detail || err?.message || fallback;

const EMPTY_FORM = { method: 'bank_account', account_holder_name: '', account_number: '', ifsc: '', vpa: '', pan: '' };

export default function PayoutDetailsPanel() {
  const [saved, setSaved] = useState({ status: 'loading', data: null, error: null });
  const [history, setHistory] = useState({ status: 'loading', items: [], error: null });
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    try {
      const data = await api.payouts.getBeneficiary();
      setSaved({ status: 'ready', data, error: null });
      if (!data?.configured) setEditing(true);
    } catch (err) {
      setSaved({ status: 'error', data: null, error: errorText(err, 'Your payout details could not be read.') });
    }
    try {
      const res = await api.payouts.getHistory();
      setHistory({ status: 'ready', items: res?.payouts ?? [], error: null });
    } catch (err) {
      setHistory({ status: 'error', items: [], error: errorText(err, 'Your payout history could not be read.') });
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const startEditing = () => {
    const d = saved.data;
    setForm({
      ...EMPTY_FORM,
      method: d?.method || 'bank_account',
      account_holder_name: d?.account_holder_name || '',
      ifsc: d?.bank_ifsc || '',
      vpa: d?.vpa || '',
    });
    setNotice(null);
    setEditing(true);
  };

  const submit = async (e) => {
    e.preventDefault();
    setNotice(null);
    const payload = { method: form.method, account_holder_name: form.account_holder_name.trim() };
    if (form.method === 'bank_account') {
      payload.account_number = form.account_number.replace(/\s/g, '');
      payload.ifsc = form.ifsc.trim().toUpperCase();
    } else {
      payload.vpa = form.vpa.trim();
    }
    if (form.pan.trim()) payload.pan = form.pan.trim().toUpperCase();
    setBusy(true);
    try {
      const data = await api.payouts.saveBeneficiary(payload);
      setSaved({ status: 'ready', data, error: null });
      setEditing(false);
      setForm(EMPTY_FORM);
      setNotice({
        kind: 'info',
        text: 'Payout details saved. For your safety, automatic payouts to new details start after 48 hours.',
      });
    } catch (err) {
      setNotice({ kind: 'error', text: errorText(err, 'Your payout details could not be saved.') });
    } finally {
      setBusy(false);
    }
  };

  const d = saved.data;

  return (
    <Card className="p-4" data-testid="payout-details-panel">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
        <h2 style={{ fontSize: token.text.section, fontWeight: 700, margin: 0 }}>Payout details</h2>
        {d?.configured && !editing && (
          <Button variant="outline" size="xs" onClick={startEditing}>Change</Button>
        )}
      </div>
      <p style={{ ...muted, marginTop: 0 }}>
        Marketplace earnings and referral commissions are paid here automatically each week, after a
        14-day hold. Payouts are sent in Indian rupees: earnings in other currencies are converted at
        the live exchange rate on the day they are sent, and the rate is shown below.
      </p>

      {notice && (
        <div data-testid="payout-notice" style={{ marginBottom: 8 }}>
          <Alert
            severity={notice.kind === 'error' ? 'error' : 'info'}
            title={notice.text}
            onDismiss={() => setNotice(null)}
            dismissLabel="Dismiss this message"
          />
        </div>
      )}

      {saved.status === 'loading' && <div style={muted}>Loading…</div>}
      {saved.status === 'error' && (
        <Alert severity="error" title={saved.error}>
          <Button variant="outline" size="xs" onClick={load}>Retry</Button>
        </Alert>
      )}

      {saved.status === 'ready' && d?.configured && !editing && (
        <dl data-testid="payout-summary" style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 12px', margin: 0 }}>
          <dt style={label}>Paid to</dt>
          <dd style={{ margin: 0 }}>
            {d.method === 'bank_account' ? `Bank account ending ${d.bank_account_last4} (${d.bank_ifsc})` : `UPI ${d.vpa}`}
          </dd>
          <dt style={label}>Account holder</dt>
          <dd style={{ margin: 0 }}>{d.account_holder_name}</dd>
          <dt style={label}>PAN</dt>
          <dd style={{ margin: 0 }}>{d.pan_on_file ? `On file, ending ${d.pan_last4}` : 'Not provided'}</dd>
          {d.eligible_for_payouts_from && new Date(d.eligible_for_payouts_from) > new Date() && (
            <>
              <dt style={label}>Active from</dt>
              <dd style={{ margin: 0 }}>{fmtDate(d.eligible_for_payouts_from)} (48-hour safety pause after a change)</dd>
            </>
          )}
        </dl>
      )}

      {saved.status === 'ready' && editing && (
        <form onSubmit={submit} style={{ display: 'grid', gap: 8 }} data-testid="payout-form">
          <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'flex', gap: 16 }}>
            <legend style={{ ...label, marginBottom: 4 }}>Send my payouts to</legend>
            <label style={muted}>
              <input type="radio" name="payout-method" value="bank_account" checked={form.method === 'bank_account'} onChange={set('method')} />{' '}
              Bank account
            </label>
            <label style={muted}>
              <input type="radio" name="payout-method" value="vpa" checked={form.method === 'vpa'} onChange={set('method')} />{' '}
              UPI ID
            </label>
          </fieldset>

          <label style={label} htmlFor="payout-holder">Account holder name</label>
          <input id="payout-holder" style={input} value={form.account_holder_name} onChange={set('account_holder_name')}
            autoComplete="name" required minLength={3} maxLength={120} />

          {form.method === 'bank_account' ? (
            <>
              <label style={label} htmlFor="payout-account">Account number</label>
              <input id="payout-account" style={input} value={form.account_number} onChange={set('account_number')}
                inputMode="numeric" autoComplete="off" required maxLength={40} />
              <label style={label} htmlFor="payout-ifsc">IFSC</label>
              <input id="payout-ifsc" style={input} value={form.ifsc} onChange={set('ifsc')}
                autoComplete="off" required maxLength={11} placeholder="ABCD0123456" />
            </>
          ) : (
            <>
              <label style={label} htmlFor="payout-vpa">UPI ID</label>
              <input id="payout-vpa" style={input} value={form.vpa} onChange={set('vpa')}
                autoComplete="off" required maxLength={300} placeholder="name@bank" />
            </>
          )}

          <label style={label} htmlFor="payout-pan">PAN (optional, needed for tax deduction at the correct rate)</label>
          <input id="payout-pan" style={input} value={form.pan} onChange={set('pan')}
            autoComplete="off" maxLength={10} placeholder="ABCDE1234F" />

          <p style={{ ...muted, margin: 0 }}>
            Account number and PAN are stored encrypted and shown back only as the last four characters.
            Changing these details pauses automatic payouts for 48 hours.
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button type="submit" variant="primary" size="sm" disabled={busy}>{busy ? 'Saving…' : 'Save payout details'}</Button>
            {d?.configured && (
              <Button type="button" variant="outline" size="sm" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>
            )}
          </div>
        </form>
      )}

      <h3 style={{ fontSize: token.text.body, fontWeight: 700, margin: '16px 0 4px' }}>Payout history</h3>
      {history.status === 'loading' && <div style={muted}>Loading…</div>}
      {history.status === 'error' && <div style={muted}>{history.error}</div>}
      {history.status === 'ready' && history.items.length === 0 && <div style={muted}>No payouts yet.</div>}
      {history.status === 'ready' && history.items.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table data-testid="payout-history" style={{ width: '100%', borderCollapse: 'collapse', fontSize: token.text.body }}>
            <thead>
              <tr style={{ color: token.content.muted }}>
                <th style={cell}>Date</th><th style={cell}>Type</th><th style={cell}>Amount</th>
                <th style={cell}>Status</th><th style={cell}>Bank reference</th>
              </tr>
            </thead>
            <tbody>
              {history.items.map((p) => (
                <tr key={`${p.kind}-${p.id}`}>
                  <td style={cell}>{fmtDate(p.created_at)}</td>
                  <td style={cell}>{KIND_TEXT[p.kind] ?? p.kind}</td>
                  <td style={cell}>
                    {formatMinor(p.amount_minor, p.currency)}
                    {p.sent_amount_minor != null && p.sent_currency && p.sent_currency !== p.currency && (
                      <div style={muted} data-testid={`payout-fx-${p.id}`}>
                        Sent {formatMinor(p.sent_amount_minor, p.sent_currency)}
                        {p.fx_rate ? ` at ${formatRate(p.fx_rate)} per ${p.currency}` : ''}
                      </div>
                    )}
                  </td>
                  <td style={cell}>{STATUS_TEXT[p.status] ?? p.status}</td>
                  <td style={cell}>{p.utr || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
