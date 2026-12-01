import { createHash } from 'node:crypto';
import {
  resolveServerServiceCustomerTarget,
  buildSupabaseServiceHeaders
} from './customer-target-selector.mjs';

const windows = new Map();
const IP_TOKEN_RE = /^[0-9a-fA-F:.]{3,64}$/;

/**
 * SEC-09 Trusted Request Identity Resolver.
 * Never trusts caller-supplied leftmost `x-forwarded-for`.
 * Priority:
 *   1. Verified authenticated principal (`principalId`, e.g., Supabase user UUID)
 *   2. If `requirePrincipal === true`, NEVER falls back to IP (fails closed `missing_verified_principal`).
 *   3. Platform-validated Vercel edge client IP (`x-vercel-forwarded-for`, or `x-real-ip` when `x-vercel-id` is present)
 *   4. Explicit local test address (`remoteAddress`) ONLY outside hosted Vercel runtimes
 * On hosted Vercel runtimes (`VERCEL=1` / `VERCEL_ENV` preview|production), missing trusted identity fails closed.
 */
export function resolveTrustedRequestIdentity(
  request,
  { principalId = null, requirePrincipal = false, env = process.env, remoteAddress = null } = {}
) {
  if (typeof principalId === 'string' && principalId.trim().length > 0) {
    return Object.freeze({ ok: true, source: 'verified_principal', identity: `principal:${principalId.trim()}` });
  }
  if (requirePrincipal) {
    return Object.freeze({ ok: false, reason: 'missing_verified_principal' });
  }

  const headers = request?.headers;
  const getHeader = (name) => {
    if (!headers) return '';
    if (typeof headers.get === 'function') return String(headers.get(name) || '').trim();
    return String(headers[name] || headers[name.toLowerCase()] || '').trim();
  };

  const isHostedVercel = env?.VERCEL === '1' || env?.VERCEL_ENV === 'preview' || env?.VERCEL_ENV === 'production';

  // Vercel edge overwrites x-vercel-forwarded-for with the authoritative client IP.
  const vercelForwarded = getHeader('x-vercel-forwarded-for');
  if (vercelForwarded) {
    const hop = vercelForwarded.split(',').map((s) => s.trim()).filter(Boolean).pop() || '';
    if (IP_TOKEN_RE.test(hop)) {
      return Object.freeze({ ok: true, source: 'vercel_edge_ip', identity: `ip:${hop}` });
    }
  }

  const vercelId = getHeader('x-vercel-id');
  const realIp = getHeader('x-real-ip');
  if (vercelId && realIp && IP_TOKEN_RE.test(realIp)) {
    return Object.freeze({ ok: true, source: 'vercel_real_ip', identity: `ip:${realIp}` });
  }

  if (isHostedVercel) {
    return Object.freeze({ ok: false, reason: 'untrusted_or_missing_request_identity' });
  }

  if (typeof remoteAddress === 'string' && IP_TOKEN_RE.test(remoteAddress.trim())) {
    return Object.freeze({ ok: true, source: 'local_socket', identity: `local:${remoteAddress.trim()}` });
  }

  return Object.freeze({ ok: true, source: 'local_loopback', identity: 'local:loopback' });
}

export function buildRateLimitKey(bucket, identity) {
  return createHash('sha256').update(`${String(bucket)}:${String(identity)}`).digest('hex');
}

/**
 * Synchronous burst guard hardened against leftmost x-forwarded-for spoofing.
 * For protected/metered serverless endpoints in Preview/Production, call `allowRequestDurable`.
 */
export function allowRequest(request, bucket, limit = 60, options = {}) {
  const id = resolveTrustedRequestIdentity(request, options);
  if (!id.ok) return false;
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const windowMs = typeof options.windowMs === 'number' && options.windowMs > 0 ? options.windowMs : 60000;
  const key = buildRateLimitKey(bucket, id.identity);
  const row = windows.get(key);
  if (!row || row.until <= now) {
    if (windows.size >= 2048) windows.delete(windows.keys().next().value);
    windows.set(key, { count: 1, until: now + windowMs });
    return true;
  }
  row.count++;
  return row.count <= limit;
}

