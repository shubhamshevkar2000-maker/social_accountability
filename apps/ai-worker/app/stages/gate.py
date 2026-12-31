"""Stage 1 Gatekeeper: validation, EXIF strip, blur_path, quality & pHash checks (AI-004–008)."""

from __future__ import annotations

import io
from typing import Any, Literal, Protocol

import imagehash
import numpy as np
from numpy.typing import NDArray
from PIL import Image, ImageFilter, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict

from app.storage import StorageClient, build_blur_object_path

# Spec thresholds from docs/04_AI_PIPELINE_SPEC.md §1 (AI-004–AI-008).
MAX_JPEG_BYTES = 2_097_152
MAX_IMAGE_PIXELS = 20_000_000
MIN_SHORT_SIDE_PX = 320
SANITIZED_MAX_SIDE_PX = 1024
BLUR_THUMB_MAX_WIDTH_PX = 160
BLUR_GAUSSIAN_RADIUS = 10
BLUR_VARIANCE_THRESHOLD = 60.0
DARK_MEAN_THRESHOLD = 35.0
DARK_P95_THRESHOLD = 90.0
PHASH_HAMMING_THRESHOLD = 4
PHASH_LOOKBACK_DAYS = 30

GateDecision = Literal["pass", "flagged", "rejected"]


class PhashMatch(BaseModel):
    """Perceptual hash match returned from `issue_evidence` (AI-008)."""

    model_config = ConfigDict(extra="ignore")

    evidence_id: str
    uploader_id: str | None = None
    distance: int


class PhashLookup(Protocol):
    """Injectable lookup interface for 64-bit pHash repeat detection (AI-008)."""

    async def find_similar_phashes(
        self,
        phash_bits: str,
        *,
        exclude_evidence_id: str,
        lookback_days: int = PHASH_LOOKBACK_DAYS,
        max_distance: int = PHASH_HAMMING_THRESHOLD,
    ) -> list[PhashMatch]: ...


