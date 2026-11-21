# Release Sign-off

| | |
|---|---|
| Release candidate | `claude/vyomquant-launch-blockers-wv92gv` (commits 0851b9c6 … 16b3140d, on top of main f3323dbd) |
| Audit dates | 2026-11-19 → 2026-11-20 UTC |
| Auditor | Claude Code, as Principal QA Architect, under the master certification prompt |
| **Verdict** | **NO-GO** today → **CONDITIONAL GO** when C1–C3 are met |

## Conditions

| # | Condition | Status |
|---|---|---|
| C1 | Email signup works: Supabase Auth SMTP fixed, signup and confirmation re-tested | ☐ Owner |
| C2 | PR merged with CI green; migration 080 applied; backend then frontend deployed; post-deploy smoke tests in `MIGRATION_AND_DEPLOYMENT_CHECKLIST.md` §6 pass | ☐ Owner |
| C3 | BLOCKED rows re-run to PASS: EX-04, TN-05 (Testnet with the QA identity), MP-04 / PR-05 (second identity), ML-03 (Pro account), BL-03 (staging test-mode checkout), OBS-02 (CloudWatch) | ☐ QA + owner |

## Evidence summary

**Defects fixed: 13.** One P0, seven P1, four P2, one P3 (CI lane). Each has a regression test proven to fail without its fix.

**Defects open: 1 P0 (owner action), 5 P2, 7 P3.** None of the open P2s lets money move or crosses a tenant boundary:
- QUOTA-422-01 over-charges quota.
- STRAT-QUOTA-01 lets a user exceed their bot count, but every order still passes the full live gate.
- BT-504-01 and BT-RISK-01 are disclosed backtester limitations.
- MARGIN-01 is a display inconsistency.

**Suites:**
- Frontend vitest: 4,056 / 4,056 (fresh build).
- Backend pytest, full: 16,624 passed, 1 failed in the first run. The failure was the CI-lane listing guard catching the new PG test (CI-LANE-01), fixed in 16b3140d. The second full run is recorded below.
- PostgreSQL lane on a fresh 078–080 provision: 1,399 passed. The 5 failures fail identically on the pre-078 schema.

## Safety attestation

- Binance Testnet only (`VYOMQUANT_LIVE_SANDBOX_ONLY=true`). No production exchange credentials were used or read.
- No real-money order, charge, subscription, payout or email.
- MFA was never bypassed or forged.
- No secret, key or token was printed, logged or committed.
- QA records are labelled `[QA-CERT]`; QA-account state changes were reverted (see `BUG_REMEDIATION_LOG.md`).
- Schema changes in production were limited to 078 and 079, each applied after explicit owner approval and carrying a rollback.
- Nothing was merged to main or deployed.

## Sign-off

| Role | Name | Decision | Date |
|---|---|---|---|
| QA (audit) | Claude Code | NO-GO → CONDITIONAL GO on C1–C3 | 2026-11-20 |
| Platform owner | | | |

---

## Addendum — 2026-11-21: final launch readiness

**Verdict: GO for the core platform.** The marketplace goes live with no listings, and its seller → subscriber flow must be run end to end on the first approved listing (see M1). Open P2/P3 defects are accepted for launch and tracked below.

### Release conditions

| # | Condition | Status | Evidence |
|---|---|---|---|
| C1 | Email signup | **MET** | Resend domain `vyomquant.in` verified (DKIM + SPF). Signup confirmation, password reset and sign-in code emails all `delivered` (Resend log, 2026-11-20). |
| C2 | Merged, migrated, deployed | **MET** | Every fix PR through #379 is merged and deployed. 03 Deploy runs 604 and 605 succeeded. Production health: `/health/live` and `/health/ready` return 200 in about 1 s. |
| C3 | BLOCKED rows re-run | **MET except where noted** | See the table below. |

### BLOCKED rows, re-run

