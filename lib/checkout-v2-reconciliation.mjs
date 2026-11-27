// PROPOSED SOURCE-ONLY MODULE (R9, 2026-11-16) — NOT EXECUTED, LIVE CHECKOUT DISABLED BY DEFAULT.
import {
  CURRENCY_USD,
  MIN_PLAUSIBLE_PROVIDER_TS_MS,
  SUPPLIER_SETTLEMENT_PRECEDENCE,
  SUPPORTED_REFUND_WINDOW_ANCHORS,
  assertCanonicalUuid,
  assertIntegerCents,
  assertNoForbiddenStatusRepairMutation,
  assertNonEmptyString,
  assertOptionAMorEnforced,
  assertSafeNonNegInt,
  deepFreeze,
  deterministicUuid,
  fail,
  hmacSha256Hex,
  normalizeVerifiedProviderTimestampMs,
  resolveRefundPolicyMode,
  resolveRefundPolicyOwnership,
  safeTimingEqualHex,
  sha256Hex,
  verifyHmacSha256Base64
} from './checkout-v2-domain.mjs';
import {
  ADJUSTMENT_STATUSES,
  RESERVED_REFUND_STATUSES,
  deriveLegStatusFromPlanes,
  evaluateObservedFulfillmentEvidence
} from './checkout-v2-state-machine.mjs';

const DAY_MS = 86_400_000;
const VALID_REFUND_KINDS = new Set(['CANCEL_VOID', 'PARTIAL_REFUND', 'FULL_REFUND']);
const NON_FINANCIAL_RETURN_OR_RESTOCK_TOPICS = new Set([
  'returns/close',
  'returns/approve',
  'returns/reopen',
  'returns/cancel',
  'returns/request',
  'inventory/restocked'
]);
const SUPPLIER_SETTLEMENT_TOPIC_TO_PLANE = Object.freeze({
  'supplier_settlement/debited_on_fulfillment_request': 'SUPPLIER_DEBITED_ON_FULFILLMENT_REQUEST',
  'supplier_settlement/pending_retailer_balance': 'SUPPLIER_PENDING_RETAILER_BALANCE',
  'supplier_settlement/settled': 'SUPPLIER_SETTLED',
  'supplier_settlement/reimbursement_pending': 'SUPPLIER_REIMBURSEMENT_PENDING',
  'supplier_settlement/reimbursed': 'SUPPLIER_REIMBURSED',
  'supplier_settlement/payout_reversed': 'SUPPLIER_PAYOUT_REVERSED'
});
const REFUNDABLE_LEG_STATUSES = new Set([
  'AUTHORIZED',
  'PAID',
  'PARTIALLY_FULFILLED',
  'FULFILLED',
  'PARTIALLY_REFUNDED'
]);

const ORDER_PLANE_PRECEDENCE = Object.freeze({
  NONE: 0,
  CREATED: 1,
  CANCELLED: 2,
  PARTIALLY_FULFILLED: 3,
  FULFILLED: 4
});

const PAYMENT_PLANE_PRECEDENCE = Object.freeze({
  NONE: 0,
  AUTHORIZED: 1,
  CAPTURED: 2,
  DISPUTED: 3
});

const REFUND_PLANE_PRECEDENCE = Object.freeze({
  NONE: 0,
  PARTIAL_REFUND: 1,
  FULL_REFUND: 2
});

export function createOwnerSubjectHmac(subjectHmacKey, userId) {
  assertCanonicalUuid(userId, 'INVALID_USER_UUID', 'userId must be a canonical UUID.');
  if (typeof subjectHmacKey !== 'string' || !subjectHmacKey.trim()) {
    fail('MISSING_SUBJECT_HMAC_KEY', 'subjectHmacKey is required.', 500);
  }
  return hmacSha256Hex(subjectHmacKey, userId);
}

/**
 * Parses a USD decimal string (e.g. "65.00") or integer cents cleanly without float drift.
 */
function parseExactUsdAmountCents(value) {
  if (Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
    if (!m) {
      fail('INVALID_MONETARY_AMOUNT', `Invalid USD string "${trimmed}".`, 400);
    }
    const dollars = Number(m[1]);
    const cents = Number((m[2] || '').padEnd(2, '0'));
    const total = dollars * 100 + cents;
    if (!Number.isSafeInteger(total)) {
      fail('INVALID_MONETARY_AMOUNT', 'USD amount exceeds safe integer range.', 400);
    }
    return total;
  }
  return 0;
}

export function computeLegRefundTotals(adjustments = [], legId) {
  let confirmedMerch = 0;
  let confirmedShip = 0;
  let confirmedTax = 0;
  let pendingMerch = 0;
  let pendingShip = 0;
  let pendingTax = 0;

  for (const adj of adjustments) {
    if (!adj || adj.legId !== legId) {
      continue;
    }
    if (!RESERVED_REFUND_STATUSES.has(adj.status)) {
      continue;
    }
    const m = adj.merchandiseRefundCents || 0;
    const s = adj.shippingRefundCents || 0;
    const t = adj.taxRefundCents || 0;
    if (adj.status === 'CONFIRMED') {
      confirmedMerch += m;
      confirmedShip += s;
      confirmedTax += t;
    } else {
      pendingMerch += m;
      pendingShip += s;
      pendingTax += t;
    }
  }

  return deepFreeze({
    confirmedMerch,
    confirmedShip,
    confirmedTax,
    confirmedTotal: confirmedMerch + confirmedShip + confirmedTax,
    pendingMerch,
    pendingShip,
    pendingTax,
    pendingTotal: pendingMerch + pendingShip + pendingTax,
    reservedMerch: confirmedMerch + pendingMerch,
    reservedShip: confirmedShip + pendingShip,
    reservedTax: confirmedTax + pendingTax,
    reservedTotal: confirmedMerch + confirmedShip + confirmedTax + pendingMerch + pendingShip + pendingTax
  });
}

export function isLegFullyRefundedByConfirmedComponents(leg, totals) {
  if (!leg || !totals) {
    return false;
  }
  if (!['CAPTURED', 'DISPUTED'].includes(leg.paymentPlane)) {
    return false;
  }
  if ((totals.confirmedTotal || 0) <= 0) {
    return false;
  }
  const taxTarget = leg.taxCents || 0;
  const shipOk = leg.shippingRefundable === false ? true : totals.confirmedShip === (leg.shippingCents || 0);
  return totals.confirmedMerch === leg.subtotalCents && totals.confirmedTax === taxTarget && shipOk;
}

function deriveShopifyRefundStatusFromTransactions(transactions, expectedTotalCents) {
  if (!Array.isArray(transactions) || transactions.length === 0) {
    fail('UNVERIFIED_REFUND_TRANSACTION_STATUS', 'refunds/create webhook must include verified refund/void transactions.', 422);
  }
  const relevant = transactions.filter(t => t && (t.kind === 'refund' || t.kind === 'void'));
  if (relevant.length === 0) {
    fail('UNVERIFIED_REFUND_TRANSACTION_STATUS', 'refunds/create webhook contains zero refund/void transactions.', 422);
  }

  let txTotalCents = 0;
  let hasSuccess = false;
  let hasPending = false;
  let hasFailure = false;

  for (const tx of relevant) {
    if (tx.currency !== CURRENCY_USD) {
      fail('UNSUPPORTED_WEBHOOK_REFUND_CURRENCY', `Refund webhook transaction currency must be USD (received "${tx.currency}").`, 422);
    }
    const amtCents = parseExactUsdAmountCents(tx.amountCents !== undefined ? tx.amountCents : tx.amount);
    txTotalCents += amtCents;

    const st = String(tx.status || '').trim().toLowerCase();
    if (st === 'success') {
      hasSuccess = true;
    } else if (st === 'pending') {
      hasPending = true;
    } else if (st === 'failure' || st === 'error') {
      hasFailure = true;
    } else {
      fail('UNVERIFIED_REFUND_TRANSACTION_STATUS', `Unrecognized refund transaction status "${tx.status}".`, 422);
    }
  }

  if (txTotalCents <= 0 || txTotalCents !== expectedTotalCents) {
    fail('INVALID_REFUND_WEBHOOK_AMOUNT', 'Refund transaction total does not match refund line/adjustment components or is <= 0.', 422, {
      txTotalCents,
      expectedTotalCents
    });
  }

  if (hasSuccess && !hasPending && !hasFailure) {
    return 'CONFIRMED';
  }
  if (hasPending && !hasFailure) {
    return 'PENDING_PROVIDER';
  }
  if (hasFailure && !hasSuccess && !hasPending) {
    return 'FAILED_VERIFIED_NOT_APPLIED';
  }
  return 'IN_FLIGHT_AMBIGUOUS';
}

function assertShopMoneyUsd(moneySet, contextLabel) {
  if (moneySet?.shop_money?.currency_code && moneySet.shop_money.currency_code !== CURRENCY_USD) {
    fail('UNSUPPORTED_WEBHOOK_REFUND_CURRENCY', `${contextLabel} currency must be USD (received "${moneySet.shop_money.currency_code}").`, 422);
  }
}

function normalizeEconomicAdjustmentKey(rawKey) {
  if (rawKey === null || rawKey === undefined) {
    return null;
  }
  return assertNonEmptyString(
    String(rawKey),
    'INVALID_ECONOMIC_ADJUSTMENT_KEY',
    'economicAdjustmentKey must be a non-empty string <= 128 chars.',
    128
  );
}

