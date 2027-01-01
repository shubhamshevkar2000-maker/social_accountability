---
doc_id: DOC-03
version: 1.0.12-draft
status: draft
target_release: v1.0-MVP
last_updated: 2027-01-01
related_docs: [DOC-01, DOC-02, DOC-04]
---
# Database Schema and API Specification

## 1. Schema
Split into `supabase/migrations/0001_init.sql` (all of this block). Points are `geography(Point,4326)` in **lng, lat** order.

```sql
create extension if not exists postgis with schema extensions;
create extension if not exists vector with schema extensions;
set search_path = public, extensions;

create type user_role as enum ('citizen','field_staff','ward_officer','dept_head','super_admin');
create type issue_category as enum ('pothole','garbage','open_manhole','exposed_wire','streetlight',
  'water_leak','drainage','fallen_tree','encroachment','other');
create type verification_status as enum ('pending_verification','ai_verified','needs_community_verification',
  'community_verified','moderator_verified','flagged','rejected','manual_review');
create type issue_status as enum ('open','acknowledged','assigned','in_progress',
  'resolved_pending_verification','resolved','closed','reopened','merged');
create type evidence_kind as enum ('original','evidence','after');
create type reaction_type as enum ('confirm','im_affected','report_incorrect');

-- DB-001 [v1.0-MVP]
create table users (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (char_length(display_name) <= 40),
  role user_role not null default 'citizen',
  is_moderator boolean not null default false,
  trust_score int not null default 50 check (trust_score between 0 and 100),
  locale text not null default 'en',
  is_suspended boolean not null default false,
  consent_accepted_at timestamptz,
  consent_version text,
  created_at timestamptz not null default now()
);

-- DB-002 [v1.0-MVP]
create table wards (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  city text not null,
  boundary geography(MultiPolygon,4326) not null,
  is_placeholder boolean not null default false
);
create index wards_boundary_gix on wards using gist (boundary);

-- DB-003 [v1.0-MVP]
create table departments (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true
);

-- DB-004 [v1.0-MVP]
create table department_routing_rules (
  ward_id uuid not null references wards(id),
  category issue_category not null,
  department_id uuid not null references departments(id),
  primary key (ward_id, category)
);

-- DB-005 [v1.0-MVP]
create table staff_assignments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  ward_id uuid references wards(id),
  department_id uuid references departments(id),
  unique nulls not distinct (user_id, ward_id, department_id),
  check (ward_id is not null or department_id is not null)
);

-- DB-006 [v1.0-MVP]
create table issues (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid references users(id) on delete set null,
  idempotency_key uuid not null,
  request_hash text not null,
  description text check (char_length(description) <= 500),
  category_hint issue_category,
  category issue_category,
  location geography(Point,4326) not null,
  gps_accuracy_m real check (gps_accuracy_m >= 0),
  location_source text not null check (location_source in ('gps','manual')),
  captured_at timestamptz not null,
  ward_id uuid references wards(id),
  department_id uuid references departments(id),
  verification_status verification_status not null default 'pending_verification',
  status issue_status not null default 'open',
  severity smallint check (severity between 1 and 5),
  confidence real check (confidence between 0 and 1),
  summary text,
  suggested_action text,
  rejection_reason text,
  appealed_at timestamptz,
  appeal_reason text check (char_length(appeal_reason) <= 300),
  confirmation_count int not null default 0,
  affected_count int not null default 0,
  assigned_to uuid references users(id) on delete set null,
  merged_into_id uuid references issues(id),        -- [v1.1-Pilot]
  embedding vector(768),                            -- [v1.1-Pilot]
  embedding_model text,                             -- [v1.1-Pilot]
  sla_due_at timestamptz,                           -- [v2.0]
  is_hidden boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (reporter_id, idempotency_key)
);
create index issues_location_gix on issues using gist (location);
create index issues_recent_idx on issues (created_at desc, id desc) where not is_hidden;
create index issues_queue_idx on issues (ward_id, department_id, status, severity desc, created_at);
create index issues_reporter_idx on issues (reporter_id, created_at desc);
create index issues_dup_idx on issues (category, created_at desc) where status not in ('merged','closed');
create index issues_embedding_hnsw on issues using hnsw (embedding vector_cosine_ops);

-- DB-016 [v1.0-MVP]
create table upload_intents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  issue_id uuid references issues(id) on delete cascade,
  object_path text not null unique,
  purpose evidence_kind not null,
  expected_size_bytes int not null check (expected_size_bytes between 1 and 2097152),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index upload_intents_unconsumed_idx on upload_intents (expires_at) where consumed_at is null;

-- DB-007 [v1.0-MVP]
create table issue_evidence (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references issues(id) on delete cascade,
  uploader_id uuid references users(id) on delete set null,
  kind evidence_kind not null,
  object_path text not null unique,
  blur_path text,
  public_path text,
  capture_source text not null check (capture_source in ('camera','gallery','browser')),
  location geography(Point,4326),
  location_source text check (location_source in ('gps','manual')),
  captured_at timestamptz,
  phash bit(64),
  contains_pii boolean,
  note text,
  created_at timestamptz not null default now()
);
create index evidence_issue_idx on issue_evidence (issue_id, created_at);
create index evidence_phash_idx on issue_evidence (created_at desc) where phash is not null;

-- DB-008 [v1.0-MVP]
create table issue_confirmations (
  issue_id uuid not null references issues(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  type reaction_type not null,
  reason text check (char_length(reason) <= 300),
  weight real not null default 1,
  created_at timestamptz not null default now(),
  primary key (issue_id, user_id, type)
);

-- DB-009 [v1.1-Pilot]
create table issue_comments (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references issues(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  kind text not null check (kind in ('comment','solution')),
  body text not null check (char_length(body) between 1 and 500),
  is_hidden boolean not null default false,
  created_at timestamptz not null default now()
);
create index comments_issue_idx on issue_comments (issue_id, created_at, id);

-- DB-010 [v1.0-MVP] append-only
create table issue_status_logs (
  id bigint generated always as identity primary key,
  issue_id uuid not null references issues(id) on delete cascade,
  actor_id uuid references users(id) on delete set null,
  actor_type text not null check (actor_type in ('citizen','staff','ai','system','moderator')),
  from_status text,
  to_status text not null,
  public_note text,
  internal_note text,
  created_at timestamptz not null default now()
);
create index status_logs_issue_idx on issue_status_logs (issue_id, id);

-- DB-011 [v1.0-MVP]
create table ai_analyses (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references issues(id) on delete cascade,
  evidence_id uuid not null references issue_evidence(id) on delete cascade,
  model text not null,
  prompt_version text not null,
  result jsonb,
  gate_outcome verification_status not null,
  latency_ms int,
  error text,
  created_at timestamptz not null default now(),
  unique (evidence_id, prompt_version)
);

-- DB-012 [v1.0-MVP]
create table job_outbox (
  id bigint generated always as identity primary key,
  job_type text not null check (job_type in ('analyze_issue','send_push','cleanup_media')),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','enqueued','done','dead')),
  attempts int not null default 0,
  available_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index outbox_pending_idx on job_outbox (available_at) where status in ('pending','enqueued');

-- DB-013 [v1.0-MVP]
create table push_tokens (
  token text primary key,
  user_id uuid not null references users(id) on delete cascade,
  platform text not null check (platform in ('android','ios')),
  updated_at timestamptz not null default now()
);

-- DB-014 [v1.0-MVP]
create table moderation_actions (
  id bigint generated always as identity primary key,
  issue_id uuid not null references issues(id) on delete cascade,
  moderator_id uuid references users(id) on delete set null,
  action text not null check (action in ('approve','reject','recategorise','hide','restore')),
  reason text,
  created_at timestamptz not null default now()
);

-- DB-015 [v1.1-Pilot]
create table trust_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references users(id) on delete cascade,
  issue_id uuid references issues(id) on delete set null,
  event_type text not null,
  delta int not null,
  created_at timestamptz not null default now(),
  unique (user_id, issue_id, event_type)
);

-- DB-017 [v1.1-Pilot]
create table resolution_votes (
  issue_id uuid not null references issues(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  round int not null default 1,
  vote text not null check (vote in ('fixed','not_fixed')),
  reason text,
  weight real not null default 1,
  created_at timestamptz not null default now(),
  primary key (issue_id, user_id, round)
);

alter table users enable row level security;
alter table wards enable row level security;
alter table departments enable row level security;
alter table department_routing_rules enable row level security;
alter table staff_assignments enable row level security;
alter table issues enable row level security;
alter table upload_intents enable row level security;
alter table issue_evidence enable row level security;
alter table issue_confirmations enable row level security;
alter table issue_comments enable row level security;
alter table issue_status_logs enable row level security;
alter table ai_analyses enable row level security;
alter table job_outbox enable row level security;
alter table push_tokens enable row level security;
alter table moderation_actions enable row level security;
alter table trust_events enable row level security;
alter table resolution_votes enable row level security;
```

