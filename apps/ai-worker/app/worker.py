"""ARQ worker settings and task entrypoints (TASK-020; pipeline stages added in TASK-021–024)."""

from __future__ import annotations

import logging
from typing import Any

import asyncpg
from arq.connections import RedisSettings

from app.config import WorkerConfig, load_config
from app.outbox import AsyncpgOutboxRepository, OutboxRepository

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
    """ARQ task entrypoint for `analyze_issue` (Stage 1–3 logic arrives in TASK-021–023)."""
    issue_id = payload.get("issueId")
    logger.info("analyze_issue_received outbox_id=%s issue_id=%s", outbox_id, issue_id)
    return await _acknowledge_stub_task(ctx, outbox_id=outbox_id, job_type="analyze_issue")


async def send_push_task(
    ctx: dict[str, Any],
    *,
    outbox_id: int,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """ARQ task entrypoint for `send_push` (Expo push sender arrives in TASK-024)."""
    _ = payload
    return await _acknowledge_stub_task(ctx, outbox_id=outbox_id, job_type="send_push")


async def cleanup_media_task(
    ctx: dict[str, Any],
    *,
    outbox_id: int,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """ARQ task entrypoint for `cleanup_media` (media sweeper arrives in TASK-024)."""
    _ = payload
    return await _acknowledge_stub_task(ctx, outbox_id=outbox_id, job_type="cleanup_media")


async def on_worker_startup(ctx: dict[str, Any]) -> None:
    """Initializes the Postgres pool for worker tasks when `DATABASE_URL` is configured."""
    settings: WorkerConfig = ctx.get("settings") or load_config()
    ctx["settings"] = settings
    db_url = settings.get_database_url()
    if db_url:
        pool = await asyncpg.create_pool(dsn=db_url, min_size=1, max_size=4)
        ctx["db_pool"] = pool
        ctx["outbox_repo"] = AsyncpgOutboxRepository(pool)
        logger.info("worker_db_pool_started")
    else:
        logger.warning("worker_started_without_database_url")


async def on_worker_shutdown(ctx: dict[str, Any]) -> None:
    """Closes the Postgres pool cleanly on worker exit."""
    pool = ctx.pop("db_pool", None)
    ctx.pop("outbox_repo", None)
    if pool is not None:
        await pool.close()
        logger.info("worker_db_pool_closed")


def build_worker_settings(settings: WorkerConfig | None = None) -> type[Any]:
    """Builds an ARQ `WorkerSettings` class respecting AI-022/AI-023 tuning env vars."""
    cfg = settings or load_config()

    class _ConfiguredWorkerSettings:
        functions = [analyze_issue_task, send_push_task, cleanup_media_task]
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
