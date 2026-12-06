# HANDOFF — ML-V12-FINAL-CLEANUP (Phases A–G)

## 0. Incoming Agent Quick Start

Read this file, `AGENTS.md`, `V12_CLEANUP_MANIFEST.md`, `V12_FINAL_VERIFICATION_REPORT.md`, `ROADMAP.md`, `IMPROVEMENT_PLAN.md` and `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md` before touching anything. This session completed all six phases of the V1.2 Final Cleanup on branch `cleanup/v12-final` (base `3d53aba` = `origin/main`) and then Phase G: baseline inventory, secret-hygiene audit, documentation-only cleanup, remediation of confirmed documentation/configuration defects, full local verification, the final release-readiness report, the P1 R1 resolution via `scripts/sync-public.sh`, re-verification and the instructed branch push. No application source was changed; no merge, deliberate deployment, migration, scheduler or credential action was taken.

**First action:** read `scripts/sync-public.sh` and §2/§5/§6 of `V12_FINAL_VERIFICATION_REPORT.md`. R1 is resolved by process: **root is canonical** and `public/` is a generated deploy mirror that must be refreshed with `bash scripts/sync-public.sh` immediately before every deploy, then reviewed. The script is not yet wired into CI or `vercel.json`, so a deploy without it would still publish the divergent committed `public/` tree. The branch was pushed to `origin/cleanup/v12-final` in Phase G; if hosting auto-created a Preview, it was not inspected and is not runtime evidence.

**Critical do not do:** do not delete either copy of the duplicated frontend files, do not repoint `vercel.json`'s `outputDirectory` or the tests, and do not merge this branch to `main`, promote a Preview, or index anything, without explicit Founder approval. The pre-cleanup handoff (2026-10-18 MC-24 record) is archived byte-identically at `docs/handoffs/2026-12-06-pre-V12-CLEANUP-HANDOFF.md` (SHA-256 `a2820ac07ff7dd19a5bf29bf7e2c9f66b7ed6cb6672f540ef89062d295373677`).

## 1. Repository Identity

