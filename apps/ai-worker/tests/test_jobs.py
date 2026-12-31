"""Offline unit tests for push sender, stale sweeper, and media cleanup jobs (TASK-024)."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from app.jobs.cleanup import (
    CleanupResult,
    OrphanUploadIntent,
    RejectedEvidenceMedia,
    cleanup_expired_media,
)
from app.jobs.push import (
    EXPO_PUSH_BATCH_SIZE,
    ExpoPushTransport,
    PushClientError,
    PushMessage,
    PushTicketResult,
    PushTransientError,
    build_push_notification,
    deliver_push_job,
)
from app.jobs.sweep import SweepResult, sweep_stale_pending_issues
from app.storage import StorageError
from app.worker import (
    build_worker_settings,
    cleanup_expired_media_cron,
    cleanup_media_task,
    send_push_task,
    sweep_stale_pending_cron,
)


class _FakePushRepo:
    def __init__(self, tokens: list[str]) -> None:
        self.tokens = list(tokens)
        self.deleted: list[str] = []

    async def get_tokens_for_user(self, user_id: str) -> list[str]:
        return list(self.tokens)

    async def delete_tokens(self, tokens: list[str]) -> int:
        self.deleted.extend(tokens)
        self.tokens = [t for t in self.tokens if t not in tokens]
        return len(tokens)


class _FakePushTransport:
    def __init__(self, tickets: list[PushTicketResult]) -> None:
        self._tickets = tickets
        self.sent_batches: list[list[PushMessage]] = []

    async def send_batch(self, messages: list[PushMessage]) -> list[PushTicketResult]:
        self.sent_batches.append(messages)
        return self._tickets


class _FakeOutboxRepo:
    def __init__(self) -> None:
        self.done_ids: list[int] = []

    async def mark_done(self, outbox_id: int) -> None:
        self.done_ids.append(outbox_id)


class _FakeSweepRepo:
    def __init__(self, result: SweepResult) -> None:
        self._result = result
        self.calls: list[tuple[int, int]] = []

    async def move_stale_pending_to_manual_review(
        self, *, max_age_minutes: int, batch_size: int
    ) -> SweepResult:
        self.calls.append((max_age_minutes, batch_size))
        return self._result


class _FakeCleanupRepo:
    def __init__(
        self,
        orphans: list[OrphanUploadIntent] | None = None,
        rejected: list[RejectedEvidenceMedia] | None = None,
    ) -> None:
        self.orphans = list(orphans or [])
        self.rejected = list(rejected or [])
        self.deleted_intent_ids: list[str] = []
        self.cleared_evidence_ids: list[str] = []

    async def list_orphan_upload_intents(
        self, *, older_than_hours: int, batch_size: int
    ) -> list[OrphanUploadIntent]:
        return list(self.orphans)

    async def delete_upload_intent(self, intent_id: str) -> None:
        self.deleted_intent_ids.append(intent_id)

    async def list_expired_rejected_media(
        self, *, older_than_days: int, batch_size: int
    ) -> list[RejectedEvidenceMedia]:
        return list(self.rejected)

    async def clear_rejected_media_paths(self, evidence_id: str) -> None:
        self.cleared_evidence_ids.append(evidence_id)


class _FakeStorage:
    def __init__(self, fail_paths: set[str] | None = None) -> None:
        self.fail_paths = fail_paths or set()
        self.deleted_private: list[str] = []
        self.deleted_public: list[str] = []

    async def download_private(self, object_path: str) -> bytes:
        return b""

    async def upload_private(
        self, object_path: str, data: bytes, content_type: str = "image/jpeg"
    ) -> str:
        return object_path

    async def delete_private(self, object_path: str) -> None:
        if object_path in self.fail_paths:
            raise StorageError(f"boom deleting {object_path}")
        self.deleted_private.append(object_path)

    async def upload_public(
        self, object_path: str, data: bytes, content_type: str = "image/jpeg"
    ) -> str:
        return object_path

    async def delete_public(self, object_path: str) -> None:
        if object_path in self.fail_paths:
            raise StorageError(f"boom deleting {object_path}")
        self.deleted_public.append(object_path)


# --- Push payload normalization & delivery ---


def test_build_push_notification_supports_camel_and_snake_case() -> None:
    camel = build_push_notification(
        {"issueId": "i-1", "userId": "u-1", "event": "community_verified"}
    )
    assert camel is not None
    assert camel[0] == "u-1"
    assert camel[1] == "i-1"
    assert camel[2] == "Community Verified"
    assert camel[4] == {"issueId": "i-1", "event": "community_verified"}

    snake = build_push_notification(
        {
            "issue_id": "i-2",
            "user_id": "u-2",
            "event": "ai_decision",
            "verification_status": "ai_verified",
        }
    )
    assert snake is not None
    assert snake[0] == "u-2"
    assert snake[1] == "i-2"
    assert snake[2] == "Report Verified"
    assert snake[4] == {"issueId": "i-2", "event": "ai_verified"}

    assert build_push_notification({"issueId": "i-3"}) is None
    assert build_push_notification({"userId": "u-3"}) is None


@pytest.mark.asyncio
async def test_deliver_push_job_handles_invalid_payload_and_zero_tokens() -> None:
    repo = _FakePushRepo([])
    transport = _FakePushTransport([])

    invalid = await deliver_push_job(payload={}, repo=repo, transport=transport)
    assert invalid.skipped_reason == "invalid_payload"
    assert transport.sent_batches == []

    no_tokens = await deliver_push_job(
        payload={"issueId": "i-1", "userId": "u-1", "event": "ai_verified"},
        repo=repo,
        transport=transport,
    )
    assert no_tokens.skipped_reason == "no_tokens"
    assert no_tokens.sent == 0
    assert transport.sent_batches == []


@pytest.mark.asyncio
async def test_deliver_push_job_prunes_only_device_not_registered_tokens() -> None:
    repo = _FakePushRepo(["tok-ok", "tok-dead-1", "tok-rate", "tok-dead-1"])
    transport = _FakePushTransport(
        [
            PushTicketResult(token="tok-ok", status="ok"),
            PushTicketResult(token="tok-dead-1", status="error", error_code="DeviceNotRegistered"),
            PushTicketResult(token="tok-rate", status="error", error_code="MessageRateExceeded"),
            PushTicketResult(token="tok-dead-1", status="error", error_code="DeviceNotRegistered"),
        ]
    )

    summary = await deliver_push_job(
        payload={"issueId": "i-9", "userId": "u-9", "event": "rejected"},
        repo=repo,
        transport=transport,
    )
    assert summary.sent == 1
    assert summary.failed == 3
    assert summary.dropped_tokens == ["tok-dead-1"]
    assert repo.deleted == ["tok-dead-1"]
    assert "tok-ok" in repo.tokens
    assert "tok-rate" in repo.tokens


@pytest.mark.asyncio
async def test_expo_push_transport_batches_and_classifies_errors_without_leaking_token() -> None:
    secret_token = "expo_secret_token_98765"
    batch_sizes: list[int] = []
    auth_headers: list[str | None] = []

    def ok_handler(request: httpx.Request) -> httpx.Response:
        import json

        items = json.loads(request.content.decode("utf-8"))
        batch_sizes.append(len(items))
        auth_headers.append(request.headers.get("authorization"))
        return httpx.Response(
            200,
            json={"data": [{"status": "ok"} for _ in items]},
        )

    messages = [
        PushMessage(to=f"ExponentPushToken[{i}]", title="T", body="B", data={"issueId": "i"})
        for i in range(EXPO_PUSH_BATCH_SIZE + 5)
    ]
    async with httpx.AsyncClient(transport=httpx.MockTransport(ok_handler)) as http_client:
        transport = ExpoPushTransport(access_token=secret_token, http_client=http_client)
        tickets = await transport.send_batch(messages)

    assert len(tickets) == EXPO_PUSH_BATCH_SIZE + 5
    assert batch_sizes == [EXPO_PUSH_BATCH_SIZE, 5]
    assert auth_headers == [f"Bearer {secret_token}", f"Bearer {secret_token}"]

    def err_429_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, text="rate limited")

    async with httpx.AsyncClient(transport=httpx.MockTransport(err_429_handler)) as http_client:
        t429 = ExpoPushTransport(access_token=secret_token, http_client=http_client)
        with pytest.raises(PushTransientError):
            await t429.send_batch(messages[:1])

    def err_400_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, text="bad request")

    async with httpx.AsyncClient(transport=httpx.MockTransport(err_400_handler)) as http_client:
        t400 = ExpoPushTransport(access_token=secret_token, http_client=http_client)
        with pytest.raises(PushClientError):
            await t400.send_batch(messages[:1])

    def net_err_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"failed auth={secret_token}")

    async with httpx.AsyncClient(transport=httpx.MockTransport(net_err_handler)) as http_client:
        tnet = ExpoPushTransport(access_token=secret_token, http_client=http_client)
        with pytest.raises(PushTransientError) as exc_info:
            await tnet.send_batch(messages[:1])
        assert secret_token not in str(exc_info.value)


# --- Sweeper & Cleanup ---


@pytest.mark.asyncio
async def test_sweep_stale_pending_validates_bounds_and_delegates() -> None:
    repo = _FakeSweepRepo(SweepResult(moved_count=2, issue_ids=["a", "b"], pushes_enqueued=1))
    result = await sweep_stale_pending_issues(repo=repo, max_age_minutes=30, batch_size=50)
    assert result.moved_count == 2
    assert repo.calls == [(30, 50)]

    with pytest.raises(ValueError):
        await sweep_stale_pending_issues(repo=repo, max_age_minutes=0)


@pytest.mark.asyncio
async def test_cleanup_expired_media_keeps_intent_on_storage_error() -> None:
    repo = _FakeCleanupRepo(
        orphans=[
            OrphanUploadIntent(id="int-ok", object_path="original/u/ok.jpg"),
            OrphanUploadIntent(id="int-fail", object_path="original/u/fail.jpg"),
        ],
        rejected=[
            RejectedEvidenceMedia(
                evidence_id="ev-rej",
                object_path="original/u/rej.jpg",
                blur_path="blur/ev-rej.jpg",
                public_path="public/ev-rej.jpg",
            )
        ],
    )
    storage = _FakeStorage(fail_paths={"original/u/fail.jpg"})

    result = await cleanup_expired_media(repo=repo, storage=storage)
    assert isinstance(result, CleanupResult)
    assert result.orphans_found == 2
    assert result.orphans_deleted == 1
    assert repo.deleted_intent_ids == ["int-ok"]
    assert storage.deleted_private == [
        "original/u/ok.jpg",
        "original/u/rej.jpg",
        "blur/ev-rej.jpg",
    ]
    assert storage.deleted_public == ["public/ev-rej.jpg"]
    assert repo.cleared_evidence_ids == ["ev-rej"]
    assert result.rejected_objects_deleted == 3
    assert result.errors == 1


# --- Worker task & cron wiring ---


@pytest.mark.asyncio
async def test_worker_tasks_and_crons_integrate_with_ctx() -> None:
    outbox_repo = _FakeOutboxRepo()
    push_repo = _FakePushRepo(["tok-1"])
    push_transport = _FakePushTransport([PushTicketResult(token="tok-1", status="ok")])
    sweep_repo = _FakeSweepRepo(SweepResult(moved_count=1, issue_ids=["i-1"], pushes_enqueued=1))
    cleanup_repo = _FakeCleanupRepo(
        orphans=[OrphanUploadIntent(id="int-1", object_path="original/u/1.jpg")]
    )
    storage = _FakeStorage()

    ctx: dict[str, Any] = {
        "outbox_repo": outbox_repo,
        "push_repo": push_repo,
        "push_transport": push_transport,
        "sweep_repo": sweep_repo,
        "cleanup_repo": cleanup_repo,
        "storage_client": storage,
    }
    push_res = await send_push_task(
        ctx, outbox_id=5, payload={"issueId": "i-1", "userId": "u-1", "event": "ai_verified"}
    )
    assert push_res["sent"] == 1
    cleanup_res = await cleanup_media_task(ctx, outbox_id=6, payload={})
    assert cleanup_res["orphansDeleted"] == 1
    assert outbox_repo.done_ids == [5, 6]

    sweep_cron_res = await sweep_stale_pending_cron(ctx)
    assert sweep_cron_res == {"movedCount": 1, "pushesEnqueued": 1}

    cleanup_cron_res = await cleanup_expired_media_cron(ctx)
    assert cleanup_cron_res["orphansDeleted"] == 1

    ws = build_worker_settings()
    assert len(ws.functions) == 3
    assert len(ws.cron_jobs) == 2