function summarizeShopifyRefund(rawPayload) {
  if (
    rawPayload.refundScope === 'SUPPLIER_REIMBURSEMENT' ||
    rawPayload.counterparty === 'SUPPLIER' ||
    (Array.isArray(rawPayload.transactions) &&
      rawPayload.transactions.some(tx => String(tx?.kind || '').trim().toLowerCase() === 'supplier_reimbursement'))
  ) {
    fail(
      'SUPPLIER_REIMBURSEMENT_NOT_CUSTOMER_REFUND',
      'Supplier reimbursement is B2B wholesale settlement, not a customer refund.',
      422
    );
  }
  if (rawPayload.currency !== CURRENCY_USD) {
    fail('UNSUPPORTED_WEBHOOK_REFUND_CURRENCY', `Shopify refunds/create webhook requires USD currency (received "${rawPayload.currency}").`, 422);
  }

  let noteRefundIdemKey = null;
  let noteEconomicKey = null;
  if (Array.isArray(rawPayload.note_attributes)) {
    const attr = rawPayload.note_attributes.find(a => a?.name === 'matchlatch_refund_idempotency_key');
    if (attr?.value) {
      noteRefundIdemKey = String(attr.value);
    }
    const econAttr = rawPayload.note_attributes.find(
      a => a?.name === 'matchlatch_economic_adjustment_key' || a?.name === 'economic_adjustment_key'
    );
    if (econAttr?.value !== undefined && econAttr?.value !== null) {
      noteEconomicKey = econAttr.value;
    }
  }
  const correlationKey = rawPayload.refundIdempotencyKey ? String(rawPayload.refundIdempotencyKey) : noteRefundIdemKey;
  const rawEconomicKey =
    rawPayload.economicAdjustmentKey !== undefined
      ? rawPayload.economicAdjustmentKey
      : (noteEconomicKey !== null
          ? noteEconomicKey
          : (rawPayload.return_id !== undefined && rawPayload.return_id !== null ? `return:${String(rawPayload.return_id).trim()}` : null));
  const economicAdjustmentKey = normalizeEconomicAdjustmentKey(rawEconomicKey);

  if (rawPayload.amountCents !== undefined || rawPayload.merchandiseRefundCents !== undefined) {
    const m = assertIntegerCents(rawPayload.merchandiseRefundCents ?? rawPayload.amountCents ?? 0);
    const s = assertIntegerCents(rawPayload.shippingRefundCents ?? 0);
    const t = assertIntegerCents(rawPayload.taxRefundCents ?? 0);
    const total = m + s + t;
    const status = deriveShopifyRefundStatusFromTransactions(rawPayload.transactions, total);
    return {
      providerRefundId: rawPayload.providerRefundId || (rawPayload.id !== undefined ? `refund_${rawPayload.id}` : null),
      refundIdempotencyKey: correlationKey,
      economicAdjustmentKey,
      status,
      merchandiseRefundCents: m,
      shippingRefundCents: s,
      taxRefundCents: t,
      totalRefundCents: total
    };
  }

  let merch = 0;
  let ship = 0;
  let tax = 0;
  for (const rli of rawPayload.refund_line_items || []) {
    assertShopMoneyUsd(rli?.subtotal_set, 'refund_line_items.subtotal_set');
    assertShopMoneyUsd(rli?.total_tax_set, 'refund_line_items.total_tax_set');
    merch += parseExactUsdAmountCents(rli.subtotal ?? '0.00');
    tax += parseExactUsdAmountCents(rli.total_tax ?? '0.00');
  }
  for (const oa of rawPayload.order_adjustments || []) {
    assertShopMoneyUsd(oa?.amount_set, 'order_adjustments.amount_set');
    assertShopMoneyUsd(oa?.tax_amount_set, 'order_adjustments.tax_amount_set');
    if (oa.kind === 'shipping_refund') {
      const amt = String(oa.amount || '0.00').replace(/^-/, '');
      const oaTax = String(oa.tax_amount || '0.00').replace(/^-/, '');
      ship += parseExactUsdAmountCents(amt);
      tax += parseExactUsdAmountCents(oaTax);
    }
  }
  const total = merch + ship + tax;
  const status = deriveShopifyRefundStatusFromTransactions(rawPayload.transactions, total);
  return {
    providerRefundId: rawPayload.id !== undefined ? String(rawPayload.id) : null,
    refundIdempotencyKey: correlationKey,
    economicAdjustmentKey,
    status,
    merchandiseRefundCents: merch,
    shippingRefundCents: ship,
    taxRefundCents: tax,
    totalRefundCents: total
  };
}

function extractSignedWebhookFields(topic, rawPayload) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    fail('INVALID_WEBHOOK_PAYLOAD', 'Signed webhook body must decode to a JSON object.', 400);
  }
  let noteLegId = null;
  if (Array.isArray(rawPayload.note_attributes)) {
    const legAttr = rawPayload.note_attributes.find(a => a?.name === 'matchlatch_leg_id');
    if (legAttr?.value) {
      noteLegId = legAttr.value;
    }
  }
  const legId = rawPayload.legId || noteLegId || null;
  const providerOrderId = rawPayload.providerOrderId
    ?? (topic === 'refunds/create'
      ? (rawPayload.order_id ? String(rawPayload.order_id) : null)
      : (rawPayload.id !== undefined ? String(rawPayload.id) : null));
  const providerOrderName = rawPayload.providerOrderName || rawPayload.name || null;
  const refundSummary = topic === 'refunds/create' ? summarizeShopifyRefund(rawPayload) : null;
  const rawSignedEventTs = rawPayload.eventTimestampMs ?? rawPayload.updated_at ?? rawPayload.created_at ?? null;

  let rawProviderCapturedAtMs = null;
  if (topic === 'orders/paid') {
    assertNoForbiddenStatusRepairMutation(rawPayload, 'webhook.orders/paid');
    if (Array.isArray(rawPayload.transactions)) {
      for (const tx of rawPayload.transactions) {
        assertNoForbiddenStatusRepairMutation(tx, 'webhook.orders/paid.transaction');
      }
    }
    rawProviderCapturedAtMs = rawPayload.capturedAtMs ?? rawPayload.captured_at ?? rawPayload.processed_at ?? null;
    if ((rawProviderCapturedAtMs === null || rawProviderCapturedAtMs === undefined || rawProviderCapturedAtMs === '') && Array.isArray(rawPayload.transactions)) {
      const capTx = rawPayload.transactions.find(
        tx => ['capture', 'sale'].includes(String(tx?.kind || '').toLowerCase()) && String(tx?.status || '').toLowerCase() === 'success'
      );
      if (capTx) {
        rawProviderCapturedAtMs = capTx.processed_at ?? capTx.created_at ?? null;
      }
    }
  }

  const fulfillmentContext = topic === 'orders/fulfilled'
    ? {
        fulfillmentOrderStatus: rawPayload.fulfillmentOrderStatus ?? rawPayload.fulfillment_order_status ?? null,
        holds: Array.isArray(rawPayload.fulfillmentHolds)
          ? rawPayload.fulfillmentHolds
          : (Array.isArray(rawPayload.fulfillment_holds) ? rawPayload.fulfillment_holds : []),
        hasActiveHold: Boolean(rawPayload.hasFulfillmentHold || rawPayload.has_fulfillment_hold),
        channelKind: rawPayload.channelKind ?? rawPayload.channel_kind ?? undefined,
        collectiveEnabled: Boolean(rawPayload.collectiveEnabled || rawPayload.collective_enabled),
        authorizationExpiresAtMs: rawPayload.authorizationExpiresAtMs ?? null,
        rawFulfilledAt: rawPayload.fulfilledAtMs ?? rawPayload.fulfilled_at ?? null
      }
    : null;

  return {
    legId,
    providerOrderId,
    providerOrderName,
    payoutId: rawPayload.payoutId ? String(rawPayload.payoutId) : null,
    refundSummary,
    rawSignedEventTs,
    rawProviderCapturedAtMs,
    fulfillmentContext
  };
}

export function verifyWebhookSignature({ provider, webhookSecret, rawBodyBytes, signatureBase64 = null, signatureHex = null }) {
  if (!rawBodyBytes || (typeof rawBodyBytes !== 'string' && !Buffer.isBuffer(rawBodyBytes) && !(rawBodyBytes instanceof Uint8Array))) {
    fail('MISSING_RAW_BODY_BYTES', 'Webhook requires exact raw body bytes for HMAC verification.', 400);
  }
  let verified = false;
  if (provider === 'shopify') {
    verified = verifyHmacSha256Base64(webhookSecret, rawBodyBytes, signatureBase64);
  } else if (provider === 'partner_direct_hex') {
    verified = typeof webhookSecret === 'string' && webhookSecret.length > 0 && safeTimingEqualHex(hmacSha256Hex(webhookSecret, rawBodyBytes), signatureHex);
  } else {
    fail('UNSUPPORTED_WEBHOOK_PROVIDER', `Unsupported webhook provider "${provider}".`, 400);
  }
  if (!verified) {
    fail('INVALID_WEBHOOK_HMAC', 'Webhook raw-body HMAC verification failed.', 401);
  }
  return true;
}

export function parseVerifiedWebhookEnvelope({ topic, rawBodyBytes }) {
  let parsedBody;
  try {
    parsedBody = JSON.parse(Buffer.from(rawBodyBytes).toString('utf8'));
  } catch {
    fail('INVALID_WEBHOOK_PAYLOAD', 'Signed webhook body is not valid JSON.', 400);
  }
  return {
    parsedBody,
    fields: extractSignedWebhookFields(topic, parsedBody)
  };
}

/**
 * Verifies webhook HMAC strictly over rawBodyBytes FIRST (Shopify Base64 vs partner hex),
 * parses JSON exclusively from rawBodyBytes, validates domain/leg/order binding, prevents
 * plane regression, and recalculates persisted confirmedRefundTotalCents + stateVersion.
 */
