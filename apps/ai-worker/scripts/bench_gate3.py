"""Manual Gate 3 latency benchmark across 20 varied synthetic JPEGs (Stage 1 + live Stage 2).

Usage:
    uv --directory apps/ai-worker run python scripts/bench_gate3.py

NOTE: Uses synthetic sharp JPEG textures because real municipal field photos are not yet available.
Re-run with real pilot photos once collected during the Vashi pilot calibration sprint.
"""

from __future__ import annotations

import asyncio
import io
import math
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

# Ensure `app` is importable when invoked directly as `python scripts/bench_gate3.py`.
WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app.config import load_config, sanitize_error_message  # noqa: E402
from app.pipeline import TokenBucketRateLimiter, estimate_cost_usd  # noqa: E402
from app.stages.analyze import GeminiVisionClient, analyze_issue  # noqa: E402
from app.stages.gate import evaluate_gate_bytes  # noqa: E402

SAMPLE_COUNT = 20
TARGET_P95_SECONDS = 20.0


def _generate_synthetic_jpeg(index: int) -> bytes:
    """Builds a varied sharp synthetic JPEG guaranteed to pass Stage 1 AI-004–AI-007 checks."""
    rng = np.random.default_rng(1000 + index)
    width = 640 + (index % 4) * 160
    height = 480 + (index % 3) * 120
    block = 16 + (index % 5) * 8

    arr = np.full((height, width, 3), 120 + (index % 3) * 10, dtype=np.uint8)
    for y in range(0, height, block):
        for x in range(0, width, block):
            if ((x // block) + (y // block)) % 2 == 0:
                color = rng.integers(165, 250, size=3, dtype=np.uint8)
            else:
                color = rng.integers(15, 85, size=3, dtype=np.uint8)
            arr[y : y + block, x : x + block] = color

    # Add a distinct diagonal stripe band per sample so each image differs structurally.
    y_idx, x_idx = np.ogrid[:height, :width]
    stripe = ((x_idx + y_idx + index * 25) % 90) < 12
    arr[stripe] = rng.integers(30, 230, size=3, dtype=np.uint8)

    img = Image.fromarray(arr, mode="RGB")
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=85)
    return buf.getvalue()


def _percentile(sorted_values: list[float], pct: float) -> float:
    if not sorted_values:
        return 0.0
    rank = max(0, math.ceil((pct / 100.0) * len(sorted_values)) - 1)
    return sorted_values[min(rank, len(sorted_values) - 1)]


async def main() -> int:
    cfg = load_config()
    api_key = cfg.get_gemini_api_key()
    if not api_key:
        print("ERROR: GEMINI_API_KEY is not set in environment or apps/ai-worker/.env.")
        return 1

    model = cfg.gemini_model
    print(
        f"Gate 3 Synthetic Latency Benchmark | samples={SAMPLE_COUNT} | model={model} "
        f"| max_rpm={cfg.ai_max_rpm} | note=synthetic JPEGs (not real field photos)"
    )

    vision_client = GeminiVisionClient(api_key=api_key)
    rate_limiter = TokenBucketRateLimiter(cfg.ai_max_rpm)

    latencies_s: list[float] = []
    passed_stage1 = 0
    succeeded = 0
    failed = 0
    total_cost_usd = 0.0

    for idx in range(SAMPLE_COUNT):
        raw_jpeg = _generate_synthetic_jpeg(idx)
        gate_start = time.perf_counter()
        gate_result = await evaluate_gate_bytes(raw_jpeg, evidence_id=f"bench-{idx}")
        if gate_result.decision != "pass" or gate_result.sanitized_jpeg is None:
            print(
                f"[{idx + 1:02d}/{SAMPLE_COUNT}] stage1={gate_result.decision} "
                f"code={gate_result.code}"
            )
            continue
        passed_stage1 += 1
        gate_elapsed_s = time.perf_counter() - gate_start

        # Respect AI_MAX_RPM outside per-request latency measurement.
        await rate_limiter.acquire()
        analyze_start = time.perf_counter()
        try:
            outcome = await analyze_issue(
                image_jpeg=gate_result.sanitized_jpeg,
                description=f"Synthetic benchmark sample {idx + 1}",
                model_name=model,
                vision_client=vision_client,
                timeout_s=cfg.gemini_timeout_s,
            )
            sample_s = gate_elapsed_s + (time.perf_counter() - analyze_start)
            cost_usd = estimate_cost_usd(
                prompt_tokens=outcome.prompt_tokens,
                output_tokens=outcome.output_tokens,
                input_cost_per_million_usd=cfg.ai_input_cost_per_million_usd,
                output_cost_per_million_usd=cfg.ai_output_cost_per_million_usd,
            )
            latencies_s.append(sample_s)
            total_cost_usd += cost_usd
            succeeded += 1
            print(
                f"[{idx + 1:02d}/{SAMPLE_COUNT}] ok latency={sample_s:.2f}s "
                f"tokens=({outcome.prompt_tokens},{outcome.output_tokens}) "
                f"cost=${cost_usd:.6f}"
            )
        except Exception as exc:
            failed += 1
            print(
                f"[{idx + 1:02d}/{SAMPLE_COUNT}] ERROR "
                f"{sanitize_error_message(str(exc), max_length=160)}"
            )

    sorted_lats = sorted(latencies_s)
    p50 = _percentile(sorted_lats, 50)
    p95 = _percentile(sorted_lats, 95)
    max_lat = max(sorted_lats, default=0.0)
    passed_gate = succeeded > 0 and failed == 0 and p95 < TARGET_P95_SECONDS

    print("\n--- Summary (Synthetic JPEGs) ---")
    print(f"stage1_passed={passed_stage1}/{SAMPLE_COUNT} succeeded={succeeded} failed={failed}")
    print(
        f"p50={p50:.2f}s p95={p95:.2f}s max={max_lat:.2f}s "
        f"(target p95 < {TARGET_P95_SECONDS:.1f}s)"
    )
    print(f"estimated_total_cost_usd=${total_cost_usd:.6f}")
    print(f"GATE_3_LATENCY_CHECK={'PASS' if passed_gate else 'FAIL'}")
    return 0 if passed_gate else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
