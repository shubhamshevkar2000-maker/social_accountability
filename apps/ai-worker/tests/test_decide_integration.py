"""Live local Supabase integration test for Stage 3 routing, media publish & idempotency."""

from __future__ import annotations

import io
import os
import uuid
from pathlib import Path

import asyncpg
import pytest
from PIL import Image

from app.schemas import (
    AnalysisOutcome,
    CaptureSource,
    Category,
    CivicAnalysisResult,
    LocationSource,
    VerificationStatus,
)
from app.stages.decide import AsyncpgDecideRepository, run_stage3_decide
from app.storage import SupabaseStorageClient, build_public_object_path

REQUIRE_LIVE_DB = os.getenv("REQUIRE_LIVE_DB", "").lower() in {"1", "true", "yes"}
DEFAULT_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
DEFAULT_SUPABASE_URL = "http://127.0.0.1:54321"


def _read_api_env_value(key: str) -> str | None:
    env_file = Path(__file__).resolve().parents[2] / "api" / ".env"
    if not env_file.exists():
        return None
    for line in env_file.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        k, v = stripped.split("=", 1)
        if k.strip() == key:
            return v.strip().strip('"').strip("'")
    return None


def _make_jpeg_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (400, 300), color=(90, 120, 160)).save(buf, format="JPEG", quality=85)
    return buf.getvalue()


def _outcome(
    *,
    category: Category = Category.open_manhole,
    severity: int = 5,
    confidence: float = 0.93,
    contains_pii: bool = False,
) -> AnalysisOutcome:
    return AnalysisOutcome(
        result=CivicAnalysisResult(
            is_valid_civic_issue=True,
            is_screen_or_edited=False,
            rejection_reason=None,
            category=category,
            severity_score=severity,
            confidence=confidence,
            short_summary="Open manhole on walkway.",
            suggested_action="Barricade and replace cover.",
            contains_pii=contains_pii,
        ),
        model_name="gemini-3.5-flash-lite",
        prompt_version="civic_v1",
        prompt_tokens=200,
        output_tokens=50,
        total_tokens=250,
        latency_ms=350,
        attempts=1,
    )


