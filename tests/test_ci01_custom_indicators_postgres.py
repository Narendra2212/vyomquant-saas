"""CI-01 -- /api/custom-indicators against a real PostgreSQL, as the `authenticated` role.

Every query the router makes runs under ``SET ROLE authenticated`` with the caller's id in
``request.jwt.claim.sub``, which is how the Supabase client the router uses in production
reaches the database. So these tests exercise migration 086's row level security, not just
the router's own ``user_id`` filters. Gated on AERORA_TEST_DATABASE_URL. A SKIP is NOT a pass.
"""

from __future__ import annotations

import os
import uuid

import pytest

from tests.test_ci01_custom_indicators import rsi_above_70
from tests.test_pay_auto01_dispatcher_postgres import _PgClient, pg_only

_PG_URL = os.environ.get("AERORA_TEST_DATABASE_URL", "")


def _connect_as(user_id: str):
    """A connection that behaves like a Supabase client holding this user's JWT."""
    import psycopg2

    conn = psycopg2.connect(_PG_URL)
    conn.autocommit = True
    with conn.cursor() as cur:
        cur.execute("SET ROLE authenticated")
        cur.execute("SELECT set_config('request.jwt.claim.sub', %s, false)", (user_id,))
    return conn


def _new_user(admin) -> str:
    uid = str(uuid.uuid4())
    with admin.cursor() as cur:
        cur.execute("INSERT INTO auth.users (id, email) VALUES (%s, %s)", (uid, f"ci-{uid[:8]}@example.invalid"))
        cur.execute("INSERT INTO public.profiles (id) VALUES (%s) ON CONFLICT DO NOTHING", (uid,))
    return uid


@pytest.fixture()
def env(monkeypatch):
    import psycopg2
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from backend_app.core import subscription_dependencies
    from backend_app.core.dependencies import get_current_user, get_request_supabase
    from backend_app.core.rate_limit import limiter
    from backend_app.routers import custom_indicators

    async def _free_plan(_user_id, _supabase):
        return subscription_dependencies._free_context()

    # The free plan allows 3 custom indicators; the count itself is the real one.
    monkeypatch.setattr(subscription_dependencies, "get_plan_context", _free_plan)
    monkeypatch.setattr(custom_indicators, "get_plan_context", _free_plan)
    limiter.enabled = False

    admin = psycopg2.connect(_PG_URL)
    admin.autocommit = True
    users = {"alice": _new_user(admin), "bob": _new_user(admin)}
    conns = {name: _connect_as(uid) for name, uid in users.items()}
    current = {"who": "alice"}

    app = FastAPI()
    app.include_router(custom_indicators.router, prefix="/api/custom-indicators")
    app.dependency_overrides[get_current_user] = lambda: {"id": users[current["who"]]}
    app.dependency_overrides[get_request_supabase] = lambda: _PgClient(conns[current["who"]])

    def as_user(name):
        current["who"] = name

    yield TestClient(app), users, admin, as_user
    limiter.enabled = True
    for conn in conns.values():
        conn.close()
    with admin.cursor() as cur:
        cur.execute("DELETE FROM auth.users WHERE id = ANY(%s::uuid[])", (list(users.values()),))
    admin.close()


def _create(client, name="RSI above 70", definition=None):
    return client.post("/api/custom-indicators", json={
        "name": name, "description": "overbought", "definition": definition or rsi_above_70()})


@pg_only
def test_create_list_update_delete(env):
    client, users, admin, _ = env
    r = _create(client, name="  RSI   above 70 ")
    assert r.status_code == 201, r.text
    created = r.json()
    assert created["name"] == "RSI above 70"
    assert created["node_count"] == 3 and created["version"] == 1
    assert created["definition"]["inputs"][0]["port"] == "series"

    listed = client.get("/api/custom-indicators").json()
    assert [i["id"] for i in listed["items"]] == [created["id"]]
    assert listed["usage"] == {"used": 1, "limit": 3, "unlimited": False, "plan": "free"}

    r = client.put(f"/api/custom-indicators/{created['id']}", json={"name": "RSI hot"})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "RSI hot" and r.json()["version"] == 2

    r = client.delete(f"/api/custom-indicators/{created['id']}")
    assert r.status_code == 200 and r.json()["deleted"] is True
    assert client.get("/api/custom-indicators").json()["items"] == []


