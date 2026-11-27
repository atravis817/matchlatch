// PROPOSED SOURCE-ONLY MODULE (R9, 2026-11-16) — NOT EXECUTED, LIVE CHECKOUT DISABLED BY DEFAULT.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const ALLOWED_MOR_MODEL = 'RETAILER_MOR_OPTION_A';
export const CURRENCY_USD = 'USD';
export const MAX_LINE_QUANTITY = 25;
export const MAX_UNIT_CENTS = 2_000_000;
export const MIN_PLAUSIBLE_PROVIDER_TS_MS = 1_700_000_000_000;
export const SUPPORTED_REFUND_WINDOW_ANCHORS = Object.freeze(['CAPTURED_AT']);
export const ALLOWED_REFUND_POLICY_MODES = Object.freeze(['MANUAL', 'AUTOMATIC', 'THIRD_PARTY', 'UNKNOWN']);
export const REFUND_POLICY_PROVENANCE_VALUES = Object.freeze([
  'UNVERIFIED_DEFAULT',
  'LEGACY_UNVERIFIED_BACKFILL',
  'EXPLICIT_VERIFIED_PARTNER_POLICY'
]);
export const SUPPLIER_SETTLEMENT_PLANES = Object.freeze([
  'NOT_APPLICABLE',
  'UNOBSERVED_SUPPLIER',
  'SUPPLIER_DEBITED_ON_FULFILLMENT_REQUEST',
  'SUPPLIER_PENDING_RETAILER_BALANCE',
  'SUPPLIER_SETTLED',
  'SUPPLIER_REIMBURSEMENT_PENDING',
  'SUPPLIER_REIMBURSED',
  'SUPPLIER_PAYOUT_REVERSED'
]);
export const SUPPLIER_SETTLEMENT_PRECEDENCE = Object.freeze({
  NOT_APPLICABLE: 0,
  UNOBSERVED_SUPPLIER: 1,
  SUPPLIER_DEBITED_ON_FULFILLMENT_REQUEST: 2,
  SUPPLIER_PENDING_RETAILER_BALANCE: 3,
  SUPPLIER_SETTLED: 4,
  SUPPLIER_REIMBURSEMENT_PENDING: 5,
  SUPPLIER_REIMBURSED: 6,
  SUPPLIER_PAYOUT_REVERSED: 7
});
export const ALLOWED_PRE_CAPTURE_FULFILLMENT_CHANNELS = Object.freeze(['VERIFIED_MARKETPLACE_AUTH_FIRST']);
export const FORBIDDEN_STATUS_REPAIR_MUTATIONS = Object.freeze(['orderMarkAsPaid', 'markOrderAsPaid']);

export const CUSTOMER_MAX_BODY_BYTES = 20_000;
export const WEBHOOK_MAX_BODY_BYTES = 65_536;

export const ALLOWED_INTEGRATION_MODES = Object.freeze({
  SHOPIFY_STOREFRONT_V2: 'shopify_storefront_direct_partner_v2',
  PARTNER_PSP_AUTHORIZED: 'partner_authorized_direct_order_psp_slot',
  SHOPIFY_UCP_FUTURE: 'shopify_ucp_universal_frame_future',
  ADS_ONLY_REDIRECT: 'ads_only_catalog_redirect',
  DEFERRED_AWIN: 'deferred_awin'
});

// Fixed RFC 9562 application namespace UUID for MATCHLATCH deterministic v5 identifiers.
const MATCHLATCH_UUID_NAMESPACE_BYTES = Buffer.from('c9e2d8a47b1f4c3a9e5d1a2b3c4d5e6f', 'hex');
const CANONICAL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STRICT_BASE64_SHA256_RE = /^[A-Za-z0-9+/]{43}=$/;
const STRICT_HEX_EVEN_RE = /^(?:[0-9a-f]{2})+$/i;
const STRICT_ISO8601_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const FORBIDDEN_PRIVACY_EXACT_KEYS = new Set([
  'raw_payload',
  'rawpayload',
  'provider_checkout_token',
  'providercheckouttoken',
  'rawcheckouttoken',
  'raw_cart_key',
  'rawcartkey',
  'owner_subject_hmac',
  'ownersubjecthmac',
  'webhook_secret',
  'webhooksecret',
  'client_secret',
  'clientsecret',
  'access_token',
  'accesstoken',
  'storefront_access_token',
  'storefrontaccesstoken',
  'checkout_url',
  'checkouturl',
  'rawheaders',
  'raw_headers',
  'line_items',
  'selected_delivery',
  'address1',
  'address2',
  'destination_snapshot',
  'destinationsnapshot',
  'supplier_settlement_plane',
  'suppliersettlementplane',
  'supplier_shipping_cost_cents',
  'suppliershippingcostcents',
  'supplier_shipping_liability_state',
  'suppliershippingliabilitystate',
  'retailer_shipping_subsidy_cents',
  'retailershippingsubsidycents',
  'net_shipping_margin_cents',
  'netshippingmargincents',
  'shipping_economics',
  'shippingeconomics',
  'shared_provider_refund_idempotency_verified',
  'sharedproviderrefundidempotencyverified',
  'refund_policy_mode_provenance',
  'refundpolicymodeprovenance',
  'dispatch_fencing_epoch',
  'dispatchfencingepoch',
  'last_reconciled_fencing_epoch',
  'lastreconciledfencingepoch',
  'anomalies',
  'anomaly_flags',
  'anomalyflags'
]);

const FORBIDDEN_SECRET_VALUE_PATTERNS = [
  /tok_live_/i,
  /shpat_/i,
  /sb_secret_/i,
  /gid:\/\/shopify\/Cart\//i,
  /\/checkouts\/cn\//i,
  /[?&](?:key|token|access_token|checkout_token|client_secret)=/i,
  /postgres(?:ql)?:\/\//i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\bsk_(?:live|test)_/i,
  /\bwhsec_/i,
  /matchlatch_checkout_secret_bindings/i
];

export function containsForbiddenSecretText(text) {
  if (typeof text !== 'string' || !text) {
    return false;
  }
  return FORBIDDEN_SECRET_VALUE_PATTERNS.some(re => re.test(text));
}

