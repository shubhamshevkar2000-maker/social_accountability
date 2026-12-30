# CivicPulse

Hyperlocal civic issue reporting and accountability platform (initial pilot: Vashi, Navi Mumbai).

## Architecture & Workspace Layout

Managed with **pnpm workspaces** and **Turborepo**:

```text
civicpulse/
├─ apps/
│  ├─ mobile/        # Expo Router citizen app (Android-first)
│  ├─ web/           # Next.js App Router portal (officer, admin, v1.1 field PWA)
│  ├─ api/           # Fastify + TypeScript + Drizzle REST API
│  └─ ai-worker/     # Python 3.12 FastAPI + outbox relay + ARQ + Gemini pipeline
├─ packages/
│  └─ shared/        # Shared Zod schemas, enums, and API types (single source of truth)
├─ supabase/
│  └─ migrations/    # SQL migrations (PostGIS, pgvector, RLS)
├─ docs/             # Specification suite (00–06)
├─ AGENTS.md         # Agent coding contract & hard rules
└─ ROADMAP.md        # Master execution roadmap
```

## Getting Started

1. Copy `.env.example` to `.env` and populate values for your environment (never commit `.env`).
2. Install dependencies:
   ```bash
   pnpm install
   ```
3. Verify workspace checks:
   ```bash
   pnpm lint
   pnpm typecheck
   pnpm test
   ```

## Documentation

Read `AGENTS.md` before contributing. Source-of-truth precedence: `docs/03` (Schema/API) > `docs/04` (AI) > `docs/01` (PRD) > `docs/02` (Architecture) > `docs/00` (Master Solution).
