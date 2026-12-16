---
name: vyomquant-trading-safety-ux
description: Safety rules for any VyomQuant interface that can move real money or misrepresent execution state. Use when touching live trading, paper trading, order placement, strategy deploy/pause/resume/stop, exchange connection, API credentials, MFA, risk limits, or any confirmation dialog, toast or success message in algo22-terminal. Covers making live vs paper vs backtest unmistakable via token.env and TradingEnvironmentBadge, idempotency and duplicate-submission prevention, honest pending and rejected states, never showing success before the backend confirms, never fabricating financial data, and never weakening existing backend safeguards during a visual redesign. Read this before editing any page under live-trading, paper-trading, exchange or risk.
license: Proprietary — VyomQuant / Aerora Dynamics Private Limited
metadata:
  author: VyomQuant frontend team
  version: 1.0.0
  applies_to: algo22-terminal/src
---

# VyomQuant Trading Safety UX

This skill governs the interfaces where a UI mistake costs the user money.

**Standing rule: a visual redesign may never weaken a safeguard.** If improving
a layout would remove a confirmation step, drop a warning, loosen validation,
widen an exchange API permission, or bypass an idempotency key — stop and raise it.
Aesthetics never outrank financial correctness.

## 1. The three environments must never be confusable

| Environment | Token | Consequence |
| --- | --- | --- |
| **Live** | `token.env.live` | Real money. Real exchange. Irreversible. |
| **Paper** | `token.env.paper` | Simulated balances and fills. |
| **Backtest** | `token.env.backtest` | Historical replay. No order ever sent. |

Rules:

1. Render environment through **`ds/TradingEnvironmentBadge`** (with
   `environmentBadge` / `ENVIRONMENT_BADGE_VARIANTS`). Never a bare coloured dot,
   never colour alone — it must carry a readable word.
2. The environment must be visible **without scrolling** on every page that can
   act on an order or a strategy.
3. Do not reuse `token.status.live` for environment. `status.live` means "running";
   `env.live` means "this spends real money". Mixing them is a safety defect.
4. A simulated figure must never be presented in the same visual register as a
   real one without its environment label adjacent.
5. When a page can show both (a strategy with a paper and a live deployment),
   label **both** sides. Never let one inherit the other's styling by proximity.

## 2. Confirmation for consequential actions

Consequential: placing or cancelling an order, deploying a strategy to live,
pausing or stopping a live strategy, disconnecting an exchange, rotating or
deleting API credentials, changing a risk limit, cancelling a subscription.

Use **`ds/ConfirmDialog`** with the appropriate `CONFIRM_INTENTS`. The dialog must
restate the specific facts, not a generic warning:

- Which strategy, by name
- Which exchange and account
- Which trading pair
- Which environment — **live/paper, stated explicitly**
- The size or notional, if an order
- What cannot be undone

A confirmation that says "Are you sure?" and nothing else is not a safeguard.
State the consequence in the user's terms.

`ConfirmDialog` and `Drawer` coordinate through `ds/overlayRegistry` to enforce
the single-overlay rule. Do not open a second overlay over a confirmation, and do
not bypass the registry with bespoke modal markup.

## 3. Duplicate submission prevention

`src/apiClient.js` issues **per-intent** `Idempotency-Key` headers (finding FE-05):
two identical submissions with no caller-supplied key get **different** keys,
because they are two deliberate intents, not one retried intent. A caller-supplied
key is honoured and never overwritten. `GET` never receives one.

Frontend obligations:

1. Disable the submit control while a request is in flight. `ds/CommandButton`
   handles pending state and renders `Spinner`; use it rather than a raw button.
2. **Never rely on disabling alone.** Guard the handler too — a double `Enter`
   keypress can fire before React re-renders.
3. Do not generate a new idempotency key on a **retry** of the same intent. A
   retry must reuse the original key, or the user pays twice.
4. Rapid clicking must not produce two orders. Test it: see
   `vyomquant-visual-qa` and the `interrupt-ui` skill.

## 4. Execution state must be honest

Model the real lifecycle. Never collapse it.

```
submitted → accepted by backend → sent to exchange → acknowledged
          → filled / partially filled / rejected / cancelled / expired
```

| Rule | Why |
| --- | --- |
| **Never show success before the backend confirms.** | An optimistic "Order placed" that later failed tells the user they have a position they do not have. |
| **Never show a toast on click.** | Show it on response. Use `hooks/useNotificationStream`, the single backend-event toast transport, which is ref-counted so a second mount cannot double a toast. |
| **Pending is a real state.** | Render it as pending, with an elapsed indicator. Do not render pending as either success or failure. |
| **Partial fills are not fills.** | Show filled quantity against requested quantity. |
| **Rejections must name the reason.** | Use `design/errorCopy.js` and `design/apiErrors.js`. "Something went wrong" is unacceptable when an exchange returned a reason. |
| **Unknown is not zero.** | If the outcome is genuinely unknown, say so with `NOT_AVAILABLE` and surface a way to re-check. |

