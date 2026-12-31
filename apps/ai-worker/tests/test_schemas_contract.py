"""Contract tests verifying Python enums match `packages/shared` & SQL/AI-009."""

from __future__ import annotations

import re
from enum import StrEnum
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.schemas import (
    CaptureSource,
    Category,
    CivicAnalysisResult,
    EvidenceKind,
    IssueStatus,
    LocationSource,
    ReactionType,
    UserRole,
    VerificationStatus,
)

SHARED_ENUMS_PATH = (
    Path(__file__).resolve().parents[3] / "packages" / "shared" / "src" / "enums" / "index.ts"
)


def _extract_ts_zod_enum_values(ts_source: str, export_name: str) -> list[str]:
    pattern = re.compile(
        rf"export\s+const\s+{re.escape(export_name)}\s*=\s*z\.enum\(\[(.*?)\]\);",
        re.DOTALL,
    )
    match = pattern.search(ts_source)
    assert match is not None, f"Could not find z.enum export '{export_name}' in {SHARED_ENUMS_PATH}"
    return re.findall(r"['\"]([^'\"]+)['\"]", match.group(1))


ENUM_PAIRS: list[tuple[str, type[StrEnum]]] = [
    ("UserRole", UserRole),
    ("Category", Category),
    ("VerificationStatus", VerificationStatus),
    ("IssueStatus", IssueStatus),
    ("ReactionType", ReactionType),
    ("EvidenceKind", EvidenceKind),
    ("CaptureSource", CaptureSource),
    ("LocationSource", LocationSource),
]


@pytest.mark.parametrize(("ts_name", "py_enum"), ENUM_PAIRS)
def test_python_enum_matches_packages_shared(ts_name: str, py_enum: type[StrEnum]) -> None:
    ts_source = SHARED_ENUMS_PATH.read_text(encoding="utf-8")
    ts_values = _extract_ts_zod_enum_values(ts_source, ts_name)
    py_values = [member.value for member in py_enum]
    assert py_values == ts_values


def test_civic_analysis_result_valid_payload() -> None:
    payload = {
        "is_valid_civic_issue": True,
        "is_screen_or_edited": False,
        "rejection_reason": None,
        "category": "open_manhole",
        "severity_score": 5,
        "confidence": 0.93,
        "short_summary": "Open manhole on pedestrian walkway near bus stop.",
        "suggested_action": "Barricade immediately and dispatch drainage crew.",
        "contains_pii": False,
    }
    parsed = CivicAnalysisResult.model_validate(payload)
    assert parsed.category == Category.open_manhole
    assert parsed.severity_score == 5
    assert parsed.confidence == 0.93
    assert parsed.rejection_reason is None


@pytest.mark.parametrize(
    "override",
    [
        {"severity_score": 0},
        {"severity_score": 6},
        {"confidence": -0.01},
        {"confidence": 1.01},
        {"confidence": float("nan")},
        {"confidence": float("inf")},
        {"category": "unknown_category"},
        {"short_summary": "x" * 141},
        {"suggested_action": "x" * 201},
        {"rejection_reason": "x" * 201},
        {"unexpected_extra_field": "nope"},
    ],
)
def test_civic_analysis_result_rejects_invalid_values(override: dict[str, object]) -> None:
    base: dict[str, object] = {
        "is_valid_civic_issue": True,
        "is_screen_or_edited": False,
        "rejection_reason": None,
        "category": "pothole",
        "severity_score": 3,
        "confidence": 0.85,
        "short_summary": "Pothole on main carriageway.",
        "suggested_action": "Patch asphalt surface.",
        "contains_pii": False,
    }
    base.update(override)
    with pytest.raises(ValidationError):
        CivicAnalysisResult.model_validate(base)
