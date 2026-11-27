// PROPOSED SOURCE-ONLY ADAPTER (Boundary Corrections R1, 2026-11-16) — BRIDGES catalog-server session() {user, token} TO checkout-v2.
export const CANONICAL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const BEARER_TOKEN_RE = /^[A-Za-z0-9._-]{50,5000}$/;

/**
 * Normalize a verified `{ user, token }` session envelope returned by `lib/catalog-server.mjs` `session(request)`
 * into the `{ id, userId, emailConfirmed, user, token }` contract expected by `handleCheckoutV2HttpRequest`.
 * Returns `null` (failing closed -> HTTP 401 UNAUTHENTICATED) for missing, unverified, malformed, or anonymous shapes.
 */
export function normalizeVerifiedCatalogSession(rawAccount, { requireConfirmedEmail = false } = {}) {
  if (!rawAccount || typeof rawAccount !== "object" || Array.isArray(rawAccount)) {
    return null;
  }

  const { user, token } = rawAccount;
  if (typeof token !== "string" || !BEARER_TOKEN_RE.test(token)) {
    return null;
  }
  if (!user || typeof user !== "object" || Array.isArray(user)) {
    return null;
  }
  if (typeof user.id !== "string") {
    return null;
  }

  const trimmedId = user.id.trim();
  if (!CANONICAL_UUID_RE.test(trimmedId)) {
    return null;
  }
  if (Boolean(user.is_anonymous) === true) {
    return null;
  }
  if (typeof user.app_metadata?.provider === "string" && user.app_metadata.provider.trim().toLowerCase() === "anonymous") {
    return null;
  }
  if (user.role !== undefined && user.role !== "authenticated") {
    return null;
  }
  if (user.aud !== undefined && user.aud !== "authenticated") {
    return null;
  }

  const emailConfirmed =
    typeof user.email_confirmed_at === "string" &&
    user.email_confirmed_at.trim().length > 0 &&
    Number.isFinite(Date.parse(user.email_confirmed_at));
  if (requireConfirmedEmail && !emailConfirmed) {
    return null;
  }

  const canonicalId = trimmedId.toLowerCase();
  return Object.freeze({
    id: canonicalId,
    userId: canonicalId,
    emailConfirmed,
    user: Object.freeze({ ...user, id: canonicalId }),
    token
  });
}

/**
 * Wrap `lib/catalog-server.mjs` `session(request)` (or an injected verifier with the same `{ user, token }` contract)
 * so checkout-v2 routes receive verified `{ id, userId, user, token }` identities without mutating catalog-server.mjs.
 */
export function createVerifiedCheckoutSessionVerifier(sessionResolver, options = {}) {
  if (typeof sessionResolver !== "function") {
    return async function unconfiguredVerifiedCheckoutSession() {
      return null;
    };
  }
  const adapterOptions = {
    requireConfirmedEmail: options?.requireConfirmedEmail === true
  };
  return async function verifyCheckoutSession(request) {
    let rawAccount = null;
    try {
      rawAccount = await sessionResolver(request);
    } catch {
      return null;
    }
    return normalizeVerifiedCatalogSession(rawAccount, adapterOptions);
  };
}
