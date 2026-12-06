# V1.2 Final Cleanup — Baseline Record

Mission: **ML-V12-FINAL-CLEANUP**, deliverable 1 of 6
Branch: `cleanup/v12-final`
Authoring HEAD: `d0d259eedf416c0486e366f7570a2bb6bebc9299` ("docs(cleanup): record Phase G R1 resolution and final verification")
Mission base: `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (= `origin/main`, "Reconcile regression suite with RC1/Prop-P0 hardened contracts")
Worktree: `/Users/at914/orca/workspaces/matchlatch-repo/ondine`
Environment: macOS (darwin), Node v26.13.1, npm 11.20.0, git worktree of `atravis817/matchlatch`
Recorded: 2026-12-06T14:05Z

Evidence classes follow `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`. This document records the
initial repo state and the state observed while producing the six remaining cleanup deliverables.
A commit cannot contain its own hash; the delivery SHA is recorded by the coordinator in the
PR/hub, not invented here.

---

## 1. Purpose and scope of this record

This is the baseline against which the other five deliverable reports are measured. It
records, with direct evidence:

1. repository identity, refs and worktree topology;
2. the tracked-file inventory and dependency surface;
3. the clean-tree state and ignored-path state;
4. the baseline validation counts;
5. the configuration posture that later reports audit.

It does **not** claim runtime, deployment, browser, database or external-provider state.
No file was deleted, moved or renamed to produce it.

---

## 2. Repository identity

| Item | Observed value | Evidence |
|---|---|---|
| Repository | `https://github.com/atravis817/matchlatch.git` | `git remote -v` |
| Worktree root | `/Users/at914/orca/workspaces/matchlatch-repo/ondine` | `pwd`, `git rev-parse --show-toplevel` |
| Worktree type | Git worktree; `.git` is a file pointing at the main checkout's `.git/worktrees/ondine` | `ls -la`, `git rev-parse` |
| Current branch | `cleanup/v12-final` | `git rev-parse --abbrev-ref HEAD` |
| Current HEAD | `d0d259eedf416c0486e366f7570a2bb6bebc9299` | `git rev-parse HEAD` |
| Mission base | `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` | `git merge-base main cleanup/v12-final` |
| `origin/main` (local ref) | `3d53aba…` | `git rev-parse origin/main` |
| Local `main` | `d6d0f5ec95a53c93cc216638f25982f5fa20f7c4` | `git rev-parse main` |
| Commits on branch since base | 6 | `git log --oneline 3d53aba..HEAD` |
| Local `main` ahead of base | 9 commits (base is an ancestor) | `git rev-list --count 3d53aba..main` |

### 2.1 Ref topology — important correction

The dispatch wording summarised the baseline as "**branch main @ d6d0f5e**" with "**345
tracked files**". Direct measurement shows those two attributes belong to different commits:

| Ref | Commit | Tracked files | Relationship to `cleanup/v12-final` |
|---|---|---:|---|
| `3d53aba` (`origin/main`, mission base) | `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` | **345** | Merge-base; ancestor of the branch |
| `d6d0f5e` (local `main`) | `d6d0f5ec95a53c93cc216638f25982f5fa20f7c4` | **353** | Not an ancestor; 9 commits ahead of the base |
| `cleanup/v12-final` HEAD | `d0d259eedf416c0486e366f7570a2bb6bebc9299` | **350** | 6 cleanup commits on top of the base |

The 345-file figure matches the **mission base** (`3d53aba`), not local `main`. Local `main`
is 9 commits ahead and contains application-behaviour changes that are **not** on this
branch, including Gate 7 accounting clearance and Gate 8 production env-var controls
(`MATCHLATCH-GATE7-PAID-AI-CLEARANCE.md`, `api/analyze.mjs`, `api/commerce.mjs`,
`lib/checkout-route.mjs`, `lib/commerce-discovery.mjs`, `reset-password.*`, and
`scripts/test-ai-accounting_clearance.mjs`). This report therefore records the mission
baseline as `3d53aba` / 345 files, and records local `main` at `d6d0f5e` / 353 files as the
observed concurrent state. The two must not be conflated; see
`V12_DOCUMENTATION_RECONCILIATION.md` (finding D1) and
`V12_PREVIEW_BETA_READINESS.md` (blocker B1).