export const SAFE_PUBLIC_ERROR_CODES = Object.freeze(
  new Set([
    'ACTIVE_EXECUTION_LEASE_CONFLICT',
    'ADJUSTMENT_NOT_FOUND',
    'ADJUSTMENT_SCOPE_MISMATCH',
    'AMOUNT_EXCEEDS_MAX_BOUND',
    'ATTEMPT_HAS_EXECUTED_OR_INFLIGHT_LEGS',
    'ATTEMPT_NOT_FOUND',
    'ATTEMPT_NOT_MUTABLE_FOR_REQUOTE',
    'ATTEMPT_RETENTION_LOCKED',
    'AUTOMATIC_REFUND_POLICY_HOLDS_LOCAL_DISPATCH',
    'AWIN_CHECKOUT_DEFERRED',
    'CANCEL_AFTER_REFUND_FORBIDDEN',
    'CANCEL_VOID_AMOUNT_MISMATCH',
    'CHECKOUT_LIVE_CAPABILITY_DISABLED',
    'CHECKOUT_PREVIEW_ONLY',
    'CONCURRENT_ADJUSTMENT_DISPATCH_IN_PROGRESS',
    'CONCURRENT_LEG_STATE_CONFLICT',
    'CONCURRENT_STATE_CONFLICT',
    'CONSENT_COMPLETENESS_VIOLATION',
    'CONSENT_REQUIRES_AUTHORITATIVE_TAX',
    'CONSENT_TOTAL_MISMATCH',
    'CROSS_ATTEMPT_BUNDLE_MISMATCH',
    'CROSS_ATTEMPT_OR_UNKNOWN_LEG',
    'CROSS_ORIGIN_FORBIDDEN',
    'CROSS_USER_CONSENT_DENIED',
    'CROSS_USER_DELIVERY_DENIED',
    'CROSS_USER_EXECUTION_DENIED',
    'CROSS_USER_OR_UNAVAILABLE_READ',
    'CROSS_USER_RECONCILE_DENIED',
    'CROSS_USER_REFUND_DENIED',
    'CROSS_USER_RETENTION_DENIED',
    'CUMULATIVE_REFUND_EXCEEDS_LEG_COMPONENT',
    'DELIVERY_DESTINATION_MISMATCH',
    'DESTINATION_HASH_MISMATCH',
    'DESTINATION_REQUIRED_FOR_DELIVERY_REQUOTE',
    'DUPLICATE_CONSENTED_LEG',
    'DUPLICATE_DELIVERY_HANDLE',
    'DUPLICATE_REQUEST_VARIANT',
    'ECONOMIC_ADJUSTMENT_AMOUNT_MISMATCH',
    'EMPTY_BASKET',
    'EMPTY_CONSENTED_LEGS',
    'EMPTY_REQUEST_ITEMS',
    'EXPIRED_AUTHORIZATION_BLOCKS_FULFILLMENT',
    'EXPLICIT_CONSENT_REQUIRED',
    'EXPLICIT_PARTIAL_CONSENT_REQUIRED',
    'FALSE_FINAL_MARGIN_CLAIM_REJECTED',
    'FORBIDDEN_ORDER_MARK_AS_PAID_REPAIR',
    'FULFILLMENT_HOLD_ACTIVE',
    'FULL_REFUND_AMOUNT_MISMATCH',
    'FUTURE_PROVIDER_TIMESTAMP_REJECTED',
    'HYPOTHETICAL_MARKETPLACE_COLLECTIVE_UNVERIFIED',
    'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
    'IMMUTABLE_ADJUSTMENT_STATUS_TRANSITION',
    'IMMUTABLE_PROVIDER_REFUND_ID',
    'IMMUTABLE_RECORD_VIOLATION',
    'IMPLAUSIBLE_PROVIDER_TIMESTAMP_REJECTED',
    'INCOMPLETE_DELIVERY_RATES',
    'INVALID_ADJUSTMENT_UUID',
    'INVALID_ATTEMPT_UUID',
    'INVALID_CART_ITEM_ID',
    'INVALID_CENTS',
    'INVALID_CONSENT_UUID',
    'INVALID_CONTENT_LENGTH',
    'INVALID_DELIVERY_GROUP_ID',
    'INVALID_DELIVERY_HANDLE',
    'INVALID_DELIVERY_PRICE_CENTS',
    'INVALID_DELIVERY_TITLE',
    'INVALID_DESTINATION',
    'INVALID_DESTINATION_APARTMENT',
    'INVALID_DESTINATION_STREET',
    'INVALID_DISCLOSURE_VERSION',
    'INVALID_ECONOMIC_ADJUSTMENT_KEY',
    'INVALID_EXPECTED_TOTAL_CENTS',
    'INVALID_IDEMPOTENCY_KEY',
    'INVALID_INTEGER',
    'INVALID_INTENT_UUID',
    'INVALID_JSON',
    'INVALID_JSON_OBJECT',
    'INVALID_LEASE_DURATION',
    'INVALID_LEASE_OWNER',
    'INVALID_LEG_STATE_TRANSITION',
    'INVALID_LEG_TOTAL',
    'INVALID_LEG_UUID',
    'INVALID_LINE_QUANTITY',
    'INVALID_MAX_BYTES',
    'INVALID_MERCHANDISE_REFUND_CENTS',
    'INVALID_MERCHANT_REFUND_POLICY_MODE',
    'INVALID_MONETARY_AMOUNT',
    'INVALID_PARTNER_ID',
    'INVALID_PRODUCT_ID',
    'INVALID_PROVIDER_AVAILABILITY_FIELDS',
    'INVALID_QUOTED_UNIT_CENTS',
    'INVALID_QUOTE_REVISION',
    'INVALID_RECONCILE_CAPTURE_FLAG',
    'INVALID_REFUND_KIND',
    'INVALID_REFUND_WEBHOOK_AMOUNT',
    'INVALID_REQUEST_UNIT_CENTS',
    'INVALID_REQUEST_URL',
    'INVALID_RETENTION_EXPIRY',
    'INVALID_SHIPPING_REFUND_CENTS',
    'INVALID_SHIPPING_SUBSIDY_CONFIGURATION',
    'INVALID_STRING',
    'INVALID_TAX_CENTS',
    'INVALID_TAX_REFUND_CENTS',
    'INVALID_UNIT_CENTS',
    'INVALID_USER_UUID',
    'INVALID_UUID',
    'INVALID_VARIANT_ID',
    'INVALID_WEBHOOK_HMAC',
    'INVALID_WEBHOOK_LEG_UUID',
    'INVALID_WEBHOOK_PAYLOAD',
    'INVALID_WEBHOOK_PAYLOAD_HASH',
    'LEG_NOT_ELIGIBLE_FOR_SUBMISSION',
    'LEG_NOT_ELIGIBLE_FOR_VOID_OR_REFUND',
    'LEG_NOT_FOUND',
    'LEG_NOT_IN_CONSENT_SNAPSHOT',
    'LEG_NOT_MUTABLE_FOR_DELIVERY',
    'LEG_NOT_RECONCILABLE',
    'MERCHANT_POLICY_DISALLOWS_CANCEL_VOID',
    'MERCHANT_POLICY_DISALLOWS_PARTIAL_REFUND',
    'MERCHANT_POLICY_DISALLOWS_SHIPPING_REFUND',
    'METHOD_NOT_ALLOWED',
    'MISSING_MERCHANT_REFUND_POLICY',
    'MISSING_OR_INVALID_PROVIDER_CART_ID',
    'MISSING_PAYOUT_REFERENCE',
    'MISSING_PROVIDER_EVENT_ID',
    'MISSING_PROVIDER_ORDER_ID',
    'MISSING_PROVIDER_PAYMENT_ID',
    'MISSING_PROVIDER_QUOTE',
    'MISSING_QUOTED_VARIANT',
    'MISSING_RAW_BODY_BYTES',
    'MISSING_RECONCILE_CONTEXT',
    'MISSING_REQUEST_NONCE',
    'MISSING_SHOP_DOMAIN',
    'MISSING_SUBMISSION_CONTEXT',
    'MISSING_SUBMISSION_INTENT_FOR_RECONCILE',
    'MISSING_TARGET_LEG',
    'MISSING_VERIFIED_REFUND_WINDOW_ANCHOR',
    'MISSING_WEBHOOK_SECRET',
    'MISSING_WEBHOOK_TOPIC',
    'MOR_MODEL_REQUIRES_EXPLICIT_OWNER_CHANGE_APPROVAL',
    'MULTI_OR_EMPTY_DELIVERY_GROUPS_UNSUPPORTED',
    'NON_AUTHORITATIVE_TAX_REJECTED',
    'NON_OPEN_FULFILLMENT_ORDER_BLOCKED',
    'NO_DELIVERY_OPTIONS_AVAILABLE',
    'NO_PURCHASABLE_LEGS',
    'PAGINATED_PROVIDER_QUOTE_INCOMPLETE',
    'PARTIAL_LEG_DROP_REQUIRES_REQUOTE',
    'PARTNER_ADVERTISING_ONLY_NO_CHECKOUT_RIGHTS',
    'PARTNER_CANCEL_CAPABILITY_UNVERIFIED',
    'PARTNER_CHANNEL_PROVISIONING_UNVERIFIED',
    'PARTNER_CHECKOUT_CAPABILITY_REVOKED',
    'PARTNER_NOT_FOUND',
    'PARTNER_ORDER_CAPABILITY_UNVERIFIED',
    'PARTNER_POLICY_DRIFT_REQUIRES_REQUOTE',
    'PARTNER_REFUND_CAPABILITY_UNVERIFIED',
    'PENDING_ADJUSTMENTS_BLOCK_FULL_REFUND',
    'POST_CONSENT_SHIPPING_DRIFT_REJECTED',
    'PRIVACY_OR_SECRET_LEAK_BLOCKED',
    'PROVIDER_OPTION_MISMATCH',
    'PROVIDER_PRODUCT_MISMATCH',
    'PROVIDER_QUANTITY_MISMATCH',
    'PROVIDER_QUOTE_LINE_MULTISET_MISMATCH',
    'PROVIDER_QUOTE_MERCHANT_MISMATCH',
    'PROVIDER_VARIANT_MISMATCH',
    'QUOTE_DESTINATION_MISMATCH',
    'QUOTE_EXPIRED',
    'RATE_LIMITED',
    'RECONCILE_AMOUNT_MISMATCH',
    'RECONCILE_CANNOT_DOWNGRADE_CAPTURED_PAYMENT',
    'RECONCILE_CAPTURE_TIMESTAMP_CONFLICT',
    'RECONCILE_CURRENCY_MISMATCH',
    'RECONCILE_FORBIDDEN_IN_TERMINAL_OR_REFUND_STATE',
    'RECONCILE_IDENTITY_MISMATCH',
    'RECONCILE_INTENT_MISMATCH',
    'RECONCILE_ORDER_ID_CONFLICT',
    'RECONCILE_PAYMENT_ID_CONFLICT',
    'RECONCILIATION_REQUIRED_BEFORE_RETRY',
    'REFUND_OWNED_BY_THIRD_PARTY_POLICY',
    'REFUND_WINDOW_EXPIRED',
    'REQUEST_TOO_LARGE',
    'RETAINED_CART_ACK_MISMATCH',
    'RETENTION_POLICY_DECISION_REQUIRED',
    'SETTLEMENT_WITHOUT_CAPTURED_PAYMENT',
    'SHIPPING_PROFILE_DRIFT_REQUIRES_REQUOTE',
    'STALE_CONSENT_REVISION',
    'STALE_FENCING_EPOCH',
    'STALE_OR_MISSING_QUOTE_SNAPSHOT',
    'SUBMISSION_INTENT_INVARIANT_MISMATCH',
    'SUBMISSION_INTENT_SCOPE_MISMATCH',
    'SUBMIT_OUTCOME_AMOUNT_MISMATCH',
    'SUBMIT_OUTCOME_CURRENCY_MISMATCH',
    'SUBMIT_OUTCOME_INTENT_MISMATCH',
    'SUBMIT_OUTCOME_MERCHANT_OR_LEG_MISMATCH',
    'SUBMIT_OUTCOME_ORDER_ID_CONFLICT',
    'SUBMIT_OUTCOME_PAYMENT_ID_CONFLICT',
    'SUPPLIER_REIMBURSEMENT_NOT_CUSTOMER_REFUND',
    'UNAUTHENTICATED',
    'UNAVAILABLE_DELIVERY_RATE_REJECTED',
    'UNCONSENTED_SHIPPING_SURCHARGE_FORBIDDEN',
    'UNKNOWN_CHECKOUT_ACTION',
    'UNKNOWN_DELIVERY_OPTION',
    'UNKNOWN_PARTNER',
    'UNKNOWN_REFUND_POLICY_BLOCKS_DISPATCH',
    'UNRECOGNIZED_RECONCILE_OUTCOME',
    'UNRECOGNIZED_SUBMIT_OUTCOME',
    'UNSAFE_MERCHANT_URL',
    'UNSUPPORTED_CURRENCY_OR_COUNTRY',
    'UNSUPPORTED_DELIVERY_CURRENCY',
    'UNSUPPORTED_MEDIA_TYPE',
    'UNSUPPORTED_OR_INVALID_US_DESTINATION',
    'UNSUPPORTED_PRE_CAPTURE_FULFILLMENT_CHANNEL',
    'UNSUPPORTED_PROVIDER_CURRENCY',
    'UNSUPPORTED_REFUND_WINDOW_ANCHOR',
    'UNSUPPORTED_WEBHOOK_PROVIDER',
    'UNSUPPORTED_WEBHOOK_REFUND_CURRENCY',
    'UNVERIFIED_REFUND_TRANSACTION_STATUS',
    'UNVERIFIED_ZERO_DELIVERY_RATE_REJECTED',
    'VOID_REQUIRES_UNCAPTURED_AUTHORIZATION',
    'WEBHOOK_CAPTURE_TIMESTAMP_CONFLICT',
    'WEBHOOK_CORRELATION_REQUIRED',
    'WEBHOOK_LEG_MISMATCH',
    'WEBHOOK_ORDER_ID_CONFLICT',
    'WEBHOOK_REFUND_AMOUNT_CONFLICT',
    'ZERO_REFUND_REQUEST'
  ])
);