`design/notificationPolicy.js` is **default-closed**: every frame passes through
it and nothing is shown unless the policy allows it. Do not add a notification
path that bypasses the policy.

## 5. Never fabricate financial data

Absolutely prohibited, including in placeholders, skeletons, empty states, demo
modes, screenshots and marketing pages:

- Invented P&L, balances, equity, win rates, Sharpe ratios or drawdowns
- Example numbers styled to look like live account data
- Backtest or simulated results presented as realised trading results
- A metric the backend does not actually provide

If a metric cannot be sourced, **do not render the tile.** An honest gap beats a
plausible fiction. Use `NOT_AVAILABLE` for a known-missing value and `EmptyState`
for a surface with no data at all.

Backtest and paper results must carry their assumptions where shown: fees,
slippage, period, starting capital. Simulated performance without its assumptions
is misleading even when every number is arithmetically correct.

## 6. Credentials, permissions and MFA

- **Never** persist an exchange API secret in `localStorage`, `sessionStorage`,
  Redux, a URL, a log line or an error message.
- Mask credentials by default; reveal only on explicit user action.
- Show the **permissions** a key carries (read / trade / withdraw) and warn
  clearly when a key has withdrawal rights, which VyomQuant does not need.
- Connection testing must report the real result from the backend. Never render a
  green "Connected" state that was not measured. `ds/ExchangeStatus` exposes
  `isMeasuredLatency` precisely so an unmeasured latency is not drawn as a real one.
- **MFA belongs inside the flow that requires it.** If connecting an exchange
  needs MFA, present it as a step or modal within that flow. Do not send the user
  to an unrelated profile page to finish connecting an exchange.
- Session expiry must be recoverable: explain what happened and return the user to
  where they were. `safeReturnPath` in `App.jsx` honours only same-app `/app/...`
  paths, so it can never become an open redirect. Preserve that constraint.

## 7. Risk presentation

- `ds/RiskIndicator` (`deriveRiskLevel`, `RISK_LEVELS`, `DEFAULT_RISK_THRESHOLDS`)
  owns risk level derivation. Do not restate thresholds in a page.
- Show exposure against the configured limit, not just an absolute number.
- A breached limit needs `token.status.error`; an approaching limit needs
  `token.status.warning`. Never render a breach as neutral.
- Loss values use `token.status.loss`; never render a negative P&L in a neutral
  colour, and never drop the sign.

## 8. Stale and disconnected data

Detail in `vyomquant-live-interface-engineering`. The safety-critical part:

- Data whose freshness cannot be established must be **marked stale**, not drawn
  as current.
- If the WebSocket is down, say so where the affected numbers are, not only in a
  corner of the shell.
- **Never allow an order action against data known to be stale** without an
  explicit warning in the confirmation.

## 9. What must not change during a redesign

Treat as read-only unless the user explicitly asks otherwise:

- Authentication and the PKCE flow in `src/supabase.js` (`flowType: 'pkce'`) —
  it is the fix for a login-CSRF finding. Do not reintroduce hash-token adoption.
- `AuthGuard`, `GuestGuard`, `AdminGuard` and `getEffectiveToken`'s expiry discard
- Idempotency behaviour in `apiClient.js`
- Any financial calculation, fee model or rounding rule
- Exchange API permission scopes
- Risk limit enforcement
- Billing amounts, plans, cycles and payment integration
- Database contracts and backend API shapes

If the backend does not support something, **say so plainly.** Do not build a
frontend that pretends it works.

## 10. Checklist

- [ ] Environment (live/paper/backtest) unmistakable and visible without scrolling
- [ ] Consequential actions confirm with specific, named consequences
- [ ] Submit controls disabled **and** handler-guarded while pending
- [ ] Retries reuse the original idempotency key
- [ ] No success state shown before backend confirmation
- [ ] Pending, partial, rejected and expired each render distinctly
- [ ] Rejection reasons surfaced from real error copy
- [ ] No fabricated financial value anywhere, including placeholders
- [ ] Simulated results carry their assumptions
- [ ] No secret in storage, URL or log; permissions shown; MFA inside its own flow
- [ ] Stale data marked stale; order actions on stale data warned
- [ ] No safeguard removed to make the layout nicer
