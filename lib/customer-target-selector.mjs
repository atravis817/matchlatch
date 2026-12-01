import { createHash } from "node:crypto";

export const PRODUCTION_FALLBACK_URL = "https://odxqxymwlwnbqginqems.supabase.co";
export const PRODUCTION_FALLBACK_KEY = "sb_publishable_-sWs8xMX6F2r9nZOMJk6oA_9Wxyt5DZ";

// Isolated nonproduction customer Supabase binding (MATCHLATCH-CUSTOMER-PREVIEW, us-east-1).
// Pins SHA-256 digests only (zero raw keys). Strictly separate from Production (odxqxymwlwnbqginqems)
// and Shopify Preview (lqxeizvrdxuhzvipmlkl). Requires Sam & Queen review before Preview activation.
export const DEFAULT_REVIEWED_NONPRODUCTION_CUSTOMER_TARGET_BINDING = Object.freeze({
  bindingId: "matchlatch-customer-preview-pgqkucqoscjgxabfgwtr-v1",
  environment: "preview",
  projectRef: "pgqkucqoscjgxabfgwtr",
  supabaseUrl: "https://pgqkucqoscjgxabfgwtr.supabase.co",
  publishableKeySha256: "c0f21e86ff1a519051016bc8167d7166829d74652e9502a2ff651ce7d5068d66",
  serviceKeySha256: "fb8dafbd606aab37ef82a93ae91fc893a180d618acf28475de52193a5b7f174a",
  allowedPurposes: Object.freeze([
    "browser_public",
    "customer_public",
    "feedback_write",
    "customer_accounting_rpc",
    "admin_metrics"
  ])
});

// Private frozen policy arrays prevent external mutation (.add/.delete/.clear/push).
const PRIVATE_FORBIDDEN_PROJECT_REFS = Object.freeze(["odxqxymwlwnbqginqems", "lqxeizvrdxuhzvipmlkl"]);
const PRIVATE_ALLOWED_PUBLIC_PURPOSES = Object.freeze(["browser_public", "customer_public"]);
const PRIVATE_ALLOWED_SERVICE_PURPOSES = Object.freeze([
  "feedback_write",
  "customer_accounting_rpc",
  "admin_metrics"
]);
const PRIVATE_DEFERRED_PURPOSES = Object.freeze([
  "awin_public_catalog",
  "awin_bulk_import",
  "awin_feed_sync",
  "awin_staff_access",
  "awin_catalog_retrieve"
]);
const PRIVATE_ALLOWED_ACCOUNTING_RPCS = Object.freeze([
  "matchlatch_ai_reserve",
  "matchlatch_ai_meter",
  "matchlatch_commerce_reserve",
  "matchlatch_commerce_meter",
  "matchlatch_rate_limit_check"
]);

export const FORBIDDEN_NONPRODUCTION_PROJECT_REFS = Object.freeze([...PRIVATE_FORBIDDEN_PROJECT_REFS]);
export const ALLOWED_NONPRODUCTION_PUBLIC_PURPOSES = Object.freeze([...PRIVATE_ALLOWED_PUBLIC_PURPOSES]);
export const ALLOWED_NONPRODUCTION_SERVICE_PURPOSES = Object.freeze([...PRIVATE_ALLOWED_SERVICE_PURPOSES]);
export const DEFERRED_DENIED_PURPOSES = Object.freeze([...PRIVATE_DEFERRED_PURPOSES]);
export const ALLOWED_CUSTOMER_ACCOUNTING_RPCS = Object.freeze([...PRIVATE_ALLOWED_ACCOUNTING_RPCS]);

const CANONICAL_CUSTOMER_URL_RE = /^https:\/\/([a-z0-9-]+)\.supabase\.co$/;
const CANONICAL_PUBLISHABLE_KEY_RE = /^sb_publishable_[A-Za-z0-9_-]+$/;
const CANONICAL_SECRET_KEY_RE = /^sb_secret_[A-Za-z0-9_-]+$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const BINDING_ID_RE = /^[a-z0-9][a-z0-9._:-]{3,127}$/i;
const PROJECT_REF_RE = /^[a-z0-9-]+$/;

const FORBIDDEN_RAW_BINDING_KEYS = Object.freeze([
  "publishableKey",
  "serviceKey",
  "serviceRoleKey",
  "secretKey",
  "anonKey",
  "apiKey",
  "apikey"
]);

