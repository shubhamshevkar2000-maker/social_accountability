"""Live local Supabase end-to-end integration test for `analyze_issue_task` (TASK-025)."""

from __future__ import annotations

import io
import json
import os
import uuid
from pathlib import Path

import asyncpg
import numpy as np
import pytest
from PIL import Image, ImageFilter

from app.config import WorkerConfig
from app.outbox import AsyncpgOutboxRepository
from app.pipeline import AsyncpgPipelineRepository, DailyBudgetGuard, TokenBucketRateLimiter
from app.stages.analyze import VisionResponse
from app.stages.decide import AsyncpgDecideRepository
from app.stages.gate import AsyncpgPhashLookup
from app.storage import SupabaseStorageClient, build_blur_object_path, build_public_object_path
from app.worker import analyze_issue_task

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


def _make_jpeg(*, blurry: bool = False) -> bytes:
    rng = np.random.default_rng(77)
    arr = np.full((480, 640, 3), 125, dtype=np.uint8)
    for y in range(0, 480, 32):
        for x in range(0, 640, 32):
            if ((x // 32) + (y // 32)) % 2 == 0:
                arr[y : y + 32, x : x + 32] = rng.integers(155, 245, size=3, dtype=np.uint8)
            else:
                arr[y : y + 32, x : x + 32] = rng.integers(20, 95, size=3, dtype=np.uint8)
    img = Image.fromarray(arr, mode="RGB")
    if blurry:
        img = img.filter(ImageFilter.GaussianBlur(radius=14))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=88)
    return buf.getvalue()


class _DeterministicVisionClient:
    def __init__(self, text: str) -> None:
        self._text = text
        self.call_count = 0

    async def generate_json(
        self,
        *,
        model: str,
        system_prompt: str,
        image_jpeg: bytes,
        user_text: str,
        timeout_s: float,
        use_stripped_schema: bool = False,
    ) -> VisionResponse:
        self.call_count += 1
        return VisionResponse(
            text=self._text,
            prompt_tokens=250,
            output_tokens=55,
            total_tokens=305,
        )


@pytest.mark.skipif(not REQUIRE_LIVE_DB, reason="REQUIRE_LIVE_DB is not enabled")
@pytest.mark.asyncio
async def test_live_end_to_end_analyze_issue_task() -> None:
    db_url = os.getenv("DATABASE_URL") or DEFAULT_DB_URL
    supabase_url = os.getenv("SUPABASE_URL") or DEFAULT_SUPABASE_URL
    service_role_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or _read_api_env_value(
        "SUPABASE_SERVICE_ROLE_KEY"
    )
    assert service_role_key, "SUPABASE_SERVICE_ROLE_KEY required for live Storage test"

    pool = await asyncpg.create_pool(dsn=db_url, min_size=1, max_size=2)
    storage = SupabaseStorageClient(supabase_url=supabase_url, service_role_key=service_role_key)

    user_id = str(uuid.uuid4())
    issue_valid_id = str(uuid.uuid4())
    ev_valid_id = str(uuid.uuid4())
    issue_blur_id = str(uuid.uuid4())
    ev_blur_id = str(uuid.uuid4())

    valid_obj = f"original/{user_id}/{ev_valid_id}.jpg"
    blur_obj = f"original/{user_id}/{ev_blur_id}.jpg"
    private_to_clean = [
        valid_obj,
        blur_obj,
        build_blur_object_path(ev_valid_id),
        build_blur_object_path(ev_blur_id),
    ]
    public_to_clean = [build_public_object_path(ev_valid_id)]
    all_issue_ids = [issue_valid_id, issue_blur_id]
    outbox_ids: list[int] = []

    vision = _DeterministicVisionClient(
        json.dumps(
            {
                "is_valid_civic_issue": True,
                "is_screen_or_edited": False,
                "rejection_reason": None,
                "category": "open_manhole",
                "severity_score": 5,
                "confidence": 0.93,
                "short_summary": "Open manhole on pedestrian walkway.",
                "suggested_action": "Barricade immediately and replace cover.",
                "contains_pii": False,
            }
        )
    )

    try:
        async with pool.acquire() as conn:
            await conn.execute(
                """
                INSERT INTO auth.users (id, aud, role, email)
                VALUES ($1::uuid, 'authenticated', 'authenticated', $2)
                """,
                user_id,
                f"e2e-pipeline-{user_id}@civicpulse.local",
            )
            vashi_ward_id = await conn.fetchval(
                "SELECT id::text FROM wards WHERE code = 'VASHI-PILOT'"
            )
            water_drain_dept_id = await conn.fetchval(
                "SELECT id::text FROM departments WHERE code = 'WATER_DRAIN'"
            )
            assert vashi_ward_id is not None
            assert water_drain_dept_id is not None

            for issue_id, ev_id, obj_path in (
                (issue_valid_id, ev_valid_id, valid_obj),
                (issue_blur_id, ev_blur_id, blur_obj),
            ):
                await conn.execute(
                    """
                    INSERT INTO issues (
                        id, reporter_id, ward_id, location, location_source,
                        captured_at, idempotency_key, request_hash,
                        verification_status, description
                    )
                    VALUES (
                        $1::uuid, $2::uuid, $3::uuid,
                        ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography,
                        'gps', now(), $4::uuid, 'e2e-pipeline-hash',
                        'pending_verification', 'Test civic report'
                    )
                    """,
                    issue_id,
                    user_id,
                    vashi_ward_id,
                    str(uuid.uuid4()),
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
                    obj_path,
                )
                oid = await conn.fetchval(
                    """
                    INSERT INTO job_outbox (job_type, payload, status)
                    VALUES ('analyze_issue', $1::jsonb, 'enqueued')
                    RETURNING id
                    """,
                    json.dumps({"issueId": issue_id, "evidenceId": ev_id}),
                )
                outbox_ids.append(int(oid))

        await storage.upload_private(valid_obj, _make_jpeg(blurry=False))
        await storage.upload_private(blur_obj, _make_jpeg(blurry=True))

        ctx = {
            "settings": WorkerConfig(GEMINI_MODEL="gemini-3.5-flash-lite"),
            "storage_client": storage,
            "outbox_repo": AsyncpgOutboxRepository(pool),
            "pipeline_repo": AsyncpgPipelineRepository(pool),
            "decide_repo": AsyncpgDecideRepository(pool),
            "phash_lookup": AsyncpgPhashLookup(pool),
            "vision_client": vision,
            "budget_guard": DailyBudgetGuard(5.0),
            "rate_limiter": TokenBucketRateLimiter(60),
        }

        # 1) Full Stage 1 -> 2 -> 3 happy path (T1)
        res_valid = await analyze_issue_task(
            ctx,
            outbox_id=outbox_ids[0],
            payload={"issueId": issue_valid_id, "evidenceId": ev_valid_id},
        )
        assert res_valid["status"] == "completed"
        assert res_valid["verificationStatus"] == "ai_verified"
        assert res_valid["departmentId"] == water_drain_dept_id
        assert res_valid["publicPath"] == build_public_object_path(ev_valid_id)
        assert vision.call_count == 1

        # 2) Replay must be idempotent (no extra logs or send_push rows)
        res_replay = await analyze_issue_task(
            ctx,
            outbox_id=outbox_ids[0],
            payload={"issueId": issue_valid_id, "evidenceId": ev_valid_id},
        )
        assert res_replay["status"] == "skipped"

        # 3) Blurry Stage 1 short-circuit (T4): zero additional Gemini calls
        res_blur = await analyze_issue_task(
            ctx,
            outbox_id=outbox_ids[1],
            payload={"issueId": issue_blur_id, "evidenceId": ev_blur_id},
        )
        assert res_blur["status"] == "short_circuited"
        assert res_blur["verificationStatus"] == "flagged"
        assert res_blur["stage1Code"] == "TOO_BLURRY"
        assert res_blur["publicPath"] is None
        assert vision.call_count == 1

        async with pool.acquire() as conn:
            valid_issue = await conn.fetchrow(
                """
                SELECT verification_status::text, department_id::text, severity
                FROM issues WHERE id = $1::uuid
                """,
                issue_valid_id,
            )
            assert valid_issue["verification_status"] == "ai_verified"
            assert valid_issue["department_id"] == water_drain_dept_id
            assert valid_issue["severity"] == 5

            valid_ev = await conn.fetchrow(
                "SELECT blur_path, public_path, phash FROM issue_evidence WHERE id = $1::uuid",
                ev_valid_id,
            )
            assert valid_ev["blur_path"] == build_blur_object_path(ev_valid_id)
            assert valid_ev["public_path"] == build_public_object_path(ev_valid_id)
            assert valid_ev["phash"] is not None

            log_count = await conn.fetchval(
                "SELECT count(*) FROM issue_status_logs WHERE issue_id = $1::uuid",
                issue_valid_id,
            )
            assert log_count == 1

            push_count = await conn.fetchval(
                """
                SELECT count(*) FROM job_outbox
                WHERE job_type = 'send_push'
                  AND (payload->>'issue_id' = $1 OR payload->>'issueId' = $1)
                """,
                issue_valid_id,
            )
            assert push_count == 1

            done_count = await conn.fetchval(
                "SELECT count(*) FROM job_outbox WHERE id = ANY($1::bigint[]) AND status = 'done'",
                outbox_ids,
            )
            assert done_count == 2
    finally:
        try:
            for p in private_to_clean:
                try:
                    await storage.delete_private(p)
                except Exception:
                    pass
            for p in public_to_clean:
                try:
                    await storage.delete_public(p)
                except Exception:
                    pass
        finally:
            async with pool.acquire() as conn:
                await conn.execute(
                    """
                    DELETE FROM job_outbox
                    WHERE id = ANY($1::bigint[])
                       OR (
                           job_type = 'send_push'
                           AND (
                               payload->>'issue_id' = ANY($2::text[])
                               OR payload->>'issueId' = ANY($2::text[])
                           )
                       )
                    """,
                    outbox_ids,
                    all_issue_ids,
                )
                await conn.execute(
                    "DELETE FROM issues WHERE id = ANY($1::uuid[])",
                    all_issue_ids,
                )
                await conn.execute("DELETE FROM auth.users WHERE id = $1::uuid", user_id)
            await pool.close()