export class CheckoutDomainError extends Error {
  constructor(code, message, httpStatus = 400, details = {}) {
    super(message);
    this.name = 'CheckoutDomainError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = Object.freeze({ ...details });
    if (details.beforeProviderAcceptance === true) {
      this.beforeProviderAcceptance = true;
    }
  }
}

export function isSafePublicCheckoutDomainError(err) {
  return (
    err instanceof CheckoutDomainError &&
    typeof err.code === 'string' &&
    SAFE_PUBLIC_ERROR_CODES.has(err.code) &&
    Number.isInteger(err.httpStatus) &&
    err.httpStatus >= 400 &&
    err.httpStatus < 600 &&
    err.httpStatus !== 500 &&
    typeof err.message === 'string' &&
    err.message.length > 0 &&
    err.message.length <= 240 &&
    !containsForbiddenSecretText(err.message)
  );
}

export function fail(code, message, httpStatus = 400, details = {}) {
  throw new CheckoutDomainError(code, message, httpStatus, details);
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacSha256Hex(secret, value) {
  if (typeof secret !== 'string' || !secret.length) {
    fail('MISSING_HMAC_SECRET', 'HMAC secret must be a non-empty string.', 500);
  }
  return createHmac('sha256', secret).update(value).digest('hex');
}

export function hmacSha256Base64(secret, value) {
  if (typeof secret !== 'string' || !secret.length) {
    fail('MISSING_HMAC_SECRET', 'HMAC secret must be a non-empty string.', 500);
  }
  return createHmac('sha256', secret).update(value).digest('base64');
}

export function verifyHmacSha256Base64(secret, rawBodyBytes, providedBase64) {
  if (typeof secret !== 'string' || !secret.length) {
    return false;
  }
  if (!rawBodyBytes || (typeof rawBodyBytes !== 'string' && !Buffer.isBuffer(rawBodyBytes) && !(rawBodyBytes instanceof Uint8Array))) {
    return false;
  }
  if (typeof providedBase64 !== 'string' || !STRICT_BASE64_SHA256_RE.test(providedBase64)) {
    return false;
  }
  const providedBuf = Buffer.from(providedBase64, 'base64');
  if (providedBuf.length !== 32 || providedBuf.toString('base64') !== providedBase64) {
    return false;
  }
  const expectedBuf = createHmac('sha256', secret).update(rawBodyBytes).digest();
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

export function safeTimingEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  if (!STRICT_HEX_EVEN_RE.test(a) || !STRICT_HEX_EVEN_RE.test(b) || a.length !== b.length) {
    return false;
  }
  const bufA = Buffer.from(a.toLowerCase(), 'hex');
  const bufB = Buffer.from(b.toLowerCase(), 'hex');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function formatUuidBytes(bytes) {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Generates an RFC 9562 Section 5.5 deterministic UUIDv5 formatted for PostgreSQL uuid columns.
 */
export function deterministicUuid(namespaceTag, ...parts) {
  if (typeof namespaceTag !== 'string' || !namespaceTag.trim()) {
    fail('INVALID_UUID_NAMESPACE', 'deterministicUuid requires a non-empty namespaceTag.', 500);
  }
  const canonicalName = JSON.stringify([namespaceTag, ...parts.map(p => (p === undefined ? null : p))]);
  const digest = createHash('sha1')
    .update(MATCHLATCH_UUID_NAMESPACE_BYTES)
    .update(Buffer.from(canonicalName, 'utf8'))
    .digest();
  const out = Buffer.from(digest.subarray(0, 16));
  out[6] = (out[6] & 0x0f) | 0x50;
  out[8] = (out[8] & 0x3f) | 0x80;
  return formatUuidBytes(out);
}

export function isCanonicalUuid(value) {
  return typeof value === 'string' && CANONICAL_UUID_RE.test(value);
}

export function assertCanonicalUuid(value, code = 'INVALID_UUID', message = 'Value must be a canonical RFC 9562 UUID.') {
  if (!isCanonicalUuid(value)) {
    fail(code, message, 400, { valueType: typeof value });
  }
  return value.toLowerCase();
}

export function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  if (Buffer.isBuffer(obj) || ArrayBuffer.isView(obj)) {
    return obj;
  }
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return Object.freeze(obj);
}

export function assertNonEmptyString(value, code = 'INVALID_STRING', message = 'Expected non-empty string.', maxLen = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLen) {
    fail(code, message, 400, { maxLen });
  }
  return value.trim();
}

export function assertValidLeaseOwner(leaseOwner) {
  if (
    typeof leaseOwner !== 'string' ||
    leaseOwner.trim().length === 0 ||
    leaseOwner !== leaseOwner.trim() ||
    leaseOwner.length > 128
  ) {
    fail('INVALID_LEASE_OWNER', 'leaseOwner must be a non-empty trimmed string <= 128 chars.', 400);
  }
  return leaseOwner;
}

export function normalizeVerifiedProviderTimestampMs(
  rawValue,
  { nowMs, minBoundMs = MIN_PLAUSIBLE_PROVIDER_TS_MS, fieldName = 'providerTimestamp' } = {}
) {
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return null;
  }
  let tsMs = null;
  if (typeof rawValue === 'number') {
    if (!Number.isInteger(rawValue) || !Number.isSafeInteger(rawValue) || rawValue <= 0) {
      fail('IMPLAUSIBLE_PROVIDER_TIMESTAMP_REJECTED', `${fieldName} is not a valid provider timestamp.`, 422, { fieldName });
    }
    tsMs = rawValue;
  } else if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (!STRICT_ISO8601_TS_RE.test(trimmed)) {
      fail('IMPLAUSIBLE_PROVIDER_TIMESTAMP_REJECTED', `${fieldName} is not a valid ISO-8601 provider timestamp.`, 422, { fieldName });
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isInteger(parsed) || !Number.isSafeInteger(parsed) || parsed <= 0) {
      fail('IMPLAUSIBLE_PROVIDER_TIMESTAMP_REJECTED', `${fieldName} is not a valid provider timestamp.`, 422, { fieldName });
    }
    tsMs = parsed;
  } else {
    fail('IMPLAUSIBLE_PROVIDER_TIMESTAMP_REJECTED', `${fieldName} has unsupported timestamp type.`, 422, { fieldName });
  }

  const floorMs =
    Number.isInteger(minBoundMs) && minBoundMs > MIN_PLAUSIBLE_PROVIDER_TS_MS
      ? minBoundMs
      : MIN_PLAUSIBLE_PROVIDER_TS_MS;
  if (tsMs < floorMs) {
    fail(
      'IMPLAUSIBLE_PROVIDER_TIMESTAMP_REJECTED',
      `${fieldName} (${tsMs}) precedes plausible lower bound (${floorMs}).`,
      422,
      { fieldName, tsMs, floorMs }
    );
  }
  if (!Number.isInteger(nowMs) || tsMs > nowMs) {
    fail(
      'FUTURE_PROVIDER_TIMESTAMP_REJECTED',
      `${fieldName} (${tsMs}) cannot be in the future relative to current clock (${nowMs}).`,
      422,
      { fieldName, tsMs, nowMs }
    );
  }
  return tsMs;
}