// One-time test harness hook registered only by scripts/customer-target-test-helpers.mjs.
// Synthetic fixtures never prove external key/project ownership or deployment approval.
let syntheticTestHook = null;
let syntheticTestHookLocked = false;

export function installSyntheticTestBindingHookOnce(hook) {
  if (syntheticTestHookLocked) {
    throw new Error("Synthetic test binding hook has already been installed.");
  }
  if (
    !hook ||
    typeof hook !== "object" ||
    typeof hook.getActiveBinding !== "function" ||
    typeof hook.isBrandedSyntheticBinding !== "function"
  ) {
    throw new TypeError("Invalid synthetic test binding hook.");
  }
  syntheticTestHook = Object.freeze({
    getActiveBinding: hook.getActiveBinding,
    isBrandedSyntheticBinding: hook.isBrandedSyntheticBinding
  });
  syntheticTestHookLocked = true;
}

export function isForbiddenNonproductionProjectRef(ref) {
  return typeof ref === "string" && PRIVATE_FORBIDDEN_PROJECT_REFS.includes(ref);
}

export function isAllowedCustomerAccountingRpc(name) {
  return typeof name === "string" && PRIVATE_ALLOWED_ACCOUNTING_RPCS.includes(name);
}

export function sha256Hex(value) {
  return createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

/**
 * Build Supabase PostgREST / Auth service headers compatible with both modern
 * opaque `sb_secret_*` keys (PostgREST 17.1+ gateway translation via `apikey` ONLY)
 * and legacy 3-part `service_role` JWTs (`apikey` + `Authorization: Bearer <jwt>`).
 * Never sends a non-JWT `sb_secret_*` string as a Bearer JWT token.
 */
export function buildSupabaseServiceHeaders(serviceKey, extraHeaders = {}) {
  const headers = { ...extraHeaders, apikey: serviceKey };
  if (parseJwtPayload(serviceKey) !== null) {
    headers.Authorization = `Bearer ${serviceKey}`;
  }
  return headers;
}

function isBrandedSyntheticBinding(binding) {
  return Boolean(syntheticTestHook && syntheticTestHook.isBrandedSyntheticBinding(binding));
}

function parseJwtPayload(token) {
  if (typeof token !== "string" || /\s/.test(token) || !token.startsWith("eyJ")) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part || !/^[A-Za-z0-9_-]+$/.test(part))) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload && typeof payload === "object" && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

function isProductionPublicKey(key) {
  if (typeof key !== "string" || /\s/.test(key)) return false;
  if (CANONICAL_PUBLISHABLE_KEY_RE.test(key)) return true;
  const payload = parseJwtPayload(key);
  return Boolean(payload && payload.role === "anon");
}

function isNonproductionPublicKey(key, projectRef) {
  if (typeof key !== "string" || /\s/.test(key)) return false;
  if (CANONICAL_PUBLISHABLE_KEY_RE.test(key)) {
    return key.length > "sb_publishable_".length;
  }
  const payload = parseJwtPayload(key);
  if (!payload || payload.role !== "anon") return false;
  if (typeof payload.ref !== "string" || payload.ref !== projectRef) return false;
  return !PRIVATE_FORBIDDEN_PROJECT_REFS.includes(payload.ref);
}

function isNonproductionServiceKey(key, projectRef) {
  if (typeof key !== "string" || /\s/.test(key)) return false;
  if (CANONICAL_SECRET_KEY_RE.test(key)) {
    return key.length > "sb_secret_".length;
  }
  const payload = parseJwtPayload(key);
  if (!payload || payload.role !== "service_role") return false;
  if (payload.ref !== undefined) {
    if (typeof payload.ref !== "string" || payload.ref !== projectRef) return false;
    if (PRIVATE_FORBIDDEN_PROJECT_REFS.includes(payload.ref)) return false;
  }
  return true;
}

function extractUrlIdentity(raw) {
  if (typeof raw !== "string") return { ref: null, origin: null, trimmedLower: "" };
  const trimmedLower = raw.trim().replace(/\/+$/, "").toLowerCase();
  if (!trimmedLower) return { ref: null, origin: null, trimmedLower: "" };
  try {
    const parsed = new URL(trimmedLower);
    const host = parsed.hostname.toLowerCase();
    const ref = host.endsWith(".supabase.co") ? host.slice(0, -".supabase.co".length) : null;
    return { ref, origin: parsed.origin.toLowerCase(), trimmedLower };
  } catch {
    const hostMatch = trimmedLower.match(/^([a-z0-9-]+)\.supabase\.co(?:\/|$)/);
    return {
      ref: hostMatch ? hostMatch[1] : null,
      origin: null,
      trimmedLower
    };
  }
}

