"""Offline unit tests for WorkerConfig, OutboxRelay, ARQ WorkerSettings, and /health."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from pydantic import SecretStr, ValidationError

from app.config import WorkerConfig, sanitize_error_message
from app.main import create_app
from app.outbox import (
    OutboxRelay,
    OutboxRow,
    OutboxStatus,
    compute_retry_delay_s,
    make_arq_job_id,
)
from app.worker import (
    analyze_issue_task,
    build_worker_settings,
    cleanup_media_task,
    send_push_task,
)


class InMemoryOutboxRepo:
    """In-memory `OutboxRepository` implementing claim/release/retry/done semantics for CI tests."""

    def __init__(self, rows: list[OutboxRow] | None = None, *, healthy: bool = True) -> None:
        self.rows: dict[int, OutboxRow] = {r.id: r.model_copy(deep=True) for r in (rows or [])}
        self.healthy = healthy

    async def ping(self) -> bool:
        return self.healthy

    async def claim_batch(
        self,
        batch_size: int,
        stuck_enqueued_seconds: int,
    ) -> list[OutboxRow]:
        now = datetime.now(UTC)
        stuck_cutoff = now - timedelta(seconds=stuck_enqueued_seconds)
        eligible = [
            r
            for r in self.rows.values()
            if (r.status == "pending" and r.available_at <= now)
            or (r.status == "enqueued" and r.locked_at is not None and r.locked_at < stuck_cutoff)
        ]
        eligible.sort(key=lambda r: (r.available_at, r.id))
        claimed: list[OutboxRow] = []
        for row in eligible[:batch_size]:
            updated = row.model_copy(
                update={
                    "status": "enqueued",
                    "locked_at": now,
                    "attempts": row.attempts + 1,
                }
            )
            self.rows[row.id] = updated
            claimed.append(updated)
        return claimed

    async def mark_done(self, outbox_id: int) -> None:
        row = self.rows[outbox_id]
        self.rows[outbox_id] = row.model_copy(
            update={"status": "done", "locked_at": None, "last_error": None}
        )

    async def release_to_pending(
        self,
        outbox_id: int,
        error: str,
        delay_s: float,
    ) -> None:
        row = self.rows[outbox_id]
        self.rows[outbox_id] = row.model_copy(
            update={
                "status": "pending",
                "attempts": max(row.attempts - 1, 0),
                "available_at": datetime.now(UTC) + timedelta(seconds=delay_s),
                "locked_at": None,
                "last_error": sanitize_error_message(error),
            }
        )

    async def mark_failed_or_retry(
        self,
        outbox_id: int,
        error: str,
        attempts: int,
        max_attempts: int,
        delay_s: float,
    ) -> OutboxStatus:
        row = self.rows[outbox_id]
        if attempts >= max_attempts:
            self.rows[outbox_id] = row.model_copy(
                update={
                    "status": "dead",
                    "locked_at": None,
                    "last_error": sanitize_error_message(error),
                }
            )
            return "dead"
        self.rows[outbox_id] = row.model_copy(
            update={
                "status": "pending",
                "available_at": datetime.now(UTC) + timedelta(seconds=delay_s),
                "locked_at": None,
                "last_error": sanitize_error_message(error),
            }
        )
        return "pending"

    async def get_stats(self) -> dict[str, int | float | None]:
        counts: dict[str, int | float | None] = {
            "pending": 0,
            "enqueued": 0,
            "done": 0,
            "dead": 0,
            "oldest_pending_age_s": None,
        }
        for row in self.rows.values():
            current = counts.get(row.status)
            counts[row.status] = (int(current) if current is not None else 0) + 1
        return counts


class FlakyQueueEnqueuer:
    """Fake Redis enqueuer that can simulate outages and record delivered jobs."""

    def __init__(self, *, offline: bool = False, fail_with: Exception | None = None) -> None:
        self.offline = offline
        self.fail_with = fail_with
        self.enqueued: list[tuple[str, OutboxRow]] = []

    async def enqueue(self, row: OutboxRow) -> str:
        if self.fail_with is not None:
            raise self.fail_with
        if self.offline:
            raise ConnectionError("redis://user:supersecret@localhost:6379 refused")
        job_id = make_arq_job_id(row.id)
        self.enqueued.append((job_id, row))
        return job_id


def _make_row(
    row_id: int,
    *,
    job_type: str = "analyze_issue",
    status: str = "pending",
    attempts: int = 0,
    available_offset_s: float = -1.0,
    locked_offset_s: float | None = None,
) -> OutboxRow:
    now = datetime.now(UTC)
    return OutboxRow(
        id=row_id,
        job_type=job_type,  # type: ignore[arg-type]
        payload={"issueId": f"00000000-0000-4000-8000-{row_id:012d}"},
        status=status,  # type: ignore[arg-type]
        attempts=attempts,
        available_at=now + timedelta(seconds=available_offset_s),
        locked_at=now + timedelta(seconds=locked_offset_s) if locked_offset_s is not None else None,
        created_at=now - timedelta(minutes=1),
    )


def test_config_enforces_poll_delay_bounds_and_redacts_secrets() -> None:
    cfg = WorkerConfig(
        DATABASE_URL=SecretStr("postgresql://postgres:secret@127.0.0.1:54322/postgres"),
        REDIS_URL=SecretStr("redis://default:topsecret@127.0.0.1:6379"),
        ARQ_POLL_DELAY_S=3.0,
    )
    assert cfg.arq_poll_delay_s == 3.0
    assert "secret" not in repr(cfg)
    assert "topsecret" not in repr(cfg)

    with pytest.raises(ValidationError):
        WorkerConfig(ARQ_POLL_DELAY_S=0.5)
    with pytest.raises(ValidationError):
        WorkerConfig(ARQ_POLL_DELAY_S=10.0)

    ws = build_worker_settings(cfg)
    assert ws.poll_delay == 3.0
    assert ws.max_jobs == 4
    assert ws.job_timeout == 30
    assert len(ws.functions) == 3


def test_sanitize_error_message_and_retry_backoff() -> None:
    raw = "Failed connecting to postgresql://postgres:hunter2@db:5432/app?token=abc123"
    cleaned = sanitize_error_message(raw)
    assert "hunter2" not in cleaned
    assert "abc123" not in cleaned
    assert "***" in cleaned

    assert compute_retry_delay_s(1, jitter_fn=lambda _a, _b: 1.0) == 10.0
    assert compute_retry_delay_s(2, jitter_fn=lambda _a, _b: 1.0) == 30.0
    assert compute_retry_delay_s(3, jitter_fn=lambda _a, _b: 1.0) == 90.0
    assert compute_retry_delay_s(9, jitter_fn=lambda _a, _b: 1.0) == 90.0


async def test_relay_recovers_rows_created_while_redis_was_down() -> None:
    row1 = _make_row(1)
    row2 = _make_row(2, job_type="send_push")
    repo = InMemoryOutboxRepo([row1, row2])
    enqueuer = FlakyQueueEnqueuer(offline=True)
    relay = OutboxRelay(repo, enqueuer, redis_retry_delay_s=0.0, max_attempts=4)

    # Simulate 5 consecutive outage ticks (> max_attempts): rows must stay pending, never dead!
    for _ in range(5):
        # Reset available_at to now to simulate time passing during outage.
        for r in list(repo.rows.values()):
            repo.rows[r.id] = r.model_copy(update={"available_at": datetime.now(UTC)})
        res = await relay.relay_once()
        assert res.claimed == 2
        assert res.enqueued == 0
        assert res.deferred == 2
        assert res.dead == 0
        for r in repo.rows.values():
            assert r.status == "pending"
            assert r.attempts == 0
            assert r.last_error is not None
            assert "supersecret" not in r.last_error

    # Redis recovers -> both rows are immediately enqueued with deterministic job IDs.
    enqueuer.offline = False
    for r in list(repo.rows.values()):
        repo.rows[r.id] = r.model_copy(update={"available_at": datetime.now(UTC)})
    recovered = await relay.relay_once()
    assert recovered.claimed == 2
    assert recovered.enqueued == 2
    assert recovered.deferred == 0
    assert [job_id for job_id, _ in enqueuer.enqueued] == ["outbox:1", "outbox:2"]

    # Worker processes both tasks and marks them done.
    ctx: dict[str, Any] = {"outbox_repo": repo}
    r1 = await analyze_issue_task(ctx, outbox_id=1, payload=row1.payload)
    r2 = await send_push_task(ctx, outbox_id=2, payload=row2.payload)
    assert r1["status"] == "accepted"
    assert r2["status"] == "accepted"
    assert repo.rows[1].status == "done"
    assert repo.rows[2].status == "done"


async def test_relay_reclaims_stuck_enqueued_and_marks_non_connection_failures_dead() -> None:
    stuck = _make_row(10, status="enqueued", attempts=1, locked_offset_s=-360.0)
    fresh = _make_row(11, status="enqueued", attempts=1, locked_offset_s=-30.0)
    repo = InMemoryOutboxRepo([stuck, fresh])
    enqueuer = FlakyQueueEnqueuer(fail_with=ValueError("bad payload schema"))
    relay = OutboxRelay(repo, enqueuer, stuck_enqueued_seconds=300, max_attempts=2)

    res = await relay.relay_once()
    # Only stuck row reclaimed; fresh enqueued row untouched.
    assert res.claimed == 1
    assert res.dead == 1
    assert repo.rows[10].status == "dead"
    assert repo.rows[11].status == "enqueued"

    # Also verify cleanup_media_task marks done cleanly.
    repo.rows[12] = _make_row(12, job_type="cleanup_media", status="enqueued")
    res_cleanup = await cleanup_media_task(
        {"outbox_repo": repo}, outbox_id=12, payload={"objectPath": "orphan.jpg"}
    )
    assert res_cleanup["job_type"] == "cleanup_media"
    assert repo.rows[12].status == "done"


async def test_health_endpoint_reports_ok_and_503_degraded() -> None:
    repo = InMemoryOutboxRepo([_make_row(1)], healthy=True)
    redis_state = {"ok": True}
    enqueuer = FlakyQueueEnqueuer(offline=True)
    cfg = WorkerConfig(ARQ_POLL_DELAY_S=2.5, ENABLE_OUTBOX_RELAY=False)

    async def ping_redis() -> bool:
        return redis_state["ok"]

    app = create_app(settings=cfg, outbox_repo=repo, enqueuer=enqueuer, redis_ping=ping_redis)
    transport = httpx.ASGITransport(app=app)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            ok_resp = await client.get("/health")
            assert ok_resp.status_code == 200
            body = ok_resp.json()
            assert body["ok"] is True
            assert body["db"] is True
            assert body["redis"] is True
            assert body["pollDelayS"] == 2.5
            assert body["outbox"]["pending"] == 1

            # Redis down -> 503
            redis_state["ok"] = False
            degraded = await client.get("/health")
            assert degraded.status_code == 503
            assert degraded.json()["ok"] is False
            assert degraded.json()["redis"] is False

            # DB down -> 503
            redis_state["ok"] = True
            repo.healthy = False
            db_down = await client.get("/health")
            assert db_down.status_code == 503
            assert db_down.json()["db"] is False


async def test_lifespan_starts_and_stops_relay_gracefully() -> None:
    repo = InMemoryOutboxRepo([_make_row(99)], healthy=True)
    enqueuer = FlakyQueueEnqueuer(offline=False)
    cfg = WorkerConfig(outbox_poll_interval_s=0.5, ENABLE_OUTBOX_RELAY=True)

    app = create_app(
        settings=cfg,
        outbox_repo=repo,
        enqueuer=enqueuer,
        redis_ping=lambda: asyncio.sleep(0, result=True),
    )
    async with app.router.lifespan_context(app):
        assert app.state.relay_task is not None
        await asyncio.sleep(0.15)
        assert any(job_id == "outbox:99" for job_id, _ in enqueuer.enqueued)

    # After shutdown, relay task is cleanly cleared and done.
    assert app.state.relay_task is None
