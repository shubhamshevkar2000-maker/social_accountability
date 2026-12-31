"""Stage 2 Vision Analysis using Gemini structured JSON outputs (AI-001–003, AI-009–011, AI-023).

Hard rules enforced here:
- Model ID always comes from caller/env (`GEMINI_MODEL`), never hard-coded inside this module.
- Never set `temperature`, `top_p`, or `top_k` (AI-003).
- Never pass tools, user identity, or coordinates to the model (AI-011).
- User text is truncated to 500 chars, `<`/`>` escaped, and wrapped in `<user_report>`.
- Never log images, descriptions, or API keys (AI-025).
"""

from __future__ import annotations

import asyncio
import random
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, Protocol

from google import genai
from google.genai import errors as genai_errors
from google.genai import types as genai_types
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.config import sanitize_error_message
from app.schemas import AnalysisOutcome, CivicAnalysisResult

PROMPT_VERSION = "civic_v1"
PROMPT_FILE_PATH = Path(__file__).resolve().parent.parent / "prompts" / "civic_v1.txt"
MAX_DESCRIPTION_CHARS = 500
DEFAULT_TIMEOUT_S = 30.0
DEFAULT_RETRY_DELAYS_S: tuple[float, ...] = (10.0, 30.0, 90.0)
DEFAULT_MAX_TRANSIENT_ATTEMPTS = 4


class AnalysisError(RuntimeError):
    """Base error for Stage 2 vision analysis with sanitized messages only."""


class AnalysisTransientError(AnalysisError):
    """Retryable upstream error (429, 5xx, timeout, or network failure; AI-023)."""


class AnalysisClientError(AnalysisError):
    """Non-retryable client error (non-429 4xx or invalid local input; AI-023)."""


class AnalysisInvalidOutputError(AnalysisError):
    """Model returned malformed JSON or output violating `CivicAnalysisResult` (AI-009, AI-023)."""


class VisionResponse(BaseModel):
    """Raw structured text response and token usage returned by a `VisionClient`."""

    model_config = ConfigDict(extra="ignore")

    text: str
    prompt_tokens: int | None = Field(default=None, ge=0)
    output_tokens: int | None = Field(default=None, ge=0)
    total_tokens: int | None = Field(default=None, ge=0)


class VisionClient(Protocol):
    """Injectable multimodal JSON generation client for offline CI testing."""

    async def generate_json(
        self,
        *,
        model: str,
        system_prompt: str,
        image_jpeg: bytes,
        user_text: str,
        timeout_s: float,
        use_stripped_schema: bool = False,
    ) -> VisionResponse: ...


def load_system_prompt(prompt_path: Path = PROMPT_FILE_PATH) -> str:
    """Loads the versioned Stage 2 system prompt (`prompts/civic_v1.txt`)."""
    return prompt_path.read_text(encoding="utf-8").strip()


def format_user_report(description: str | None) -> str:
    """Escapes `<`/`>`, truncates to 500 chars, and wraps in `<user_report>…</user_report>`."""
    raw = (description or "")[:MAX_DESCRIPTION_CHARS]
    escaped = raw.replace("<", "&lt;").replace(">", "&gt;")
    return f"<user_report>{escaped}</user_report>"


def strip_additional_properties(value: Any) -> Any:
    """Recursively strips `additionalProperties` from a JSON schema dict (AI-009 fallback)."""
    if isinstance(value, dict):
        return {
            key: strip_additional_properties(item)
            for key, item in value.items()
            if key != "additionalProperties"
        }
    if isinstance(value, list):
        return [strip_additional_properties(item) for item in value]
    return value


def build_gemini_config(
    *,
    system_prompt: str,
    timeout_s: float,
    use_stripped_schema: bool = False,
) -> genai_types.GenerateContentConfig:
    """Builds `GenerateContentConfig` honoring AI-003 (no temp/top_p/top_k) and AI-011 (no tools).

    When `use_stripped_schema` is True, removes `additionalProperties` from the JSON schema sent to
    Gemini while strict Pydantic validation (`extra="forbid"`) remains enforced locally.
    """
    http_options = genai_types.HttpOptions(timeout=max(1, int(timeout_s * 1000)))
    if use_stripped_schema:
        cleaned_schema = strip_additional_properties(CivicAnalysisResult.model_json_schema())
        return genai_types.GenerateContentConfig(
            system_instruction=system_prompt,
            response_mime_type="application/json",
            response_json_schema=cleaned_schema,
            http_options=http_options,
        )
    return genai_types.GenerateContentConfig(
        system_instruction=system_prompt,
        response_mime_type="application/json",
        response_schema=CivicAnalysisResult,
        http_options=http_options,
    )