function referencesForbiddenProject(raw) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  const info = extractUrlIdentity(raw);
  if (info.ref && PRIVATE_FORBIDDEN_PROJECT_REFS.includes(info.ref)) {
    return true;
  }
  for (const forbidden of PRIVATE_FORBIDDEN_PROJECT_REFS) {
    if (info.trimmedLower.includes(`${forbidden}.supabase.co`)) {
      return true;
    }
  }
  return false;
}

function collidesWithShopifyPreviewUrl(rawCandidate, rawShopifyUrl) {
  if (typeof rawCandidate !== "string" || typeof rawShopifyUrl !== "string") return false;
  if (!rawCandidate.trim() || !rawShopifyUrl.trim()) return false;
  const cand = extractUrlIdentity(rawCandidate);
  const shopify = extractUrlIdentity(rawShopifyUrl);
  if (cand.origin && shopify.origin && cand.origin === shopify.origin) return true;
  if (cand.ref && shopify.ref && cand.ref === shopify.ref) return true;
  return cand.trimmedLower === shopify.trimmedLower;
}

function candidateBindingFromOptions(options) {
  if (options && Object.prototype.hasOwnProperty.call(options, "reviewedBinding") && options.reviewedBinding !== undefined) {
    return options.reviewedBinding;
  }
  const storeBinding = syntheticTestHook ? syntheticTestHook.getActiveBinding() : undefined;
  if (storeBinding !== undefined) {
    return storeBinding;
  }
  return DEFAULT_REVIEWED_NONPRODUCTION_CUSTOMER_TARGET_BINDING;
}

export function validateReviewedBinding(binding, { purpose, projectRef, primaryUrl, pubKey = null, svcKey = null }) {
  if (binding === null || binding === undefined) {
    return { ok: false, reason: "customer_target_binding_unprovisioned" };
  }
  const isCommittedDefault =
    DEFAULT_REVIEWED_NONPRODUCTION_CUSTOMER_TARGET_BINDING !== null &&
    binding === DEFAULT_REVIEWED_NONPRODUCTION_CUSTOMER_TARGET_BINDING;
  if (!isCommittedDefault && !isBrandedSyntheticBinding(binding)) {
    return { ok: false, reason: "untrusted_binding_source" };
  }
  for (const forbiddenProp of FORBIDDEN_RAW_BINDING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(binding, forbiddenProp)) {
      return { ok: false, reason: "binding_must_pin_digests_only" };
    }
  }
  if (typeof binding.bindingId !== "string" || !BINDING_ID_RE.test(binding.bindingId)) {
    return { ok: false, reason: "invalid_binding_id" };
  }
  if (binding.environment !== "nonproduction" && binding.environment !== "preview") {
    return { ok: false, reason: "invalid_binding_environment" };
  }
  if (typeof binding.projectRef !== "string" || !PROJECT_REF_RE.test(binding.projectRef)) {
    return { ok: false, reason: "invalid_binding_project_ref" };
  }
  if (PRIVATE_FORBIDDEN_PROJECT_REFS.includes(binding.projectRef)) {
    return { ok: false, reason: "forbidden_nonproduction_project" };
  }
  const expectedBindingUrl = `https://${binding.projectRef}.supabase.co`;
  if (binding.supabaseUrl !== expectedBindingUrl) {
    return { ok: false, reason: "invalid_binding_url" };
  }
  if (!Array.isArray(binding.allowedPurposes) || binding.allowedPurposes.length === 0) {
    return { ok: false, reason: "invalid_binding_purposes" };
  }
  for (const listedPurpose of binding.allowedPurposes) {
    if (
      !PRIVATE_ALLOWED_PUBLIC_PURPOSES.includes(listedPurpose) &&
      !PRIVATE_ALLOWED_SERVICE_PURPOSES.includes(listedPurpose)
    ) {
      return { ok: false, reason: "unsupported_or_deferred_binding_purpose" };
    }
  }
  if (!binding.allowedPurposes.includes(purpose)) {
    return { ok: false, reason: "purpose_not_authorized_by_binding" };
  }
  if (binding.projectRef !== projectRef || binding.supabaseUrl !== primaryUrl) {
    return { ok: false, reason: "target_url_binding_mismatch" };
  }
  if (typeof binding.publishableKeySha256 !== "string" || !SHA256_HEX_RE.test(binding.publishableKeySha256)) {
    return { ok: false, reason: "invalid_binding_publishable_digest" };
  }
  const bindingAllowsService = binding.allowedPurposes.some((p) => PRIVATE_ALLOWED_SERVICE_PURPOSES.includes(p));
  if (bindingAllowsService || (binding.serviceKeySha256 !== undefined && binding.serviceKeySha256 !== null)) {
    if (
      typeof binding.serviceKeySha256 !== "string" ||
      !SHA256_HEX_RE.test(binding.serviceKeySha256) ||
      binding.serviceKeySha256 === binding.publishableKeySha256
    ) {
      return { ok: false, reason: "invalid_binding_service_digest" };
    }
  }
  if (pubKey !== null && sha256Hex(pubKey) !== binding.publishableKeySha256) {
    return { ok: false, reason: "publishable_key_binding_mismatch" };
  }
  if (svcKey !== null) {
    if (!binding.serviceKeySha256 || sha256Hex(svcKey) !== binding.serviceKeySha256) {
      return { ok: false, reason: "service_key_binding_mismatch" };
    }
  }

  const normalizedPurposes = [...new Set(binding.allowedPurposes)].sort();
  const policyDigest = sha256Hex(
    JSON.stringify({
      bindingId: binding.bindingId,
      environment: binding.environment,
      projectRef: binding.projectRef,
      supabaseUrl: binding.supabaseUrl,
      publishableKeySha256: binding.publishableKeySha256,
      serviceKeySha256: binding.serviceKeySha256 || null,
      allowedPurposes: normalizedPurposes
    })
  );

  return Object.freeze({
    ok: true,
    bindingId: binding.bindingId,
    policyDigest,
    projectRef: binding.projectRef,
    supabaseUrl: binding.supabaseUrl
  });
}

