# V1.2 Final Cleanup — Manifest and Findings

Mission: **ML-V12-FINAL-CLEANUP** (Phases A–C)
Branch: `cleanup/v12-final`
Base: `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (= `origin/main`, "Reconcile regression suite with RC1/Prop-P0 hardened contracts")
Worktree: `/Users/at914/orca/workspaces/matchlatch-repo/ondine`
Recorded: 2026-12-06T13:04Z, Node v26.13.1, macOS (darwin), git worktree of `atravis817/matchlatch`

> Phases D–F (remediation, verification and the release-readiness classification) are recorded in
> `V12_FINAL_VERIFICATION_REPORT.md`. This manifest remains the Phases A–C record and is not
> rewritten by the later phases.

Merge to `main`, deployment, Production/Preview ref movement, and scheduler or
credential changes are **out of scope for this branch** and were not performed.

---

## Phase A — Baseline

| Item | Evidence |
|---|---|
| Repository | `https://github.com/atravis817/matchlatch.git`, worktree rooted at the path above |
| Branch at start | `ondine` (local, no upstream), HEAD `3d53aba` |
| Current `main` | no local `main`; `origin/main` = `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` |
| Working tree | clean — 0 staged, 0 unstaged, 0 untracked |
| Ignored present | `node_modules/` only |
| Tracked files | 345 |
| Other worktrees | `track-b/v1.2-beta-prep-nov27` (`/Users/at914/Downloads/MATCHLATCH/matchlatch-repo`), `gate7-paid-ai-accounting-clearance`, `fix/password-reset-page`, 3 prunable temp worktrees |
| Stashes | none |
| Branch created | `cleanup/v12-final` from `3d53aba` |

Open PRs, issues and release holds: **NOT RE-READ IN THIS RUN (BLOCKED)**. `gh` is
not installed (`gh: command not found`) and no GitHub credential was used, so
issue #7, the open-PR list and release holds were not independently re-verified.
The root `HANDOFF.md` carried into this branch is a preserved 2026-10-18 archive
record and was **not** treated as current state. Nothing here is evidence about
any PR's mergeability.

### Baseline validation (before any change)

| Command | Result |
|---|---|
| `node --test scripts/test-*.mjs` | 503 tests, **501 pass, 0 fail, 2 skipped, 0 cancelled**, 4.5 s |
| `node scripts/audit.mjs` | PASS — "MATCHLATCH static audit passed." |
| `node scripts/check-commerce-policy.mjs` | PASS — policy 2.0.0, digest `29dae4d8…a056e339` |
| `bash scripts/quick-verify.sh` | PASS — 12/12 `api/*.mjs` ESM imports, audit, policy |
| SQL (PGlite) suites | 2 skipped: `MATCHLATCH_PGLITE_MODULE` not set in this runtime. Do not read these as passing. |

Raw logs: `baseline-tests.log`, `baseline-audit.log`, `baseline-quickverify.log` (kept
outside the repo in the session scratch directory, not committed).

### Preview / Beta infrastructure as observed (configuration only)

- `vercel.json`: `outputDirectory: "public"`; global `X-Robots-Tag: noindex, nofollow`;
  CSP allows only `'self'` plus the Preview Supabase host `pgqkucqoscjgxabfgwtr.supabase.co`.
- `robots.txt`: `Disallow: /` (protected evaluation build); `sitemap.xml` contains no `<loc>`.
- `.github/workflows/v12-quality.yml`: quality gate on named branches only; it does not
  include `cleanup/v12-final`, so this branch triggers no CI.
- `.github/workflows/awin-preview-refresh.yml`: `workflow_dispatch` only, pinned to
  `design/v1.2-studio-first-100926`, `environment: matchlatch-preview`.
- No Preview or Production deployment was created, inspected or promoted in this run.

---

## Phase B — Security and secret hygiene

### B1. Hardcoded secrets in tracked files