def _is_additional_properties_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "additionalproperties" in msg or "additional_properties" in msg


def _sanitize_with_key(message: str, api_key: str) -> str:
    redacted = message.replace(api_key, "***") if api_key else message
    return sanitize_error_message(redacted)


class GeminiVisionClient:
    """Async Gemini client using the official `google-genai` SDK."""

    def __init__(self, *, api_key: str, sdk_client: Any | None = None) -> None:
        if not api_key.strip():
            raise AnalysisClientError("GEMINI_API_KEY is required for live vision analysis")
        self._api_key = api_key
        self._client = sdk_client if sdk_client is not None else genai.Client(api_key=api_key)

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
        if not model.strip():
            raise AnalysisClientError("GEMINI_MODEL must not be empty")
        if not image_jpeg:
            raise AnalysisClientError("Image payload is empty")

        config = build_gemini_config(
            system_prompt=system_prompt,
            timeout_s=timeout_s,
            use_stripped_schema=use_stripped_schema,
        )
        contents: list[Any] = [
            genai_types.Part.from_bytes(data=image_jpeg, mime_type="image/jpeg"),
            user_text,
        ]

        try:
            response = await self._client.aio.models.generate_content(
                model=model,
                contents=contents,
                config=config,
            )
        except genai_errors.ClientError as exc:
            status_code = getattr(exc, "code", None)
            if not use_stripped_schema and status_code == 400 and _is_additional_properties_error(
                exc
            ):
                return await self.generate_json(
                    model=model,
                    system_prompt=system_prompt,
                    image_jpeg=image_jpeg,
                    user_text=user_text,
                    timeout_s=timeout_s,
                    use_stripped_schema=True,
                )
            sanitized = _sanitize_with_key(str(exc), self._api_key)
            if status_code == 429:
                raise AnalysisTransientError(f"Gemini rate limited (429): {sanitized}") from exc
            raise AnalysisClientError(
                f"Gemini client error ({status_code or '4xx'}): {sanitized}"
            ) from exc
        except genai_errors.ServerError as exc:
            status_code = getattr(exc, "code", None)
            sanitized = _sanitize_with_key(str(exc), self._api_key)
            raise AnalysisTransientError(
                f"Gemini server error ({status_code or '5xx'}): {sanitized}"
            ) from exc
        except genai_errors.APIError as exc:
            status_code = getattr(exc, "code", None)
            sanitized = _sanitize_with_key(str(exc), self._api_key)
            if status_code == 429 or (isinstance(status_code, int) and status_code >= 500):
                raise AnalysisTransientError(
                    f"Gemini upstream error ({status_code}): {sanitized}"
                ) from exc
            raise AnalysisClientError(
                f"Gemini API error ({status_code or 'unknown'}): {sanitized}"
            ) from exc
        except (TimeoutError, OSError) as exc:
            sanitized = _sanitize_with_key(str(exc), self._api_key)
            raise AnalysisTransientError(f"Gemini network/timeout error: {sanitized}") from exc
        except ValueError as exc:
            if not use_stripped_schema and _is_additional_properties_error(exc):
                return await self.generate_json(
                    model=model,
                    system_prompt=system_prompt,
                    image_jpeg=image_jpeg,
                    user_text=user_text,
                    timeout_s=timeout_s,
                    use_stripped_schema=True,
                )
            sanitized = _sanitize_with_key(str(exc), self._api_key)
            raise AnalysisClientError(f"Invalid Gemini request: {sanitized}") from exc
        except Exception as exc:
            sanitized = _sanitize_with_key(str(exc), self._api_key)
            raise AnalysisTransientError(f"Unexpected Gemini transport error: {sanitized}") from exc

        raw_text = getattr(response, "text", None)
        if not isinstance(raw_text, str) or not raw_text.strip():
            raise AnalysisInvalidOutputError("Gemini returned an empty response body")

        usage = getattr(response, "usage_metadata", None)
        prompt_tokens = getattr(usage, "prompt_token_count", None) if usage is not None else None
        output_tokens = (
            getattr(usage, "candidates_token_count", None) if usage is not None else None
        )
        total_tokens = getattr(usage, "total_token_count", None) if usage is not None else None
        return VisionResponse(
            text=raw_text,
            prompt_tokens=prompt_tokens if isinstance(prompt_tokens, int) else None,
            output_tokens=output_tokens if isinstance(output_tokens, int) else None,
            total_tokens=total_tokens if isinstance(total_tokens, int) else None,
        )


