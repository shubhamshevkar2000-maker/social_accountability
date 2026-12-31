"""Expo Push notification delivery job with invalid-token pruning (FR-017, DB-013)."""

from __future__ import annotations

import logging
from typing import Any, Literal, Protocol

import httpx
from pydantic import BaseModel, ConfigDict, Field

from app.config import sanitize_error_message

logger = logging.getLogger(__name__)

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
EXPO_PUSH_BATCH_SIZE = 100
DEFAULT_PUSH_TIMEOUT_S = 10.0

PushSkipReason = Literal["invalid_payload", "no_tokens"]

_EVENT_COPY: dict[str, tuple[str, str]] = {
    "ai_verified": (
        "Report Verified",
        "Your report was verified and routed for review.",
    ),
    "community_verified": (
        "Community Verified",
        "Neighbors confirmed your report.",
    ),
    "needs_community_verification": (
        "Awaiting Verification",
        "Your report is visible for community verification.",
    ),
    "rejected": (
        "Report Not Accepted",
        "Your report was not accepted. You may submit a one-time appeal.",
    ),
    "flagged": (
        "Under Review",
        "Your report is queued for moderator review.",
    ),
    "manual_review": (
        "Under Review",
        "Your report is queued for moderator review.",
    ),
    "acknowledged": (
        "Report Acknowledged",
        "Your report status changed to acknowledged.",
    ),
    "in_progress": (
        "Work In Progress",
        "Your report status changed to in progress.",
    ),
    "resolved": (
        "Report Resolved",
        "Your report was marked resolved.",
    ),
}
_DEFAULT_COPY = ("Report Update", "There is an update on your CivicPulse report.")


class PushError(RuntimeError):
    """Base error for Expo push delivery (sanitized messages only)."""


class PushTransientError(PushError):
    """Retryable upstream error (429, 5xx, timeout, or network failure)."""


class PushClientError(PushError):
    """Non-retryable Expo push error (non-429 4xx)."""


class PushMessage(BaseModel):
    """Single Expo Push API message payload (matches mobile deep-link `{ issueId }`)."""

    model_config = ConfigDict(extra="forbid")

    to: str
    title: str
    body: str
    data: dict[str, Any] = Field(default_factory=dict)
    sound: str = "default"
    channelId: str = "default"


class PushTicketResult(BaseModel):
    """Normalized per-token Expo Push ticket response."""

    model_config = ConfigDict(extra="ignore")

    token: str
    status: Literal["ok", "error"]
    error_code: str | None = None


class PushDeliverySummary(BaseModel):
    """Outcome summary returned by `deliver_push_job`."""

    model_config = ConfigDict(extra="forbid")

    user_id: str | None = None
    issue_id: str | None = None
    sent: int = 0
    failed: int = 0
    dropped_tokens: list[str] = Field(default_factory=list)
    skipped_reason: PushSkipReason | None = None


class PushRepository(Protocol):
    """Persistence interface for reading and pruning `push_tokens` (DB-013)."""

    async def get_tokens_for_user(self, user_id: str) -> list[str]: ...

    async def delete_tokens(self, tokens: list[str]) -> int: ...


class PushTransport(Protocol):
    """Injectable HTTP transport for Expo Push API calls."""

    async def send_batch(self, messages: list[PushMessage]) -> list[PushTicketResult]: ...