Scanned all 345 tracked files (plus the tracked vendor bundle) for:
Stripe `sk_live_`/`sk_test_`/`rk_live_`, AWS `AKIA…`, GitHub `ghp_`/`github_pat_`,
Google `AIza…`, Slack `xox[baprs]-`, PEM private keys, 3-part JWTs (`eyJ…`),
`schema:value` style `api_key`/`token`/`secret` assignments of 32+ chars.

**Result: none found.** No credential, private key or JWT is committed.

### B2. `.env.example` and sample files

- Before this branch there was **no** `.env.example`; `.gitignore` already re-allowed it
  (`!.env.example`) but the file had never been created, so the documented setup path
  pointed at nothing.
- `ucp-agent.json`, `policies/commerce-policy.json`, `package.json`, `vercel.json`,
  `admin.html`, `preview-qa.html`: no secrets, only public spec URLs, policy limits and
  non-secret identifiers.
- **Added** `.env.example` — placeholders only, grouped by exposure class
  (browser-safe / server-only / Preview-isolated / flags / local test runtime), with
  explicit "never commit real values" and Preview≠Production warnings.

### B3. Server-only secrets in client bundles

- No root browser script or `public/*.js` (vendor excluded) references `process.env`,
  `SUPABASE_SERVICE_ROLE_KEY`, `sb_secret_`, `OPENAI_API_KEY` or `AWIN_API_TOKEN`.
- `api/auth-config.mjs` is the only config endpoint, and it rejects any key that is not
  a canonical `sb_publishable_*` value (or an `anon`-role legacy JWT), so a
  service-role/`sb_secret_*` value cannot be served to the browser.
- The committed `sb_publishable_*` constant in `api/auth-config.mjs` is a **public
  browser key by design**, not a secret. It is still a hardcoded Production default and
  should eventually move to configuration only (see risk R4).

### B4. Preview vs Production credential separation

Verified in `lib/customer-target-selector.mjs` (read-only):

- Non-Production binding is pinned by **SHA-256 digests only** (`publishableKeySha256`,
  `serviceKeySha256`) for project `pgqkucqoscjgxabfgwtr`; zero raw keys in the binding.
- `FORBIDDEN_NONPRODUCTION_PROJECT_REFS` = `odxqxymwlwnbqginqems` (Production) and
  `lqxeizvrdxuhzvipmlkl` (Shopify Preview) — a Preview caller cannot bind to either.
- Cross-key collision guards reject: public key equal to the Production fallback key,
  public key equal to a service key, service key equal to a publishable key, and any
  collision with `MATCHLATCH_SHOPIFY_PREVIEW_SERVICE_KEY`.
- Legacy `SUPABASE_ANON_KEY` and `MATCHLATCH_SUPABASE_SERVICE_ROLE_KEY` are rejected in
  the non-Production customer path, and a raw (unreviewed) binding is refused while
  running on Vercel.
- The production branch of `api/auth-config.mjs` is unchanged and exposes only the
  public browser key.

**One inconsistency recorded, intentionally not changed:** `.github/workflows/awin-preview-refresh.yml`
runs with `VERCEL_ENV: preview` and the Preview service secret, but sets
`MATCHLATCH_SUPABASE_URL` to the **Production** project ref (`odxqxymwlwnbqginqems`).
It is `workflow_dispatch`-only, branch-pinned and the Awin workstream is frozen, so it
was documented (R2) rather than edited.

---

## Phase C — Safe cleanup

### C1. What was changed

| File | Change | Reason |
|---|---|---|
| `.env.example` | added | Missing documented configuration contract (B2) |
| `.gitignore` | added local-artifact block: `.pglite/`, `*.sqlite`, `*.sqlite3`, `*.db`, `*.dump`, `*.tgz`, `*.tar`, `*.tar.gz`, `*.zip`, `tmp/`, `.cache/`, `test-results/`, `playwright-report/`, `*.code-workspace` | Generated/local files had no ignore rule; verified none of these patterns matches a tracked file |
| `V12_CLEANUP_MANIFEST.md` | added | This record |
| `HANDOFF.md` | rewritten for this session; prior content archived byte-identically | Standing protocol requires a current handoff and archiving of the replaced one |