export function assertSafeNonNegInt(value, code = 'INVALID_INTEGER', message = 'Expected safe non-negative integer.') {
  if (!Number.isInteger(value) || value < 0 || !Number.isSafeInteger(value)) {
    fail(code, message, 400, { receivedType: typeof value });
  }
  return value;
}

export function assertIntegerCents(value, code = 'INVALID_CENTS', message = 'Expected non-negative integer USD cents.') {
  assertSafeNonNegInt(value, code, message);
  if (value > MAX_UNIT_CENTS * MAX_LINE_QUANTITY * 20) {
    fail('AMOUNT_EXCEEDS_MAX_BOUND', 'Integer cent value exceeds safe domain ceiling.', 400);
  }
  return value;
}

export function assertValidQuantity(quantity) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) {
    fail('INVALID_LINE_QUANTITY', `Line quantity must be an integer between 1 and ${MAX_LINE_QUANTITY}.`, 400, { quantity });
  }
  return quantity;
}

/**
 * Parses a bounded raw request body stream fail-closed to 413 REQUEST_TOO_LARGE
 * even when Content-Length is omitted or understated.
 */
export async function readBoundedRawBytes(request, maxBytes) {
  assertSafeNonNegInt(maxBytes, 'INVALID_MAX_BYTES', 'maxBytes must be a non-negative integer.');
  const contentLengthHeader = request?.headers?.get?.('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined && String(contentLengthHeader).trim() !== '') {
    if (!/^\d+$/.test(String(contentLengthHeader).trim())) {
      fail('INVALID_CONTENT_LENGTH', 'Malformed Content-Length header.', 400);
    }
    const declared = Number(String(contentLengthHeader).trim());
    if (!Number.isSafeInteger(declared) || declared > maxBytes) {
      fail('REQUEST_TOO_LARGE', `Request body exceeds maximum bound of ${maxBytes} bytes.`, 413, { maxBytes });
    }
  }

  if (request?.body && typeof request.body.getReader === 'function') {
    const reader = request.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel('MAX_BYTES_EXCEEDED').catch(() => {});
        fail('REQUEST_TOO_LARGE', `Request body stream exceeded maximum bound of ${maxBytes} bytes.`, 413, { maxBytes });
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks, totalBytes);
  }

  if (typeof request?.arrayBuffer === 'function') {
    const buf = Buffer.from(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      fail('REQUEST_TOO_LARGE', `Request body exceeded maximum bound of ${maxBytes} bytes.`, 413, { maxBytes });
    }
    return buf;
  }

  return Buffer.alloc(0);
}