/**
 * Reset in-memory window cache (unit tests only).
 */
export function _resetInMemoryWindowsForTests() {
  windows.clear();
}

/**
 * SEC-09 Atomic Durable Rate Limiter (Fail-Closed on Missing Identity or Store Outage).
 * Uses atomic Postgres RPC `matchlatch_rate_limit_check` across instances and cold starts,
 * or an injected durable `store` adapter (`{ check(key, limit, windowSeconds) => { allowed, count, retryAfterSeconds } }`).
 */
export async function allowRequestDurable(
  request,
  bucket,
  limit = 60,
  {
    principalId = null,
    requirePrincipal = false,
    windowSeconds = 60,
    env = process.env,
    store = null,
    fetcher = globalThis.fetch,
    failClosed = true,
    remoteAddress = null
  } = {}
) {
  const id = resolveTrustedRequestIdentity(request, { principalId, requirePrincipal, env, remoteAddress });
  if (!id.ok) {
    return Object.freeze({
      allowed: false,
      status: id.reason === 'missing_verified_principal' ? 401 : 429,
      reason: id.reason,
      durable: false
    });
  }

  const key = buildRateLimitKey(bucket, id.identity);

  if (store && typeof store.check === 'function') {
    try {
      const res = await store.check(key, limit, windowSeconds);
      if (!res || typeof res.allowed !== 'boolean') {
        return Object.freeze({ allowed: !failClosed, status: 503, reason: 'invalid_rate_limit_store_response', durable: true });
      }
      return Object.freeze({
        allowed: res.allowed,
        status: res.allowed ? 200 : 429,
        reason: res.allowed ? 'ok' : 'rate_limit_exceeded',
        count: res.count ?? null,
        retryAfterSeconds: res.retryAfterSeconds ?? windowSeconds,
        identitySource: id.source,
        durable: true
      });
    } catch {
      return Object.freeze({
        allowed: !failClosed,
        status: 503,
        reason: 'rate_limit_store_unavailable',
        identitySource: id.source,
        durable: true
      });
    }
  }

  // Default durable backing: isolated customer Supabase atomic RPC (service_role only).
  const target = resolveServerServiceCustomerTarget('customer_accounting_rpc', env);
  if (!target.ok) {
    return Object.freeze({
      allowed: !failClosed,
      status: 503,
      reason: `rate_limit_target_unavailable:${target.reason}`,
      identitySource: id.source,
      durable: false
    });
  }

  try {
    const response = await fetcher(`${target.url}/rest/v1/rpc/matchlatch_rate_limit_check`, {
      method: 'POST',
      headers: buildSupabaseServiceHeaders(target.serviceKey, {
        'Content-Type': 'application/json'
      }),
      body: JSON.stringify({
        p_bucket_key: key,
        p_limit: limit,
        p_window_seconds: windowSeconds
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(4000)
    });
    if (!response.ok) {
      return Object.freeze({
        allowed: !failClosed,
        status: 503,
        reason: `rate_limit_rpc_http_${response.status}`,
        identitySource: id.source,
        durable: true
      });
    }
    const payload = await response.json();
    if (!payload || typeof payload.allowed !== 'boolean') {
      return Object.freeze({
        allowed: !failClosed,
        status: 503,
        reason: 'rate_limit_rpc_malformed',
        identitySource: id.source,
        durable: true
      });
    }
    return Object.freeze({
      allowed: payload.allowed,
      status: payload.allowed ? 200 : 429,
      reason: payload.allowed ? 'ok' : 'rate_limit_exceeded',
      count: payload.count ?? null,
      retryAfterSeconds: payload.retry_after_seconds ?? windowSeconds,
      identitySource: id.source,
      durable: true
    });
  } catch {
    return Object.freeze({
      allowed: !failClosed,
      status: 503,
      reason: 'rate_limit_rpc_unavailable',
      identitySource: id.source,
      durable: true
    });
  }
}