export function verifyAndEvaluateWebhook({
  provider,
  shopDomain,
  providerEventId,
  topic,
  rawBodyBytes,
  signatureBase64 = null,
  signatureHex = null,
  webhookSecret,
  eventTimestampMs,
  seenEventKeys = new Set(),
  leg,
  existingAdjustments = [],
  partnerRecord = null,
  nowMs
}) {
  assertNonEmptyString(shopDomain, 'MISSING_SHOP_DOMAIN', 'Webhook shopDomain is required.', 256);
  assertNonEmptyString(providerEventId, 'MISSING_PROVIDER_EVENT_ID', 'Webhook event ID required.', 256);
  assertNonEmptyString(topic, 'MISSING_WEBHOOK_TOPIC', 'Webhook topic required.', 128);

  verifyWebhookSignature({ provider, webhookSecret, rawBodyBytes, signatureBase64, signatureHex });

  const rawPayloadSha256 = sha256Hex(rawBodyBytes);
  const dedupKey = `${provider}:${shopDomain}:${providerEventId}`;
  if (seenEventKeys.has(dedupKey)) {
    return deepFreeze({
      duplicate: true,
      applied: false,
      inboxEntry: { dedupKey, providerEventId, topic, rawPayloadSha256, status: 'DUPLICATE_IGNORED', processedAtMs: nowMs },
      nextLeg: leg,
      createdAdjustment: null,
      updatedAdjustment: null,
      anomaly: null
    });
  }

  const { fields } = parseVerifiedWebhookEnvelope({ topic, rawBodyBytes });
  if (fields.legId) {
    assertCanonicalUuid(fields.legId, 'INVALID_WEBHOOK_LEG_UUID', 'Signed webhook legId must be canonical UUID.');
    if (fields.legId.toLowerCase() !== leg.legId) {
      fail('WEBHOOK_LEG_MISMATCH', 'Signed webhook legId does not match target leg.', 409);
    }
  }
  if (leg.providerOrderId && fields.providerOrderId && leg.providerOrderId !== fields.providerOrderId) {
    fail('WEBHOOK_ORDER_ID_CONFLICT', 'Signed webhook providerOrderId conflicts with existing leg providerOrderId.', 409, {
      expectedOrderId: leg.providerOrderId,
      receivedOrderId: fields.providerOrderId
    });
  }
  if (!leg.providerOrderId && !fields.legId) {
    fail('WEBHOOK_CORRELATION_REQUIRED', 'Webhook on unlinked leg requires matching legId correlation inside signed payload.', 409);
  }

  const watermark = leg.lastWebhookWatermarkMs || 0;
  let orderWatermarkMs = leg.orderWatermarkMs || 0;
  let paymentWatermarkMs = leg.paymentWatermarkMs || 0;
  let settlementWatermarkMs = leg.settlementWatermarkMs || 0;
  let supplierSettlementWatermarkMs = leg.supplierSettlementWatermarkMs || 0;
  const minTsFloor = leg.quotedAtMs ?? MIN_PLAUSIBLE_PROVIDER_TS_MS;
  const validatedCallerEventTs =
    eventTimestampMs !== null && eventTimestampMs !== undefined
      ? normalizeVerifiedProviderTimestampMs(eventTimestampMs, {
          nowMs,
          minBoundMs: minTsFloor,
          fieldName: 'eventTimestampMs'
        })
      : null;
  const validatedSignedEventTs =
    fields.rawSignedEventTs !== null && fields.rawSignedEventTs !== undefined && fields.rawSignedEventTs !== ''
      ? normalizeVerifiedProviderTimestampMs(fields.rawSignedEventTs, {
          nowMs,
          minBoundMs: minTsFloor,
          fieldName: 'webhook.signedEventTimestamp'
        })
      : null;
  const ts = validatedSignedEventTs ?? validatedCallerEventTs ?? null;

  const preCheckedPaidCaptureMs =
    topic === 'orders/paid'
      ? normalizeVerifiedProviderTimestampMs(fields.rawProviderCapturedAtMs, {
          nowMs,
          minBoundMs: minTsFloor,
          fieldName: 'webhook.capturedAtMs'
        })
      : null;
  if (
    topic === 'orders/paid' &&
    leg.capturedAtMs !== null &&
    leg.capturedAtMs !== undefined &&
    preCheckedPaidCaptureMs !== null &&
    preCheckedPaidCaptureMs !== leg.capturedAtMs
  ) {
    fail(
      'WEBHOOK_CAPTURE_TIMESTAMP_CONFLICT',
      'Signed orders/paid webhook capture timestamp conflicts with existing verified leg capturedAtMs.',
      409,
      { existingCapturedAtMs: leg.capturedAtMs, incomingCapturedAtMs: preCheckedPaidCaptureMs }
    );
  }

  let staleOutOfOrder = false;
  if (ts !== null) {
    if (topic === 'orders/create' || topic === 'orders/fulfilled' || topic === 'orders/cancelled') {
      const candidateOrder = topic === 'orders/fulfilled' ? 'FULFILLED' : topic === 'orders/cancelled' ? 'CANCELLED' : 'CREATED';
      if (ts < orderWatermarkMs && (ORDER_PLANE_PRECEDENCE[candidateOrder] || 0) <= (ORDER_PLANE_PRECEDENCE[leg.orderPlane || 'NONE'] || 0)) {
        staleOutOfOrder = true;
      }
    } else if (topic === 'orders/paid') {
      const canEnrichMissingCapture =
        (leg.capturedAtMs === null || leg.capturedAtMs === undefined) && preCheckedPaidCaptureMs !== null;
      if (
        !canEnrichMissingCapture &&
        ts < paymentWatermarkMs &&
        (PAYMENT_PLANE_PRECEDENCE[leg.paymentPlane || 'NONE'] || 0) >= PAYMENT_PLANE_PRECEDENCE.CAPTURED
      ) {
        staleOutOfOrder = true;
      }
    } else if (topic === 'settlement/payout_paid') {
      if (ts < settlementWatermarkMs && leg.settlementPlane === 'MERCHANT_DIRECT_SETTLED') {
        staleOutOfOrder = true;
      }
    }
  }
  if (!staleOutOfOrder && Object.prototype.hasOwnProperty.call(SUPPLIER_SETTLEMENT_TOPIC_TO_PLANE, topic)) {
    const curSupPlane = leg.supplierSettlementPlane || 'NOT_APPLICABLE';
    const curSupRank = SUPPLIER_SETTLEMENT_PRECEDENCE[curSupPlane] ?? 0;
    const candSupPlane = SUPPLIER_SETTLEMENT_TOPIC_TO_PLANE[topic];
    const candSupRank = SUPPLIER_SETTLEMENT_PRECEDENCE[candSupPlane] ?? 0;
    const curSupWm = leg.supplierSettlementWatermarkMs || 0;
    if (candSupRank <= curSupRank || (curSupWm > 0 && (ts === null || ts < curSupWm))) {
      staleOutOfOrder = true;
    }
  }

  if (staleOutOfOrder) {
    return deepFreeze({
      duplicate: false,
      applied: false,
      inboxEntry: {
        dedupKey,
        providerEventId,
        topic,
        rawPayloadSha256,
        eventTimestampMs: ts ?? 0,
        status: 'IGNORED_STALE_OUT_OF_ORDER',
        processedAtMs: nowMs
      },
      nextLeg: leg,
      createdAdjustment: null,
      updatedAdjustment: null,
      anomaly: null
    });
  }

  let orderPlane = leg.orderPlane || 'NONE';
  let paymentPlane = leg.paymentPlane || 'NONE';
  let refundPlane = leg.refundPlane || 'NONE';
  let settlementPlane = leg.settlementPlane || 'NOT_APPLICABLE';
  let supplierSettlementPlane = leg.supplierSettlementPlane || 'NOT_APPLICABLE';
  let providerOrderId = leg.providerOrderId || fields.providerOrderId || null;
  let providerOrderName = leg.providerOrderName || fields.providerOrderName || null;
  let capturedAtMs = leg.capturedAtMs ?? null;
  let createdAdjustment = null;
  let updatedAdjustment = null;
  let webhookAnomaly = null;

  const setOrderPlane = next => {
    if ((ORDER_PLANE_PRECEDENCE[next] || 0) > (ORDER_PLANE_PRECEDENCE[orderPlane] || 0)) {
      orderPlane = next;
    }
  };
  const setPaymentPlane = next => {
    if ((PAYMENT_PLANE_PRECEDENCE[next] || 0) > (PAYMENT_PLANE_PRECEDENCE[paymentPlane] || 0)) {
      paymentPlane = next;
    }
  };
  const setRefundPlane = next => {
    if ((REFUND_PLANE_PRECEDENCE[next] || 0) > (REFUND_PLANE_PRECEDENCE[refundPlane] || 0)) {
      refundPlane = next;
    }
  };

  if (topic === 'orders/create') {
    setOrderPlane('CREATED');
    if (ts !== null) {
      orderWatermarkMs = Math.max(orderWatermarkMs, ts);
    }
  } else if (topic === 'orders/paid') {
    setOrderPlane('CREATED');
    setPaymentPlane('CAPTURED');
    if (settlementPlane !== 'MERCHANT_DIRECT_SETTLED') {
      settlementPlane = 'UNOBSERVED_MERCHANT_PSP';
    }
    // Never invent capturedAtMs from webhook arrival or eventTimestampMs when provider omitted capture metadata;
    // preserve authentic late capture timestamp enrichment without regressing watermarks.
    capturedAtMs = leg.capturedAtMs ?? preCheckedPaidCaptureMs;
    if (ts !== null) {
      orderWatermarkMs = Math.max(orderWatermarkMs, ts);
      paymentWatermarkMs = Math.max(paymentWatermarkMs, ts);
    }
  } else if (topic === 'orders/fulfilled') {
    const fCtx = fields.fulfillmentContext || {};
    const verifiedFulfilledAtMs =
      fCtx.rawFulfilledAt !== null && fCtx.rawFulfilledAt !== undefined && fCtx.rawFulfilledAt !== ''
        ? normalizeVerifiedProviderTimestampMs(fCtx.rawFulfilledAt, {
            nowMs,
            minBoundMs: minTsFloor,
            fieldName: 'webhook.fulfilledAtMs'
          })
        : null;
    const obs = evaluateObservedFulfillmentEvidence({
      leg,
      partnerRecord,
      fulfillmentContext: { ...fCtx, fulfilledAtMs: verifiedFulfilledAtMs },
      eventTimestampMs: ts,
      nowMs
    });
    if (obs.anomalyFlags.length > 0) {
      webhookAnomaly = deepFreeze({
        anomalyId: deterministicUuid('checkout-webhook-anomaly', leg.attemptId, leg.legId, dedupKey),
        attemptId: leg.attemptId,
        legId: leg.legId,
        partnerId: leg.partnerId,
        anomalyFlags: obs.anomalyFlags,
        providerPaymentRef: leg.providerPaymentRef || null,
        detectedAtMs: nowMs
      });
    }
    // Historical fulfillment observation is NEVER erased by initiation guards and NEVER proves payment capture.
    setOrderPlane('FULFILLED');
    if (ts !== null) {
      orderWatermarkMs = Math.max(orderWatermarkMs, ts);
    }
  } else if (topic === 'orders/cancelled') {
    if (
      ORDER_PLANE_PRECEDENCE[orderPlane] < ORDER_PLANE_PRECEDENCE.PARTIALLY_FULFILLED &&
      refundPlane === 'NONE' &&
      (leg.confirmedRefundTotalCents || 0) === 0 &&
      (leg.pendingRefundTotalCents || 0) === 0
    ) {
      setOrderPlane('CANCELLED');
    }
    if (ts !== null) {
      orderWatermarkMs = Math.max(orderWatermarkMs, ts);
    }
  } else if (NON_FINANCIAL_RETURN_OR_RESTOCK_TOPICS.has(topic)) {
    // Operational return closure / restock never serves as financial capture, refund, or settlement proof.
    if (ts !== null) {
      orderWatermarkMs = Math.max(orderWatermarkMs, ts);
    }
  } else if (Object.prototype.hasOwnProperty.call(SUPPLIER_SETTLEMENT_TOPIC_TO_PLANE, topic)) {
    const nextSupPlane = SUPPLIER_SETTLEMENT_TOPIC_TO_PLANE[topic];
    const curRank = SUPPLIER_SETTLEMENT_PRECEDENCE[supplierSettlementPlane] ?? 0;
    const candRank = SUPPLIER_SETTLEMENT_PRECEDENCE[nextSupPlane] ?? 0;
    if (candRank > curRank) {
      supplierSettlementPlane = nextSupPlane;
    }
    if (ts !== null) {
      supplierSettlementWatermarkMs = Math.max(supplierSettlementWatermarkMs, ts);
    }
  } else if (topic === 'refunds/create') {
    const r = fields.refundSummary;
    if (!r || r.totalRefundCents <= 0) {
      fail('INVALID_REFUND_WEBHOOK_AMOUNT', 'refunds/create webhook carried zero or invalid refund amount.', 422);
    }
    const sameProviderIdOrUnbound = a =>
      !a.providerRefundId || !r.providerRefundId || a.providerRefundId === r.providerRefundId;
    const existingMatch =
      (r.providerRefundId && existingAdjustments.find(a => a.legId === leg.legId && a.providerRefundId === r.providerRefundId)) ||
      (r.refundIdempotencyKey &&
        existingAdjustments.find(
          a => a.legId === leg.legId && a.refundIdempotencyKey === r.refundIdempotencyKey && sameProviderIdOrUnbound(a)
        )) ||
      (r.economicAdjustmentKey &&
        existingAdjustments.find(
          a =>
            a.legId === leg.legId &&
            a.economicAdjustmentKey === r.economicAdjustmentKey &&
            a.status !== 'FAILED_VERIFIED_NOT_APPLIED' &&
            sameProviderIdOrUnbound(a)
        )) ||
      null;
    const conflictingPriorOnSameKey =
      !existingMatch && r.providerRefundId
        ? existingAdjustments.find(
            a =>
              a.legId === leg.legId &&
              a.status !== 'FAILED_VERIFIED_NOT_APPLIED' &&
              a.providerRefundId &&
              a.providerRefundId !== r.providerRefundId &&
              ((r.economicAdjustmentKey && a.economicAdjustmentKey === r.economicAdjustmentKey) ||
                (r.refundIdempotencyKey && a.refundIdempotencyKey === r.refundIdempotencyKey))
          ) || null
        : null;

    if (existingMatch) {
      if (
        existingMatch.merchandiseRefundCents !== r.merchandiseRefundCents ||
        existingMatch.shippingRefundCents !== r.shippingRefundCents ||
        existingMatch.taxRefundCents !== r.taxRefundCents
      ) {
        fail('WEBHOOK_REFUND_AMOUNT_CONFLICT', 'Webhook refund amount conflicts with tracked adjustment.', 409);
      }
      if (existingMatch.status === 'CONFIRMED' && ['PENDING_PROVIDER', 'IN_FLIGHT_AMBIGUOUS'].includes(r.status)) {
        return deepFreeze({
          duplicate: false,
          applied: false,
          inboxEntry: {
            dedupKey,
            providerEventId,
            topic,
            rawPayloadSha256,
            eventTimestampMs: ts ?? 0,
            status: 'IGNORED_STALE_OUT_OF_ORDER',
            processedAtMs: nowMs
          },
          nextLeg: leg,
          createdAdjustment: null,
          updatedAdjustment: null,
          anomaly: null
        });
      }
      if (existingMatch.status === 'CONFIRMED' || existingMatch.status === 'FAILED_VERIFIED_NOT_APPLIED') {
        if (r.status !== existingMatch.status) {
          fail(
            'IMMUTABLE_ADJUSTMENT_STATUS_TRANSITION',
            `Terminal adjustment "${existingMatch.adjustmentId}" (${existingMatch.status}) cannot transition to "${r.status}".`,
            409
          );
        }
      } else {
        updatedAdjustment = deepFreeze({
          ...existingMatch,
          providerRefundId: r.providerRefundId || existingMatch.providerRefundId,
          economicAdjustmentKey: existingMatch.economicAdjustmentKey || r.economicAdjustmentKey || null,
          status: r.status,
          updatedAtMs: nowMs
        });
      }
    } else {
      const priorTotals = computeLegRefundTotals(existingAdjustments, leg.legId);
      const exceedsCap =
        r.status !== 'FAILED_VERIFIED_NOT_APPLIED' &&
        (priorTotals.reservedMerch + r.merchandiseRefundCents > leg.subtotalCents ||
          priorTotals.reservedShip + r.shippingRefundCents > (leg.shippingCents || 0) ||
          priorTotals.reservedTax + r.taxRefundCents > (leg.taxCents || 0));

      if (exceedsCap && !conflictingPriorOnSameKey) {
        fail('CUMULATIVE_REFUND_EXCEEDS_LEG_COMPONENT', 'Webhook refund exceeds remaining leg component cap.', 409);
      }

      if (conflictingPriorOnSameKey && exceedsCap) {
        setPaymentPlane('DISPUTED');
        webhookAnomaly = deepFreeze({
          anomalyId: deterministicUuid('checkout-webhook-anomaly', leg.attemptId, leg.legId, dedupKey),
          attemptId: leg.attemptId,
          legId: leg.legId,
          partnerId: leg.partnerId,
          anomalyFlags: ['POTENTIAL_DUPLICATE_PROVIDER_REFUND_ANOMALY', 'OVER_CAP_DUPLICATE_PROVIDER_REFUND_ANOMALY'],
          providerPaymentRef: r.providerRefundId || conflictingPriorOnSameKey.providerRefundId || leg.providerPaymentRef || null,
          detectedAtMs: nowMs
        });
      } else {
        if (conflictingPriorOnSameKey) {
          webhookAnomaly = deepFreeze({
            anomalyId: deterministicUuid('checkout-webhook-anomaly', leg.attemptId, leg.legId, dedupKey),
            attemptId: leg.attemptId,
            legId: leg.legId,
            partnerId: leg.partnerId,
            anomalyFlags: ['POTENTIAL_DUPLICATE_PROVIDER_REFUND_ANOMALY'],
            providerPaymentRef: r.providerRefundId || conflictingPriorOnSameKey.providerRefundId || leg.providerPaymentRef || null,
            detectedAtMs: nowMs
          });
        }
        const idempKey = conflictingPriorOnSameKey
          ? sha256Hex(JSON.stringify(['webhook_distinct_refund', leg.legId, leg.partnerId, r.providerRefundId, dedupKey]))
          : (r.refundIdempotencyKey || sha256Hex(JSON.stringify(['webhook_refund', leg.legId, leg.partnerId, r.providerRefundId || dedupKey])));
        createdAdjustment = deepFreeze({
          adjustmentId: deterministicUuid('checkout-adjustment', leg.attemptId, leg.legId, idempKey),
          attemptId: leg.attemptId,
          legId: leg.legId,
          partnerId: leg.partnerId,
          providerRefundId: r.providerRefundId,
          refundIdempotencyKey: idempKey,
          economicAdjustmentKey: r.economicAdjustmentKey || null,
          kind: (leg.confirmedRefundTotalCents || 0) + r.totalRefundCents >= (leg.finalLegTotalCents || 0) ? 'FULL_REFUND' : 'PARTIAL_REFUND',
          currency: CURRENCY_USD,
          merchandiseRefundCents: r.merchandiseRefundCents,
          shippingRefundCents: r.shippingRefundCents,
          taxRefundCents: r.taxRefundCents,
          totalRefundCents: r.totalRefundCents,
          status: r.status,
          fencingEpoch: leg.lastFencingEpoch || 1,
          createdAtMs: nowMs,
          updatedAtMs: nowMs
        });
      }
    }
  } else if (topic === 'settlement/payout_paid') {
    if (!fields.payoutId) {
      fail('MISSING_PAYOUT_REFERENCE', 'settlement/payout_paid requires verified payoutId.', 422);
    }
    if (!['CAPTURED', 'DISPUTED'].includes(paymentPlane)) {
      fail('SETTLEMENT_WITHOUT_CAPTURED_PAYMENT', 'Cannot mark settlement payout before payment capture proof.', 409);
    }
    settlementPlane = 'MERCHANT_DIRECT_SETTLED';
    if (ts !== null) {
      settlementWatermarkMs = Math.max(settlementWatermarkMs, ts);
    }
  }

  let mergedAdjustments = existingAdjustments;
  if (updatedAdjustment) {
    mergedAdjustments = mergedAdjustments.map(a => (a.adjustmentId === updatedAdjustment.adjustmentId ? updatedAdjustment : a));
  }
  if (createdAdjustment) {
    mergedAdjustments = [...mergedAdjustments, createdAdjustment];
  }
  const refundTotals = computeLegRefundTotals(mergedAdjustments, leg.legId);

  if (refundTotals.confirmedTotal > 0 && ['CAPTURED', 'DISPUTED'].includes(paymentPlane)) {
    setRefundPlane(isLegFullyRefundedByConfirmedComponents({ ...leg, paymentPlane }, refundTotals) ? 'FULL_REFUND' : 'PARTIAL_REFUND');
  }

  const nextStatus = deriveLegStatusFromPlanes({
    currentStatus: leg.legStatus,
    orderPlane,
    paymentPlane,
    refundPlane
  });

  const nextWatermark = ts !== null ? Math.max(watermark, ts) : watermark;
  const changed =
    nextStatus !== leg.legStatus ||
    orderPlane !== leg.orderPlane ||
    paymentPlane !== leg.paymentPlane ||
    refundPlane !== leg.refundPlane ||
    settlementPlane !== leg.settlementPlane ||
    supplierSettlementPlane !== (leg.supplierSettlementPlane || 'NOT_APPLICABLE') ||
    providerOrderId !== leg.providerOrderId ||
    providerOrderName !== leg.providerOrderName ||
    capturedAtMs !== (leg.capturedAtMs ?? null) ||
    refundTotals.confirmedTotal !== (leg.confirmedRefundTotalCents || 0) ||
    refundTotals.pendingTotal !== (leg.pendingRefundTotalCents || 0) ||
    orderWatermarkMs !== (leg.orderWatermarkMs || 0) ||
    paymentWatermarkMs !== (leg.paymentWatermarkMs || 0) ||
    settlementWatermarkMs !== (leg.settlementWatermarkMs || 0) ||
    supplierSettlementWatermarkMs !== (leg.supplierSettlementWatermarkMs || 0) ||
    nextWatermark !== watermark;

  const nextLeg = changed
    ? deepFreeze({
        ...leg,
        legStatus: nextStatus,
        orderPlane,
        paymentPlane,
        refundPlane,
        settlementPlane,
        supplierSettlementPlane,
        providerOrderId,
        providerOrderName,
        capturedAtMs,
        confirmedRefundTotalCents: refundTotals.confirmedTotal,
        pendingRefundTotalCents: refundTotals.pendingTotal,
        lastWebhookWatermarkMs: nextWatermark,
        orderWatermarkMs,
        paymentWatermarkMs,
        settlementWatermarkMs,
        supplierSettlementWatermarkMs,
        stateVersion: (leg.stateVersion || 1) + 1,
        updatedAtMs: nowMs
      })
    : leg;

  return deepFreeze({
    duplicate: false,
    applied: true,
    inboxEntry: {
      dedupKey,
      providerEventId,
      topic,
      rawPayloadSha256,
      eventTimestampMs: ts ?? 0,
      status: 'APPLIED',
      processedAtMs: nowMs
    },
    nextLeg,
    createdAdjustment,
    updatedAdjustment,
    anomaly: webhookAnomaly
  });
}

