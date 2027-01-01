---
doc_id: DOC-06
version: 1.0.12-draft
status: draft
target_release: v1.0-MVP
last_updated: 2027-01-01
related_docs: [DOC-00, DOC-05]
---
# Changelog and Versioning

## 1. Versioning
`MAJOR.MINOR.PATCH` for code and docs.
- **MAJOR:** breaking API or schema change, or a new product stage.
- **MINOR:** backward-compatible features.
- **PATCH:** fixes and clarifications.
- Pre-release suffixes: `-draft`, `-rc.1`. Git tag each release `vX.Y.Z`.
- Each doc has its own `version`, bumped when edited.

## 2. ID rules
`FR-`, `DB-`, `API-`, `AI-`, `TASK-`, `IDEA-` are permanent. Never renumber or reuse. Deprecate as `[DEPRECATED in vX.Y]` and append.

## 3. How to propose and apply a version update
- [ ] 1. Add an `IDEA-xxx` to docs/00 §10.
- [ ] 2. Owner accepts and picks a target version.
- [ ] 3. Update docs/00: roadmap and risks.
- [ ] 4. Update impacted specs: 01 (FR), 02 (architecture, RBAC), 03 (schema, API), 04 (AI). Append new IDs.
- [ ] 5. For schema changes, plan an additive migration and rollback; for API changes, keep old mobile clients working.
- [ ] 6. Append TASKs to docs/05 with files, refs and Done criteria.
- [ ] 7. Add a changelog entry here and bump frontmatter.
- [ ] 8. Owner reviews the doc diff. Only then code.

Prompt for the agent: "Apply IDEA-xxx for vX.Y following docs/06 §3. Change docs only, then show me the diff."

## 4. Changelog
### v1.0.12-draft (2027-01-01)
- `docs/03` (`TASK-031`): Specified `InviteStaffReq`, `AdminStaffItem`, `AdminStaffPage`, `UpsertRoutingRuleReq`, `AdminRoutingConfigRes`, and appended `API-037` (`GET /admin/routing-rules`) for read-only migration-managed wards/departments and current routing matrix.

### v1.0.11-draft (2027-01-01)
- `docs/03` (`TASK-030`): Specified `ModerationQueueQuery`, `ModerationQueueItem`, `ModerationQueuePage`, and `ModerationQueueCursorPayload` for `API-027`, plus self-moderation, `hide`/`recategorise` validation, and `issue-media-public` cleanup semantics on `API-028`.

### v1.0.10-draft (2027-01-01)
- `docs/03` (`TASK-029`): Specified `AnalyticsQuery`, `AnalyticsSummaryRes`, `AgeingBuckets`, `HeatmapPoint`, and `AnalyticsHeatmapRes` contracts for `API-024` and `API-025` (strict `403` when requested `wardId`/`departmentId` exceeds caller scope).

### v1.0.9-draft (2027-01-01)
- `docs/03` (`TASK-028`): Appended `API-036` (`GET /officer/issues/:id/routing-options`) returning active departments and non-PII scoped assignable staff for the Assign/Reroute drawer. Added `AcknowledgeReq`, `OfficerRoutingOptionsRes`, and shared officer transition status constants to `packages/shared`.

### v1.0.8-draft (2027-01-01)
**TASK-027 officer queue & detail contract sync** (`docs/03` and `docs/06` bumped to `1.0.8-draft`):
- **Shared schemas (`packages/shared`):** Added `OfficerAgeFilter`, `OfficerQueueQuery`, `OfficerQueueItem`, `OfficerQueuePage`, `OfficerIssueDetail`, and `OfficerQueueCursorPayload` for `API-019` and `API-035`.
- **Appended `API-035` (`GET /officer/issues/:id`):** Staff-scoped companion detail read enforcing `404` for out-of-scope issues (even when publicly verified) and exposing AI badge metadata (`isAiGenerated`, `aiModel`, `confidence`, `suggestedAction`).

