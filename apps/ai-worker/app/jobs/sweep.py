"""Stale `pending_verification -> manual_review` sweeper job (AI-024)."""

from __future__ import annotations

import json
import logging
from typing import Any, Protocol

from pydantic import BaseModel, ConfigDict, Field

logger = logging.getLogger(__name__)

STALE_PENDING_MINUTES = 30
DEFAULT_SWEEP_BATCH_SIZE = 100


class SweepResult(BaseModel):
    """Summary of one stale-pending sweep pass."""

    model_config = ConfigDict(extra="forbid")

    moved_count: int = 0
    issue_ids: list[str] = Field(default_factory=list)
    pushes_enqueued: int = 0


class StaleIssueSweeperRepository(Protocol):
    """Persistence interface for moving stale `pending_verification` issues."""

    async def move_stale_pending_to_manual_review(
        self,
        *,
        max_age_minutes: int,
        batch_size: int,
    ) -> SweepResult: ...


class AsyncpgStaleIssueSweeperRepository:
    """Atomic PostgreSQL sweeper using `FOR UPDATE SKIP LOCKED` to avoid duplicate logs."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def move_stale_pending_to_manual_review(
        self,
        *,
        max_age_minutes: int,
        batch_size: int,
    ) -> SweepResult:
        async with self._pool.acquire() as conn, conn.transaction():
            moved_rows = await conn.fetch(
                """
                WITH stale AS (
                    SELECT id, reporter_id
                    FROM issues
                    WHERE verification_status = 'pending_verification'
                      AND created_at < now() - ($1 * interval '1 minute')
                    ORDER BY created_at ASC, id ASC
                    LIMIT $2
                    FOR UPDATE SKIP LOCKED
                )
                UPDATE issues i
                SET verification_status = 'manual_review'
                FROM stale s
                WHERE i.id = s.id
                RETURNING i.id::text AS issue_id, s.reporter_id::text AS reporter_id
                """,
                max_age_minutes,
                batch_size,
            )

            issue_ids: list[str] = []
            pushes_enqueued = 0
            for row in moved_rows:
                issue_id = str(row["issue_id"])
                reporter_id: str | None = (
                    str(row["reporter_id"]) if row["reporter_id"] is not None else None
                )
                issue_ids.append(issue_id)

                await conn.execute(
                    """
                    INSERT INTO issue_status_logs (
                        issue_id, actor_id, actor_type, from_status, to_status,
                        public_note, internal_note
                    )
                    VALUES (
                        $1::uuid, NULL, 'system', 'pending_verification', 'manual_review',
                        'Moved to manual review after verification delay',
                        'stale_pending_sweeper'
                    )
                    """,
                    issue_id,
                )

                if reporter_id is not None:
                    push_payload = {
                        "issueId": issue_id,
                        "userId": reporter_id,
                        "event": "manual_review",
                    }
                    await conn.execute(
                        """
                        INSERT INTO job_outbox (job_type, payload, status)
                        VALUES ('send_push', $1::jsonb, 'pending')
                        """,
                        json.dumps(push_payload),
                    )
                    pushes_enqueued += 1

        if issue_ids:
            logger.info(
                "stale_pending_swept moved_count=%s pushes_enqueued=%s",
                len(issue_ids),
                pushes_enqueued,
            )

        return SweepResult(
            moved_count=len(issue_ids),
            issue_ids=issue_ids,
            pushes_enqueued=pushes_enqueued,
        )


async def sweep_stale_pending_issues(
    *,
    repo: StaleIssueSweeperRepository,
    max_age_minutes: int = STALE_PENDING_MINUTES,
    batch_size: int = DEFAULT_SWEEP_BATCH_SIZE,
) -> SweepResult:
    """Moves `pending_verification` issues older than `max_age_minutes` to `manual_review`."""
    if max_age_minutes <= 0:
        raise ValueError("max_age_minutes must be positive")
    if batch_size <= 0:
        raise ValueError("batch_size must be positive")
    return await repo.move_stale_pending_to_manual_review(
        max_age_minutes=max_age_minutes,
        batch_size=batch_size,
    )
