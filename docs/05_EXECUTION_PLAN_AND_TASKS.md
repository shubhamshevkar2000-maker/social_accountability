---
doc_id: DOC-05
version: 1.0.3-draft
status: draft
target_release: v1.0-MVP
last_updated: 2026-12-30
related_docs: [DOC-01, DOC-02, DOC-03, DOC-04, DOC-06]
---
# Execution Plan

Do tasks in order. Check the box only when the Done test passes. Stop at each gate. v1.1 tasks wait until the v1.0 pilot gate passes.

## Milestone 0: Monorepo and database [v1.0-MVP]
- [x] **TASK-001** Scaffold Turborepo + pnpm. Files: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `apps/*`, `packages/shared`, `.env.example`, `.gitignore`. Refs: FR-001. Done: `pnpm install && pnpm lint && pnpm typecheck` pass.
- [x] **TASK-002** Shared enums and Zod. Files: `packages/shared/src/**`. Refs: API-005–012, API-032–034 (incl. `UserRole`, `ReactionType`, `EvidenceKind`, `AppealReq`, `UpdateStaffReq`, `ResolutionReq.locationSource`). Done: unit tests for valid and invalid payloads.
- [x] **TASK-003** Migrations. Files: `supabase/migrations/0001_init.sql`, `0002_triggers.sql`. Refs: DB-001–017 (incl. `wards_boundary_gix`, `set_updated_at()`, guarded `broadcast_issue()`, consent/appeal/`blur_path`/`upload_intents` columns & partial index). Done: `supabase db reset` succeeds; RLS on every table.
- [x] **TASK-004** Seed and private/public storage buckets. Files: `supabase/seed.sql`, `supabase/config.jsonc`. Refs: DB-002–004. Done: a pilot point resolves to VASHI-PILOT and every category has a rule.
- [x] **TASK-005** CI. Files: `.github/workflows/ci.yml`. Refs: FR-015. Done: lint, typecheck, TS tests and pytest run on push.
**Gate 0:** clean clone builds.

## Milestone 1: Core API and auth [v1.0-MVP]
- [x] **TASK-006** Fastify skeleton, errors, request ids, health. Files: `apps/api/src/{server,plugins,routes/health}.ts`. Refs: API-001. Done: health reports DB.
- [x] **TASK-007** JWT, role and scope middleware. Files: `apps/api/src/plugins/{auth,rbac}.ts`. Refs: FR-001, FR-019, DB-005. Done: matrix tests for anon, wrong role, wrong scope.
- [x] **TASK-008** Profile and deletion. Files: `routes/me.ts`. Refs: API-002–004, FR-025. Done: deletion anonymises reports and removes tokens.
- [x] **TASK-009** Signed uploads. Files: `routes/uploads.ts`, `services/storage.ts`. Refs: API-005, DB-016, FR-006. Done: another user's uploadId is refused; `citizen` refused `after`; staff refused without in-scope `issueId`.
- [x] **TASK-010** Create issue with synchronous ward lookup and outbox. Files: `routes/issues.ts`, `services/issues.ts`. Refs: API-006, DB-002/006/007/010/012, FR-007, FR-008. Done: 10 concurrent same-key calls create one issue; `ward_id` resolved via `ST_Covers` inside TX; consent required; works with AI worker and Redis off.
- [x] **TASK-011** Feed, detail, timeline, mine, ward locate. Files: `routes/issues.read.ts`, `routes/wards.ts`. Refs: API-007–010, API-018, FR-009, FR-011, FR-014. Done: cursor pages (`recent`, `nearby`, `priority` formula with frozen `asOf`) without gaps; `flagged`/`manual_review` excluded from feed; no personal data; unverified/PII media uses `blur_path` signed URL or placeholder, `needs_community_verification` unblurred when `contains_pii=false`.
- [x] **TASK-012** Reactions, community verification, and one-time appeal. Files: `routes/reactions.ts`, `routes/appeals.ts`, `services/verification.ts`. Refs: API-011/012/032, DB-006/008, FR-012–014. Done: self-confirm refused; third weighted confirmer verifies and routes; reporter can appeal a rejected issue once (`manual_review`), second appeal returns 409.
- [x] **TASK-013** Rate limits and push tokens. Files: `plugins/ratelimit.ts`, `routes/push.ts`. Refs: API-017, DB-013. Done: sixth report in an hour returns 429.
**Gate 1:** API integration tests pass.

## Milestone 2: Citizen mobile [v1.0-MVP]
- [x] **TASK-014** Expo app, NativeWind, router, auth, onboarding (18+ / DPDP consent via `API-003`). Files: `apps/mobile/app/**`, `src/lib/{supabase,api}.ts`. Refs: FR-001, API-003. Done: sign-in and consent capture on a real Android phone.
- [x] **TASK-015** Camera, location, compression. Files: `src/features/report/**`. Refs: FR-002–005. Done: 5 MB photo ≤ 2 MB (~300 KB typical); GPS sent; gallery flagged.
- [x] **TASK-016** Publish flow, optimistic UI, retry. Files: `src/features/report/publish.ts`. Refs: API-005/006, FR-007, FR-008. Done: airplane-mode retry creates one issue.
- [x] **TASK-017** Feed and map. Files: `app/(tabs)/{index,map}.tsx`. Refs: API-007, FR-009, FR-010. Done: filters and pagination work.
- [x] **TASK-018** Detail, reactions, My Reports (incl. one-time appeal), profile. Files: `app/issue/[id].tsx`, `app/(tabs)/{mine,profile}.tsx`. Refs: API-004, 008–012, 032, FR-011–014, FR-025. Done: realtime badge update and appeal submission work.
- [x] **TASK-019** Push registration and deep links. Files: `src/lib/push.ts`. Refs: API-017, FR-017. Done: tapping a push opens the issue.
**Gate 2:** end-to-end report on device (stays "AI Checking").