export function assertCancelAfterRefundForbidden(leg) {
  if (!leg || typeof leg !== 'object') {
    fail('MISSING_TARGET_LEG', 'Target leg is required.', 400);
  }
  if (
    (leg.refundPlane && leg.refundPlane !== 'NONE') ||
    (leg.confirmedRefundTotalCents || 0) > 0 ||
    (leg.pendingRefundTotalCents || 0) > 0 ||
    ['PARTIALLY_REFUNDED', 'REFUNDED'].includes(leg.legStatus)
  ) {
    fail(
      'CANCEL_AFTER_REFUND_FORBIDDEN',
      'Generic order cancellation after refund initiation or completion is blocked to prevent Collective/supplier payout reversals.',
      409,
      { legId: leg.legId, legStatus: leg.legStatus, refundPlane: leg.refundPlane }
    );
  }
  return true;
}

/**
 * Prepares a fenced PENDING_DISPATCH refund intent BEFORE crossing the external provider
 * boundary. Checks same-key and economicAdjustmentKey replay BEFORE cap math to guarantee
 * idempotent retries and external-automatic-refund convergence, while rejecting differing
 * payloads on reused nonces or economic keys (409).
 */
export function prepareVoidOrRefund({
  attempt,
  leg,
  partnerRecord,
  actorUserId,
  kind,
  merchandiseRefundCents = 0,
  shippingRefundCents = 0,
  taxRefundCents = 0,
  existingAdjustments = [],
  requestNonce,
  economicAdjustmentKey = null,
  nowMs
}) {
  assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
  if (!attempt || attempt.userId === null || attempt.userId !== actorUserId) {
    fail('CROSS_USER_REFUND_DENIED', 'Buyer does not own this checkout attempt.', 403);
  }
  if (attempt.retentionState && attempt.retentionState !== 'ACTIVE') {
    fail('ATTEMPT_RETENTION_LOCKED', 'Cannot initiate refund on non-ACTIVE retention attempt.', 409);
  }
  if (!leg || leg.attemptId !== attempt.attemptId) {
    fail('CROSS_ATTEMPT_OR_UNKNOWN_LEG', 'Target leg does not belong to checkout attempt.', 403);
  }
  if (!partnerRecord || leg.partnerId !== partnerRecord.partnerId) {
    fail('PARTNER_NOT_FOUND', 'Partner record is required and must match leg partnerId.', 400);
  }
  assertOptionAMorEnforced(partnerRecord);
  if (!VALID_REFUND_KINDS.has(kind)) {
    fail('INVALID_REFUND_KIND', `Unsupported adjustment kind "${kind}".`, 400);
  }
  assertNonEmptyString(requestNonce, 'MISSING_REQUEST_NONCE', 'requestNonce is required for refund idempotency.', 128);
  const normalizedEconomicKey = normalizeEconomicAdjustmentKey(economicAdjustmentKey);

  const m = assertIntegerCents(merchandiseRefundCents, 'INVALID_MERCHANDISE_REFUND_CENTS');
  const s = assertIntegerCents(shippingRefundCents, 'INVALID_SHIPPING_REFUND_CENTS');
  const t = assertIntegerCents(taxRefundCents, 'INVALID_TAX_REFUND_CENTS');
  const totalRequested = m + s + t;
  if (totalRequested <= 0) {
    fail('ZERO_REFUND_REQUEST', 'Refund/void total cents must be greater than zero.', 400);
  }

  // Same-key idempotent lookup MUST run before terminal leg status / cap checks so
  // completed FULL_REFUND / CANCEL_VOID replays still return idempotentReuse cleanly.
  const refundIdempotencyKey = sha256Hex(JSON.stringify([attempt.attemptId, leg.legId, leg.partnerId, requestNonce]));
  const existingSameKey = existingAdjustments.find(a => a.refundIdempotencyKey === refundIdempotencyKey);
  if (existingSameKey) {
    if (
      existingSameKey.legId !== leg.legId ||
      existingSameKey.kind !== kind ||
      existingSameKey.merchandiseRefundCents !== m ||
      existingSameKey.shippingRefundCents !== s ||
      existingSameKey.taxRefundCents !== t ||
      (normalizedEconomicKey !== null && (existingSameKey.economicAdjustmentKey || null) !== normalizedEconomicKey)
    ) {
      fail('IDEMPOTENCY_KEY_PAYLOAD_MISMATCH', 'Reused refund requestNonce with different adjustment payload.', 409);
    }
    return deepFreeze({ idempotentReuse: true, adjustment: existingSameKey, nextLeg: leg });
  }

  if (normalizedEconomicKey) {
    const existingByEconomicKey = existingAdjustments.find(
      a => a.legId === leg.legId && a.economicAdjustmentKey === normalizedEconomicKey && a.status !== 'FAILED_VERIFIED_NOT_APPLIED'
    );
    if (existingByEconomicKey) {
      if (
        existingByEconomicKey.merchandiseRefundCents !== m ||
        existingByEconomicKey.shippingRefundCents !== s ||
        existingByEconomicKey.taxRefundCents !== t
      ) {
        fail(
          'ECONOMIC_ADJUSTMENT_AMOUNT_MISMATCH',
          'Local refund request conflicts with existing economicAdjustmentKey component amounts.',
          409
        );
      }
      return deepFreeze({
        idempotentReuse: true,
        deduplicatedBy: 'ECONOMIC_ADJUSTMENT_KEY',
        adjustment: existingByEconomicKey,
        nextLeg: leg
      });
    }
  }

  if (kind === 'CANCEL_VOID') {
    assertCancelAfterRefundForbidden(leg);
    if (partnerRecord.capabilities?.cancelVoidWriteVerified !== true) {
      fail('PARTNER_CANCEL_CAPABILITY_UNVERIFIED', `Partner "${partnerRecord.partnerId}" lacks verified cancel/void capability.`, 503);
    }
    if (partnerRecord.refundPolicy?.allowCancelVoid !== true || leg.allowCancelVoid === false) {
      fail('MERCHANT_POLICY_DISALLOWS_CANCEL_VOID', `Partner "${partnerRecord.partnerId}" refund policy does not authorize pre-capture void.`, 409);
    }
    if (leg.paymentPlane === 'CAPTURED') {
      fail('VOID_REQUIRES_UNCAPTURED_AUTHORIZATION', 'Pre-capture CANCEL_VOID cannot be used after payment capture; use refund.', 409);
    }
    if (leg.legStatus !== 'AUTHORIZED' || leg.paymentPlane !== 'AUTHORIZED') {
      fail('LEG_NOT_ELIGIBLE_FOR_VOID_OR_REFUND', `Leg in status "${leg.legStatus}" cannot be voided.`, 409);
    }
    if (m !== leg.subtotalCents || s !== (leg.shippingCents || 0) || t !== (leg.taxCents || 0)) {
      fail('CANCEL_VOID_AMOUNT_MISMATCH', 'CANCEL_VOID must match exact authorized subtotal, shipping, and tax.', 400);
    }
  } else {
    const policy = partnerRecord.refundPolicy || null;
    const partnerOwnership = resolveRefundPolicyOwnership(policy, { partnerId: partnerRecord.partnerId });
    const partnerPolicyMode = partnerOwnership.policyMode;
    const persistedLegMode = resolveRefundPolicyMode(leg.refundPolicyMode, { partnerId: partnerRecord.partnerId });
    const legProvenance = leg.refundPolicyModeProvenance || 'UNVERIFIED_DEFAULT';
    if (partnerPolicyMode === 'UNKNOWN' || persistedLegMode === 'UNKNOWN') {
      fail('UNKNOWN_REFUND_POLICY_BLOCKS_DISPATCH', `Partner "${partnerRecord.partnerId}" lacks explicit refund policy ownership; local refund dispatch is blocked.`, 409);
    }
    if (partnerPolicyMode === 'THIRD_PARTY' || persistedLegMode === 'THIRD_PARTY') {
      fail('REFUND_OWNED_BY_THIRD_PARTY_POLICY', `Partner "${partnerRecord.partnerId}" delegates refunds to third-party policy; local checkout dispatch is blocked.`, 409);
    }
    if (
      partnerOwnership.provenance !== 'EXPLICIT_VERIFIED_PARTNER_POLICY' ||
      legProvenance !== 'EXPLICIT_VERIFIED_PARTNER_POLICY'
    ) {
      fail('UNKNOWN_REFUND_POLICY_BLOCKS_DISPATCH', `Partner "${partnerRecord.partnerId}" lacks verified explicit refund policy ownership provenance; local refund dispatch is blocked.`, 409);
    }
    if (partnerPolicyMode !== persistedLegMode) {
      fail(
        'PARTNER_POLICY_DRIFT_REQUIRES_REQUOTE',
        `Partner "${partnerRecord.partnerId}" refund policy mode drifted (${persistedLegMode} -> ${partnerPolicyMode}); re-quote or reconciliation required.`,
        409
      );
    }
    if (
      partnerPolicyMode === 'AUTOMATIC' &&
      (policy?.sharedProviderIdempotencyVerified !== true ||
        leg.sharedProviderRefundIdempotencyVerified !== true ||
        normalizedEconomicKey === null)
    ) {
      fail(
        'AUTOMATIC_REFUND_POLICY_HOLDS_LOCAL_DISPATCH',
        `Partner "${partnerRecord.partnerId}" uses AUTOMATIC refund ownership without verified shared provider idempotency; hold local refund dispatch.`,
        409
      );
    }
    if (partnerRecord.capabilities?.refundWriteVerified !== true) {
      fail('PARTNER_REFUND_CAPABILITY_UNVERIFIED', `Partner "${partnerRecord.partnerId}" lacks verified refund capability.`, 503);
    }
    if (!policy || typeof policy !== 'object' || !Number.isInteger(policy.returnWindowDays) || policy.returnWindowDays < 0) {
      fail('MISSING_MERCHANT_REFUND_POLICY', `Partner "${partnerRecord.partnerId}" requires explicit verified refundPolicy.returnWindowDays.`, 409);
    }
    if (!['PAID', 'PARTIALLY_FULFILLED', 'FULFILLED', 'PARTIALLY_REFUNDED'].includes(leg.legStatus) || leg.paymentPlane !== 'CAPTURED') {
      fail('LEG_NOT_ELIGIBLE_FOR_VOID_OR_REFUND', `Leg in status "${leg.legStatus}" cannot be refunded.`, 409);
    }
    const windowAnchor = policy.windowAnchor ?? leg.refundWindowAnchor ?? 'CAPTURED_AT';
    if (!SUPPORTED_REFUND_WINDOW_ANCHORS.includes(windowAnchor)) {
      fail(
        'UNSUPPORTED_REFUND_WINDOW_ANCHOR',
        `Refund windowAnchor "${windowAnchor}" is unsupported; verified carrier delivery timestamps are not persisted.`,
        422,
        { windowAnchor }
      );
    }
    const anchorMs = leg.capturedAtMs;
    if (!Number.isInteger(anchorMs) || anchorMs <= 0) {
      fail(
        'MISSING_VERIFIED_REFUND_WINDOW_ANCHOR',
        'Leg missing immutable policy anchor "capturedAtMs" required to evaluate return window.',
        409,
        { anchorField: 'capturedAtMs' }
      );
    }
    if (!Number.isInteger(nowMs) || anchorMs > nowMs) {
      fail(
        'FUTURE_PROVIDER_TIMESTAMP_REJECTED',
        `Leg capturedAtMs (${anchorMs}) cannot be in the future relative to current clock (${nowMs}).`,
        422,
        { anchorField: 'capturedAtMs', anchorMs, nowMs }
      );
    }
    if (nowMs > anchorMs + policy.returnWindowDays * DAY_MS) {
      fail('REFUND_WINDOW_EXPIRED', `Partner "${partnerRecord.partnerId}" return window (${policy.returnWindowDays} days) has expired.`, 409);
    }
    if (kind === 'PARTIAL_REFUND' && (policy.allowPartialRefund !== true || leg.allowPartialRefund === false)) {
      fail('MERCHANT_POLICY_DISALLOWS_PARTIAL_REFUND', `Partner "${partnerRecord.partnerId}" refund policy disallows partial refunds.`, 409);
    }
    if (s > 0 && (policy.refundableShipping !== true || leg.shippingRefundable === false)) {
      fail('MERCHANT_POLICY_DISALLOWS_SHIPPING_REFUND', `Partner "${partnerRecord.partnerId}" refund policy disallows shipping refunds.`, 409);
    }
  }

  const priorTotals = computeLegRefundTotals(existingAdjustments, leg.legId);
  if (
    priorTotals.reservedMerch + m > leg.subtotalCents ||
    priorTotals.reservedShip + s > (leg.shippingCents || 0) ||
    priorTotals.reservedTax + t > (leg.taxCents || 0)
  ) {
    fail(
      'CUMULATIVE_REFUND_EXCEEDS_LEG_COMPONENT',
      'Requested adjustment plus reserved/confirmed adjustments exceeds captured/authorized component cap.',
      409,
      {
        priorReserved: priorTotals.reservedTotal,
        requestedTotal: totalRequested,
        finalLegTotalCents: leg.finalLegTotalCents
      }
    );
  }

  if (kind === 'FULL_REFUND') {
    if (priorTotals.pendingTotal > 0) {
      fail(
        'PENDING_ADJUSTMENTS_BLOCK_FULL_REFUND',
        'Cannot initiate FULL_REFUND while unconfirmed pending or ambiguous adjustments remain.',
        409,
        { pendingTotal: priorTotals.pendingTotal }
      );
    }
    const policy = partnerRecord.refundPolicy;
    const shipRefundAllowed = policy.refundableShipping === true && leg.shippingRefundable !== false;
    const expectedShipComplete = shipRefundAllowed ? priorTotals.confirmedShip + s === (leg.shippingCents || 0) : s === 0;
    if (priorTotals.confirmedMerch + m !== leg.subtotalCents || priorTotals.confirmedTax + t !== (leg.taxCents || 0) || !expectedShipComplete) {
      fail('FULL_REFUND_AMOUNT_MISMATCH', 'FULL_REFUND must complete full confirmed eligible components.', 400);
    }
  }

  const policyForKey = partnerRecord.refundPolicy || null;
  const resolvedModeForKey = resolveRefundPolicyMode(policyForKey?.policyMode, { partnerId: partnerRecord.partnerId });
  const pendingAdjustment = deepFreeze({
    adjustmentId: deterministicUuid('checkout-adjustment', attempt.attemptId, leg.legId, refundIdempotencyKey),
    attemptId: attempt.attemptId,
    legId: leg.legId,
    partnerId: leg.partnerId,
    providerRefundId: null,
    refundIdempotencyKey,
    economicAdjustmentKey: normalizedEconomicKey,
    sharedProviderIdempotencyKey:
      resolvedModeForKey === 'AUTOMATIC' || policyForKey?.sharedProviderIdempotencyVerified === true
        ? normalizedEconomicKey
        : null,
    kind,
    currency: CURRENCY_USD,
    merchandiseRefundCents: m,
    shippingRefundCents: s,
    taxRefundCents: t,
    totalRefundCents: totalRequested,
    status: 'PENDING_DISPATCH',
    fencingEpoch: (attempt.lastFencingEpoch || 1),
    createdAtMs: nowMs,
    updatedAtMs: nowMs
  });

  const nextTotals = computeLegRefundTotals([...existingAdjustments, pendingAdjustment], leg.legId);
  const nextLeg = deepFreeze({
    ...leg,
    confirmedRefundTotalCents: nextTotals.confirmedTotal,
    pendingRefundTotalCents: nextTotals.pendingTotal,
    stateVersion: (leg.stateVersion || 1) + 1,
    updatedAtMs: nowMs
  });

  return deepFreeze({ idempotentReuse: false, adjustment: pendingAdjustment, nextLeg });
}