### 2.2 Branch delta from the mission base

`git diff --name-status 3d53aba..HEAD` returns exactly 8 paths:

| Status | Path | Class |
|---|---|---|
| A | `.env.example` | configuration documentation |
| M | `.gitignore` | hygiene |
| M | `HANDOFF.md` | session record |
| M | `README.md` | setup documentation |
| A | `V12_CLEANUP_MANIFEST.md` | deliverable report |
| A | `V12_FINAL_VERIFICATION_REPORT.md` | deliverable report |
| A | `docs/handoffs/2026-12-06-pre-V12-CLEANUP-HANDOFF.md` | archived prior handoff |
| A | `scripts/sync-public.sh` | pre-deploy process script |

No application `.js`/`.mjs`/`.css`/`.html`, API route, SQL, workflow, `vercel.json` or package
file differs from the base. This is the invariant the cleanup branch was created to preserve.

---

## 3. Workspace state at baseline

| Check | Result | Evidence |
|---|---|---|
| Staged changes | 0 | `git status --short` (empty) |
| Unstaged changes | 0 | `git status --short` (empty) |
| Untracked files | 0 | `git status --porcelain -uall` (empty) |
| Stashes | none | `git stash list` (empty) |
| Ignored paths present | `node_modules/` only | `git status --ignored --short` |
| Tracked files at branch HEAD | 350 | `git ls-files \| wc -l` |
| Tracked files at mission base | 345 | `git ls-tree -r --name-only 3d53aba \| wc -l` |
| Tracked files at local `main` | 353 | `git ls-tree -r --name-only main \| wc -l` |

The working tree was clean before and after this authoring session. The six new reports are
the only working-tree additions made by this task before their commit.

### 3.1 Worktrees observed (none modified)

| Path | HEAD | Branch | Note |
|---|---|---|---|
| `/Users/at914/Downloads/MATCHLATCH/matchlatch-repo` | `d6d0f5e` | `main` | Primary checkout |
| `/Users/at914/orca/workspaces/matchlatch-repo/ondine` | `d0d259e` | `cleanup/v12-final` | This worktree |
| `/Users/at914/orca/workspaces/matchlatch-repo/gate7-paid-ai` | `f698ac6` | `gate7-paid-ai-accounting-clearance` | Other workstream |
| `/Users/at914/orca/workspaces/matchlatch-repo/moray` | `b1c38d3` | `fix/password-reset-page` | Other workstream |
| `/private/var/folders/.../opencode/matc46-baseline-0f7520e` | `0f7520e` | detached | Prunable temp |
| `/private/var/folders/.../opencode/matc46-fix` | `b94a468` | detached | Prunable temp |
| `/private/var/folders/.../opencode/matc46-verify` | `b94a468` | detached | Prunable temp |

No other worktree was entered, reset, cleaned or removed.

---

## 4. Tracked-file inventory

`git ls-files` at branch HEAD = **350 files**, distributed as:

| Area | Files | Contents |
|---|---:|---|
| Repository root | 95 | Static frontend (`*.html`, `*.js`, `*.css`, `*.svg`, `*.png`), root `.mjs` helpers, policy/config files, 29 root `*.md` documents |
| `scripts/` | 70 | Regression tests (`test-*.mjs`), audit/policy/quick-verify/sync scripts, fixtures, provider scripts |
| `public/` | 61 | Vercel deploy target mirror, including pinned `vendor/supabase.umd.js` |
| `lib/` | 54 | Server domain modules (>=30 are imported by API routes, tests or scripts) |
| `docs/` | 33 | Work orders, readiness reports, handoffs archive, QA screenshots, runbooks |
| `supabase/` | 18 | SQL schema/migration and `PROPOSED_*` artifacts |
| `api/` | 12 | Vercel serverless functions (ESM) |
| `.github/` | 3 | `CODEOWNERS`, `workflows/v12-quality.yml`, `workflows/awin-preview-refresh.yml` |
| `policies/` | 2 | Reviewed commerce policy and its digest |
| `sql/` | 1 | Private-profile SQL |
| `prototypes/` | 1 | V1.2 Studio-first prototype |