`0002_triggers.sql`:
```sql
create or replace function on_auth_user_created() returns trigger
language plpgsql security definer set search_path = public as $$
begin insert into users(id) values (new.id) on conflict do nothing; return new; end $$;
create trigger auth_user_created after insert on auth.users
  for each row execute function on_auth_user_created();

create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger issues_set_updated_at before update on issues
  for each row execute function set_updated_at();
create trigger push_tokens_set_updated_at before update on push_tokens
  for each row execute function set_updated_at();

create or replace function broadcast_issue() returns trigger
language plpgsql security definer set search_path = public as $$
declare p jsonb := jsonb_build_object('issueId', new.id, 'status', new.status,
  'verificationStatus', new.verification_status, 'updatedAt', new.updated_at);
begin
  if tg_op = 'UPDATE'
     and new.status is not distinct from old.status
     and new.verification_status is not distinct from old.verification_status
     and new.is_hidden is not distinct from old.is_hidden then
    return new;
  end if;
  perform realtime.send(p, 'issue.changed', 'issue:' || new.id, false);
  if new.ward_id is not null
     and not new.is_hidden
     and new.verification_status not in ('flagged','rejected','manual_review') then
    perform realtime.send(p, 'issue.changed', 'ward:' || new.ward_id, false);
  end if;
  return new;
end $$;
create trigger issues_broadcast after insert or update on issues
  for each row execute function broadcast_issue();
```