def parse_civic_analysis_json(raw_text: str) -> CivicAnalysisResult:
    """Strictly validates JSON text against `CivicAnalysisResult` (no coercion of extras)."""
    if not raw_text or not raw_text.strip():
        raise AnalysisInvalidOutputError("Model returned empty JSON output")
    try:
        return CivicAnalysisResult.model_validate_json(raw_text)
    except ValidationError as exc:
        raise AnalysisInvalidOutputError(
            f"Model output failed schema validation ({exc.error_count()} errors)"
        ) from exc


def compute_retry_delay_s(
    attempt_index: int,
    delays: tuple[float, ...] = DEFAULT_RETRY_DELAYS_S,
) -> float:
    """Returns jittered backoff delay for 0-based retry attempt index (10, 30, 90 s per AI-023)."""
    base = delays[min(attempt_index, len(delays) - 1)]
    return base * random.uniform(0.85, 1.15)


async def analyze_issue(
    *,
    image_jpeg: bytes,
    description: str | None,
    model_name: str,
    vision_client: VisionClient,
    prompt_version: str = PROMPT_VERSION,
    system_prompt: str | None = None,
    timeout_s: float = DEFAULT_TIMEOUT_S,
    max_transient_attempts: int = DEFAULT_MAX_TRANSIENT_ATTEMPTS,
    retry_delays_s: tuple[float, ...] = DEFAULT_RETRY_DELAYS_S,
    sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> AnalysisOutcome:
    """Runs Stage 2 vision analysis with strict schema validation and AI-023 retry rules.

    Retry policy:
    - Non-429 4xx (`AnalysisClientError`): no retry.
    - Invalid JSON/schema (`AnalysisInvalidOutputError`): 1 retry, then raise.
    - Transient errors (429/5xx/network/timeout): up to `max_transient_attempts` (default 4)
      with jittered exponential backoff `(10, 30, 90)` s.
    """
    if not image_jpeg:
        raise AnalysisClientError("Image payload is empty")
    if not model_name.strip():
        raise AnalysisClientError("GEMINI_MODEL must not be empty")

    prompt = system_prompt if system_prompt is not None else load_system_prompt()
    user_text = format_user_report(description)

    started = time.perf_counter()
    attempts = 0
    invalid_output_retries_used = 0
    transient_attempts = 0

    while True:
        attempts += 1
        try:
            response = await vision_client.generate_json(
                model=model_name,
                system_prompt=prompt,
                image_jpeg=image_jpeg,
                user_text=user_text,
                timeout_s=timeout_s,
            )
            parsed = parse_civic_analysis_json(response.text)
            latency_ms = max(0, int((time.perf_counter() - started) * 1000))
            return AnalysisOutcome(
                result=parsed,
                model_name=model_name,
                prompt_version=prompt_version,
                prompt_tokens=response.prompt_tokens,
                output_tokens=response.output_tokens,
                total_tokens=response.total_tokens,
                latency_ms=latency_ms,
                attempts=attempts,
            )
        except AnalysisClientError:
            raise
        except AnalysisInvalidOutputError:
            if invalid_output_retries_used >= 1:
                raise
            invalid_output_retries_used += 1
        except AnalysisTransientError:
            transient_attempts += 1
            if transient_attempts >= max_transient_attempts:
                raise
            delay = compute_retry_delay_s(transient_attempts - 1, retry_delays_s)
            await sleep_fn(delay)
