"""Stage 3: Gating, deterministic routing, media publish, and atomic commit (AI-012–AI-016)."""

from __future__ import annotations

import json
from typing import Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict

from app.schemas import (
    AnalysisOutcome,
    CaptureSource,
    Category,
    CivicAnalysisResult,
    LocationSource,
    VerificationStatus,
)
from app.storage import StorageClient, build_public_object_path

HIGH_CONFIDENCE_THRESHOLD = 0.80
COMMUNITY_CONFIDENCE_THRESHOLD = 0.50
FAST_REVIEW_SEVERITY_THRESHOLD = 4

PROTECTED_VERIFICATION_STATUSES: frozenset[VerificationStatus] = frozenset(
    {
        VerificationStatus.moderator_verified,
        VerificationStatus.community_verified,
    }
)

PUBLIC_MEDIA_STATUSES: frozenset[VerificationStatus] = frozenset(
    {
        VerificationStatus.ai_verified,
        VerificationStatus.community_verified,
        VerificationStatus.moderator_verified,
        VerificationStatus.needs_community_verification,
    }
)

SkipReason = Literal["already_analyzed", "protected_state"]


class GateDecisionResult(BaseModel):
    """Deterministic Stage 3 gating output before DB routing and persistence (AI-012–015)."""

    model_config = ConfigDict(extra="forbid")

    verification_status: VerificationStatus
    should_route: bool
    fast_review_required: bool
    publish_public_media: bool
    rejection_reason: str | None = None
    public_note: str


class IssueSnapshot(BaseModel):
    """Locked `issues` row state needed for Stage 3 routing & state guards."""

    model_config = ConfigDict(extra="forbid")

    issue_id: str
    reporter_id: str | None = None
    ward_id: str | None = None
    department_id: str | None = None
    verification_status: VerificationStatus
    location_source: LocationSource


class Stage3PersistResult(BaseModel):
    """Result of executing Stage 3 gating, routing, media publish, and atomic commit."""

    model_config = ConfigDict(extra="forbid")

    applied: bool
    skipped_reason: SkipReason | None = None
    verification_status: VerificationStatus
    ward_id: str | None = None
    department_id: str | None = None
    public_path: str | None = None
    fast_review_required: bool = False
    push_enqueued: bool = False


class DecideRepository(Protocol):
    """Injectable DB persistence boundary for Stage 3 (offline unit tests + asyncpg live)."""

    async def apply_decision_tx(
        self,
        *,
        issue_id: str,
        evidence_id: str,
        outcome: AnalysisOutcome,
        decision: GateDecisionResult,
        public_path: str | None,
        blur_path: str | None,
        phash_bits: str | None,
    ) -> Stage3PersistResult: ...

    async def can_publish_public_media(
        self,
        *,
        issue_id: str,
        evidence_id: str,
        prompt_version: str,
    ) -> bool: ...


def should_publish_public_media(
    verification_status: VerificationStatus,
    contains_pii: bool,
) -> bool:
    """Returns True only when EXIF-stripped media may be published publicly (AI-015)."""
    if contains_pii:
        return False
    return verification_status in PUBLIC_MEDIA_STATUSES


def _build_public_note(status: VerificationStatus) -> str:
    if status == VerificationStatus.ai_verified:
        return "Verified by automated review"
    if status == VerificationStatus.needs_community_verification:
        return "Awaiting community verification"
    if status == VerificationStatus.rejected:
        return "Not accepted after automated review"
    return "Pending moderator review"