`atravis817/matchlatch`; worktree `/Users/at914/orca/workspaces/matchlatch-repo/ondine` (git worktree, `.git` is a file pointing at the main checkout's `.git/worktrees/ondine`); remote `origin https://github.com/atravis817/matchlatch.git`. Inspected HEAD at session start `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` ("Reconcile regression suite with RC1/Prop-P0 hardened contracts (test-only, MATC-46)"); Phases A–C checkpoint `4dd43f6037b2adc70560d68883cdecb6b6d615dd`; Phases D–F checkpoint `c556183`; Phase G base `d435665616a09e65b107612b99590288fc9811dc` ("Add sync script and resolve P1 R1 canonical tree"), 2026-12-06T13:58Z, Node v26.13.1, macOS (darwin). No local `main`; `origin/main` = `3d53aba`. Start branch was `ondine` (no upstream, same commit). Delivery SHA is recorded by the coordinator, not in this file (a commit cannot contain its own hash).

## 2. Current Production State

NOT VERIFIED and NOT CHANGED in this run. No Production URL, alias, deployment ID, Git SHA, health, uptime or rollback claim is made. `README.md` references `https://matchlatch.vercel.app` as the historical live URL; that is documentation, not a current health check. No deliberate Preview or Production deployment was created, inspected or promoted. `cleanup/v12-final` was pushed to `origin` in Phase G; any Preview build automatically created by Git integration was not inspected, is not runtime evidence, and is not a Production deployment.

## 3. Git & Workspace State

Start: clean tree, 0 staged, 0 unstaged, 0 untracked, 345 tracked files, `node_modules/` the only ignored path, no stashes. After the Phases D–F commit: 349 tracked files, clean tree. At Phase G start: HEAD `d435665`, 350 tracked files (sync script added), clean tree. Phase G ends with this report/handoff update as the only working-tree change before its commit. Other worktrees left untouched: `track-b/v1.2-beta-prep-nov27` (`/Users/at914/Downloads/MATCHLATCH/matchlatch-repo`), `gate7-paid-ai-accounting-clearance`, `fix/password-reset-page`, plus three prunable temp worktrees under `/private/var/folders/.../opencode/`.

Changed across the whole mission (A–G), all documentation/configuration/process only:

- Phases A–C: `.env.example` (new), `.gitignore` (hardened), `V12_CLEANUP_MANIFEST.md` (new), `HANDOFF.md` (rewritten; prior content archived), `docs/handoffs/2026-12-06-pre-V12-CLEANUP-HANDOFF.md` (new archive).
- Phases D–F: `.env.example` (completed), `.gitignore` (key/cert + Supabase CLI rules), `README.md` (three confirmed setup defects corrected plus one spliced paragraph repaired), `V12_FINAL_VERIFICATION_REPORT.md` (new), `HANDOFF.md` (this update).
- Phase G: `scripts/sync-public.sh` (new, `d435665`), `V12_FINAL_VERIFICATION_REPORT.md` (R1 resolution and re-verification), `HANDOFF.md` (this update), branch pushed to `origin/cleanup/v12-final`.

No application `.js`/`.mjs`/`.css`/`.html`, API route, SQL, workflow or deployment-config file was modified, and no file was deleted.

Recent main-line commits observed: `3d53aba` test-only reconciliation, `b94a468` Gate 4 test fixtures + quick-verify helper, `f6dd597` `type: module` removal, `ec8ea58` discovery import fix, `281d1d3`→`84df52d` Track B Prop-P0 revisions, `e90dcdf` V1.2 Preview RC1 integration.

## 4. Work Completed This Runtime

- **Phase A — baseline (OBSERVED/LOCAL_VERIFIED):** repository, branch, HEAD, worktree, tracked-file and ignored-file inventory; baseline `node --test scripts/test-*.mjs` = 503 tests / 501 pass / 0 fail / 2 skipped; `node scripts/audit.mjs` PASS; `node scripts/check-commerce-policy.mjs` PASS (policy 2.0.0, digest `29dae4d8…a056e339`); `bash scripts/quick-verify.sh` PASS with 12/12 `api/*.mjs` ESM imports.
- **Phase B — secret hygiene (OBSERVED + LOCAL_VERIFIED scanner runs):** full tracked-file scan for Stripe/AWS/GitHub/Google/Slack token shapes, PEM private keys, 3-part JWTs and long `secret=|token=|api_key=` assignments found **nothing**. No client bundle (`*.js`, `public/*.js` excluding vendor) references `process.env`, `sb_secret_`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY` or `AWIN_API_TOKEN`. Preview/Production separation verified read-only in `lib/customer-target-selector.mjs`: digest-pinned Preview binding, Production and Shopify Preview refs forbidden outside Production, four cross-key collision guards.
- **Phase C — cleanup (LOCAL_VERIFIED):** no tracked file was verifiably disposable, so nothing was deleted; every candidate class and its disposition is tabulated in `V12_CLEANUP_MANIFEST.md` §C2. `.gitignore` gained a local-artifact block (verified to match zero tracked files). Post-change validation identical to baseline.
- **Phase D — remediation (LOCAL_VERIFIED):** completed `.env.example` so every consumed variable is documented — the set difference between `env.<NAME>` references in `api/`, `lib/`, `scripts/` and root `.mjs` files and the names in `.env.example` is now empty (60 consumed names); added `*.pem`, `*.key`, `*.p12`, `*.pfx`, `supabase/.temp/`, `supabase/.branches/` to `.gitignore` and verified no tracked file is ignored; reconciled `README.md` with code for the OpenAI key name, the approved-model guard and the canonical Supabase variable names. No frontend file removed — R1 was still open at that phase and was resolved by process in Phase G. Details in `V12_FINAL_VERIFICATION_REPORT.md` §1–§2.
- **Phase E — verification (LOCAL_VERIFIED):** full suite re-run before and after remediation, both **503 / 501 pass / 0 fail / 2 skipped**; `node scripts/audit.mjs` PASS; `node scripts/check-commerce-policy.mjs` PASS with unchanged digest; `bash scripts/quick-verify.sh` PASS with 12/12 API ESM imports. The 2 skips are the PGlite SQL suites and are disclosed, not concealed.
- **Phase F — release-readiness assessment:** `V12_FINAL_VERIFICATION_REPORT.md` records branch/commit, changes, security findings by severity, tests and results, build status, remaining blockers and the classification **READY FOR CONTROLLED PREVIEW** (scoped: noindex Preview evaluation and Founder review only — not beta, Production or public indexing).
- **Phase G — R1 resolution and re-verification (LOCAL_VERIFIED):** R1 resolved by process — root declared canonical, `scripts/sync-public.sh` added at `d435665` and executed: first run `Synced 8 files to public/` (4 modified, 4 added), second run `Synced 0 files` (idempotent), exit 0 both times; output restored so no frontend byte is committed. Re-ran the full suite **503 / 501 pass / 0 fail / 2 skipped**, `node scripts/audit.mjs` PASS, `node scripts/check-commerce-policy.mjs` PASS with unchanged digest, `bash scripts/quick-verify.sh` PASS (12/12 API imports). Updated `V12_FINAL_VERIFICATION_REPORT.md`, pushed `cleanup/v12-final` to `origin` on explicit instruction. The task's expected 511 passing tests was not met: the actual suite is 501 passing, and no `test-sync-public.mjs` exists; the 10-test gap is recorded, not fabricated.

## 5. Work In Progress

Mission Phases A–G are complete at the local documentation/audit/verification scope. Remaining for the owner: (a) decide whether to wire `scripts/sync-public.sh` into the deploy path or keep it manual; (b) review the pushed branch and decide merge/release; (c) re-read issue #7 in an environment with GitHub access (see §15).

**Standing state of the duplicated frontend (resolved by process, residual risk):** root copies are canonical and read by `scripts/audit.mjs` and the regression suite; `public/` is the Vercel `outputDirectory` and had diverged by 24 files. Re-measured in Phase F: `style-profile-client.js` 78,008 vs 197,920 bytes (2,590 changed diff lines), `library.js` 117,927 vs 153,597 (906), `index.html` 85,813 vs 56,310 (489), `app-shell.js` 60,243 vs 63,785 (81). `scripts/sync-public.sh` now regenerates `public/` from root (verified: 8 files, idempotent). It is not wired to CI/`vercel.json`, so a deploy that skips it still publishes divergent bytes; the committed `public/` tree is intentionally left unchanged on this branch.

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
| Regression suite (Phases A–C) | same | 503 / 501 pass / 0 fail / 2 skipped | identical |
| Regression suite (pre-remediation, Phase E) | same | 503 / 501 pass / 0 fail / 2 skipped / 3.2 s | exit 0 |
| Regression suite (post-remediation) | same | 503 / 501 pass / 0 fail / 2 skipped | exit 0, identical counts |
| Regression suite (Phase G, current) | `node --test scripts/test-*.mjs` | 503 / 501 pass / 0 fail / 2 skipped / 3.18 s | exit 0, Node v26.13.1 |
| Static audit | `node scripts/audit.mjs` | PASS | all runs incl. Phase G |
| Commerce policy | `node scripts/check-commerce-policy.mjs` | PASS, 2.0.0, digest `29dae4d8…a056e339` | unchanged |
| API ESM imports | `bash scripts/quick-verify.sh` | 12/12 OK + audit + policy PASS | all runs incl. Phase G |
| Public sync script | `bash scripts/sync-public.sh` | 8 files first run, 0 second run, exit 0 | Phase G, idempotent, output reverted |
| SQL integration (PGlite) | — | **SKIPPED (2 suites)** | `MATCHLATCH_PGLITE_MODULE` unset; not passing evidence |
| Browser / Lab / Preview / Physical device | — | NOT RUN | no browser session; branch pushed in Phase G but no Preview inspected |
| TypeScript / lint / build | — | NOT APPLICABLE | no build or lint tooling in `package.json` |

Logs were captured in the session scratch directory, not committed.

## 7. Database & Migrations

No database, schema, RLS, storage or migration operation was performed — no local, staging or Production query, no SQL executed, no Supabase call. `supabase/` holds 18 SQL files (several `PROPOSED_*`) and `sql/matchlatch-private-profiles.sql`; their applied state per environment was **not** verified in this run and must be re-established before any data claim. RLS enabled is not proof of correct account isolation; no cross-account test was run.

## 8. Deployment & Infrastructure

No deployment was made. Observed configuration only: `vercel.json` sets `outputDirectory: "public"`, global `X-Robots-Tag: noindex, nofollow`, HSTS/nosniff/frame-deny/no-referrer headers and a CSP restricted to `'self'` plus `https://pgqkucqoscjgxabfgwtr.supabase.co`; `robots.txt` is `Disallow: /`; `sitemap.xml` has no `<loc>`. `.vercelignore` excludes `.env*`, `supabase/`, `sql/`, `docs/`, `*.md`, most test scripts and the policy digest file (including this report, so it is not uploaded). CI: `.github/workflows/v12-quality.yml` runs on named branches only (not `cleanup/v12-final`), so this branch triggers no workflow; `awin-preview-refresh.yml` is `workflow_dispatch`-only, branch-pinned and frozen. `cleanup/v12-final` was pushed to `origin` in Phase G; Vercel Preview builds for arbitrary branches are dashboard-controlled and were not verified. **Deploy precondition:** run `bash scripts/sync-public.sh` and review the resulting `public/` diff immediately before any deploy; otherwise the divergent committed tree is what gets served. No environment variable was read, printed or changed.

## 9. External Integrations

GitHub: `gh` is **not installed** in this runtime and no GitHub credential was used; issue #7, the open-PR list and release holds were therefore not re-read (BLOCKED, see §15). The only GitHub action was `git push origin cleanup/v12-final` using the existing Git remote credentials (explicitly instructed in Phase G); no PR, comment or API call was made. Vercel, Supabase (both projects), Shopify, Awin, OpenAI, Resend and any admin/model/provider surface: not contacted — no live call, no session, no credential probe. Nothing in this document is EXTERNAL_VERIFIED.

## 10. Architecture & Product Decisions

Preserved without change: MOOD → MY CLOSET → STUDIO → STORE → ME with Studio centred; deep forest-green branding, minimal design, GreenGlass navigation; the nine slots (hat, scarf, jacket, shirt, watch, belt, pants, socks, shoes); owned clothing contributes zero new merchandise spend; separate permissions for Shopify owned/authorized ingestion, Global Catalog discovery, model processing, public display and merchant-specific checkout; honest price/stock/shipping/tax/discount disclosure with purchase-disabled safeguards.

Decisions recorded this session: (1) no deletion of any duplicated or dev-only artifact, because none was verifiably disposable and the two frontend trees are both load-bearing; (2) `.env.example` documents names, exposure class and deny-by-default flags without values, and now covers every consumed variable; (3) the prior handoff was archived byte-identically before replacement, per protocol; (4) README is reconciled to the code rather than the code to the README, because changing the route's credential name would be an application change outside cleanup scope; (5) `.env.example` and `.gitignore` were the only security-config files corrected — the R4/R5/R6 items remain application/test/deployment edits deliberately not made here; (6) **R1 resolved by process** — root is canonical, `public/` is generated by `scripts/sync-public.sh` before deploy, and the committed `public/` tree is intentionally not rewritten on this branch so the push remains non-behavioral.

## 11. Security, Privacy & Data Integrity Invariants

No hardcoded secret, private key or JWT is tracked; no secret appears in `.env.example`, sample JSON, HTML or any client bundle. A post-remediation scan of the changed files for Stripe/AWS/GitHub/Google/Slack token shapes, PEM headers and 3-part JWTs found nothing. No RLS policy, account-isolation guard, owner-UUID check, beta-code gate, noindex control or purchase-disabled safeguard was weakened or touched. The Preview customer binding remains digest-pinned with Production and Shopify Preview refs forbidden, cross-key collisions rejected and unreviewed bindings refused on Vercel. Private wardrobe images, saved products, preferences and account data were not accessed. No payment detail was collected and no order was submitted. Awin import and publication remain frozen. `.gitignore` now also blocks private key/certificate material and Supabase CLI local state; no ignore rule hides tracked content.

## 12. Known Risks & Technical Debt

| ID | Severity | Risk | Status |
|---|---|---|---|
| R1 | P1 | Regression suite and audit validate root frontend copies while Vercel serves the divergent `public/` tree (24 files; largest 78,008 vs 197,920 bytes) | **RESOLVED (process)** — root canonical, `scripts/sync-public.sh` verified; deploy must run it (not wired to CI) |
| R2 | P1 | `awin-preview-refresh.yml` runs with Preview credentials but points at the Production project ref | OPEN — frozen workstream, documented only |
| R3 | P2 | 2 SQL suites silently skip without `MATCHLATCH_PGLITE_MODULE`; "0 fail" can be misread as full coverage | OPEN — skips reported explicitly |
| R4 | P2 | Production publishable key hardcoded as a fallback default in `api/auth-config.mjs` and `lib/customer-target-selector.mjs` | OPEN — browser-safe key, but masks missing configuration |
| R5 | P3 | `.vercelignore` lists two files that never existed | OPEN — no-op |
| R6 | P3 | Real Supabase project ref in `scripts/test-studio-user-ai.mjs` fixture | OPEN — not a credential |
| R7 | P3 | Duplicate site files invite edits to the wrong copy | OPEN — same remediation as R1 |

Full reproduction detail is in `V12_CLEANUP_MANIFEST.md` and `V12_FINAL_VERIFICATION_REPORT.md`.

## 13. Authorized Next Work

1. **Decide how the sync step is enforced** (wire `scripts/sync-public.sh` into the deploy path or keep it a reviewed manual pre-deploy step) and confirm that the root tree is the intended canonical frontend. Definition of done: a recorded decision plus either a reviewed deploy hook or a standing pre-deploy checklist, with the first synced `public/` diff reviewed.
2. **Re-read issue #7 and the open PR list** in a session with GitHub access, then post this branch and checkpoint. Definition of done: recorded read of body plus new comments, and the branch linked. The branch is already pushed; do not open a PR without authority.
3. **Harden the SQL-skip reporting**: ensure any "all tests" claim names the 2 skipped PGlite suites and, where the pinned module is available, runs them. Definition of done: counts with skips disclosed, and a run with `MATCHLATCH_PGLITE_MODULE` set recorded.
4. Routine authorized local work only; stop at any merge, deliberate deployment, publication, credential or scheduler boundary.

## 14. Investigation Only

Determine why root and `public/` diverged (which agent/workstream owns each), whether a build step existed outside the repo, and what the Founder intends to be canonical. Also metadata-only: which Vercel Preview builds exist for this branch if it is ever pushed. No implementation, ref movement or configuration change under this heading.

## 15. Blocked / Requires Human Action

- **Issue #7 and GitHub state:** BLOCKED — no `gh` binary and no credential in this runtime. A human or an access-enabled agent must read hub #7 (body + new comments) and the open PR list, then reconcile this branch with any overlapping ownership. The branch push used the existing Git remote credentials only.
- **R2 (Awin workflow targeting Production):** requires the Awin owner's review; frozen until then.
- **Browser/Preview verification:** not performed; needs an authorized environment and an inspected Preview. The branch is pushed but no Preview was reviewed.
- **SQL/RLS verification:** blocked on the pinned PGlite module or an authorized test database.
- No credentials were requested in chat.

## 16. Explicitly Frozen / Not Authorized

No merge to `main`, no PR, no deliberate Production or Preview deployment/promotion, no CI trigger, no scheduler activation, no database migration or backfill, no environment-variable or credential change, no new paid service, no import, no publication of previously private inventory, no public indexing change, no payment or order, no merchant/supplier settings change, no external message. Awin expansion/feeds/attribution remain paused. V1.3/V1.4 remain future work. The Phase G push of `cleanup/v12-final` was the sole authorized ref movement and does not authorize any of the above.

## 17. Commands & Operational Reference

```
node --test scripts/test-*.mjs            # 503 tests; expects 2 PGlite skips without the module
MATCHLATCH_PGLITE_MODULE=<...pglite/dist/index.js> node --test scripts/test-shopify-sync-sql.mjs
node scripts/audit.mjs                     # static policy audit
node scripts/check-commerce-policy.mjs     # policy 2.0.0 digest pin
bash scripts/quick-verify.sh               # 12 api/*.mjs ESM imports + audit + policy
bash scripts/sync-public.sh                # pre-deploy: root -> public/ mirror (idempotent)
git ls-files -z | xargs -0 shasum | sort   # duplicate-content check
git ls-files | git check-ignore --stdin    # proves no tracked file is ignored
```

Run these from the repository root on Node 20+. Do not add `git clean`, `git reset`, `git stash`, force-push or any deployment command to routine procedure.

## 18. Key Files & Navigation Map

`vercel.json` — deploy output directory and security headers (central to R1). `index.html`, `app-shell.js`, `library.js`, `cloud-sync.js`, `catalog-experience.js`, `style-profile-client.js`, `feel-you.js`, `preference-definitions.js`, `about.html` — root copies read by tests/audit. `public/` — deployed mirror, same names, divergent content. `lib/customer-target-selector.mjs` — Preview/Production binding policy and key-collision guards. `api/auth-config.mjs` — the only browser config endpoint. `api/analyze.mjs` — requires `MATCHLATCH_PREVIEW_OPENAI_API_KEY` and `MATCHLATCH_BETA_CODE`. `scripts/audit.mjs`, `scripts/test-*.mjs`, `scripts/quick-verify.sh`, `scripts/sync-public.sh` — validation and pre-deploy entry points. `supabase/*.sql`, `sql/` — schema artifacts, applied state unverified. `.gitignore`, `.vercelignore`, `.env.example` — hygiene and exposure boundaries. `V12_CLEANUP_MANIFEST.md` — Phases A–C findings. `V12_FINAL_VERIFICATION_REPORT.md` — Phases D–F findings, tests and readiness classification. `docs/handoffs/2026-12-06-pre-V12-CLEANUP-HANDOFF.md` — preserved prior handoff.

## 19. Assumptions Requiring Verification

That no other workstream has concurrently authored the `public/` divergence; that the 2026-10-18 archived handoff reflects real prior state (it was preserved, not re-verified); that `origin/main` remains `3d53aba`; that `cleanup/v12-final` was not pushed by anyone else before Phase G; that the Preview Supabase project `pgqkucqoscjgxabfgwtr` is still the intended non-Production target (only the binding digests were read, not the project); that the 2 skipped suites are the only environment-dependent ones; that documenting an env variable name in `.env.example` does not enable any capability (every capability flag remains deny-by-default); that `scripts/sync-public.sh` copies exactly the file classes the deploy needs (`*.html`, `*.css`, `*.svg`, `*.png`, `*.txt`, `*.xml` at root) and that no deploy-only file lives outside those classes; that no secret exists in binary assets (content scanning covered text files, and the 4 binaries were identified but not byte-inspected beyond MIME type). None of these assumptions satisfies an acceptance gate.

## 20. Final Continuity Checklist

Self-audited sections 0–20 and re-ran `git status` before committing: only the intended paths differ across the mission (Phases D–F: `README.md`, `.env.example`, `.gitignore`, `V12_FINAL_VERIFICATION_REPORT.md`, `HANDOFF.md`; Phase G: `scripts/sync-public.sh`, `V12_FINAL_VERIFICATION_REPORT.md`, `HANDOFF.md`); no application, SQL, workflow or deployment-config file changed; no secret, session token, PII or signed URL appears in this document or the report. The replaced handoff is archived byte-identically (SHA-256 verified). Validation counts, the two skips and every NOT RUN item are disclosed above. Verification was re-run after remediation and again in Phase G; counts are identical and current, not reused from the baseline. The only external mutation was the instructed `git push` of `cleanup/v12-final`; no deliberate deployment, Production claim or merge. Classification is READY FOR CONTROLLED PREVIEW with its scope conditions, including running `bash scripts/sync-public.sh` before any deploy. One next action: review the pushed branch and decide how the sync step is enforced (deploy hook or standing manual pre-deploy checklist).
