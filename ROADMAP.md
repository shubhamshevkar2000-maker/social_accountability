---
doc_id: ROADMAP
version: 1.0.0
status: active
target_release: v1.0-MVP
last_updated: 2026-12-30
related_docs: [AGENTS, DOC-00, DOC-01, DOC-02, DOC-03, DOC-04, DOC-05, DOC-06]
---

# CivicPulse — Master Execution Roadmap

> **Purpose:** Actionable, end-to-end execution tracker for building, testing, launching, and scaling **CivicPulse** (pilot: **Vashi, Navi Mumbai**).  
> **Source of Truth Precedence:** `docs/03` (Schema/API) > `docs/04` (AI) > `docs/01` (PRD) > `docs/02` (Architecture) > `docs/00` (Master Solution).

---

## 1. Release Overview

| Phase | Release | Target Window | Core Objective | Exit Criteria |
|---|---|---|---|---|
| **Phase 0** | Pre-Flight | Days 1–2 | Clean repo, local toolchain, cloud accounts, env setup | Local Supabase + pnpm + Python 3.12 ready on clean path |
| **Phase 1** | `v1.0-MVP` | Weeks 1–8 | End-to-end citizen reporting, nearby feed, AI verification, moderation, officer web portal, Vashi pilot launch | 100 real pilot reports; p95 feed publish < 1 s after upload; AI p95 < 20 s; < 10% moderator overturns |
| **Phase 2** | `v1.1-Pilot` | Weeks 9–12 | Duplicate clustering, citizen trust score, closure voting, field worker PWA, offline drafts, Marathi/Hindi i18n | Duplicate precision >= 90% (on >= 100 pairs); >= 30% of closures receive citizen votes |
| **Phase 3** | `v2.0-Accountability` | Months 4–6 | Automated SLA escalation, Public Accountability Timeline, Response Scorecard, NGO/RWA portal, multi-ward scale | 3+ active wards; >= 1 institutional partner (RWA/NGO/municipal pilot) |
| **Phase 4** | `v3.0-Intelligence` | Months 7–12 | Hotspot prediction, tiered local CV + LLM cost reduction, official portal bridges, multi-city SaaS tenancy | AI cost per report down 50%; second city live |

---

## 2. Phase 0 — Pre-Flight Setup (Do Before `TASK-001`)

Complete these one-time setup tasks before writing application code:

- [ ] **Move repository out of OneDrive** to a clean local path with no spaces or parentheses (e.g., `C:\dev\civicpulse`).
- [ ] **Initialize Git** (`git init`, create `main` branch, commit `AGENTS.md`, `ROADMAP.md`, and `docs/00`–`06` as `chore: initialize v1.0.1-draft specs`).
- [ ] **Verify local developer toolchain:**
  - [ ] Node.js 20+ LTS and `pnpm` (corepack enabled)
  - [ ] Python 3.12+, `uv` (or `pip`/`venv`), `ruff`, `mypy`, `pytest`
  - [ ] Docker Desktop + Supabase CLI (`supabase --version`)
  - [ ] Android physical device with USB debugging (for Expo dev build + camera/GPS tests)
- [ ] **Provision free/starter cloud accounts (separate staging vs. prod keys):**
  - [ ] **Supabase** (choose Mumbai `ap-south-1` region)
  - [ ] **Upstash Redis** (configure ARQ `poll_delay` 2.0–5.0 s to stay within command limits)
  - [ ] **Google AI Studio / Gemini API** (verify active `GEMINI_MODEL` and `EMBEDDING_MODEL` strings; plan paid tier before real citizen photos)
  - [ ] **Vercel** (Officer Web Portal), **Render / Railway** (persistent `api` + `ai-worker`), **Expo EAS** (Android builds & FCM push)

---

## 3. Phase 1 — `v1.0-MVP` Build & Vashi Pilot (Weeks 1–8)

```mermaid
flowchart LR
  M0[M0: Monorepo & DB\nWeek 1] --> M1[M1: Core API & Auth\nWeeks 1-2]
  M1 --> M2[M2: Citizen Mobile\nWeeks 3-4]
  M1 --> M3[M3: AI Worker\nWeek 5]
  M2 --> M4[M4: Officer Web\nWeeks 6-7]
  M3 --> M4
  M4 --> M5[M5: Hardening & Launch\nWeek 8]
```

> **Strict Rule (`AGENTS.md` §2):** Execute **one `TASK` at a time**. Do not start any `[v1.1-Pilot]` feature until **Gate 5 (`v1.0.0`)** passes.

