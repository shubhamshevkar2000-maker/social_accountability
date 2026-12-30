---
doc_id: DOC-01
version: 1.0.1-draft
status: draft
target_release: v1.0-MVP
last_updated: 2026-12-29
related_docs: [DOC-00, DOC-03, DOC-04, DOC-05]
---
# Product Requirements and User Flows

## 1. Functional requirements
| ID | Tag | Requirement and acceptance |
|---|---|---|
| FR-001 | [v1.0-MVP] | Citizen sign-in by email OTP or Google (Supabase Auth). Browsing works signed out; posting and reacting require sign-in. 18+ declaration. |
| FR-002 | [v1.0-MVP] | Live camera capture is the default. |
| FR-003 | [v1.0-MVP] | Gallery upload allowed, stored as `capture_source=gallery`, shown as "From gallery". |
| FR-004 | [v1.0-MVP] | GPS lat, lng, accuracy and capture time sent as fields, not read from EXIF. Accuracy > 100 m prompts retry. |
| FR-005 | [v1.0-MVP] | Client compresses to JPEG, longest side <= 1600 px, target ~300 KB, hard limit 2 MB. |
| FR-006 | [v1.0-MVP] | Direct upload to private storage with a signed URL. |
| FR-007 | [v1.0-MVP] | Publish returns at once; feed shows "AI Checking". AI outage never blocks publishing. |
| FR-008 | [v1.0-MVP] | Retries or double taps create one issue (idempotency key). |
| FR-009 | [v1.0-MVP] | Nearby feed, default radius 2 km (0.5 to 10), sort: nearby, recent, priority; cursor pagination. |
| FR-010 | [v1.0-MVP] | Map view with pins by category and status. |
| FR-011 | [v1.0-MVP] | Issue detail with photos and a factual status timeline. |
| FR-012 | [v1.0-MVP] | `Confirm` and `I'm Affected`, once each per user, reversible. Reporter cannot confirm own issue. |
| FR-013 | [v1.0-MVP] | `Report Incorrect` with a reason. |
| FR-014 | [v1.0-MVP] | "My Reports" with verification and progress states, including rejection reason and one-time appeal (`API-032`). |
| FR-015 | [v1.0-MVP] | Asynchronous AI verification (docs/04). |
| FR-016 | [v1.0-MVP] | Routing by `(ward_id, category)` lookup; no match goes to an unrouted queue. |
| FR-017 | [v1.0-MVP] | Push notification on verification result and status change. |
| FR-018 | [v1.0-MVP] | Moderator queue: approve, reject, recategorise, hide. |
| FR-019 | [v1.0-MVP] | Staff accounts are admin-provisioned only. |
| FR-020 | [v1.0-MVP] | Officer queue limited to assigned ward and department. |
| FR-021 | [v1.0-MVP] | Acknowledge, assign, start work, reroute with reason. |
| FR-022 | [v1.0-MVP] | Resolve only with an After photo and note (mobile-responsive officer drawer supports phone GPS; desktop upload permits `locationSource=manual` with mandatory note >= 10 chars). |
| FR-023 | [v1.0-MVP] | Basic counts, ageing and Leaflet heatmap. |
| FR-024 | [v1.0-MVP] | Super admin manages staff (invite, list, update role/assignments, suspend) and routing rules; wards and departments are managed via SQL migrations in v1.0. |
| FR-025 | [v1.0-MVP] | Delete account: remove personal data, anonymise reports. |
| FR-026 | [v1.1-Pilot] | Duplicate clustering and merge. |
| FR-027 | [v1.1-Pilot] | `Add Evidence` photo on an existing issue. |
| FR-028 | [v1.1-Pilot] | `Suggest Solution` and comments, with moderation. |
| FR-029 | [v1.1-Pilot] | Trust Score (§4). |
| FR-030 | [v1.1-Pilot] | Citizens verify or dispute closure. |
| FR-031 | [v1.1-Pilot] | Field worker PWA. |
| FR-032 | [v1.1-Pilot] | Offline draft queue with auto retry. |
| FR-033 | [v1.0-MVP] | Safety hazards rank first: severity >= 4 pinned to the top of officer queues. |
| FR-034 | [v2.0] | SLA timers and automatic escalation. |
| FR-035 | [v2.0] | Public Accountability Timeline with SLA states. |
| FR-036 | [v2.0] | Department Response Scorecard. |
| FR-037 | [v2.0] | NGO/RWA partner portal. |
| FR-038 | [v2.0] | Multi-ward expansion. |
| FR-039 | [v3.0] | Hotspot prediction. |
| FR-040 | [v3.0] | Tiered local CV + LLM. |
| FR-041 | [v3.0] | Official portal bridges. |
| FR-042 | [v3.0] | Multi-city tenancy. |

Categories (v1.0): `pothole`, `garbage`, `open_manhole`, `exposed_wire`, `streetlight`, `water_leak`, `drainage`, `fallen_tree`, `encroachment`, `other`.

