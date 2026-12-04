"""core/payout_crypto.py — encrypt bank account numbers and PANs at rest (PAY-AUTO-01).

Same key material and cipher as the exchange-key vault (backend/api_key_vault.py):
MultiFernet over MASTER_ENCRYPTION_KEYS (comma-separated; the first key encrypts,
all keys decrypt, so rotation works the same way). Plaintext is returned only to
the payout dispatcher, in memory, for the single RazorpayX call that needs it, and
must never be logged or returned to a browser.
"""

from __future__ import annotations

import os
import re
from functools import lru_cache

from cryptography.fernet import Fernet, InvalidToken, MultiFernet


class PayoutCryptoUnavailable(RuntimeError):
    pass


@lru_cache(maxsize=1)
def _cipher() -> MultiFernet:
    raw = os.environ.get("MASTER_ENCRYPTION_KEYS") or ""
    keys = [k.strip() for k in raw.split(",") if k.strip()]
    if not keys:
        raise PayoutCryptoUnavailable("MASTER_ENCRYPTION_KEYS is not configured")
    return MultiFernet([Fernet(k.encode()) for k in keys])


def encrypt(plaintext: str) -> str:
    if not plaintext:
        raise ValueError("nothing to encrypt")
    return _cipher().encrypt(plaintext.encode()).decode()


def decrypt(ciphertext: str) -> str:
    try:
        return _cipher().decrypt(ciphertext.encode()).decode()
    except InvalidToken as exc:
        raise PayoutCryptoUnavailable("stored payout detail could not be decrypted") from exc


def reset_cache() -> None:
    _cipher.cache_clear()


def last4(value: str) -> str:
    return re.sub(r"\s", "", value or "")[-4:]