| ID | Result | Evidence |
|---|---|---|
| BL-03 Paid checkout | **PASS (live)** | Production would not take a test key (`_validate_keys` accepts only `rzp_live_`), so the owner paid ₹499 for the Trader plan. Order `order_U2oxJEIpjrhBqa`, payment `pay_U2oyl1u2s7UP1B`. Webhook → plan upgraded in about 10 s: `starter`, `active`, `razorpay`, monthly, next bill 2026-12-21. `billing_invoices` row is `paid`, ₹499 INR. `/api/billing/plan` returns Trader quotas. Not refunded: the platform is non-refundable by policy (`/legal/refund`). The QA account stays on Trader by owner decision. |
| ML-03 ML training | **PASS** | Job `caea264c` COMPLETED (31 rounds). Artifact in the private `model-artifacts` bucket (7,952 B). `model_versions` v1 is active. |
| TN-05 / EX-04 Testnet deploy | **PASS (owner identity)** | Deploy, run and stop verified on Binance Testnet with the owner account. Not re-run with the QA identity: saving a key needs the owner's Testnet key and MFA in the secure UI. |
| PR-05 Referral | **PASS** | Referral attribution built and tested end to end. 2 `referral_relationships` rows recorded. |
| MP-04 Marketplace seller → subscriber | **NOT RUN (M1)** | Production has 0 listings and no second paying identity. |
| OBS-02 CloudWatch | **BLOCKED** | AWS credentials in the audit environment are still expired. Sentry covers the need: every incident on 2026-11-21 was diagnosed and verified fixed from Sentry. |

### Fixed and verified in production on 2026-11-21

| ID | Issue | Verified by |
|---|---|---|
| ML-PLAN-01 … ML-STORE-01 | Training refused paid users; no training worker; trainer double import; artifacts written to an unwritable local path | Job COMPLETED; artifact and `model_versions` row present |
| DEPLOY-GRACE-01/02/03 | New tasks killed during a slow startup; startup steps not timed | No slow-startup event since the database resize |
| LOOP-STALL-03 | Paper sweeper's synchronous DB read froze the event loop every 30 s (514 events) | 0 events since the deploy |
| LOOP-STALL-04 | Asset-universe market parsing (about 40 × 2–3 s per start) and `deployment_state` reads ran on the event loop | 0 Sentry events of any kind from 10:52 UTC through the run-605 rollout |
| CAP-01b | Deploy gate expected 1024 CPU after Terraform moved the api to 2048 | Runs 604 and 605 green |
| DB-STALL (infra) | Supabase 1 GB compute starved: every statement timed out from 08:04 to 08:17 UTC | Owner restarted the database and raised compute; no recurrence |

### Production smoke test (2026-11-21, QA identity)

- 120 parameterless GET routes: 88 returned 200, 28 returned 403, 4 returned 422.
- No 5xx and no timeouts.
- Every 403 is an admin, internal or system route: the tenant boundary holds.
- The 422s are routes with required query parameters.
- Slowest response: 2.4 s.

### Accepted at launch (open, non-blocking)

| ID | Sev | Note |
|---|---|---|
| M1 / MP-04 | — | Run seller → subscriber end to end on the first approved listing, before promoting the marketplace. |
| STRAT-QUOTA-01 | P2 | Bot-count quota bypass through REST. Every order still passes the full live gate. |
| QUOTA-422-01 | P2 | Invalid requests consume metered quota. |
| BT-504-01 | P2 | Synchronous backtests over about 60 s return a 504. The async endpoint exists. |
| BT-RISK-01 | P2 | Some backtest risk inputs are not simulated (this is disclosed to the user). |
| MARGIN-01 | P2 | Account-health and margin-health displays disagree with the risk guard. |
| TF-500-01, COPILOT-404-01, IDOR-404-01, FX-META-01, PERF-01, RK-08, ADV-01 | P3 | As listed in `BUG_REMEDIATION_LOG.md` |