class AsyncpgPushRepository:
    """PostgreSQL `push_tokens` repository backed by an `asyncpg` pool."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def get_tokens_for_user(self, user_id: str) -> list[str]:
        async with self._pool.acquire() as conn:
            rows = await conn.fetch(
                "SELECT token FROM push_tokens WHERE user_id = $1::uuid ORDER BY updated_at DESC",
                user_id,
            )
        return [str(row["token"]) for row in rows]

    async def delete_tokens(self, tokens: list[str]) -> int:
        if not tokens:
            return 0
        async with self._pool.acquire() as conn:
            result = await conn.execute(
                "DELETE FROM push_tokens WHERE token = ANY($1::text[])",
                tokens,
            )
        # asyncpg returns "DELETE <n>".
        parts = str(result).split()
        return int(parts[-1]) if parts and parts[-1].isdigit() else 0


class ExpoPushTransport:
    """Async REST client for Expo's Push API (`exp.host/--/api/v2/push/send`)."""

    def __init__(
        self,
        *,
        access_token: str | None = None,
        push_url: str = EXPO_PUSH_URL,
        http_client: httpx.AsyncClient | None = None,
        timeout_s: float = DEFAULT_PUSH_TIMEOUT_S,
    ) -> None:
        self._access_token = access_token
        self._push_url = push_url
        self._http_client = http_client
        self._timeout_s = timeout_s

    def _headers(self) -> dict[str, str]:
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        if self._access_token:
            headers["Authorization"] = f"Bearer {self._access_token}"
        return headers

    def _sanitize(self, message: str) -> str:
        redacted = message
        if self._access_token:
            redacted = redacted.replace(self._access_token, "***")
        return sanitize_error_message(redacted)

    async def _post_chunk(self, chunk: list[PushMessage]) -> list[PushTicketResult]:
        payload = [msg.model_dump(mode="json") for msg in chunk]
        headers = self._headers()
        try:
            if self._http_client is not None:
                resp = await self._http_client.post(
                    self._push_url,
                    headers=headers,
                    json=payload,
                    timeout=self._timeout_s,
                )
            else:
                async with httpx.AsyncClient(timeout=self._timeout_s) as client:
                    resp = await client.post(
                        self._push_url,
                        headers=headers,
                        json=payload,
                    )
        except (httpx.TimeoutException, httpx.NetworkError, TimeoutError, OSError) as exc:
            safe_err = self._sanitize(str(exc))
            raise PushTransientError(f"Expo push network error: {safe_err}") from exc
        except Exception as exc:
            safe_err = self._sanitize(str(exc))
            raise PushTransientError(f"Expo push transport error: {safe_err}") from exc

        if resp.status_code == 429 or resp.status_code >= 500:
            raise PushTransientError(f"Expo push upstream error (HTTP {resp.status_code})")
        if resp.status_code >= 400:
            raise PushClientError(f"Expo push rejected request (HTTP {resp.status_code})")

        try:
            body = resp.json()
        except ValueError as exc:
            raise PushTransientError("Expo push returned invalid JSON") from exc

        raw_tickets = body.get("data") if isinstance(body, dict) else None
        if not isinstance(raw_tickets, list):
            raise PushTransientError("Expo push response missing 'data' ticket list")

        results: list[PushTicketResult] = []
        for msg, ticket in zip(chunk, raw_tickets, strict=False):
            if not isinstance(ticket, dict):
                results.append(
                    PushTicketResult(token=msg.to, status="error", error_code="MalformedTicket")
                )
                continue
            status_val = ticket.get("status")
            if status_val == "ok":
                results.append(PushTicketResult(token=msg.to, status="ok"))
            else:
                details = ticket.get("details")
                err_code: str | None = None
                if isinstance(details, dict) and isinstance(details.get("error"), str):
                    err_code = details["error"]
                results.append(
                    PushTicketResult(token=msg.to, status="error", error_code=err_code)
                )
        return results

    async def send_batch(self, messages: list[PushMessage]) -> list[PushTicketResult]:
        tickets: list[PushTicketResult] = []
        for idx in range(0, len(messages), EXPO_PUSH_BATCH_SIZE):
            chunk = messages[idx : idx + EXPO_PUSH_BATCH_SIZE]
            tickets.extend(await self._post_chunk(chunk))
        return tickets


def build_push_notification(
    payload: dict[str, Any],
) -> tuple[str, str, str, str, dict[str, Any]] | None:
    """Extracts `(user_id, issue_id, title, body, data)` supporting camelCase and snake_case.

    Returns `None` when `user_id` or `issue_id` is missing/blank.
    """
    raw_user = payload.get("userId") or payload.get("user_id")
    raw_issue = payload.get("issueId") or payload.get("issue_id")
    if not isinstance(raw_user, str) or not raw_user.strip():
        return None
    if not isinstance(raw_issue, str) or not raw_issue.strip():
        return None

    user_id = raw_user.strip()
    issue_id = raw_issue.strip()
    event = str(payload.get("event") or "").strip()
    verification_status = str(payload.get("verification_status") or "").strip()
    copy_key = verification_status if event == "ai_decision" and verification_status else event
    title, body = _EVENT_COPY.get(copy_key, _DEFAULT_COPY)

    data: dict[str, Any] = {"issueId": issue_id}
    if copy_key:
        data["event"] = copy_key
    return user_id, issue_id, title, body, data


async def deliver_push_job(
    *,
    payload: dict[str, Any],
    repo: PushRepository,
    transport: PushTransport,
) -> PushDeliverySummary:
    """Delivers one `send_push` outbox payload and prunes `DeviceNotRegistered` tokens."""
    parsed = build_push_notification(payload)
    if parsed is None:
        return PushDeliverySummary(skipped_reason="invalid_payload")

    user_id, issue_id, title, body, data = parsed
    tokens = await repo.get_tokens_for_user(user_id)
    if not tokens:
        return PushDeliverySummary(
            user_id=user_id,
            issue_id=issue_id,
            skipped_reason="no_tokens",
        )

    messages = [
        PushMessage(to=token, title=title, body=body, data=data)
        for token in tokens
    ]
    tickets = await transport.send_batch(messages)

    sent = 0
    failed = 0
    unregistered_tokens: list[str] = []
    for ticket in tickets:
        if ticket.status == "ok":
            sent += 1
        else:
            failed += 1
            if ticket.error_code == "DeviceNotRegistered":
                unregistered_tokens.append(ticket.token)

    if unregistered_tokens:
        # Deduplicate while preserving order before deleting from DB.
        unique_invalid = list(dict.fromkeys(unregistered_tokens))
        await repo.delete_tokens(unique_invalid)
        logger.info("push_tokens_pruned count=%s", len(unique_invalid))
        unregistered_tokens = unique_invalid

    return PushDeliverySummary(
        user_id=user_id,
        issue_id=issue_id,
        sent=sent,
        failed=failed,
        dropped_tokens=unregistered_tokens,
    )
