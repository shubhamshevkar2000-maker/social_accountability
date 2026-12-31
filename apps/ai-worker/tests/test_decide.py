"""Table-driven offline unit tests for Stage 3 gating & media publish (AI-012–AI-016)."""

from __future__ import annotations

import pytest

from app.schemas import (
    AnalysisOutcome,
    CaptureSource,
    Category,
    CivicAnalysisResult,
    LocationSource,
    VerificationStatus,
)
from app.stages.decide import (
    GateDecisionResult,
    Stage3PersistResult,
    evaluate_gating_decision,
    resolve_department_code_for_category,
    run_stage3_decide,
    should_publish_public_media,
)
from app.storage import build_public_object_path

SAN_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\xff\xd9"


def _analysis(
    *,
    is_valid: bool = True,
    is_screen: bool = False,
    rejection_reason: str | None = None,
    category: Category = Category.pothole,
    severity: int = 3,
    confidence: float = 0.90,
    contains_pii: bool = False,
) -> CivicAnalysisResult:
    return CivicAnalysisResult(
        is_valid_civic_issue=is_valid,
        is_screen_or_edited=is_screen,
        rejection_reason=rejection_reason,
        category=category,
        severity_score=severity,
        confidence=confidence,
        short_summary="Civic issue observed on public road.",
        suggested_action="Inspect and address issue.",
        contains_pii=contains_pii,
    )


def _outcome(analysis: CivicAnalysisResult) -> AnalysisOutcome:
    return AnalysisOutcome(
        result=analysis,
        model_name="gemini-3.5-flash-lite",
        prompt_version="civic_v1",
        prompt_tokens=200,
        output_tokens=50,
        total_tokens=250,
        latency_ms=420,
        attempts=1,
    )


class _FakeStorage:
    def __init__(self) -> None:
        self.private_objects: dict[str, bytes] = {}
        self.public_objects: dict[str, bytes] = {}
        self.deleted_public: list[str] = []

    async def download_private(self, object_path: str) -> bytes:
        return self.private_objects[object_path]

    async def upload_private(
        self, object_path: str, data: bytes, content_type: str = "image/jpeg"
    ) -> str:
        self.private_objects[object_path] = data
        return object_path

    async def delete_private(self, object_path: str) -> None:
        self.private_objects.pop(object_path, None)

    async def upload_public(
        self, object_path: str, data: bytes, content_type: str = "image/jpeg"
    ) -> str:
        assert content_type == "image/jpeg"
        self.public_objects[object_path] = data
        return object_path

    async def delete_public(self, object_path: str) -> None:
        self.public_objects.pop(object_path, None)
        self.deleted_public.append(object_path)


class _FakeRepo:
    def __init__(
        self,
        *,
        can_publish: bool = True,
        persist_result: Stage3PersistResult | None = None,
        fail_with: Exception | None = None,
    ) -> None:
        self.can_publish = can_publish
        self.persist_result = persist_result
        self.fail_with = fail_with
        self.calls: list[dict[str, object]] = []

    async def can_publish_public_media(
        self, *, issue_id: str, evidence_id: str, prompt_version: str
    ) -> bool:
        return self.can_publish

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
        self.calls.append(
            {
                "issue_id": issue_id,
                "evidence_id": evidence_id,
                "decision": decision,
                "public_path": public_path,
                "blur_path": blur_path,
                "phash_bits": phash_bits,
            }
        )
        if self.fail_with is not None:
            raise self.fail_with
        if self.persist_result is not None:
            return self.persist_result
        return Stage3PersistResult(
            applied=True,
            verification_status=decision.verification_status,
            public_path=public_path,
            fast_review_required=decision.fast_review_required,
            push_enqueued=True,
        )


# --- Table-driven AI-012 / AI-014 / AI-015 gating matrix ---


