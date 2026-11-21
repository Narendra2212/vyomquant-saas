"""TF-500-01 -- an unsupported candle timeframe is the caller's error (422), not a 500."""
from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from backend_app.core.dependencies import get_current_user
from backend_app.main import app
from backend_app.routers import market


@pytest.fixture
def client():
    engine = AsyncMock()
    engine.fetch_historical_ohlcv.return_value = [[1, 1, 1, 1, 1, 1]]
    app.dependency_overrides[get_current_user] = lambda: {"id": "u", "role": "authenticated"}
    app.dependency_overrides[market.get_vault] = lambda: None
    with patch.object(market, "_get_data_engine", AsyncMock(return_value=engine)):
        yield TestClient(app, raise_server_exceptions=False), engine
    app.dependency_overrides.clear()


@pytest.mark.parametrize("path", ["/api/market/candles/BTCUSDT/7x", "/api/market/data/BTCUSDT/7x",
                                  "/api/market/candles/BTCUSDT/7m"])
def test_an_unsupported_timeframe_is_refused_before_the_exchange(client, path):
    http, engine = client
    resp = http.get(path)
    assert resp.status_code == 422, resp.text
    assert "INVALID_TIMEFRAME" in resp.text
    engine.fetch_historical_ohlcv.assert_not_awaited()


@pytest.mark.parametrize("tf", ["1m", "5m", "1h", "4h", "1d"])
def test_a_supported_timeframe_still_answers(client, tf):
    http, engine = client
    assert http.get(f"/api/market/candles/BTCUSDT/{tf}").status_code == 200
