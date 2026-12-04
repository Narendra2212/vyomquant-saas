"""core/razorpayx_client.py — minimal RazorpayX Payouts client (PAY-AUTO-01).

Only the four calls automated payouts need: create a contact, create a fund account
(bank account or UPI), create a payout, fetch a payout. Plus webhook signature
verification.

CONFIGURATION (all from the environment; never logged):
    RAZORPAYX_KEY_ID          API key id   (rzp_test_... in test mode, rzp_live_... live)
    RAZORPAYX_KEY_SECRET      API key secret
    RAZORPAYX_ACCOUNT_NUMBER  the RazorpayX business account number money is paid from
    RAZORPAYX_WEBHOOK_SECRET  secret configured on the RazorpayX webhook
    RAZORPAYX_PAYOUTS_ENABLED must be exactly "true" for any money to move

`is_configured()` is False unless all of the above are present and the enable flag is
"true". The dispatcher additionally requires payout_settings.auto_enabled, so sending
money needs two independent switches: one in the deployment, one in the admin UI.

IDEMPOTENCY: every create-payout call sends `X-Payout-Idempotency: <dispatch id>`.
RazorpayX returns the ORIGINAL payout for a repeated key instead of creating a new
one, so a retry after a timeout can never pay twice.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import re
from dataclasses import dataclass
from typing import Any, Dict, Optional

import httpx

logger = logging.getLogger("RazorpayX")

API_BASE = "https://api.razorpay.com/v1"
TIMEOUT_SECONDS = 30.0

#: Terminal provider statuses and what they mean for us.
SUCCESS_STATUSES = frozenset({"processed"})
FAILURE_STATUSES = frozenset({"reversed", "rejected", "cancelled", "failed"})

#: IMPS is instant but capped at ₹5,00,000 per transfer; above that NEFT is used.
IMPS_LIMIT_PAISE = 5_00_000 * 100
#: UPI's per-transfer cap.
UPI_LIMIT_PAISE = 1_00_000 * 100


class RazorpayXError(Exception):
    """A definite rejection by RazorpayX (4xx). Retrying the same request will not help."""

    def __init__(self, message: str, status_code: int = 0, code: str = ""):
        super().__init__(message)
        self.status_code = status_code
        self.code = code


class RazorpayXUnavailable(Exception):
    """Timeout, connection error or 5xx: the outcome is UNKNOWN. Retry with the same
    idempotency key."""


@dataclass(frozen=True)
class RazorpayXConfig:
    key_id: str
    key_secret: str
    account_number: str
    webhook_secret: str


def _env(name: str) -> str:
    return (os.environ.get(name) or "").strip()


def load_config() -> Optional[RazorpayXConfig]:
    if _env("RAZORPAYX_PAYOUTS_ENABLED").lower() != "true":
        return None
    cfg = RazorpayXConfig(
        key_id=_env("RAZORPAYX_KEY_ID"),
        key_secret=_env("RAZORPAYX_KEY_SECRET"),
        account_number=_env("RAZORPAYX_ACCOUNT_NUMBER"),
        webhook_secret=_env("RAZORPAYX_WEBHOOK_SECRET"),
    )
    if not all((cfg.key_id, cfg.key_secret, cfg.account_number, cfg.webhook_secret)):
        return None
    return cfg


def is_configured() -> bool:
    return load_config() is not None


def is_test_mode() -> bool:
    return _env("RAZORPAYX_KEY_ID").startswith("rzp_test_")


def verify_webhook_signature(raw_body: bytes, signature: Optional[str],
                             secret: Optional[str] = None) -> bool:
    """Constant-time check of RazorpayX's `X-Razorpay-Signature` (hex HMAC-SHA256 of
    the raw body with the webhook secret). False when no secret is configured."""
    secret = secret if secret is not None else _env("RAZORPAYX_WEBHOOK_SECRET")
    if not secret or not signature:
        return False
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature.strip())


_NARRATION_RE = re.compile(r"[^A-Za-z0-9 ]")


def _narration(text: str) -> str:
    """RazorpayX narration: max 30 chars, letters, digits and spaces only."""
    return _NARRATION_RE.sub(" ", text)[:30].strip() or "VyomQuant payout"


def choose_mode(method: str, amount_paise: int) -> str:
    if method == "vpa":
        return "UPI"
    return "IMPS" if amount_paise <= IMPS_LIMIT_PAISE else "NEFT"


class RazorpayXClient:
    def __init__(self, config: RazorpayXConfig, transport: Optional[httpx.AsyncBaseTransport] = None):
        self._cfg = config
        self._transport = transport

    async def _request(self, method: str, path: str, *, json: Optional[dict] = None,
                       headers: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
        try:
            async with httpx.AsyncClient(
                base_url=API_BASE, timeout=TIMEOUT_SECONDS,
                auth=(self._cfg.key_id, self._cfg.key_secret),
                transport=self._transport,
            ) as client:
                resp = await client.request(method, path, json=json, headers=headers)
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise RazorpayXUnavailable(f"{method} {path}: {type(exc).__name__}") from exc

        if resp.status_code >= 500:
            raise RazorpayXUnavailable(f"{method} {path}: HTTP {resp.status_code}")
        try:
            body = resp.json()
        except ValueError:
            body = {}
        if resp.status_code >= 400:
            err = (body or {}).get("error") or {}
            raise RazorpayXError(
                str(err.get("description") or f"HTTP {resp.status_code}")[:300],
                status_code=resp.status_code, code=str(err.get("code") or ""),
            )
        return body

    async def create_contact(self, *, name: str, reference_id: str) -> str:
        body = await self._request("POST", "/contacts", json={
            "name": name[:50], "type": "vendor", "reference_id": reference_id[:40],
        })
        return body["id"]

    async def create_fund_account(self, *, contact_id: str, method: str, name: str,
                                  account_number: Optional[str] = None,
                                  ifsc: Optional[str] = None,
                                  vpa: Optional[str] = None) -> str:
        if method == "bank_account":
            payload = {"contact_id": contact_id, "account_type": "bank_account",
                       "bank_account": {"name": name[:120], "ifsc": ifsc,
                                        "account_number": account_number}}
        elif method == "vpa":
            payload = {"contact_id": contact_id, "account_type": "vpa",
                       "vpa": {"address": vpa}}
        else:
            raise ValueError(f"unknown payout method {method!r}")
        body = await self._request("POST", "/fund_accounts", json=payload)
        return body["id"]

    async def create_payout(self, *, idempotency_key: str, fund_account_id: str,
                            amount_paise: int, mode: str, reference_id: str,
                            narration: str) -> Dict[str, Any]:
        return await self._request(
            "POST", "/payouts",
            headers={"X-Payout-Idempotency": idempotency_key},
            json={
                "account_number": self._cfg.account_number,
                "fund_account_id": fund_account_id,
                "amount": int(amount_paise),
                "currency": "INR",
                "mode": mode,
                "purpose": "payout",
                "queue_if_low_balance": True,
                "reference_id": reference_id[:40],
                "narration": _narration(narration),
            },
        )

    async def fetch_payout(self, provider_payout_id: str) -> Dict[str, Any]:
        return await self._request("GET", f"/payouts/{provider_payout_id}")
