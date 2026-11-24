"""DB-LOAD-01: background loops must not poll the database in proportion to process count.

Production 2026-11-24, Supabase edge logs 14:30-15:30 UTC, zero active bots: the 2 s
training-queue table scan made 1,610 reads an hour, the 30 s paper limit-order sweep 1,422
(about twelve processes each running it), the 60 s orphan sweep 1,440 (two queries, twelve
processes), and the readiness credential probe 956. The Free-plan instance froze at 15:30.
"""
import asyncio
import time

import pytest

from backend_app.core import cluster_lease


# ── the lease ────────────────────────────────────────────────────────────────


class FakeRedis:
    def __init__(self, fail=False):
        self.store, self.fail = {}, fail

    async def set(self, key, value, nx=False, ex=None):
        if self.fail:
            raise ConnectionError("redis down")
        if nx and key in self.store:
            return None
        self.store[key] = value
        return True


def _patch_client(monkeypatch, client):
    async def _c():
        return client

    monkeypatch.setattr(cluster_lease, "_redis_client", _c)


def test_only_one_of_many_processes_gets_the_cycle(monkeypatch):
    _patch_client(monkeypatch, FakeRedis())

    async def twelve():
        return await asyncio.gather(*[cluster_lease.acquire_cycle("sweep", 27) for _ in range(12)])

    assert sum(asyncio.run(twelve())) == 1


def test_no_redis_means_every_process_runs_the_cycle_as_before(monkeypatch):
    _patch_client(monkeypatch, None)
    assert asyncio.run(cluster_lease.acquire_cycle("sweep", 27)) is True


def test_a_redis_error_fails_open(monkeypatch):
    _patch_client(monkeypatch, FakeRedis(fail=True))
    assert asyncio.run(cluster_lease.acquire_cycle("sweep", 27)) is True


# ── the paper limit-order sweeper ────────────────────────────────────────────


def test_the_paper_sweep_skips_a_cycle_another_process_holds(monkeypatch):
    from backend_app.backend import paper_limit_order_sweeper as mod

    calls = []

    async def held(*_a, **_k):
        return False

    monkeypatch.setattr(cluster_lease, "acquire_cycle", held)
    sweeper = mod.PaperLimitOrderSweeper(interval_seconds=0.01)

    async def fake_run_once():
        calls.append(1)
        return 0

    sweeper.run_once = fake_run_once

    async def run_briefly():
        await sweeper.start()
        await asyncio.sleep(0.05)
        await sweeper.stop()

    asyncio.run(run_briefly())
    assert calls == [] and sweeper.cycles_run == 0


# ── the training worker ──────────────────────────────────────────────────────


def _worker(monkeypatch, scans, hint=None):
    from backend_app.backend import training_worker as tw

    async def no_hint():
        return hint

    async def scan(_sb, **_k):
        scans.append(time.monotonic())
        return None

    async def client(self):
        return object()

    monkeypatch.setattr(tw, "pop_queue_hint", no_hint)
    monkeypatch.setattr(tw, "next_queued_job_id", scan)
    monkeypatch.setattr(tw.TrainingWorker, "client", client)

    async def no_reap(_sb):
        return []

    monkeypatch.setattr(tw, "reap_stale_jobs", no_reap)
    return tw.TrainingWorker(poll_interval=0.0, table_scan_interval=30.0)


def test_an_idle_worker_scans_the_table_once_per_scan_interval_not_every_poll(monkeypatch):
    scans = []
    worker = _worker(monkeypatch, scans)

    async def poll_many():
        for _ in range(50):
            await worker.process_iteration()

    asyncio.run(poll_many())
    assert len(scans) == 1, "50 idle polls inside 30 s must read the table once, not 50 times"


def test_the_table_is_read_again_once_the_interval_has_passed(monkeypatch):
    scans = []
    worker = _worker(monkeypatch, scans)
    asyncio.run(worker.process_iteration())
    worker._last_table_scan -= 31
    asyncio.run(worker.process_iteration())
    assert len(scans) == 2


# ── the readiness credential probe ───────────────────────────────────────────


def test_the_vault_probe_answer_is_reused_and_unknown_is_not(monkeypatch):
    from backend_app.core import credential_key_integrity as cki
    from backend_app.core import readiness as R

    reads = []

    def check(*_a, **_k):
        reads.append(1)
        return cki.MasterKeyIntegrityReport(verdict=cki.OK, values_checked=1, values_decrypted=1)

    monkeypatch.setattr(cki, "check_master_key_integrity", check)
    R._VAULT_PROBE_CACHE.update(report=None, at=0.0)
    for _ in range(5):
        assert asyncio.run(R.probe_credential_vault_keys()).state == R.UP
    assert len(reads) == 1

    def undetermined(*_a, **_k):
        reads.append(1)
        return cki.MasterKeyIntegrityReport(verdict=cki.UNDETERMINED, detail="db down")

    R._VAULT_PROBE_CACHE.update(report=None, at=0.0)
    monkeypatch.setattr(cki, "check_master_key_integrity", undetermined)
    asyncio.run(R.probe_credential_vault_keys())
    asyncio.run(R.probe_credential_vault_keys())
    assert len(reads) == 3, "an UNKNOWN answer must not be cached"
    R._VAULT_PROBE_CACHE.update(report=None, at=0.0)