### v1.0.7-draft (2026-12-31)
**TASK-022 model ID verification (`docs/04` bumped to `1.0.2-draft`, `docs/06` bumped to `1.0.7-draft`):**
- Verified `gemini-3.5-flash-lite`, `gemini-3.8-flash`, and `gemini-embedding-2` against Google AI Studio / Gemini API documentation (`gemini-2.5-flash` deprecated). Note: live `pytest -m live` check still pending provisioned `GEMINI_API_KEY`.

### v1.0.6-draft (2026-12-30)
**TASK-013 push token schema sync** (`docs/03` and `docs/06` bumped to `1.0.6-draft`):
- **Push registration DTO (`packages/shared`, `docs/03` §4):** Added `PushPlatform` (`"android" | "ios"`) and `PushTokenReq` (`token` 10–512 chars, `platform`) for `API-017`.

### v1.0.5-draft (2026-12-30)
**TASK-012 reaction counts DTO sync** (`docs/03` and `docs/06` bumped to `1.0.5-draft`):
- **Reaction counts response (`packages/shared`, `docs/03` §4):** Added `ReactionCountsRes` (`{ confirmationCount, affectedCount, myReactions, verificationStatus }`) for `API-011` and `API-012`.

### v1.0.4-draft (2026-12-30)
**TASK-008 `/me` schema sync** (`docs/03` and `docs/06` bumped to `1.0.4-draft`):
- **Profile schemas (`packages/shared`, `docs/03` §4):** Added `StaffScopeRes`, `MeRes` (including `locale`), and `PatchMeReq` (non-empty update; `consent_accepted_at` always set server-side) for `API-002` and `API-003`.

### v1.0.3-draft (2026-12-30)
**TASK-004 seed and storage bucket sync** (`docs/03`, `docs/05`, `docs/06` bumped to `1.0.3-draft`; `ROADMAP.md` synced):
- **Canonical storage buckets (`docs/03` §1):** Recorded `issue-media-private` (`public = false`, raw `object_path` and `blur_path`) and `issue-media-public` (`public = true`, stripped `public_path`), both capped at 2 MiB (`2097152` bytes) and `image/jpeg` only.
- **Supabase CLI v3 config filename (`docs/05`, `ROADMAP.md`):** Updated `supabase/config.toml` → `supabase/config.jsonc` to match the file generated by Supabase CLI `3.8.0`.

### v1.0.2-draft (2026-12-30)
**TASK-002 shared schema sync** (`docs/03` and `docs/06` bumped to `1.0.2-draft`):
- **Appeal flag (`docs/03` §3):** Added `canAppeal: boolean` to `IssueDetail` to expose whether the current reporter may submit a one-time appeal under `API-032`.
- **Standard envelopes (`packages/shared`):** Added `ApiError`, `CursorQuery`, `CursorPayload`, and `createPageSchema` helpers implementing `docs/03` §2 and §6.

