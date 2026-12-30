-- CivicPulse initial schema (docs/03 §1, DB-001 through DB-017)
-- Points are geography(Point,4326) in (lng, lat) order.

create extension if not exists postgis with schema extensions;
create extension if not exists vector with schema extensions;
set search_path = public, extensions;

create type user_role as enum (
  'citizen',
  'field_staff',
  'ward_officer',
  'dept_head',
  'super_admin'
);
create type issue_category as enum (
  'pothole',
  'garbage',
  'open_manhole',
  'exposed_wire',
  'streetlight',
  'water_leak',
  'drainage',
  'fallen_tree',
  'encroachment',
  'other'
);
create type verification_status as enum (
  'pending_verification',
  'ai_verified',
  'needs_community_verification',
  'community_verified',
  'moderator_verified',
  'flagged',
  'rejected',
  'manual_review'
);
create type issue_status as enum (
  'open',
  'acknowledged',
  'assigned',
  'in_progress',
  'resolved_pending_verification',
  'resolved',
  'closed',
  'reopened',
  'merged'
);
create type evidence_kind as enum ('original', 'evidence', 'after');
create type reaction_type as enum ('confirm', 'im_affected', 'report_incorrect');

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
  location_source text not null check (location_source in ('gps', 'manual')),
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
create index issues_dup_idx on issues (category, created_at desc) where status not in ('merged', 'closed');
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
  capture_source text not null check (capture_source in ('camera', 'gallery', 'browser')),
  location geography(Point,4326),
  location_source text check (location_source in ('gps', 'manual')),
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
  kind text not null check (kind in ('comment', 'solution')),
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
  actor_type text not null check (actor_type in ('citizen', 'staff', 'ai', 'system', 'moderator')),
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
  job_type text not null check (job_type in ('analyze_issue', 'send_push', 'cleanup_media')),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'enqueued', 'done', 'dead')),
  attempts int not null default 0,
  available_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index outbox_pending_idx on job_outbox (available_at) where status in ('pending', 'enqueued');

-- DB-013 [v1.0-MVP]
create table push_tokens (
  token text primary key,
  user_id uuid not null references users(id) on delete cascade,
  platform text not null check (platform in ('android', 'ios')),
  updated_at timestamptz not null default now()
);

-- DB-014 [v1.0-MVP]
create table moderation_actions (
  id bigint generated always as identity primary key,
  issue_id uuid not null references issues(id) on delete cascade,
  moderator_id uuid references users(id) on delete set null,
  action text not null check (action in ('approve', 'reject', 'recategorise', 'hide', 'restore')),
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
  vote text not null check (vote in ('fixed', 'not_fixed')),
  reason text,
  weight real not null default 1,
  created_at timestamptz not null default now(),
  primary key (issue_id, user_id, round)
);

-- Deny-all RLS on every table: clients access data exclusively through the API.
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