function mapProviderAdjustmentStatus(providerStatus) {
  if (providerStatus === 'CONFIRMED') {
    return 'CONFIRMED';
  }
  if (providerStatus === 'PENDING' || providerStatus === 'PENDING_PROVIDER') {
    return 'PENDING_PROVIDER';
  }
  if (providerStatus === 'AMBIGUOUS' || providerStatus === 'IN_FLIGHT_AMBIGUOUS') {
    return 'IN_FLIGHT_AMBIGUOUS';
  }
  if (providerStatus === 'FAILED' || providerStatus === 'FAILED_VERIFIED_NOT_APPLIED') {
    return 'FAILED_VERIFIED_NOT_APPLIED';
  }
  fail('INVALID_PROVIDER_REFUND_OUTCOME', `Unsupported provider refund outcome "${providerStatus}".`, 422);
}

/**
 * Transitions a pre-persisted adjustment after provider dispatch or reconciliation.
 * Terminal CONFIRMED and FAILED_VERIFIED_NOT_APPLIED adjustments are strictly immutable.
 */
export function applyVoidOrRefundOutcome({ leg, pendingAdjustment, providerOutcome, err = null, existingAdjustments = [], nowMs }) {
  if (!pendingAdjustment || !ADJUSTMENT_STATUSES.includes(pendingAdjustment.status)) {
    fail('INVALID_ADJUSTMENT_RECORD', 'Pending adjustment record is required.', 400);
  }
  if (pendingAdjustment.status === 'CONFIRMED' || pendingAdjustment.status === 'FAILED_VERIFIED_NOT_APPLIED') {
    fail(
      'IMMUTABLE_ADJUSTMENT_STATUS_TRANSITION',
      `Adjustment "${pendingAdjustment.adjustmentId}" is already terminal (${pendingAdjustment.status}) and immutable.`,
      409,
      { status: pendingAdjustment.status }
    );
  }

  let nextStatus;
  let providerRefundId =
    typeof pendingAdjustment.providerRefundId === 'string' && pendingAdjustment.providerRefundId.trim() !== ''
      ? pendingAdjustment.providerRefundId.trim()
      : null;

  if (err) {
    nextStatus = err.beforeProviderAcceptance === true ? 'FAILED_VERIFIED_NOT_APPLIED' : 'IN_FLIGHT_AMBIGUOUS';
  } else {
    nextStatus = mapProviderAdjustmentStatus(providerOutcome?.status);
    const incomingRefundId =
      typeof providerOutcome?.providerRefundId === 'string' && providerOutcome.providerRefundId.trim() !== ''
        ? providerOutcome.providerRefundId.trim()
        : null;
    if (providerRefundId && incomingRefundId && incomingRefundId !== providerRefundId) {
      fail(
        'IMMUTABLE_PROVIDER_REFUND_ID',
        `Adjustment "${pendingAdjustment.adjustmentId}" is already bound to providerRefundId "${providerRefundId}" and cannot be overwritten with "${incomingRefundId}".`,
        409,
        { existingProviderRefundId: providerRefundId, incomingProviderRefundId: incomingRefundId }
      );
    }
    providerRefundId = incomingRefundId || providerRefundId;
  }

  const nextAdjustment = deepFreeze({
    ...pendingAdjustment,
    status: nextStatus,
    providerRefundId,
    updatedAtMs: nowMs
  });

  const others = existingAdjustments.filter(a => a.adjustmentId !== nextAdjustment.adjustmentId);
  const allAdjustments = [...others, nextAdjustment];
  const nextTotals = computeLegRefundTotals(allAdjustments, leg.legId);

  let nextRefundPlane = leg.refundPlane || 'NONE';
  if (nextTotals.confirmedTotal > 0 && ['CAPTURED', 'DISPUTED'].includes(leg.paymentPlane)) {
    nextRefundPlane = isLegFullyRefundedByConfirmedComponents(leg, nextTotals) ? 'FULL_REFUND' : 'PARTIAL_REFUND';
  }
  const nextOrderPlane =
    nextStatus === 'CONFIRMED' && nextAdjustment.kind === 'CANCEL_VOID' ? 'CANCELLED' : (leg.orderPlane || 'NONE');

  const nextLegStatus = deriveLegStatusFromPlanes({
    currentStatus: leg.legStatus,
    orderPlane: nextOrderPlane,
    paymentPlane: leg.paymentPlane || 'NONE',
    refundPlane: nextRefundPlane
  });

  const nextLeg = deepFreeze({
    ...leg,
    legStatus: nextLegStatus,
    orderPlane: nextOrderPlane,
    refundPlane: nextRefundPlane,
    confirmedRefundTotalCents: nextTotals.confirmedTotal,
    pendingRefundTotalCents: nextTotals.pendingTotal,
    stateVersion: (leg.stateVersion || 1) + 1,
    updatedAtMs: nowMs
  });

  return deepFreeze({ nextAdjustment, nextLeg });
}

