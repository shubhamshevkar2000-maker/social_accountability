"""Postgres transactional outbox relay using FOR UPDATE SKIP LOCKED (DB-012, AI-023/AI-024)."""

from __future__ import annotations

import asyncio
import json
import logging
import random
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict

from app.config import sanitize_error_message

logger = logging.getLogger(__name__)

JobType = Literal["analyze_issue", "send_push", "cleanup_media"]
OutboxStatus = Literal["pending", "enqueued", "done", "dead"]

RETRY_BACKOFF_SECONDS: tuple[float, ...] = (10.0, 30.0, 90.0)

JOB_TYPE_TO_TASK_NAME: dict[JobType, str] = {
    "analyze_issue": "analyze_issue_task",
    "send_push": "send_push_task",
    "cleanup_media": "cleanup_media_task",
}

CLAIM_OUTBOX_SQL = """
WITH candidates AS (
    SELECT id
    FROM job_outbox
    WHERE (
        (status = 'pending' AND available_at <= now())
        OR (
            status = 'enqueued'
            AND locked_at IS NOT NULL
            AND locked_at < now() - ($2 * interval '1 second')
        )
    )
    ORDER BY available_at ASC, id ASC
    LIMIT $1
    FOR UPDATE SKIP LOCKED
)
UPDATE job_outbox o
SET status = 'enqueued',
    locked_at = now(),
    attempts = o.attempts + 1
FROM candidates c
WHERE o.id = c.id
RETURNING
    o.id,
    o.job_type,
    o.payload,
    o.status,
    o.attempts,
    o.available_at,
    o.locked_at,
    o.last_error,
    o.created_at;
"""


class OutboxRow(BaseModel):
    """Typed projection of a `job_outbox` row (DB-012)."""

    model_config = ConfigDict(extra="ignore")

    id: int
    job_type: JobType
    payload: dict[str, Any]
    status: OutboxStatus
    attempts: int
    available_at: datetime
    locked_at: datetime | None = None
    last_error: str | None = None
    created_at: datetime


@dataclass(frozen=True)
class RelayTickResult:
    """Summary of one outbox relay poll iteration."""

    claimed: int = 0
    enqueued: int = 0
    deferred: int = 0
    dead: int = 0


def compute_retry_delay_s(
    attempts: int,
    *,
    jitter_fn: Callable[[float, float], float] = random.uniform,
) -> float:
    """Returns exponential backoff delay (10 s, 30 s, 90 s) with +/-20% jitter (AI-023)."""
    idx = min(max(attempts - 1, 0), len(RETRY_BACKOFF_SECONDS) - 1)
    base = RETRY_BACKOFF_SECONDS[idx]
    jitter = jitter_fn(0.8, 1.2)
    return round(base * jitter, 3)


def make_arq_job_id(outbox_id: int) -> str:
    """Deterministic ARQ job ID matching docs/02 §4 (job id = outbox id)."""
    return f"outbox:{outbox_id}"


class OutboxRepository(Protocol):
    """Persistence interface for `job_outbox`."""

    async def ping(self) -> bool: ...

    async def claim_batch(
        self,
        batch_size: int,
        stuck_enqueued_seconds: int,
    ) -> list[OutboxRow]: ...

    async def mark_done(self, outbox_id: int) -> None: ...

    async def release_to_pending(
        self,
        outbox_id: int,
        error: str,
        delay_s: float,
    ) -> None: ...

    async def mark_failed_or_retry(
        self,
        outbox_id: int,
        error: str,
        attempts: int,
        max_attempts: int,
        delay_s: float,
    ) -> OutboxStatus: ...

    async def get_stats(self) -> dict[str, int | float | None]: ...


class QueueEnqueuer(Protocol):
    """Abstraction over ARQ Redis pool for testability and outage simulation."""

    async def enqueue(self, row: OutboxRow) -> str: ...