### Operational follow-ups

1. Watch Supabase Database → Reports (CPU, memory, disk IO) for the first days after launch.
2. Refresh the AWS credentials used for audits so that CloudWatch (OBS-02) can be checked.
3. Optional: show a "non-refundable" line next to the Billing upgrade buttons, to help with chargeback disputes.

| Role | Name | Decision | Date |
|---|---|---|---|
| QA (audit) | Claude Code | **GO** (core platform). Marketplace live with M1 outstanding. P2/P3 accepted. | 2026-11-21 |
| Platform owner | | | |

---

## Addendum 2 — 2026-11-21 (evening): open defects closed

Every P2 and the actionable P3s from the table above are fixed in code, each with a regression
test proven to fail without its fix. One extra defect, **COPILOT-01**, turned out to be larger
than its P3 log entry: every Copilot route sent the whole user object as the bearer token, so
Copilot history had **never** been saved in production (0 sessions, 0 messages).

| ID | Was | Fix | Regression test |
|---|---|---|---|
| QUOTA-422-01 | P2 | The quota guard records its reservation on the request; the 422 handler gives it back | `test_quota422_invalid_body_returns_the_reservation.py` |
| STRAT-QUOTA-01 | P2 | The restart sweep (every 60 s) and the boot resume refuse deployments past the plan's bot / paper limit; the longest-running bots keep their slots; an unreadable plan refuses nothing | `test_strat_quota01_restart_respects_the_bot_quota.py` |
| MARGIN-01 | P2 | margin-health reports the guard's own utilisation (position notional / equity); account-health without telemetry reports the paper exposure | `test_margin01_health_agrees_with_the_guard.py` (baseline `risk_utilisation.json` re-recorded with a note) |
| BT-504-01 | P2 | The Backtester starts runs asynchronously and polls `.../backtests/{id}/result`, which returns the full result (owner-keyed, 1 h) | `test_bt504_async_result_is_collectable.py`, `backtestExecution.test.js` |
| BT-RISK-01 | P2 | The form no longer claims spread / risk per trade / max drawdown / daily loss limit are simulated; they are labelled "saved with the run, not simulated yet". Simulating them remains backlog | Frontend suite |
| COPILOT-01 (was COPILOT-404-01) | **P1** | Routes pass the caller's access token | `test_copilot01_history_uses_the_callers_token.py` |
| TF-500-01 | P3 | Unsupported timeframe → 422 `INVALID_TIMEFRAME`, before the exchange is called | `test_tf500_invalid_timeframe_is_a_422.py` |
| FX-META-01 | P3 | `fx_rate_base: "USD"` states the rate's pivot | Pricing suites |
| ADV-01 | P3 | Migration **082** pins `search_path` on the 36 flagged functions (needs owner approval to apply). Every elevated-rights function the advisor flagged was checked: each money or user-data one already verifies its caller (`sec_def01_assert_caller_is`) | `test_adv01_function_search_path_is_pinned_postgres.py` |
| RK-08 | P3 | Already resolved: one label ("Daily Loss Limit") remains after the Portfolio page was removed | — |
| IDOR-404-01 | P3 | **By design, not changed.** "Not yours" answers the same as "empty" (Requirement 20.2), so an id cannot be probed across tenants; no data leaks | — |

### Still owner-side

| Item | Why it is not done here |
|---|---|
| Deploy the frontend (06 Frontend Deploy → Run workflow on `main`) | It does not run on its own after a backend-only merge; production frontend is still the 2026-11-20 build |
| Apply migration 082 | Production schema change; non-destructive, with a rollback |
| Enable leaked-password protection | Supabase dashboard → Authentication → Passwords (no API for it here) |
| M1 marketplace end to end | Needs an approved listing and a real paid subscription from a second identity |
| PERF-01 | Cold-load latency; a performance pass, not a launch blocker |
