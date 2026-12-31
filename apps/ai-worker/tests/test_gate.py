"""Offline unit tests for Stage 1 Gatekeeper & private storage client (AI-004–AI-008)."""

from __future__ import annotations

import io
from unittest.mock import patch

import httpx
import numpy as np
import pytest
from PIL import Image, ImageFilter

from app.stages.gate import (
    BLUR_THUMB_MAX_WIDTH_PX,
    MAX_IMAGE_PIXELS,
    MAX_JPEG_BYTES,
    SANITIZED_MAX_SIDE_PX,
    PhashMatch,
    compute_laplacian_variance,
    compute_phash_bits,
    evaluate_gate_bytes,
    hamming_distance_bits,
    run_stage1_gatekeeper,
)
from app.storage import (
    PRIVATE_MEDIA_BUCKET,
    StorageError,
    SupabaseStorageClient,
    build_blur_object_path,
)


def _make_sharp_image(width: int = 800, height: int = 600, seed: int = 42) -> Image.Image:
    """Creates a synthetic high-frequency civic-like grid/texture image that passes blur/dark."""
    rng = np.random.default_rng(seed)
    arr = np.full((height, width, 3), 130, dtype=np.uint8)
    # Checkerboard blocks + crisp diagonal lines produce high Laplacian variance and distinct pHash.
    block = max(16, min(width, height) // 16)
    for y in range(0, height, block):
        for x in range(0, width, block):
            if ((x // block) + (y // block)) % 2 == 0:
                color = rng.integers(150, 245, size=3, dtype=np.uint8)
            else:
                color = rng.integers(20, 95, size=3, dtype=np.uint8)
            arr[y : y + block, x : x + block] = color
    return Image.fromarray(arr, mode="RGB")


def _encode_jpeg(
    img: Image.Image,
    *,
    quality: int = 88,
    exif: bytes | None = None,
) -> bytes:
    buf = io.BytesIO()
    if exif is not None:
        img.save(buf, format="JPEG", quality=quality, exif=exif)
    else:
        img.save(buf, format="JPEG", quality=quality)
    return buf.getvalue()


class _FakeStorage:
    def __init__(self, initial: dict[str, bytes] | None = None) -> None:
        self.objects: dict[str, bytes] = dict(initial or {})
        self.uploaded_content_types: dict[str, str] = {}

    async def download_private(self, object_path: str) -> bytes:
        if object_path not in self.objects:
            raise StorageError("Failed to download private media (HTTP 404)")
        return self.objects[object_path]

    async def upload_private(
        self,
        object_path: str,
        data: bytes,
        content_type: str = "image/jpeg",
    ) -> str:
        self.objects[object_path] = data
        self.uploaded_content_types[object_path] = content_type
        return object_path

    async def delete_private(self, object_path: str) -> None:
        self.objects.pop(object_path, None)

    async def upload_public(
        self,
        object_path: str,
        data: bytes,
        content_type: str = "image/jpeg",
    ) -> str:
        self.objects[f"public:{object_path}"] = data
        self.uploaded_content_types[f"public:{object_path}"] = content_type
        return object_path

    async def delete_public(self, object_path: str) -> None:
        self.objects.pop(f"public:{object_path}", None)


class _FakePhashLookup:
    def __init__(self, matches: list[PhashMatch]) -> None:
        self._matches = matches
        self.calls: list[dict[str, object]] = []

    async def find_similar_phashes(
        self,
        phash_bits: str,
        *,
        exclude_evidence_id: str,
        lookback_days: int = 30,
        max_distance: int = 4,
    ) -> list[PhashMatch]:
        self.calls.append(
            {
                "phash_bits": phash_bits,
                "exclude_evidence_id": exclude_evidence_id,
                "lookback_days": lookback_days,
                "max_distance": max_distance,
            }
        )
        return self._matches


# --- AI-004: format, size, pixel cap, minimum short side ---


@pytest.mark.asyncio
async def test_rejects_empty_bytes() -> None:
    result = await evaluate_gate_bytes(b"", evidence_id="ev-empty")
    assert result.decision == "rejected"
    assert result.code == "INVALID_JPEG"
    assert result.blur_jpeg is None


@pytest.mark.asyncio
async def test_rejects_corrupt_bytes() -> None:
    result = await evaluate_gate_bytes(b"not-a-jpeg-at-all", evidence_id="ev-corrupt")
    assert result.decision == "rejected"
    assert result.code == "INVALID_JPEG"
    assert result.blur_jpeg is None


@pytest.mark.asyncio
async def test_rejects_png_image() -> None:
    img = _make_sharp_image(640, 480)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    result = await evaluate_gate_bytes(buf.getvalue(), evidence_id="ev-png")
    assert result.decision == "rejected"
    assert result.code == "INVALID_JPEG"


@pytest.mark.asyncio
async def test_rejects_oversized_file_over_2mb() -> None:
    payload = b"\xff\xd8\xff" + b"\x00" * MAX_JPEG_BYTES
    result = await evaluate_gate_bytes(payload, evidence_id="ev-big")
    assert result.decision == "rejected"
    assert result.code == "FILE_TOO_LARGE"
    assert result.blur_jpeg is None


@pytest.mark.asyncio
async def test_rejects_decompression_bomb() -> None:
    raw = _encode_jpeg(_make_sharp_image(640, 480))
    with patch("app.stages.gate.Image.open", side_effect=Image.DecompressionBombError("bomb")):
        result = await evaluate_gate_bytes(raw, evidence_id="ev-bomb")
    assert result.decision == "rejected"
    assert result.code == "TOO_MANY_PIXELS"


@pytest.mark.asyncio
async def test_rejects_image_over_20mp_header_check() -> None:
    raw = _encode_jpeg(_make_sharp_image(640, 480))
    fake_img = Image.new("RGB", (640, 480))
    fake_img.format = "JPEG"  # type: ignore[attr-defined]
    assert 5000 * 4001 > MAX_IMAGE_PIXELS
    with (
        patch("app.stages.gate.Image.open", return_value=fake_img),
        patch.object(Image.Image, "size", new=(5000, 4001)),
    ):
        result = await evaluate_gate_bytes(raw, evidence_id="ev-20mp")
    assert result.decision == "rejected"
    assert result.code == "TOO_MANY_PIXELS"


@pytest.mark.asyncio
async def test_rejects_short_side_below_320() -> None:
    raw = _encode_jpeg(_make_sharp_image(300, 500))
    result = await evaluate_gate_bytes(raw, evidence_id="ev-small")
    assert result.decision == "rejected"
    assert result.code == "IMAGE_TOO_SMALL"
    assert result.blur_jpeg is None


# --- AI-005: EXIF orientation, resize <= 1024, strip metadata, blur_path ---


@pytest.mark.asyncio
async def test_exif_orientation_applied_resized_and_metadata_stripped() -> None:
    # Build a 2000x1500 image tagged with EXIF Orientation=6 (rotate 90 deg CW -> portrait).
    img = _make_sharp_image(2000, 1500, seed=7)
    exif = Image.Exif()
    exif[274] = 6  # Orientation = Rotate 90 CW
    exif[270] = "secret-user-comment"  # ImageDescription
    raw = _encode_jpeg(img, quality=80, exif=exif.tobytes())
    assert len(raw) <= MAX_JPEG_BYTES

    result = await evaluate_gate_bytes(raw, evidence_id="ev-exif")
    assert result.decision == "pass"
    assert result.sanitized_jpeg is not None
    assert result.blur_jpeg is not None
    assert result.phash_bits is not None and len(result.phash_bits) == 64

    # Longest side capped at 1024 px and rotated to portrait (height > width).
    assert max(result.sanitized_width or 0, result.sanitized_height or 0) == SANITIZED_MAX_SIDE_PX
    assert (result.sanitized_height or 0) > (result.sanitized_width or 0)

    with Image.open(io.BytesIO(result.sanitized_jpeg)) as san:
        assert san.format == "JPEG"
        assert len(san.getexif()) == 0
        assert "exif" not in san.info
        assert "icc_profile" not in san.info

    with Image.open(io.BytesIO(result.blur_jpeg)) as blur:
        assert blur.format == "JPEG"
        assert blur.width <= BLUR_THUMB_MAX_WIDTH_PX
        assert len(blur.getexif()) == 0
        assert "exif" not in blur.info
        blur_var = compute_laplacian_variance(np.asarray(blur.convert("L"), dtype=np.float64))

    assert result.laplacian_variance is not None
    assert blur_var < result.laplacian_variance


@pytest.mark.asyncio
async def test_does_not_upscale_smaller_valid_image() -> None:
    raw = _encode_jpeg(_make_sharp_image(640, 480, seed=11))
    result = await evaluate_gate_bytes(raw, evidence_id="ev-no-upscale")
    assert result.decision == "pass"
    assert result.sanitized_width == 640
    assert result.sanitized_height == 480
    assert result.blur_width == BLUR_THUMB_MAX_WIDTH_PX


# --- AI-006: blur detection ---


@pytest.mark.asyncio
async def test_flags_blurry_image() -> None:
    sharp = _make_sharp_image(640, 480, seed=3)
    blurry = sharp.filter(ImageFilter.GaussianBlur(radius=14))
    raw = _encode_jpeg(blurry)

    result = await evaluate_gate_bytes(raw, evidence_id="ev-blurry")
    assert result.decision == "flagged"
    assert result.code == "TOO_BLURRY"
    assert result.reason == "Photo too blurry"
    assert result.laplacian_variance is not None and result.laplacian_variance < 60.0
    assert result.blur_jpeg is not None


# --- AI-007: dark detection & night streetlight exception ---


@pytest.mark.asyncio
async def test_flags_uniformly_dark_image_with_texture() -> None:
    # High-frequency dark pattern passes AI-006 blur check and triggers AI-007 dark check.
    rng = np.random.default_rng(99)
    arr = np.zeros((480, 640, 3), dtype=np.uint8)
    arr[::2, ::2] = rng.integers(12, 32, size=(240, 320, 3), dtype=np.uint8)
    raw = _encode_jpeg(Image.fromarray(arr, mode="RGB"), quality=95)

    result = await evaluate_gate_bytes(raw, evidence_id="ev-dark")
    assert result.decision == "flagged"
    assert result.code == "TOO_DARK"
    assert result.mean_luminance is not None and result.mean_luminance < 35.0
    assert result.p95_luminance is not None and result.p95_luminance < 90.0


@pytest.mark.asyncio
async def test_night_streetlight_photo_passes_dark_check() -> None:
    # Mean luminance < 35, but lit patch covers ~8% of pixels so p95 >= 90 and edges are sharp.
    arr = np.zeros((480, 640, 3), dtype=np.uint8)
    # Bright streetlight pole / lamp grid covering ~8% of the frame.
    for row in range(40, 200, 16):
        arr[row : row + 8, 220:420] = 250
    arr[200:260, 280:340] = 240
    # Add mild dark alternating detail so variance of Laplacian stays well above 60.
    raw = _encode_jpeg(Image.fromarray(arr, mode="RGB"), quality=95)

    result = await evaluate_gate_bytes(raw, evidence_id="ev-streetlight")
    assert result.decision == "pass"
    assert result.mean_luminance is not None and result.mean_luminance < 35.0
    assert result.p95_luminance is not None and result.p95_luminance >= 90.0


# --- AI-008: pHash repeat detection ---


@pytest.mark.asyncio
async def test_phash_same_user_rejects_as_repeat() -> None:
    img = _make_sharp_image(640, 480, seed=19)
    raw = _encode_jpeg(img)
    lookup = _FakePhashLookup(
        [PhashMatch(evidence_id="prev-ev-1", uploader_id="user-1", distance=2)]
    )

    result = await evaluate_gate_bytes(
        raw,
        evidence_id="ev-new",
        uploader_id="user-1",
        phash_lookup=lookup,
    )
    assert result.decision == "rejected"
    assert result.code == "REPEAT_UPLOAD"
    assert result.matched_evidence_id == "prev-ev-1"
    assert result.matched_distance == 2
    assert result.blur_jpeg is not None
    assert len(lookup.calls) == 1
    assert lookup.calls[0]["exclude_evidence_id"] == "ev-new"


@pytest.mark.asyncio
async def test_phash_other_user_flags_for_moderator() -> None:
    img = _make_sharp_image(640, 480, seed=23)
    raw = _encode_jpeg(img)
    lookup = _FakePhashLookup(
        [PhashMatch(evidence_id="prev-ev-2", uploader_id="user-other", distance=3)]
    )

    result = await evaluate_gate_bytes(
        raw,
        evidence_id="ev-new-2",
        uploader_id="user-1",
        phash_lookup=lookup,
    )
    assert result.decision == "flagged"
    assert result.code == "SIMILAR_UPLOAD"
    assert result.matched_evidence_id == "prev-ev-2"
    assert result.matched_distance == 3


def test_phash_distance_helper_matches_identical_and_resized_image() -> None:
    img = _make_sharp_image(800, 600, seed=31)
    resized = img.resize((400, 300), Image.Resampling.LANCZOS)
    bits_a = compute_phash_bits(img)
    bits_b = compute_phash_bits(resized)
    assert len(bits_a) == 64
    assert hamming_distance_bits(bits_a, bits_b) <= 4


# --- Orchestration & storage client ---


@pytest.mark.asyncio
async def test_run_stage1_gatekeeper_uploads_blur_to_private_bucket() -> None:
    raw = _encode_jpeg(_make_sharp_image(640, 480, seed=41))
    storage = _FakeStorage({"original/user-1/ev-1.jpg": raw})
    result = await run_stage1_gatekeeper(
        evidence_id="ev-1",
        object_path="original/user-1/ev-1.jpg",
        uploader_id="user-1",
        storage=storage,
    )
    expected_blur_path = build_blur_object_path("ev-1")
    assert result.decision == "pass"
    assert result.blur_path == expected_blur_path
    assert expected_blur_path in storage.objects
    assert storage.uploaded_content_types[expected_blur_path] == "image/jpeg"


@pytest.mark.asyncio
async def test_run_stage1_gatekeeper_uploads_blur_even_when_flagged() -> None:
    blurry = _make_sharp_image(640, 480, seed=5).filter(ImageFilter.GaussianBlur(radius=14))
    storage = _FakeStorage({"original/user-1/ev-blur.jpg": _encode_jpeg(blurry)})
    result = await run_stage1_gatekeeper(
        evidence_id="ev-blur",
        object_path="original/user-1/ev-blur.jpg",
        uploader_id="user-1",
        storage=storage,
    )
    assert result.decision == "flagged"
    assert result.blur_path == "blur/ev-blur.jpg"
    assert "blur/ev-blur.jpg" in storage.objects


@pytest.mark.asyncio
async def test_supabase_storage_client_uses_private_bucket_and_sanitizes_errors() -> None:
    seen_requests: list[httpx.Request] = []
    secret_key = "sb_secret_super_sensitive_token_12345"

    def handler(request: httpx.Request) -> httpx.Response:
        seen_requests.append(request)
        if request.method == "GET":
            return httpx.Response(200, content=b"jpeg-bytes")
        if request.method == "POST":
            return httpx.Response(200, json={"Key": "issue-media-private/blur/ev-1.jpg"})
        if request.method == "DELETE":
            raise httpx.ConnectError(f"failed with token={secret_key}")
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as http_client:
        client = SupabaseStorageClient(
            supabase_url="https://example.supabase.co",
            service_role_key=secret_key,
            http_client=http_client,
        )
        data = await client.download_private("original/u1/ev-1.jpg")
        assert data == b"jpeg-bytes"

        uploaded = await client.upload_private("blur/ev-1.jpg", b"blur-bytes")
        assert uploaded == "blur/ev-1.jpg"

        with pytest.raises(StorageError) as exc_info:
            await client.delete_private("blur/ev-1.jpg")
        assert secret_key not in str(exc_info.value)

    assert (
        seen_requests[0].url.path
        == f"/storage/v1/object/{PRIVATE_MEDIA_BUCKET}/original/u1/ev-1.jpg"
    )
    assert seen_requests[1].url.path == f"/storage/v1/object/{PRIVATE_MEDIA_BUCKET}/blur/ev-1.jpg"
    assert seen_requests[1].headers["x-upsert"] == "true"
    assert seen_requests[1].headers["content-type"] == "image/jpeg"