**Media path contract (buckets: `issue-media-private`, `issue-media-public` — both 2 MiB max, `image/jpeg` only):**
- `object_path`: original upload in the **private** bucket (`issue-media-private`, `public = false`); never exposed to public clients. Served only to the reporter, moderators, and in-scope staff via short-lived signed URL (5 min TTL).
- `blur_path`: low-res (<= 160 px wide, Gaussian blur, EXIF-stripped) JPEG generated server-side during Stage 1 in the **private** bucket (`issue-media-private`); served via short-lived signed URL (5 min TTL) with `blurred: true`. While `blur_path` is null (e.g., before Stage 1 completes or if worker is down), non-reporter/non-moderator API responses return `thumbnailUrl: null` / `media[].url: null` with `placeholder: "pending"` (or `"pii"` / `"hidden"`).
- `public_path`: EXIF-stripped JPEG in the **public** bucket (`issue-media-public`, `public = true`), published only when `contains_pii = false` and `verification_status` is in (`ai_verified`, `needs_community_verification`, `community_verified`, `moderator_verified`). `needs_community_verification` with `contains_pii = false` serves `public_path` unblurred so citizens can visually verify it. `contains_pii = true` stays blurred publicly until a moderator approves a redacted `public_path`.
- `storage.objects` stays private by default for client access (no public upload policies): uploads use API-issued signed URLs (`API-005`), and public reads are permitted only via `issue-media-public`.

