"""Supabase Storage client for private/public CivicPulse media buckets (docs/03 §1)."""

from __future__ import annotations

from typing import Protocol
from urllib.parse import quote

import httpx

from app.config import sanitize_error_message

PRIVATE_MEDIA_BUCKET = "issue-media-private"
PUBLIC_MEDIA_BUCKET = "issue-media-public"


def build_blur_object_path(evidence_id: str) -> str:
    """Canonical path inside `issue-media-private` for Gaussian-blurred thumbnails (AI-005)."""
    return f"blur/{evidence_id}.jpg"


def build_public_object_path(evidence_id: str) -> str:
    """Canonical path inside `issue-media-public` for EXIF-stripped non-PII photos (AI-015)."""
    return f"public/{evidence_id}.jpg"


def _encode_object_path(object_path: str) -> str:
    return "/".join(quote(part, safe="") for part in object_path.lstrip("/").split("/"))


class StorageError(RuntimeError):
    """Sanitized storage error that never leaks tokens or credentials."""


class StorageClient(Protocol):
    """Injectable storage interface for Stage 1/3 pipeline and offline CI tests."""

    async def download_private(self, object_path: str) -> bytes: ...

    async def upload_private(
        self,
        object_path: str,
        data: bytes,
        content_type: str = "image/jpeg",
    ) -> str: ...

    async def delete_private(self, object_path: str) -> None: ...

    async def upload_public(
        self,
        object_path: str,
        data: bytes,
        content_type: str = "image/jpeg",
    ) -> str: ...

    async def delete_public(self, object_path: str) -> None: ...


class SupabaseStorageClient:
    """Async REST client for Supabase Storage using the server-side service role key."""

    def __init__(
        self,
        *,
        supabase_url: str,
        service_role_key: str,
        http_client: httpx.AsyncClient | None = None,
        timeout_s: float = 15.0,
    ) -> None:
        self._base_url = supabase_url.rstrip("/")
        self._service_role_key = service_role_key
        self._http_client = http_client
        self._timeout_s = timeout_s

    def _auth_headers(self, content_type: str | None = None) -> dict[str, str]:
        headers = {
            "apikey": self._service_role_key,
            "Authorization": f"Bearer {self._service_role_key}",
        }
        if content_type is not None:
            headers["Content-Type"] = content_type
        return headers

    def _object_url(self, bucket: str, object_path: str) -> str:
        return f"{self._base_url}/storage/v1/object/{bucket}/{_encode_object_path(object_path)}"

    def _sanitize(self, message: str) -> str:
        redacted = message
        if self._service_role_key:
            redacted = redacted.replace(self._service_role_key, "***")
        return sanitize_error_message(redacted)

    async def download_private(self, object_path: str) -> bytes:
        url = self._object_url(PRIVATE_MEDIA_BUCKET, object_path)
        headers = self._auth_headers()
        try:
            if self._http_client is not None:
                resp = await self._http_client.get(url, headers=headers, timeout=self._timeout_s)
            else:
                async with httpx.AsyncClient(timeout=self._timeout_s) as client:
                    resp = await client.get(url, headers=headers)
            if resp.status_code >= 400:
                raise StorageError(f"Failed to download private media (HTTP {resp.status_code})")
            return bytes(resp.content)
        except StorageError:
            raise
        except Exception as exc:
            raise StorageError(self._sanitize(str(exc))) from exc

    async def upload_private(
        self,
        object_path: str,
        data: bytes,
        content_type: str = "image/jpeg",
    ) -> str:
        url = self._object_url(PRIVATE_MEDIA_BUCKET, object_path)
        headers = {**self._auth_headers(content_type), "x-upsert": "true"}
        try:
            if self._http_client is not None:
                resp = await self._http_client.post(
                    url,
                    headers=headers,
                    content=data,
                    timeout=self._timeout_s,
                )
            else:
                async with httpx.AsyncClient(timeout=self._timeout_s) as client:
                    resp = await client.post(url, headers=headers, content=data)
            if resp.status_code >= 400:
                raise StorageError(f"Failed to upload private media (HTTP {resp.status_code})")
            return object_path
        except StorageError:
            raise
        except Exception as exc:
            raise StorageError(self._sanitize(str(exc))) from exc

    async def delete_private(self, object_path: str) -> None:
        url = self._object_url(PRIVATE_MEDIA_BUCKET, object_path)
        headers = self._auth_headers()
        try:
            if self._http_client is not None:
                resp = await self._http_client.delete(url, headers=headers, timeout=self._timeout_s)
            else:
                async with httpx.AsyncClient(timeout=self._timeout_s) as client:
                    resp = await client.delete(url, headers=headers)
            if resp.status_code >= 400 and resp.status_code != 404:
                raise StorageError(f"Failed to delete private media (HTTP {resp.status_code})")
        except StorageError:
            raise
        except Exception as exc:
            raise StorageError(self._sanitize(str(exc))) from exc

    async def upload_public(
        self,
        object_path: str,
        data: bytes,
        content_type: str = "image/jpeg",
    ) -> str:
        url = self._object_url(PUBLIC_MEDIA_BUCKET, object_path)
        headers = {**self._auth_headers(content_type), "x-upsert": "true"}
        try:
            if self._http_client is not None:
                resp = await self._http_client.post(
                    url,
                    headers=headers,
                    content=data,
                    timeout=self._timeout_s,
                )
            else:
                async with httpx.AsyncClient(timeout=self._timeout_s) as client:
                    resp = await client.post(url, headers=headers, content=data)
            if resp.status_code >= 400:
                raise StorageError(f"Failed to upload public media (HTTP {resp.status_code})")
            return object_path
        except StorageError:
            raise
        except Exception as exc:
            raise StorageError(self._sanitize(str(exc))) from exc

    async def delete_public(self, object_path: str) -> None:
        url = self._object_url(PUBLIC_MEDIA_BUCKET, object_path)
        headers = self._auth_headers()
        try:
            if self._http_client is not None:
                resp = await self._http_client.delete(url, headers=headers, timeout=self._timeout_s)
            else:
                async with httpx.AsyncClient(timeout=self._timeout_s) as client:
                    resp = await client.delete(url, headers=headers)
            if resp.status_code >= 400 and resp.status_code != 404:
                raise StorageError(f"Failed to delete public media (HTTP {resp.status_code})")
        except StorageError:
            raise
        except Exception as exc:
            raise StorageError(self._sanitize(str(exc))) from exc
