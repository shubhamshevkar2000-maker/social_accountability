"""ARQ worker settings and task entrypoints (TASK-020, TASK-024; full AI pipeline in TASK-025)."""

from __future__ import annotations

import logging
from typing import Any

import asyncpg
from arq import cron
from arq.connections import RedisSettings

from app.config import WorkerConfig, load_config
from app.jobs.cleanup import AsyncpgCleanupRepository, CleanupRepository, cleanup_expired_media
from app.jobs.push import (
    AsyncpgPushRepository,
    ExpoPushTransport,
    PushRepository,
    PushTransport,
    deliver_push_job,
)
from app.jobs.sweep import (
    AsyncpgStaleIssueSweeperRepository,
    StaleIssueSweeperRepository,
    sweep_stale_pending_issues,
)
from app.outbox import AsyncpgOutboxRepository, OutboxRepository
from app.storage import StorageClient, SupabaseStorageClient

logger = logging.getLogger(__name__)


async def _acknowledge_stub_task(
    ctx: dict[str, Any],
    *,
    outbox_id: int,
    job_type: str,
) -> dict[str, Any]:
    repo: OutboxRepository | None = ctx.get("outbox_repo")
    if repo is not None:
        await repo.mark_done(outbox_id)
    logger.info("worker_task_processed outbox_id=%s job_type=%s", outbox_id, job_type)
    return {"status": "accepted", "outbox_id": outbox_id, "job_type": job_type}


