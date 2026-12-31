"""End-to-end Stage 1 -> Stage 2 -> Stage 3 pipeline with budget & RPM guards (AI-021–025)."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime
from typing import Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field

from app.config import sanitize_error_message
from app.schemas import CaptureSource, LocationSource, VerificationStatus
from app.stages.analyze import (
    DEFAULT_MAX_TRANSIENT_ATTEMPTS,
    DEFAULT_RETRY_DELAYS_S,
    DEFAULT_TIMEOUT_S,
    PROMPT_VERSION,
    AnalysisError,
    VisionClient,
    analyze_issue,
)
from app.stages.decide import (
    PROTECTED_VERIFICATION_STATUSES,
    DecideRepository,
    run_stage3_decide,
)
from app.stages.gate import GateResult, PhashLookup, run_stage1_gatekeeper
from app.storage import StorageClient

logger = logging.getLogger(__name__)

STAGE1_MODEL_NAME = "stage1_gatekeeper"
STAGE1_PROMPT_VERSION = "stage1_v1"

PipelineStatus = Literal[
    "completed",
    "short_circuited",
    "skipped",
    "budget_exhausted",
    "manual_review",
]


def estimate_cost_usd(
    *,
    prompt_tokens: int | None,
    output_tokens: int | None,
    input_cost_per_million_usd: float = 0.10,
    output_cost_per_million_usd: float = 0.40,
) -> float:
    """Estimates USD cost for one LLM call from token counts (AI-021)."""
    in_tok = max(0, prompt_tokens or 0)
    out_tok = max(0, output_tokens or 0)
    cost = (
        (in_tok / 1_000_000.0) * input_cost_per_million_usd
        + (out_tok / 1_000_000.0) * output_cost_per_million_usd
    )
    return round(cost, 8)


class DailyBudgetGuard:
    """Async per-day USD spend guard driven by `AI_DAILY_BUDGET_USD` (AI-021)."""

    def __init__(
        self,
        daily_limit_usd: float,
        *,
        today_fn: Callable[[], date] | None = None,
    ) -> None:
        self._daily_limit_usd = max(0.0, daily_limit_usd)
        self._today_fn = today_fn or (lambda: datetime.now(UTC).date())
        self._current_day = self._today_fn()
        self._spent_usd = 0.0
        self._lock = asyncio.Lock()

    def _roll_day_if_needed(self) -> None:
        today = self._today_fn()
        if today != self._current_day:
            self._current_day = today
            self._spent_usd = 0.0

    @property
    def spent_usd(self) -> float:
        self._roll_day_if_needed()
        return self._spent_usd

    async def can_spend(self) -> bool:
        async with self._lock:
            self._roll_day_if_needed()
            if self._daily_limit_usd <= 0.0:
                return False
            return self._spent_usd < self._daily_limit_usd

    async def record(self, cost_usd: float) -> float:
        async with self._lock:
            self._roll_day_if_needed()
            self._spent_usd = round(self._spent_usd + max(0.0, cost_usd), 8)
            return self._spent_usd


class TokenBucketRateLimiter:
    """Async token-bucket limiter enforcing `AI_MAX_RPM` below account quota (AI-022)."""

    def __init__(
        self,
        max_rpm: int,
        *,
        clock_fn: Callable[[], float] = time.monotonic,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        if max_rpm < 1:
            raise ValueError("max_rpm must be >= 1")
        self._capacity = float(max_rpm)
        self._refill_per_sec = float(max_rpm) / 60.0
        self._tokens = float(max_rpm)
        self._clock_fn = clock_fn
        self._sleep_fn = sleep_fn
        self._last_refill = clock_fn()
        self._lock = asyncio.Lock()

    async def acquire(self) -> float:
        """Waits until one request token is available; returns total seconds waited."""
        waited = 0.0
        while True:
            async with self._lock:
                now = self._clock_fn()
                elapsed = max(0.0, now - self._last_refill)
                self._tokens = min(self._capacity, self._tokens + elapsed * self._refill_per_sec)
                self._last_refill = now
                if self._tokens >= 1.0:
                    self._tokens -= 1.0
                    return waited
                wait_s = (1.0 - self._tokens) / self._refill_per_sec
            await self._sleep_fn(wait_s)
            waited += wait_s


class PipelineIssueContext(BaseModel):
    """Database state required to run Stage 1–3 for an `analyze_issue` outbox job."""

    model_config = ConfigDict(extra="forbid")

    issue_id: str
    evidence_id: str
    reporter_id: str | None = None
    description: str | None = None
    object_path: str
    location_source: LocationSource
    capture_source: CaptureSource
    verification_status: VerificationStatus


class PipelineRunResult(BaseModel):
    """Summary returned by `run_analyze_pipeline` with telemetry only (no PII/raw content)."""

    model_config = ConfigDict(extra="forbid")

    status: PipelineStatus
    verification_status: VerificationStatus | None = None
    ward_id: str | None = None
    department_id: str | None = None
    blur_path: str | None = None
    public_path: str | None = None
    stage1_code: str | None = None
    model_name: str | None = None
    prompt_tokens: int | None = Field(default=None, ge=0)
    output_tokens: int | None = Field(default=None, ge=0)
    estimated_cost_usd: float = Field(default=0.0, ge=0.0)
    latency_ms: int = Field(default=0, ge=0)
    fast_review_required: bool = False
    error: str | None = None


class PipelineRepository(Protocol):
    """Persistence interface for loading context, Stage 1 short-circuits, and manual fallback."""

    async def load_context(
        self,
        *,
        issue_id: str,
        evidence_id: str | None = None,
    ) -> PipelineIssueContext | None: ...

    async def has_existing_analysis(
        self,
        *,
        evidence_id: str,
        prompt_version: str,
    ) -> bool: ...

    async def persist_stage1_short_circuit(
        self,
        *,
        context: PipelineIssueContext,
        gate_result: GateResult,
    ) -> bool: ...

    async def move_to_manual_review(
        self,
        *,
        issue_id: str,
        internal_reason: str,
    ) -> bool: ...


class AsyncpgPipelineRepository:
    """PostgreSQL implementation for end-to-end `analyze_issue` orchestration."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def load_context(
        self,
        *,
        issue_id: str,
        evidence_id: str | None = None,
    ) -> PipelineIssueContext | None:
        async with self._pool.acquire() as conn:
            if evidence_id is not None:
                row = await conn.fetchrow(
                    """
                    SELECT
                        i.id::text AS issue_id,
                        e.id::text AS evidence_id,
                        i.reporter_id::text AS reporter_id,
                        i.description,
                        e.object_path,
                        i.location_source,
                        e.capture_source,
                        i.verification_status::text AS verification_status
                    FROM issues i
                    JOIN issue_evidence e ON e.issue_id = i.id
                    WHERE i.id = $1::uuid AND e.id = $2::uuid
                    """,
                    issue_id,
                    evidence_id,
                )
            else:
                row = await conn.fetchrow(
                    """
                    SELECT
                        i.id::text AS issue_id,
                        e.id::text AS evidence_id,
                        i.reporter_id::text AS reporter_id,
                        i.description,
                        e.object_path,
                        i.location_source,
                        e.capture_source,
                        i.verification_status::text AS verification_status
                    FROM issues i
                    JOIN issue_evidence e ON e.issue_id = i.id
                    WHERE i.id = $1::uuid AND e.kind = 'original'
                    ORDER BY e.created_at DESC
                    LIMIT 1
                    """,
                    issue_id,
                )
        if row is None:
            return None
        return PipelineIssueContext(
            issue_id=str(row["issue_id"]),
            evidence_id=str(row["evidence_id"]),
            reporter_id=str(row["reporter_id"]) if row["reporter_id"] is not None else None,
            description=str(row["description"]) if row["description"] is not None else None,
            object_path=str(row["object_path"]),
            location_source=LocationSource(str(row["location_source"])),
            capture_source=CaptureSource(str(row["capture_source"])),
            verification_status=VerificationStatus(str(row["verification_status"])),
        )

    async def has_existing_analysis(
        self,
        *,
        evidence_id: str,
        prompt_version: str,
    ) -> bool:
        """Early AI-024 idempotency check so redeliveries never burn a second Gemini call."""
        async with self._pool.acquire() as conn:
            found = await conn.fetchval(
                """
                SELECT 1
                FROM ai_analyses
                WHERE evidence_id = $1::uuid AND prompt_version = $2
                LIMIT 1
                """,
                evidence_id,
                prompt_version,
            )
        return found is not None

    async def persist_stage1_short_circuit(
        self,
        *,
        context: PipelineIssueContext,
        gate_result: GateResult,
    ) -> bool:
        target_status = (
            VerificationStatus.rejected
            if gate_result.decision == "rejected"
            else VerificationStatus.flagged
        )
        public_note = (
            gate_result.reason
            if target_status == VerificationStatus.rejected and gate_result.reason
            else (
                "Not accepted after photo checks"
                if target_status == VerificationStatus.rejected
                else (gate_result.reason or "Pending moderator review")
            )
        )
        rejection_reason = (
            gate_result.reason if target_status == VerificationStatus.rejected else None
        )
        audit_payload = {
            "code": gate_result.code,
            "reason": gate_result.reason,
            "laplacian_variance": gate_result.laplacian_variance,
            "mean_luminance": gate_result.mean_luminance,
            "p95_luminance": gate_result.p95_luminance,
            "matched_evidence_id": gate_result.matched_evidence_id,
            "matched_distance": gate_result.matched_distance,
        }

        async with self._pool.acquire() as conn, conn.transaction():
            issue_row = await conn.fetchrow(
                """
                SELECT
                    reporter_id::text AS reporter_id,
                    verification_status::text AS verification_status
                FROM issues
                WHERE id = $1::uuid
                FOR UPDATE
                """,
                context.issue_id,
            )
            if issue_row is None:
                return False
            current_status = VerificationStatus(str(issue_row["verification_status"]))
            if current_status in PROTECTED_VERIFICATION_STATUSES:
                return False

            inserted_id = await conn.fetchval(
                """
                INSERT INTO ai_analyses (
                    issue_id, evidence_id, model, prompt_version,
                    result, gate_outcome, latency_ms, error
                )
                VALUES (
                    $1::uuid, $2::uuid, $3, $4,
                    $5::jsonb, $6::verification_status, 0, NULL
                )
                ON CONFLICT (evidence_id, prompt_version) DO NOTHING
                RETURNING id::text
                """,
                context.issue_id,
                context.evidence_id,
                STAGE1_MODEL_NAME,
                STAGE1_PROMPT_VERSION,
                json.dumps(audit_payload),
                target_status.value,
            )
            if inserted_id is None:
                return False

            await conn.execute(
                """
                UPDATE issues
                SET verification_status = $2::verification_status,
                    rejection_reason = COALESCE($3, rejection_reason)
                WHERE id = $1::uuid
                """,
                context.issue_id,
                target_status.value,
                rejection_reason,
            )
            await conn.execute(
                """
                UPDATE issue_evidence
                SET blur_path = COALESCE($2, blur_path),
                    phash = COALESCE($3::text::bit(64), phash),
                    public_path = NULL
                WHERE id = $1::uuid
                """,
                context.evidence_id,
                gate_result.blur_path,
                gate_result.phash_bits,
            )
            await conn.execute(
                """
                INSERT INTO issue_status_logs (
                    issue_id, actor_id, actor_type, from_status, to_status,
                    public_note, internal_note
                )
                VALUES ($1::uuid, NULL, 'ai', $2, $3, $4, $5)
                """,
                context.issue_id,
                current_status.value,
                target_status.value,
                public_note,
                gate_result.code,
            )

            reporter_id = (
                str(issue_row["reporter_id"]) if issue_row["reporter_id"] is not None else None
            )
            if reporter_id is not None:
                await conn.execute(
                    """
                    INSERT INTO job_outbox (job_type, payload, status)
                    VALUES ('send_push', $1::jsonb, 'pending')
                    """,
                    json.dumps(
                        {
                            "issueId": context.issue_id,
                            "userId": reporter_id,
                            "event": target_status.value,
                        }
                    ),
                )
            return True

    async def move_to_manual_review(
        self,
        *,
        issue_id: str,
        internal_reason: str,
    ) -> bool:
        safe_reason = sanitize_error_message(internal_reason)
        async with self._pool.acquire() as conn, conn.transaction():
            issue_row = await conn.fetchrow(
                """
                SELECT
                    reporter_id::text AS reporter_id,
                    verification_status::text AS verification_status
                FROM issues
                WHERE id = $1::uuid
                FOR UPDATE
                """,
                issue_id,
            )
            if issue_row is None:
                return False
            current_status = VerificationStatus(str(issue_row["verification_status"]))
            if current_status != VerificationStatus.pending_verification:
                return False

            await conn.execute(
                """
                UPDATE issues
                SET verification_status = 'manual_review'
                WHERE id = $1::uuid
                """,
                issue_id,
            )
            await conn.execute(
                """
                INSERT INTO issue_status_logs (
                    issue_id, actor_id, actor_type, from_status, to_status,
                    public_note, internal_note
                )
                VALUES (
                    $1::uuid, NULL, 'system', 'pending_verification', 'manual_review',
                    'Queued for manual review', $2
                )
                """,
                issue_id,
                safe_reason,
            )
            reporter_id = (
                str(issue_row["reporter_id"]) if issue_row["reporter_id"] is not None else None
            )
            if reporter_id is not None:
                await conn.execute(
                    """
                    INSERT INTO job_outbox (job_type, payload, status)
                    VALUES ('send_push', $1::jsonb, 'pending')
                    """,
                    json.dumps(
                        {
                            "issueId": issue_id,
                            "userId": reporter_id,
                            "event": "manual_review",
                        }
                    ),
                )
            return True


