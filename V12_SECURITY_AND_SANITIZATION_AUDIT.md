# V1.2 Final Cleanup — Security and Sanitization Audit

Mission: **ML-V12-FINAL-CLEANUP**, deliverable 2 of 6
Branch: `cleanup/v12-final`
Authoring HEAD: `d0d259eedf416c0486e366f7570a2bb6bebc9299`
Base: `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (= `origin/main`)
Worktree: `/Users/at914/orca/workspaces/matchlatch-repo/ondine`
Environment: macOS (darwin), Node v26.13.1, npm 11.20.0
Recorded: 2026-12-06T14:05Z

Evidence classes follow `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`. This audit is static and
read-only. No provider, database or deployment was contacted.

---

## 1. Scope and method

The audit covers the **350 tracked files** on `cleanup/v12-final`:

1. credential-shaped secret scanning across all tracked text;
2. the committed configuration contract (`.env.example`) versus variables the code consumes;
3. ignore rules and proof that no ignore rule hides tracked content;
4. the browser/server exposure boundary, especially the single config endpoint;
5. Preview/Production credential separation and key-collision guards;
6. workflow secret handling and the one known cross-environment defect (R2);
7. residual risks that were deliberately not edited.

Commands used: `git grep`, `git ls-files`, `git check-ignore --stdin`, targeted source reads,
and a set-difference of consumed `env.<NAME>` references versus documented names.

---

## 2. Secret scan — result: none found

Patterns scanned across all tracked files (vendor bundle and `package-lock.json` excluded from
the shape grep to avoid noise, then checked separately):

| Pattern class | Examples searched | Matches |
|---|---|---:|
| Stripe secret/restricted keys | `sk_live_…`, `sk_test_…`, `rk_live_…` | 0 |
| AWS access key IDs | `AKIA` + 16 uppercase alphanumerics | 0 |
| GitHub tokens | `ghp_…`, `github_pat_…` | 0 |
| Google API keys | `AIza…` | 0 |
| Slack tokens | `xox[baprs]-…` | 0 |
| PEM private keys | `-----BEGIN … PRIVATE KEY-----` | 0 |
| Three-part JWTs | `eyJ…`.`…`.`…` | 0 |
| Long `api_key`/`secret`/`token`/`password` assignments | 32+ character quoted values | 0 |
| Tracked env/secret/credential filenames | `git ls-files \| grep -Ei 'env\|secret\|credential'` | only `.env.example` |

**Result: no credential, private key or JWT is committed.** This reproduces the Phase B scan in
`V12_CLEANUP_MANIFEST.md` and the re-verification in `V12_FINAL_VERIFICATION_REPORT.md`; it is a
fresh run on the current tree, not a copied result.

### 2.1 What the scan does not prove

- The **4 tracked binary files** (3 JPEG QA screenshots, 1 PNG logo) were identified by MIME type
  but not byte-inspected for embedded text. ASSUMPTION: they contain no secret. This is recorded
  in the handoff §19 and is not an acceptance gate.
- A secret that matches none of the searched shapes (for example a provider with an unusual
  token format, or a high-entropy value not labelled `secret`/`token`) would not be caught by a
  shape scan. The scan is evidence of absence for the listed classes only.
- No git-history rewrite or historical secret scan (all refs/blobs since inception) was performed.
  The scan covers files tracked at the current commit.

### 2.2 Environment files on disk

`ls -a | grep '^.env'` returns `.env.example` only. No `.env`, `.env.local` or `.env.*` file is
present in this worktree. `.gitignore` would exclude such files if created.

---

## 3. `.env.example` — configuration contract coverage

`.env.example` is the only committed env file. `.gitignore` contains `.env`, `.env.*` and
`!.env.example`, and `.vercelignore` excludes `.env*` from deployment uploads.

| Check | Result | Evidence |
|---|---|---|
| Consumed `env.<NAME>` references in `api/`, `lib/`, `scripts/`, root `*.mjs` | **60 unique names** | `grep -rhoE 'env\.[A-Z][A-Z0-9_]+' … \| sort -u` |
| Names documented in `.env.example` | **60 unique names** | parsed from assignments/comments |
| Consumed but undocumented (that pattern) | **none** (set difference empty) | `comm -23` |
| Additional env flag read as `activeEnv.<NAME>` | **`MATCHLATCH_CHECKOUT_V2_ENABLED` is NOT documented** | `lib/checkout-v2-orchestrator.mjs:1112`; finding S4 |
| Documented but not consumed | several platform/legacy aliases (e.g. `VERCEL_*`, `SUPABASE_URL`, `OPENAI_API_KEY`) intentionally documented as fallbacks/aliases | manual read |
| Real values committed | **none** — placeholders (`YOUR-PROJECT-REF`, `YOUR_PLACEHOLDER_KEY`, `00000000-0000-4000-8000-000000000000`, empty assignments) | file read |

The file is grouped by exposure class:

| Group | Examples | Handling rule encoded |
|---|---|---|
| Platform-provided | `VERCEL`, `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_GIT_COMMIT_*` | commented "do not set by hand in deployments" |
| Browser-safe public config | `MATCHLATCH_SUPABASE_URL`, `MATCHLATCH_SUPABASE_PUBLISHABLE_KEY` | placeholders only; aliases documented |
| Server-only | `SUPABASE_SERVICE_ROLE_KEY`, `MATCHLATCH_SUPABASE_SERVICE_ROLE_KEY`, `MATCHLATCH_PREVIEW_OPENAI_API_KEY`, `RESEND_API_KEY`, `MATCHLATCH_FEEDBACK_RESEND_KEY`, checkout state/variant secrets, refresh/sync secrets | "never expose to the browser" |
| Owner/private-beta | `MATCHLATCH_ADMIN_USER_ID`, `MATCHLATCH_BETA_CODE` | example UUID only |
| Shopify source + isolated Preview project | `SHOPIFY_*`, `MATCHLATCH_SHOPIFY_PREVIEW_*` | server-only; Preview schedule/writes flags default `false` |
| Frozen Awin import | `AWIN_*` | "frozen — do not enable without Founder authorization" |
| Capability flags | `MATCHLATCH_*_ENABLED`, `*_APPROVED`, `*_PUBLISH_APPROVED` | all deny-by-default / `false` |
| Local test runtime | `MATCHLATCH_PGLITE_MODULE` | absolute path only; skips disclosed |

The header states five binding rules: no real values; copy to ignored `.env.local`; Production
and Preview credentials are separate; server-only values must not reach browser bundles or
client-prefixed env; `sb_publishable_*` is browser-safe while `sb_secret_*`/service-role is not;
feature flags are deny-by-default. That is the correct posture for a protected evaluation build.

---

## 4. Ignore-rule and sanitization hygiene

`.gitignore` was hardened by this branch. Current rules, grouped:

| Group | Rules |
|---|---|
| Secrets | `.env`, `.env.*`, `!.env.example` |
| Key/cert material | `*.pem`, `*.key`, `*.p12`, `*.pfx` |
| Supabase CLI local state | `supabase/.temp/`, `supabase/.branches/` |
| Vercel local state | `.vercel/` |
| Dependencies/generated | `node_modules/`, `dist/`, `coverage/` |
| Logs/OS/editor | `*.log`, `.DS_Store`, `Thumbs.db`, `*.swp`, `*.swo`, `.vscode/`, `.idea/` |
| Temp | `*.tmp` |
| Local SQL/DB | `.pglite/`, `*.sqlite`, `*.sqlite3`, `*.db`, `*.dump` |
| Archives/scratch | `*.tgz`, `*.tar`, `*.tar.gz`, `*.zip`, `tmp/`, `.cache/` |
| Browser automation | `test-results/`, `playwright-report/` |
| Editor workspace | `*.code-workspace` |

Proof that the rules hide nothing tracked:

```
git ls-files | git check-ignore --stdin
# (no output, exit 1) — zero tracked files matched an ignore rule
```

`.vercelignore` excludes `.env*`, `.git/`, `supabase/`, `sql/`, `docs/`, `*.md`, test and
policy-check scripts, the policy digest and `node_modules/`, while retaining
`policies/commerce-policy.json` as a server build input. Deployment therefore does not upload
env files, SQL, docs or test fixtures.

**Sanitization note:** the `.vercelignore` entries
`scripts/customer-target-test-helpers.mjs` and `scripts/checkout-v2-fixtures.mjs` name files that
never existed in git history. They are harmless no-ops (R5) and were deliberately not edited,
because changing deployment configuration for a no-op is outside cleanup scope.

---

## 5. Browser/server exposure boundary

| Boundary | Observation |
|---|---|
| Client bundles (`*.js`, `public/*.js`, vendor excluded) | No reference to `process.env`, `SUPABASE_SERVICE_ROLE_KEY`, `sb_secret_`, `OPENAI_API_KEY` or `AWIN_API_TOKEN` |
| HTML | No external analytics/script tags; only local assets |
| Only browser config endpoint | `api/auth-config.mjs` |
| Production branch of that endpoint | Accepts `MATCHLATCH_SUPABASE_URL`/`SUPABASE_URL` and `MATCHLATCH_SUPABASE_PUBLISHABLE_KEY`/`SUPABASE_PUBLISHABLE_KEY`; validates URL shape and rejects any key that is not a canonical `sb_publishable_*` value or a legacy **anon-role** JWT; returns `{enabled:false}` otherwise |
| Non-Production branch | Delegates fail-closed to `lib/customer-target-selector.mjs` |
| Key type guard | `isPublicKey()` parses legacy JWTs and requires `payload.role === 'anon'`; service-role JWTs are refused |
| Cache posture | `cache-control: no-store` on the config response |
| Committed publishable key | `api/auth-config.mjs` and `lib/customer-target-selector.mjs` contain a Production publishable key as a **fallback default** |

The committed `sb_publishable_*` value is **browser-safe by design**, not a secret. It is still a
hardcoded Production default that can mask missing configuration (R4, P2). Removing it is an
application change and was deliberately not made on this documentation/configuration branch.

### 5.1 Preview/Production target separation (read-only verification)

`lib/customer-target-selector.mjs`:

| Control | Observed |
|---|---|
| Preview binding | Project `pgqkucqoscjgxabfgwtr`; pinned by **SHA-256 digests only** (`publishableKeySha256`, `serviceKeySha256`); zero raw keys in the binding |
| Forbidden non-Production refs | `odxqxymwlwnbqginqems` (Production), `lqxeizvrdxuhzvipmlkl` (Shopify Preview) |
| Collision guards | public key ≠ Production fallback; public ≠ service; service ≠ publishable; no collision with `MATCHLATCH_SHOPIFY_PREVIEW_SERVICE_KEY` |
| Legacy alias rejection | `SUPABASE_ANON_KEY` and `MATCHLATCH_SUPABASE_SERVICE_ROLE_KEY` rejected on the non-Production customer path |
| Raw binding | Refused while running on Vercel unless it is a reviewed binding |
| Production path | Unchanged; exposes only the public browser key |

**Result:** a Preview deployment cannot bind to the Production project ref or the Shopify Preview
ref through this selector, and a service key cannot be served as a publishable key. This is a
strong, evidence-backed separation control. It is not proof of actual RLS/account isolation; no
database was contacted.

---

## 6. Workflow secret handling

| Workflow | Secret handling | Verdict |
|---|---|---|
| `v12-quality.yml` | No repository secrets referenced; installs pinned PGlite and runs tests | OK |
| `awin-preview-refresh.yml` | Secrets via `${{ secrets.MATCHLATCH_PREVIEW_SUPABASE_SERVICE_ROLE_KEY }}` and `${{ secrets.MATCHLATCH_PREVIEW_AWIN_FEED_KEY }}`; `permissions: contents: read`; no write on push; `workflow_dispatch` only; branch-pinned to `design/v1.2-studio-first-100926` | No literal secret; **R2 defect below** |

### R2 — Preview-labelled workflow targets the Production project ref (P1, OPEN)

`awin-preview-refresh.yml:24-25` sets `VERCEL_ENV: preview` but
`MATCHLATCH_SUPABASE_URL: https://odxqxymwlwnbqginqems.supabase.co`, which is the **Production**
project ref that `lib/customer-target-selector.mjs` explicitly forbids outside Production. The
workflow also requires owner approval (`inputs.write`) and is frozen with the Awin workstream.
It was documented, not edited, because changing it would alter a frozen workstream's deployment
configuration. Requires the Awin owner before any resume.

---

## 7. Findings and disposition

### Fixed on this branch

| ID | Finding | Severity | Fix |
|---|---|---|---|
| S1 | `.env.example` omitted 13 consumed variables, so the credential surface was under-documented | P2 | Names, exposure class and deny-by-default flags added; placeholders only |
| S2 | `.gitignore` had no rule for private key/cert material or Supabase CLI state | P3 | `*.pem`, `*.key`, `*.p12`, `*.pfx`, `supabase/.temp/`, `supabase/.branches/` added; verified zero tracked matches |
| S3 | README instructed the wrong OpenAI variable name, an overridable model and legacy Supabase names | P2/P3 | README reconciled to `api/analyze.mjs` and the canonical env names |
| S4 | `MATCHLATCH_CHECKOUT_V2_ENABLED` is read by `lib/checkout-v2-orchestrator.mjs` but absent from `.env.example`. The earlier "60/60 complete" claim covered `env.<NAME>` references only and missed this `activeEnv.<NAME>` read. | P3 | **NOT FIXED** — recorded here; the flag is deny-by-default and checkout v2 is disabled anyway, but the documented contract is one name short |
| S5 | A dynamic credential prefix `MATCHLATCH_PREVIEW_RETAILER_*` is supported by `lib/commerce-discovery.mjs`; no concrete adapter variable is currently configured in `policies/commerce-policy.json` | P3 | **NOT FIXED** — document the prefix convention if an adapter is ever approved |

### Open, deliberately not fixed

| ID | Finding | Severity | Why not fixed |
|---|---|---|---|
| R2 | Awin Preview workflow points at the Production project ref | P1 | Frozen workstream; requires its owner |
| R4 | Production publishable key hardcoded as a fallback | P2 | Browser-safe, but masks missing config; application change |
| R5 | `.vercelignore` phantom entries | P3 | No-op; deployment-config edit with no benefit |
| R6 | Real Supabase project ref in `scripts/test-studio-user-ai.mjs` fixture | P3 | Project refs are not credentials; test fixture |
| — | No historical/whole-history secret scan | informational | Out of scope; current tree is clean |

### Not verified (must not be claimed)

- RLS or cross-account isolation in Supabase (no database/session).
- That no secret exists inside the 4 tracked binaries (MIME-only check).
- That Production and Preview deployments currently use distinct credentials; only the code
  contract and workflow references were read.
- That issue #7, open PRs or release holds were re-read (`gh` unavailable; BLOCKED).

---

## 8. Conclusion

**No secret, private key or token is committed in the tracked tree, and the configuration
boundary is coherent:** one browser config endpoint, publishable-key-only exposure, digest-pinned
Preview binding with Production/Shopify-Preview refs forbidden, and 60/60 `env.<NAME>` variables
documented with placeholders and deny-by-default flags (one `activeEnv.<NAME>` flag,
`MATCHLATCH_CHECKOUT_V2_ENABLED`, is a minor documentation gap — S4).

The residual security risks are configuration and process risks, not committed-secret leaks:
R2 (Preview workflow targeting Production), R4 (hardcoded publishable fallback), R5/R6 (no-ops and
a fixture ref), the history-scan gap and the binary-content assumption. None of these blocks a
**noindex controlled Preview**; all must be closed or explicitly accepted before beta/Production.