async def analyze_issue_task(
    ctx: dict[str, Any],
    *,
    outbox_id: int,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """ARQ task entrypoint for `analyze_issue` (end-to-end wiring completed in TASK-025)."""
    issue_id = payload.get("issueId") or payload.get("issue_id")
    logger.info("analyze_issue_received outbox_id=%s issue_id=%s", outbox_id, issue_id)
    return await _acknowledge_stub_task(ctx, outbox_id=outbox_id, job_type="analyze_issue")


async def send_push_task(
    ctx: dict[str, Any],
    *,
    outbox_id: int,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """ARQ task entrypoint for `send_push` via Expo Push API (FR-017)."""
    push_repo: PushRepository | None = ctx.get("push_repo")
    push_transport: PushTransport | None = ctx.get("push_transport")
    if push_repo is None or push_transport is None:
        return await _acknowledge_stub_task(ctx, outbox_id=outbox_id, job_type="send_push")

    summary = await deliver_push_job(
        payload=payload,
        repo=push_repo,
        transport=push_transport,
    )
    outbox_repo: OutboxRepository | None = ctx.get("outbox_repo")
    if outbox_repo is not None:
        await outbox_repo.mark_done(outbox_id)
    return {
        "status": "done",
        "outbox_id": outbox_id,
        "job_type": "send_push",
        "sent": summary.sent,
        "failed": summary.failed,
        "droppedTokens": len(summary.dropped_tokens),
        "skippedReason": summary.skipped_reason,
    }


async def cleanup_media_task(
    ctx: dict[str, Any],
    *,
    outbox_id: int,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """ARQ task entrypoint for `cleanup_media` (AI-024)."""
    _ = payload
    cleanup_repo: CleanupRepository | None = ctx.get("cleanup_repo")
    storage: StorageClient | None = ctx.get("storage_client")
    if cleanup_repo is None or storage is None:
        return await _acknowledge_stub_task(ctx, outbox_id=outbox_id, job_type="cleanup_media")

    result = await cleanup_expired_media(repo=cleanup_repo, storage=storage)
    outbox_repo: OutboxRepository | None = ctx.get("outbox_repo")
    if outbox_repo is not None:
        await outbox_repo.mark_done(outbox_id)
    return {
        "status": "done",
        "outbox_id": outbox_id,
        "job_type": "cleanup_media",
        "orphansDeleted": result.orphans_deleted,
        "rejectedObjectsDeleted": result.rejected_objects_deleted,
        "errors": result.errors,
    }


async def sweep_stale_pending_cron(ctx: dict[str, Any]) -> dict[str, Any]:
    """Periodic cron job moving stale `pending_verification` (> 30 min) to `manual_review`."""
    sweep_repo: StaleIssueSweeperRepository | None = ctx.get("sweep_repo")
    if sweep_repo is None:
        return {"movedCount": 0, "pushesEnqueued": 0}
    result = await sweep_stale_pending_issues(repo=sweep_repo)
    return {"movedCount": result.moved_count, "pushesEnqueued": result.pushes_enqueued}


async def cleanup_expired_media_cron(ctx: dict[str, Any]) -> dict[str, Any]:
    """Periodic cron job removing 24 h orphan uploads and 30-day rejected media."""
    cleanup_repo: CleanupRepository | None = ctx.get("cleanup_repo")
    storage: StorageClient | None = ctx.get("storage_client")
    if cleanup_repo is None or storage is None:
        return {"orphansDeleted": 0, "rejectedObjectsDeleted": 0, "errors": 0}
    result = await cleanup_expired_media(repo=cleanup_repo, storage=storage)
    return {
        "orphansDeleted": result.orphans_deleted,
        "rejectedObjectsDeleted": result.rejected_objects_deleted,
        "errors": result.errors,
    }


async def on_worker_startup(ctx: dict[str, Any]) -> None:
    """Initializes Postgres pool, push transport, and storage client for worker tasks."""
    settings: WorkerConfig = ctx.get("settings") or load_config()
    ctx["settings"] = settings
    ctx["push_transport"] = ExpoPushTransport(access_token=settings.get_expo_access_token())

    supabase_url = settings.get_supabase_url()
    service_role_key = settings.get_supabase_service_role_key()
    if supabase_url and service_role_key:
        ctx["storage_client"] = SupabaseStorageClient(
            supabase_url=supabase_url,
            service_role_key=service_role_key,
        )

    db_url = settings.get_database_url()
    if db_url:
        pool = await asyncpg.create_pool(dsn=db_url, min_size=1, max_size=4)
        ctx["db_pool"] = pool
        ctx["outbox_repo"] = AsyncpgOutboxRepository(pool)
        ctx["push_repo"] = AsyncpgPushRepository(pool)
        ctx["sweep_repo"] = AsyncpgStaleIssueSweeperRepository(pool)
        ctx["cleanup_repo"] = AsyncpgCleanupRepository(pool)
        logger.info("worker_db_pool_started")
    else:
        logger.warning("worker_started_without_database_url")


async def on_worker_shutdown(ctx: dict[str, Any]) -> None:
    """Closes the Postgres pool cleanly on worker exit."""
    pool = ctx.pop("db_pool", None)
    for key in ("outbox_repo", "push_repo", "sweep_repo", "cleanup_repo", "storage_client"):
        ctx.pop(key, None)
    if pool is not None:
        await pool.close()
        logger.info("worker_db_pool_closed")


def build_worker_settings(settings: WorkerConfig | None = None) -> type[Any]:
    """Builds an ARQ `WorkerSettings` class respecting AI-022/AI-023 tuning env vars."""
    cfg = settings or load_config()

    class _ConfiguredWorkerSettings:
        functions = [analyze_issue_task, send_push_task, cleanup_media_task]
        cron_jobs = [
            cron(sweep_stale_pending_cron, minute={0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55}),
            cron(cleanup_expired_media_cron, hour={3}, minute={15}),
        ]
        redis_settings = RedisSettings.from_dsn(cfg.get_redis_url())
        max_jobs = cfg.worker_max_jobs
        job_timeout = cfg.job_timeout_s
        poll_delay = cfg.arq_poll_delay_s
        keep_result = 300
        on_startup = on_worker_startup
        on_shutdown = on_worker_shutdown

    _ConfiguredWorkerSettings.__name__ = "WorkerSettings"
    return _ConfiguredWorkerSettings


WorkerSettings = build_worker_settings()
