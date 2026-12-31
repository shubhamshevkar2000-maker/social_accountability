"""Live local Supabase integration test for push pruning, stale sweeper, and cleanup (TASK-024)."""

from __future__ import annotations

import os
import uuid
from pathlib import Path

import asyncpg
import pytest

from app.jobs.cleanup import AsyncpgCleanupRepository, cleanup_expired_media
from app.jobs.push import AsyncpgPushRepository
from app.jobs.sweep import AsyncpgStaleIssueSweeperRepository, sweep_stale_pending_issues
from app.storage import SupabaseStorageClient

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


@pytest.mark.skipif(not REQUIRE_LIVE_DB, reason="REQUIRE_LIVE_DB is not enabled")
@pytest.mark.asyncio
async def test_live_push_tokens_stale_sweeper_and_media_cleanup() -> None:
    db_url = os.getenv("DATABASE_URL") or DEFAULT_DB_URL
    supabase_url = os.getenv("SUPABASE_URL") or DEFAULT_SUPABASE_URL
    service_role_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or _read_api_env_value(
        "SUPABASE_SERVICE_ROLE_KEY"
    )
    assert service_role_key, "SUPABASE_SERVICE_ROLE_KEY required for live Storage test"

    pool = await asyncpg.create_pool(dsn=db_url, min_size=1, max_size=2)
    storage = SupabaseStorageClient(supabase_url=supabase_url, service_role_key=service_role_key)

    user_id = str(uuid.uuid4())
    tok_valid = f"ExponentPushToken[valid-{user_id}]"
    tok_dead = f"ExponentPushToken[dead-{user_id}]"

    issue_stale_id = str(uuid.uuid4())
    issue_fresh_id = str(uuid.uuid4())
    issue_rej_id = str(uuid.uuid4())
    ev_rej_id = str(uuid.uuid4())
    intent_orphan_id = str(uuid.uuid4())

    orphan_path = f"original/{user_id}/orphan-{intent_orphan_id}.jpg"
    rej_object_path = f"original/{user_id}/{ev_rej_id}.jpg"
    rej_blur_path = f"blur/{ev_rej_id}.jpg"
    rej_public_path = f"public/{ev_rej_id}.jpg"
    tiny_jpeg = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\xff\xd9"

    all_issue_ids = [issue_stale_id, issue_fresh_id, issue_rej_id]

    try:
        async with pool.acquire() as conn:
            await conn.execute(
                """
                INSERT INTO auth.users (id, aud, role, email)
                VALUES ($1::uuid, 'authenticated', 'authenticated', $2)
                """,
                user_id,
                f"jobs-test-{user_id}@civicpulse.local",
            )
            await conn.execute(
                """
                INSERT INTO push_tokens (token, user_id, platform)
                VALUES ($1, $3::uuid, 'android'), ($2, $3::uuid, 'ios')
                """,
                tok_valid,
                tok_dead,
                user_id,
            )
            # Stale pending (45 min old) & fresh pending (5 min old)
            await conn.execute(
                """
                INSERT INTO issues (
                    id, reporter_id, location, location_source,
                    captured_at, idempotency_key, request_hash,
                    verification_status, created_at
                )
                VALUES
                    (
                        $1::uuid, $3::uuid,
                        ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography,
                        'gps', now() - interval '45 minutes', $4::uuid, 'jobs-test',
                        'pending_verification', now() - interval '45 minutes'
                    ),
                    (
                        $2::uuid, $3::uuid,
                        ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography,
                        'gps', now() - interval '5 minutes', $5::uuid, 'jobs-test',
                        'pending_verification', now() - interval '5 minutes'
                    )
                """,
                issue_stale_id,
                issue_fresh_id,
                user_id,
                str(uuid.uuid4()),
                str(uuid.uuid4()),
            )
            # 35-day-old rejected issue (BEFORE UPDATE trigger does not fire on INSERT)
            await conn.execute(
                """
                INSERT INTO issues (
                    id, reporter_id, location, location_source,
                    captured_at, idempotency_key, request_hash,
                    verification_status, created_at, updated_at
                )
                VALUES (
                    $1::uuid, $2::uuid,
                    ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography,
                    'gps', now() - interval '35 days', $3::uuid, 'jobs-test',
                    'rejected', now() - interval '35 days', now() - interval '35 days'
                )
                """,
                issue_rej_id,
                user_id,
                str(uuid.uuid4()),
            )

            await conn.execute(
                """
                INSERT INTO issue_evidence (
                    id, issue_id, uploader_id, kind, object_path,
                    blur_path, public_path, capture_source
                )
                VALUES ($1::uuid, $2::uuid, $3::uuid, 'original', $4, $5, $6, 'camera')
                """,
                ev_rej_id,
                issue_rej_id,
                user_id,
                rej_object_path,
                rej_blur_path,
                rej_public_path,
            )
            await conn.execute(
                """
                INSERT INTO upload_intents (
                    id, user_id, object_path, purpose, expected_size_bytes,
                    expires_at, created_at
                )
                VALUES (
                    $1::uuid, $2::uuid, $3, 'original', 1024,
                    now() - interval '29 hours', now() - interval '30 hours'
                )
                """,
                intent_orphan_id,
                user_id,
                orphan_path,
            )

        # Upload real objects to local Supabase Storage
        await storage.upload_private(orphan_path, tiny_jpeg)
        await storage.upload_private(rej_object_path, tiny_jpeg)
        await storage.upload_private(rej_blur_path, tiny_jpeg)
        await storage.upload_public(rej_public_path, tiny_jpeg)

        # 1) Push token lookup & pruning
        push_repo = AsyncpgPushRepository(pool)
        assert set(await push_repo.get_tokens_for_user(user_id)) == {tok_valid, tok_dead}
        assert await push_repo.delete_tokens([tok_dead]) == 1
        assert await push_repo.get_tokens_for_user(user_id) == [tok_valid]

        # 2) Stale pending sweeper (moves ONLY the 45-min issue; idempotent on replay)
        sweep_repo = AsyncpgStaleIssueSweeperRepository(pool)
        s1 = await sweep_stale_pending_issues(repo=sweep_repo, max_age_minutes=30, batch_size=50)
        assert issue_stale_id in s1.issue_ids
        assert issue_fresh_id not in s1.issue_ids
        assert s1.pushes_enqueued >= 1

        s2 = await sweep_stale_pending_issues(repo=sweep_repo, max_age_minutes=30, batch_size=50)
        assert issue_stale_id not in s2.issue_ids

        # 3) Media cleanup (deletes orphan + 35-day rejected objects; idempotent on replay)
        cleanup_repo = AsyncpgCleanupRepository(pool)
        c1 = await cleanup_expired_media(
            repo=cleanup_repo,
            storage=storage,
            orphan_hours=24,
            rejected_days=30,
            batch_size=50,
        )
        assert c1.orphans_deleted >= 1
        assert c1.rejected_objects_deleted >= 3
        assert c1.errors == 0

        c2 = await cleanup_expired_media(
            repo=cleanup_repo,
            storage=storage,
            orphan_hours=24,
            rejected_days=30,
            batch_size=50,
        )
        assert c2.orphans_found == 0
        assert c2.rejected_found == 0

        async with pool.acquire() as conn:
            stale_status = await conn.fetchval(
                "SELECT verification_status::text FROM issues WHERE id = $1::uuid",
                issue_stale_id,
            )
            fresh_status = await conn.fetchval(
                "SELECT verification_status::text FROM issues WHERE id = $1::uuid",
                issue_fresh_id,
            )
            orphan_exists = await conn.fetchval(
                "SELECT count(*) FROM upload_intents WHERE id = $1::uuid",
                intent_orphan_id,
            )
            ev_paths = await conn.fetchrow(
                "SELECT blur_path, public_path FROM issue_evidence WHERE id = $1::uuid",
                ev_rej_id,
            )
            assert stale_status == "manual_review"
            assert fresh_status == "pending_verification"
            assert orphan_exists == 0
            assert ev_paths["blur_path"] is None
            assert ev_paths["public_path"] is None
    finally:
        try:
            for p in (orphan_path, rej_object_path, rej_blur_path):
                try:
                    await storage.delete_private(p)
                except Exception:
                    pass
            try:
                await storage.delete_public(rej_public_path)
            except Exception:
                pass
        finally:
            async with pool.acquire() as conn:
                await conn.execute(
                    """
                    DELETE FROM job_outbox
                    WHERE job_type = 'send_push' AND payload->>'issueId' = ANY($1::text[])
                    """,
                    all_issue_ids,
                )
                await conn.execute(
                    "DELETE FROM issues WHERE id = ANY($1::uuid[])",
                    all_issue_ids,
                )
                await conn.execute("DELETE FROM auth.users WHERE id = $1::uuid", user_id)
            await pool.close()
