"""Pydantic v2 enums and Stage 2 schemas mirroring `packages/shared` and docs/04 AI-009."""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field


class UserRole(StrEnum):
    """Mirrors SQL enum `user_role` and `packages/shared` `UserRole`."""

    citizen = "citizen"
    field_staff = "field_staff"
    ward_officer = "ward_officer"
    dept_head = "dept_head"
    super_admin = "super_admin"


class Category(StrEnum):
    """Mirrors SQL enum `issue_category`, `packages/shared` `Category`, and docs/04 AI-009."""

    pothole = "pothole"
    garbage = "garbage"
    open_manhole = "open_manhole"
    exposed_wire = "exposed_wire"
    streetlight = "streetlight"
    water_leak = "water_leak"
    drainage = "drainage"
    fallen_tree = "fallen_tree"
    encroachment = "encroachment"
    other = "other"


class VerificationStatus(StrEnum):
    """Mirrors SQL enum `verification_status` and `packages/shared` `VerificationStatus`."""

    pending_verification = "pending_verification"
    ai_verified = "ai_verified"
    needs_community_verification = "needs_community_verification"
    community_verified = "community_verified"
    moderator_verified = "moderator_verified"
    flagged = "flagged"
    rejected = "rejected"
    manual_review = "manual_review"


class IssueStatus(StrEnum):
    """Mirrors SQL enum `issue_status` and `packages/shared` `IssueStatus`."""

    open = "open"
    acknowledged = "acknowledged"
    assigned = "assigned"
    in_progress = "in_progress"
    resolved_pending_verification = "resolved_pending_verification"
    resolved = "resolved"
    closed = "closed"
    reopened = "reopened"
    merged = "merged"


class ReactionType(StrEnum):
    """Mirrors SQL enum `reaction_type` and `packages/shared` `ReactionType`."""

    confirm = "confirm"
    im_affected = "im_affected"
    report_incorrect = "report_incorrect"


class EvidenceKind(StrEnum):
    """Mirrors SQL enum `evidence_kind` and `packages/shared` `EvidenceKind`."""

    original = "original"
    evidence = "evidence"
    after = "after"


class CaptureSource(StrEnum):
    """Mirrors SQL check `issue_evidence.capture_source` and `packages/shared` `CaptureSource`."""

    camera = "camera"
    gallery = "gallery"
    browser = "browser"


class LocationSource(StrEnum):
    """Mirrors `issue_evidence.location_source` and `packages/shared` `LocationSource`."""

    gps = "gps"
    manual = "manual"


class CivicAnalysisResult(BaseModel):
    """Strict Stage 2 vision analysis output schema (docs/04 AI-009)."""

    model_config = ConfigDict(extra="forbid")

    is_valid_civic_issue: bool
    is_screen_or_edited: bool
    rejection_reason: str | None = Field(max_length=200)
    category: Category
    severity_score: int = Field(ge=1, le=5)
    confidence: float = Field(ge=0, le=1, allow_inf_nan=False)
    short_summary: str = Field(max_length=140)
    suggested_action: str = Field(max_length=200)
    contains_pii: bool


class AnalysisOutcome(BaseModel):
    """Validated Stage 2 result plus telemetry metadata (no image/description/key content)."""

    model_config = ConfigDict(extra="forbid")

    result: CivicAnalysisResult
    model_name: str
    prompt_version: str
    prompt_tokens: int | None = Field(default=None, ge=0)
    output_tokens: int | None = Field(default=None, ge=0)
    total_tokens: int | None = Field(default=None, ge=0)
    latency_ms: int = Field(ge=0)
    attempts: int = Field(ge=1)