/**
 * Evaluates whether a local refund or lookup outcome converges on the same provider effect,
 * cleanly advances an unbound pending row, or collides with an already-bound / terminal
 * webhook effect (PENDING_PROVIDER, IN_FLIGHT_AMBIGUOUS, or CONFIRMED) requiring preservation.
 */
export function resolveConcurrentWebhookAndLocalRefundRace({
  leg,
  persistedAdjustment = null,
  confirmedWebhookAdjustment = null,
  localPendingAdjustment,
  providerOutcome = null,
  err = null,
  existingAdjustments = [],
  nowMs
}) {
  const storedAdj = persistedAdjustment || confirmedWebhookAdjustment;
  if (!storedAdj) {
    fail('ADJUSTMENT_NOT_FOUND', 'Target adjustment record missing during race resolution.', 404);
  }
  const storedProviderRefundId =
    typeof storedAdj.providerRefundId === 'string' && storedAdj.providerRefundId.trim() !== ''
      ? storedAdj.providerRefundId.trim()
      : null;
  const localProviderRefundId =
    !err && typeof providerOutcome?.providerRefundId === 'string' && providerOutcome.providerRefundId.trim() !== ''
      ? providerOutcome.providerRefundId.trim()
      : null;
  const changedConcurrentlyAfterStart =
    Boolean(localPendingAdjustment) &&
    (storedAdj.status !== localPendingAdjustment.status ||
      (storedAdj.providerRefundId || null) !== (localPendingAdjustment.providerRefundId || null) ||
      storedAdj.updatedAtMs !== localPendingAdjustment.updatedAtMs);

  // 1) Pre-acceptance failure or verified provider non-application:
  if (
    (err && err.beforeProviderAcceptance === true) ||
    (!err && ['FAILED', 'FAILED_VERIFIED_NOT_APPLIED'].includes(providerOutcome?.status))
  ) {
    if (changedConcurrentlyAfterStart && (storedProviderRefundId !== null || storedAdj.status !== 'PENDING_DISPATCH')) {
      return deepFreeze({
        convergedSingleEffect: true,
        targetAdjustmentUpdate: null,
        distinctDuplicateAdjustment: null,
        anomaly: null,
        nextLeg: leg
      });
    }
    const postClean = applyVoidOrRefundOutcome({
      leg,
      pendingAdjustment: storedAdj,
      providerOutcome,
      err,
      existingAdjustments,
      nowMs
    });
    return deepFreeze({
      convergedSingleEffect: false,
      targetAdjustmentUpdate: postClean.nextAdjustment,
      distinctDuplicateAdjustment: null,
      anomaly: null,
      nextLeg: postClean.nextLeg
    });
  }

  // 2) Same verified providerRefundId converges cleanly (updating stored pending row if local confirmed it):
  if (!err && localProviderRefundId && storedProviderRefundId && localProviderRefundId === storedProviderRefundId) {
    const mappedLocalStatus = mapProviderAdjustmentStatus(providerOutcome?.status);
    if (
      storedAdj.status === 'CONFIRMED' ||
      storedAdj.status === mappedLocalStatus ||
      ['PENDING_PROVIDER', 'IN_FLIGHT_AMBIGUOUS'].includes(mappedLocalStatus)
    ) {
      return deepFreeze({
        convergedSingleEffect: true,
        targetAdjustmentUpdate: null,
        distinctDuplicateAdjustment: null,
        anomaly: null,
        nextLeg: leg
      });
    }
    const promoted = applyVoidOrRefundOutcome({
      leg,
      pendingAdjustment: storedAdj,
      providerOutcome,
      err: null,
      existingAdjustments,
      nowMs
    });
    return deepFreeze({
      convergedSingleEffect: false,
      targetAdjustmentUpdate: promoted.nextAdjustment,
      distinctDuplicateAdjustment: null,
      anomaly: null,
      nextLeg: promoted.nextLeg
    });
  }

  // 3) No conflicting prior providerRefundId binding and stored row is non-terminal:
  if (
    !['CONFIRMED', 'FAILED_VERIFIED_NOT_APPLIED'].includes(storedAdj.status) &&
    storedProviderRefundId === null
  ) {
    const postNormal = applyVoidOrRefundOutcome({
      leg,
      pendingAdjustment: storedAdj,
      providerOutcome,
      err,
      existingAdjustments,
      nowMs
    });
    return deepFreeze({
      convergedSingleEffect: false,
      targetAdjustmentUpdate: postNormal.nextAdjustment,
      distinctDuplicateAdjustment: null,
      anomaly: null,
      nextLeg: postNormal.nextLeg
    });
  }

  // 4) Stored row is terminal OR bound to a distinct providerRefundId (even PENDING_PROVIDER / IN_FLIGHT_AMBIGUOUS):
  // Preserve stored row ('ref_A') intact and record distinct/ambiguous outcome ('ref_B') + anomaly.
  const distinctIdempKey = sha256Hex(
    JSON.stringify(['local_race_distinct_refund', leg.attemptId, leg.legId, localPendingAdjustment.refundIdempotencyKey, localProviderRefundId || 'ambiguous'])
  );
  const distinctAdjId = deterministicUuid('checkout-adjustment', leg.attemptId, leg.legId, distinctIdempKey);
  if (existingAdjustments.some(a => a.adjustmentId === distinctAdjId)) {
    return deepFreeze({
      convergedSingleEffect: true,
      targetAdjustmentUpdate: null,
      distinctDuplicateAdjustment: null,
      anomaly: null,
      nextLeg: leg
    });
  }

  const localStatus = err ? 'IN_FLIGHT_AMBIGUOUS' : mapProviderAdjustmentStatus(providerOutcome?.status);
  const priorTotals = computeLegRefundTotals(existingAdjustments, leg.legId);
  const m = localPendingAdjustment.merchandiseRefundCents;
  const s = localPendingAdjustment.shippingRefundCents;
  const t = localPendingAdjustment.taxRefundCents;
  const exceedsCap =
    priorTotals.reservedMerch + m > leg.subtotalCents ||
    priorTotals.reservedShip + s > (leg.shippingCents || 0) ||
    priorTotals.reservedTax + t > (leg.taxCents || 0);

  const anomalyFlags = exceedsCap
    ? ['POTENTIAL_DUPLICATE_PROVIDER_REFUND_ANOMALY', 'OVER_CAP_DUPLICATE_PROVIDER_REFUND_ANOMALY']
    : (localStatus === 'CONFIRMED' || localProviderRefundId !== null
        ? ['POTENTIAL_DUPLICATE_PROVIDER_REFUND_ANOMALY']
        : ['AMBIGUOUS_CONCURRENT_REFUND_ANOMALY']);

  const anomaly = deepFreeze({
    anomalyId: deterministicUuid(
      'checkout-refund-race-anomaly',
      leg.attemptId,
      leg.legId,
      localPendingAdjustment.adjustmentId,
      localProviderRefundId || 'ambiguous'
    ),
    attemptId: leg.attemptId,
    legId: leg.legId,
    partnerId: leg.partnerId,
    anomalyFlags,
    providerPaymentRef: localProviderRefundId || storedProviderRefundId || leg.providerPaymentRef || null,
    detectedAtMs: nowMs
  });

  if (exceedsCap) {
    const disputedLeg = deepFreeze({
      ...leg,
      paymentPlane: 'DISPUTED',
      legStatus: 'DISPUTED',
      stateVersion: (leg.stateVersion || 1) + 1,
      updatedAtMs: nowMs
    });
    return deepFreeze({
      convergedSingleEffect: false,
      targetAdjustmentUpdate: null,
      distinctDuplicateAdjustment: null,
      anomaly,
      nextLeg: disputedLeg
    });
  }

  const distinctDuplicateAdjustment = deepFreeze({
    ...localPendingAdjustment,
    adjustmentId: distinctAdjId,
    refundIdempotencyKey: distinctIdempKey,
    providerRefundId: localProviderRefundId,
    status: localStatus,
    createdAtMs: nowMs,
    updatedAtMs: nowMs
  });

  const nextTotals = computeLegRefundTotals([...existingAdjustments, distinctDuplicateAdjustment], leg.legId);
  let nextRefundPlane = leg.refundPlane || 'NONE';
  if (nextTotals.confirmedTotal > 0 && ['CAPTURED', 'DISPUTED'].includes(leg.paymentPlane)) {
    nextRefundPlane = isLegFullyRefundedByConfirmedComponents(leg, nextTotals) ? 'FULL_REFUND' : 'PARTIAL_REFUND';
  }
  const nextLegStatus = deriveLegStatusFromPlanes({
    currentStatus: leg.legStatus,
    orderPlane: leg.orderPlane || 'NONE',
    paymentPlane: leg.paymentPlane || 'NONE',
    refundPlane: nextRefundPlane
  });
  const nextLeg = deepFreeze({
    ...leg,
    legStatus: nextLegStatus,
    refundPlane: nextRefundPlane,
    confirmedRefundTotalCents: nextTotals.confirmedTotal,
    pendingRefundTotalCents: nextTotals.pendingTotal,
    stateVersion: (leg.stateVersion || 1) + 1,
    updatedAtMs: nowMs
  });

  return deepFreeze({
    convergedSingleEffect: false,
    targetAdjustmentUpdate: null,
    distinctDuplicateAdjustment,
    anomaly,
    nextLeg
  });
}

