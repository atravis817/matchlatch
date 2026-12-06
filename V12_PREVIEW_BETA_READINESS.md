# V1.2 Final Cleanup — Preview and Beta Readiness Assessment

Mission: **ML-V12-FINAL-CLEANUP**, deliverable 6 of 6
Branch: `cleanup/v12-final`
Authoring HEAD: `d0d259eedf416c0486e366f7570a2bb6bebc9299`
Base: `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (= `origin/main`)
Worktree: `/Users/at914/orca/workspaces/matchlatch-repo/ondine`
Environment: macOS (darwin), Node v26.13.1, npm 11.20.0
Recorded: 2026-12-06T14:05Z

Evidence classes follow `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`. This assessment is an
evidence review, not a release approval. No deployment, promotion, index change, database query or
external call was made.

---

## 1. Assessment standard

Three distinct gates are used; they are not interchangeable:

| Gate | Meaning | What it requires |
|---|---|---|
| **Controlled Preview** | A protected, `noindex` evaluation build shown to the Founder/reviewers | Clean static/build evidence, no committed secrets, noindex enforced, Preview-only gating, no purchase/payment path, a named deploy procedure |
| **Controlled Beta** | A small set of real invited users exercising accounts, wardrobe data and discovery | Everything above **plus** browser/device acceptance, verified SQL/RLS and cross-account isolation, deploy determinism, observed scheduled jobs, operational monitoring/alerting, a rollback path and a support/abuse process |
| **Production** | Public or commercial operation | Everything above **plus** explicit Founder approval, environment-aware CSP/config, public indexing policy, live merchant/checkout authorization and financial controls |

A successful test run proves only its assertions. A pushed branch is not a deployment. An installed
schedule is not a completed run. A Preview URL is not runtime verification.

---

## 2. Evidence base

| Evidence | Result | Class |
|---|---|---|
| Full regression suite (`node --test scripts/test-*.mjs`) | 503 tests / **501 pass / 0 fail / 2 skipped**, exit 0 | LOCAL_VERIFIED |
| Static audit (`node scripts/audit.mjs`) | PASS | LOCAL_VERIFIED |
| Commerce policy (`node scripts/check-commerce-policy.mjs`) | PASS, policy 2.0.0, digest `29dae4d8…a056e339` | LOCAL_VERIFIED |
| API ESM imports (`bash scripts/quick-verify.sh`) | 12/12 modules import; "ALL CHECKS PASSED" | LOCAL_VERIFIED |
| Public sync (`bash scripts/sync-public.sh`) | 8 files on first run, 0 on second (idempotent), output reverted | LOCAL_VERIFIED |
| Secret scan | no Stripe/AWS/GitHub/Google/Slack/PEM/JWT/high-entropy match in 350 tracked files | LOCAL_VERIFIED (static) |
| `.env.example` coverage | 60/60 `env.<NAME>` variables documented, placeholders only; one `activeEnv` flag undocumented (S4) | LOCAL_VERIFIED |
| Preview/Production target separation | digest-pinned Preview binding; Production/Shopify-Preview refs forbidden | OBSERVED (code) |
| SQL / PGlite suites | 2 suites **skipped** (`MATCHLATCH_PGLITE_MODULE` unset) | NOT VERIFIED |
| Browser / Preview / physical device | not run; no deployment inspected | NOT VERIFIED |
| Scheduled jobs | definitions present; execution not observed | NOT VERIFIED |
| Health/monitoring/alerting | none in repo | NOT PRESENT |
| Issue #7 / open PRs | not read (`gh` unavailable) | BLOCKED |

Supporting detail: `V12_CLEANUP_MANIFEST.md`, `V12_FINAL_VERIFICATION_REPORT.md`,
`V12_FINAL_CLEANUP_BASELINE.md`, `V12_SECURITY_AND_SANITIZATION_AUDIT.md`,
`V12_WORKSPACE_AND_ENVIRONMENT_AUDIT.md`, `V12_EVENT_AND_OPERATIONAL_AUDIT.md`,
`V12_DOCUMENTATION_RECONCILIATION.md`.

---

## 3. Criterion-by-criterion evaluation

### 3.1 Controlled Preview criteria

| # | Criterion | Evidence | Verdict |
|---|---|---|---|
| P1 | Static/build readiness | audit + policy + 12/12 imports pass; no build step exists | **PASS** |
| P2 | No committed secrets | secret scan clean; `.env.example` placeholders only | **PASS** |
| P3 | Noindex enforced | global `X-Robots-Tag: noindex, nofollow`; `robots.txt: Disallow: /`; empty sitemap | **PASS (config)** |
| P4 | Preview-only capability gating | `VERCEL_ENV !== 'preview'` returns 404/503 for AI, research, admin metrics, checkout, refresh | **PASS (code)** |
| P5 | Purchase/payment safeguards | checkout requires explicit flag + Preview + verified session; `payment=()` in Permissions-Policy; no card capture | **PASS (code)** |
| P6 | Credential separation | digest-pinned Preview binding; Production/Shopify refs forbidden; collision guards | **PASS (code)** |
| P7 | Deploy input determinism | Vercel serves `public/`; tests read root; `scripts/sync-public.sh` is **manual and not wired** | **CONDITIONAL** |
| P8 | Browser acceptance | not performed | **UNVERIFIED** |

### 3.2 Controlled Beta criteria

| # | Criterion | Evidence | Verdict |
|---|---|---|---|
| B1 | Branch is the latest reviewed baseline | local `main` is **9 commits ahead** with Gate 7/8 behaviour not on this branch; `AGENTS.md` differs across worktrees | **FAIL / DECISION REQUIRED** |
| B2 | SQL / RLS / cross-account isolation verified | 2 PGlite suites skipped; no database session; no two-account test | **FAIL (unverified)** |
| B3 | Browser + device acceptance | none run | **FAIL (unverified)** |
| B4 | Scheduled jobs observed completing | hourly maintenance/functions exist; Shopify midnight sync is an uninstalled proposal; nothing observed running | **FAIL (unverified)** |
| B5 | Operational monitoring/alerting | no health endpoint, no structured logs/correlation, no log drain, no uptime alert | **FAIL** |
| B6 | Deploy determinism and rollback | manual sync step; no rollback drill or documented release procedure | **FAIL (unverified)** |
| B7 | Environment-aware security headers | CSP `connect-src` allows only the **Preview** Supabase host; Production host absent (W1) | **FAIL for Production / OK for Preview** |
| B8 | Support/abuse/comms process | none documented for beta users | **FAIL** |

### 3.3 Production criteria

Not assessed as "ready" on any axis beyond what Preview/Beta require: merge approval, public
indexing policy, environment-aware CSP, live merchant/checkout authorization and financial
controls are all absent or explicitly frozen. **NOT READY.**

---

## 4. Classification

> ## **READY FOR CONTROLLED PREVIEW** — conditional
> ### **NOT READY FOR CONTROLLED BETA**
> ### **NOT READY FOR PRODUCTION**

### 4.1 What "READY FOR CONTROLLED PREVIEW" means here

`cleanup/v12-final` is a documentation/configuration/process cleanup that changes no application
behaviour, deletes no frontend file, adds a verified pre-deploy mirroring script, and passes the
complete local suite (501/501 non-skipped assertions), the static audit, the commerce-policy digest
check and all 12 API ESM imports. It is appropriate to present for a **protected, `noindex`,
non-public Preview** and Founder review, **provided**:

1. `bash scripts/sync-public.sh` is run immediately before the deploy and the resulting `public/`
   diff is reviewed (closes the R1 residual);
2. `X-Robots-Tag: noindex, nofollow` and `robots.txt: Disallow: /` remain in force;
3. the Preview is treated as evaluation only — no real purchases, no public sharing, no indexing;
4. any failure is recorded as NOT VERIFIED rather than inferred from the green local suite.

### 4.2 What it explicitly does not mean

- It is **not** evidence that the committed `public/` bytes are correct until sync runs.
- It is **not** evidence of SQL, RLS or cross-account isolation (B2).
- It is **not** browser- or device-verified (B3/P8).
- It is **not** evidence that scheduled Shopify sync runs (B4).
- It is **not** approval to merge, promote, index or operate a beta.
- It is **not** the newest application baseline: local `main` has moved ahead (B1).

---

## 5. Blockers with required closure evidence

| ID | Blocker | Severity | Closure evidence required |
|---|---|---|---|
| **B1** | Branch is behind local `main` by 9 commits (Gate 7 accounting clearance, Gate 8 production env-var controls, password-reset page, checkout validation changes). Two `AGENTS.md` versions exist. | **P0 (decision)** | Owner decision: rebase/merge plan or declare this branch Preview-only; resolved `AGENTS.md` ownership; reviewed diff of the merged behaviour |
| **B2** | SQL/RLS suites skipped; no cross-account isolation test | **P0 (beta)** | Run `MATCHLATCH_PGLITE_MODULE=<pinned>` suites; authorized two-account RLS/storage test with real tokens |
| **B3** | No browser/Preview/device acceptance | **P0 (beta)** | Inspected Preview run: navigation, Studio, catalog, account, camera, Back/Forward, small viewport, keyboard/reduced motion |
| **B4** | Scheduled jobs unproven | P1 (beta) | Observed completed run + idempotent duplicate suppression for midnight ET sync; feed refresh status rows |
| **B5** | No health/monitoring/alerting/structured logs | P1 (beta) | Health endpoint or synthetic check, alert route, log drain/correlation, documented on-call owner |
| **B6** | Deploy determinism/rollback unproven | P1 (beta) | Sync step wired into deploy (or standing reviewed checklist) and a tested rollback |
| **B7** | CSP allows only the Preview Supabase host (W1) | P1 (Production) | Environment-aware CSP reviewed and browser-verified per environment |
| **R2** | Awin Preview workflow targets the Production project ref | P1 (frozen) | Awin owner review before resume; no change on this branch |
| **R4** | Hardcoded Production publishable fallback | P2 | Reviewed change to require env config |
| **R5/R6** | `.vercelignore` no-ops; fixture project ref | P3 | Opportunistic cleanup; not release-blocking |
| **BLK** | Issue #7 / PR ownership unread | coordination | Read issue #7 and PR list in a GitHub-enabled session; post this branch |

---

## 6. Minimum path from Preview to controlled beta

1. **Resolve baseline currency (B1).** Decide whether beta runs from a merged main or this branch;
   do not operate two divergent baselines. Resolve `AGENTS.md` ownership at the same time.
2. **Run the SQL/RLS proof (B2).** Set `MATCHLATCH_PGLITE_MODULE` to the pinned PGlite 0.5.9 path
   (CI already does this) and execute the 2 skipped suites. Separately, run an authorized
   two-account isolation test (records and storage), not a SQL-admin bypass.
3. **Do a real Preview acceptance pass (B3)** on an inspected deployment, including noindex
   verification and purchase-disabled behaviour.
4. **Make deploy input deterministic (B6).** Either wire `scripts/sync-public.sh` into the deploy
   path or adopt a standing, reviewed pre-deploy checklist with the first synced diff recorded.
5. **Prove recurrence (B4).** Observe one completed scheduled sync and one duplicate-suppressed
   retry; record status rows.
6. **Add operational visibility (B5).** At minimum a synthetic health check, an alert destination
   and a log review procedure. Structured logging is strongly preferred.
7. **Decide the CSP/Production path (B7)** before any Production discussion; keep Preview
   `noindex` until a separate release decision.
8. **Define beta guardrails:** invite list, beta-code handling, support contact, data-deletion
   route, incident stop condition, and a written no-payment/no-order rule.

Only after 1–8 may the classification move to **READY FOR CONTROLLED BETA**. Production remains a
separate, explicitly approved gate.

---

## 7. Guardrails that must remain until an explicit release decision

- `X-Robots-Tag: noindex, nofollow` on all paths.
- `robots.txt: Disallow: /` and empty `sitemap.xml`.
- `VERCEL_ENV` gating on AI, research, admin metrics, checkout and refresh routes.
- `MATCHLATCH_CHECKOUT_*`, `MATCHLATCH_*_PUBLICATION_*`, Awin import and Shopify write/schedule
  flags remain unset or `false`.
- No payment-card collection and no real order submission.
- Preview Supabase binding remains digest-pinned; Production/Shopify-Preview refs forbidden.
- Awin workstream stays frozen (no import/feed/attribution resume).

---

## 8. Rollback and stop conditions for a Preview

**Stop the Preview immediately if:** the deployment serves the un-synced `public/` tree and behaves
unexpectedly; an index header or `robots.txt` change is observed; a secret or service key appears in
a browser response; a checkout/payment control becomes reachable; account data appears across
accounts; or a scheduled job writes without authorization.

**Rollback basis:** this branch changes no application behaviour and deletes no file, so reverting
the documentation/configuration commits (or redeploying the prior known commit) is behaviour-neutral
for the app. No database migration is part of this branch, so no data rollback is implied. The
`public/` state at deploy time must be recorded because the sync step mutates it outside Git.

---

## 9. Explicitly not done

No merge to `main`; no PR; no deliberate Preview or Production deployment or promotion; no CI
trigger; no database query or migration; no scheduler activation; no environment-variable or
credential change; no import; no publication; no indexing change; no purchase or order; no merchant
settings change; no external message. No file was deleted, and no `git reset`, `git clean`,
`git stash` or force operation was used.

---

## 10. Final statement

**The branch is fit to show as a protected, noindex Preview after the pre-deploy sync step, and it
is not fit to operate as a beta or Production release.** The strongest evidence is local
build/static/secret readiness; the weakest is runtime proof — SQL/RLS, browser, scheduled
recurrence and monitoring. The single most important decision is **baseline currency (B1)**: local
`main` is 9 commits ahead with behaviour this branch does not contain, so a beta must not be run
from a stale cleanup branch without an explicit merge/ownership decision.