@pytest.mark.parametrize(
    (
        "is_valid",
        "is_screen",
        "confidence",
        "location_source",
        "capture_source",
        "severity",
        "contains_pii",
        "expected_status",
        "expected_route",
        "expected_fast_review",
        "expected_publish",
    ),
    [
        # Row 1a: screen/edited with confidence >= 0.80 -> rejected, never routed, never public
        (
            True,
            True,
            0.95,
            LocationSource.gps,
            CaptureSource.camera,
            5,
            False,
            VerificationStatus.rejected,
            False,
            False,
            False,
        ),
        # Row 1b: invalid photo at exact 0.80 boundary -> rejected
        (
            False,
            False,
            0.80,
            LocationSource.gps,
            CaptureSource.camera,
            2,
            False,
            VerificationStatus.rejected,
            False,
            False,
            False,
        ),
        # Row 1c: invalid photo below 0.80 -> flagged, fast review if severity >= 4
        (
            False,
            False,
            0.79,
            LocationSource.gps,
            CaptureSource.camera,
            4,
            False,
            VerificationStatus.flagged,
            False,
            True,
            False,
        ),
        # Row 2a: valid, >= 0.80, gps + camera -> ai_verified, routed, published when no PII
        (
            True,
            False,
            0.93,
            LocationSource.gps,
            CaptureSource.camera,
            5,
            False,
            VerificationStatus.ai_verified,
            True,
            True,
            True,
        ),
        # Row 2b: valid, exact 0.80, gps + camera, contains PII -> ai_verified, NO public media
        (
            True,
            False,
            0.80,
            LocationSource.gps,
            CaptureSource.camera,
            3,
            True,
            VerificationStatus.ai_verified,
            True,
            False,
            False,
        ),
        # Row 2c: valid, >= 0.80, manual pin -> downgraded to needs_community_verification
        (
            True,
            False,
            0.95,
            LocationSource.manual,
            CaptureSource.camera,
            3,
            False,
            VerificationStatus.needs_community_verification,
            False,
            False,
            True,
        ),
        # Row 2d: valid, >= 0.80, gallery upload -> downgraded to needs_community_verification
        (
            True,
            False,
            0.95,
            LocationSource.gps,
            CaptureSource.gallery,
            3,
            False,
            VerificationStatus.needs_community_verification,
            False,
            False,
            True,
        ),
        # Row 3a: valid, 0.64 confidence -> needs_community_verification, published if no PII
        (
            True,
            False,
            0.64,
            LocationSource.gps,
            CaptureSource.camera,
            3,
            False,
            VerificationStatus.needs_community_verification,
            False,
            False,
            True,
        ),
        # Row 3b: valid, exact 0.50 confidence, PII -> needs_community_verification, NO public
        (
            True,
            False,
            0.50,
            LocationSource.gps,
            CaptureSource.camera,
            4,
            True,
            VerificationStatus.needs_community_verification,
            False,
            True,
            False,
        ),
        # Row 4: valid, < 0.50 confidence -> flagged, never routed, never public
        (
            True,
            False,
            0.49,
            LocationSource.gps,
            CaptureSource.camera,
            2,
            False,
            VerificationStatus.flagged,
            False,
            False,
            False,
        ),
    ],
)
def test_evaluate_gating_decision_table(
    is_valid: bool,
    is_screen: bool,
    confidence: float,
    location_source: LocationSource,
    capture_source: CaptureSource,
    severity: int,
    contains_pii: bool,
    expected_status: VerificationStatus,
    expected_route: bool,
    expected_fast_review: bool,
    expected_publish: bool,
) -> None:
    analysis = _analysis(
        is_valid=is_valid,
        is_screen=is_screen,
        rejection_reason="Shows a computer monitor" if is_screen else None,
        severity=severity,
        confidence=confidence,
        contains_pii=contains_pii,
    )
    decision = evaluate_gating_decision(
        analysis=analysis,
        location_source=location_source,
        capture_source=capture_source,
    )
    assert decision.verification_status == expected_status
    assert decision.should_route is expected_route
    assert decision.fast_review_required is expected_fast_review
    assert decision.publish_public_media is expected_publish


def test_rejected_without_model_reason_gets_default_factual_reason() -> None:
    decision = evaluate_gating_decision(
        analysis=_analysis(is_valid=False, confidence=0.90, rejection_reason=None),
        location_source=LocationSource.gps,
        capture_source=CaptureSource.camera,
    )
    assert decision.verification_status == VerificationStatus.rejected
    assert decision.rejection_reason is not None and len(decision.rejection_reason) > 0


def test_should_publish_public_media_never_allows_pii() -> None:
    for status in VerificationStatus:
        assert should_publish_public_media(status, contains_pii=True) is False


def test_static_department_mapping_is_prohibited() -> None:
    with pytest.raises(RuntimeError, match="department_routing_rules"):
        resolve_department_code_for_category(Category.pothole)


# --- run_stage3_decide orchestration & rollback safety ---