const TERMINAL_OR_REFUND_RECONCILE_FORBIDDEN_STATUSES = new Set([
  'PARTIALLY_FULFILLED',
  'FULFILLED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'DISPUTED',
  'CANCELLED'
]);

export function reconcileLegFromProviderLookup({
  leg,
  expectedLegVersion,
  latestSubmissionIntent = null,
  targetAttemptFencingEpoch = null,
  lookupResult,
  nowMs
}) {
  if (!leg || !lookupResult || typeof lookupResult !== 'object') {
    fail('MISSING_RECONCILE_CONTEXT', 'Leg and lookupResult are required.', 400);
  }
  assertNoForbiddenStatusRepairMutation(lookupResult, 'reconcileLookupResult');
  if (!Number.isInteger(expectedLegVersion) || leg.stateVersion !== expectedLegVersion) {
    fail('CONCURRENT_LEG_STATE_CONFLICT', 'Reconciliation leg stateVersion mismatch against expectedLegVersion.', 409, {
      expectedLegVersion,
      actualLegVersion: leg.stateVersion
    });
  }
  if (!latestSubmissionIntent || !latestSubmissionIntent.intentId) {
    fail('MISSING_SUBMISSION_INTENT_FOR_RECONCILE', 'Cannot reconcile leg without persisted dispatch submission intent.', 409);
  }
  const immutableDispatchEpoch =
    Number.isInteger(leg.dispatchFencingEpoch) && leg.dispatchFencingEpoch > 0
      ? leg.dispatchFencingEpoch
      : (leg.lastFencingEpoch || 1);
  if (
    latestSubmissionIntent.legId !== leg.legId ||
    latestSubmissionIntent.attemptId !== leg.attemptId ||
    latestSubmissionIntent.partnerId !== leg.partnerId ||
    latestSubmissionIntent.fencingEpoch !== immutableDispatchEpoch ||
    immutableDispatchEpoch > (leg.lastFencingEpoch || 1) ||
    (Number.isInteger(latestSubmissionIntent.lastReconciledFencingEpoch) &&
      latestSubmissionIntent.lastReconciledFencingEpoch > (leg.lastFencingEpoch || 1)) ||
    latestSubmissionIntent.retryGeneration !== leg.retryGeneration
  ) {
    fail('RECONCILE_INTENT_MISMATCH', 'Submission intent does not belong to target leg dispatch epoch or generation.', 409);
  }
  const baseEpoch = leg.lastFencingEpoch || immutableDispatchEpoch;
  if (targetAttemptFencingEpoch !== null && targetAttemptFencingEpoch !== undefined) {
    if (!Number.isInteger(targetAttemptFencingEpoch) || targetAttemptFencingEpoch < baseEpoch) {
      fail('CONCURRENT_STATE_CONFLICT', 'Target attempt fencingEpoch is stale relative to ambiguous leg dispatch epoch.', 409);
    }
  }
  const nextLegEpoch = Number.isInteger(targetAttemptFencingEpoch) ? targetAttemptFencingEpoch : baseEpoch;

  if (
    TERMINAL_OR_REFUND_RECONCILE_FORBIDDEN_STATUSES.has(leg.legStatus) ||
    (leg.refundPlane && leg.refundPlane !== 'NONE') ||
    (leg.confirmedRefundTotalCents || 0) > 0 ||
    (leg.pendingRefundTotalCents || 0) > 0 ||
    ['PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED'].includes(leg.orderPlane) ||
    leg.paymentPlane === 'DISPUTED'
  ) {
    fail('RECONCILE_FORBIDDEN_IN_TERMINAL_OR_REFUND_STATE', `Cannot run lookup reconciliation after terminal/refund progression (${leg.legStatus}).`, 409);
  }
  if (leg.legStatus !== 'IN_FLIGHT_AMBIGUOUS' && leg.legStatus !== 'ACTION_REQUIRED') {
    fail('LEG_NOT_RECONCILABLE', `Leg status "${leg.legStatus}" does not require ambiguity reconciliation.`, 409);
  }

  if (
    lookupResult.legId !== leg.legId ||
    lookupResult.partnerId !== leg.partnerId ||
    String(lookupResult.shopDomain || '').trim().toLowerCase() !== leg.shopDomain.toLowerCase()
  ) {
    fail('RECONCILE_IDENTITY_MISMATCH', 'Provider lookup result identity does not match leg merchant/ID.', 409);
  }
  if (lookupResult.submissionIdempotencyKey !== latestSubmissionIntent.submissionIdempotencyKey) {
    fail('RECONCILE_INTENT_MISMATCH', 'Provider lookup result submissionIdempotencyKey does not match latest submission intent.', 409);
  }

  const expectedAmountCents = latestSubmissionIntent.expectedAmountCents;
  const minTsFloor = leg.quotedAtMs ?? MIN_PLAUSIBLE_PROVIDER_TS_MS;

  if (lookupResult.outcome === 'ORDER_AND_PAYMENT_CONFIRMED') {
    if (typeof lookupResult.captured !== 'boolean') {
      fail('INVALID_RECONCILE_CAPTURE_FLAG', 'ORDER_AND_PAYMENT_CONFIRMED requires boolean captured flag.', 422);
    }
    if (leg.paymentPlane === 'CAPTURED' && lookupResult.captured === false) {
      fail('RECONCILE_CANNOT_DOWNGRADE_CAPTURED_PAYMENT', 'Cannot downgrade already-CAPTURED leg to uncaptured AUTHORIZED.', 409);
    }
    const providerOrderId = assertNonEmptyString(
      lookupResult.providerOrderId,
      'MISSING_PROVIDER_ORDER_ID',
      'ORDER_AND_PAYMENT_CONFIRMED requires non-empty providerOrderId.',
      128
    );
    const providerPaymentRef = assertNonEmptyString(
      lookupResult.providerPaymentRef,
      'MISSING_PROVIDER_PAYMENT_ID',
      'ORDER_AND_PAYMENT_CONFIRMED requires non-empty providerPaymentRef.',
      128
    );
    if (leg.providerOrderId && leg.providerOrderId !== providerOrderId) {
      fail('RECONCILE_ORDER_ID_CONFLICT', 'Lookup providerOrderId conflicts with existing leg providerOrderId.', 409);
    }
    if (leg.providerPaymentRef && leg.providerPaymentRef !== providerPaymentRef) {
      fail('RECONCILE_PAYMENT_ID_CONFLICT', 'Lookup providerPaymentRef conflicts with existing leg providerPaymentRef.', 409);
    }
    if (lookupResult.currency !== CURRENCY_USD) {
      fail('RECONCILE_CURRENCY_MISMATCH', 'Provider lookup currency must match USD.', 409);
    }
    if (
      !Number.isInteger(lookupResult.amountCents) ||
      lookupResult.amountCents !== expectedAmountCents ||
      lookupResult.amountCents !== leg.finalLegTotalCents
    ) {
      fail('RECONCILE_AMOUNT_MISMATCH', 'Provider lookup amountCents does not match consented intent/leg amount.', 409);
    }

    const nextPaymentPlane = lookupResult.captured ? 'CAPTURED' : 'AUTHORIZED';
    const nextSettlementPlane = lookupResult.captured ? 'UNOBSERVED_MERCHANT_PSP' : 'NOT_APPLICABLE';
    const verifiedCaptureMs = lookupResult.captured
      ? normalizeVerifiedProviderTimestampMs(lookupResult.capturedAtMs, {
          nowMs,
          minBoundMs: minTsFloor,
          fieldName: 'lookupResult.capturedAtMs'
        })
      : null;
    if (
      lookupResult.captured &&
      leg.capturedAtMs !== null &&
      leg.capturedAtMs !== undefined &&
      verifiedCaptureMs !== null &&
      verifiedCaptureMs !== leg.capturedAtMs
    ) {
      fail('RECONCILE_CAPTURE_TIMESTAMP_CONFLICT', 'Lookup capturedAtMs conflicts with existing leg capturedAtMs.', 409);
    }
    const nextCapturedAtMs = lookupResult.captured ? (leg.capturedAtMs ?? verifiedCaptureMs) : (leg.capturedAtMs ?? null);
    const nextStatus = deriveLegStatusFromPlanes({
      currentStatus: leg.legStatus,
      orderPlane: 'CREATED',
      paymentPlane: nextPaymentPlane,
      refundPlane: leg.refundPlane || 'NONE'
    });
    const nextLeg = deepFreeze({
      ...leg,
      legStatus: nextStatus,
      orderPlane: 'CREATED',
      paymentPlane: nextPaymentPlane,
      settlementPlane: nextSettlementPlane,
      providerOrderId,
      providerPaymentRef,
      providerOrderName: lookupResult.providerOrderName || leg.providerOrderName || null,
      capturedAtMs: nextCapturedAtMs,
      dispatchFencingEpoch: immutableDispatchEpoch,
      lastFencingEpoch: nextLegEpoch,
      stateVersion: leg.stateVersion + 1,
      updatedAtMs: nowMs
    });
    const reconcileBinding = deepFreeze({
      intentId: latestSubmissionIntent.intentId,
      submissionIdempotencyKey: latestSubmissionIntent.submissionIdempotencyKey,
      retryGeneration: latestSubmissionIntent.retryGeneration,
      dispatchFencingEpoch: latestSubmissionIntent.fencingEpoch,
      priorLegFencingEpoch: baseEpoch,
      targetAttemptFencingEpoch: nextLegEpoch,
      resolvedIntentStatus: 'RECONCILED_CONFIRMED'
    });
    return deepFreeze({ nextLeg, anomaly: null, reconcileBinding });
  }

  if (lookupResult.outcome === 'VERIFIED_UNCHARGED_NO_ORDER') {
    if (
      leg.paymentPlane === 'CAPTURED' ||
      leg.paymentPlane === 'AUTHORIZED' ||
      leg.orderPlane !== 'NONE' ||
      Boolean(leg.providerOrderId) ||
      Boolean(leg.providerPaymentRef)
    ) {
      fail('RECONCILE_CANNOT_DOWNGRADE_CAPTURED_PAYMENT', 'Cannot mark leg uncharged when payment or order evidence already exists.', 409);
    }
    const nextLeg = deepFreeze({
      ...leg,
      legStatus: 'FAILED_VERIFIED_UNCHARGED',
      dispatchFencingEpoch: immutableDispatchEpoch,
      lastFencingEpoch: nextLegEpoch,
      stateVersion: leg.stateVersion + 1,
      updatedAtMs: nowMs
    });
    const reconcileBinding = deepFreeze({
      intentId: latestSubmissionIntent.intentId,
      submissionIdempotencyKey: latestSubmissionIntent.submissionIdempotencyKey,
      retryGeneration: latestSubmissionIntent.retryGeneration,
      dispatchFencingEpoch: latestSubmissionIntent.fencingEpoch,
      priorLegFencingEpoch: baseEpoch,
      targetAttemptFencingEpoch: nextLegEpoch,
      resolvedIntentStatus: 'RECONCILED_UNCHARGED'
    });
    return deepFreeze({ nextLeg, anomaly: null, reconcileBinding });
  }

  if (lookupResult.outcome === 'PAYMENT_CAPTURED_WITHOUT_ORDER') {
    const providerPaymentRef = assertNonEmptyString(
      lookupResult.providerPaymentRef,
      'MISSING_PROVIDER_PAYMENT_ID',
      'PAYMENT_CAPTURED_WITHOUT_ORDER requires non-empty providerPaymentRef.',
      128
    );
    if (leg.providerPaymentRef && leg.providerPaymentRef !== providerPaymentRef) {
      fail('RECONCILE_PAYMENT_ID_CONFLICT', 'Lookup providerPaymentRef conflicts with existing leg providerPaymentRef.', 409);
    }
    if (lookupResult.currency !== CURRENCY_USD) {
      fail('RECONCILE_CURRENCY_MISMATCH', 'Provider lookup currency must match USD.', 409);
    }
    if (!Number.isInteger(lookupResult.amountCents) || lookupResult.amountCents <= 0) {
      fail('RECONCILE_AMOUNT_MISMATCH', 'PAYMENT_CAPTURED_WITHOUT_ORDER requires positive integer amountCents.', 409);
    }
    const verifiedCaptureMs = normalizeVerifiedProviderTimestampMs(lookupResult.capturedAtMs, {
      nowMs,
      minBoundMs: minTsFloor,
      fieldName: 'lookupResult.capturedAtMs'
    });
    if (
      leg.capturedAtMs !== null &&
      leg.capturedAtMs !== undefined &&
      verifiedCaptureMs !== null &&
      verifiedCaptureMs !== leg.capturedAtMs
    ) {
      fail('RECONCILE_CAPTURE_TIMESTAMP_CONFLICT', 'Lookup capturedAtMs conflicts with existing leg capturedAtMs.', 409);
    }
    const anomalyFlags = ['PAYMENT_WITHOUT_ORDER_ANOMALY'];
    if (Number.isInteger(expectedAmountCents) && lookupResult.amountCents !== expectedAmountCents) {
      anomalyFlags.push('CAPTURED_AMOUNT_MISMATCH_ANOMALY');
    }

    const nextLeg = deepFreeze({
      ...leg,
      legStatus: 'IN_FLIGHT_AMBIGUOUS',
      orderPlane: 'NONE',
      paymentPlane: 'CAPTURED',
      settlementPlane: 'UNOBSERVED_MERCHANT_PSP',
      providerPaymentRef,
      capturedAtMs: leg.capturedAtMs ?? verifiedCaptureMs,
      dispatchFencingEpoch: immutableDispatchEpoch,
      lastFencingEpoch: nextLegEpoch,
      stateVersion: leg.stateVersion + 1,
      updatedAtMs: nowMs
    });
    const anomaly = deepFreeze({
      anomalyId: deterministicUuid('checkout-anomaly', leg.attemptId, leg.legId, nowMs),
      attemptId: leg.attemptId,
      legId: leg.legId,
      partnerId: leg.partnerId,
      anomalyFlags,
      providerPaymentRef,
      detectedAtMs: nowMs
    });
    const reconcileBinding = deepFreeze({
      intentId: latestSubmissionIntent.intentId,
      submissionIdempotencyKey: latestSubmissionIntent.submissionIdempotencyKey,
      retryGeneration: latestSubmissionIntent.retryGeneration,
      dispatchFencingEpoch: latestSubmissionIntent.fencingEpoch,
      priorLegFencingEpoch: baseEpoch,
      targetAttemptFencingEpoch: nextLegEpoch,
      resolvedIntentStatus: 'RECONCILED_ANOMALY'
    });
    return deepFreeze({ nextLeg, anomaly, reconcileBinding });
  }

  fail('UNRECOGNIZED_RECONCILE_OUTCOME', `Unsupported reconciliation outcome "${lookupResult.outcome}".`, 422);
}

