"""MC-04 -- a Razorpay capture is recorded in the SERVER-CREATED ORDER's currency.

Owner decision 2026-11-21: multi-currency payments are enabled on the Razorpay account, so
checkout creates orders in the buyer's currency (MC-03). Before this, the webhook converted
every amount as INR and refused to file anything else, so a EUR purchase would have granted
the plan but filed no invoice and no referral commission.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend_app.routers import billing as b

USER = "11111111-1111-4111-8111-111111111111"


class _Table:
    def __init__(self, log, name):
        self._log, self._name = log, name

    def insert(self, payload):
        self._log.setdefault(self._name, []).append(payload)
        return self

    def execute(self):
        return MagicMock(data=[])


class _SB:
    def __init__(self, log):
        self._log = log

    def table(self, name):
        return _Table(self._log, name)


def _run(currency, amount_minor, monkeypatch, order_currency=None):
    order_currency = order_currency or currency
    order = {"id": "order_mc", "amount": amount_minor, "currency": order_currency,
             "notes": {"user_id": USER, "item": "starter", "currency": order_currency}}
    payment = {"id": "pay_mc", "order_id": "order_mc", "amount": amount_minor,
               "currency": currency, "notes": {"user_id": USER, "item": "starter"}}
    monkeypatch.setenv("RAZORPAY_WEBHOOK_SECRET", "whsec_test_secret_value")
    body = json.dumps({"event": "payment.captured", "event_id": f"evt_{currency}",
                       "payload": {"payment": {"entity": payment}}}).encode()

    class Req:
        headers = {}
        client = None

        async def body(self):
            return body

    redis = AsyncMock()
    redis.get.return_value = None
    redis.set.return_value = True
    log: dict = {}
    accrue = AsyncMock()
    notify = AsyncMock()

    async def fake_order(_oid):
        return order

    sig = hmac.new(b"whsec_test_secret_value", body, hashlib.sha256).hexdigest()
    with patch.object(b, "_validate_webhook_ip"), patch.object(b, "_validate_keys"), \
         patch.object(b, "_validate_webhook_signature"), \
         patch("backend_app.core.cache.redis_manager.redis_manager", redis), \
         patch.object(b, "redis_manager", redis, create=True), \
         patch.object(b, "_fetch_razorpay_order", fake_order), \
         patch.object(b, "_process_razorpay_entitlement", AsyncMock()), \
         patch.object(b, "_background_sb", lambda: _SB(log), create=True), \
         patch.object(b, "_record_referral_obligation", accrue), \
         patch("backend_app.core.notification_dispatcher.dispatch_user_notification", notify):
        try:
            asyncio.run(b.razorpay_webhook(AsyncMock(), Req(), x_razorpay_signature=sig))
        except Exception:  # unrelated post-processing in this harness
            pass
    return log.get("billing_invoices", []), accrue, notify


@pytest.mark.parametrize("currency,minor,major", [
    ("EUR", 600, "6.00"), ("GBP", 500, "5.00"), ("AED", 2204, "22.04"), ("INR", 49900, "499.00"),
])
def test_the_invoice_is_filed_in_the_orders_currency(currency, minor, major, monkeypatch):
    invoices, _accrue, _notify = _run(currency, minor, monkeypatch)
    assert len(invoices) == 1, invoices
    row = invoices[0]
    assert row["currency"] == currency
    assert Decimal(row["amount"]) == Decimal(major)
    # The per-currency columns are set only when they describe the charge.
    assert (row["amount_inr"] is not None) == (currency == "INR")
    if currency == "INR":
        assert Decimal(row["amount_inr"]) == Decimal(major)


def test_a_usd_invoice_fills_amount_usd(monkeypatch):
    invoices, _a, _n = _run("USD", 600, monkeypatch)
    assert Decimal(invoices[0]["amount_usd"]) == Decimal("6.00")
    assert invoices[0]["amount_inr"] is None


def test_the_referral_commission_accrues_in_the_orders_currency(monkeypatch):
    _inv, accrue, _n = _run("EUR", 600, monkeypatch)
    accrue.assert_awaited_once()
    kwargs = accrue.await_args.kwargs
    assert kwargs["currency"] == "EUR"
    assert kwargs["amount"] == Decimal("6.00")
    assert kwargs["reason_code"] == "PAYMENT_CAPTURED"


def test_the_notification_states_the_charge_in_its_currency(monkeypatch):
    _inv, _a, notify = _run("GBP", 500, monkeypatch)
    assert "5.00 GBP" in notify.await_args.kwargs["message"]
    assert "₹" not in notify.await_args.kwargs["message"]
