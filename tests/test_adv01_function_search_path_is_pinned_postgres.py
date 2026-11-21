"""ADV-01 -- no public plpgsql/sql function resolves names through the caller's search_path.

Migration 082 pins ``search_path = public, extensions, pg_temp`` on every public function
that had none (36 in production, Supabase advisor lint 0011). A function added later without
``SET search_path`` fails here, in the PostgreSQL lane, rather than in the next advisor run.
"""
from __future__ import annotations

import os

import pytest

TEST_DATABASE_URL = os.environ.get("AERORA_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(
    not TEST_DATABASE_URL.startswith("postgres"),
    reason="needs the PostgreSQL lane (AERORA_TEST_DATABASE_URL)",
)
psycopg2 = pytest.importorskip("psycopg2")


@pytest.fixture
def cur():
    conn = psycopg2.connect(TEST_DATABASE_URL, connect_timeout=10)
    try:
        yield conn.cursor()
    finally:
        conn.rollback()
        conn.close()


def test_every_public_function_pins_its_search_path(cur):
    cur.execute("""
        SELECT p.oid::regprocedure::text
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_language l ON l.oid = p.prolang
        WHERE n.nspname = 'public' AND p.prokind = 'f' AND l.lanname IN ('plpgsql', 'sql')
          AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c
                          WHERE c LIKE 'search_path=%')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
        ORDER BY 1
    """)
    unpinned = [r[0] for r in cur.fetchall()]
    assert unpinned == [], f"functions without SET search_path (see migration 082): {unpinned}"