## Milestone 3: AI worker [v1.0-MVP]
- [x] **TASK-020** Worker, outbox relay, ARQ (`poll_delay = 2.0–5.0` s), health. Files: `apps/ai-worker/app/{main,worker,outbox}.py`. Refs: DB-012, AI-022–024. Done: rows created while Redis was down are processed after recovery.
- [x] **TASK-021** Gatekeeper + `blur_path` generation. Files: `app/stages/gate.py`. Refs: AI-004–008. Done: fixtures for each rejection; low-res blurred JPEG uploaded to private bucket.
- [x] **TASK-022** Gemini analysis. Files: `app/schemas.py`, `app/stages/analyze.py`, `app/prompts/civic_v1.txt`. Refs: AI-001–003, AI-009–011. Done: verify exact `GEMINI_MODEL` / `EMBEDDING_MODEL` IDs against current Google AI Studio docs; mocked and one live call validate.
- [x] **TASK-023** Gating, department routing, media publish. Files: `app/stages/decide.py`. Refs: AI-012–016, DB-011, FR-016. Done: table-driven tests of every row; uses `ward_id` from `POST /issues` (fallback `ST_Covers` if null); publishes `public_path` for `needs_community_verification` when `contains_pii=false`.
- [ ] **TASK-024** Push sender and sweepers. Files: `app/jobs/{push,sweep,cleanup}.py`. Refs: FR-017, AI-024. Done: stale pending moves to manual_review; orphans deleted.
- [ ] **TASK-025** Five-case suite, cost cap, retries. Files: `tests/**`. Refs: AI-021–023, §10. Done: T1–T5 pass.
**Gate 3:** real photo verified in < 20 s p95 over 20 runs.

## Milestone 4: Officer web [v1.0-MVP]
- [ ] **TASK-026** Next.js, officer auth, layout. Files: `apps/web/app/**`. Refs: FR-019, API-002. Done: citizen accounts are refused.
- [ ] **TASK-027** Queue (incl. unrouted for `dept_head`/`super_admin`) and detail [v1.0-MVP]. Files: `app/(officer)/issues/**`. Refs: API-008, 009, 019, FR-020, FR-033. Done: out-of-scope issue returns 404.
- [ ] **TASK-028** Actions and mobile-responsive resolution drawer [v1.0-MVP]. Files: `routes/officer.ts`, `components/actions/**`. Refs: API-020–023, FR-021, FR-022. Done: Playwright acknowledge → resolve; supports phone GPS and desktop `locationSource="manual"` with mandatory note (>= 10 chars); reroute clears assignee and resets to `open`.
- [ ] **TASK-029** Analytics and heatmap [v1.0-MVP]. Files: `app/(officer)/analytics/**`. Refs: API-024/025, FR-023. Done: figures match seeded data.
- [ ] **TASK-030** Moderation (incl. appealed `manual_review`) [v1.0-MVP]. Files: `app/(officer)/moderation/**`, `routes/moderation.ts`. Refs: API-027/028, API-032, DB-014, FR-018. Done: every action logged.
- [ ] **TASK-031** Admin (staff invite/list/update/suspend + routing rules) [v1.0-MVP]. Files: `app/(admin)/**`, `routes/admin.ts`. Refs: API-029/030/033/034, FR-024. Done: invite, suspend, and routing rule updates work; no public signup; wards/departments stay migration-managed.
**Gate 4:** officer flow passes on desktop and mobile-responsive phone browser [v1.0-MVP].

## Milestone 5: Testing and Vashi pilot [v1.0-MVP]
- [ ] **TASK-033** [v1.0-MVP] E2E, security pass (RBAC, upload abuse, secrets), 50-user load test. Files: `tests/e2e/**`. Refs: FR-008, FR-020. Done: no critical findings; docs/02 §5 targets met.
- [ ] **TASK-034** [v1.0-MVP] Replace the placeholder ward and verify departments. Files: new migration. Refs: DB-002–004. Done: sourced and dated; owner approves.
- [ ] **TASK-035** [v1.0-MVP] Privacy notice, terms, takedown contact, legal review. Files: `apps/web/app/(public)/{privacy,terms}/**`. Refs: FR-025. Done: linked from onboarding.
- [ ] **TASK-036** [v1.0-MVP] Deploy, backups, alerts, EAS Android build. Files: `render.yaml`, `eas.json`, `docs/RUNBOOK.md`. Refs: API-001. Done: restore rehearsed; pilot testers installed.
**Gate 5: v1.0.0 release.**

## Milestone 6: v1.1-Pilot (after Gate 5)
- [ ] **TASK-032** Field PWA [v1.1-Pilot]. Files: `app/(field)/**`, `app/manifest.ts`. Refs: API-026, FR-031. Done: After photo from a phone browser.
- [ ] **TASK-037** Clustering, suggest-only first. Files: `app/stages/cluster.py`. Refs: AI-017–020, FR-026. Done: precision measured.
- [ ] **TASK-038** Evidence and comments. Files: `routes/{evidence,comments}.ts`, mobile detail. Refs: API-013–015, FR-027, FR-028. Done: moderated.
- [ ] **TASK-039** Trust score. Files: `services/trust.ts`. Refs: DB-015, FR-029. Done: every rule tested.
- [ ] **TASK-040** Closure voting. Files: `routes/votes.ts`, scheduled job. Refs: API-016, DB-017, FR-030. Done: all three outcomes tested.
- [ ] **TASK-041** Offline drafts. Files: `apps/mobile/src/stores/drafts.ts`. Refs: FR-032. Done: draft survives app restart and posts once.