function evaluateNonproductionTarget(purpose, env = process.env, options = undefined) {
  if (PRIVATE_DEFERRED_PURPOSES.includes(purpose)) {
    return Object.freeze({ ok: false, reason: "deferred_purpose_denied" });
  }
  const isPublicPurpose = PRIVATE_ALLOWED_PUBLIC_PURPOSES.includes(purpose);
  const isServicePurpose = PRIVATE_ALLOWED_SERVICE_PURPOSES.includes(purpose);
  if (!isPublicPurpose && !isServicePurpose) {
    return Object.freeze({ ok: false, reason: "unsupported_purpose" });
  }
  if (isServicePurpose && env?.VERCEL_ENV !== "preview") {
    return Object.freeze({ ok: false, reason: "preview_environment_required" });
  }

  const rawPrimaryUrl = env?.MATCHLATCH_SUPABASE_URL;
  const rawLegacyUrl = env?.SUPABASE_URL;
  const rawShopifyUrl = env?.MATCHLATCH_SHOPIFY_PREVIEW_SUPABASE_URL;

  if (referencesForbiddenProject(rawPrimaryUrl) || referencesForbiddenProject(rawLegacyUrl)) {
    return Object.freeze({ ok: false, reason: "forbidden_nonproduction_project" });
  }
  if (
    collidesWithShopifyPreviewUrl(rawPrimaryUrl, rawShopifyUrl) ||
    collidesWithShopifyPreviewUrl(rawLegacyUrl, rawShopifyUrl)
  ) {
    return Object.freeze({ ok: false, reason: "shopify_catalog_target_collision" });
  }
  if (typeof env?.SUPABASE_ANON_KEY === "string" && env.SUPABASE_ANON_KEY !== "") {
    return Object.freeze({ ok: false, reason: "unsupported_legacy_anon_key_env" });
  }
  if (
    typeof env?.MATCHLATCH_SUPABASE_SERVICE_ROLE_KEY === "string" &&
    env.MATCHLATCH_SUPABASE_SERVICE_ROLE_KEY !== ""
  ) {
    return Object.freeze({ ok: false, reason: "unauthorized_awin_service_key_env" });
  }
  if (typeof rawPrimaryUrl !== "string" || rawPrimaryUrl === "") {
    return Object.freeze({ ok: false, reason: "missing_customer_url" });
  }
  if (/\s/.test(rawPrimaryUrl)) {
    return Object.freeze({ ok: false, reason: "noncanonical_customer_url" });
  }
  const urlMatch = CANONICAL_CUSTOMER_URL_RE.exec(rawPrimaryUrl);
  if (!urlMatch) {
    return Object.freeze({ ok: false, reason: "noncanonical_customer_url" });
  }
  const projectRef = urlMatch[1];
  if (PRIVATE_FORBIDDEN_PROJECT_REFS.includes(projectRef)) {
    return Object.freeze({ ok: false, reason: "forbidden_nonproduction_project" });
  }
  if (typeof rawLegacyUrl === "string" && rawLegacyUrl !== "" && rawLegacyUrl !== rawPrimaryUrl) {
    return Object.freeze({ ok: false, reason: "conflicting_legacy_supabase_url" });
  }

  const rawPubKey = env?.MATCHLATCH_SUPABASE_PUBLISHABLE_KEY;
  const rawLegacyPubKey = env?.SUPABASE_PUBLISHABLE_KEY;
  const hasAnyPubKey =
    (typeof rawPubKey === "string" && rawPubKey !== "") ||
    (typeof rawLegacyPubKey === "string" && rawLegacyPubKey !== "");

  let verifiedPubKey = null;
  if (isPublicPurpose || hasAnyPubKey || purpose === "admin_metrics") {
    if (typeof rawPubKey !== "string" || rawPubKey === "") {
      return Object.freeze({
        ok: false,
        reason: hasAnyPubKey ? "conflicting_legacy_publishable_key" : "missing_publishable_key"
      });
    }
    if (typeof rawLegacyPubKey === "string" && rawLegacyPubKey !== "" && rawLegacyPubKey !== rawPubKey) {
      return Object.freeze({ ok: false, reason: "conflicting_legacy_publishable_key" });
    }
    if (
      rawPubKey === PRODUCTION_FALLBACK_KEY ||
      (typeof env?.MATCHLATCH_SHOPIFY_PREVIEW_SERVICE_KEY === "string" &&
        env.MATCHLATCH_SHOPIFY_PREVIEW_SERVICE_KEY !== "" &&
        rawPubKey === env.MATCHLATCH_SHOPIFY_PREVIEW_SERVICE_KEY) ||
      (typeof env?.SUPABASE_SERVICE_ROLE_KEY === "string" &&
        env.SUPABASE_SERVICE_ROLE_KEY !== "" &&
        rawPubKey === env.SUPABASE_SERVICE_ROLE_KEY)
    ) {
      return Object.freeze({ ok: false, reason: "wrong_purpose_or_shared_key" });
    }
    if (!isNonproductionPublicKey(rawPubKey, projectRef)) {
      return Object.freeze({ ok: false, reason: "noncanonical_or_nonpublic_key" });
    }
    verifiedPubKey = rawPubKey;
  }

  let verifiedSvcKey = null;
  if (isServicePurpose) {
    const rawSvcKey = env?.SUPABASE_SERVICE_ROLE_KEY;
    if (typeof rawSvcKey !== "string" || rawSvcKey === "") {
      return Object.freeze({ ok: false, reason: "missing_service_key" });
    }
    if (
      rawSvcKey === PRODUCTION_FALLBACK_KEY ||
      rawSvcKey.startsWith("sb_publishable_") ||
      (typeof rawPubKey === "string" && rawPubKey !== "" && rawSvcKey === rawPubKey) ||
      (typeof rawLegacyPubKey === "string" && rawLegacyPubKey !== "" && rawSvcKey === rawLegacyPubKey) ||
      (typeof env?.MATCHLATCH_SHOPIFY_PREVIEW_SERVICE_KEY === "string" &&
        env.MATCHLATCH_SHOPIFY_PREVIEW_SERVICE_KEY !== "" &&
        rawSvcKey === env.MATCHLATCH_SHOPIFY_PREVIEW_SERVICE_KEY)
    ) {
      return Object.freeze({ ok: false, reason: "wrong_purpose_or_colliding_service_key" });
    }
    if (!isNonproductionServiceKey(rawSvcKey, projectRef)) {
      return Object.freeze({ ok: false, reason: "noncanonical_or_nonservice_key" });
    }
    verifiedSvcKey = rawSvcKey;
  }

  const candidateBinding = candidateBindingFromOptions(options);
  if (env?.VERCEL === "1" && candidateBinding !== DEFAULT_REVIEWED_NONPRODUCTION_CUSTOMER_TARGET_BINDING) {
    return Object.freeze({ ok: false, reason: "synthetic_test_binding_disallowed_in_vercel_runtime" });
  }
  const bindingCheck = validateReviewedBinding(candidateBinding, {
    purpose,
    projectRef,
    primaryUrl: rawPrimaryUrl,
    pubKey: verifiedPubKey,
    svcKey: verifiedSvcKey
  });
  if (!bindingCheck.ok) {
    return Object.freeze({ ok: false, reason: bindingCheck.reason });
  }

  if (isPublicPurpose) {
    return Object.freeze({
      ok: true,
      bindingId: bindingCheck.bindingId,
      policyDigest: bindingCheck.policyDigest,
      projectRef: bindingCheck.projectRef,
      url: rawPrimaryUrl,
      publishableKey: verifiedPubKey
    });
  }

  return Object.freeze({
    ok: true,
    bindingId: bindingCheck.bindingId,
    policyDigest: bindingCheck.policyDigest,
    projectRef: bindingCheck.projectRef,
    url: rawPrimaryUrl,
    serviceKey: verifiedSvcKey,
    purpose
  });
}

