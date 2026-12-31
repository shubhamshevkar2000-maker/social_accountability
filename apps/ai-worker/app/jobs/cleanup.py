"""Retention cleanup job: 24 h orphan uploads and 30-day rejected media (docs/01 §3, AI-024)."""

from __future__ import annotations

import logging
from typing import Any, Protocol

from pydantic import BaseModel, ConfigDict

from app.config import sanitize_error_message
from app.storage import StorageClient

logger = logging.getLogger(__name__)

ORPHAN_UPLOAD_HOURS = 24
REJECTED_MEDIA_RETENTION_DAYS = 30
DEFAULT_CLEANUP_BATCH_SIZE = 100


class OrphanUploadIntent(BaseModel):
    """Unconsumed `upload_intents` row eligible for orphan cleanup (DB-016)."""

    model_config = ConfigDict(extra="forbid")

    id: str
    object_path: str


class RejectedEvidenceMedia(BaseModel):
    """`issue_evidence` media belonging to a rejected issue past the retention window."""

    model_config = ConfigDict(extra="forbid")

    evidence_id: str
    object_path: str
    blur_path: str | None = None
    public_path: str | None = None


class CleanupResult(BaseModel):
    """Summary of one cleanup pass across orphan uploads and rejected media."""

    model_config = ConfigDict(extra="forbid")

    orphans_found: int = 0
    orphans_deleted: int = 0
    rejected_found: int = 0
    rejected_objects_deleted: int = 0
    errors: int = 0


class CleanupRepository(Protocol):
    """Persistence interface for finding and clearing expired upload intents & rejected media."""

    async def list_orphan_upload_intents(
        self,
        *,
        older_than_hours: int,
        batch_size: int,
    ) -> list[OrphanUploadIntent]: ...

    async def delete_upload_intent(self, intent_id: str) -> None: ...

    async def list_expired_rejected_media(
        self,
        *,
        older_than_days: int,
        batch_size: int,
    ) -> list[RejectedEvidenceMedia]: ...

    async def clear_rejected_media_paths(self, evidence_id: str) -> None: ...


class AsyncpgCleanupRepository:
    """PostgreSQL queries for orphan `upload_intents` and rejected `issue_evidence` cleanup."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def list_orphan_upload_intents(
        self,
        *,
        older_than_hours: int,
        batch_size: int,
    ) -> list[OrphanUploadIntent]:
        async with self._pool.acquire() as conn:
            rows = await conn.fetch(
                """
                SELECT u.id::text AS id, u.object_path
                FROM upload_intents u
                WHERE u.consumed_at IS NULL
                  AND u.created_at < now() - ($1 * interval '1 hour')
                  AND NOT EXISTS (
                      SELECT 1 FROM issue_evidence e WHERE e.object_path = u.object_path
                  )
                ORDER BY u.created_at ASC, u.id ASC
                LIMIT $2
                """,
                older_than_hours,
                batch_size,
            )
        return [
            OrphanUploadIntent(id=str(row["id"]), object_path=str(row["object_path"]))
            for row in rows
        ]

    async def delete_upload_intent(self, intent_id: str) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(
                "DELETE FROM upload_intents WHERE id = $1::uuid AND consumed_at IS NULL",
                intent_id,
            )

    async def list_expired_rejected_media(
        self,
        *,
        older_than_days: int,
        batch_size: int,
    ) -> list[RejectedEvidenceMedia]:
        async with self._pool.acquire() as conn:
            rows = await conn.fetch(
                """
                SELECT
                    e.id::text AS evidence_id,
                    e.object_path,
                    e.blur_path,
                    e.public_path
                FROM issue_evidence e
                JOIN issues i ON i.id = e.issue_id
                WHERE i.verification_status = 'rejected'
                  AND i.updated_at < now() - ($1 * interval '1 day')
                  AND (e.blur_path IS NOT NULL OR e.public_path IS NOT NULL)
                ORDER BY i.updated_at ASC, e.id ASC
                LIMIT $2
                """,
                older_than_days,
                batch_size,
            )
        return [
            RejectedEvidenceMedia(
                evidence_id=str(row["evidence_id"]),
                object_path=str(row["object_path"]),
                blur_path=str(row["blur_path"]) if row["blur_path"] is not None else None,
                public_path=str(row["public_path"]) if row["public_path"] is not None else None,
            )
            for row in rows
        ]

    async def clear_rejected_media_paths(self, evidence_id: str) -> None:
        """Clears nullable `blur_path`/`public_path` after storage objects are deleted.

        `object_path` is `NOT NULL UNIQUE` so it stays as an audit key while its storage blob is
        removed (404-idempotent).
        """
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                UPDATE issue_evidence
                SET blur_path = NULL,
                    public_path = NULL
                WHERE id = $1::uuid
                """,
                evidence_id,
            )


async def cleanup_expired_media(
    *,
    repo: CleanupRepository,
    storage: StorageClient,
    orphan_hours: int = ORPHAN_UPLOAD_HOURS,
    rejected_days: int = REJECTED_MEDIA_RETENTION_DAYS,
    batch_size: int = DEFAULT_CLEANUP_BATCH_SIZE,
) -> CleanupResult:
    """Deletes unconsumed orphan uploads (> 24 h) and rejected issue media (> 30 days)."""
    if orphan_hours <= 0 or rejected_days <= 0 or batch_size <= 0:
        raise ValueError("Cleanup retention windows and batch_size must be positive")

    orphans = await repo.list_orphan_upload_intents(
        older_than_hours=orphan_hours,
        batch_size=batch_size,
    )
    orphans_deleted = 0
    errors = 0

    for intent in orphans:
        try:
            await storage.delete_private(intent.object_path)
            await repo.delete_upload_intent(intent.id)
            orphans_deleted += 1
        except Exception as exc:
            errors += 1
            logger.warning(
                "cleanup_orphan_failed intent_id=%s error=%s",
                intent.id,
                sanitize_error_message(str(exc)),
            )

    rejected = await repo.list_expired_rejected_media(
        older_than_days=rejected_days,
        batch_size=batch_size,
    )
    rejected_objects_deleted = 0

    for media in rejected:
        try:
            await storage.delete_private(media.object_path)
            rejected_objects_deleted += 1
            if media.blur_path is not None:
                await storage.delete_private(media.blur_path)
                rejected_objects_deleted += 1
            if media.public_path is not None:
                await storage.delete_public(media.public_path)
                rejected_objects_deleted += 1
            await repo.clear_rejected_media_paths(media.evidence_id)
        except Exception as exc:
            errors += 1
            logger.warning(
                "cleanup_rejected_failed evidence_id=%s error=%s",
                media.evidence_id,
                sanitize_error_message(str(exc)),
            )

    if orphans_deleted or rejected_objects_deleted or errors:
        logger.info(
            "media_cleanup_complete orphans_deleted=%s rejected_objects_deleted=%s errors=%s",
            orphans_deleted,
            rejected_objects_deleted,
            errors,
        )

    return CleanupResult(
        orphans_found=len(orphans),
        orphans_deleted=orphans_deleted,
        rejected_found=len(rejected),
        rejected_objects_deleted=rejected_objects_deleted,
        errors=errors,
    )