### Milestone 0: Monorepo & Database (Week 1)
- [x] **`TASK-001`** Scaffold Turborepo + `pnpm` workspace (`apps/mobile`, `apps/web`, `apps/api`, `apps/ai-worker`, `packages/shared`, `.env.example`, `.gitignore`).
- [x] **`TASK-002`** Build shared enums & Zod schemas in `packages/shared` (`UserRole`, `Category`, `VerificationStatus`, `IssueStatus`, `ReactionType`, `EvidenceKind`, request/response DTOs) + unit tests.
- [x] **`TASK-003`** Create SQL migrations (`0001_init.sql`, `0002_triggers.sql`) covering `DB-001`–`DB-017`, PostGIS & `pgvector` extensions, GiST/HNSW/B-Tree indexes, `set_updated_at()` triggers, guarded `broadcast_issue()` trigger, and deny-all RLS.
- [x] **`TASK-004`** Configure `supabase/seed.sql` (`VASHI-PILOT` placeholder ward, 7 departments, all 10 category routing rules) and private/public storage buckets in `supabase/config.jsonc`.
- [x] **`TASK-005`** Configure GitHub Actions CI (`.github/workflows/ci.yml`) running lint, typecheck, Vitest, and `pytest`.
- [x] **GATE 0:** Clean clone runs `pnpm install && pnpm lint && pnpm typecheck && supabase db reset` with zero errors.

### Milestone 1: Core API & Auth (Weeks 1–2)
- [x] **`TASK-006`** Fastify server skeleton, structured error format, request IDs, and `GET /health` (`API-001`).
- [x] **`TASK-007`** Supabase JWT verification + server-side DB role & `(ward_id, department_id)` scope RBAC middleware (including unrouted queue access for `dept_head`/`super_admin`) + full matrix tests.
- [x] **`TASK-008`** User profile, 18+/DPDP consent capture, and account deletion/anonymisation (`API-002`–`004`, `FR-025`).
- [ ] **`TASK-009`** Signed upload intent generation with strict role/purpose/issueId guards (`API-005`, `DB-016`).
- [ ] **`TASK-010`** Issue creation fast path (`API-006`): `Idempotency-Key` + `request_hash`, synchronous `ST_Covers` `ward_id` lookup, single-transaction insert (`issues` + `issue_evidence` + `issue_status_logs` + `job_outbox`). Verified with Redis offline.
- [ ] **`TASK-011`** Read endpoints: nearby feed (`nearby`, `recent`, `priority` with frozen `asOf` cursor; excludes `flagged`/`rejected`/`manual_review`), issue detail (safe media URLs/placeholders, zero PII leak), timeline, My Reports, ward locate (`API-007`–`010`, `API-018`).
- [ ] **`TASK-012`** Citizen reactions (`Confirm`, `I'm Affected`, `Report Incorrect`), community verification threshold routing (3 weighted non-reporters), and one-time rejection appeal (`API-011`, `API-012`, `API-032`).
- [ ] **`TASK-013`** Per-user rate limits (5/hr, 15/day, 3/day for accounts < 24 h; 60 reactions/hr) and push token registration (`API-017`).
- [ ] **GATE 1:** All API Vitest integration tests (including RBAC allowed/wrong-role/wrong-scope and concurrency idempotency tests) pass against local Supabase.

### Milestone 2: Citizen Mobile App (Weeks 3–4)
- [ ] **`TASK-014`** Expo Router + NativeWind scaffold, onboarding (independent platform + 112 emergency notice + 18+/DPDP consent), Email OTP & Google sign-in on real Android device (`FR-001`).
- [ ] **`TASK-015`** Live camera capture (default), gallery fallback (`capture_source=gallery`), GPS capture with accuracy check (> 100 m retry / manual pin fallback), and client-side JPEG compression (<= 1600 px, ~300 KB target, <= 2 MB hard cap) (`FR-002`–`005`).
- [ ] **`TASK-016`** End-to-end publish flow (`sign -> PUT -> POST /issues`), optimistic "AI Checking" feed card, in-memory draft retry with idempotency (`FR-007`, `FR-008`).
- [ ] **`TASK-017`** Nearby Feed (radius 0.5–10 km, category filter, sort modes, cursor infinite scroll) and interactive Map View (`FR-009`, `FR-010`).
- [ ] **`TASK-018`** Issue Detail screen (photos/blurred placeholders, mini map, factual timeline, reactions, one-time appeal UI), My Reports tab, and Profile/Delete Account (`FR-011`–`014`, `FR-025`, `API-032`).
- [ ] **`TASK-019`** Expo Push notification registration, foreground/background handling, and deep linking to `/issue/[id]` (`FR-017`).
- [ ] **GATE 2:** Real Android phone captures photo -> publishes -> appears in feed in < 1 s after upload -> airplane-mode retry creates exactly one issue.