`seed.sql`: one ward `VASHI-PILOT`, `is_placeholder=true`, an approximate development rectangle (NOT an official boundary):
`ST_Multi(ST_MakeEnvelope(72.985, 19.060, 73.015, 19.095, 4326))::geography`. Departments (pilot labels, verify against NMMC): `ROADS`, `SWM`, `ELECTRICAL`, `WATER_DRAIN`, `GARDEN`, `ENCROACHMENT`, `GENERAL`. Rules: pothole→ROADS, garbage→SWM, streetlight/exposed_wire→ELECTRICAL, water_leak/drainage/open_manhole→WATER_DRAIN, fallen_tree→GARDEN, encroachment→ENCROACHMENT, other→GENERAL.

## 2. API conventions
- Base `/api/v1`, JSON, camelCase, ISO-8601 UTC. `Authorization: Bearer <Supabase JWT>`.
- Error: `{ error: { code, message, details?, requestId } }`. 400 validation, 401, 403, 404 (also out of scope), 409, 422 business rule, 429, 503.
- Cursor pagination: `?limit=20&cursor=<base64url JSON>` (max 50). Response `{ items, nextCursor }`. Cursor holds sort key + id; for `nearby` it also holds the origin.

## 3. Shared Zod (`packages/shared`)
```ts
import { z } from "zod";
export const UserRole = z.enum(["citizen","field_staff","ward_officer","dept_head","super_admin"]);
export const ReactionType = z.enum(["confirm","im_affected","report_incorrect"]);
export const EvidenceKind = z.enum(["original","evidence","after"]);
export const Category = z.enum(["pothole","garbage","open_manhole","exposed_wire","streetlight",
  "water_leak","drainage","fallen_tree","encroachment","other"]);
export const VerificationStatus = z.enum(["pending_verification","ai_verified","needs_community_verification",
  "community_verified","moderator_verified","flagged","rejected","manual_review"]);
export const IssueStatus = z.enum(["open","acknowledged","assigned","in_progress",
  "resolved_pending_verification","resolved","closed","reopened","merged"]);
export const Geo = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  accuracyM: z.number().nonnegative().optional() });
export const CaptureSource = z.enum(["camera","gallery","browser"]);

export const SignUploadReq = z.object({ purpose: EvidenceKind,
  contentType: z.literal("image/jpeg"), sizeBytes: z.number().int().positive().max(2_097_152),
  issueId: z.string().uuid().optional() });
export const SignUploadRes = z.object({ uploadId: z.string().uuid(), signedUrl: z.string().url(),
  token: z.string(), path: z.string(), expiresAt: z.string().datetime() });

export const CreateIssueReq = z.object({ uploadId: z.string().uuid(),
  description: z.string().trim().max(500).optional(), categoryHint: Category.optional(),
  location: Geo, locationSource: z.enum(["gps","manual"]),
  capturedAt: z.string().datetime(), captureSource: CaptureSource });

export const IssueCard = z.object({ id: z.string().uuid(), category: Category.nullable(),
  summary: z.string().nullable(), thumbnailUrl: z.string().url().nullable(), location: Geo,
  distanceM: z.number().nullable(), verificationStatus: VerificationStatus, status: IssueStatus,
  severity: z.number().int().min(1).max(5).nullable(), confirmationCount: z.number().int(),
  affectedCount: z.number().int(), fromGallery: z.boolean(), createdAt: z.string().datetime() });
export const IssueDetail = IssueCard.extend({ description: z.string().nullable(),
  reporterName: z.string(), isMine: z.boolean(), myReactions: z.array(ReactionType),
  rejectionReason: z.string().nullable(), appealedAt: z.string().datetime().nullable(),
  appealReason: z.string().nullable(), canAppeal: z.boolean(), departmentName: z.string().nullable(),
  media: z.array(z.object({ url: z.string().url().nullable(), kind: EvidenceKind,
    blurred: z.boolean(), placeholder: z.enum(["pending","pii","hidden"]).nullable() })) });
export const TimelineEntry = z.object({ toStatus: z.string(), actorType: z.string(),
  publicNote: z.string().nullable(), createdAt: z.string().datetime() });

export const NearbyQuery = z.object({ lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusM: z.coerce.number().int().min(500).max(10000).default(2000),
  category: Category.optional(), sort: z.enum(["nearby","recent","priority"]).default("recent"),
  cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) });
export const ReactionBody = z.object({ reason: z.string().trim().min(3).max(300).optional() });
export const AppealReq = z.object({ reason: z.string().trim().min(5).max(300) });
export const ResolutionReq = z.object({ uploadId: z.string().uuid(), note: z.string().trim().min(5).max(500),
  location: Geo, locationSource: z.enum(["gps","manual"]), capturedAt: z.string().datetime() })
  .refine(v => v.locationSource === "gps" || v.note.length >= 10,
    { message: "Mandatory note (min 10 chars) required when locationSource is manual", path: ["note"] });
export const StatusReq = z.object({ to: z.enum(["in_progress"]), note: z.string().max(500).optional() });
export const AssignReq = z.object({ assigneeId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(), reason: z.string().max(300).optional() })
  .refine(v => v.assigneeId || v.departmentId);
export const DecisionReq = z.object({ action: z.enum(["approve","reject","recategorise","hide","restore"]),
  reason: z.string().max(300).optional(), category: Category.optional() });
export const StaffAssignmentInput = z.object({ wardId: z.string().uuid().nullable(),
  departmentId: z.string().uuid().nullable() })
  .refine(v => v.wardId !== null || v.departmentId !== null);
export const UpdateStaffReq = z.object({ role: UserRole.optional(), isModerator: z.boolean().optional(),
  isSuspended: z.boolean().optional(), assignments: z.array(StaffAssignmentInput).optional() });
```