export function sanitizeCustomerUrl(rawUrl, { allowedHosts = [], checkout = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return '';
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return '';
  }
  const host = parsed.hostname.toLowerCase();
  if (allowedHosts.length > 0 && !allowedHosts.map(h => h.toLowerCase()).includes(host)) {
    return '';
  }
  if (checkout && (/\/checkouts?\//i.test(parsed.pathname) || parsed.searchParams.has('key'))) {
    return '';
  }
  if (parsed.searchParams.has('key') || parsed.searchParams.has('token')) {
    return '';
  }
  return parsed.toString();
}

export function assertPrivacySafeObject(value, path = '$', seen = new WeakSet()) {
  if (value === null || value === undefined) {
    return true;
  }
  if (typeof value === 'string') {
    for (const pattern of FORBIDDEN_SECRET_VALUE_PATTERNS) {
      if (pattern.test(value)) {
        fail('PRIVACY_OR_SECRET_LEAK_BLOCKED', `Blocked restricted secret/token string pattern at ${path}.`, 500, { path });
      }
    }
    return true;
  }
  if (typeof value !== 'object') {
    return true;
  }
  if (seen.has(value)) {
    return true;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertPrivacySafeObject(value[i], `${path}[${i}]`, seen);
    }
    return true;
  }
  for (const [k, v] of Object.entries(value)) {
    const lowerKey = k.toLowerCase();
    if (FORBIDDEN_PRIVACY_EXACT_KEYS.has(lowerKey)) {
      fail('PRIVACY_OR_SECRET_LEAK_BLOCKED', `Forbidden secret/internal key "${k}" at ${path}.${k}.`, 500, { key: k, path });
    }
    assertPrivacySafeObject(v, `${path}.${k}`, seen);
  }
  return true;
}