### Milestone 3: AI Worker Pipeline (Week 5)
- [ ] **`TASK-020`** Python FastAPI service, Postgres `FOR UPDATE SKIP LOCKED` outbox relay, ARQ worker with configured `poll_delay`, health endpoint, and recovery test when Redis restarts (`DB-012`, `AI-023`, `AI-024`).
- [ ] **`TASK-021`** Stage 1 Gatekeeper: JPEG decode/size/dimension validation, EXIF orientation & strip, <= 1024 px resize, <= 160 px Gaussian-blurred `blur_path` generation, Laplacian blur (< 60), dark check, 64-bit `pHash` repeat detection (`AI-004`–`008`).
- [ ] **`TASK-022`** Stage 2 Vision Analysis: verify active `GEMINI_MODEL` & parameter rules against current Google Gemini docs, implement `CivicAnalysisResult` Pydantic schema (contract-tested against `packages/shared`), hardened `prompts/civic_v1.txt`, and structured output call (`AI-001`, `AI-003`, `AI-009`–`011`).
- [ ] **`TASK-023`** Stage 3 Gating, Routing & Media Publish: confidence/source gating table, reuse `issue.ward_id` for `(ward_id, category) -> department_id` lookup, `contains_pii` blur enforcement, atomic DB update + status log + push outbox (`AI-012`–`016`).
- [ ] **`TASK-024`** Background jobs: Expo Push sender (drop invalid tokens), 30-minute stale `pending_verification -> manual_review` sweeper, and 24-hour orphan upload / 30-day rejected media cleanup (`FR-017`, `AI-024`).
- [ ] **`TASK-025`** Mandatory 5-case verification suite (`T1` Valid hazard, `T2` Uncertain, `T3` Screen photo, `T4` Blurry zero-LLM, `T5` Prompt injection), token/cost logging, daily budget cap, and retry/backoff tests (`AI-021`–`023`).
- [ ] **GATE 3:** Mocked CI tests (`T1`–`T5`) pass + 20 live fixture runs verify in < 20 s p95.

### Milestone 4: Officer Web Portal (Weeks 6–7)
- [ ] **`TASK-026`** Next.js App Router + Tailwind + `shadcn/ui` scaffold, staff-only login guard (rejects citizen accounts), role-aware navigation (`FR-019`).
- [ ] **`TASK-027`** Officer Issue Queue (TanStack Table, severity >= 4 pinned at top, ward/dept/status/age filters, Unrouted tab for `dept_head`/`super_admin`) and Issue Detail Drawer with AI-generated badge (`FR-020`, `FR-033`, `API-019`).
- [ ] **`TASK-028`** Officer lifecycle actions (Acknowledge, Assign, Start Work, Reroute with reason resetting to `open`) and mobile-responsive Resolution Drawer (GPS or manual-with-note After photo) + Playwright E2E test (`FR-021`, `FR-022`, `API-020`–`023`).
- [ ] **`TASK-029`** Department Analytics (status/category counts, median acknowledge time, ageing buckets via Recharts) and Leaflet GIS Heatmap (`FR-023`, `API-024`, `API-025`).
- [ ] **`TASK-030`** Moderation Queue (ordered: privacy/abuse -> AI flagged -> incorrect reports -> appealed/stale) and audited decisions (approve, reject, recategorise, hide, restore) (`FR-018`, `API-027`, `API-028`).
- [ ] **`TASK-031`** Super Admin console: list/invite/suspend staff, manage `(ward_id, department_id)` assignments, and edit routing rules (`FR-024`, `API-029`, `API-030`, `API-033`, `API-034`).
- [ ] **GATE 4:** Full officer flow (acknowledge -> assign -> in_progress -> resolve with After photo) passes Playwright E2E on desktop and mobile viewport; out-of-scope access returns `404`.

### Milestone 5: Hardening, Legal & Vashi Pilot Launch (Week 8)
- [ ] **`TASK-033`** Full cross-platform E2E suite, security audit (RBAC matrix, upload abuse, PII leakage, secret scan), and 50-concurrent-user load test validating latency targets.
- [ ] **`TASK-034`** Replace placeholder `VASHI-PILOT` bounding box with verified official NMMC ward polygon and verified municipal department names via new SQL migration.
- [ ] **`TASK-035`** Publish Privacy Notice, Terms of Use, 18+ DPDP Act consent copy, and Takedown Contact pages (`apps/web/app/(public)/{privacy,terms}`), linked from mobile onboarding.
- [ ] **`TASK-036`** Production deployment (`Vercel`, `Render/Railway`, `Supabase Mumbai`, `Upstash`), automated DB backups + restore drill, alerting (outbox age > 5 min, AI failure rate > 10%), `docs/RUNBOOK.md`, and EAS Android pilot APK/AAB build.
- [ ] **GATE 5 (`v1.0.0` Release):** Tag `v1.0.0`, install on pilot testers' devices in 2–3 Vashi sectors, and begin collecting real pilot metrics.

