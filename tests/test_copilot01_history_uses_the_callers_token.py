"""COPILOT-01 (was logged as P3 COPILOT-404-01) -- Copilot reads and writes as the caller.

Every Copilot route called ``create_request_supabase_async(user)`` with the whole user DICT,
whose ``str()`` became the bearer token. PostgREST rejected every statement: in production no
session or message was ever saved (0 rows), the history list silently answered ``[]``, and
reading any session's messages was a 500. The routes now pass the caller's access token.
"""
from __future__ import annotations

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from backend_app.core.dependencies import get_current_user
from backend_app.main import app
from backend_app.routers import copilot

USER = {"id": "88888888-8888-4888-8888-888888888888", "access_token": "jwt-of-the-caller",
        "role": "authenticated"}


class _Res:
    def __init__(self, data):
        self.data = data


class _Q:
    def __init__(self, rows):
        self.rows = rows

    def __getattr__(self, _name):
        return lambda *a, **k: self

    def execute(self):
        return _Res(self.rows)


class _SB:
    def __init__(self, rows_by_table):
        self.rows_by_table = rows_by_table

    def table(self, name):
        return _Q(self.rows_by_table.get(name, []))


@pytest.fixture
def seen():
    tokens = []
    rows = {}

    async def _factory(token):
        tokens.append(token)
        return _SB(rows)

    app.dependency_overrides[get_current_user] = lambda: USER
    with patch.object(copilot, "create_request_supabase_async", _factory):
        yield tokens, rows
    app.dependency_overrides.clear()


def _client():
    return TestClient(app, raise_server_exceptions=False)


def test_the_session_list_is_read_with_the_callers_token(seen):
    tokens, rows = seen
    rows["copilot_sessions"] = [{"id": "s1", "title": "t", "created_at": "2026-11-21T00:00:00Z",
                                 "updated_at": "2026-11-21T00:00:00Z"}]
    resp = _client().get("/api/v1/copilot/sessions")
    assert resp.status_code == 200 and resp.json()[0]["id"] == "s1"
    assert tokens == ["jwt-of-the-caller"]


def test_an_unknown_session_is_a_404_not_a_500(seen):
    tokens, _rows = seen
    resp = _client().get("/api/v1/copilot/sessions/00000000-0000-4000-8000-000000000000/messages")
    assert resp.status_code == 404
    assert tokens == ["jwt-of-the-caller"]


def test_no_route_passes_the_user_dict_as_the_token():
    import inspect as _inspect
    src = _inspect.getsource(copilot)
    assert "create_request_supabase_async(user)" not in src