def _parse_payload(raw_payload: Any) -> dict[str, Any]:
    if isinstance(raw_payload, dict):
        return raw_payload
    if isinstance(raw_payload, str):
        parsed = json.loads(raw_payload)
        if isinstance(parsed, dict):
            return parsed
    raise ValueError("job_outbox.payload must be a JSON object")


class AsyncpgOutboxRepository:
    """PostgreSQL `job_outbox` repository backed by an `asyncpg` pool."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def ping(self) -> bool:
        try:
            async with self._pool.acquire() as conn:
                result = await conn.fetchval("SELECT 1")
            return bool(result == 1)
        except Exception:
            return False

    async def claim_batch(
        self,
        batch_size: int,
        stuck_enqueued_seconds: int,
    ) -> list[OutboxRow]:
        async with self._pool.acquire() as conn, conn.transaction():
            records = await conn.fetch(CLAIM_OUTBOX_SQL, batch_size, stuck_enqueued_seconds)
        rows: list[OutboxRow] = []
        for record in records:
            rows.append(
                OutboxRow(
                    id=int(record["id"]),
                    job_type=record["job_type"],
                    payload=_parse_payload(record["payload"]),
                    status=record["status"],
                    attempts=int(record["attempts"]),
                    available_at=record["available_at"],
                    locked_at=record["locked_at"],
                    last_error=record["last_error"],
                    created_at=record["created_at"],
                )
            )
        return rows

    async def mark_done(self, outbox_id: int) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE job_outbox
                SET status = 'done',
                    locked_at = NULL,
                    last_error = NULL
                WHERE id = $1
                """,
                outbox_id,
            )

    async def release_to_pending(
        self,
        outbox_id: int,
        error: str,
        delay_s: float,
    ) -> None:
        """Returns a claimed row to `pending` without burning retry budget during Redis outages."""
        safe_error = sanitize_error_message(error)
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE job_outbox
                SET status = 'pending',
                    attempts = GREATEST(attempts - 1, 0),
                    available_at = now() + ($2 * interval '1 second'),
                    locked_at = NULL,
                    last_error = $3
                WHERE id = $1
                """,
                outbox_id,
                delay_s,
                safe_error,
            )

    async def mark_failed_or_retry(
        self,
        outbox_id: int,
        error: str,
        attempts: int,
        max_attempts: int,
        delay_s: float,
    ) -> OutboxStatus:
        """Transitions a row to `pending` with backoff, or `dead` when attempts are exhausted."""
        safe_error = sanitize_error_message(error)
        if attempts >= max_attempts:
            async with self._pool.acquire() as conn:
                await conn.execute(
                    """
                    UPDATE job_outbox
                    SET status = 'dead',
                        locked_at = NULL,
                        last_error = $2
                    WHERE id = $1
                    """,
                    outbox_id,
                    safe_error,
                )
            return "dead"

        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE job_outbox
                SET status = 'pending',
                    available_at = now() + ($2 * interval '1 second'),
                    locked_at = NULL,
                    last_error = $3
                WHERE id = $1
                """,
                outbox_id,
                delay_s,
                safe_error,
            )
        return "pending"

    async def get_stats(self) -> dict[str, int | float | None]:
        async with self._pool.acquire() as conn:
            counts = await conn.fetch(
                "SELECT status, count(*)::int AS cnt FROM job_outbox GROUP BY status"
            )
            oldest_age = await conn.fetchval(
                """
                SELECT EXTRACT(EPOCH FROM (now() - min(created_at)))
                FROM job_outbox
                WHERE status = 'pending'
                """
            )
        stats: dict[str, int | float | None] = {
            "pending": 0,
            "enqueued": 0,
            "done": 0,
            "dead": 0,
            "oldest_pending_age_s": round(float(oldest_age), 2) if oldest_age is not None else None,
        }
        for row in counts:
            stats[str(row["status"])] = int(row["cnt"])
        return stats