---

## 4. Phase 2 — `v1.1-Pilot` Community Intelligence & Field Ops (Weeks 9–12)

Start only after **Gate 5 (`v1.0.0`)** and reviewing initial Vashi pilot data:

- [ ] **Pilot Calibration Sprint (Days 1–3 of Phase 2):** Tune `AI-006`–`008` thresholds (blur, darkness, `pHash`) using real Vashi pilot photos and label >= 100 duplicate/non-duplicate pairs for `AI-020`.
- [ ] **`TASK-032`** **Field Worker PWA** (`apps/web/app/(field)/**`, `manifest.ts`, `API-026`, `FR-031`): installable mobile web task list sorted by severity, directions link, browser camera + GPS distance warning (> 50 m requires note).
- [ ] **`TASK-037`** **Stage 4 Duplicate Clustering** (`app/stages/cluster.py`, `AI-017`–`020`, `FR-026`): 768-dim embeddings + PostGIS 50 m / 7-day search + advisory lock. Run in **suggest-only mode** until labelled precision >= 90%, then enable auto-merge (`>= 0.82`).
- [ ] **`TASK-038`** **Community Evidence & Solutions** (`API-013`–`015`, `FR-027`, `FR-028`): allow citizens to attach follow-up photos (`kind='evidence'`) and post moderated comments/solution suggestions.
- [ ] **`TASK-039`** **Internal Citizen Trust Score** (`services/trust.ts`, `DB-015`, `FR-029`): 0–100 internal score (start 50) via `trust_events`, weighting reactions (`clamp(trust/50, 0.25, 1.5)`), moderator-upheld penalties only.
- [ ] **`TASK-040`** **Citizen Resolution Verification Loop** (`API-016`, `DB-017`, `FR-030`): officer After proof sets `resolved_pending_verification`; 7-day voting window (`fixed` vs `not_fixed`) auto-closes or reopens tickets.
- [ ] **`TASK-041`** **Persistent Offline Draft Queue** (`apps/mobile/src/stores/drafts.ts`, `FR-032`): MMKV-backed local draft store that survives app restart and auto-retries on reconnect without duplicate creation.
- [ ] **`IDEA-001` (Optional v1.1 Promotion):** Add Marathi (`mr`) and Hindi (`hi`) localization using `users.locale` (follow `docs/06` §3 doc-update protocol first).
- [ ] **GATE 6 (`v1.1.0` Release):** Duplicate precision >= 90%, >= 30% of resolved tickets receive citizen verification votes, and field staff complete closures via PWA.

---

## 5. Phase 3 — `v2.0-Accountability` Institutional Scale (Months 4–6)

Before coding any `v2.0` item, promote it through `docs/06` §3 (update `docs/00`–`05`, append new `FR`/`DB`/`API`/`TASK` IDs, review doc diff):

- [ ] **Automated SLA Engine & Escalation (`FR-034`):** Per-category/severity `sla_due_at` calculation, overdue alerts, and configurable jurisdiction escalation chain (`Ward Officer -> Dept Head -> Municipal Authority`).
- [ ] **Public Accountability Timeline (`FR-035`):** Factual, timestamped SLA states on public issue pages ("Department notified", "Acknowledgement pending", "Resolution verified") without personal blame.
- [ ] **Department Response Scorecard (`FR-036`, `API-031`):** Public aggregated metrics (acknowledgement time, resolution time, overdue counts, reopened rate, recurring hotspots) with contextual flags (e.g., pending budget/materials).
- [ ] **NGO & RWA Partner Portal (`FR-037`):** Verified resident association and civic NGO accounts to co-verify locality issues, run neighborhood drives, and export structured ward reports.
- [ ] **Multi-Ward Expansion & Admin CRUD (`FR-038`):** UI management for wards, GeoJSON polygon imports, and department rosters to expand across 3+ Navi Mumbai nodes (Vashi, Sanpada, Koparkhairane, Nerul).

---

## 6. Phase 4 — `v3.0-Intelligence` Predictive Civic SaaS (Months 7–12)