export function assertOptionAMorEnforced(partnerRecord) {
  if (!partnerRecord || typeof partnerRecord !== 'object') {
    fail('PARTNER_NOT_FOUND', 'Partner record is required.', 400);
  }
  if (partnerRecord.morModel !== ALLOWED_MOR_MODEL) {
    fail(
      'MOR_MODEL_REQUIRES_EXPLICIT_OWNER_CHANGE_APPROVAL',
      `Partner "${partnerRecord.partnerId || 'unknown'}" attempts MoR model "${partnerRecord.morModel}", violating Retailer-MoR Option A.`,
      409,
      { partnerId: partnerRecord.partnerId, morModel: partnerRecord.morModel }
    );
  }
  return true;
}

const STATUS_REPAIR_FIELD_NAMES = [
  'repairMutation',
  'mutationName',
  'paymentSource',
  'statusRepairVia',
  'source_name',
  'gateway'
];

export function assertNoForbiddenStatusRepairMutation(candidate, contextLabel = 'providerPayload') {
  if (!candidate || typeof candidate !== 'object') {
    return true;
  }
  const forbiddenLower = new Set(FORBIDDEN_STATUS_REPAIR_MUTATIONS.map(m => m.toLowerCase()));
  const matchedField = STATUS_REPAIR_FIELD_NAMES.some(field => {
    const val = candidate[field];
    return typeof val === 'string' && forbiddenLower.has(val.trim().toLowerCase());
  });
  if (matchedField || candidate.usedOrderMarkAsPaid === true || candidate.manualStatusRepair === true) {
    fail(
      'FORBIDDEN_ORDER_MARK_AS_PAID_REPAIR',
      'orderMarkAsPaid creates a sale or captures authorization depending on state and must never be used as status repair or to break a wait cycle.',
      422,
      { contextLabel }
    );
  }
  return true;
}

export function resolveRefundPolicyMode(rawMode, { partnerId = null } = {}) {
  if (rawMode === undefined || rawMode === null || (typeof rawMode === 'string' && rawMode.trim() === '')) {
    return 'UNKNOWN';
  }
  if (typeof rawMode !== 'string' || !ALLOWED_REFUND_POLICY_MODES.includes(rawMode)) {
    fail(
      'INVALID_MERCHANT_REFUND_POLICY_MODE',
      `Partner "${partnerId || 'unknown'}" specifies unsupported refundPolicy.policyMode "${rawMode}".`,
      422,
      { partnerId, policyMode: rawMode }
    );
  }
  return rawMode;
}

export function resolveRefundPolicyOwnership(refundPolicy, { partnerId = null } = {}) {
  const mode = resolveRefundPolicyMode(refundPolicy?.policyMode, { partnerId });
  const rawProv = refundPolicy?.ownershipProvenance;
  if (rawProv !== undefined && rawProv !== null && !REFUND_POLICY_PROVENANCE_VALUES.includes(rawProv)) {
    fail(
      'INVALID_MERCHANT_REFUND_POLICY_MODE',
      `Partner "${partnerId || 'unknown'}" specifies unsupported refundPolicy.ownershipProvenance "${rawProv}".`,
      422,
      { partnerId, ownershipProvenance: rawProv }
    );
  }
  if (mode === 'UNKNOWN') {
    return deepFreeze({ policyMode: 'UNKNOWN', provenance: 'UNVERIFIED_DEFAULT' });
  }
  if (
    rawProv === 'UNVERIFIED_DEFAULT' ||
    rawProv === 'LEGACY_UNVERIFIED_BACKFILL' ||
    refundPolicy?.ownershipVerified === false
  ) {
    return deepFreeze({
      policyMode: mode,
      provenance: rawProv || 'UNVERIFIED_DEFAULT'
    });
  }
  return deepFreeze({
    policyMode: mode,
    provenance: 'EXPLICIT_VERIFIED_PARTNER_POLICY'
  });
}