async def run_analyze_pipeline(
    *,
    issue_id: str,
    evidence_id: str | None = None,
    model_name: str,
    storage: StorageClient,
    pipeline_repo: PipelineRepository,
    decide_repo: DecideRepository,
    vision_client: VisionClient,
    phash_lookup: PhashLookup | None = None,
    budget_guard: DailyBudgetGuard | None = None,
    rate_limiter: TokenBucketRateLimiter | None = None,
    prompt_version: str = PROMPT_VERSION,
    timeout_s: float = DEFAULT_TIMEOUT_S,
    max_transient_attempts: int = DEFAULT_MAX_TRANSIENT_ATTEMPTS,
    retry_delays_s: tuple[float, ...] = DEFAULT_RETRY_DELAYS_S,
    input_cost_per_million_usd: float = 0.10,
    output_cost_per_million_usd: float = 0.40,
    sleep_fn: Callable[[float], Awaitable[None]] | None = None,
) -> PipelineRunResult:
    """Executes Stage 1 -> Budget/RPM -> Stage 2 -> Stage 3 without logging PII or keys."""
    started = time.perf_counter()
    context = await pipeline_repo.load_context(issue_id=issue_id, evidence_id=evidence_id)
    if context is None:
        return PipelineRunResult(status="skipped")

    if context.verification_status in PROTECTED_VERIFICATION_STATUSES:
        return PipelineRunResult(
            status="skipped",
            verification_status=context.verification_status,
        )

    # AI-024: exit early on redelivered jobs before Stage 1 upload or Stage 2 LLM spend.
    if await pipeline_repo.has_existing_analysis(
        evidence_id=context.evidence_id,
        prompt_version=prompt_version,
    ):
        return PipelineRunResult(
            status="skipped",
            verification_status=context.verification_status,
        )

    # Stage 1: Gatekeeper (AI-004–008) — always runs before Gemini.
    gate_result = await run_stage1_gatekeeper(
        evidence_id=context.evidence_id,
        object_path=context.object_path,
        uploader_id=context.reporter_id,
        storage=storage,
        phash_lookup=phash_lookup,
    )
    if gate_result.decision != "pass":
        applied = await pipeline_repo.persist_stage1_short_circuit(
            context=context,
            gate_result=gate_result,
        )
        target_status = (
            VerificationStatus.rejected
            if gate_result.decision == "rejected"
            else VerificationStatus.flagged
        )
        elapsed_ms = max(0, int((time.perf_counter() - started) * 1000))
        logger.info(
            "pipeline_stage1_short_circuit issue_id=%s decision=%s code=%s applied=%s "
            "latency_ms=%s",
            context.issue_id,
            gate_result.decision,
            gate_result.code,
            applied,
            elapsed_ms,
        )
        return PipelineRunResult(
            status="short_circuited" if applied else "skipped",
            verification_status=target_status if applied else context.verification_status,
            blur_path=gate_result.blur_path,
            stage1_code=gate_result.code,
            latency_ms=elapsed_ms,
        )

    # AI-021: Daily USD budget cap check before calling Gemini.
    if budget_guard is not None and not await budget_guard.can_spend():
        await pipeline_repo.move_to_manual_review(
            issue_id=context.issue_id,
            internal_reason="daily_budget_exhausted",
        )
        elapsed_ms = max(0, int((time.perf_counter() - started) * 1000))
        logger.warning(
            "pipeline_budget_exhausted issue_id=%s latency_ms=%s",
            context.issue_id,
            elapsed_ms,
        )
        return PipelineRunResult(
            status="budget_exhausted",
            verification_status=VerificationStatus.manual_review,
            blur_path=gate_result.blur_path,
            latency_ms=elapsed_ms,
        )

    # AI-022: Token bucket rate limiter.
    if rate_limiter is not None:
        await rate_limiter.acquire()

    # Stage 2: Gemini Vision Analysis (AI-001–003, AI-009–011, AI-023).
    if not gate_result.sanitized_jpeg:
        await pipeline_repo.move_to_manual_review(
            issue_id=context.issue_id,
            internal_reason="missing_sanitized_jpeg",
        )
        return PipelineRunResult(
            status="manual_review",
            verification_status=VerificationStatus.manual_review,
            blur_path=gate_result.blur_path,
            error="missing_sanitized_jpeg",
        )

    try:
        outcome = await analyze_issue(
            image_jpeg=gate_result.sanitized_jpeg,
            description=context.description,
            model_name=model_name,
            vision_client=vision_client,
            prompt_version=prompt_version,
            timeout_s=timeout_s,
            max_transient_attempts=max_transient_attempts,
            retry_delays_s=retry_delays_s,
            sleep_fn=sleep_fn or asyncio.sleep,
        )
    except AnalysisError as exc:
        safe_err = sanitize_error_message(str(exc))
        await pipeline_repo.move_to_manual_review(
            issue_id=context.issue_id,
            internal_reason=safe_err,
        )
        elapsed_ms = max(0, int((time.perf_counter() - started) * 1000))
        logger.warning(
            "pipeline_stage2_exhausted issue_id=%s model=%s latency_ms=%s error=%s",
            context.issue_id,
            model_name,
            elapsed_ms,
            safe_err,
        )
        return PipelineRunResult(
            status="manual_review",
            verification_status=VerificationStatus.manual_review,
            blur_path=gate_result.blur_path,
            model_name=model_name,
            latency_ms=elapsed_ms,
            error=safe_err,
        )

    cost_usd = estimate_cost_usd(
        prompt_tokens=outcome.prompt_tokens,
        output_tokens=outcome.output_tokens,
        input_cost_per_million_usd=input_cost_per_million_usd,
        output_cost_per_million_usd=output_cost_per_million_usd,
    )
    if budget_guard is not None:
        await budget_guard.record(cost_usd)

    # Stage 3: Gating, deterministic DB routing, media publish & atomic commit (AI-012–016).
    persisted = await run_stage3_decide(
        issue_id=context.issue_id,
        evidence_id=context.evidence_id,
        location_source=context.location_source,
        capture_source=context.capture_source,
        outcome=outcome,
        sanitized_jpeg=gate_result.sanitized_jpeg,
        blur_path=gate_result.blur_path,
        phash_bits=gate_result.phash_bits,
        storage=storage,
        repo=decide_repo,
    )
    elapsed_ms = max(0, int((time.perf_counter() - started) * 1000))
    logger.info(
        "pipeline_complete issue_id=%s stage=decide status=%s applied=%s skipped=%s "
        "model=%s prompt_tokens=%s output_tokens=%s cost_usd=%.6f latency_ms=%s",
        context.issue_id,
        persisted.verification_status.value,
        persisted.applied,
        persisted.skipped_reason,
        outcome.model_name,
        outcome.prompt_tokens,
        outcome.output_tokens,
        cost_usd,
        elapsed_ms,
    )
    return PipelineRunResult(
        status="completed" if persisted.applied else "skipped",
        verification_status=persisted.verification_status,
        ward_id=persisted.ward_id,
        department_id=persisted.department_id,
        blur_path=gate_result.blur_path,
        public_path=persisted.public_path,
        model_name=outcome.model_name,
        prompt_tokens=outcome.prompt_tokens,
        output_tokens=outcome.output_tokens,
        estimated_cost_usd=cost_usd,
        latency_ms=elapsed_ms,
        fast_review_required=persisted.fast_review_required,
    )
