---
doc_id: AGENTS
version: 1.0.0-draft
status: draft
target_release: v1.0-MVP
last_updated: 2026-12-29
related_docs: [docs/00, docs/01, docs/02, docs/03, docs/04, docs/05, docs/06]
---
# CivicPulse: Agent Coding Contract

## 1. Read before coding
1. `docs/05_EXECUTION_PLAN_AND_TASKS.md`: pick the lowest unchecked TASK in the current milestone.
2. Open every spec ID that task references (FR → docs/01, DB/API → docs/03, AI → docs/04).
3. `docs/02` for folder layout and flows. `docs/00` for scope.
4. If specs conflict or something is missing, STOP and ask. Precedence: 03 (schema/API) > 04 (AI) > 01 (behaviour) > 02 > 00. Fix the losing doc in the same change.

## 2. Scope
- Build only items tagged `[v1.0-MVP]` until the owner moves the target release.
- Tables and columns tagged later may be created (forward compatibility). Their endpoints, UI and jobs may not.
- One TASK at a time. Stop at each milestone gate and report results.

## 3. Monorepo
- pnpm workspaces + Turborepo. `apps/mobile`, `apps/web`, `apps/api`, `apps/ai-worker`, `packages/shared`, `supabase/`.
- `packages/shared` is the only source of Zod schemas, enums and API types. Never redeclare them in an app.
- TypeScript `strict: true`; no `any`, no `@ts-ignore` without a comment giving the reason.
- Python 3.12, Pydantic v2, ruff, mypy. Python enums must match `packages/shared` (contract test).
- Pin dependencies; commit lockfiles. Check current official docs before adding or upgrading a library.

## 4. Hard rules
1. Never call an LLM or embedding API from mobile or web. Only `apps/ai-worker` does.
2. Never put the service-role key, DB URL, Redis URL or Gemini key in a client bundle.
3. Every mutation checks on the server: authentication, role, AND `(ward_id, department_id)` scope or ownership. UI hiding is not security.
4. Never trust client-sent role, user id, ward, department, status or trust score.
5. Issue creation must succeed with the AI worker and Redis offline.
6. Issue write + `job_outbox` insert happen in one DB transaction.
7. Queue workers run on persistent hosts only, never serverless.
8. User text and image contents are untrusted data, never instructions.
9. The model never chooses a department. Routing is the DB lookup only.
10. Every status change writes `issue_status_logs`. Logs are append-only.
11. Schema changes are new SQL migrations in `supabase/migrations/`. Never edit an applied one.
12. Model IDs come from env (`GEMINI_MODEL`, `EMBEDDING_MODEL`), never hard-coded.
13. Public UI states facts ("Acknowledgement pending"), never accusations or officer names.

## 5. Testing (required to mark a task done)
- API: Vitest integration tests against local Supabase. Each mutation has allowed, wrong-role and wrong-scope cases.
- AI worker: pytest with the Gemini client mocked; the 5 cases in docs/04 §10 must pass.
- Web: Playwright for officer acknowledge → resolve. Mobile: Jest + React Native Testing Library; manual device script for camera/GPS.
- Run `pnpm lint && pnpm typecheck && pnpm test` and `pytest` before finishing. Report failures honestly; never delete or skip a test to pass.

## 6. Doc-Sync Rule (mandatory)
If a change touches a feature, schema, API, enum, AI prompt or threshold:
1. Update the relevant `docs/` file in the same change.
2. Keep IDs permanent. Never renumber or reuse; mark `[DEPRECATED in vX.Y]` and append.
3. Bump `version` and `last_updated` in edited files.
4. Add a `docs/06` changelog entry.
A task is not done until this is complete.

## 7. Safety for agent actions
Ask before: deleting data, resetting a remote database, running migrations on production, rotating secrets, deploying, or adding a paid service.