export function assertPartnerCapability(partnerRecord, legItems = []) {
  assertOptionAMorEnforced(partnerRecord);
  if (partnerRecord.currency !== CURRENCY_USD || partnerRecord.country !== 'US') {
    fail('UNSUPPORTED_CURRENCY_OR_COUNTRY', 'Only US/USD partner checkout legs are permitted.', 400, {
      partnerId: partnerRecord.partnerId,
      currency: partnerRecord.currency,
      country: partnerRecord.country
    });
  }
  if (partnerRecord.integrationMode === ALLOWED_INTEGRATION_MODES.DEFERRED_AWIN || partnerRecord.deferred === true) {
    return { eligible: false, reasonCode: 'AWIN_CHECKOUT_DEFERRED' };
  }
  if (partnerRecord.integrationMode === ALLOWED_INTEGRATION_MODES.ADS_ONLY_REDIRECT || partnerRecord.advertisingOnly === true) {
    return { eligible: false, reasonCode: 'PARTNER_ADVERTISING_ONLY_NO_CHECKOUT_RIGHTS' };
  }
  resolveRefundPolicyOwnership(partnerRecord.refundPolicy, { partnerId: partnerRecord.partnerId });
  if (
    partnerRecord.fulfillmentPolicy?.channelKind === 'HYPOTHETICAL_MARKETPLACE_COLLECTIVE_COMBO' ||
    (partnerRecord.fulfillmentPolicy?.allowFulfillmentBeforeCapture === true && partnerRecord.collectiveModeEnabled === true)
  ) {
    fail(
      'HYPOTHETICAL_MARKETPLACE_COLLECTIVE_UNVERIFIED',
      `Partner "${partnerRecord.partnerId}" combines authorize-first marketplace fulfillment with Collective without verified compatibility.`,
      422,
      { partnerId: partnerRecord.partnerId }
    );
  }
  if (!partnerRecord.checkoutEnabled || !partnerRecord.capabilities?.directOrderWriteVerified) {
    return { eligible: false, reasonCode: 'PARTNER_ORDER_CAPABILITY_UNVERIFIED' };
  }
  if (partnerRecord.integrationMode === ALLOWED_INTEGRATION_MODES.SHOPIFY_UCP_FUTURE && !partnerRecord.capabilities?.universalChannelProvisioned) {
    return { eligible: false, reasonCode: 'PARTNER_CHANNEL_PROVISIONING_UNVERIFIED' };
  }
  if (
    partnerRecord.refundPolicy?.windowAnchor !== undefined &&
    partnerRecord.refundPolicy?.windowAnchor !== null &&
    partnerRecord.refundPolicy.windowAnchor !== 'CAPTURED_AT'
  ) {
    fail(
      'UNSUPPORTED_REFUND_WINDOW_ANCHOR',
      `Partner "${partnerRecord.partnerId}" specifies unsupported refundPolicy.windowAnchor "${partnerRecord.refundPolicy.windowAnchor}"; only "CAPTURED_AT" is supported.`,
      422,
      { partnerId: partnerRecord.partnerId, windowAnchor: partnerRecord.refundPolicy.windowAnchor }
    );
  }
  if (!Array.isArray(legItems) || legItems.length === 0) {
    return { eligible: false, reasonCode: 'EMPTY_PARTNER_SLICE' };
  }
  return { eligible: true, reasonCode: null };
}

/**
 * Revalidates merchant checkout capability immediately before execution dispatch
 * so capability revocation, policy drift, or shipping-profile drift between quote
 * and submit fails closed before provider acceptance.
 */
export function assertPartnerDispatchEligible(partnerRecord, legItems = [], consentedLeg = null) {
  if (!partnerRecord || typeof partnerRecord !== 'object') {
    fail('PARTNER_CHECKOUT_CAPABILITY_REVOKED', 'Partner registry entry removed before execution dispatch.', 503, {
      beforeProviderAcceptance: true,
      reasonCode: 'PARTNER_NOT_FOUND'
    });
  }
  const cap = assertPartnerCapability(partnerRecord, legItems);
  if (!cap.eligible) {
    fail(
      'PARTNER_CHECKOUT_CAPABILITY_REVOKED',
      `Partner "${partnerRecord.partnerId}" is no longer dispatch-eligible (${cap.reasonCode}).`,
      503,
      {
        beforeProviderAcceptance: true,
        partnerId: partnerRecord.partnerId,
        reasonCode: cap.reasonCode
      }
    );
  }
  if (consentedLeg && typeof consentedLeg === 'object') {
    if (consentedLeg.shippingProfileId && partnerRecord.shippingProfileId !== consentedLeg.shippingProfileId) {
      fail(
        'SHIPPING_PROFILE_DRIFT_REQUIRES_REQUOTE',
        `Partner "${partnerRecord.partnerId}" shippingProfileId changed after buyer consent; re-quote required.`,
        409,
        {
          beforeProviderAcceptance: true,
          partnerId: partnerRecord.partnerId,
          expectedProfileId: consentedLeg.shippingProfileId,
          actualProfileId: partnerRecord.shippingProfileId || null
        }
      );
    }
    const livePolicy = partnerRecord.refundPolicy || null;
    const liveOwnership = resolveRefundPolicyOwnership(livePolicy, { partnerId: partnerRecord.partnerId });
    const liveMode = liveOwnership.policyMode;
    const legMode = resolveRefundPolicyMode(consentedLeg.refundPolicyMode, { partnerId: partnerRecord.partnerId });
    const legProvenance = consentedLeg.refundPolicyModeProvenance || 'UNVERIFIED_DEFAULT';
    const provenanceDriftedOrUnverified =
      legMode !== 'UNKNOWN' &&
      (legProvenance !== 'EXPLICIT_VERIFIED_PARTNER_POLICY' ||
        liveOwnership.provenance !== 'EXPLICIT_VERIFIED_PARTNER_POLICY');
    const sharedIdempDowngraded =
      consentedLeg.sharedProviderRefundIdempotencyVerified === true &&
      livePolicy?.sharedProviderIdempotencyVerified !== true;
    const windowShrunk =
      Number.isInteger(consentedLeg.returnWindowDays) &&
      (!livePolicy || !Number.isInteger(livePolicy.returnWindowDays) || livePolicy.returnWindowDays < consentedLeg.returnWindowDays);
    const shipDowngraded =
      consentedLeg.shippingRefundable === true && (!livePolicy || livePolicy.refundableShipping === false);
    const partialDowngraded =
      consentedLeg.allowPartialRefund === true && (!livePolicy || livePolicy.allowPartialRefund === false);
    const voidDowngraded =
      consentedLeg.allowCancelVoid === true && (!livePolicy || livePolicy.allowCancelVoid === false);
    if (
      liveMode !== legMode ||
      provenanceDriftedOrUnverified ||
      sharedIdempDowngraded ||
      windowShrunk ||
      shipDowngraded ||
      partialDowngraded ||
      voidDowngraded
    ) {
      fail(
        'PARTNER_POLICY_DRIFT_REQUIRES_REQUOTE',
        `Partner "${partnerRecord.partnerId}" refund/return policy drifted after buyer consent; re-quote and fresh consent required.`,
        409,
        { beforeProviderAcceptance: true, partnerId: partnerRecord.partnerId }
      );
    }
  }
  return true;
}

