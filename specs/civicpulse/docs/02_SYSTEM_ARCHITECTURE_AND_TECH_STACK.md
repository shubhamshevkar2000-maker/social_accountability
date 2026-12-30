---
doc_id: DOC-02
version: 1.0.1-draft
status: draft
target_release: v1.0-MVP
last_updated: 2026-12-29
related_docs: [DOC-03, DOC-04, DOC-05]
---
# System Architecture and Tech Stack

## 1. Decisions
| Choice | Decision |
|---|---|
| API | Fastify + TypeScript |
| ORM | Drizzle (queries); SQL migrations are the schema source |
| Queue | ARQ + Upstash Redis; Postgres outbox is the durable record |
| Clients | Expo (NativeWind, TanStack Query, Zustand, MMKV, react-native-maps); Next.js App Router, shadcn/ui, TanStack Table, Recharts, Leaflet |
| Data | Supabase: Postgres, PostGIS, pgvector, Auth, Storage, Realtime |

MMKV needs an Expo development build (not Expo Go). Check OpenStreetMap tile usage policy before pilot traffic.

## 2. Folder tree
```
civicpulse/
├─ AGENTS.md
├─ docs/
├─ apps/
│  ├─ mobile/   app/ (expo-router)  src/{features,components,lib,stores}
│  ├─ web/      app/(officer)/ app/(field)/ app/(admin)/  components/ lib/
│  ├─ api/      src/{routes,services,repos,plugins,db}  test/
│  └─ ai-worker/ app/{main.py,worker.py,outbox.py,stages/,schemas.py,prompts/}  tests/fixtures/
├─ packages/
│  └─ shared/   src/{enums,schemas,types}
├─ supabase/    migrations/  seed.sql
├─ turbo.json  pnpm-workspace.yaml  package.json  .env.example
```
`apps/ai-worker` has a thin `package.json` so Turborepo can run `lint` and `test` through its Python tooling.

## 3. Fast path
```mermaid
sequenceDiagram
  participant M as Mobile
  participant A as API
  participant S as Storage
  participant D as Postgres
  M->>M: compress, strip EXIF
  M->>A: POST /uploads/sign
  A->>D: insert upload_intent
  A-->>M: signed URL + uploadId
  M->>S: PUT image
  M->>A: POST /issues (Idempotency-Key)
  A->>S: verify object exists, size, type
  A->>D: TX: ST_Covers ward + issue + evidence + status log + outbox
  A-->>M: 201 pending_verification
```

## 4. Background path
```mermaid
sequenceDiagram
  participant O as Outbox relay
  participant R as Redis
  participant W as ARQ worker
  participant D as Postgres
  participant G as Gemini
  loop every 2 s
    O->>D: claim rows FOR UPDATE SKIP LOCKED
    O->>R: enqueue (job id = outbox id)
  end
  R->>W: job
  W->>D: load issue, skip if already analysed
  W->>W: stage 1 checks
  W->>G: stage 2 structured analysis
  W->>D: stage 3 gate + route (TX)
  Note over W,D: stage 4 clustering from v1.1
  D-->>D: trigger sends Realtime event
```
The relay runs inside the Python service, so Node never needs to speak the Python queue protocol.

## 5. Latency targets
| Step | Target (p95) |
|---|---|
| Client compression | < 800 ms |
| Upload 300 KB on 4G | < 2 s |
| `POST /issues` | < 500 ms |
| Feed query | < 400 ms |
| Visible in feed after upload completes | < 1 s |
| AI result | < 20 s |

## 6. Failure matrix
| Failure | Behaviour |
|---|---|
| AI or worker down | Publishing works; badge stays; after 30 min `manual_review` |
| Redis down | Outbox rows stay pending; relay retries with backoff |
| Gemini 429 / 5xx | Retry (docs/04 §8), then `manual_review` |
| Double tap / retry | Same Idempotency-Key returns the original issue |
| Same key, different body | 409 |
| Offline | v1.0: keep draft in memory, Retry button. v1.1: MMKV queue, auto retry |
| Upload OK, create fails | Retry with same uploadId; daily job deletes orphans > 24 h |
| Signed URL expired | Request a new one |
| Realtime down | Clients refetch on focus and every 60 s |
| Push fails | Log, drop invalid tokens; in-app state is authoritative |
| Database down | 503 with Retry-After; client keeps draft |