@pytest.mark.asyncio
async def test_run_stage3_publishes_public_media_for_needs_community_verification() -> None:
    storage = _FakeStorage()
    repo = _FakeRepo()
    outcome = _outcome(_analysis(confidence=0.64, contains_pii=False))

    result = await run_stage3_decide(
        issue_id="issue-1",
        evidence_id="ev-1",
        location_source=LocationSource.gps,
        capture_source=CaptureSource.camera,
        outcome=outcome,
        sanitized_jpeg=SAN_JPEG,
        blur_path="blur/ev-1.jpg",
        phash_bits="0" * 64,
        storage=storage,
        repo=repo,
    )
    expected_path = build_public_object_path("ev-1")
    assert result.applied is True
    assert result.verification_status == VerificationStatus.needs_community_verification
    assert result.public_path == expected_path
    assert expected_path in storage.public_objects


@pytest.mark.asyncio
async def test_run_stage3_never_uploads_public_media_when_pii_true() -> None:
    storage = _FakeStorage()
    repo = _FakeRepo()
    outcome = _outcome(_analysis(confidence=0.95, contains_pii=True))

    result = await run_stage3_decide(
        issue_id="issue-2",
        evidence_id="ev-2",
        location_source=LocationSource.gps,
        capture_source=CaptureSource.camera,
        outcome=outcome,
        sanitized_jpeg=SAN_JPEG,
        blur_path="blur/ev-2.jpg",
        phash_bits="0" * 64,
        storage=storage,
        repo=repo,
    )
    assert result.applied is True
    assert result.public_path is None
    assert storage.public_objects == {}


@pytest.mark.asyncio
async def test_run_stage3_deletes_public_upload_if_db_commit_fails() -> None:
    storage = _FakeStorage()
    repo = _FakeRepo(fail_with=RuntimeError("db down"))
    outcome = _outcome(_analysis(confidence=0.95, contains_pii=False))

    with pytest.raises(RuntimeError, match="db down"):
        await run_stage3_decide(
            issue_id="issue-3",
            evidence_id="ev-3",
            location_source=LocationSource.gps,
            capture_source=CaptureSource.camera,
            outcome=outcome,
            sanitized_jpeg=SAN_JPEG,
            blur_path="blur/ev-3.jpg",
            phash_bits="0" * 64,
            storage=storage,
            repo=repo,
        )
    expected_path = build_public_object_path("ev-3")
    assert storage.public_objects == {}
    assert storage.deleted_public == [expected_path]


@pytest.mark.asyncio
async def test_run_stage3_skips_public_upload_when_repo_blocks_publish() -> None:
    storage = _FakeStorage()
    repo = _FakeRepo(
        can_publish=False,
        persist_result=Stage3PersistResult(
            applied=False,
            skipped_reason="protected_state",
            verification_status=VerificationStatus.moderator_verified,
        ),
    )
    outcome = _outcome(_analysis(confidence=0.95, contains_pii=False))

    result = await run_stage3_decide(
        issue_id="issue-4",
        evidence_id="ev-4",
        location_source=LocationSource.gps,
        capture_source=CaptureSource.camera,
        outcome=outcome,
        sanitized_jpeg=SAN_JPEG,
        blur_path="blur/ev-4.jpg",
        phash_bits="0" * 64,
        storage=storage,
        repo=repo,
    )
    assert result.applied is False
    assert result.skipped_reason == "protected_state"
    assert storage.public_objects == {}


@pytest.mark.asyncio
async def test_run_stage3_deletes_public_upload_if_tx_skipped_concurrently() -> None:
    storage = _FakeStorage()
    repo = _FakeRepo(
        can_publish=True,
        persist_result=Stage3PersistResult(
            applied=False,
            skipped_reason="already_analyzed",
            verification_status=VerificationStatus.ai_verified,
        ),
    )
    outcome = _outcome(_analysis(confidence=0.95, contains_pii=False))

    result = await run_stage3_decide(
        issue_id="issue-5",
        evidence_id="ev-5",
        location_source=LocationSource.gps,
        capture_source=CaptureSource.camera,
        outcome=outcome,
        sanitized_jpeg=SAN_JPEG,
        blur_path="blur/ev-5.jpg",
        phash_bits="0" * 64,
        storage=storage,
        repo=repo,
    )
    assert result.applied is False
    assert result.skipped_reason == "already_analyzed"
    assert storage.public_objects == {}
    assert storage.deleted_public == [build_public_object_path("ev-5")]