export function planAccountDeletionRetention({
  attempt,
  actorUserId,
  hasConsentedOrFinancialHistory,
  retentionPolicyRef,
  retentionExpiryMs = null,
  nowMs
}) {
  assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
  if (!attempt || attempt.userId === null || attempt.userId !== actorUserId) {
    fail('CROSS_USER_RETENTION_DENIED', 'Authenticated user does not own attempt.', 403);
  }
  if (!retentionPolicyRef || typeof retentionPolicyRef !== 'string' || !retentionPolicyRef.trim()) {
    fail('RETENTION_POLICY_DECISION_REQUIRED', 'Explicit counsel retentionPolicyRef is required before account deletion transition.', 400);
  }

  if (!hasConsentedOrFinancialHistory) {
    return deepFreeze({
      disposition: 'SCRUBBED_UNCONSENTED_EPHEMERAL_DRAFT',
      purgeSecretTokensForAttempt: true,
      nextAttempt: deepFreeze({
        ...attempt,
        userId: null,
        destinationHash: '0'.repeat(64),
        retentionState: 'SCRUBBED_ELIGIBLE',
        retentionPolicyRef: retentionPolicyRef.trim(),
        retentionExpiresAtMs: nowMs,
        stateVersion: (attempt.stateVersion || 1) + 1,
        updatedAtMs: nowMs
      })
    });
  }

  if (retentionExpiryMs !== null && retentionExpiryMs !== undefined) {
    assertSafeNonNegInt(retentionExpiryMs, 'INVALID_RETENTION_EXPIRY', 'Explicit retentionExpiryMs must be a positive future epoch ms.');
    if (retentionExpiryMs <= nowMs) {
      fail('INVALID_RETENTION_EXPIRY', 'retentionExpiryMs must be strictly greater than current timestamp.', 400);
    }
    return deepFreeze({
      disposition: 'PSEUDONYMIZED_FINANCIAL_AND_CONSENT_HISTORY_PRESERVED',
      purgeSecretTokensForAttempt: true,
      nextAttempt: deepFreeze({
        ...attempt,
        userId: null,
        retentionState: 'PSEUDONYMIZED_PENDING_RETENTION_EXPIRY',
        retentionPolicyRef: retentionPolicyRef.trim(),
        retentionExpiresAtMs: retentionExpiryMs,
        stateVersion: (attempt.stateVersion || 1) + 1,
        updatedAtMs: nowMs
      })
    });
  }

  return deepFreeze({
    disposition: 'PSEUDONYMIZED_FINANCIAL_AND_CONSENT_HISTORY_PRESERVED',
    purgeSecretTokensForAttempt: true,
    nextAttempt: deepFreeze({
      ...attempt,
      userId: null,
      retentionState: 'PSEUDONYMIZED_AWAITING_OWNER_RETENTION_POLICY',
      retentionPolicyRef: retentionPolicyRef.trim(),
      retentionExpiresAtMs: null,
      stateVersion: (attempt.stateVersion || 1) + 1,
      updatedAtMs: nowMs
    })
  });
}
