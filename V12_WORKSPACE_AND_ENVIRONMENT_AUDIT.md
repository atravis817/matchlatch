# V1.2 Final Cleanup — Workspace and Environment Audit

Mission: **ML-V12-FINAL-CLEANUP**, deliverable 3 of 6
Branch: `cleanup/v12-final`
Authoring HEAD: `d0d259eedf416c0486e366f7570a2bb6bebc9299`
Base: `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (= `origin/main`)
Worktree: `/Users/at914/orca/workspaces/matchlatch-repo/ondine`
Recorded: 2026-12-06T14:05Z

Evidence classes follow `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`. This audit reads local
configuration only. No deployment, environment variable, provider or database was read,
changed or contacted.

---

## 1. Runtime and toolchain

| Item | Value | Evidence |
|---|---|---|
| OS / platform | macOS (darwin) | environment |
| Node.js (local) | **v26.13.1** | `node --version` |
| npm (local) | **11.20.0** | `npm --version` |
| `package.json` engine | `node >=20.0.0` | file read |
| CI Node (`v12-quality.yml`) | **22** | workflow read |
| CI Node (`awin-preview-refresh.yml`) | **24** | workflow read |
| Package name / version | `matchlatch-v12-beta` / `1.2.0-beta.0` | `package.json` |
| Runtime dependency | `@supabase/supabase-js@2.119.2` (only dependency) | `package.json`, `package-lock.json` |
| Build / lint / test scripts | **none declared** | `package.json` |
| TypeScript / bundler | none | OBSERVED |

### 1.1 Findings

| ID | Severity | Finding |
|---|---|---|
| E1 | P3 | **Node version skew:** local runs use v26.13.1, the main quality workflow uses Node 22, and the Awin workflow uses Node 24. All are >= the declared `>=20` engine, but two CI majors are untested locally. The 503-test suite was verified only on v26.13.1. |
| E2 | informational | There is no build step to fail. Readiness evidence is the audit/policy/import/regression suite, not a build artifact. |
| E3 | P3 | CI quality gate does **not** include `cleanup/v12-final` in its push allowlist, so a push of this branch triggers no workflow. Any CI claim for this branch is unverified. |

The pinned browser Supabase bundle (`public/vendor/supabase.umd.js`) is committed; no install or
network fetch is required to serve the app or run tests when `node_modules/` is present.

---

## 2. Repository workspace layout

| Check | Result |
|---|---|
| Tracked files at HEAD | 350 |
| Working tree | clean (0 staged, 0 unstaged, 0 untracked) |
| Stashes | none |
| Ignored paths present | `node_modules/` only |
| Tracked ignored files | none (`git ls-files \| git check-ignore --stdin` → no output, exit 1) |
| Worktrees | 7 (4 real branches incl. this one, 3 prunable detached temp worktrees) |

Worktree inventory and branch heads are recorded in `V12_FINAL_CLEANUP_BASELINE.md` §3.1. No
worktree was entered or modified by this audit.

---

## 3. `.gitignore` rule audit

| Concern | Rule(s) | Verified effect |
|---|---|---|
| Secrets | `.env`, `.env.*`, `!.env.example` | `.env.example` remains tracked; no other env file exists |
| Key/cert material | `*.pem`, `*.key`, `*.p12`, `*.pfx` | added this branch; matches zero tracked files |
| Supabase CLI state | `supabase/.temp/`, `supabase/.branches/` | added this branch; matches zero tracked files |
| Vercel local state | `.vercel/` | no tracked match |
| Dependencies/generated | `node_modules/`, `dist/`, `coverage/` | only `node_modules/` present |
| Logs/OS/editor noise | `*.log`, `.DS_Store`, `Thumbs.db`, `*.swp`, `*.swo`, `.vscode/`, `.idea/` | no tracked match |
| Temp | `*.tmp` | no tracked match |
| Local SQL/DB | `.pglite/`, `*.sqlite`, `*.sqlite3`, `*.db`, `*.dump` | no tracked match |
| Archives/scratch | `*.tgz`, `*.tar`, `*.tar.gz`, `*.zip`, `tmp/`, `.cache/` | no tracked match |
| Browser automation | `test-results/`, `playwright-report/` | no tracked match |
| Editor workspace | `*.code-workspace` | no tracked match |

The critical invariant holds: **no ignore rule hides tracked content.** This is proven by the
empty `git check-ignore --stdin` result, not inferred from reading the patterns.

---

## 4. `.vercelignore` and deploy input

`.vercelignore` excludes: `.git/`, `.env`, `.env.*`, `supabase/`, `sql/`, `docs/`,
`policies/commerce-policy.sha256`, `*.md`, `scripts/test-*.mjs`,
`scripts/customer-target-test-helpers.mjs`, `scripts/audit.mjs`,
`scripts/check-commerce-policy.mjs`, `scripts/checkout-v2-fixtures.mjs`,
`scripts/sync-awin-feeds.mjs`, `node_modules/`.

Effects:

- Env files, SQL, docs, Markdown reports (including these six) and test fixtures are **not**
  uploaded to Vercel.
- `policies/commerce-policy.json` is intentionally retained as a server build input, while its
  digest file is excluded.
- Two listed files never existed in git history (R5, P3 no-op).

---

## 5. Environment-variable design and Preview/Production separation

### 5.1 Inventory

`.env.example` documents **60** names found by the `env.<NAME>` pattern (60/60 coverage; see
security audit §3), grouped as: platform-provided, browser-safe public Supabase config,
server-only secrets, owner/private-beta, isolated Shopify Preview, Shopify source, frozen Awin,
capability flags and local test runtime. One additional flag read as
`activeEnv.MATCHLATCH_CHECKOUT_V2_ENABLED` (`lib/checkout-v2-orchestrator.mjs`) is undocumented
(S4); checkout v2 remains disabled by default.

### 5.2 Runtime environment gate

`VERCEL_ENV` is the primary environment discriminator. Observed behaviour by value:

| `VERCEL_ENV` | Behaviour |
|---|---|
| `preview` | Preview-only endpoints enabled: AI styling (`api/style.mjs`), photo analysis (`api/analyze.mjs`), admin metrics (`api/admin-summary.mjs`), shopping intelligence (`api/commerce.mjs`), catalog refresh worker (`api/catalog-refresh.mjs`), savings (`api/savings.mjs`), research/checkout routing (`api/shop.mjs`, `lib/checkout-route.mjs`). Customer Supabase binding resolved by the digest-pinned Preview selector. |
| `production` | Preview-only routes return 404/503. `api/auth-config.mjs` uses the Production env path with the publishable-key-only guard. `lib/catalog-server.mjs` still applies freshness/eligibility rules. |
| `development` or unset | Treated as non-Production: the customer target selector is used and fails closed; hosted Vercel rate-limit identity resolution refuses to trust caller-supplied headers. |

Additional flags are all deny-by-default (`false` or unset) and separately gate checkout,
publication, writes, discovery, freshness v2, passkeys and the Shopify acceptance harness.
Documenting a variable name does **not** enable the capability.

### 5.3 Credential separation controls

Verified in code (read-only):

- Preview binding is digest-pinned to project `pgqkucqoscjgxabfgwtr` (SHA-256 only).
- Production (`odxqxymwlwnbqginqems`) and Shopify Preview (`lqxeizvrdxuhzvipmlkl`) refs are
  forbidden on the non-Production path.
- Cross-key collision guards reject publishable/service-key confusion.
- Legacy `SUPABASE_ANON_KEY` and `MATCHLATCH_SUPABASE_SERVICE_ROLE_KEY` are rejected outside
  Production.

These are the correct structural controls. Actual deployed values were not read; separation is
verified as a code contract, not as live configuration.

---

## 6. Vercel configuration

`vercel.json` (unchanged by this branch):

| Setting | Value | Audit note |
|---|---|---|
| `outputDirectory` | `public` | Vercel serves `public/`, while tests/audit read root copies (R1). `scripts/sync-public.sh` is the manual pre-deploy mirror; it is not wired into `vercel.json`. |
| Rewrite | `/api/feedback` → `/api/admin-summary?action=feedback` | Single rewrite; no wildcard exposure |
| `X-Robots-Tag` | `noindex, nofollow` (all paths) | Correct for protected evaluation |
| `X-Content-Type-Options` | `nosniff` | OK |
| `X-Frame-Options` | `DENY` | OK |
| `Referrer-Policy` | `no-referrer` | OK |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains` | OK |
| `Permissions-Policy` | `camera=(self), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()` | Camera allowed only for self; payment disabled; good |
| CSP `default-src` | `'self'` | Good |
| CSP `script-src` | `'self'` | No inline/third-party scripts |
| CSP `style-src` | `'self' 'unsafe-inline'` | Acceptable; inline styles used by the app |
| CSP `img-src` | `'self' data: blob: https://cdn.shopify.com` | Matches merchant image host |
| CSP `font-src` | `'self' data:` | OK |
| CSP `connect-src` | `'self' https://pgqkucqoscjgxabfgwtr.supabase.co wss://pgqkucqoscjgxabfgwtr.supabase.co` | **Allows the Preview Supabase host only** |
| CSP `media-src` | `'self' blob:` | OK |
| CSP `object-src` / `base-uri` / `form-action` / `frame-ancestors` | `'none'` / `'self'` / `'self'` / `'none'` | Good |
| UCP agent profile headers | `/ucp-agent.json`: JSON content type + restrictive CSP | OK |