def evaluate_gating_decision(
    *,
    analysis: CivicAnalysisResult,
    location_source: LocationSource,
    capture_source: CaptureSource,
) -> GateDecisionResult:
    """Evaluates AI-012 gating table strictly in spec order, plus AI-014 and AI-015 flags.

    Order (docs/04 AI-012):
    1. `is_screen_or_edited` or not `is_valid_civic_issue`:
       `rejected` if `confidence >= 0.80`, else `flagged`. Route: False.
    2. `confidence >= 0.80` and `location_source == gps` and `capture_source == camera`:
       `ai_verified`. Route: True.
    3. `confidence >= 0.50`:
       `needs_community_verification`. Route: False.
    4. Otherwise:
       `flagged`. Route: False.
    """
    rejection_reason: str | None = None
    if analysis.is_screen_or_edited or not analysis.is_valid_civic_issue:
        if analysis.confidence >= HIGH_CONFIDENCE_THRESHOLD:
            status = VerificationStatus.rejected
            rejection_reason = (
                analysis.rejection_reason.strip()
                if analysis.rejection_reason and analysis.rejection_reason.strip()
                else "Photo did not show a verifiable civic issue"
            )
        else:
            status = VerificationStatus.flagged
            rejection_reason = (
                analysis.rejection_reason.strip()
                if analysis.rejection_reason and analysis.rejection_reason.strip()
                else None
            )
        should_route = False
    elif (
        analysis.confidence >= HIGH_CONFIDENCE_THRESHOLD
        and location_source == LocationSource.gps
        and capture_source == CaptureSource.camera
    ):
        status = VerificationStatus.ai_verified
        should_route = True
    elif analysis.confidence >= COMMUNITY_CONFIDENCE_THRESHOLD:
        status = VerificationStatus.needs_community_verification
        should_route = False
    else:
        status = VerificationStatus.flagged
        should_route = False

    fast_review = (
        analysis.severity_score >= FAST_REVIEW_SEVERITY_THRESHOLD
        and status != VerificationStatus.rejected
    )
    publish_public = should_publish_public_media(status, analysis.contains_pii)

    return GateDecisionResult(
        verification_status=status,
        should_route=should_route,
        fast_review_required=fast_review,
        publish_public_media=publish_public,
        rejection_reason=rejection_reason,
        public_note=_build_public_note(status),
    )