class AsyncpgPhashLookup:
    """PostgreSQL `issue_evidence` pHash similarity lookup using `bit_count` Hamming distance."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def find_similar_phashes(
        self,
        phash_bits: str,
        *,
        exclude_evidence_id: str,
        lookback_days: int = PHASH_LOOKBACK_DAYS,
        max_distance: int = PHASH_HAMMING_THRESHOLD,
    ) -> list[PhashMatch]:
        async with self._pool.acquire() as conn:
            records = await conn.fetch(
                """
                SELECT
                    id::text AS evidence_id,
                    uploader_id::text AS uploader_id,
                    bit_count(phash # $1::text::bit(64))::int AS distance
                FROM issue_evidence
                WHERE phash IS NOT NULL
                  AND id <> $2::uuid
                  AND created_at >= now() - ($3 * interval '1 day')
                  AND bit_count(phash # $1::text::bit(64)) <= $4
                ORDER BY distance ASC, created_at DESC
                LIMIT 10
                """,
                phash_bits,
                exclude_evidence_id,
                lookback_days,
                max_distance,
            )
        return [
            PhashMatch(
                evidence_id=str(record["evidence_id"]),
                uploader_id=str(record["uploader_id"])
                if record["uploader_id"] is not None
                else None,
                distance=int(record["distance"]),
            )
            for record in records
        ]


class GateResult(BaseModel):
    """Output of Stage 1 gatekeeper checks (AI-004–AI-008)."""

    model_config = ConfigDict(extra="ignore")

    decision: GateDecision
    code: str | None = None
    reason: str | None = None
    sanitized_jpeg: bytes | None = None
    sanitized_width: int | None = None
    sanitized_height: int | None = None
    blur_jpeg: bytes | None = None
    blur_width: int | None = None
    blur_height: int | None = None
    blur_path: str | None = None
    phash_bits: str | None = None
    laplacian_variance: float | None = None
    mean_luminance: float | None = None
    p95_luminance: float | None = None
    matched_evidence_id: str | None = None
    matched_distance: int | None = None


def compute_laplacian_variance(gray: NDArray[np.float64]) -> float:
    """Computes variance of the 3x3 discrete Laplacian on a 2D grayscale float array (AI-006)."""
    if gray.shape[0] < 3 or gray.shape[1] < 3:
        return 0.0
    lap = (
        gray[:-2, 1:-1]
        + gray[2:, 1:-1]
        + gray[1:-1, :-2]
        + gray[1:-1, 2:]
        - 4.0 * gray[1:-1, 1:-1]
    )
    return float(np.var(lap))


def compute_luminance_stats(gray: NDArray[np.float64]) -> tuple[float, float]:
    """Returns `(mean_luminance, p95_luminance)` for AI-007 darkness check."""
    return float(np.mean(gray)), float(np.percentile(gray, 95))


def compute_phash_bits(img: Image.Image) -> str:
    """Computes a 64-character `'0'`/`'1'` perceptual hash string matching SQL `bit(64)`."""
    digest = imagehash.phash(img, hash_size=8)
    bits = "".join("1" if bit else "0" for bit in digest.hash.flatten())
    if len(bits) != 64:
        raise ValueError(f"Expected 64-bit pHash, got {len(bits)} bits")
    return bits


def hamming_distance_bits(bits_a: str, bits_b: str) -> int:
    """Computes Hamming distance between two equal-length bit strings."""
    if len(bits_a) != len(bits_b):
        raise ValueError("Bit strings must have identical length")
    return sum(ch_a != ch_b for ch_a, ch_b in zip(bits_a, bits_b, strict=True))


def _encode_stripped_jpeg(img: Image.Image, *, quality: int) -> bytes:
    """Encodes an RGB image as JPEG with no EXIF, ICC, or metadata chunks (AI-005)."""
    rgb = img.convert("RGB")
    buffer = io.BytesIO()
    rgb.save(buffer, format="JPEG", quality=quality, optimize=True)
    return buffer.getvalue()


def generate_sanitized_jpeg(img: Image.Image) -> tuple[Image.Image, bytes]:
    """Resizes longest side to `<= 1024 px` (no upscaling) and strips metadata (AI-005)."""
    sanitized = img.convert("RGB").copy()
    longest = max(sanitized.width, sanitized.height)
    if longest > SANITIZED_MAX_SIDE_PX:
        sanitized.thumbnail(
            (SANITIZED_MAX_SIDE_PX, SANITIZED_MAX_SIDE_PX),
            Image.Resampling.LANCZOS,
        )
    return sanitized, _encode_stripped_jpeg(sanitized, quality=85)


def generate_blurred_thumbnail(img: Image.Image) -> tuple[bytes, int, int]:
    """Creates a `<= 160 px` wide heavily Gaussian-blurred JPEG with no metadata (AI-005)."""
    thumb = img.convert("RGB").copy()
    if thumb.width > BLUR_THUMB_MAX_WIDTH_PX:
        target_height = max(1, round(thumb.height * (BLUR_THUMB_MAX_WIDTH_PX / thumb.width)))
        thumb = thumb.resize(
            (BLUR_THUMB_MAX_WIDTH_PX, target_height),
            Image.Resampling.BILINEAR,
        )
    blurred = thumb.filter(ImageFilter.GaussianBlur(radius=BLUR_GAUSSIAN_RADIUS))
    data = _encode_stripped_jpeg(blurred, quality=70)
    return data, blurred.width, blurred.height


def _decode_and_validate_jpeg(raw_bytes: bytes) -> tuple[Image.Image | None, GateResult | None]:
    """Validates AI-004 byte cap, JPEG decodability, pixel cap, and minimum short side."""
    if not raw_bytes:
        return None, GateResult(
            decision="rejected",
            code="INVALID_JPEG",
            reason="Empty or invalid image file",
        )
    if len(raw_bytes) > MAX_JPEG_BYTES:
        return None, GateResult(
            decision="rejected",
            code="FILE_TOO_LARGE",
            reason="Photo exceeds 2 MB limit",
        )

    previous_limit = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            if (opened.format or "").upper() != "JPEG":
                return None, GateResult(
                    decision="rejected",
                    code="INVALID_JPEG",
                    reason="File is not a valid JPEG image",
                )
            width, height = opened.size
            if width * height > MAX_IMAGE_PIXELS:
                return None, GateResult(
                    decision="rejected",
                    code="TOO_MANY_PIXELS",
                    reason="Photo exceeds 20 MP limit",
                )
            if min(width, height) < MIN_SHORT_SIDE_PX:
                return None, GateResult(
                    decision="rejected",
                    code="IMAGE_TOO_SMALL",
                    reason="Photo resolution too low (min 320 px)",
                )
            opened.load()
            oriented = ImageOps.exif_transpose(opened)
            return oriented.convert("RGB"), None
    except Image.DecompressionBombError:
        return None, GateResult(
            decision="rejected",
            code="TOO_MANY_PIXELS",
            reason="Photo exceeds 20 MP limit",
        )
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError):
        return None, GateResult(
            decision="rejected",
            code="INVALID_JPEG",
            reason="File is not a decodable JPEG image",
        )
    finally:
        Image.MAX_IMAGE_PIXELS = previous_limit


async def evaluate_gate_bytes(
    raw_bytes: bytes,
    *,
    evidence_id: str,
    uploader_id: str | None = None,
    phash_lookup: PhashLookup | None = None,
) -> GateResult:
    """Runs Stage 1 validation, sanitization, blur generation, quality, and pHash checks."""
    oriented, failure = _decode_and_validate_jpeg(raw_bytes)
    if failure is not None or oriented is None:
        return failure or GateResult(
            decision="rejected",
            code="INVALID_JPEG",
            reason="File is not a decodable JPEG image",
        )

    sanitized_img, sanitized_jpeg = generate_sanitized_jpeg(oriented)
    blur_jpeg, blur_width, blur_height = generate_blurred_thumbnail(sanitized_img)

    gray = np.asarray(sanitized_img.convert("L"), dtype=np.float64)
    lap_var = compute_laplacian_variance(gray)
    mean_lum, p95_lum = compute_luminance_stats(gray)
    phash_bits = compute_phash_bits(sanitized_img)

    base_fields: dict[str, Any] = {
        "sanitized_jpeg": sanitized_jpeg,
        "sanitized_width": sanitized_img.width,
        "sanitized_height": sanitized_img.height,
        "blur_jpeg": blur_jpeg,
        "blur_width": blur_width,
        "blur_height": blur_height,
        "phash_bits": phash_bits,
        "laplacian_variance": round(lap_var, 2),
        "mean_luminance": round(mean_lum, 2),
        "p95_luminance": round(p95_lum, 2),
    }

    # AI-006: Blur check (Laplacian variance < 60).
    if lap_var < BLUR_VARIANCE_THRESHOLD:
        return GateResult(
            decision="flagged",
            code="TOO_BLURRY",
            reason="Photo too blurry",
            **base_fields,
        )

    # AI-007: Dark check (mean < 35 AND p95 < 90). Night streetlights pass p95 >= 90.
    if mean_lum < DARK_MEAN_THRESHOLD and p95_lum < DARK_P95_THRESHOLD:
        return GateResult(
            decision="flagged",
            code="TOO_DARK",
            reason="Photo too dark",
            **base_fields,
        )

    # AI-008: 64-bit pHash repeat check over the last 30 days.
    if phash_lookup is not None:
        matches = await phash_lookup.find_similar_phashes(
            phash_bits,
            exclude_evidence_id=evidence_id,
            lookback_days=PHASH_LOOKBACK_DAYS,
            max_distance=PHASH_HAMMING_THRESHOLD,
        )
        if matches:
            best = matches[0]
            if uploader_id is not None and best.uploader_id == uploader_id:
                return GateResult(
                    decision="rejected",
                    code="REPEAT_UPLOAD",
                    reason="Duplicate photo submitted recently",
                    matched_evidence_id=best.evidence_id,
                    matched_distance=best.distance,
                    **base_fields,
                )
            return GateResult(
                decision="flagged",
                code="SIMILAR_UPLOAD",
                reason="Similar photo submitted recently",
                matched_evidence_id=best.evidence_id,
                matched_distance=best.distance,
                **base_fields,
            )

    return GateResult(decision="pass", **base_fields)


async def run_stage1_gatekeeper(
    *,
    evidence_id: str,
    object_path: str,
    uploader_id: str | None,
    storage: StorageClient,
    phash_lookup: PhashLookup | None = None,
) -> GateResult:
    """Downloads `object_path` from private storage, runs Stage 1, and uploads `blur_path`."""
    raw_bytes = await storage.download_private(object_path)
    result = await evaluate_gate_bytes(
        raw_bytes,
        evidence_id=evidence_id,
        uploader_id=uploader_id,
        phash_lookup=phash_lookup,
    )
    if result.blur_jpeg is not None:
        blur_path = build_blur_object_path(evidence_id)
        await storage.upload_private(blur_path, result.blur_jpeg, content_type="image/jpeg")
        result = result.model_copy(update={"blur_path": blur_path})
    return result
