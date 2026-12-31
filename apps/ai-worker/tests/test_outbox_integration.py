"""Live local Supabase integration tests for job_outbox relay (REQUIRE_LIVE_DB=true)."""

from __future__ import annotations

import asyncio
import json
import os
from typing import Any

import asyncpg
import pytest

from app.outbox import AsyncpgOutboxRepository, OutboxRelay, OutboxRow, make_arq_job_id
from app.worker import analyze_issue_task

DEFAULT_LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
TEST_DB_URL = os.environ.get("DATABASE_URL", DEFAULT_LOCAL_DB_URL)


class _RecordingEnqueuer:
    def __init__(self, *, offline: bool = False) -> None:
        self.offline = offline
        self.enqueued: list[tuple[str, int]] = []

    async def enqueue(self, row: OutboxRow) -> str:
        if self.offline:
            raise ConnectionError("Redis offline during outage test")
        job_id = make_arq_job_id(row.id)
        self.enqueued.append((job_id, row.id))
        return job_id


async def test_live_outbox_skip_locked_redis_recovery_and_stuck_reclaim() -> None:
    try:
        pool = await asyncpg.create_pool(dsn=TEST_DB_URL, min_size=1, max_size=4, timeout=3)
    except Exception:
        if os.environ.get("REQUIRE_LIVE_DB") == "true":
            pytest.fail(f"Live Postgres DB required but unreachable at {TEST_DB_URL}")
        pytest.skip("Local Supabase Postgres not reachable")

    inserted_ids: list[int] = []
    repo = AsyncpgOutboxRepository(pool)
    try:
        async with pool.acquire() as conn:
            pending_id = int(
                await conn.fetchval(
                    """
                    INSERT INTO job_outbox (job_type, payload, status, available_at)
                    VALUES ('analyze_issue', $1::jsonb, 'pending', now() - interval '1 second')
                    RETURNING id
                    """,
                    json.dumps({"issueId": "00000000-0000-4000-8000-000000000901"}),
                )
            )
            stuck_id = int(
                await conn.fetchval(
                    """
                    INSERT INTO job_outbox (job_type, payload, status, attempts, locked_at)
                    VALUES (
                        'analyze_issue',
                        $1::jsonb,
                        'enqueued',
                        1,
                        now() - interval '6 minutes'
                    )
                    RETURNING id
                    """,
                    json.dumps({"issueId": "00000000-0000-4000-8000-000000000902"}),
                )
            )
            future_id = int(
                await conn.fetchval(
                    """
                    INSERT INTO job_outbox (job_type, payload, status, available_at)
                    VALUES ('send_push', $1::jsonb, 'pending', now() + interval '1 hour')
                    RETURNING id
                    """,
                    json.dumps({"issueId": "00000000-0000-4000-8000-000000000903"}),
                )
            )
            inserted_ids.extend([pending_id, stuck_id, future_id])

        # 1. Verify FOR UPDATE SKIP LOCKED prevents double claiming across concurrent relays.
        batch_a, batch_b = await asyncio.gather(
            repo.claim_batch(batch_size=10, stuck_enqueued_seconds=300),
            repo.claim_batch(batch_size=10, stuck_enqueued_seconds=300),
        )
        ids_a = {r.id for r in batch_a}
        ids_b = {r.id for r in batch_b}
        assert ids_a.isdisjoint(ids_b)
        claimed_all = ids_a | ids_b
        assert pending_id in claimed_all
        assert stuck_id in claimed_all
        assert future_id not in claimed_all

        # Release claimed test rows back to pending (simulating Redis outage).
        await repo.release_to_pending(pending_id, "Redis down", delay_s=0.0)
        await repo.release_to_pending(stuck_id, "Redis down", delay_s=0.0)

        # 2. Relay while Redis is offline -> deferred cleanly back to pending (no dead rows).
        enqueuer = _RecordingEnqueuer(offline=True)
        relay = OutboxRelay(repo, enqueuer, redis_retry_delay_s=0.0, stuck_enqueued_seconds=300)
        offline_res = await relay.relay_once()
        assert offline_res.deferred >= 2
        assert offline_res.dead == 0

        # 3. Redis recovers -> relay enqueues pending + stuck rows, worker marks both done.
        enqueuer.offline = False
        online_res = await relay.relay_once()
        assert online_res.enqueued >= 2
        enqueued_ids = {row_id for _, row_id in enqueuer.enqueued}
        assert pending_id in enqueued_ids
        assert stuck_id in enqueued_ids

        ctx: dict[str, Any] = {"outbox_repo": repo}
        await analyze_issue_task(
            ctx, outbox_id=pending_id, payload={"issueId": "00000000-0000-4000-8000-000000000901"}
        )
        await analyze_issue_task(
            ctx, outbox_id=stuck_id, payload={"issueId": "00000000-0000-4000-8000-000000000902"}
        )

        async with pool.acquire() as conn:
            statuses = await conn.fetch(
                "SELECT id, status FROM job_outbox WHERE id = ANY($1::bigint[])",
                [pending_id, stuck_id, future_id],
            )
            status_map = {int(r["id"]): str(r["status"]) for r in statuses}
        assert status_map[pending_id] == "done"
        assert status_map[stuck_id] == "done"
        assert status_map[future_id] == "pending"
    finally:
        if inserted_ids:
            async with pool.acquire() as conn:
                await conn.execute(
                    "DELETE FROM job_outbox WHERE id = ANY($1::bigint[])",
                    inserted_ids,
                )
        await pool.close()