/**
 * Resolve browser authentication config (/api/auth-config).
 * Preserves Production defaults untouched when VERCEL_ENV === "production";
 * fails closed outside Production unless explicit canonical env + reviewed binding match.
 */
export function resolveBrowserCustomerAuthConfig(env = process.env, options = undefined) {
  if (env?.VERCEL_ENV === "production") {
    const url = (env.MATCHLATCH_SUPABASE_URL || env.SUPABASE_URL || PRODUCTION_FALLBACK_URL).trim();
    const key = (
      env.MATCHLATCH_SUPABASE_PUBLISHABLE_KEY ||
      env.SUPABASE_PUBLISHABLE_KEY ||
      PRODUCTION_FALLBACK_KEY
    ).trim();
    if (!/^https:\/\/[A-Za-z0-9.-]+\.supabase\.co$/.test(url) || !isProductionPublicKey(key)) {
      return { enabled: false };
    }
    return {
      enabled: true,
      url,
      publishableKey: key,
      passkeysEnabled: env.MATCHLATCH_PASSKEYS_ENABLED === "true"
    };
  }

  const resolved = evaluateNonproductionTarget("browser_public", env, options);
  if (!resolved.ok) {
    return { enabled: false };
  }
  return {
    enabled: true,
    url: resolved.url,
    publishableKey: resolved.publishableKey,
    passkeysEnabled: env?.MATCHLATCH_PASSKEYS_ENABLED === "true"
  };
}

