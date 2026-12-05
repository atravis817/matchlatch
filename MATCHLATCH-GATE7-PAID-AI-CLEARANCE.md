# MATCHLATCH Gate 7 (MATC-48) — Paid-AI Accounting Clearance: Patch Proposal

Status: **PROPOSAL / PATCH ONLY — no activation, no SQL applied, no merge, no Production/Preview change.**

V1.2 is deployed to Production at `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (Vercel `4l70xtu2j`, Ready), while paid AI is hard-held with `503 ACCOUNTING_NOT_CLEARED` from `lib/ai-accounting-gate.mjs`. The photo-styling path (`api/analyze.mjs`) and the web-research path (`lib/commerce-discovery.mjs`, `lib/research-route.mjs`) are implemented but interlocked by the source-only stub.

## What changed (patch scope)

- `lib/ai-accounting-gate.mjs` — replaced the source-only hold stub with a fail-closed accounting clearance gate:
  - Default state is deny (`503 ACCOUNTING_NOT_CLEARED`).
  - Cleared only when a versioned reviewed state resolves and passes explicit reviewed facts.
- `lib/commerce-discovery.mjs` — research gate resolves the reviewed version through the injected environment.
- `lib/research-route.mjs` — accounting hold is resolved per research response (versioned reviewed state).
- `scripts/test-ai-accounting_clearance.mjs` — new focused clearance regression suite (10 tests).

Call sites (`api/analyze.mjs`, `api/style.mjs`, `api/catalog.mjs`) continue to call `paidAIUnavailable()` and therefore inherit the reviewed clearance condition without further edits.

## Cleared condition (explicit design)

Cleared requires **all** of:

1. A reviewed accounting version resolved either explicitly or through the versioned deployment pointer env `MATCHLATCH_AI_ACCOUNTING_CLEARANCE_VERSION`.
2. That version names a reviewed state in `REVIEWED_AI_INTEGRATIONS` whose provider/integration, model, scope, monthly budget and alert threshold match the reviewed approved facts (OpenAI Responses private preview integration, `gpt-5.4-mini`, Preview scope, budget USD 5, alert USD 3).
3. Billing reconciliation confirmed on that reviewed state (`billing.reconciled`).

A bare enable flag is never consulted. Default is deny.

Source of truth and rotation: the reviewed integration version registry plus the immutable billing sign-off recorded on each reviewed version. Activation sets the versioned pointer; rotation requires a new reviewed version and pointer move.

## What is still stubbed / not enabled by this patch

- No live provider call can occur while the reviewed version is unresolved; the patch ships no active clearance pointer and changes no Vercel env/secrets.
- Metering SQL (`supabase/commerce_search_limits.sql`, `supabase/PROPOSED_customer_ai_metering_pg17.sql`) is development-only or unapplied; nothing was applied.
- No provider budget/key changes; no live OpenAI spend.

## Tests

Commands and results:

- `node --test scripts/test-ai-accounting_clearance.mjs` → **10 pass, 0 fail**.
- `node --test scripts/test-*.mjs` → **513 tests: 511 pass, 2 skipped, 0 fail** (the 2 skips are the SQL/PostgreSQL integration suites; no pinned PGlite runtime selected here).
- `node scripts/audit.mjs` → **PASS**.
- `node scripts/check-commerce-policy.mjs` → **PASS**.
- `node --check` on changed/new JS files → **OK**.

Existing fail-closed coverage preserved: gate-related suites (`test-commerce`, `test-store-research`, `test-catalog-styling`, `test-studio-user-ai`, `test-studio-ai-capabilities`, `test-style-save-preflight`, `test-search-investigation`) → **103 pass, 0 fail** including all prior hold-path regressions.

## Migration / security review required

- **No database migration is required for this design** (reviewed version state lives in the reviewed integration registry; a DB config record was not needed).
- If a DB-backed config record is preferred later, that remains a separate migration-only proposal; it was not included and not applied.
- RLS/account isolation, checkout code, secrets and logging posture were not changed by this patch.

## Rollout / rollback plan

- Rollout: merge/review patch on an isolated branch → Preview review → human-only activation (versioned pointer, isolated Preview key, OpenAI project budget USD 5 / alert USD 3, Sam & Queen review, owner sign-off) → lift hold.
- Rollback: decline branch / revert patch; gate returns to default deny. No migration or data rollback is involved.

## Remaining human-only steps

1. OpenAI $5 prepaid budget / project key (Preview-isolated).
2. Vercel Preview env (`MATCHLATCH_AI_ACCOUNTING_CLEARANCE_VERSION` reviewed version + isolated key).
3. Sam & Queen clearance before metering SQL apply.
4. Owner sign-off for the hold lift.

## Patch must not enable live spend by itself

This patch only implements the fail-closed reviewed clearance condition; it changes no env/secrets, applies no SQL, performs no merge and enables no live provider call.
