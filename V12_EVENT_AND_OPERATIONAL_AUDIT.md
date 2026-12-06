# V1.2 Final Cleanup — Event and Operational Audit

Mission: **ML-V12-FINAL-CLEANUP**, deliverable 4 of 6
Branch: `cleanup/v12-final`
Authoring HEAD: `d0d259eedf416c0486e366f7570a2bb6bebc9299`
Base: `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (= `origin/main`)
Worktree: `/Users/at914/orca/workspaces/matchlatch-repo/ondine`
Recorded: 2026-12-06T14:05Z

Evidence classes follow `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`. This is a static audit of
event emitters, scheduled-work definitions, inbound webhooks and logging posture. No job was
executed, no webhook was delivered and no deployment log was read.

---

## 1. Scope

Four operational surfaces were inspected:

1. **application events** — browser Custom Events and any analytics/telemetry integration;
2. **scheduled jobs** — pg_cron registrations, proposed schedulers, GitHub schedules, Vercel crons;
3. **webhooks** — inbound event ingestion, signature verification and gating;
4. **logging and observability** — console logging, error handling, request identity, health and
   alerting.

---

## 2. Application events

### 2.1 Custom DOM events (browser)

`git grep` across `*.js` (root and `public/`) finds **9 distinct `matchlatch:*` Custom Events**,
all internal UI coordination — none is sent to a third party:

| Event | Purpose | Emitted from |
|---|---|---|
| `matchlatch:page` | Page/navigation change notification | `app-shell.js`, `camera.js`, `flow-pages.js`, `library.js` |
| `matchlatch:appearance` | Theme preference change (light/dark/system) | `app-shell.js` |
| `matchlatch:auth-user` | Signed-in user state change | `account-experience.js`, `app-shell.js`, `catalog-experience.js`, `checkout-experience.js`, `feel-you.js`, `library.js`, `studio-flow.js`, `style-profile-client.js`, `unlock-your-style.js` |
| `matchlatch:auth-transition` | Account switch/teardown with generation fence | `app-shell.js`, `catalog-experience.js`, `feel-you.js`, `library.js`, `style-profile-client.js`, `unlock-your-style.js` |
| `matchlatch:account-required` | Gate prompting sign-in for a save action | `account-experience.js`, `library.js` |
| `matchlatch:style-quiz` | Style-quiz answer update | `account-experience.js` |
| `matchlatch:style-profile-v12` | V1.2 style-profile update | `style-profile-client.js` |
| `matchlatch:retailer-search` | Retailer/catalog search request handoff | `app-shell.js`, `catalog-experience.js`, `checkout-experience.js` |
| `matchlatch:studio-capabilities` | Studio capability state (e.g. AI configured) | `catalog-experience.js`, `studio-flow.js` |

These are in-process events only. No `window.postMessage` to a third-party origin, no beacon, no
`fetch` to an analytics collector was found.

### 2.2 Analytics / telemetry — deliberately absent

| Check | Result |
|---|---|
| Analytics SDKs (gtag, GTM, Segment, Mixpanel, PostHog, Sentry, etc.) in JS/HTML | **none** |
| External `<script src>` in HTML | **none** (all assets local) |
| Network beacon/telemetry calls | none found |
| Admin metrics statement | `lib/admin-metrics.mjs` explicitly reports `trafficPageViews` as unavailable: "No page/session analytics integration." |
| Admin data note | `lib/admin-data.mjs` states exports are aggregates and "not historical event analytics" |

**Assessment:** absence of product analytics is a documented V1.2 Preview limitation, not a
defect. It does mean there is **no usage, funnel, error or performance telemetry** to operate a
beta from. Owner KPIs are read from database aggregates, not client events.

### 2.3 Event-related security observations

- Custom-event `detail` payloads contain user/session objects for auth transitions and style
  preferences. They stay in-page; no exfiltration path was found.
- No event listener was observed writing an event payload to `localStorage` beyond existing
  app-state persistence.
- No third-party tag manager exists, so the CSP `script-src 'self'` is consistent with the code.

---

## 3. Scheduled jobs

### 3.1 Supabase pg_cron (SQL artifacts)

| Job | Schedule | Registration semantics | Status |
|---|---|---|---|
| `matchlatch-catalog-maintenance` (`supabase/catalog_private_refresh.sql`) | `37 * * * *` (hourly at :37) | **Top-level `cron.schedule(...)`** — registers when the SQL file is applied | Applied state **UNVERIFIED** in any environment |
| `matchlatch-private-feed-refresh` (`supabase/catalog_private_refresh.sql`) | Caller-supplied, default `23 8 * * *` (08:23 UTC) | Inside `matchlatch_configure_private_refresh(...)` — registers **only when an operator invokes that function**; requires Vault secrets `matchlatch_private_refresh_url` and a 64-char `matchlatch_private_refresh_secret` | Applied/configured state **UNVERIFIED** |
| `matchlatch-shopify-preview` (`supabase/PROPOSED_shopify_preview_scheduler.sql`) | `* * * * *` **commented out**; file explicitly "DOES NOT register a recurring cron job" | Operator must uncomment after isolated configuration | Not installed by design; disabled by default |

The maintenance function also expires Awin public rows, reconciles pg_net responses into
`matchlatch_refresh_requests`, and deletes AI usage rows older than 90 days.

The Shopify Preview proposal implements a **midnight `America/New_York` gate** and a durable
`(shop, local day, dry_run)` idempotency key that suppresses duplicate starts. That is the
intended WO-ML-018A recurrence design — **intended, not proven running**. No scheduler, watermark,
cursor, retry or lock was observed executing.

### 3.2 GitHub Actions schedules

| Workflow | `schedule:` trigger | Reality |
|---|---|---|
| `v12-quality.yml` | none | push/PR/manual only |
| `awin-preview-refresh.yml` | none | `workflow_dispatch` only; comment forbids adding a default-branch cron |

There is **no GitHub cron** in the repository.

### 3.3 Vercel crons

`vercel.json` contains no `crons` key. There is no platform-native scheduled invocation.

### 3.4 Operational meaning

- No scheduled job is both **declared and verified running** in this runtime.
- The only unconditional schedule statement is the hourly catalog maintenance (if that SQL file was
  applied). The nightly feed refresh requires a separate operator call. The Shopify midnight sync
  is a proposal with no installed job.
- Any claim of "nightly sync works" is unsupported. `IMPROVEMENT_PLAN.md` classifies
  SYNC-RUNTIME as "engine tested but actual nightly execution unproven", consistent with this audit.

---

## 4. Webhooks

### 4.1 Inbound webhook inventory

| Surface | Detail |
|---|---|
| Route | `POST /api/commerce?action=checkout-v2-webhook` (dispatched through `handleCheckoutV2HttpRequest`) |
| Dedicated `/api/webhook` route | **none** |
| Signature verification | `x-shopify-hmac-sha256`, verified by `verifyWebhookSignature` against a per-shop-domain secret; missing/unknown secret → 401 `MISSING_WEBHOOK_SECRET`; bad HMAC rejected |
| Identity headers | `x-shopify-shop-domain`, `x-shopify-webhook-id`, `x-shopify-topic` |
| Body cap | 65,536 bytes (`WEBHOOK_MAX_BODY_BYTES`) before parsing |
| Content type | must include `application/json` (415 otherwise) |
| Rate limit | 120 requests/minute for the webhook action; 30 for customer actions |
| Origin check | skipped for webhook (server-to-server); enforced same-origin for all customer actions |
| Environment gate | Preview-only; Production returns 404 `CHECKOUT_PREVIEW_ONLY` |
| Capability gate | requires `MATCHLATCH_CHECKOUT_V2_ENABLED=true`; otherwise 503 `CHECKOUT_LIVE_CAPABILITY_DISABLED` |
| Other actions | `checkout-v2-quote`, `-delivery`, `-consent`, `-execute`, `-reconcile`, `-refund`, `-reconcile-refund`, `-status`; unknown action → 400 |

The orchestration supports concurrent-webhook/local-refund race resolution and CAS persistence
retries. Those are test-level behaviours; no live Shopify webhook was received.

### 4.2 Outbound eventing

| Surface | Detail |
|---|---|
| Catalog refresh | pg_cron → `pg_net.http_post` to a Vault-stored Vercel worker URL with a Bearer secret; response recorded in `matchlatch_refresh_requests` |
| Merchant/provider calls | Server-side fetches only; no client webhooks |
| Awin | Pull-based feed import (frozen); no webhook |

### 4.3 Assessment

Webhook handling is **fail-closed and well-bounded** (signature, body cap, rate limit,
environment and capability gates). It is also **disabled by default** and unverified end-to-end.
That is appropriate for Preview, and a blocker for any live-checkout beta.

---

## 5. Logging and observability posture

### 5.1 Logging volume and style

| Area | `console.*` call sites | Notes |
|---|---:|---|
| `api/` | **12** across 6 files | `api/analyze.mjs` (5), `api/style.mjs` (2), `api/shop.mjs` (2), `api/admin-summary.mjs` (1), `api/catalog-refresh.mjs` (1), `api/savings.mjs` (1) |
| `lib/` | **1** | `lib/commerce-discovery.mjs` budget alert |
| Browser JS | **7** | `library.js` (4), `cloud-sync.js` (3) |
| `scripts/` | **47** | Test/dev output, not production operations |

Observed style: `console.warn`/`console.error` with a short label plus an **error name or HTTP
status**, not payloads. Examples: `"MATCHLATCH OpenAI request failed:", error?.name`,
`"MATCHLATCH provider status:", JSON.stringify({shopify, awin})`,
`"Private refresh failed:", safeError(e)`. No API key, session token or user record was observed
being logged.

### 5.2 What is missing

| Capability | Status |
|---|---|
| Structured/JSON logger | **none** |
| Request or correlation ID in logs | **none** (`crypto.randomUUID()` is used for a checkout operation id, not for log correlation) |
| Log levels / sampling | none (plain `console`) |
| Log drain / aggregation config in repo | none |
| Health/readiness endpoint | **none** (`git grep` for health/livez/readyz in `api/`/`lib/` returns nothing) |
| Uptime monitor / alerting config | none in repo |
| Error tracking (Sentry etc.) | none |
| Metrics endpoint | none; admin metrics are computed on demand in Preview only |

Operational evidence that **does** exist:

- `matchlatch_refresh_requests` records scheduled refresh HTTP status, timeout and error class.
- AI usage/cost tables meter reserved and settled model calls.
- Shopify sync job tables track status (`running`, `paused`, `failed`) and dry-run state.
- `awin-preview-refresh.yml` writes a failure diagnostic to the GitHub step summary.
- `api/admin-summary.mjs` returns 503 with a generic message on aggregate failure.

### 5.3 Failure behaviour

Routes catch errors and return generic, user-safe messages while logging a class/status. Examples:
`"Metrics temporarily unavailable"` (503), `"Private refresh failed. Inspect protected import
history."` (502), `"Styling is temporarily unavailable. Try catalog search."` (503). This avoids
leaking internals to clients. It also means an operator without platform log access cannot
diagnose a failure from the app itself.

