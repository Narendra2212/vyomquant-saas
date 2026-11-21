"""MC-03 -- plan checkout creates the Razorpay order in the buyer's currency.

Owner decision 2026-11-21: multi-currency payments are enabled on the Razorpay account, with
fixed USD/EUR/GBP prices and twelve chargeable currencies. Before this, every order was created
in INR whatever the buyer read, so a US buyer looking at "$6" was charged rupees.
"""
from __future__ import annotations

import sys
import types
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

from backend_app.core.dependencies import get_current_user, get_request_supabase
from backend_app.main import app

USER = "33333333-3333-4333-8333-333333333333"


@pytest.fixture
def razorpay_orders(monkeypatch):
    created = {"orders": [], "links": []}

    class _Client:
        def __init__(self, auth):
            self.order = MagicMock()
            self.order.create.side_effect = lambda payload: (
                created["orders"].append(payload) or {"id": "order_mc03"})
            self.payment_link = MagicMock()
            self.payment_link.create.side_effect = lambda payload: (
                created["links"].append(payload) or {"short_url": "https://rzp.io/x"})

    fake = types.ModuleType("razorpay")
    fake.Client = _Client
    monkeypatch.setitem(sys.modules, "razorpay", fake)
    # Placeholder values in the LIVE key format the production guard requires; never real.
    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_live_placeholderPLACEHOLDER")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "placeholder_secret_value")

    profile = MagicMock()
    profile.data = [{"available_discounts": 0}]
    sb = MagicMock()
    sb.table.return_value.select.return_value.eq.return_value.execute.return_value = profile
    app.dependency_overrides[get_current_user] = lambda: {
        "id": USER, "email": "mc03@example.invalid", "role": "authenticated"}
    app.dependency_overrides[get_request_supabase] = lambda: sb
    try:
        yield created
    finally:
        app.dependency_overrides.clear()


def _checkout(currency, tier="starter", interval="month"):
    return TestClient(app, raise_server_exceptions=False).post(
        "/api/billing/checkout",
        json={"tier": tier, "currency": currency, "interval": interval},
    )


@pytest.mark.parametrize("currency,amount", [
    ("INR", 49900), ("USD", 600), ("EUR", 600), ("GBP", 500),
])
def test_a_published_currency_is_ordered_at_its_fixed_price(razorpay_orders, currency, amount):
    resp = _checkout(currency)
    assert resp.status_code == 200, resp.text
    order = razorpay_orders["orders"][0]
    assert (order["currency"], order["amount"]) == (currency, amount)
    # The webhook trusts the ORDER's notes for the denomination (SEC-02 / MC-04).
    assert order["notes"]["currency"] == currency
    assert razorpay_orders["links"][0]["currency"] == currency
    assert resp.json()["currency"] == currency


def test_an_annual_eur_checkout_is_ten_months(razorpay_orders):
    resp = _checkout("EUR", interval="year")
    assert resp.status_code == 200, resp.text
    assert razorpay_orders["orders"][0]["amount"] == 6000


def test_an_enabled_unpublished_currency_is_charged_in_itself(razorpay_orders):
    resp = _checkout("AUD")
    assert resp.status_code == 200, resp.text
    order = razorpay_orders["orders"][0]
    assert order["currency"] == "AUD" and order["amount"] > 0
    assert order["notes"]["price_source"] == "fx"


def test_a_currency_razorpay_cannot_charge_is_charged_the_usd_price(razorpay_orders):
    resp = _checkout("JPY")
    assert resp.status_code == 200, resp.text
    order = razorpay_orders["orders"][0]
    assert (order["currency"], order["amount"]) == ("USD", 600)
