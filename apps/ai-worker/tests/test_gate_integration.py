"""Live local Supabase integration test for Stage 1 pHash lookup & private Storage blur upload.

Run with:
    $env:REQUIRE_LIVE_DB="true"; uv --directory apps/ai-worker run pytest
"""

from __future__ import annotations

import io
import os
import uuid
from pathlib import Path

import asyncpg
import numpy as np
import pytest
from PIL import Image

from app.stages.gate import AsyncpgPhashLookup, compute_phash_bits, run_stage1_gatekeeper
from app.storage import SupabaseStorageClient

REQUIRE_LIVE_DB = os.getenv("REQUIRE_LIVE_DB", "").lower() in {"1", "true", "yes"}
DEFAULT_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
DEFAULT_SUPABASE_URL = "http://127.0.0.1:54321"


def _read_api_env_value(key: str) -> str | None:
    """Reads a single value from gitignored `apps/api/.env` for local live testing."""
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


def _make_sharp_jpeg() -> tuple[Image.Image, bytes]:
    rng = np.random.default_rng(123)
    arr = np.full((480, 640, 3), 120, dtype=np.uint8)
    for y in range(0, 480, 32):
        for x in range(0, 640, 32):
            if ((x // 32) + (y // 32)) % 2 == 0:
                arr[y : y + 32, x : x + 32] = rng.integers(155, 240, size=3, dtype=np.uint8)
            else:
                arr[y : y + 32, x : x + 32] = rng.integers(25, 90, size=3, dtype=np.uint8)
    img = Image.fromarray(arr, mode="RGB")
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=88)
    return img, buf.getvalue()


@pytest.mark.skipif(not REQUIRE_LIVE_DB, reason="REQUIRE_LIVE_DB is not enabled")
@pytest.mark.asyncio
async def test_live_phash_lookup_and_storage_blur_upload() -> None:
    db_url = os.getenv("DATABASE_URL") or DEFAULT_DB_URL
    supabase_url = os.getenv("SUPABASE_URL") or DEFAULT_SUPABASE_URL
    service_role_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or _read_api_env_value(
        "SUPABASE_SERVICE_ROLE_KEY"
    )

    pool = await asyncpg.create_pool(dsn=db_url, min_size=1, max_size=2)
    user_id = str(uuid.uuid4())
    issue_recent_id = str(uuid.uuid4())
    issue_old_id = str(uuid.uuid4())
    ev_recent_id = str(uuid.uuid4())
    ev_old_id = str(uuid.uuid4())
    ev_new_id = str(uuid.uuid4())
    object_path = f"original/{user_id}/{ev_new_id}.jpg"
    blur_path = f"blur/{ev_new_id}.jpg"

    img, raw_jpeg = _make_sharp_jpeg()
    phash_bits = compute_phash_bits(img)

    storage: SupabaseStorageClient | None = None
    try:
        async with pool.acquire() as conn:
            await conn.execute(
                """
                INSERT INTO auth.users (id, aud, role, email)
                VALUES ($1::uuid, 'authenticated', 'authenticated', $2)
                """,
                user_id,
                f"gate-test-{user_id}@civicpulse.local",
            )
            for issue_id, idem_key in (
                (issue_recent_id, str(uuid.uuid4())),
                (issue_old_id, str(uuid.uuid4())),
            ):
                await conn.execute(
                    """
                    INSERT INTO issues (
                        id, reporter_id, location, location_source,
                        captured_at, idempotency_key, request_hash
                    )
                    VALUES (
                        $1::uuid, $2::uuid,
                        ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography,
                        'gps', now(), $3::uuid, 'gate-test-hash'
                    )
                    """,
                    issue_id,
                    user_id,
                    idem_key,
                )

            await conn.execute(
                """
                INSERT INTO issue_evidence (
                    id, issue_id, uploader_id, kind, object_path,
                    capture_source, phash, created_at
                )
                VALUES
                    (
                        $1::uuid, $2::uuid, $3::uuid, 'original', $4,
                        'camera', $5::text::bit(64), now() - interval '2 days'
                    ),
                    (
                        $6::uuid, $7::uuid, $3::uuid, 'original', $8,
                        'camera', $5::text::bit(64), now() - interval '45 days'
                    )
                """,
                ev_recent_id,
                issue_recent_id,
                user_id,
                f"original/{user_id}/{ev_recent_id}.jpg",
                phash_bits,
                ev_old_id,
                issue_old_id,
                f"original/{user_id}/{ev_old_id}.jpg",
            )

        lookup = AsyncpgPhashLookup(pool)
        matches = await lookup.find_similar_phashes(
            phash_bits,
            exclude_evidence_id=ev_new_id,
            lookback_days=30,
            max_distance=4,
        )
        assert [m.evidence_id for m in matches] == [ev_recent_id]
        assert matches[0].uploader_id == user_id
        assert matches[0].distance == 0

        # Self-exclusion check
        excluded = await lookup.find_similar_phashes(
            phash_bits,
            exclude_evidence_id=ev_recent_id,
            lookback_days=30,
            max_distance=4,
        )
        assert excluded == []

        if service_role_key:
            storage = SupabaseStorageClient(
                supabase_url=supabase_url,
                service_role_key=service_role_key,
            )
            await storage.upload_private(object_path, raw_jpeg, content_type="image/jpeg")
            result = await run_stage1_gatekeeper(
                evidence_id=ev_new_id,
                object_path=object_path,
                uploader_id=user_id,
                storage=storage,
                phash_lookup=lookup,
            )
            assert result.decision == "rejected"
            assert result.code == "REPEAT_UPLOAD"
            assert result.matched_evidence_id == ev_recent_id
            assert result.blur_path == blur_path
            downloaded_blur = await storage.download_private(blur_path)
            assert downloaded_blur[:2] == b"\xff\xd8"
    finally:
        try:
            if storage is not None:
                await storage.delete_private(object_path)
                await storage.delete_private(blur_path)
        finally:
            async with pool.acquire() as conn:
                await conn.execute(
                    "DELETE FROM issues WHERE id IN ($1::uuid, $2::uuid)",
                    issue_recent_id,
                    issue_old_id,
                )
                await conn.execute("DELETE FROM auth.users WHERE id = $1::uuid", user_id)
            await pool.close()