---

## 6. Rate limiting and abuse controls (operational)

| Control | Observation |
|---|---|
| Central helper | `lib/request-limits.mjs` `allowRequest(...)` |
| Trusted identity | Verified principal first; platform-validated Vercel IP; caller-supplied `x-forwarded-for` never trusted; hosted runtimes fail closed when identity is missing |
| Endpoint limits | Per-action windows; e.g. commerce research 20, checkout customer 30, checkout webhook 120 per minute |
| Provider cooldown | Awin client enforces a 20-request/60-second local window and a provider/error cooldown; HTTP 429 sets a hold |
| AI budget circuit breaker | `$3` reserved-usage alert halts new paid calls for reconciliation in development/Preview paths |
| Beta code | `MATCHLATCH_BETA_CODE` required for AI analysis and external research; minimum-length check in code |

These controls are static-code verified. Their live thresholds and effectiveness were not
exercised.

---

## 7. Findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| O1 | P2 | **No health endpoint, uptime monitoring or alerting** for Preview/beta operations | OPEN — platform-side configuration required |
| O2 | P2 | **No structured logging, request correlation ID or log drain**; diagnosis depends on Vercel log access | OPEN — operational hardening |
| O3 | P2 | **No scheduled job verified running.** Hourly maintenance registers only if its SQL was applied; nightly feed refresh requires an operator call; Shopify midnight sync is an uninstalled proposal | OPEN — verify per environment |
| O4 | P2 | **Inbound webhook path is disabled by default and never exercised end-to-end**; correct for Preview, blocking for live checkout | OPEN by design |
| O5 | P3 | **No product analytics or error telemetry**, so beta usage/failure rates are unmeasurable | DOCUMENTED limitation |
| O6 | P3 | **Awin Preview workflow labels itself Preview but invokes the Production project ref** (R2) | OPEN — frozen workstream |
| O7 | info | Logger output avoids secrets and payloads in the observed call sites | VERIFIED (static) |

---

## 8. Conclusion

Application eventing is internal and privacy-preserving: 9 Custom Events, no third-party
analytics, no external script tags, no beacons. Inbound webhooks are fail-closed and gated.
Rate limiting and trusted-identity handling are stronger than typical Preview code.

The operational gap is **observability and proof of recurrence**, not event correctness: no health
endpoint, no structured logs/correlation, no analytics, and no scheduled job observed executing.
Any beta operating claim must therefore be limited to "the scheduled definitions exist and are
disabled/unverified", not "the jobs run". This supports the beta-blocked classification in
`V12_PREVIEW_BETA_READINESS.md` (blockers B4, B5).
