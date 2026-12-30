---
doc_id: DOC-00
version: 1.0.0-draft
status: draft
target_release: v1.0-MVP
last_updated: 2026-12-29
related_docs: [DOC-01, DOC-02, DOC-03, DOC-04, DOC-05, DOC-06]
---
# CivicPulse: Master Solution and Roadmap

## 1. Problem
Official portals (Aaple Sarkar, CPGRAMS) are formal, ticket-based and largely private. Citizens cannot see what is already reported nearby, so departments get duplicates and the public sees little progress.

## 2. Solution
A geo-local civic feed + AI verification and routing + an officer dashboard. Pilot: Vashi, Navi Mumbai. It works without any government integration.

## 3. Principles
- **Facts, not blame:** verified timelines only; no personal accusations.
- **Useful to government:** fewer duplicates, hazards first, workload visibility.
- **Trust:** civic actions instead of likes; no crowd can delete an issue.
- **Citizen-first:** usable by citizens, RWAs and NGOs from day one.
- **Privacy:** collect the minimum; protect faces, number plates and home locations.

## 4. Ecosystem
| Actor | Does | Gets |
|---|---|---|
| Citizen | Reports, confirms, verifies closure | Visibility, updates |
| Ward officer / Dept head | Acknowledges, assigns, resolves | Deduplicated, prioritised queue |
| Field staff | Uploads After proof | Task list on phone |
| Moderator | Reviews flagged and reported items | Review queue |
| AI engine | Validates, classifies, scores, clusters | (Advisory; rules decide) |
| Decision makers | Read analytics and scorecards | Hotspots, response times |

## 5. Lifecycle
```mermaid
flowchart TD
  A[Spot issue] --> B[Capture photo + GPS]
  B --> C[Publish: AI Checking]
  C --> D{AI + rules}
  D -->|>= 0.80| E[AI Verified, routed]
  D -->|0.50-0.79| F[Needs community verification]
  D -->|invalid or < 0.50| G[Flagged, moderator]
  F -->|confirmations| E
  G -->|overturned| E
  E --> H[Acknowledged] --> I[Assigned] --> J[In progress]
  J --> K[After proof uploaded]
  K -->|v1.0| M[Resolved]
  K -->|v1.1| L{Citizen verification}
  L -->|confirmed| M
  L -->|disputed| I
  M --> N[Timeline and scorecard]
```

## 6. MVP vs Production
| Area | v1.0 MVP | Production (v2+) |
|---|---|---|
| Area covered | Vashi pilot polygon | Multi-ward, multi-city |
| Verification | Gemini + rules + moderator | Tiered local CV + LLM |
| Duplicates | pHash exact only | Geo + vector clustering (from v1.1) |
| Closure | Officer proof | Citizen verified (from v1.1) |
| Escalation | Manual | SLA automation |
| Hosting | Free/low tiers | Paid, backups, monitoring, DR |
| Integrations | None | UPYOG / Aaple Sarkar bridges, if access is granted |

## 7. Roadmap
| Version | Scope | Exit criteria |
|---|---|---|
| `v1.0-MVP` | Reporting, nearby feed and map, AI verification, routing, moderation, basic officer dashboard | 100 real reports; p95 publish < 1 s after upload; < 10% moderator overturns |
| `v1.1-Pilot` | Duplicate clustering, trust score, before/after verification, field PWA, offline drafts, evidence and solutions | Duplicate precision >= 90%; 30% of closures get a citizen vote |
| `v2.0-Accountability` | SLA escalations, Accountability Timeline, Response Scorecard, NGO/RWA portal, multi-ward | 3 wards; one institutional partner |
| `v3.0-Intelligence` | Hotspot prediction, tiered CV + LLM, portal bridges, multi-city SaaS | Cost per report down 50%; second city live |

The numeric exit criteria are starting targets. Revise them with pilot data.

## 8. Adoption and monetisation
1. Free for citizens, always.
2. RWA/NGO partnerships to seed the pilot.
3. Municipal SaaS: dashboard and analytics subscription.
4. CSR sponsorship for ward pilots.
5. Aggregated, anonymised reporting for planners.

Never sell personal data, and never sell ranking, visibility or removal of issues.

## 9. Risks
| Risk | Mitigation |
|---|---|
| Officials ignore it | Citizen-first value; offer officers a cleaner queue; neutral wording |
| Fake or malicious reports | Live capture preference, AI checks, trust weighting, moderation, rate limits |
| Defamation, privacy harm | No public names, blur/limit unverified photos, takedown flow |
| Model retired or price change | Model ID in env; eval suite before switching |
| Wrong routing | Lookup table, moderator/officer reroute, unrouted queue |
| Empty feed (cold start) | Recruit resident groups in two or three Vashi sectors first |
| Mistaken for an official channel | State clearly it is independent and not an emergency service |
| Unofficial ward data | Placeholder polygon until official boundaries are verified |
| Data protection law | Consent, deletion, retention limits, 18+ pilot; get DPDP Act advice before public launch |

## 10. Future Improvements Backlog
Append only. IDs are `IDEA-001`, `IDEA-002`, and so on. Promotion to a release follows docs/06 §3.

```markdown
### IDEA-000: <title>
- Date / proposer:
- Problem:
- Proposal:
- Target version (guess):
- Impacted IDs:
- Schema/API impact:
- Risks (abuse, privacy, cost):
- Status: proposed | accepted | rejected | shipped
```

### IDEA-001: Marathi and Hindi UI
- Date / proposer: 2026-12-29 / spec author
- Problem: English-only limits reach.
- Proposal: i18n keys from day one; add translations.
- Target version: v1.1
- Impacted IDs: FR-007, FR-009
- Schema/API impact: `users.locale` already exists.
- Risks: translation accuracy.
- Status: proposed