### W1 — CSP `connect-src` omits the Production Supabase host (P1, INFERENCE, OPEN)

The static CSP allows browser connections only to the **Preview** project host
(`pgqkucqoscjgxabfgwtr.supabase.co`). The Production path in `api/auth-config.mjs` returns
`MATCHLATCH_SUPABASE_URL`, else `SUPABASE_URL`, else the Production fallback
`https://odxqxymwlwnbqginqems.supabase.co`. Because `vercel.json` headers are static and
environment-independent, a Production deployment would serve a CSP that blocks browser
connections to the Production Supabase project, breaking sign-in/cloud-sync at the network layer.

This is a **configuration-derived inference**, not a browser-observed failure: no Production
deployment was inspected. It is consistent with the branch being a protected **Preview** build.
Consequence: this branch's `vercel.json` must not be promoted to Production as-is; the CSP
`connect-src` needs an environment-aware allowlist or a reviewed change. This was **not** edited,
because the branch is scoped to documentation/configuration/process cleanup and changing security
headers is an application/deployment change requiring review.

No Vercel Cron configuration exists in `vercel.json`; scheduled work lives in Supabase SQL and
GitHub Actions (see operational audit).

---

## 7. Supabase configuration and SQL artifacts

| Item | Observation |
|---|---|
| `supabase/` tracked SQL | 18 files: `setup.sql`, `collections.sql`, `commerce_search_limits.sql`, `catalog_ai_cost_controls.sql`, `catalog_private_refresh.sql`, `catalog_staff_ai_limits.sql`, `catalog_staff_search.sql`, `awin_bulk_pipeline.sql`, `awin_host_validation_fix.sql`, `awin_joined_candidates.sql`, `awin_retailer_catalog.sql`, and seven `PROPOSED_*` files (`customer_ai_metering_pg17`, `durable_rate_limits`, `feed_freshness_v2`, `feed_freshness_v2_ROLLBACK`, `shopify_acceptance`, `shopify_preview_scheduler`, `shopify_sync`) |
| `sql/` tracked SQL | `matchlatch-private-profiles.sql` |
| CLI config | No `supabase/config.toml` tracked; `supabase/.temp/` and `.branches/` are ignored |
| Applied state per environment | **UNKNOWN / NOT VERIFIED** — no database contacted |
| RLS posture | RLS enablement statements exist in SQL, but RLS-enabled is not proof of correct cross-account behaviour |