class ArqQueueEnqueuer:
    """Enqueues claimed outbox rows into Redis via an ARQ pool."""

    def __init__(self, arq_pool_provider: Callable[[], Any]) -> None:
        self._get_pool = arq_pool_provider

    async def enqueue(self, row: OutboxRow) -> str:
        task_name = JOB_TYPE_TO_TASK_NAME[row.job_type]
        job_id = make_arq_job_id(row.id)
        pool = self._get_pool()
        if pool is None:
            raise ConnectionError("Redis queue pool is not connected")
        job = await pool.enqueue_job(
            task_name,
            outbox_id=row.id,
            payload=row.payload,
            _job_id=job_id,
        )
        return str(job.job_id) if job is not None else job_id


class OutboxRelay:
    """Continuously relays due/stuck `job_outbox` rows from Postgres into ARQ/Redis."""

    def __init__(
        self,
        repo: OutboxRepository,
        enqueuer: QueueEnqueuer,
        *,
        batch_size: int = 20,
        poll_interval_s: float = 2.0,
        stuck_enqueued_seconds: int = 300,
        redis_retry_delay_s: float = 5.0,
        max_attempts: int = 4,
    ) -> None:
        self._repo = repo
        self._enqueuer = enqueuer
        self._batch_size = batch_size
        self._poll_interval_s = poll_interval_s
        self._stuck_enqueued_seconds = stuck_enqueued_seconds
        self._redis_retry_delay_s = redis_retry_delay_s
        self._max_attempts = max_attempts

    async def relay_once(self) -> RelayTickResult:
        """Claims and enqueues one batch. Returns rows to `pending` if Redis is unavailable."""
        rows = await self._repo.claim_batch(
            batch_size=self._batch_size,
            stuck_enqueued_seconds=self._stuck_enqueued_seconds,
        )
        if not rows:
            return RelayTickResult()

        enqueued = 0
        deferred = 0
        dead = 0

        for row in rows:
            try:
                job_id = await self._enqueuer.enqueue(row)
                enqueued += 1
                logger.info(
                    "outbox_enqueued outbox_id=%s job_type=%s attempt=%s job_id=%s",
                    row.id,
                    row.job_type,
                    row.attempts,
                    job_id,
                )
            except Exception as exc:
                safe_error = sanitize_error_message(str(exc))
                if isinstance(exc, (ConnectionError, TimeoutError, OSError)):
                    # Never mark rows dead solely because Redis is temporarily offline.
                    await self._repo.release_to_pending(
                        row.id,
                        safe_error,
                        self._redis_retry_delay_s,
                    )
                    deferred += 1
                    logger.warning(
                        "outbox_deferred_redis_offline outbox_id=%s job_type=%s error=%s",
                        row.id,
                        row.job_type,
                        safe_error,
                    )
                else:
                    delay_s = compute_retry_delay_s(row.attempts)
                    new_status = await self._repo.mark_failed_or_retry(
                        row.id,
                        safe_error,
                        attempts=row.attempts,
                        max_attempts=self._max_attempts,
                        delay_s=delay_s,
                    )
                    if new_status == "dead":
                        dead += 1
                    else:
                        deferred += 1
                    logger.warning(
                        "outbox_enqueue_failed outbox_id=%s job_type=%s status=%s error=%s",
                        row.id,
                        row.job_type,
                        new_status,
                        safe_error,
                    )

        return RelayTickResult(
            claimed=len(rows),
            enqueued=enqueued,
            deferred=deferred,
            dead=dead,
        )

    async def run_forever(self, stop_event: asyncio.Event) -> None:
        """Polls Postgres until `stop_event` is set, backing off on transient failures."""
        backoff_s = self._poll_interval_s
        while not stop_event.is_set():
            try:
                result = await self.relay_once()
                if result.deferred > 0 and result.enqueued == 0:
                    backoff_s = min(backoff_s * 2.0, 30.0)
                else:
                    backoff_s = self._poll_interval_s
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                safe_error = sanitize_error_message(str(exc))
                logger.warning("outbox_relay_tick_failed error=%s", safe_error)
                backoff_s = min(backoff_s * 2.0, 30.0)

            try:
                await asyncio.wait_for(stop_event.wait(), timeout=backoff_s)
            except TimeoutError:
                continue