- [ ] **Predictive Civic Hotspot Engine (`FR-039`):** Combine historical issue density, recurring coordinates, monsoon/weather feeds, and resolution lag to flag pre-emptive maintenance zones (waterlogging, recurring waste points, road decay).
- [ ] **Tiered AI Pipeline (`FR-040`):** Add a fast, low-cost local computer-vision classifier ahead of the Vision LLM to cut API inference spend by >= 50%.
- [ ] **Official Grievance Portal Bridges (`FR-041`):** Guided complaint handoff or authorized API integration with municipal/state grievance portals (e.g., UPYOG, Aaple Sarkar) only after formal access/approval is secured.
- [ ] **Multi-City SaaS Tenancy (`FR-042`):** Tenant isolation (`city_id` scoping), white-label municipal analytics dashboards, CSR impact reporting, and institutional billing.

---

## 7. Parallel Non-Technical & Vashi Pilot Rollout Track

Run this track alongside engineering so the platform launches to real users instead of an empty feed:

| Timing | Action Item | Deliverable |
|---|---|---|
| **Weeks 1–3** | Identify 2–3 dense Vashi sectors (e.g., Sector 17, Sector 9/10) and interview 10–15 residents on pain points | Validated category & UX notes |
| **Weeks 4–5** | Source official NMMC ward boundaries and municipal department directory for `TASK-034` | Verified GeoJSON + dept mapping |
| **Weeks 6–7** | Recruit 30–50 founding pilot testers via local housing societies, RWAs, and college civic clubs | Pilot WhatsApp/tester group |
| **Week 8** | Draft DPDP Act privacy policy, takedown email/process, and "independent platform" disclaimers (`TASK-035`) | Live `/privacy` & `/terms` pages |
| **Weeks 9–10** | Run 30-day Vashi pilot; log real reports, track resolution rates, moderate daily | Pilot Impact Report (100+ reports) |
| **Weeks 11–12** | Pitch live Vashi Pilot Impact Report (deduplication + hazard stats) to local RWA heads, NGOs, and municipal ward officials | First institutional pilot conversation |

---

## 8. Key Performance & Cost Guardrails

| Metric | Target |
|---|---|
| Client image compression (p95) | < 800 ms (~300 KB JPEG, max 2 MB) |
| `POST /api/v1/issues` latency (p95) | < 500 ms (works with Redis & AI offline) |
| Feed visibility after upload (p95) | < 1 second ("AI Checking" badge) |
| Nearby feed query (p95) | < 400 ms |
| Background AI analysis (p95) | < 20 seconds |
| Redis command budget | Keep ARQ `poll_delay` at `2.0–5.0 s` + outbox relay backoff |
| AI cost cap | Daily USD budget cap enforced in worker (`AI_DAILY_BUDGET_USD`); fallback to `manual_review` |

---

## 9. Daily Operating Loop (Working With Google Antigravity)

Use this exact cycle for every coding session:

1. **Pick 1 Task:** Open `docs/05_EXECUTION_PLAN_AND_TASKS.md` and select the lowest unchecked `TASK-xxx` in the active milestone.
2. **Load Context:** Tell Antigravity:  
   `Read AGENTS.md, docs/05_EXECUTION_PLAN_AND_TASKS.md, and all spec IDs referenced by TASK-xxx. Implement TASK-xxx only and stop after running all verification tests.`
3. **Verify Gates:** Confirm `pnpm lint && pnpm typecheck && pnpm test` (and `pytest` for `apps/ai-worker`) pass with zero skipped tests.
4. **Sync Docs:** If any schema, endpoint, enum, or rule changed, update the impacted `docs/` file and `docs/06_CHANGELOG_AND_VERSIONING.md` in the same change.
5. **Commit Atomically:** Mark `[x]` in both `docs/05_EXECUTION_PLAN_AND_TASKS.md` and `ROADMAP.md`, then commit:  
   `feat(milestone-X): complete TASK-xxx <short description>`
6. **Gate Review:** At the end of every milestone (`Gate 0`–`Gate 5`), perform a manual end-to-end walkthrough before starting the next milestone.

---

## 10. Weekly Progress Log

| Week | Dates | Milestone / Tasks Completed | Blockers / Decisions | Next Week Focus |
|---|---|---|---|---|
| Week 0 | 2026-12-30 | Specs finalized (`v1.0.1-draft`), Roadmap created | Move repo out of OneDrive | Phase 0 + Milestone 0 (`TASK-001`–`005`) |
| Week 1 | | | | |
| Week 2 | | | | |
| Week 3 | | | | |
| Week 4 | | | | |
| Week 5 | | | | |
| Week 6 | | | | |
| Week 7 | | | | |
| Week 8 | | | | |