`PROPOSED_*` naming is honest: those artifacts are proposals, not proof of applied migrations.
Any data or isolation claim requires a separate authorized database session.

---

## 8. CI and workflow environment

| Workflow | Trigger | Node | Environment | Audit note |
|---|---|---|---|---|
| `v12-quality.yml` | `push` to 7 named branches, `pull_request` to 6 named branches, `workflow_dispatch` | 22 | none | Parse-all, audit, installs PGlite 0.5.9 into `RUNNER_TEMP` and sets `MATCHLATCH_PGLITE_MODULE`, then runs the full suite plus targeted suites. **`cleanup/v12-final` is not in the push list.** |
| `awin-preview-refresh.yml` | `workflow_dispatch` only | 24 | `matchlatch-preview` | Branch-pinned to `design/v1.2-studio-first-100926`; explicit `permissions: contents: read`; concurrency group; no push-triggered writes. Carries R2 (Production ref). |

There is no scheduled GitHub cron in either workflow, and the comments explicitly forbid adding a
default-branch schedule for the Awin refresh.

---

## 9. Findings summary

| ID | Severity | Finding | Status |
|---|---|---|---|
| E1 | P3 | Node 26 local vs Node 22/24 CI skew; suite not run on CI majors | OPEN — disclose version with results |
| E2 | info | No build/lint tooling; readiness = audit/policy/tests | OBSERVED |
| E3 | P3 | Branch excluded from CI push allowlist | OPEN — no CI evidence for this branch |
| W1 | **P1 (INFERENCE)** | CSP `connect-src` allows only the Preview Supabase host; Production would be blocked | OPEN — reviewed header change required before Production |
| R1 | P1 | Deploy serves `public/`; tests read root; manual sync script | RESOLVED (process), deploy step not wired |
| R2 | P1 | Awin Preview workflow uses Production project ref | OPEN — frozen workstream |
| R5 | P3 | `.vercelignore` phantom entries | OPEN — no-op |

---

## 10. Conclusion

The workspace is clean and reproducible locally, the ignore rules are correct and hide no tracked
content, and Preview/Production credential separation is structurally sound in code. The
environment is **not** fully verified: there is CI/Node version skew, no CI run for this branch,
no database contact, and — most importantly — the static CSP permits only the Preview Supabase
host (W1), so the current `vercel.json` is a **Preview posture**, not a Production-ready one.

This supports the Preview classification in `V12_PREVIEW_BETA_READINESS.md` and blocks promotion
to beta/Production until W1 and the sync/deploy step are resolved.
