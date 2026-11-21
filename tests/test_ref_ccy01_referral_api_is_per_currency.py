"""REF-CCY-01 -- the referral API reports and pays out per currency (no FX, no summing).

Before: the wallet endpoint read one row's *_usd columns, the history endpoints called
`float(c["payment_amount_usd"])` -- which is NULL for an INR commission, so the first INR
commission would have turned both history endpoints into a 500 -- and a payout could only
be requested in USD.
"""
from __future__ import annotations

import pytest

pytest.importorskip("fastapi")

from backend_app.routers import referral as ref  # noqa: E402



def test_each_wallet_row_is_its_own_balance_and_nothing_is_summed():
    balances = ref._wallet_balances([
        {"currency": "INR", "pending_balance": 0, "approved_balance": "99.80",
         "paid_balance": 0, "lifetime_earnings": "99.80"},
        {"currency": "USD", "approved_balance": "2.40", "lifetime_earnings": "2.40",
         "pending_balance": 0, "paid_balance": 0},
    ])
    assert balances == [
        {"currency": "INR", "pending": 0.0, "approved": 99.8, "paid": 0.0, "lifetime": 99.8},
        {"currency": "USD", "pending": 0.0, "approved": 2.4, "paid": 0.0, "lifetime": 2.4},
    ]
    # The legacy scalars are the USD wallet only -- never 99.80 + 2.40.
    assert ref._usd_scalars(balances)["approved_earnings"] == 2.4


def test_a_pre_081_usd_row_is_read_from_its_usd_columns():
    balances = ref._wallet_balances([{"approved_balance_usd": "12.50"}])
    assert balances[0]["currency"] == "USD" and balances[0]["approved"] == 12.5


def test_an_inr_commission_record_does_not_crash_and_is_not_labelled_usd():
    rec = ref._commission_record({
        "id": "c1", "referred_id": "u2", "payment_id": "pay_1", "subscription_tier": "starter",
        "currency": "INR", "payment_amount": "499.00", "commission_amount": "99.80",
        "payment_amount_usd": None, "commission_amount_usd": None,
        "status": "approved", "created_at": "2026-11-21T00:00:00Z",
    })
    assert (rec.currency, rec.payment_amount, rec.commission_amount) == ("INR", 499.0, 99.8)
    assert rec.payment_amount_usd is None and rec.commission_amount_usd is None


def test_a_usd_payout_record_keeps_its_amount_usd():
    rec = ref._payout_record({
        "id": "p1", "currency": "USD", "amount": "25.00", "amount_usd": "25.00",
        "status": "pending", "created_at": "2026-11-21T00:00:00Z", "payout_method": "upi",
    })
    assert (rec.currency, rec.amount, rec.amount_usd) == ("USD", 25.0, 25.0)


# ── the payout endpoint ────────────────────────────────────────────────────────────

from tests.test_referral_payout_debit_is_compensated_on_insert_failure import (  # noqa: E402
    USER_ID, harness)  # noqa: F401  (fixture)
# The harness installs its dependency overrides on the app object ITS module imported. Post
# to that same object: a test elsewhere (test_cors_configuration) reloads backend_app.main,
# after which a fresh `from backend_app.main import app` is a different app with no overrides.
from tests.test_referral_payout_debit_is_compensated_on_insert_failure import (  # noqa: E402
    app as _harness_app)


def _post(body):
    from fastapi.testclient import TestClient

    return TestClient(_harness_app, raise_server_exceptions=False).post(
        "/api/referral/payouts", json=body)


def test_an_inr_payout_draws_on_the_inr_wallet(harness):
    resp = _post({"amount": 600, "currency": "inr", "payment_method": "upi",
                  "payment_details": {"vpa": "x@upi"}})
    assert resp.status_code == 200, resp.text
    name, params = harness["rpc_calls"][0]
    assert name == "create_referral_payout_request_ccy"
    assert (params["p_currency"], params["p_amount"]) == ("INR", "600.0")
    assert resp.json()["currency"] == "INR" and resp.json()["amount_usd"] is None


def test_the_minimum_payout_is_per_currency(harness):
    resp = _post({"amount": 400, "currency": "INR", "payment_method": "upi",
                  "payment_details": {"vpa": "x@upi"}})
    assert resp.status_code == 400 and "500 INR" in resp.text
    assert harness["rpc_calls"] == []


def test_amount_usd_cannot_be_spent_from_a_non_usd_wallet(harness):
    resp = _post({"amount_usd": 600, "currency": "INR", "payment_method": "upi",
                  "payment_details": {"vpa": "x@upi"}})
    assert resp.status_code == 400
    assert harness["rpc_calls"] == []


def test_a_request_with_no_amount_is_refused(harness):
    resp = _post({"currency": "USD", "payment_method": "upi", "payment_details": {}})
    assert resp.status_code == 400
    assert harness["rpc_calls"] == []
