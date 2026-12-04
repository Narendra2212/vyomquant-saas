"""PAY-AUTO-01 -- /api/payouts endpoints against a real PostgreSQL.

Mounts only routers/payouts.py on a bare FastAPI app, with the auth dependencies
overridden and the service client replaced by the PostgREST-shaped psycopg2 adapter
from the dispatcher test. Gated on AERORA_TEST_DATABASE_URL. A SKIP is NOT a pass.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import uuid

import pytest

from tests.test_pay_auto01_dispatcher_postgres import _PgClient, pg_only

_PG_URL = os.environ.get("AERORA_TEST_DATABASE_URL", "")


@pytest.fixture()
def env(monkeypatch):
    import psycopg2
    from cryptography.fernet import Fernet
    from fastapi import FastAPI, HTTPException
    from fastapi.testclient import TestClient

    from backend_app.core import payout_crypto
    from backend_app.core.dependencies import get_admin_user, get_current_user, get_service_supabase
    from backend_app.core.rate_limit import limiter
    from backend_app.routers import payouts

    monkeypatch.setenv("MASTER_ENCRYPTION_KEYS", Fernet.generate_key().decode())
    payout_crypto.reset_cache()
    for k in ("RAZORPAYX_KEY_ID", "RAZORPAYX_KEY_SECRET", "RAZORPAYX_ACCOUNT_NUMBER", "RAZORPAYX_PAYOUTS_ENABLED"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("RAZORPAYX_WEBHOOK_SECRET", "whsec_test")
    limiter.enabled = False

    conn = psycopg2.connect(_PG_URL)
    conn.autocommit = True
    uid = str(uuid.uuid4())
    with conn.cursor() as cur:
        cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s)", (uid, f"pr-{uid[:8]}@example.invalid"))
        cur.execute("INSERT INTO public.profiles (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))

    state = {"admin": False}
    app = FastAPI()
    app.include_router(payouts.router, prefix="/api/payouts")
    app.dependency_overrides[get_current_user] = lambda: {"id": uid}

    def _admin():
        if not state["admin"]:
            raise HTTPException(status_code=403, detail="Admin access required")
        return {"id": uid}

    app.dependency_overrides[get_admin_user] = _admin
    db = _PgClient(conn)
    app.dependency_overrides[get_service_supabase] = lambda: db
    yield TestClient(app), uid, conn, state
    limiter.enabled = True
    payout_crypto.reset_cache()
    conn.close()


@pg_only
def test_save_bank_details_encrypted_and_masked(env):
    client, uid, conn, _ = env
    assert client.get("/api/payouts/beneficiary").json() == {"configured": False}
    r = client.put("/api/payouts/beneficiary", json={
        "method": "bank_account", "account_holder_name": "Asha  Creator",
        "account_number": "1234 5678 9012", "ifsc": "hdfc0001234", "pan": "abcde1234f"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["bank_account_last4"] == "9012" and body["bank_ifsc"] == "HDFC0001234"
    assert body["pan_on_file"] and body["pan_last4"] == "234F"
    assert "123456789012" not in r.text and "ABCDE1234F" not in r.text
    with conn.cursor() as cur:
        cur.execute("SELECT bank_account_number_enc, pan_enc FROM public.payout_beneficiaries WHERE user_id=%s", (uid,))
        enc_acct, enc_pan = cur.fetchone()
    assert "123456789012" not in enc_acct and "ABCDE1234F" not in enc_pan
    from backend_app.core import payout_crypto
    assert payout_crypto.decrypt(enc_acct) == "123456789012"


@pg_only
def test_switching_to_upi_clears_bank_and_restarts_cooldown(env):
    client, uid, conn, _ = env
    client.put("/api/payouts/beneficiary", json={
        "method": "bank_account", "account_holder_name": "Asha Creator",
        "account_number": "123456789", "ifsc": "HDFC0001234"})
    with conn.cursor() as cur:
        cur.execute("UPDATE public.payout_beneficiaries SET razorpayx_fund_account_id='fa_old', "
                    "details_changed_at = now() - interval '10 days' WHERE user_id=%s", (uid,))
    r = client.put("/api/payouts/beneficiary", json={
        "method": "vpa", "account_holder_name": "Asha Creator", "vpa": "asha@okhdfc"})
    assert r.status_code == 200, r.text
    with conn.cursor() as cur:
        cur.execute("SELECT method, bank_account_number_enc, vpa, razorpayx_fund_account_id, "
                    "details_changed_at > now() - interval '1 minute' FROM public.payout_beneficiaries "
                    "WHERE user_id=%s", (uid,))
        assert cur.fetchone() == ("vpa", None, "asha@okhdfc", None, True)


@pytest.mark.parametrize("payload,fragment", [
    ({"method": "bank_account", "account_holder_name": "Asha C", "account_number": "12ab", "ifsc": "HDFC0001234"},
     "Account number"),
    ({"method": "bank_account", "account_holder_name": "Asha C", "account_number": "123456789", "ifsc": "HDFC1234"},
     "IFSC"),
    ({"method": "vpa", "account_holder_name": "Asha C", "vpa": "not-a-vpa"}, "UPI"),
    ({"method": "vpa", "account_holder_name": "Asha C", "vpa": "ab@okaxis", "pan": "12345"}, "PAN"),
])
@pg_only
def test_invalid_details_rejected(env, payload, fragment):
    client, *_ = env
    r = client.put("/api/payouts/beneficiary", json=payload)
    assert r.status_code == 422 and fragment in r.text


@pg_only
def test_admin_endpoints_need_admin_and_rail_for_enabling(env):
    client, _, conn, state = env
    assert client.get("/api/payouts/admin/queue").status_code == 403
    assert client.put("/api/payouts/admin/settings", json={"auto_enabled": True}).status_code == 403
    state["admin"] = True
    s = client.get("/api/payouts/admin/settings").json()
    assert s["rail_configured"] is False
    r = client.put("/api/payouts/admin/settings", json={"auto_enabled": True})
    assert r.status_code == 409
    r = client.put("/api/payouts/admin/settings", json={"hold_days": 21, "min_payout_inr": 250,
                                                         "manual_approval_above_inr": 5000})
    assert r.status_code == 200
    body = r.json()
    assert body["hold_days"] == 21 and body["min_payout_inr"] == 250 and body["manual_approval_above_inr"] == 5000
    client.put("/api/payouts/admin/settings", json={"hold_days": 14, "min_payout_inr": 100,
                                                     "manual_approval_above_inr": 10000})


@pg_only
def test_webhook_requires_valid_signature(env):
    client, *_ = env
    body = json.dumps({"event": "payout.processed", "payload": {"payout": {"entity": {"id": "pout_nope"}}}}).encode()
    assert client.post("/api/payouts/razorpayx/webhook", content=body,
                       headers={"X-Razorpay-Signature": "bad"}).status_code == 400
    sig = hmac.new(b"whsec_test", body, hashlib.sha256).hexdigest()
    r = client.post("/api/payouts/razorpayx/webhook", content=body, headers={"X-Razorpay-Signature": sig})
    assert r.status_code == 200 and r.json()["status"] == "unknown_payout"