class AsyncpgDecideRepository:
    """Transactional PostgreSQL persistence for Stage 3 (AI-013, AI-016, AI-024, DB-011)."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def can_publish_public_media(
        self,
        *,
        issue_id: str,
        evidence_id: str,
        prompt_version: str,
    ) -> bool:
        """Pre-flight guard preventing redundant public uploads on retries or protected issues."""
        async with self._pool.acquire() as conn:
            existing = await conn.fetchval(
                """
                SELECT 1
                FROM ai_analyses
                WHERE evidence_id = $1::uuid AND prompt_version = $2
                LIMIT 1
                """,
                evidence_id,
                prompt_version,
            )
            if existing is not None:
                return False
            current_status = await conn.fetchval(
                "SELECT verification_status::text FROM issues WHERE id = $1::uuid",
                issue_id,
            )
            if current_status is None:
                return False
            return VerificationStatus(str(current_status)) not in PROTECTED_VERIFICATION_STATUSES

    async def apply_decision_tx(
        self,
        *,
        issue_id: str,
        evidence_id: str,
        outcome: AnalysisOutcome,
        decision: GateDecisionResult,
        public_path: str | None,
        blur_path: str | None,
        phash_bits: str | None,
    ) -> Stage3PersistResult:
        analysis = outcome.result
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                # AI-024: idempotency guard on unique (evidence_id, prompt_version).
                already = await conn.fetchrow(
                    """
                    SELECT gate_outcome::text AS gate_outcome
                    FROM ai_analyses
                    WHERE evidence_id = $1::uuid AND prompt_version = $2
                    """,
                    evidence_id,
                    outcome.prompt_version,
                )
                if already is not None:
                    return Stage3PersistResult(
                        applied=False,
                        skipped_reason="already_analyzed",
                        verification_status=VerificationStatus(str(already["gate_outcome"])),
                        fast_review_required=False,
                        push_enqueued=False,
                    )

                # Lock target issue row to prevent racing with moderator or community verification.
                issue_row = await conn.fetchrow(
                    """
                    SELECT
                        id::text AS issue_id,
                        reporter_id::text AS reporter_id,
                        ward_id::text AS ward_id,
                        department_id::text AS department_id,
                        verification_status::text AS verification_status
                    FROM issues
                    WHERE id = $1::uuid
                    FOR UPDATE
                    """,
                    issue_id,
                )
                if issue_row is None:
                    raise LookupError(f"Issue {issue_id} not found for Stage 3 commit")

                current_status = VerificationStatus(str(issue_row["verification_status"]))
                current_ward_id: str | None = (
                    str(issue_row["ward_id"]) if issue_row["ward_id"] is not None else None
                )
                current_dept_id: str | None = (
                    str(issue_row["department_id"])
                    if issue_row["department_id"] is not None
                    else None
                )
                reporter_id: str | None = (
                    str(issue_row["reporter_id"])
                    if issue_row["reporter_id"] is not None
                    else None
                )

                # Insert AI audit record first (ON CONFLICT handles concurrent redeliveries).
                inserted_id = await conn.fetchval(
                    """
                    INSERT INTO ai_analyses (
                        issue_id, evidence_id, model, prompt_version,
                        result, gate_outcome, latency_ms, error
                    )
                    VALUES (
                        $1::uuid, $2::uuid, $3, $4,
                        $5::jsonb, $6::verification_status, $7, NULL
                    )
                    ON CONFLICT (evidence_id, prompt_version) DO NOTHING
                    RETURNING id::text
                    """,
                    issue_id,
                    evidence_id,
                    outcome.model_name,
                    outcome.prompt_version,
                    json.dumps(analysis.model_dump(mode="json")),
                    decision.verification_status.value,
                    outcome.latency_ms,
                )
                if inserted_id is None:
                    return Stage3PersistResult(
                        applied=False,
                        skipped_reason="already_analyzed",
                        verification_status=current_status,
                        ward_id=current_ward_id,
                        department_id=current_dept_id,
                        fast_review_required=False,
                        push_enqueued=False,
                    )

                # AI-016: never overwrite a moderator decision or community_verified state.
                if current_status in PROTECTED_VERIFICATION_STATUSES:
                    return Stage3PersistResult(
                        applied=False,
                        skipped_reason="protected_state",
                        verification_status=current_status,
                        ward_id=current_ward_id,
                        department_id=current_dept_id,
                        fast_review_required=False,
                        push_enqueued=False,
                    )

                # AI-013: reuse ward_id resolved in POST /issues; fallback ST_Covers only if null.
                effective_ward_id = current_ward_id
                if effective_ward_id is None:
                    looked_up_ward = await conn.fetchval(
                        """
                        SELECT w.id::text
                        FROM wards w
                        JOIN issues i ON i.id = $1::uuid
                        WHERE ST_Covers(w.boundary, i.location)
                        LIMIT 1
                        """,
                        issue_id,
                    )
                    effective_ward_id = str(looked_up_ward) if looked_up_ward is not None else None

                # AI-013 / Hard Rule #9: deterministic DB routing lookup only (never from model).
                effective_dept_id = current_dept_id
                if decision.should_route:
                    if effective_ward_id is not None:
                        routed_dept = await conn.fetchval(
                            """
                            SELECT department_id::text
                            FROM department_routing_rules
                            WHERE ward_id = $1::uuid AND category = $2::issue_category
                            LIMIT 1
                            """,
                            effective_ward_id,
                            analysis.category.value,
                        )
                        effective_dept_id = str(routed_dept) if routed_dept is not None else None
                    else:
                        effective_dept_id = None

                await conn.execute(
                    """
                    UPDATE issues
                    SET ward_id = COALESCE(ward_id, $2::uuid),
                        department_id = $3::uuid,
                        category = $4::issue_category,
                        verification_status = $5::verification_status,
                        severity = $6,
                        confidence = $7,
                        summary = $8,
                        suggested_action = $9,
                        rejection_reason = $10
                    WHERE id = $1::uuid
                    """,
                    issue_id,
                    effective_ward_id,
                    effective_dept_id,
                    analysis.category.value,
                    decision.verification_status.value,
                    analysis.severity_score,
                    analysis.confidence,
                    analysis.short_summary,
                    analysis.suggested_action,
                    decision.rejection_reason,
                )

                safe_public_path = (
                    public_path
                    if decision.publish_public_media and not analysis.contains_pii
                    else None
                )
                await conn.execute(
                    """
                    UPDATE issue_evidence
                    SET contains_pii = $2,
                        phash = COALESCE($3::text::bit(64), phash),
                        blur_path = COALESCE($4, blur_path),
                        public_path = CASE
                            WHEN $2 = true THEN NULL
                            ELSE COALESCE($5, public_path)
                        END
                    WHERE id = $1::uuid
                    """,
                    evidence_id,
                    analysis.contains_pii,
                    phash_bits,
                    blur_path,
                    safe_public_path,
                )

                internal_note = (
                    "fast_review_required=true" if decision.fast_review_required else None
                )
                await conn.execute(
                    """
                    INSERT INTO issue_status_logs (
                        issue_id, actor_id, actor_type, from_status, to_status,
                        public_note, internal_note
                    )
                    VALUES ($1::uuid, NULL, 'ai', $2, $3, $4, $5)
                    """,
                    issue_id,
                    current_status.value,
                    decision.verification_status.value,
                    decision.public_note,
                    internal_note,
                )

                push_enqueued = False
                if reporter_id is not None:
                    push_payload = {
                        "issue_id": issue_id,
                        "user_id": reporter_id,
                        "event": "ai_decision",
                        "verification_status": decision.verification_status.value,
                        "category": analysis.category.value,
                        "severity": analysis.severity_score,
                        "fast_review": decision.fast_review_required,
                    }
                    await conn.execute(
                        """
                        INSERT INTO job_outbox (job_type, payload, status)
                        VALUES ('send_push', $1::jsonb, 'pending')
                        """,
                        json.dumps(push_payload),
                    )
                    push_enqueued = True

                return Stage3PersistResult(
                    applied=True,
                    skipped_reason=None,
                    verification_status=decision.verification_status,
                    ward_id=effective_ward_id,
                    department_id=effective_dept_id,
                    public_path=safe_public_path,
                    fast_review_required=decision.fast_review_required,
                    push_enqueued=push_enqueued,
                )


def resolve_department_code_for_category(category: Category) -> None:
    """Deliberately disallowed helper stub documenting Hard Rule #9: route via DB only."""
    raise RuntimeError(
        f"Static category-to-department mapping for {category.value} is prohibited; "
        "use department_routing_rules lookup in PostgreSQL."
    )