export function normalizeUsDestination(destination) {
  if (!destination || typeof destination !== 'object' || Array.isArray(destination)) {
    fail('INVALID_DESTINATION', 'Shipping destination is required.', 400);
  }
  const countryCode = String(destination.countryCode || '').trim().toUpperCase();
  const provinceCode = String(destination.provinceCode || '').trim().toUpperCase();
  const zip = String(destination.zip || '').trim();
  const rawCity = typeof destination.city === 'string' ? destination.city.trim() : '';
  const rawAddress1 = typeof destination.address1 === 'string' ? destination.address1.trim() : '';

  if (countryCode !== 'US' || !/^[A-Z]{2}$/.test(provinceCode) || !/^\d{5}(?:-\d{4})?$/.test(zip)) {
    fail('UNSUPPORTED_OR_INVALID_US_DESTINATION', 'Destination must be a valid US address (countryCode=US, 2-letter state, 5/9-digit ZIP).', 400);
  }
  if (!rawCity || rawCity.length > 120 || /[\u0000-\u001f]/.test(rawCity)) {
    fail('UNSUPPORTED_OR_INVALID_US_DESTINATION', 'Destination city is required and must be free of control characters.', 400);
  }
  if (!rawAddress1 || rawAddress1.length > 160 || /[\u0000-\u001f]/.test(rawAddress1)) {
    fail('INVALID_DESTINATION_STREET', 'Street address1 is required (1..160 chars, no control characters).', 400);
  }

  let address2 = '';
  if (destination.address2 !== undefined && destination.address2 !== null) {
    if (typeof destination.address2 !== 'string') {
      fail('INVALID_DESTINATION_APARTMENT', 'Optional apartment/suite address2 must be a string.', 400);
    }
    const trimmedA2 = destination.address2.trim();
    if (trimmedA2.length > 160 || /[\u0000-\u001f]/.test(trimmedA2)) {
      fail('INVALID_DESTINATION_APARTMENT', 'Apartment/suite address2 exceeds 160 chars or contains control characters.', 400);
    }
    address2 = trimmedA2;
  }

  return deepFreeze({
    countryCode,
    provinceCode,
    zip,
    city: rawCity,
    address1: rawAddress1,
    address2
  });
}

export function hashDestination(destination) {
  const norm = normalizeUsDestination(destination);
  return sha256Hex(JSON.stringify([
    norm.countryCode,
    norm.provinceCode,
    norm.zip,
    norm.city.toUpperCase(),
    norm.address1.toUpperCase(),
    norm.address2.toUpperCase()
  ]));
}

export function computeBasketFingerprint(cartItems, destinationHash) {
  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    fail('EMPTY_BASKET', 'At least one cart item is required.', 400);
  }
  const canonical = cartItems
    .map(item => {
      const cartItemId = assertNonEmptyString(item.cartItemId, 'INVALID_CART_ITEM_ID', 'cartItemId required.', 128);
      const partnerId = assertNonEmptyString(item.partnerId, 'INVALID_PARTNER_ID', 'partnerId required.', 128);
      const productId = assertNonEmptyString(item.productId, 'INVALID_PRODUCT_ID', 'productId required.', 128);
      const variantId = assertNonEmptyString(item.variantId, 'INVALID_VARIANT_ID', 'variantId required.', 128);
      const qty = assertValidQuantity(item.quantity);
      const unitCents = assertIntegerCents(item.unitCents, 'INVALID_UNIT_CENTS', 'Item unitCents required.');
      return [cartItemId, partnerId, productId, variantId, qty, unitCents, item.size || '', item.color || ''];
    })
    .sort((a, b) => a[0].localeCompare(b[0]));
  return sha256Hex(JSON.stringify({ destinationHash, canonical }));
}

export function buildReplacementSearchCriteria(item) {
  return deepFreeze({
    category: item.category || 'apparel',
    targetSize: item.size || null,
    targetColor: item.color || null,
    maxPriceCents: Number.isInteger(item.unitCents) ? item.unitCents : null,
    excludePartnerId: item.partnerId || null
  });
}

export function routeUnifiedBasket({ cartItems, partnerRegistry }) {
  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    fail('EMPTY_BASKET', 'Unified basket must contain at least one item.', 400);
  }
  if (!partnerRegistry || typeof partnerRegistry !== 'object') {
    fail('MISSING_PARTNER_REGISTRY', 'Partner registry is required.', 500);
  }

  const byPartner = new Map();
  const unresolvedItems = [];

  for (const rawItem of cartItems) {
    assertValidQuantity(rawItem.quantity);
    assertIntegerCents(rawItem.unitCents, 'INVALID_UNIT_CENTS', 'Cart item unitCents must be an integer >= 0.');
    const partnerId = assertNonEmptyString(rawItem.partnerId, 'INVALID_PARTNER_ID', 'Cart item missing partnerId.', 128);
    const partnerRecord = partnerRegistry[partnerId];
    if (!partnerRecord) {
      fail('UNKNOWN_PARTNER', `Partner "${partnerId}" is not registered.`, 400, { partnerId });
    }
    assertOptionAMorEnforced(partnerRecord);
    if (!byPartner.has(partnerId)) {
      byPartner.set(partnerId, { partnerRecord, items: [] });
    }
    byPartner.get(partnerId).items.push(rawItem);
  }

  const routableSlices = [];
  for (const partnerId of [...byPartner.keys()].sort()) {
    const slice = byPartner.get(partnerId);
    const cap = assertPartnerCapability(slice.partnerRecord, slice.items);
    if (!cap.eligible) {
      for (const item of slice.items) {
        unresolvedItems.push(
          deepFreeze({
            cartItemId: item.cartItemId,
            partnerId: slice.partnerRecord.partnerId,
            productId: item.productId,
            variantId: item.variantId,
            reasonCode: cap.reasonCode,
            retainedInCart: true,
            replacementCriteria: buildReplacementSearchCriteria(item)
          })
        );
      }
      continue;
    }
    routableSlices.push(deepFreeze(slice));
  }

  return deepFreeze({
    routableSlices,
    unresolvedItems
  });
}