### C2. Files deliberately NOT removed

No tracked file was verifiably disposable, so **none was deleted**. Each candidate
class and its disposition:

| Candidate | Count / examples | Disposition | Why |
|---|---|---|---|
| Root static mirror duplicated in `public/` | 56 files (24 divergent) | **Kept — DECISION_REQUIRED (R1)** | Root copies are the test/audit source of truth; `public/` is what Vercel serves. Deleting either side silently breaks either the tests or the deployed site |
| QA evidence screenshots | `docs/qa/**/*.jpg` (3 files, 68–78 KB) | Kept | Evidence for acceptance records; excluded from deployment by `.vercelignore` (`docs/`) |
| Dev-only harness pages | `preview-qa.html/.css/.js`, `preview-responsive.html`, `prototypes/v1.2-studio-first.html`, `studio-discovery-demo.*` | Kept | Referenced by integration-readiness, UX-spec and catalog-safety documents; removing them would break documented review procedures |
| Helper scripts | `scripts/quick-verify.sh`, `scripts/*-fixture.mjs`, `scripts/refresh-preview.mjs`, Awin/Shopify scripts | Kept | All are wired to workflows or imported by tests; Awin scripts are frozen property |
| SQL migrations | `supabase/*.sql` (18), `sql/matchlatch-private-profiles.sql` | Kept | Schema state is a release-gated artifact, not disposable clutter |
| Vendored dependency | `public/vendor/supabase.umd.js` (221 KB) | Kept | Intentionally pinned, no build step exists to regenerate it |
| `.vercelignore` phantom entries | `scripts/customer-target-test-helpers.mjs`, `scripts/checkout-v2-fixtures.mjs` | **Left unchanged** | Both files are absent and never existed in git history, so the entries are no-ops. Removing them would be a deployment-config edit with no benefit; recorded as R5 instead |
| Dead `lib/` or `api/` modules | 0 found | n/a | Every module is imported by a route, test or script |

Nothing was removed from `node_modules` or any other ignored path; no `git clean`,
`git reset`, `git stash` or worktree removal was performed.

### C3. Binaries and oversized tracked files

Only 4 binary files are tracked, all intentional: `matchlatch-email-logo.png` (3.8 KB),
`docs/qa/v12-20261013/*.jpg` (2), `docs/qa/wo-ml-012/*.jpg`. No dumps, archives,
SQLite files or vendor blobs beyond the pinned Supabase UMD bundle (221 KB).

### C4. `.gitignore` audit

Already correct: `.env`, `.env.*` with `!.env.example`, `.vercel/`, `node_modules/`,
`dist/`, `coverage/`, `*.log`, `.DS_Store`, `Thumbs.db`, `*.swp`, `*.swo`, `.vscode/`,
`.idea/`, `*.tmp`. Gaps closed in C1. No ignore rule hides tracked content
(`git status` stayed clean after the edit except for the intended new/modified files).

---

## Primary finding (R1) — the tested tree is not the deployed tree

`vercel.json` sets `outputDirectory: "public"`, so the deployed application is
`public/`. The regression suite and `scripts/audit.mjs`, however, read the **root**
copies (`../index.html`, `../app-shell.js`, `../library.js`, `../catalog-experience.js`,
`../robots.txt`, `../sitemap.xml`). The two trees have diverged materially:

| File | root bytes | `public/` bytes | changed lines |
|---|---:|---:|---:|
| `style-profile-client.js` | 78,008 | 197,920 | 2,632 |
| `feel-you.js` | 47,427 | 96,452 | 978 |
| `account-experience.js` | 15,254 | 59,431 | 933 |
| `library.js` | 117,927 | 153,597 | 906 |
| `preference-definitions.js` | 51,718 | 77,112 | 712 |
| `cloud-sync.js` | 74,297 | 98,431 | 546 |
| `unlock-your-style.js` | 40,981 | 64,063 | 508 |
| `index.html` | 85,813 | 56,310 | 489 |
| `catalog-experience.js` | 24,941 | 39,222 | 167 |
| `about.html` | 9,820 | 7,039 | 61 |
| `checkout-experience.js` | 13,536 | 16,848 | 39 |
| `app-shell.css` / `app-shell.js` | 30,004 / 60,243 | 32,377 / 63,785 | 24 / 81 |
| `admin-dashboard.js`, `admin-export.mjs`, `studio-flow.js`, `studio-discovery-demo.html` | — | — | 14 / 2 / 13 / 2 |
| 32 further files | — | — | 0 (byte-identical) |

`git log` shows root `library.js` last changed 2026-10-28 (`e90dcdf`) while
`public/library.js` was last changed 2026-11-27 (`84df52d`), and there is no build
script that generates one from the other. Consequence: a green
`node --test scripts/test-*.mjs` currently proves the behaviour of the **older** root
sources, not of the files Vercel serves, and edits made to `public/` are not covered by
any test. This is why no file from either side was deleted here.

**Decision needed:** designate one canonical frontend tree (and regenerate/copy the
other, or repoint the deploy `outputDirectory` and the tests together) before any
further frontend work. Doing it inside a cleanup branch would itself be an unreviewed
application change.

---

## Risk register

| ID | Severity | Risk | Evidence | Mitigation / next |
|---|---|---|---|---|
| R1 | **P1** | Tests and audit validate root sources; Vercel serves divergent `public/` | C4 table, `vercel.json`, `scripts/test-*.mjs`, `scripts/audit.mjs` | Decision + single reconciliation change; not a cleanup deletion |
| R2 | P1 | Preview-labelled Awin workflow targets the Production project URL | `.github/workflows/awin-preview-refresh.yml:23` | Frozen workstream — document, do not edit; resolve with the Awin owner before any resume |
| R3 | P2 | `node --test` shows 2 skipped SQL suites without `MATCHLATCH_PGLITE_MODULE`; a "0 fail" run can be misread as full coverage | baseline run counts | Always report skips; wire the pinned PGlite module in CI as already documented |
| R4 | P2 | Production publishable key hardcoded as a fallback default in `api/auth-config.mjs` and `lib/customer-target-selector.mjs` | source read | Publishable keys are browser-safe, but the default hides missing configuration; move to required env in a reviewed frontend/API change |
| R5 | P3 | `.vercelignore` lists two files that never existed | `.vercelignore` | No-op today; tidy in a deployment-config change |
| R6 | P3 | A real Supabase project ref (`lqxeizvrdxuhzvipmlkl`) appears in a test fixture | `scripts/test-studio-user-ai.mjs:30` | Not a secret (project refs are not credentials); replace with a fixture ref when the file is next touched |
| R7 | P3 | 24 duplicated site files invite edits to the wrong copy | C4 table | Same remediation as R1 |

## Post-cleanup validation

| Command | Result |
|---|---|
| `node --test scripts/test-*.mjs` | 503 tests, **501 pass, 0 fail, 2 skipped** — identical to baseline |
| `node scripts/audit.mjs` | PASS |
| `node scripts/check-commerce-policy.mjs` | PASS (digest unchanged) |
| `bash scripts/quick-verify.sh` | PASS — 12/12 API modules import |
| `node --check` on changed/added JS | not applicable — only `.md`, `.example` and `.gitignore` content changed |

No application source file was modified by this branch, so the identical counts are the
expected outcome, not a substitute for browser or Preview verification.

## Explicitly not done

No merge to `main`. No push, PR, deployment, Preview/Production ref movement, CI
trigger, database migration, scheduler activation, credential or environment-variable
change, import, publication, purchase or external message.