@pytest.mark.skipif(not REQUIRE_LIVE_DB, reason="REQUIRE_LIVE_DB is not enabled")
@pytest.mark.asyncio
async def test_live_stage3_routing_fallback_pii_idempotency_and_protection() -> None:
    db_url = os.getenv("DATABASE_URL") or DEFAULT_DB_URL
    supabase_url = os.getenv("SUPABASE_URL") or DEFAULT_SUPABASE_URL
    service_role_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or _read_api_env_value(
        "SUPABASE_SERVICE_ROLE_KEY"
    )
    assert service_role_key, "SUPABASE_SERVICE_ROLE_KEY required for live Storage test"

    pool = await asyncpg.create_pool(dsn=db_url, min_size=1, max_size=2)
    storage = SupabaseStorageClient(supabase_url=supabase_url, service_role_key=service_role_key)
    repo = AsyncpgDecideRepository(pool)

    user_id = str(uuid.uuid4())
    # 1) ai_verified with null ward_id -> ST_Covers fallback routes to VASHI-PILOT + WATER_DRAIN
    issue_route_id = str(uuid.uuid4())
    ev_route_id = str(uuid.uuid4())
    # 2) needs_community_verification + no PII -> public_path published, not routed
    issue_comm_id = str(uuid.uuid4())
    ev_comm_id = str(uuid.uuid4())
    # 3) ai_verified + contains_pii=True -> public_path stays NULL
    issue_pii_id = str(uuid.uuid4())
    ev_pii_id = str(uuid.uuid4())
    # 4) moderator_verified -> never overwritten
    issue_mod_id = str(uuid.uuid4())
    ev_mod_id = str(uuid.uuid4())

    public_paths_to_clean = [
        build_public_object_path(ev_route_id),
        build_public_object_path(ev_comm_id),
        build_public_object_path(ev_pii_id),
        build_public_object_path(ev_mod_id),
    ]
    all_issue_ids = [issue_route_id, issue_comm_id, issue_pii_id, issue_mod_id]
    jpeg_bytes = _make_jpeg_bytes()

    try:
        async with pool.acquire() as conn:
            await conn.execute(
                """
                INSERT INTO auth.users (id, aud, role, email)
                VALUES ($1::uuid, 'authenticated', 'authenticated', $2)
                """,
                user_id,
                f"decide-test-{user_id}@civicpulse.local",
            )
            vashi_ward_id = await conn.fetchval(
                "SELECT id::text FROM wards WHERE code = 'VASHI-PILOT'"
            )
            water_drain_dept_id = await conn.fetchval(
                "SELECT id::text FROM departments WHERE code = 'WATER_DRAIN'"
            )
            assert vashi_ward_id is not None
            assert water_drain_dept_id is not None

            for issue_id, ev_id, ward_id, ver_status in (
                (issue_route_id, ev_route_id, None, "pending_verification"),
                (issue_comm_id, ev_comm_id, vashi_ward_id, "pending_verification"),
                (issue_pii_id, ev_pii_id, vashi_ward_id, "pending_verification"),
                (issue_mod_id, ev_mod_id, vashi_ward_id, "moderator_verified"),
            ):
                await conn.execute(
                    """
                    INSERT INTO issues (
                        id, reporter_id, ward_id, location, location_source,
                        captured_at, idempotency_key, request_hash, verification_status
                    )
                    VALUES (
                        $1::uuid, $2::uuid, $3::uuid,
                        ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography,
                        'gps', now(), $4::uuid, 'decide-test-hash',
                        $5::verification_status
                    )
                    """,
                    issue_id,
                    user_id,
                    ward_id,
                    str(uuid.uuid4()),
                    ver_status,
                )
                await conn.execute(
                    """
                    INSERT INTO issue_evidence (
                        id, issue_id, uploader_id, kind, object_path, capture_source
                    )
                    VALUES ($1::uuid, $2::uuid, $3::uuid, 'original', $4, 'camera')
                    """,
                    ev_id,
                    issue_id,
                    user_id,
                    f"original/{user_id}/{ev_id}.jpg",
                )

        # Case 1: ST_Covers fallback -> VASHI-PILOT -> WATER_DRAIN, public media uploaded
        res_route = await run_stage3_decide(
            issue_id=issue_route_id,
            evidence_id=ev_route_id,
            location_source=LocationSource.gps,
            capture_source=CaptureSource.camera,
            outcome=_outcome(category=Category.open_manhole, severity=5, confidence=0.93),
            sanitized_jpeg=jpeg_bytes,
            blur_path=f"blur/{ev_route_id}.jpg",
            phash_bits="10" * 32,
            storage=storage,
            repo=repo,
        )
        assert res_route.applied is True
        assert res_route.verification_status == VerificationStatus.ai_verified
        assert res_route.ward_id == vashi_ward_id
        assert res_route.department_id == water_drain_dept_id
        assert res_route.public_path == build_public_object_path(ev_route_id)
        assert res_route.fast_review_required is True
        assert res_route.push_enqueued is True

        # Idempotent replay on Case 1 must exit early with no duplicate logs or outbox rows
        res_replay = await run_stage3_decide(
            issue_id=issue_route_id,
            evidence_id=ev_route_id,
            location_source=LocationSource.gps,
            capture_source=CaptureSource.camera,
            outcome=_outcome(category=Category.open_manhole, severity=5, confidence=0.93),
            sanitized_jpeg=jpeg_bytes,
            blur_path=f"blur/{ev_route_id}.jpg",
            phash_bits="10" * 32,
            storage=storage,
            repo=repo,
        )
        assert res_replay.applied is False
        assert res_replay.skipped_reason == "already_analyzed"

        # Case 2: needs_community_verification + contains_pii=False publishes public_path
        res_comm = await run_stage3_decide(
            issue_id=issue_comm_id,
            evidence_id=ev_comm_id,
            location_source=LocationSource.gps,
            capture_source=CaptureSource.camera,
            outcome=_outcome(category=Category.pothole, severity=3, confidence=0.64),
            sanitized_jpeg=jpeg_bytes,
            blur_path=f"blur/{ev_comm_id}.jpg",
            phash_bits="01" * 32,
            storage=storage,
            repo=repo,
        )
        assert res_comm.applied is True
        assert res_comm.verification_status == VerificationStatus.needs_community_verification
        assert res_comm.department_id is None
        assert res_comm.public_path == build_public_object_path(ev_comm_id)

        # Case 3: contains_pii=True keeps public_path NULL
        res_pii = await run_stage3_decide(
            issue_id=issue_pii_id,
            evidence_id=ev_pii_id,
            location_source=LocationSource.gps,
            capture_source=CaptureSource.camera,
            outcome=_outcome(
                category=Category.garbage, severity=2, confidence=0.91, contains_pii=True
            ),
            sanitized_jpeg=jpeg_bytes,
            blur_path=f"blur/{ev_pii_id}.jpg",
            phash_bits="11" * 32,
            storage=storage,
            repo=repo,
        )
        assert res_pii.applied is True
        assert res_pii.verification_status == VerificationStatus.ai_verified
        assert res_pii.public_path is None

        # Case 4: moderator_verified issue is NEVER overwritten
        res_mod = await run_stage3_decide(
            issue_id=issue_mod_id,
            evidence_id=ev_mod_id,
            location_source=LocationSource.gps,
            capture_source=CaptureSource.camera,
            outcome=_outcome(category=Category.garbage, severity=2, confidence=0.91),
            sanitized_jpeg=jpeg_bytes,
            blur_path=f"blur/{ev_mod_id}.jpg",
            phash_bits="00" * 32,
            storage=storage,
            repo=repo,
        )
        assert res_mod.applied is False
        assert res_mod.skipped_reason == "protected_state"
        assert res_mod.verification_status == VerificationStatus.moderator_verified

        async with pool.acquire() as conn:
            log_count = await conn.fetchval(
                "SELECT count(*) FROM issue_status_logs WHERE issue_id = $1::uuid",
                issue_route_id,
            )
            assert log_count == 1
            outbox_count = await conn.fetchval(
                """
                SELECT count(*) FROM job_outbox
                WHERE job_type = 'send_push' AND payload->>'issue_id' = $1
                """,
                issue_route_id,
            )
            assert outbox_count == 1
            pii_public_path = await conn.fetchval(
                "SELECT public_path FROM issue_evidence WHERE id = $1::uuid",
                ev_pii_id,
            )
            assert pii_public_path is None
            mod_status = await conn.fetchval(
                "SELECT verification_status::text FROM issues WHERE id = $1::uuid",
                issue_mod_id,
            )
            assert mod_status == "moderator_verified"
    finally:
        try:
            for path in public_paths_to_clean:
                try:
                    await storage.delete_public(path)
                except Exception:
                    pass
        finally:
            async with pool.acquire() as conn:
                await conn.execute(
                    """
                    DELETE FROM job_outbox
                    WHERE job_type = 'send_push' AND payload->>'issue_id' = ANY($1::text[])
                    """,
                    all_issue_ids,
                )
                await conn.execute(
                    "DELETE FROM issues WHERE id = ANY($1::uuid[])",
                    all_issue_ids,
                )
                await conn.execute("DELETE FROM auth.users WHERE id = $1::uuid", user_id)
            await pool.close()