### v1.0.1-draft (2026-12-29)
**Audit consistency patch** (docs 01–06 bumped to `1.0.1-draft`; existing IDs preserved, new IDs appended):
- **Blurred / unverified media (`docs/01`, `docs/03`, `docs/04`):** Added `issue_evidence.blur_path` (low-res Gaussian-blurred JPEG in private bucket generated in Stage 1 `AI-005`, served via 5 min signed URL) and `IssueDetail.media` nullable `url` + `placeholder: "pending" | "pii" | "hidden"`. Clarified `needs_community_verification` publishes unblurred `public_path` when `contains_pii=false` (`AI-015`).
- **One-time appeal flow (`docs/01`, `docs/03`, `docs/04`, `docs/05`):** Added `issues.appealed_at` and `issues.appeal_reason`, `AppealReq`, and appended `API-032` (`POST /issues/:id/appeal`, reporter only, once per rejected issue → `manual_review`). Updated state diagram in `docs/04` §4 and `FR-014`/§2.4.
- **Unrouted queue RBAC (`docs/02`, `docs/03`):** Granted `dept_head` (ward scope, or global when `ward_id IS NULL`) and `super_admin` access to view (`API-019?unrouted=true`) and reroute (`API-021`) issues where `department_id IS NULL`.
- **Synchronous ward lookup (`docs/02`, `docs/03`, `docs/04`, `docs/05`):** Moved `ST_Covers` `ward_id` resolution into `POST /issues` (`API-006`) so Realtime `ward:{id}` and community-verification routing work when the AI worker is down; Stage 3 (`AI-013`) uses existing `ward_id` (fallback only if null) to resolve `department_id`.
- **v1.0 resolution After-photo workflow (`docs/01`, `docs/03`, `docs/05`):** Made the `v1.0-MVP` officer resolution drawer mobile-responsive (`FR-022`, `TASK-028`) and added `locationSource: "gps" | "manual"` to `ResolutionReq` (desktop manual upload requires note >= 10 chars) and `location_source` to `issue_evidence`.
- **RBAC, admin scope & state rules (`docs/01`, `docs/02`, `docs/03`, `docs/05`):** Fixed `API-010` (`GET /me/issues`), `API-023` (resolution), and `API-026` (field tasks) guard mismatches between `docs/02` §7 and `docs/03` §4; enforced `API-005` (`POST /uploads/sign`) `purpose` rules per role (`citizen` cannot sign `after`; staff require in-scope `issueId`); specified `API-021` reroute clears `assigned_to` and resets `status='open'`; appended `API-033` (`GET /admin/staff`) and `API-034` (`PATCH /admin/staff/:id`) with `UpdateStaffReq`, scoping `FR-024` wards/departments to SQL migrations in v1.0.
- **SQL & query completeness (`docs/03`):** Added `set_updated_at()` `BEFORE UPDATE` triggers for `issues` and `push_tokens`; `wards_boundary_gix` GiST index on `wards(boundary)`; `upload_intents.issue_id`, `expected_size_bytes`, and partial unconsumed cleanup index; `users.consent_accepted_at` and `consent_version` (18+ / DPDP Act gate); excluded `flagged` and `manual_review` from public `API-007` feed SQL; defined exact `sort=priority` formula and cursor shapes; guarded `broadcast_issue()` to fire only on insert or `status`/`verification_status`/`is_hidden` changes and never broadcast hidden/`flagged`/`rejected`/`manual_review` items to `ward:{id}`.
- **Shared Zod, env vars, ARQ & milestone cleanup (`docs/02`, `docs/03`, `docs/04`, `docs/05`):** Exported `UserRole`, `ReactionType`, and `EvidenceKind` in `packages/shared`; added `AI_MAX_RPM`, `AI_DAILY_BUDGET_USD`, `NEXT_PUBLIC_API_URL`, `EXPO_PUBLIC_API_URL`, and ARQ `poll_delay` (`2.0–5.0` s) guidance; moved `TASK-032` (`Field PWA [v1.1-Pilot]`) from Milestone 4 into Milestone 6 so `Gate 4` and `Gate 5` are strictly `v1.0-MVP`; added verification note on `AI-001`/`AI-002` model IDs for `TASK-022`.

### v1.0.0-draft (2026-12-29)
**Added:** initial AGENTS.md and docs 00–06.

**Decisions that differ from or extend the original brief:**
- `gemini-2.5-flash` (shut down 2026-12-01) replaced by configurable `GEMINI_MODEL`, default `gemini-3.5-flash-lite`.
- `verification_status` and `status` are separate columns.
- Unverified media is blurred for other users.
- Postgres outbox relayed by the Python worker; ARQ chosen.
- Auto-verification also requires live camera and GPS.
- Added `contains_pii`, moderator flag, upload intents, AI audit table.

**Open before launch:** official ward boundary and departments (TASK-034); blur/dark/pHash and 0.82 thresholds (AI-006–008, AI-020); legal review (TASK-035).
