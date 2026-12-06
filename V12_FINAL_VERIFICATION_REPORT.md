# V1.2 Final Verification Report

Mission: **ML-V12-FINAL-CLEANUP**, Phases D–G (Phases A–C are recorded in `V12_CLEANUP_MANIFEST.md`)
Branch: `cleanup/v12-final`
Pre-report HEAD: `d435665616a09e65b107612b99590288fc9811dc` ("Add sync script and resolve P1 R1 canonical tree")
Base: `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (= `origin/main`)
Worktree: `/Users/at914/orca/workspaces/matchlatch-repo/ondine`
Environment: macOS (darwin), Node v26.13.1, git worktree of `atravis817/matchlatch`
Recorded: 2026-12-06T13:58Z (Phase G re-verification)
Evidence classes per `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`.

This report and the accompanying changes are committed on `cleanup/v12-final` as the commit
immediately after the pre-report HEAD above. A commit cannot contain its own hash; the delivery
SHA is recorded by the coordinator in the PR/hub, not invented here.

Phase G (this update) pushed `cleanup/v12-final` to `origin` on the coordinator's explicit
instruction. Merge to `main`, PR creation, deliberate deployment, Preview/Production promotion,
CI triggering, database migration, scheduler activation and credential changes were **not**
performed and remain frozen pending explicit Founder approval. If Git integration creates a
Preview build from the pushed branch, that is an automatic hosting result, not a deliberate
deployment or runtime verification.

---

## 1. Changes made in Phases D–F

| File | Change | Scope |
|---|---|---|
| `.env.example` | Modified | Documented 13 environment variables the code reads but the file omitted (`OPENAI_API_KEY`, `MATCHLATCH_ALLOW_OPENAI_KEY_FALLBACK`, `RESEND_API_KEY`, `MATCHLATCH_FEEDBACK_RESEND_KEY`, `MATCHLATCH_FEEDBACK_FROM_EMAIL`, `MATCHLATCH_CHECKOUT_VARIANTS`, `MATCHLATCH_CHECKOUT_PERMISSION_EVIDENCE`, `MATCHLATCH_CHECKOUT_STATE_SECRET`, `MATCHLATCH_GLOBAL_CATALOG_PROFILE_URL`, `MATCHLATCH_GLOBAL_CATALOG_DISPLAY_EVIDENCE`, `MATCHLATCH_UNIFIED_DISCOVERY_ENABLED`, `MATCHLATCH_SHOPIFY_ACCEPTANCE_ENABLED`, `MATCHLATCH_SHOPIFY_ACCEPTANCE_APPROVAL`) plus the platform-provided `VERCEL_URL`, `VERCEL_GIT_COMMIT_REF`, `VERCEL_GIT_COMMIT_SHA`. Placeholders and comments only — no values. |
| `.gitignore` | Modified | Added `*.pem`, `*.key`, `*.p12`, `*.pfx` (key/certificate material) and `supabase/.temp/`, `supabase/.branches/` (Supabase CLI local state). |
| `README.md` | Modified | Three confirmed documentation defects corrected: (a) the AI setup named `OPENAI_API_KEY`, which `api/analyze.mjs` never reads — the route requires `MATCHLATCH_PREVIEW_OPENAI_API_KEY`, with `OPENAI_API_KEY` reachable only through `MATCHLATCH_ALLOW_OPENAI_KEY_FALLBACK=true`; (b) `OPENAI_MODEL` was described as freely overridable although the route rejects any value other than `gpt-5.4-mini` with `AI_MODEL_NOT_APPROVED`; (c) the Supabase setup named only the legacy `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY`, while the canonical variables are `MATCHLATCH_SUPABASE_URL` / `MATCHLATCH_SUPABASE_PUBLISHABLE_KEY`. Also repaired a spliced POC-06 paragraph that contained sentence fragments and unsupported claims. |
| `V12_FINAL_VERIFICATION_REPORT.md` | Added / updated | This report. Phase G re-verification and R1 resolution recorded. |
| `HANDOFF.md` | Modified | Session close updated for Phases D–G under all protocol sections 0–20. |
| `scripts/sync-public.sh` | Added (Phase G, `d435665`) | Manual pre-deploy sync: root frontend files are the source of truth, `public/` is the Vercel deploy target; copies only when bytes differ, skips symlinks, fails on error (`set -euo pipefail`). Resolves P1 R1 as a process decision (root canonical). |

No application `.js`/`.mjs`/`.css`/`.html`, API route, SQL, workflow, `vercel.json`, package or
deployment-config file was modified. No frontend file was deleted.

### Deliberate non-changes

- **No frontend file removed or committed as changed.** R1 is resolved by process: root is
  canonical and `scripts/sync-public.sh` must run before every deploy. The script was executed
  during Phase G verification (8 files would sync, second run 0 = idempotent) and its output was
  then restored with `git checkout -- public` plus removal of the 4 files it had created, so this
  branch still commits no frontend byte. The deployed tree therefore remains divergent in Git
  until the deploy operator runs the script; see §2 R1 and §5.
- **`api/auth-config.mjs` / `lib/customer-target-selector.mjs` fallback keys left in place**
  (R4). The values are browser-safe publishable keys, and removing them is an application change
  outside cleanup scope.
- **`.vercelignore` phantom entries left in place** (R5). Removing them would edit deployment
  configuration for a no-op.
- **`scripts/test-studio-user-ai.mjs` fixture project ref left in place** (R6). It is not a
  credential, and the file is a test fixture.
- **`.github/workflows/awin-preview-refresh.yml` left unchanged** (R2). The Awin workstream is
  frozen; the Production-URL-in-Preview defect is documented, not edited.
- **`AGENTS.md` left unchanged.** It was re-read and is consistent with the branch: it names the
  same validation commands, the same PGlite skip rule, the same P0/P1 priorities and the same
  release-approval boundary that this session respected.

---

## 2. Security findings and severity

### Confirmed and fixed in this phase

| Finding | Severity | Status |
|---|---|---|
| `.env.example` omitted 13 consumed variables, so an operator following it could not know the real credential surface (e.g. it did not mention the fallback OpenAI flag or the checkout/state and Resend secrets) | P2 (documentation / operational safety) | **FIXED** — names and exposure class added, placeholders only, deny-by-default flags preserved |
| `.gitignore` had no rule for private key/certificate files (`*.pem`, `*.key`, `*.p12`, `*.pfx`) or Supabase CLI local state | P3 | **FIXED** — patterns added; verified they match zero tracked files |
| README AI setup instructed `OPENAI_API_KEY`, which the analysis route does not read | P2 (misconfiguration risk) | **FIXED** — README now matches `api/analyze.mjs` |
| README Supabase setup named only legacy env aliases | P3 | **FIXED** — canonical names first, aliases documented as accepted |
| README `OPENAI_MODEL` "override" claim contradicted the approved-model guard | P3 | **FIXED** |

### Re-verified clean

- Secret-shape scan of the modified files (Stripe, AWS, GitHub, Google, Slack, PEM headers,
  three-part JWTs, long secret assignments): **no matches**.
- `.env.example` contains only placeholders (`YOUR-PROJECT-REF`, `YOUR_PLACEHOLDER_KEY`,
  `00000000-0000-4000-8000-000000000000`, empty assignments); it commits no real value.
- `git ls-files | git check-ignore --stdin` returns nothing: no ignore rule hides tracked content.
- Consumed-variable coverage is now complete: set difference of `env.<NAME>` references found in
  `api/`, `lib/`, `scripts/` and root `.mjs` files versus names documented in `.env.example` is
  empty (60 consumed names).

### Open findings carried forward

| ID | Severity | Finding | Status |
|---|---|---|---|
| R1 | **P1** | Regression suite and `scripts/audit.mjs` read root frontend copies; Vercel serves the divergent `public/` tree | **RESOLVED (process)** — root declared canonical, `scripts/sync-public.sh` added and verified; deploy must run it |
| R2 | P1 | `awin-preview-refresh.yml` runs as Preview but points at the Production project ref | OPEN — frozen workstream |
| R3 | P2 | 2 SQL suites skip without `MATCHLATCH_PGLITE_MODULE`; "0 fail" can be misread | OPEN — skips disclosed below |
| R4 | P2 | Production publishable key hardcoded as fallback in `api/auth-config.mjs` and `lib/customer-target-selector.mjs` | OPEN — browser-safe key, masks missing config |
| R5 | P3 | `.vercelignore` lists two files that never existed | OPEN — no-op |
| R6 | P3 | Real Supabase project ref in a test fixture | OPEN — not a credential |
| R7 | P3 | Duplicate site files invite edits to the wrong copy | OPEN — same remediation as R1 |

R1 evidence re-checked this session (byte sizes, `wc -c`):

| File | root | `public/` | changed diff lines |
|---|---:|---:|---:|
| `style-profile-client.js` | 78,008 | 197,920 | 2,590 |
| `library.js` | 117,927 | 153,597 | 906 |
| `index.html` | 85,813 | 56,310 | 489 |
| `app-shell.js` | 60,243 | 63,785 | 81 |

**R1 resolution (Phase G, process decision):** root is the canonical source of truth and
`public/` is a generated deploy mirror. `scripts/sync-public.sh` (commit `d435665`) copies root
`*.html`, `*.css`, `*.svg`, `*.png`, `*.txt`, `*.xml` into `public/` only when bytes differ, skips
symlinks and aborts on error. Verification run: `Synced 8 files to public/`, exit 0; immediate
second run `Synced 0 files to public/`, exit 0 (idempotent). The 8 files were 4 modified
(`about.html`, `app-shell.css`, `index.html`, `studio-discovery-demo.html`) and 4 added
(`matchlatch-email-logo.png`, `preview-qa.css`, `preview-qa.html`, `preview-responsive.html`);
the working tree was restored to HEAD afterwards. Residual conditions: the script is **not** wired
into `vercel.json`, `package.json` or CI, so running it remains a manual pre-deploy operator step;
and until it is run at deploy time the committed `public/` tree is still divergent. Tests/audit
continue to validate the root copies, which is now correct by definition. The duplicate-file edit
hazard (R7) is reduced but not structurally eliminated.

---

## 3. Tests executed and results

All commands run from the repository root in this worktree on Node v26.13.1. Logs were kept in
the session scratch directory and are not committed.

| Check | Command | Result | Evidence |
|---|---|---|---|
| Full regression suite (Phase G, current) | `node --test scripts/test-*.mjs` | **503 tests / 501 pass / 0 fail / 0 cancelled / 2 skipped / 0 todo**, exit 0, 3.18 s | LOCAL_VERIFIED |
| Full regression suite (pre-remediation, Phase E) | same | 503 / 501 pass / 0 fail / 2 skipped | LOCAL_VERIFIED |
| Full regression suite (post-remediation, Phase E) | same | 503 / 501 pass / 0 fail / 2 skipped | LOCAL_VERIFIED |
| Static audit (Phase G) | `node scripts/audit.mjs` | **PASS** — "MATCHLATCH static audit passed.", exit 0 | LOCAL_VERIFIED |
| Commerce policy (Phase G) | `node scripts/check-commerce-policy.mjs` | **PASS** — policy 2.0.0, digest `29dae4d8d16bd0da152e6fe240ba6ddbbf82986825f442078416cf09a056e339`, exit 0 | LOCAL_VERIFIED |
| API ESM imports + audit + policy (Phase G) | `bash scripts/quick-verify.sh` | **PASS** — 12/12 `api/*.mjs` modules import (`admin-summary`, `analyze`, `auth-config`, `catalog-refresh`, `catalog`, `commerce`, `delivery-intelligence`, `discover`, `public-catalog`, `savings`, `shop`, `style`); "ALL CHECKS PASSED" | LOCAL_VERIFIED |
| Public sync script (Phase G) | `bash scripts/sync-public.sh` | **PASS** — "Synced 8 files to public/", exit 0; second run "Synced 0 files", exit 0 (idempotent); output reverted | LOCAL_VERIFIED |
| SQL integration (PGlite) | — | **SKIPPED (2 suites)** — `MATCHLATCH_PGLITE_MODULE` is not set in this runtime. These are not passing evidence. | disclosed, not concealed |
| TypeScript / lint | — | **NOT APPLICABLE** — no such tooling or scripts in `package.json` | OBSERVED |
| Browser / lab / Preview / physical device | — | **NOT RUN** — no browser session; branch pushed in Phase G but no Preview was inspected | NOT VERIFIED |

The 2 skips are the environment-gated PGlite SQL suites. The passing count therefore covers 501
local unit/integration-style assertions against the **root** sources, which are canonical under
the R1 resolution. It does not cover the currently committed `public/` bytes; those become the
tested bytes only after `scripts/sync-public.sh` runs at deploy time.

**Expected-versus-actual count:** the Phase G task expected 511 passing tests. The actual suite is
503 tests with 501 passing, identical to every earlier run on this branch. There is no test file
for `scripts/sync-public.sh` in the branch (`git log --all -- scripts/test-sync-public.mjs` is
empty), so the 10-test difference is **not** present here; it is recorded as an unmet expectation,
not silently reconciled. No test was invented or skipped to change the number.

---

## 4. Build status

- **No build step exists.** `package.json` declares no `build`/`lint`/`test` scripts; the app is a
  static site served from `public/` with `api/*.mjs` serverless functions. `vercel.json` sets
  `"outputDirectory": "public"` and applies `X-Robots-Tag: noindex, nofollow`, HSTS, nosniff,
  frame-deny, no-referrer, a restrictive `Permissions-Policy` and a CSP limited to `'self'` plus
  `https://pgqkucqoscjgxabfgwtr.supabase.co`.
- **Verdict: no build to fail.** The readiness signal is the audit/policy/import suite above,
  which is green. This is build readiness only; it is not runtime or browser verification.
- **Deploy input is now script-generated.** Vercel still serves `public/`, and no build command is
  configured to regenerate it. `scripts/sync-public.sh` is the documented pre-deploy step; until it
  is run, a deploy would publish the divergent committed `public/` tree. This is the residual
  operational condition of the R1 resolution, not a new build step.
- The only tracked dependency is `@supabase/supabase-js@2.119.2`; the browser runtime is the
  pinned `public/vendor/supabase.umd.js`. No install or network fetch was required for these runs
  (`node_modules/` was already present and is git-ignored).

---

## 5. Remaining blockers

1. **P1 R1 — canonical frontend tree: RESOLVED by process.** Root is canonical and
   `scripts/sync-public.sh` was added (`d435665`) and verified (8 files on first run, 0 on second).
   Residual conditions: the script is manual and not wired to CI/`vercel.json`; the committed
   `public/` tree stays divergent until the deploy operator runs it. Any deploy claim must state
   whether sync ran.
2. **R2 — Awin Preview workflow targets the Production project URL.** Frozen workstream; documented
   only. Requires the Awin owner before any resume.
3. **R3 — PGlite SQL suites skipped.** No `MATCHLATCH_PGLITE_MODULE` in this runtime; SQL behavior is
   unverified here.
4. **GitHub coordination hub #7 not read.** `gh` is still not installed and no GitHub credential was
   used, so issue #7's current body/comments and the open-PR list remain **BLOCKED**, not checked.
   The branch push itself used the existing Git remote credentials; no PR was created.
5. **No Preview, staging, browser or physical-device verification.** The branch is now pushed, but
   no deployment was inspected or promoted and no Preview result was claimed.
6. **R4–R7** remain open as documented (publishable-key fallback, `.vercelignore` no-ops, fixture
   project ref, duplicate-file edit hazard).

---

## 6. Final readiness classification

**READY FOR CONTROLLED PREVIEW**

Scope and conditions of that classification:

- **What it means:** `cleanup/v12-final` is a documentation/configuration/process cleanup. It
  changes no application behavior, removes no frontend file, adds the verified pre-deploy sync
  script, and passes the full local suite (501/501 non-skipped tests), the static audit, the
  commerce-policy digest check, all 12 API ESM imports and the sync-script idempotency check. It is
  safe to present for a controlled, **noindex**, non-public Preview evaluation and for Founder
  review, **provided `bash scripts/sync-public.sh` is run immediately before that deploy** and its
  resulting diff is reviewed.
- **What it does not mean:** it is **not** evidence that the currently committed `public/` frontend
  is correct until sync runs (R1 residual), not evidence of SQL/RLS behavior (R3), not browser- or
  device-verified, and not approval to merge, promote or index anything.
- **Not ready for controlled beta or Production** until the sync step is wired into the deploy
  path or reliably performed and reviewed, the two PGlite suites run in an environment with the
  pinned module, and the product passes a real browser/Preview acceptance pass.
  `X-Robots-Tag: noindex, nofollow` and `robots.txt: Disallow: /` must remain in force until an
  explicit release decision says otherwise.

---

## 7. Explicitly not done

No merge to `main`; no PR creation, deliberate deployment, Preview/Production promotion, CI
trigger, database query or migration, scheduler activation, environment-variable or credential
change, import, publication, purchase, or external message. The branch push in Phase G was the only
ref movement and was explicitly instructed. No file was deleted. No `git reset`, `git clean`,
`git stash` or force operation was used; the sync-script verification output was restored with
`git checkout -- public` plus removal of the four files the script itself had just created.
