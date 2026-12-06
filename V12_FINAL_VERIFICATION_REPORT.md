# V1.2 Final Verification Report

Mission: **ML-V12-FINAL-CLEANUP**, Phases D–F (Phases A–C are recorded in `V12_CLEANUP_MANIFEST.md`)
Branch: `cleanup/v12-final`
Pre-report HEAD: `4dd43f6037b2adc70560d68883cdecb6b6d615dd` ("docs(handoff): archive prior handoff and record ML-V12-FINAL-CLEANUP checkpoint")
Base: `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (= `origin/main`)
Worktree: `/Users/at914/orca/workspaces/matchlatch-repo/ondine`
Environment: macOS (darwin), Node v26.13.1, git worktree of `atravis817/matchlatch`
Recorded: 2026-12-06T13:30Z
Evidence classes per `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`.

This report and the accompanying changes are committed on `cleanup/v12-final` as the commit
immediately after the pre-report HEAD above. A commit cannot contain its own hash; the delivery
SHA is recorded by the coordinator in the PR/hub, not invented here.

Merge to `main`, push, PR creation, deployment, Preview/Production promotion, CI triggering,
database migration, scheduler activation and credential changes were **not** performed and
remain frozen pending explicit Founder approval.

---

## 1. Changes made in Phases D–F

| File | Change | Scope |
|---|---|---|
| `.env.example` | Modified | Documented 13 environment variables the code reads but the file omitted (`OPENAI_API_KEY`, `MATCHLATCH_ALLOW_OPENAI_KEY_FALLBACK`, `RESEND_API_KEY`, `MATCHLATCH_FEEDBACK_RESEND_KEY`, `MATCHLATCH_FEEDBACK_FROM_EMAIL`, `MATCHLATCH_CHECKOUT_VARIANTS`, `MATCHLATCH_CHECKOUT_PERMISSION_EVIDENCE`, `MATCHLATCH_CHECKOUT_STATE_SECRET`, `MATCHLATCH_GLOBAL_CATALOG_PROFILE_URL`, `MATCHLATCH_GLOBAL_CATALOG_DISPLAY_EVIDENCE`, `MATCHLATCH_UNIFIED_DISCOVERY_ENABLED`, `MATCHLATCH_SHOPIFY_ACCEPTANCE_ENABLED`, `MATCHLATCH_SHOPIFY_ACCEPTANCE_APPROVAL`) plus the platform-provided `VERCEL_URL`, `VERCEL_GIT_COMMIT_REF`, `VERCEL_GIT_COMMIT_SHA`. Placeholders and comments only — no values. |
| `.gitignore` | Modified | Added `*.pem`, `*.key`, `*.p12`, `*.pfx` (key/certificate material) and `supabase/.temp/`, `supabase/.branches/` (Supabase CLI local state). |
| `README.md` | Modified | Three confirmed documentation defects corrected: (a) the AI setup named `OPENAI_API_KEY`, which `api/analyze.mjs` never reads — the route requires `MATCHLATCH_PREVIEW_OPENAI_API_KEY`, with `OPENAI_API_KEY` reachable only through `MATCHLATCH_ALLOW_OPENAI_KEY_FALLBACK=true`; (b) `OPENAI_MODEL` was described as freely overridable although the route rejects any value other than `gpt-5.4-mini` with `AI_MODEL_NOT_APPROVED`; (c) the Supabase setup named only the legacy `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY`, while the canonical variables are `MATCHLATCH_SUPABASE_URL` / `MATCHLATCH_SUPABASE_PUBLISHABLE_KEY`. Also repaired a spliced POC-06 paragraph that contained sentence fragments and unsupported claims. |
| `V12_FINAL_VERIFICATION_REPORT.md` | Added | This report. |
| `HANDOFF.md` | Modified | Session close updated for Phases D–F under all protocol sections 0–20. |

No application `.js`/`.mjs`/`.css`/`.html`, API route, SQL, workflow, `vercel.json`, package or
deployment-config file was modified. No frontend file was deleted.

### Deliberate non-changes

- **No frontend files removed.** R1 (duplicated root/`public/` trees) is a pending Founder
  decision, so both copies remain byte-for-byte untouched.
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
| R1 | **P1** | Regression suite and `scripts/audit.mjs` read root frontend copies; Vercel serves the divergent `public/` tree | **OPEN — DECISION_REQUIRED (Founder)** |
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

`scripts/audit.mjs` resolves its root as the repository root (`path.resolve(dirname(import.meta.url), "..")`)
and reads `index.html`, `library.js` and the other root copies; `vercel.json` sets
`"outputDirectory": "public"`. The divergence is unchanged by this branch and remains the single
blocking technical decision.

---

## 3. Tests executed and results

All commands run from the repository root in this worktree on Node v26.13.1. Logs were kept in
the session scratch directory and are not committed.

| Check | Command | Result | Evidence |
|---|---|---|---|
| Full regression suite (pre-remediation) | `node --test scripts/test-*.mjs` | **503 tests / 501 pass / 0 fail / 0 cancelled / 2 skipped**, exit 0, 3.2 s | LOCAL_VERIFIED |
| Full regression suite (post-remediation) | `node --test scripts/test-*.mjs` | **503 / 501 pass / 0 fail / 2 skipped**, exit 0 | LOCAL_VERIFIED |
| Static audit (pre) | `node scripts/audit.mjs` | **PASS** — "MATCHLATCH static audit passed." | LOCAL_VERIFIED |
| Static audit (post) | `node scripts/audit.mjs` | **PASS** | LOCAL_VERIFIED |
| Commerce policy | `node scripts/check-commerce-policy.mjs` | **PASS** — policy 2.0.0, digest `29dae4d8d16bd0da152e6fe240ba6ddbbf82986825f442078416cf09a056e339` | LOCAL_VERIFIED |
| API ESM imports + audit + policy | `bash scripts/quick-verify.sh` | **PASS** — 12/12 `api/*.mjs` modules import (`admin-summary`, `analyze`, `auth-config`, `catalog-refresh`, `catalog`, `commerce`, `delivery-intelligence`, `discover`, `public-catalog`, `savings`, `shop`, `style`) | LOCAL_VERIFIED |
| SQL integration (PGlite) | — | **SKIPPED (2 suites)** — `MATCHLATCH_PGLITE_MODULE` is not set in this runtime. These are not passing evidence. | disclosed, not concealed |
| TypeScript / lint | — | **NOT APPLICABLE** — no such tooling or scripts in `package.json` | OBSERVED |
| Browser / lab / Preview / physical device | — | **NOT RUN** — no deployment access, no browser session; branch was not pushed | NOT VERIFIED |

The 2 skips are the environment-gated PGlite SQL suites. The passing count therefore covers 501
local unit/integration-style assertions against the **root** sources, not the served `public/`
tree (see R1).

---

## 4. Build status

- **No build step exists.** `package.json` declares no `build`/`lint`/`test` scripts; the app is a
  static site served from `public/` with `api/*.mjs` serverless functions. `vercel.json` sets
  `"outputDirectory": "public"` and applies `X-Robots-Tag: noindex, nofollow`, HSTS, nosniff,
  frame-deny, no-referrer, a restrictive `Permissions-Policy` and a CSP limited to `'self'` plus
  `https://pgqkucqoscjgxabfgwtr.supabase.co`.
- **Verdict: no build to fail.** The readiness signal is the audit/policy/import suite above,
  which is green. This is build readiness only; it is not runtime or browser verification.
- The only tracked dependency is `@supabase/supabase-js@2.119.2`; the browser runtime is the
  pinned `public/vendor/supabase.umd.js`. No install or network fetch was required for these runs
  (`node_modules/` was already present and is git-ignored).

---

## 5. Remaining blockers

1. **P1 R1 — canonical frontend tree (DECISION_REQUIRED, Founder).** Tests/audit validate root
   copies; Vercel serves `public/`. No frontend file was removed or repointed. Required before any
   further frontend work or any claim that the test suite certifies the deployed UI. Definition of
   done: one recorded Founder decision plus a single scoped reconciliation change with its own
   tests.
2. **R2 — Awin Preview workflow targets the Production project URL.** Frozen workstream; documented
   only. Requires the Awin owner before any resume.
3. **R3 — PGlite SQL suites skipped.** No `MATCHLATCH_PGLITE_MODULE` in this runtime; SQL behavior is
   unverified here.
4. **GitHub coordination hub #7 not read.** `gh` is not installed and no GitHub credential was
   used, so issue #7's current body/comments and the open-PR list were **BLOCKED**, not checked.
   No branch was pushed and no PR was created.
5. **No Preview, staging, browser or physical-device verification.** No deployment was created,
   inspected or promoted; the branch remains local.
6. **R4–R7** remain open as documented (publishable-key fallback, `.vercelignore` no-ops, fixture
   project ref, duplicate-file edit hazard).

---

## 6. Final readiness classification

**READY FOR CONTROLLED PREVIEW**

Scope and conditions of that classification:

- **What it means:** `cleanup/v12-final` is a documentation/configuration-only cleanup. It changes
  no application behavior, removes no frontend file, and passes the full local suite
  (501/501 non-skipped tests), the static audit, the commerce-policy digest check and all 12 API
  ESM imports. It is safe to present for a controlled, **noindex**, non-public Preview evaluation
  and for Founder review.
- **What it does not mean:** it is **not** evidence that the deployed `public/` frontend is
  correct (R1), not evidence of SQL/RLS behavior (R3), not browser- or device-verified, and not
  approval to push, merge, deploy or index anything.
- **Not ready for controlled beta or Production** until R1 is decided and reconciled, the two
  PGlite suites run in an environment with the pinned module, and the product passes a real
  browser/Preview acceptance pass. `X-Robots-Tag: noindex, nofollow` and `robots.txt: Disallow: /`
  must remain in force until an explicit release decision says otherwise.

---

## 7. Explicitly not done

No merge to `main`; no push, PR, deployment, Preview/Production ref movement, CI trigger,
database query or migration, scheduler activation, environment-variable or credential change,
import, publication, purchase, or external message. No file was deleted. No `git reset`,
`git clean`, `git stash` or force operation was used.