Tracked Markdown: **60** files total at HEAD (29 root, 30 under `docs/`, 1 under `scripts/`);
this becomes 66 after the six deliverable reports are added.

### 4.1 Binaries and oversized files

Only **4** tracked files are binary, all intentional:

| File | Type | Size |
|---|---|---:|
| `matchlatch-email-logo.png` | PNG | 3.8 KB |
| `docs/qa/v12-20261013/matchlatch-390px-studio-20261013.jpg` | JPEG | ~68–78 KB |
| `docs/qa/v12-20261013/matchlatch-430px-studio-20261013.jpg` | JPEG | ~68–78 KB |
| `docs/qa/wo-ml-012/matchlatch-awin-430px-20261013.jpg` | JPEG | ~68–78 KB |

Largest tracked files are text: `public/vendor/supabase.umd.js` (~220 KB), `public/style-profile-client.js`
(~196 KB), `public/library.js` (~152 KB), `library.js` (~116 KB). No dumps, archives, SQLite
databases or database blobs are tracked.

### 4.2 Dependency surface

`package.json`:

```json
{
  "name": "matchlatch-v12-beta",
  "version": "1.2.0-beta.0",
  "private": true,
  "engines": { "node": ">=20.0.0" },
  "dependencies": { "@supabase/supabase-js": "2.119.2" }
}
```

No `build`, `lint`, `test` or `start` scripts exist. There is no TypeScript, bundler or
transpilation step. The browser runtime for Supabase is the pinned
`public/vendor/supabase.umd.js`. `node_modules/` was already present and git-ignored for
these runs; no network install was performed by this task.

---

## 5. Baseline validation (re-run, not reused)

All commands were run from the repository root on Node v26.13.1 during this authoring session.

| Check | Command | Result | Evidence |
|---|---|---|---|
| Regression suite | `node --test scripts/test-*.mjs` | **503 tests / 501 pass / 0 fail / 0 cancelled / 2 skipped / 0 todo**, exit 0, 3.02 s | LOCAL_VERIFIED |
| Static audit | `node scripts/audit.mjs` | **PASS** — "MATCHLATCH static audit passed.", exit 0 | LOCAL_VERIFIED |
| Commerce policy | `node scripts/check-commerce-policy.mjs` | **PASS** — policy 2.0.0, digest `29dae4d8d16bd0da152e6fe240ba6ddbbf82986825f442078416cf09a056e339`, exit 0 | LOCAL_VERIFIED |
| API ESM + audit + policy | `bash scripts/quick-verify.sh` | **PASS** — 12/12 `api/*.mjs` modules import; "ALL CHECKS PASSED" | LOCAL_VERIFIED |
| SQL integration (PGlite) | — | **SKIPPED (2 suites)** — `MATCHLATCH_PGLITE_MODULE` unset. Not passing evidence. | disclosed |
| TypeScript / lint / build | — | **NOT APPLICABLE** — no tooling or scripts exist | OBSERVED |
| Browser / Preview / device | — | **NOT RUN** — no browser session, no deployment inspected | NOT VERIFIED |

The same counts were recorded at mission baseline in `V12_CLEANUP_MANIFEST.md` §Phase A and in
`V12_FINAL_VERIFICATION_REPORT.md` §3. They are reproduced here from a fresh run, not copied.

The 2 skips are the environment-gated PGlite SQL suites. CI (`.github/workflows/v12-quality.yml`)
installs `@electric-sql/pglite@0.5.9` and sets `MATCHLATCH_PGLITE_MODULE`, so those suites are
expected to execute there; that expectation was **not** verified in this runtime.

---

## 6. Baseline configuration posture (observed only)

