"""DB-LOAD-02: the bot-ownership claim store keeps ONE connection per process.

It used to `psycopg2.connect` on every heartbeat (each running bot, every 15 s), claim,
release and liveness check. Through Supabase's pooler every new client connection runs
`pgbouncer.get_auth`, measured at ~1 s of database time per call on production
(2026-11-24) -- 199 of them in the 20 minutes after a restart, on an instance already out
of memory.

Runs against a real PostgreSQL when AERORA_TEST_DATABASE_URL is set (and migration 025
is applied); the fake-driver tests below run everywhere.
"""
import os
import sys
import types

import pytest

from backend_app.core import bot_ownership as bo


@pytest.fixture(autouse=True)
def _fresh_connection_cache():
    bo._discard_claim_conn()
    yield
    bo._discard_claim_conn()


# ── a fake driver: counts connections, can kill one ─────────────────────────


class FakeCursor:
    def __init__(self, conn):
        self.conn = conn

    def execute(self, *_a, **_k):
        if self.conn.dead:
            raise RuntimeError("server closed the connection unexpectedly")

    def fetchone(self):
        return (1,)


class FakeConn:
    def __init__(self):
        self.dead, self.closed, self.autocommit = False, 0, False

    def cursor(self):
        return FakeCursor(self)

    def close(self):
        self.closed = 1


def _fake_driver(monkeypatch):
    made = []

    def connect(_dsn):
        conn = FakeConn()
        made.append(conn)
        return conn

    monkeypatch.setitem(sys.modules, "psycopg2", types.SimpleNamespace(connect=connect))
    return made


def _ran(cur):
    cur.execute("SELECT 1")
    return cur.fetchone() is not None


def test_many_calls_share_one_connection(monkeypatch):
    made = _fake_driver(monkeypatch)
    for _ in range(20):
        assert bo._with_claim_cursor("postgresql://x/db", _ran) is True
    assert len(made) == 1, "20 claim-store calls must open one connection, not 20"


def test_a_connection_that_died_is_replaced_once_and_the_call_still_succeeds(monkeypatch):
    made = _fake_driver(monkeypatch)
    bo._with_claim_cursor("postgresql://x/db", _ran)
    made[0].dead = True                      # database restarted under the kept connection
    assert bo._with_claim_cursor("postgresql://x/db", _ran) is True
    assert len(made) == 2 and made[0].closed


def test_a_failure_on_a_fresh_connection_is_not_retried(monkeypatch):
    made = _fake_driver(monkeypatch)

    def boom(_cur):
        raise ValueError("statement failed")

    with pytest.raises(ValueError):
        bo._with_claim_cursor("postgresql://x/db", boom)
    assert len(made) == 1


def test_a_connect_failure_surfaces_as_store_unavailable_for_the_heartbeat(monkeypatch):
    def connect(_dsn):
        raise OSError("no route to host")

    monkeypatch.setitem(sys.modules, "psycopg2", types.SimpleNamespace(connect=connect))
    monkeypatch.setattr(bo, "_claim_store_dsn", lambda: "postgresql://x/db")
    claim = bo.BotClaim("u", "BTCUSDT", "tok", "w", bo.CLAIMED)
    with pytest.raises(bo.ClaimStoreUnavailable, match="could not connect"):
        bo.heartbeat_bot(claim)


# ── real PostgreSQL ──────────────────────────────────────────────────────────

DSN = os.environ.get("AERORA_TEST_DATABASE_URL", "")


@pytest.mark.skipif(not DSN.startswith("postgresql"), reason="needs AERORA_TEST_DATABASE_URL")
def test_real_postgres_heartbeats_reuse_a_backend_and_survive_it_being_killed(monkeypatch):
    import psycopg2

    monkeypatch.setattr(bo, "_claim_store_dsn", lambda: DSN)
    pids = set()

    def backend_pid(cur):
        cur.execute("SELECT pg_backend_pid()")
        return cur.fetchone()[0]

    for _ in range(10):
        pids.add(bo._with_claim_cursor(DSN, backend_pid))
    assert len(pids) == 1, "ten calls must run on one server backend"

    admin = psycopg2.connect(DSN)
    admin.autocommit = True
    admin.cursor().execute("SELECT pg_terminate_backend(%s)", (pids.pop(),))
    admin.close()

    assert isinstance(bo._with_claim_cursor(DSN, backend_pid), int)
