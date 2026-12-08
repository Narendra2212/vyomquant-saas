# -*- coding: utf-8 -*-
"""RISK-01: the order-quantity cap a ``size_pct`` builder block applies on paper / live.

Kept in its own module, importing only the standard library's ``decimal`` and ``math``, so
the paper package can use it without importing ``dag_engine`` (``tests/test_paper_no_random.py``
pins the paper package's first-party imports). ``dag_engine`` re-exports both names.
"""

from __future__ import annotations

import logging
import math
from decimal import ROUND_DOWN, Decimal
from typing import Any, Mapping, Optional

logger = logging.getLogger(__name__)


def usable_fraction(value: Any) -> Optional[float]:
    """``value`` as a positive finite float, or ``None`` for "use the configured number"."""
    if value is None or isinstance(value, bool) or type(value).__name__ == "bool_":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number) or number <= 0:
        return None
    return number


def cap_quantity_by_dynamic_size(
    quantity: Any, dynamic_risk: Any, *, equity: Any, price: Any
) -> Any:
    """A ``size_pct`` block can only SHRINK an order.

    ``quantity`` is what the action's own sizing rule produced (base units). When
    ``dynamic_risk`` carries a usable ``size_pct`` and equity and price are known, the order
    is capped at ``equity * size_pct / price``; otherwise ``quantity`` is returned untouched.
    The cap never raises a quantity and never invents one: ``None`` stays ``None``.
    """
    if quantity is None or not isinstance(dynamic_risk, Mapping):
        return quantity
    fraction = usable_fraction(dynamic_risk.get("size_pct"))
    eq = usable_fraction(equity)
    px = usable_fraction(price)
    if fraction is None or eq is None or px is None:
        return quantity
    try:
        current = Decimal(str(quantity))
    except Exception:  # noqa: BLE001 - an unreadable quantity is left to the caller's checks
        return quantity
    cap = (Decimal(str(eq)) * Decimal(str(fraction)) / Decimal(str(px))).quantize(
        Decimal("0.00000001"), rounding=ROUND_DOWN
    )
    if cap <= 0:
        return None
    if current <= cap:
        return quantity
    logger.info(
        "RISK-01: size_pct=%s caps the order at %s (rule produced %s)", fraction, cap, current
    )
    return float(cap) if isinstance(quantity, float) else cap