| Artifact | Observed |
|---|---|
| `vercel.json` | `outputDirectory: "public"`; global `X-Robots-Tag: noindex, nofollow`; HSTS, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, restrictive `Permissions-Policy` and CSP limited to `'self'` plus the **Preview** Supabase host; rewrite `/api/feedback` → `/api/admin-summary?action=feedback` |
| `robots.txt` | `User-agent: *` / `Disallow: /` plus a "protected evaluation build" comment |
| `sitemap.xml` | Empty `<urlset>`; no `<loc>` |
| `.gitignore` | Ignores `.env`, `.env.*` with `!.env.example`; key/cert material; Supabase CLI state; `.vercel/`; `node_modules/`, `dist/`, `coverage/`; logs/OS noise; local SQL/archive artifacts; browser-automation output; editor workspace files |
| `.vercelignore` | Excludes `.git/`, `.env*`, `supabase/`, `sql/`, `docs/`, `*.md`, most test/policy scripts, `node_modules/`; keeps `policies/commerce-policy.json` |
| `.env.example` | Placeholder-only inventory, grouped by exposure class; **60 consumed `env.<NAME>` variables documented, 60/60 coverage** (one `activeEnv`-read flag, `MATCHLATCH_CHECKOUT_V2_ENABLED`, is undocumented — S4) |
| Workflows | `v12-quality.yml` runs on a named branch allowlist that does **not** include `cleanup/v12-final`; `awin-preview-refresh.yml` is `workflow_dispatch`-only and branch-pinned (frozen workstream) |

Full detail belongs to `V12_SECURITY_AND_SANITIZATION_AUDIT.md`,
`V12_WORKSPACE_AND_ENVIRONMENT_AUDIT.md` and `V12_EVENT_AND_OPERATIONAL_AUDIT.md`.

---

## 7. Baseline findings carried into the remaining reports

| ID | Severity | Finding | Owner report |
|---|---|---|---|
| B0 | informational | Mission base is `3d53aba`/345 files; local `main` is `d6d0f5e`/353 files and is **not** an ancestor of this branch (9 commits ahead, including Gate 7/8 behaviour) | this report, D1, B1 |
| R1 | P1 | Tests/audit read root frontend; Vercel serves `public/`; resolved by process via `scripts/sync-public.sh`, not wired to CI/deploy | verification report |
| R2 | P1 | Awin Preview workflow uses Preview credentials against the Production project ref | security audit |
| R3 | P2 | PGlite SQL suites skip without `MATCHLATCH_PGLITE_MODULE` | this report, readiness |
| R4 | P2 | Production publishable key hardcoded as fallback in `api/auth-config.mjs` / `lib/customer-target-selector.mjs` | security audit |
| S4/S5 | P3 | One `activeEnv`-read flag undocumented; dynamic Preview retailer credential prefix undocumented | security audit |
| W1 | P1 (INFERENCE) | Static CSP `connect-src` allows only the **Preview** Supabase host; the Production project host is absent | workspace audit |
| R5–R7 | P3 | `.vercelignore` no-ops, fixture project ref, duplicate-file edit hazard | manifest / verification report |

---

## 8. What this baseline does not establish

- No claim about Production health, deployment SHA, uptime, traffic or rollback state.
- No claim that the committed `public/` bytes equal the root sources (R1).
- No claim that SQL, RLS, storage policy or cross-account isolation works (R3; no DB contacted).
- No browser, Preview, staging, external-provider or physical-device verification.
- No claim that issue #7, open PRs or release holds were re-read (`gh` unavailable; BLOCKED).
- No byte-level inspection of the 4 binary files beyond MIME identification.

Classification of the branch is recorded separately in `V12_PREVIEW_BETA_READINESS.md`.

---

## 9. Immutable checkpoint statement

This report was authored at HEAD `d0d259e` with a clean working tree, then committed with the
other five deliverable reports. The delivery commit hash is recorded by the coordinator in the
PR/hub; it is intentionally not asserted here. No ref was moved, no deployment was created and
no external system was contacted while producing this record.