async def run_stage3_decide(
    *,
    issue_id: str,
    evidence_id: str,
    location_source: LocationSource,
    capture_source: CaptureSource,
    outcome: AnalysisOutcome,
    sanitized_jpeg: bytes | None,
    blur_path: str | None,
    phash_bits: str | None,
    storage: StorageClient,
    repo: DecideRepository,
) -> Stage3PersistResult:
    """Evaluates AI-012, uploads non-PII `public_path` if allowed, and commits atomically."""
    decision = evaluate_gating_decision(
        analysis=outcome.result,
        location_source=location_source,
        capture_source=capture_source,
    )

    uploaded_public_path: str | None = None
    if decision.publish_public_media and sanitized_jpeg:
        allowed_to_publish = await repo.can_publish_public_media(
            issue_id=issue_id,
            evidence_id=evidence_id,
            prompt_version=outcome.prompt_version,
        )
        if allowed_to_publish:
            target_path = build_public_object_path(evidence_id)
            uploaded_public_path = await storage.upload_public(
                target_path,
                sanitized_jpeg,
                content_type="image/jpeg",
            )

    try:
        result = await repo.apply_decision_tx(
            issue_id=issue_id,
            evidence_id=evidence_id,
            outcome=outcome,
            decision=decision,
            public_path=uploaded_public_path,
            blur_path=blur_path,
            phash_bits=phash_bits,
        )
    except Exception:
        if uploaded_public_path is not None:
            try:
                await storage.delete_public(uploaded_public_path)
            except Exception:
                pass
        raise

    # If DB transaction skipped due to a concurrent protected/already-analyzed state,
    # remove the public copy we just uploaded so nothing unapproved stays public.
    if not result.applied and uploaded_public_path is not None:
        try:
            await storage.delete_public(uploaded_public_path)
        except Exception:
            pass

    return result