## 2. Screens and flows
### 2.1 Citizen mobile
1. **Onboarding:** purpose, "not an emergency service (dial 112)", privacy consent, sign-in. Camera and location permissions are asked when first needed.
2. **Home feed:** cards with photo, category, distance, age, badge, confirm count. Pull to refresh; radius and category filters.
3. **Report:** camera → preview/retake → location check → optional description (500 chars max) and category hint → Publish.
4. **Publish:** compress → sign → upload → create → optimistic card. On failure keep the draft in memory with Retry (persisted from v1.1).
5. **Detail:** photos, mini map, timeline, Confirm, I'm Affected, Report Incorrect.
6. **My Reports** and **Profile** (notifications, delete account).

Permission denied: camera offers gallery (flagged). Location denied: allow a manual map pin, stored `location_source=manual`, which lowers auto-verification to community verification.

**Unverified and PII media:** raw originals (`object_path`) are never exposed publicly. For `pending_verification`, `flagged`, `manual_review`, or `contains_pii=true`, other users receive a short-lived signed URL to a server-generated low-res blurred thumbnail (`blur_path`), or a neutral placeholder icon (`placeholder: "pending" | "pii"`) while `blur_path` is not yet generated. For `needs_community_verification` with `contains_pii=false`, the stripped `public_path` is served unblurred so citizens can visually verify the issue. The reporter, moderators, and in-scope staff (except where redacted pending PII review) view originals via short-lived signed URLs.

### 2.2 Officer web
Login → Queue (TanStack Table; filters: status, category, severity, age) → Issue drawer (photos, map, timeline, AI summary marked as AI-generated) → Acknowledge → Assign → Start → Resolve with After photo. The resolution drawer is mobile-responsive in `v1.0-MVP` so officers can capture a GPS-tagged After photo from a phone browser before the `v1.1` Field PWA exists; desktop uploads may pass `locationSource=manual` with a mandatory explanatory note (min 10 chars). Also: Analytics (counts, median acknowledge time, ageing, heatmap), Unrouted queue (`dept_head`, `super_admin`), Admin (`super_admin`).

### 2.3 Field worker PWA [v1.1-Pilot]
Install prompt → My Tasks sorted by severity → task with directions link → Start → capture After photo with `<input type="file" accept="image/*" capture="environment">` and browser geolocation → distance check (> 50 m warns and requires a note) → Submit. Browser capture cannot prove a photo is live; treat GPS as evidence, not proof.

### 2.4 Moderator
Queue order: privacy/abuse reports, AI flagged, weighted incorrect reports, appealed rejections (`manual_review`), stale pending (> 30 min). Actions: approve, reject (reason required), recategorise, hide media, restore. All logged; rejections notify the reporter, who can appeal once (`API-032`), moving the issue to `manual_review`. In v1.0 moderators are users with `is_moderator=true`.

### 2.5 Resolution verification
- v1.0: After proof → `resolved`.
- v1.1: After proof → `resolved_pending_verification`. Reporter and confirmers vote `fixed` or `not_fixed` (with reason; photo optional). Within 7 days: weighted `not_fixed` >= 2 and greater than `fixed` → `reopened`; weighted `fixed` >= 2 and greater → `closed`; otherwise `closed` labelled "Closed, not citizen-verified".

## 3. Anti-abuse and privacy
- Limits per user: 5 reports/hour, 15/day; 60 reactions/hour. Accounts under 24 h old: 3 reports/day.
- Reactions never delete or hide an issue. Weighted incorrect reports >= 5 from >= 3 users sends it to a moderator only.
- Community verification: from `needs_community_verification`, weighted confirmations >= 3 from >= 3 distinct non-reporters → `community_verified`, then routed.
- Sudden bursts from new accounts on one issue are flagged for review.
- Public API returns reporter display name only (default "Resident"), never email, phone or user id. Public coordinates rounded to 5 decimals.
- Faces or plates detected: keep media blurred publicly until a moderator approves a redacted copy.
- Retention: rejected media deleted after 30 days; audit logs kept 2 years (review with legal advice).

## 4. Trust Score [v1.1-Pilot]
Range 0 to 100, start 50. Internal only, never shown as a public ranking.

| Event | Change |
|---|---|
| Own report verified (AI, community or moderator) | +3 |
| Own report closed as fixed | +2 |
| Confirmation on a report later closed as fixed | +1 (max +3/day) |
| Rejected as invalid | -5 |
| Rejected as fake, screen or edited photo (moderator upheld) | -10 |
| Incorrect-report upheld / dismissed as abusive | +2 / -3 |
| Every 30 days without penalty, if below 50 | +2 |

Reaction weight = `clamp(trust / 50, 0.25, 1.5)`; in v1.0 every weight is 1. Scores change only through `trust_events`. AI-only rejections apply no penalty until a moderator upholds them.
