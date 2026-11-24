"""CERT-01: the connection-schema endpoint may not advertise a certification nobody measured.

THE DEFECT
----------
``core/exchange_connection_schema.py`` hand-wrote ``certification_level`` per venue: ``5`` with
``is_certified=True`` for binance, okx, bybit, coinbase and kraken, and ``4`` for kucoin, whose
``known_limitations`` read "Level 4: Undergoing final live latency certification".

``core/exchange_certification.py`` is the measured registry. It grades all eight venues
``LEVEL_1_MARKET_METADATA_VERIFIED`` and says so in its own header: "No venue has reached LEVEL_2
(requires a real authenticated account call) or LEVEL_3."

Both reached clients. ``GET /api/exchanges/`` resolved the level through the measured registry,
while ``GET /api/exchanges/{id}/connection-schema`` returned the literal — so the same venue was
simultaneously level 1 and level 5 depending on which call the client made, and the optimistic
answer was the one on the screen where credentials are entered.

WHY THIS IS NOT A COSMETIC FIELD
--------------------------------
It is the number a trader uses to decide whether to point real funds at a venue, and the FAQ
sells it as the safeguard: "the real certification level is shown before you route anything". A
venue advertised "production ready" that has never had an authenticated account call placed
against it is the most expensive kind of wrong.

WHAT IS ASSERTED
----------------
That the SERVED value equals the MEASURED value, for every venue with a schema, and that nothing
claims certification below level 5. Asserted against the resolution rather than against the
literals, so adding a venue here with a hopeful number cannot reach a client either.
"""

from __future__ import annotations

import pytest

from backend_app.core.exchange_certification import get_exchange_certification_registry
from backend_app.core.exchange_connection_schema import get_exchange_connection_schema_registry

VENUES = ("binance", "okx", "bybit", "coinbase", "kraken", "kucoin", "gateio", "bitfinex")


def _schemas():
    registry = get_exchange_connection_schema_registry()
    return [(v, registry.get_schema(v)) for v in VENUES]


def _measured(exchange_id: str) -> int:
    caps = get_exchange_certification_registry().get_capabilities(exchange_id)
    return caps.certification_level.value if caps else 0


@pytest.mark.parametrize("exchange_id", VENUES)
def test_served_level_is_the_measured_level(exchange_id: str) -> None:
    definition = get_exchange_connection_schema_registry().get_schema(exchange_id)
    if definition is None:
        pytest.skip(f"{exchange_id} has no connection schema")

    served = definition.to_dict()["certification_level"]
    measured = _measured(exchange_id)

    assert served == measured, (
        f"{exchange_id}: the connection-schema endpoint serves level {served} while the measured "
        f"registry says {measured}. A client entering credentials is reading the wrong number."
    )


@pytest.mark.parametrize("exchange_id", VENUES)
def test_nothing_claims_certification_below_level_five(exchange_id: str) -> None:
    definition = get_exchange_connection_schema_registry().get_schema(exchange_id)
    if definition is None:
        pytest.skip(f"{exchange_id} has no connection schema")

    served = definition.to_dict()
    if served["certification_level"] < 5:
        assert served["is_certified"] is False, (
            f"{exchange_id}: is_certified is True at level {served['certification_level']}. "
            f"Only LEVEL_5_PRODUCTION_READY is certified."
        )


def test_no_venue_is_advertised_production_ready_while_the_registry_says_level_one() -> None:
    """The defect as one assertion, so the regression reads in a single line.

    If a venue genuinely reaches level 5 this test keeps passing — it compares against the
    measured registry, not against the number 1.
    """
    overstated = []
    for exchange_id, definition in _schemas():
        if definition is None:
            continue
        served = definition.to_dict()
        measured = _measured(exchange_id)
        if served["certification_level"] > measured or (served["is_certified"] and measured < 5):
            overstated.append(
                f"{exchange_id} served={served['certification_level']} "
                f"certified={served['is_certified']} measured={measured}"
            )

    assert not overstated, "a venue advertises more certification than was measured: " + "; ".join(
        overstated
    )


def test_an_unreadable_registry_fails_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    """Unknown must not be served as certified.

    The resolution swallows a registry failure so a credential form still renders; what it must
    never do is fall back to the hopeful literal on the dataclass.
    """
    definition = get_exchange_connection_schema_registry().get_schema("binance")
    assert definition is not None

    import backend_app.core.exchange_certification as cert_module

    def _boom():
        raise RuntimeError("registry unavailable")

    monkeypatch.setattr(cert_module, "get_exchange_certification_registry", _boom)

    served = definition.to_dict()
    assert served["certification_level"] == 0
    assert served["is_certified"] is False