## 7. Auth and RBAC
Supabase JWT verified by the API. Role and scope are read from the database on each request, not from client claims. Scope comes from `staff_assignments (user_id, ward_id, department_id)`:
- `department_id IS NULL` means all departments in that ward.
- `ward_id IS NULL` (for `dept_head`) means all wards for that department.
- **Unrouted queue (`issues.department_id IS NULL`):** `dept_head` (within their assigned `ward_id`, or globally across all wards when their `ward_id IS NULL`) and `super_admin` may view (`API-019?unrouted=true`) and reroute (`API-021`) unrouted issues. `ward_officer` and `field_staff` cannot access unrouted issues.
- **Upload signing (`API-005`) purpose rules:** `citizen` may sign `original` (v1.0) and `evidence` (v1.1, requires `issueId`); **cannot** sign `after` (403). Staff (`ward_officer`, `dept_head`, `super_admin`) may sign `after` **only** with an in-scope `issueId` (404 if out of scope, 400 if missing); `field_staff` may sign `after` **only** for an assigned `issueId` (v1.1). Staff cannot sign `original` or `evidence` (403).

| Endpoint group | anon | citizen | field_staff | ward_officer | dept_head | super_admin |
|---|---|---|---|---|---|---|
| Public reads API-001, 007-009, 015, 018, 031 | yes | yes | yes | yes | yes | yes |
| Profile, my reports, push API-002-004, 010, 017 | no | own | own | own | own | own |
| Upload signing API-005 | no | original, evidence | after (assigned, v1.1) | after (scope) | after (scope) | after (all) |
| Citizen writes API-006, 011-014, 016, 032 | no | yes (032: reporter) | no | no | no | no |
| Officer queue API-019 | no | no | no | scope | scope + unrouted | all + unrouted |
| Ack, assign, reroute API-020, 021 | no | no | no | scope | scope + unrouted | all + unrouted |
| Status API-022 | no | no | assigned | scope | scope | all |
| Resolution API-023 | no | no | assigned (v1.1) | scope | scope | all |
| Analytics API-024, 025 | no | no | no | scope | scope | all |
| Field tasks API-026 | no | no | own | scope | scope | all |
| Moderation API-027, 028 | no | if moderator | if moderator | if moderator | if moderator | yes |
| Admin API-029, 030, 033, 034 | no | no | no | no | no | yes |

Staff who also want to report use a separate citizen account. Out-of-scope resources return 404. RLS is enabled on every table with no client policies; clients reach data only through the API.

## 8. Deployment
| Part | Host |
|---|---|
| web | Vercel |
| api | Render or Railway (persistent) |
| ai-worker (API, relay, ARQ) | Render or Railway (persistent, no sleep) |
| Redis | Upstash |
| DB, Auth, Storage, Realtime | Supabase (choose Mumbai region) |
| mobile | Expo EAS; push via Expo service (FCM on Android) |

Check free-tier sleep and command limits: a polling queue can exhaust a Redis free quota. Set ARQ `poll_delay` in `WorkerSettings` to `2.0–5.0` s (instead of the `0.5` s default) and avoid aggressive empty-queue polling to stay within Upstash free-tier monthly command limits. Environments: local (Supabase CLI), staging, production, with separate keys. Env vars: `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `REDIS_URL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `EMBEDDING_MODEL`, `AI_MAX_RPM`, `AI_DAILY_BUDGET_USD`, `EXPO_ACCESS_TOKEN`, `NEXT_PUBLIC_API_URL`, `EXPO_PUBLIC_API_URL`.

Observability: request id across API, outbox and worker; structured logs without personal data; alerts on outbox age > 5 min and AI failure rate > 10%.
