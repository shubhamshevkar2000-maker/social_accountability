"""FastAPI entrypoint hosting health checks and the Postgres outbox relay (TASK-020)."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from typing import Any

import asyncpg
from arq import create_pool as create_arq_pool
from arq.connections import RedisSettings
from fastapi import FastAPI
from fastapi.responses import JSONResponse

from app.config import WorkerConfig, load_config, sanitize_error_message
from app.outbox import (
    ArqQueueEnqueuer,
    AsyncpgOutboxRepository,
    OutboxRelay,
    OutboxRepository,
    QueueEnqueuer,
)

logger = logging.getLogger(__name__)


async def _default_redis_ping(pool: Any) -> bool:
    if pool is None:
        return False
    try:
        result = await pool.ping()
        return bool(result)
    except Exception:
        return False


def create_app(
    *,
    settings: WorkerConfig | None = None,
    outbox_repo: OutboxRepository | None = None,
    enqueuer: QueueEnqueuer | None = None,
    redis_ping: Callable[[], Awaitable[bool]] | None = None,
) -> FastAPI:
    """Creates the FastAPI AI-worker service with optional injected dependencies for testing."""
    cfg = settings or load_config()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        logging.basicConfig(
            level=cfg.log_level.upper(),
            format="%(asctime)s %(levelname)s %(name)s %(message)s",
        )
        db_pool: Any = None
        arq_pool_holder: dict[str, Any] = {"pool": None}
        repo: OutboxRepository | None = outbox_repo
        queue_enqueuer: QueueEnqueuer | None = enqueuer
        stop_event = asyncio.Event()
        relay_task: asyncio.Task[None] | None = None

        async def ensure_arq_pool() -> Any:
            if arq_pool_holder["pool"] is None:
                arq_pool_holder["pool"] = await create_arq_pool(
                    RedisSettings.from_dsn(cfg.get_redis_url())
                )
            return arq_pool_holder["pool"]

        if repo is None and cfg.get_database_url():
            try:
                db_pool = await asyncpg.create_pool(
                    dsn=cfg.get_database_url(),
                    min_size=1,
                    max_size=4,
                )
                repo = AsyncpgOutboxRepository(db_pool)
            except Exception as exc:
                logger.warning(
                    "db_pool_init_failed error=%s",
                    sanitize_error_message(str(exc)),
                )

        if queue_enqueuer is None and repo is not None:
            # Lazily attempt Redis connection on relay tick so outages never block startup.
            async def _lazy_enqueue(row: Any) -> str:
                pool = await ensure_arq_pool()
                return await ArqQueueEnqueuer(lambda: pool).enqueue(row)

            class _LazyEnqueuer:
                async def enqueue(self, row: Any) -> str:
                    try:
                        return await _lazy_enqueue(row)
                    except Exception:
                        old_pool = arq_pool_holder["pool"]
                        arq_pool_holder["pool"] = None
                        if old_pool is not None:
                            with suppress(Exception):
                                await old_pool.close()
                        raise

            queue_enqueuer = _LazyEnqueuer()

        application.state.repo = repo
        application.state.arq_pool_holder = arq_pool_holder
        application.state.ensure_arq_pool = ensure_arq_pool
        application.state.relay_task = None

        if cfg.enable_relay and repo is not None and queue_enqueuer is not None:
            relay = OutboxRelay(
                repo,
                queue_enqueuer,
                batch_size=cfg.outbox_batch_size,
                poll_interval_s=cfg.outbox_poll_interval_s,
                stuck_enqueued_seconds=cfg.outbox_stuck_enqueued_seconds,
                redis_retry_delay_s=cfg.outbox_redis_retry_delay_s,
                max_attempts=cfg.outbox_max_attempts,
            )
            relay_task = asyncio.create_task(relay.run_forever(stop_event), name="outbox-relay")
            application.state.relay_task = relay_task

        try:
            yield
        finally:
            stop_event.set()
            if relay_task is not None:
                try:
                    await asyncio.wait_for(relay_task, timeout=5.0)
                except (TimeoutError, asyncio.CancelledError):
                    relay_task.cancel()
                    with suppress(asyncio.CancelledError):
                        await relay_task
            application.state.relay_task = None

            pool = arq_pool_holder["pool"]
            arq_pool_holder["pool"] = None
            if pool is not None:
                with suppress(Exception):
                    await pool.close()

            if db_pool is not None:
                with suppress(Exception):
                    await db_pool.close()

    application = FastAPI(
        title="CivicPulse AI Worker",
        version="0.0.0",
        lifespan=lifespan,
    )

    @application.get("/health")
    async def health() -> JSONResponse:
        repo: OutboxRepository | None = getattr(application.state, "repo", outbox_repo)
        db_ok = await repo.ping() if repo is not None else False

        if redis_ping is not None:
            redis_ok = await redis_ping()
        else:
            ensure_pool = getattr(application.state, "ensure_arq_pool", None)
            holder = getattr(application.state, "arq_pool_holder", None)
            pool = holder["pool"] if isinstance(holder, dict) else None
            if pool is None and ensure_pool is not None:
                try:
                    pool = await ensure_pool()
                except Exception:
                    pool = None
            redis_ok = await _default_redis_ping(pool)

        outbox_stats: dict[str, int | float | None] | None = None
        if db_ok and repo is not None:
            try:
                outbox_stats = await repo.get_stats()
            except Exception:
                outbox_stats = None

        relay_task: asyncio.Task[None] | None = getattr(application.state, "relay_task", None)
        relay_running = relay_task is not None and not relay_task.done()
        ok = db_ok and redis_ok

        body: dict[str, Any] = {
            "ok": ok,
            "db": db_ok,
            "redis": redis_ok,
            "relayRunning": relay_running,
            "pollDelayS": cfg.arq_poll_delay_s,
            "outbox": outbox_stats,
        }
        return JSONResponse(status_code=200 if ok else 503, content=body)

    return application


app = create_app()