## 4. Endpoints
Guards: P public, U signed in, S staff in scope (plus `dept_head` within ward scope — or globally if `ward_id IS NULL` — and `super_admin` for unrouted `department_id IS NULL` issues on API-019/021), M moderator, A super_admin.

| ID | Tag | Method and path | Guard | Request → Response |
|---|---|---|---|---|
| API-001 | v1.0-MVP | GET /health | P | → `{ok, db}` |
| API-002 | v1.0-MVP | GET /me | U | → MeRes `{id, displayName, role, isModerator, locale, consentAcceptedAt, consentVersion, scopes[]}` |
| API-003 | v1.0-MVP | PATCH /me | U | PatchMeReq `{displayName?, locale?, consentVersion?}` (sets `consent_accepted_at=now()` server-side) → MeRes |
| API-004 | v1.0-MVP | DELETE /me | U | → 204 |
| API-005 | v1.0-MVP | POST /uploads/sign | U | SignUploadReq (`citizen`: `original` or `evidence` with `issueId`, never `after`; staff: `after` only with in-scope `issueId`, or assigned `issueId` for `field_staff`) → SignUploadRes |
| API-006 | v1.0-MVP | POST /issues | U citizen | header `Idempotency-Key: uuid`; CreateIssueReq → 201 IssueDetail (200 on replay; synchronously resolves `ward_id` via `ST_Covers`; requires `consent_accepted_at`) |
| API-007 | v1.0-MVP | GET /issues/nearby | P | NearbyQuery → page of IssueCard |
| API-008 | v1.0-MVP | GET /issues/:id | P | → IssueDetail (`rejectionReason`/`appealReason` returned only to reporter, moderators, `super_admin`) |
| API-009 | v1.0-MVP | GET /issues/:id/timeline | P | → `{items: TimelineEntry[]}` |
| API-010 | v1.0-MVP | GET /me/issues | U | cursor → page of IssueCard |
| API-011 | v1.0-MVP | PUT /issues/:id/reactions/:type | U citizen | ReactionBody (reason required for `report_incorrect`; requires `consent_accepted_at`) → ReactionCountsRes |
| API-012 | v1.0-MVP | DELETE /issues/:id/reactions/:type | U citizen | → ReactionCountsRes |
| API-013 | v1.1-Pilot | POST /issues/:id/evidence | U citizen | `{uploadId, location, capturedAt, captureSource, note?}` → 201 |
| API-014 | v1.1-Pilot | POST /issues/:id/comments | U citizen | `{kind, body}` → 201 |
| API-015 | v1.1-Pilot | GET /issues/:id/comments | P | cursor → page |
| API-016 | v1.1-Pilot | POST /issues/:id/resolution-votes | U reporter/confirmer | `{vote, reason?}` → tally |
| API-017 | v1.0-MVP | POST /push-tokens | U | PushTokenReq `{token, platform}` → 204 |
| API-018 | v1.0-MVP | GET /wards/locate | P | `lat,lng` → `{ward: {id,name} or null}` |
| API-019 | v1.0-MVP | GET /officer/issues | S | filters (incl. `unrouted=true` for `dept_head` in ward scope / global if `ward_id` null, and `super_admin`), cursor → page (sort: severity>=4 first, then age) |
| API-020 | v1.0-MVP | POST /officer/issues/:id/acknowledge | S | `{note?}` → detail |
| API-021 | v1.0-MVP | POST /officer/issues/:id/assign | S | AssignReq (reason required when department changes; clears `assigned_to` and resets status to `open`; unrouted `department_id IS NULL` issues allowed for `dept_head` in ward scope / global and `super_admin`) → detail |
| API-022 | v1.0-MVP | POST /officer/issues/:id/status | S or assignee | StatusReq → detail |
| API-023 | v1.0-MVP | POST /officer/issues/:id/resolution | S or assigned field_staff [v1.1-Pilot] | ResolutionReq (`capture_source='browser'`, stores `location_source`) → detail |
| API-024 | v1.0-MVP | GET /officer/analytics/summary | S | AnalyticsQuery (`from?,to?,wardId?,departmentId?`; out-of-scope filter → 403) → AnalyticsSummaryRes `{totalIssues, byStatus, byCategory, medianAckHours, ageing}` |
| API-025 | v1.0-MVP | GET /officer/analytics/heatmap | S | AnalyticsQuery (`from?,to?,wardId?,departmentId?`; out-of-scope filter → 403) → AnalyticsHeatmapRes `{points: [lat,lng,weight][]}` |
| API-026 | v1.1-Pilot | GET /field/tasks | field_staff (own) or S (scope) | cursor → assigned issues |
| API-027 | v1.0-MVP | GET /moderation/queue | M | ModerationQueueQuery (`filter=all\|pii\|flagged\|incorrect\|appealed\|stale\|hidden`, cursor) → ModerationQueuePage (ordered: privacy/PII → AI flagged → weighted incorrect → appealed/`manual_review` → stale pending) |
| API-028 | v1.0-MVP | POST /moderation/issues/:id/decision | M | DecisionReq (reason required for `reject`/`hide`; `category` required for `recategorise`; self-moderation blocked for non-admin; clears `issue-media-public` on `reject`/`hide`; routes via `department_routing_rules` on `approve`/`recategorise`) → ModerationQueueItem |
| API-029 | v1.0-MVP | POST /admin/staff | A | InviteStaffReq `{email, displayName?, role, isModerator?, assignments[]}` → 201 AdminStaffItem (validates FKs before Auth invite; rolls back Auth user on DB failure) |
| API-030 | v1.0-MVP | PUT /admin/routing-rules | A | UpsertRoutingRuleReq `{wardId, category, departmentId}` → 200 RoutingRuleItem |
| API-031 | v2.0 | GET /public/scorecard | P | `wardId?` → metrics |
| API-032 | v1.0-MVP | POST /issues/:id/appeal | U reporter | AppealReq (once per rejected issue; sets `appealed_at`, `appeal_reason`, `verification_status='manual_review'`) → IssueDetail |
| API-033 | v1.0-MVP | GET /admin/staff | A | cursor? → `{items: [{id, displayName, role, isModerator, isSuspended, assignments[]}]}` |
| API-034 | v1.0-MVP | PATCH /admin/staff/:id | A | UpdateStaffReq (role, moderator flag, suspend/deactivate, assignments) → updated staff |
| API-035 | v1.0-MVP | GET /officer/issues/:id | S | → OfficerIssueDetail (always 404 when out of scope; includes `suggestedAction`, `confidence`, `isAiGenerated`, `aiModel`, `wardName`, `assignedToName`) |
| API-036 | v1.0-MVP | GET /officer/issues/:id/routing-options | S (incl. unrouted for `dept_head`/admin) | → OfficerRoutingOptionsRes `{departments[], assignees[]}` (non-PII active staff scoped to the issue's ward/dept; always 404 when out of scope) |
| API-037 | v1.0-MVP | GET /admin/routing-rules | A | → AdminRoutingConfigRes `{wards[], departments[], rules[]}` (read-only migration-managed wards/departments + current routing matrix) |

## 5. State rules
- `open → acknowledged → assigned → in_progress → resolved` (v1.0). `acknowledged → in_progress` is allowed. v1.1: `in_progress → resolved_pending_verification → closed | reopened → assigned`; any open state → `merged`.
- Officer actions require `verification_status` in (`ai_verified`, `community_verified`, `moderator_verified`); otherwise 422. Update with `where id = $1 and status = $expected`; zero rows means 409.
- **Reroute (`API-021`):** changing `department_id` requires `reason` (422 if missing), is allowed from `open`, `acknowledged`, `assigned`, `in_progress`, or `reopened` (not `resolved`/`closed`/`merged`), clears `assigned_to = NULL`, resets `status = 'open'`, and appends an `issue_status_logs` entry (`to_status = 'open'`, public note "Rerouted to <department>", internal note = `reason`). Reassigning `assignee_id` within the same department sets `assigned_to` and moves `open`/`acknowledged`/`reopened` → `assigned`.
- **One-time appeal (`API-032`):** reporter only (404 otherwise), requires `consent_accepted_at IS NOT NULL` (422), and updates with `where id = $1 and reporter_id = $2 and verification_status = 'rejected' and appealed_at is null` (zero rows → 409). Sets `appealed_at = now()`, `appeal_reason`, `verification_status = 'manual_review'`, logs `actor_type = 'citizen'`, and enters the moderator queue.
- **Consent gate:** `API-006`, `API-011`, and `API-032` require `users.consent_accepted_at IS NOT NULL` (18+ / DPDP Act acceptance via `API-003`); otherwise 422.

## 6. Reference query (API-007)
Public feed excludes `is_hidden`, `status = 'merged'`, and `verification_status` in (`'rejected'`, `'flagged'`, `'manual_review'`). `pending_verification` remains visible with a blurred thumbnail or neutral placeholder.

`sort=recent` (cursor `{sort: "recent", createdAt, id}`):
```sql
with o as (select ST_SetSRID(ST_MakePoint($1,$2),4326)::geography g)
select i.*, ST_Distance(i.location, o.g) distance_m
from issues i, o
where ST_DWithin(i.location, o.g, $3) and not i.is_hidden
  and i.status <> 'merged'
  and i.verification_status not in ('rejected','flagged','manual_review')
  and ($4::issue_category is null or i.category = $4)
  and ($5::timestamptz is null or (i.created_at, i.id) < ($5, $6::uuid))
order by i.created_at desc, i.id desc limit $7;
```

`sort=nearby` (cursor `{sort: "nearby", originLat, originLng, distanceM, id}`): uses the cursor's origin so distances stay fixed across pages; orders by `distance_m asc, i.id asc`.

`sort=priority` (cursor `{sort: "priority", asOf, score, id}`):
```sql
priority_score = (coalesce(i.severity, 2) * 10)
               + least(i.confirmation_count, 20)
               + least(i.affected_count, 20)
               - least(14, greatest(0, extract(epoch from ($as_of::timestamptz - i.created_at)) / 86400.0))
```
Orders by `priority_score desc, i.id desc` with keyset predicate `($score::double precision is null or (priority_score, i.id) < ($score, $id::uuid))` (`asOf` frozen on page 1 so scores do not drift between pages).

## 7. Realtime
Public broadcast topics `issue:{id}` and `ward:{id}`, event `issue.changed`, payload `{issueId, status, verificationStatus, updatedAt}`. Trigger fires on `INSERT`, and on `UPDATE` only when `status`, `verification_status`, or `is_hidden` changes. Hidden, `flagged`, `rejected`, and `manual_review` issues are never broadcast to `ward:{id}` (only `issue:{id}` receives their updates). Payloads carry no personal data; clients refetch through the API.