@pg_only
def test_invalid_definition_is_refused_and_not_stored(env):
    client, users, admin, _ = env
    bad = {"nodes": [{"id": "x", "block_id": "action_buy_market", "category": "ACTION"}], "edges": []}
    r = _create(client, definition=bad)
    assert r.status_code == 422
    assert r.json()["detail"]["error"] == "CUSTOM_INDICATOR_INVALID"
    assert r.json()["detail"]["issues"][0]["code"] == "BLOCK_NOT_ALLOWED"
    with admin.cursor() as cur:
        cur.execute("SELECT count(*) FROM public.custom_indicators WHERE user_id = %s", (users["alice"],))
        assert cur.fetchone()[0] == 0


@pg_only
def test_plan_quota_is_enforced(env):
    client, *_ = env
    for i in range(3):
        assert _create(client, name=f"Indicator {i}").status_code == 201
    r = _create(client, name="One too many")
    assert r.status_code == 403, r.text
    assert "CUSTOM_INDICATOR_LIMIT_REACHED" in r.text


@pg_only
def test_names_are_unique_per_user_case_insensitively(env):
    client, users, admin, as_user = env
    assert _create(client, name="Trend").status_code == 201
    r = _create(client, name="  trend ")
    assert r.status_code == 409 and r.json()["detail"]["error"] == "CUSTOM_INDICATOR_NAME_TAKEN"
    as_user("bob")
    assert _create(client, name="Trend").status_code == 201


@pg_only
def test_users_cannot_see_or_change_each_others_indicators(env):
    client, users, admin, as_user = env
    alice_id = _create(client, name="Alice's").json()["id"]
    as_user("bob")
    assert client.get("/api/custom-indicators").json()["items"] == []
    assert client.put(f"/api/custom-indicators/{alice_id}", json={"name": "stolen"}).status_code == 404
    assert client.delete(f"/api/custom-indicators/{alice_id}").status_code == 404
    with admin.cursor() as cur:
        cur.execute("SELECT name FROM public.custom_indicators WHERE id = %s", (alice_id,))
        assert cur.fetchone()[0] == "Alice's"


@pg_only
def test_rls_blocks_direct_writes_for_another_user(env):
    """The database refuses even when the router's own filters are bypassed."""
    import psycopg2

    client, users, admin, _ = env
    conn = _connect_as(users["bob"])
    try:
        with pytest.raises(psycopg2.Error):
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO public.custom_indicators (user_id, name, definition, node_count) "
                    "VALUES (%s, 'x', '{\"nodes\": [], \"edges\": []}', 1)",
                    (users["alice"],),
                )
        alice_row = _create(client, name="Mine").json()["id"]
        with conn.cursor() as cur:
            cur.execute("UPDATE public.custom_indicators SET user_id = %s WHERE id = %s",
                        (users["bob"], alice_row))
            assert cur.rowcount == 0
    finally:
        conn.close()


@pg_only
def test_owner_cannot_be_reassigned_and_version_counts_edits(env):
    import psycopg2

    client, users, admin, _ = env
    row = _create(client).json()
    conn = _connect_as(users["alice"])
    try:
        with pytest.raises(psycopg2.Error):
            with conn.cursor() as cur:
                cur.execute("UPDATE public.custom_indicators SET user_id = %s WHERE id = %s",
                            (users["bob"], row["id"]))
    finally:
        conn.close()
    client.put(f"/api/custom-indicators/{row['id']}", json={"description": "a"})
    client.put(f"/api/custom-indicators/{row['id']}", json={"description": "b"})
    with admin.cursor() as cur:
        cur.execute("SELECT version, created_at <= updated_at FROM public.custom_indicators WHERE id = %s",
                    (row["id"],))
        assert cur.fetchone() == (3, True)


@pg_only
def test_unknown_id_and_empty_update(env):
    client, *_ = env
    missing = str(uuid.uuid4())
    assert client.put(f"/api/custom-indicators/{missing}", json={"name": "x"}).status_code == 404
    assert client.delete(f"/api/custom-indicators/{missing}").status_code == 404
    row = _create(client).json()
    assert client.put(f"/api/custom-indicators/{row['id']}", json={}).status_code == 422
    assert client.put("/api/custom-indicators/not-a-uuid", json={"name": "x"}).status_code == 422
