# HANDOFF — ML-V12-FINAL-CLEANUP (Phases A–C)

## 0. Incoming Agent Quick Start

Read this file, `AGENTS.md`, `V12_CLEANUP_MANIFEST.md`, `ROADMAP.md`, `IMPROVEMENT_PLAN.md` and `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md` before touching anything. This session performed Phases A–C of the V1.2 Final Cleanup on branch `cleanup/v12-final` (base `3d53aba` = `origin/main`): baseline inventory, secret-hygiene audit and documentation-only cleanup. Application source was **not** changed; no merge, push, deployment, migration, scheduler or credential action was taken.

**First action:** read R1 in `V12_CLEANUP_MANIFEST.md` — the regression suite tests the root copies of the frontend while Vercel serves the divergent `public/` tree — then obtain the Founder decision on which tree is canonical before any frontend edit.

**Critical do not do:** do not delete either copy of the duplicated frontend files, do not repoint `vercel.json`'s `outputDirectory` or the tests, and do not merge this branch to `main`, push it, or promote a Preview, without explicit Founder approval. The previous handoff (2026-10-18 MC-24 record) is archived byte-identically at `docs/handoffs/2026-12-06-pre-V12-CLEANUP-HANDOFF.md` (SHA-256 `a2820ac07ff7dd19a5bf29bf7e2c9f66b7ed6cb6672f540ef89062d295373677`).

## 1. Repository Identity