/**
 * Resolve public (publishable-key only) server customer target (lib/catalog-server.mjs).
 * In Production (VERCEL_ENV === "production"), preserves the exact frozen
 * lib/catalog-server.mjs:6-9 predicate (canonical lowercase URL + startsWith('sb_publishable_')).
 * Outside Production, enforces strict canonical/digest/binding validation.
 */
export function resolveServerPublicCustomerTarget(env = process.env, options = undefined) {
  if (env?.VERCEL_ENV === "production") {
    const base = env.MATCHLATCH_SUPABASE_URL;
    const key = env.MATCHLATCH_SUPABASE_PUBLISHABLE_KEY;
    const urlMatch = typeof base === "string" ? CANONICAL_CUSTOMER_URL_RE.exec(base) : null;
    if (!urlMatch || typeof key !== "string" || !key.startsWith("sb_publishable_")) {
      return Object.freeze({ ok: false, reason: "production_public_target_unconfigured" });
    }
    return Object.freeze({
      ok: true,
      bindingId: "production-public-customer-target",
      policyDigest: sha256Hex(`production:${base}`),
      projectRef: urlMatch[1],
      url: base,
      publishableKey: key
    });
  }
  return evaluateNonproductionTarget("customer_public", env, options);
}

/**
 * Resolve privileged service-role server customer target for approved purposes only.
 */
export function resolveServerServiceCustomerTarget(purpose, env = process.env, options = undefined) {
  if (PRIVATE_DEFERRED_PURPOSES.includes(purpose)) {
    return Object.freeze({ ok: false, reason: "deferred_purpose_denied" });
  }
  if (!PRIVATE_ALLOWED_SERVICE_PURPOSES.includes(purpose)) {
    return Object.freeze({ ok: false, reason: "unsupported_purpose" });
  }
  return evaluateNonproductionTarget(purpose, env, options);
}

/**
 * Deferred/disabled feature target resolver (Awin catalog lookup, staff access & feed sync).
 */
export function resolveDeferredCustomerTarget(purpose, _env = process.env, _options = undefined) {
  return Object.freeze({
    ok: false,
    reason: PRIVATE_DEFERRED_PURPOSES.includes(purpose) ? "deferred_purpose_denied" : "unsupported_purpose"
  });
}