`atravis817/matchlatch`; worktree `/Users/at914/orca/workspaces/matchlatch-repo/ondine` (git worktree, `.git` is a file pointing at the main checkout's `.git/worktrees/ondine`); remote `origin https://github.com/atravis817/matchlatch.git`. Inspected HEAD `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` ("Reconcile regression suite with RC1/Prop-P0 hardened contracts (test-only, MATC-46)"), 2026-12-06T13:04Z, Node v26.13.1. No local `main`; `origin/main` = `3d53aba`. Start branch was `ondine` (no upstream, same commit). Delivery branch `cleanup/v12-final` created from `3d53aba`; delivery SHA is recorded by the coordinator, not in this file (a commit cannot contain its own hash).

## 2. Current Production State

NOT VERIFIED and NOT CHANGED in this run. No Production URL, alias, deployment ID, Git SHA, health, uptime or rollback claim is made. `README.md` references `https://matchlatch.vercel.app` as the historical live URL; that is documentation, not a current health check. No Preview or Production deployment was created, inspected or promoted.

## 3. Git & Workspace State

Start: clean tree, 0 staged, 0 unstaged, 0 untracked, 345 tracked files, `node_modules/` the only ignored path, no stashes. Other worktrees left untouched: `track-b/v1.2-beta-prep-nov27` (`/Users/at914/Downloads/MATCHLATCH/matchlatch-repo`), `gate7-paid-ai-accounting-clearance`, `fix/password-reset-page`, plus three prunable temp worktrees under `/private/var/folders/.../opencode/`.

Changed on `cleanup/v12-final` (this session): `HANDOFF.md` (rewritten, prior content archived), `docs/handoffs/2026-12-06-pre-V12-CLEANUP-HANDOFF.md` (new archive), `V12_CLEANUP_MANIFEST.md` (new), `.env.example` (new), `.gitignore` (hardened). No application `.js`/`.mjs`/`.css`/`.html`, SQL, workflow or deployment-config file was modified.

Recent main-line commits observed: `3d53aba` test-only reconciliation, `b94a468` Gate 4 test fixtures + quick-verify helper, `f6dd597` `type: module` removal, `ec8ea58` discovery import fix, `281d1d3`→`84df52d` Track B Prop-P0 revisions, `e90dcdf` V1.2 Preview RC1 integration.

## 4. Work Completed This Runtime

- **Phase A — baseline (OBSERVED/LOCAL_VERIFIED):** repository, branch, HEAD, worktree, tracked-file and ignored-file inventory; baseline `node --test scripts/test-*.mjs` = 503 tests / 501 pass / 0 fail / 2 skipped; `node scripts/audit.mjs` PASS; `node scripts/check-commerce-policy.mjs` PASS (policy 2.0.0, digest `29dae4d8…a056e339`); `bash scripts/quick-verify.sh` PASS with 12/12 `api/*.mjs` ESM imports.
- **Phase B — secret hygiene (OBSERVED + LOCAL_VERIFIED scanner runs):** full tracked-file scan for Stripe/AWS/GitHub/Google/Slack token shapes, PEM private keys, 3-part JWTs and long `secret=|token=|api_key=` assignments found **nothing**. No client bundle (`*.js`, `public/*.js` excluding vendor) references `process.env`, `sb_secret_`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY` or `AWIN_API_TOKEN`. Preview/Production separation verified read-only in `lib/customer-target-selector.mjs`: digest-pinned Preview binding, Production and Shopify Preview refs forbidden outside Production, four cross-key collision guards. Added `.env.example` with placeholders only.
- **Phase C — cleanup (LOCAL_VERIFIED):** no tracked file was verifiably disposable, so nothing was deleted; every candidate class and its disposition is tabulated in `V12_CLEANUP_MANIFEST.md` §C2. `.gitignore` gained a local-artifact block (verified to match zero tracked files). Post-change validation identical to baseline.

## 5. Work In Progress

Mission Phases A–C are complete at the documentation/audit scope. Remaining for the owner: (a) decide R1 — canonical frontend tree — before further frontend work; (b) decide whether this branch is pushed, reviewed or discarded; (c) re-read issue #7 in an environment with GitHub access (see §15).

**Standing state of the duplicated frontend (the open technical question):** root copies are read by `scripts/audit.mjs` and the regression suite; `public/` is the Vercel `outputDirectory` and has diverged by 24 files, up to 2,632 changed lines (`style-profile-client.js`). Root `library.js` last changed 2026-10-28, `public/library.js` 2026-11-27; no build script generates one from the other. Exact reconciliation is DECISION_REQUIRED.

**WO-ML-018A Shopify automation transfer (UNKNOWN in this run — no provider access used):**
- Source: identity, scopes and the authorized Shopify API relationship were **not** inspected. A storefront token must not be read as an Admin credential; own-store access does not prove catalog clearance.
- Baseline: product-vs-variant totals, private/public split, duplicates, staleness and eligibility are UNKNOWN. The historical 899 figure is an owner-reported/Awin record, not a Shopify baseline.
- Engine: `lib/shopify-sync*.mjs`, `api/` sync routes and `supabase/PROPOSED_shopify_sync.sql` / `PROPOSED_shopify_preview_scheduler.sql` exist in the tree; implementation status was **not** re-verified here, and no scheduler, watermark, cursor, retry, lock or idempotency behaviour was observed running. Midnight `America/New_York` recurrence remains intended, not proven.
- Publication: counts and approvals UNKNOWN; ingestion does not grant publication.
- Search/styling, activation dependencies: unchanged from the preserved prior handoff; not re-verified.

## 6. Validation Matrix

| Check | Command | Result | Notes |
|---|---|---|---|
| Regression suite (baseline) | `node --test scripts/test-*.mjs` | 503 / 501 pass / 0 fail / 2 skipped / 4.5 s | Node v26.13.1, this worktree |
| Regression suite (post-cleanup) | same | 503 / 501 pass / 0 fail / 2 skipped | identical |
| Static audit | `node scripts/audit.mjs` | PASS | both runs |
| Commerce policy | `node scripts/check-commerce-policy.mjs` | PASS, 2.0.0, digest unchanged | both runs |
| API ESM imports | `bash scripts/quick-verify.sh` | 12/12 OK + audit + policy PASS | both runs |
| SQL integration (PGlite) | — | **SKIPPED** | `MATCHLATCH_PGLITE_MODULE` unset; the 2 skips are these suites. Not passing evidence |
| Browser / Lab / Preview / Physical device | — | NOT RUN | no browser session, no deployment access |
| TypeScript / lint / build | — | NOT APPLICABLE | no such tooling in `package.json` |

Logs were captured in the session scratch directory, not committed.

## 7. Database & Migrations

No database, schema, RLS, storage or migration operation was performed — no local, staging or Production query, no SQL executed, no Supabase call. `supabase/` holds 18 SQL files (several `PROPOSED_*`) and `sql/matchlatch-private-profiles.sql`; their applied state per environment was **not** verified in this run and must be re-established before any data claim. RLS enabled is not proof of correct account isolation; no cross-account test was run.

## 8. Deployment & Infrastructure

No change and no deployment. Observed configuration only: `vercel.json` sets `outputDirectory: "public"`, global `X-Robots-Tag: noindex, nofollow`, HSTS/nosniff/frame-deny/no-referrer headers and a CSP restricted to `'self'` plus `https://pgqkucqoscjgxabfgwtr.supabase.co`; `robots.txt` is `Disallow: /`; `sitemap.xml` has no `<loc>`. `.vercelignore` excludes `.env*`, `supabase/`, `sql/`, `docs/`, `*.md`, most test scripts and the policy digest file. CI: `.github/workflows/v12-quality.yml` runs on named branches only (not `cleanup/v12-final`), so this branch triggers no workflow; `awin-preview-refresh.yml` is `workflow_dispatch`-only, branch-pinned and frozen. Vercel Preview builds for arbitrary branches are dashboard-controlled and were not verified — this is one reason the branch was not pushed. No environment variable was read, printed or changed.

## 9. External Integrations

GitHub: `gh` is **not installed** in this runtime and no credential was used; issue #7, the open-PR list and release holds were therefore not re-read (BLOCKED, see §15). No GitHub write, comment or API call was made. Vercel, Supabase (both projects), Shopify, Awin, OpenAI and any admin/model/provider surface: not contacted — no live call, no session, no credential probe. Nothing in this document is EXTERNAL_VERIFIED.

## 10. Architecture & Product Decisions

Preserved without change: MOOD → MY CLOSET → STUDIO → STORE → ME with Studio centred; deep forest-green branding, minimal design, GreenGlass navigation; the nine slots (hat, scarf, jacket, shirt, watch, belt, pants, socks, shoes); owned clothing contributes zero new merchandise spend; separate permissions for Shopify owned/authorized ingestion, Global Catalog discovery, model processing, public display and merchant-specific checkout; honest price/stock/shipping/tax/discount disclosure with purchase-disabled safeguards.

Decisions recorded this session: (1) no deletion of any duplicated or dev-only artifact, because none was verifiably disposable and the two frontend trees are both load-bearing; (2) `.env.example` documents names, exposure class and deny-by-default flags without values; (3) the prior handoff was archived byte-identically before replacement, per protocol.

## 11. Security, Privacy & Data Integrity Invariants

No hardcoded secret, private key or JWT is tracked; no secret appears in `.env.example`, sample JSON, HTML or any client bundle. No RLS policy, account-isolation guard, owner-UUID check, beta-code gate, noindex control or purchase-disabled safeguard was weakened or touched. The Preview customer binding remains digest-pinned with Production and Shopify Preview refs forbidden, cross-key collisions rejected and unreviewed bindings refused on Vercel. Private wardrobe images, saved products, preferences and account data were not accessed. No payment detail was collected and no order was submitted. Awin import and publication remain frozen.

## 12. Known Risks & Technical Debt

| ID | Severity | Risk | Status |
|---|---|---|---|
| R1 | P1 | Regression suite and audit validate root frontend copies while Vercel serves the divergent `public/` tree (24 files, up to 2,632 changed lines) | OPEN — DECISION_REQUIRED |
| R2 | P1 | `awin-preview-refresh.yml` runs with Preview credentials but points at the Production project ref | OPEN — frozen workstream, documented only |
| R3 | P2 | 2 SQL suites silently skip without `MATCHLATCH_PGLITE_MODULE`; "0 fail" can be misread as full coverage | OPEN — report skips explicitly |
| R4 | P2 | Production publishable key hardcoded as a fallback default in `api/auth-config.mjs` and `lib/customer-target-selector.mjs` | OPEN — browser-safe key, but masks missing configuration |
| R5 | P3 | `.vercelignore` lists two files that never existed | OPEN — no-op |
| R6 | P3 | Real Supabase project ref in `scripts/test-studio-user-ai.mjs` fixture | OPEN — not a credential |
| R7 | P3 | Duplicate site files invite edits to the wrong copy | OPEN — same remediation as R1 |

Full reproduction detail is in `V12_CLEANUP_MANIFEST.md`.

## 13. Authorized Next Work

1. **Obtain the R1 decision** (canonical frontend tree) from the Founder through the coordinator; do not pre-empt it with a merge of `public/` or root. Definition of done: one recorded decision plus a single scoped reconciliation task with its own tests.
2. **Re-read issue #7 and the open PR list** in a session with GitHub access, then post this branch and checkpoint. Definition of done: recorded read of body plus new comments, and the branch linked.
3. **Harden the SQL-skip reporting**: ensure any "all tests" claim names the 2 skipped PGlite suites and, where the pinned module is available, runs them. Definition of done: counts with skips disclosed.
4. Routine authorized local work only; stop at any Production, merge, publication, credential or scheduler boundary.

## 14. Investigation Only

Determine why root and `public/` diverged (which agent/workstream owns each), whether a build step existed outside the repo, and what the Founder intends to be canonical. Also metadata-only: which Vercel Preview builds exist for this branch if it is ever pushed. No implementation, ref movement or configuration change under this heading.

## 15. Blocked / Requires Human Action

- **Issue #7 and GitHub state:** BLOCKED — no `gh` binary and no credential in this runtime. A human or an access-enabled agent must read hub #7 (body + new comments) and the open PR list, then reconcile this branch with any overlapping ownership.
- **R1 decision:** BLOCKED on Founder/owner decision.
- **R2 (Awin workflow targeting Production):** requires the Awin owner's review; frozen until then.
- **Browser/Preview verification:** not performed; needs an authorized environment.
- No credentials were requested in chat.

## 16. Explicitly Frozen / Not Authorized

No merge to `main`, no push of this branch, no PR, no Production or Preview deployment/promotion, no ref movement, no CI trigger, no scheduler activation, no database migration or backfill, no environment-variable or credential change, no new paid service, no import, no publication of previously private inventory, no public indexing change, no payment or order, no merchant/supplier settings change, no external message. Awin expansion/feeds/attribution remain paused. V1.3/V1.4 remain future work.

## 17. Commands & Operational Reference

```
node --test scripts/test-*.mjs            # 503 tests; expects 2 PGlite skips without the module
MATCHLATCH_PGLITE_MODULE=<...pglite/dist/index.js> node --test scripts/test-shopify-sync-sql.mjs
node scripts/audit.mjs                     # static policy audit
node scripts/check-commerce-policy.mjs     # policy 2.0.0 digest pin
bash scripts/quick-verify.sh               # 12 api/*.mjs ESM imports + audit + policy
git ls-files -z | xargs -0 shasum | sort   # duplicate-content check
```

Run these from the repository root on Node 20+. Do not add `git clean`, `git reset`, `git stash`, force-push or any deployment command to routine procedure.

## 18. Key Files & Navigation Map

`vercel.json` — deploy output directory and security headers (central to R1). `index.html`, `app-shell.js`, `library.js`, `cloud-sync.js`, `catalog-experience.js`, `style-profile-client.js`, `feel-you.js`, `preference-definitions.js`, `about.html` — root copies read by tests/audit. `public/` — deployed mirror, same names, divergent content. `lib/customer-target-selector.mjs` — Preview/Production binding policy and key-collision guards. `api/auth-config.mjs` — the only browser config endpoint. `scripts/audit.mjs`, `scripts/test-*.mjs`, `scripts/quick-verify.sh` — validation entry points. `supabase/*.sql`, `sql/` — schema artifacts, applied state unverified. `.gitignore`, `.vercelignore`, `.env.example` — hygiene and exposure boundaries. `V12_CLEANUP_MANIFEST.md` — this mission's full findings. `docs/handoffs/2026-12-06-pre-V12-CLEANUP-HANDOFF.md` — preserved prior handoff.

## 19. Assumptions Requiring Verification

That no other workstream has concurrently authored the `public/` divergence; that the 2026-10-18 archived handoff reflects real prior state (it was preserved, not re-verified); that `origin/main` remains `3d53aba`; that `cleanup/v12-final` has not been pushed by anyone; that the Preview Supabase project `pgqkucqoscjgxabfgwtr` is still the intended non-Production target (only the binding digests were read, not the project); that the 2 skipped suites are the only environment-dependent ones; that no secret exists in binary assets (content scanning covered text files, and the 4 binaries were identified but not byte-inspected beyond MIME type). None of these assumptions satisfies an acceptance gate.

## 20. Final Continuity Checklist

Self-audited sections 0–20 and re-ran `git status` after the work: only the five intended paths differ (two new docs, `HANDOFF.md`, `.env.example`, `.gitignore`); no application, SQL, workflow or deployment-config file changed; no secret, session token, PII or signed URL appears in this document. The replaced handoff is archived byte-identically (SHA-256 verified). Validation counts, the two skips and every NOT RUN item are disclosed above. No external mutation, no ref movement, no deployment, no Production claim. One next action: obtain the R1 canonical-frontend-tree decision, or, if that decision can wait, re-read issue #7 in an access-enabled session and post this branch's checkpoint.
