// PROPOSED SOURCE-ONLY MODULE (R9, 2026-11-16) — NOT EXECUTED, LIVE CHECKOUT DISABLED BY DEFAULT.
import {
  ALLOWED_MOR_MODEL,
  ALLOWED_PRE_CAPTURE_FULFILLMENT_CHANNELS,
  CURRENCY_USD,
  assertCanonicalUuid,
  assertIntegerCents,
  assertNoForbiddenStatusRepairMutation,
  assertNonEmptyString,
  assertValidLeaseOwner,
  deepFreeze,
  deterministicUuid,
  fail,
  normalizeVerifiedProviderTimestampMs
} from './checkout-v2-domain.mjs';

export const MIN_LEASE_DURATION_MS = 1_000;
export const MAX_LEASE_DURATION_MS = 60_000;
export const DEFAULT_LEASE_DURATION_MS = 30_000;

export const MUTABLE_PRE_EXECUTION_ATTEMPT_STATUSES = Object.freeze([
  'DRAFT',
  'QUOTING',
  'QUOTE_READY',
  'REQUOTE_REQUIRED',
  'AWAITING_PARTIAL_CONSENT',
  'CONSENTED'
]);

const MUTABLE_PRE_EXECUTION_LEG_STATUSES = new Set([
  'DRAFT',
  'QUOTE_READY',
  'SKIPPED_BY_USER_PARTIAL',
  'BLOCKED_UNAVAILABLE',
  'RETIRED_ON_REQUOTE'
]);

export const LEG_TRANSITIONS = deepFreeze({
  DRAFT: ['QUOTE_READY', 'BLOCKED_UNAVAILABLE', 'RETIRED_ON_REQUOTE'],
  QUOTE_READY: ['CONSENTED', 'SKIPPED_BY_USER_PARTIAL', 'QUOTE_READY', 'RETIRED_ON_REQUOTE'],
  BLOCKED_UNAVAILABLE: ['QUOTE_READY', 'RETIRED_ON_REQUOTE'],
  SKIPPED_BY_USER_PARTIAL: [],
  RETIRED_ON_REQUOTE: ['QUOTE_READY', 'BLOCKED_UNAVAILABLE'],
  CONSENTED: ['SUBMITTING', 'QUOTE_READY', 'RETIRED_ON_REQUOTE'],
  SUBMITTING: ['ACTION_REQUIRED', 'IN_FLIGHT_AMBIGUOUS', 'AUTHORIZED', 'PAID', 'FAILED_VERIFIED_UNCHARGED'],
  ACTION_REQUIRED: ['SUBMITTING', 'IN_FLIGHT_AMBIGUOUS', 'AUTHORIZED', 'PAID', 'FAILED_VERIFIED_UNCHARGED', 'CANCELLED'],
  IN_FLIGHT_AMBIGUOUS: ['AUTHORIZED', 'PAID', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED', 'FAILED_VERIFIED_UNCHARGED'],
  FAILED_VERIFIED_UNCHARGED: ['SUBMITTING'],
  AUTHORIZED: ['PAID', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED'],
  PAID: ['PARTIALLY_FULFILLED', 'FULFILLED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'],
  PARTIALLY_FULFILLED: ['FULFILLED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'],
  FULFILLED: ['PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'],
  CANCELLED: [],
  PARTIALLY_REFUNDED: ['PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'],
  REFUNDED: ['DISPUTED'],
  DISPUTED: []
});

export const ADJUSTMENT_STATUSES = Object.freeze([
  'PENDING_DISPATCH',
  'PENDING_PROVIDER',
  'IN_FLIGHT_AMBIGUOUS',
  'CONFIRMED',
  'FAILED_VERIFIED_NOT_APPLIED'
]);

export const RESERVED_REFUND_STATUSES = new Set([
  'PENDING_DISPATCH',
  'PENDING_PROVIDER',
  'IN_FLIGHT_AMBIGUOUS',
  'CONFIRMED'
]);

/**
 * Enforces Blocker (1): prevents any same-key re-quote or delivery mutation on any
 * attempt (even quoteRevision === 1) once executing, ambiguous, terminal, retention-locked,
 * lease-held, or holding any non-pre-execution leg.
 */
export function assertAttemptMutableForQuoteOrDelivery({ attempt, legs = [], leaseOwner = null, nowMs }) {
  if (!attempt || typeof attempt !== 'object') {
    fail('ATTEMPT_NOT_FOUND', 'Checkout attempt does not exist.', 404);
  }
  if (attempt.retentionState && attempt.retentionState !== 'ACTIVE') {
    fail('ATTEMPT_RETENTION_LOCKED', 'Pseudonymized or archived attempt cannot be modified.', 409, {
      retentionState: attempt.retentionState
    });
  }
  if (!MUTABLE_PRE_EXECUTION_ATTEMPT_STATUSES.includes(attempt.status)) {
    fail(
      'ATTEMPT_NOT_MUTABLE_FOR_REQUOTE',
      `Attempt in status "${attempt.status}" (quoteRevision ${attempt.quoteRevision}) cannot be re-quoted or have delivery altered.`,
      409,
      { status: attempt.status, quoteRevision: attempt.quoteRevision }
    );
  }
  if (
    attempt.activeLeaseOwner &&
    Number.isInteger(attempt.leaseExpiresAtMs) &&
    Number.isInteger(nowMs) &&
    attempt.leaseExpiresAtMs > nowMs &&
    (!leaseOwner || attempt.activeLeaseOwner !== leaseOwner)
  ) {
    fail('ACTIVE_EXECUTION_LEASE_CONFLICT', 'Attempt holds an active execution lease.', 409, {
      leaseOwner: attempt.activeLeaseOwner
    });
  }
  for (const leg of legs) {
    if (!MUTABLE_PRE_EXECUTION_LEG_STATUSES.has(leg.legStatus) && leg.legStatus !== 'CONSENTED') {
      fail(
        'ATTEMPT_HAS_EXECUTED_OR_INFLIGHT_LEGS',
        `Leg "${leg.legId}" in status "${leg.legStatus}" blocks re-quote or delivery modification.`,
        409,
        { legId: leg.legId, legStatus: leg.legStatus }
      );
    }
    if ((leg.orderPlane && leg.orderPlane !== 'NONE') || (leg.paymentPlane && leg.paymentPlane !== 'NONE')) {
      fail(
        'ATTEMPT_HAS_EXECUTED_OR_INFLIGHT_LEGS',
        `Leg "${leg.legId}" has non-empty provider planes (${leg.orderPlane}/${leg.paymentPlane}).`,
        409,
        { legId: leg.legId }
      );
    }
  }
  return true;
}

export function transitionLegStatus(currentStatus, nextStatus) {
  if (currentStatus === nextStatus) {
    return nextStatus;
  }
  const allowed = LEG_TRANSITIONS[currentStatus] || [];
  if (!allowed.includes(nextStatus)) {
    fail(
      'INVALID_LEG_STATE_TRANSITION',
      `Leg transition from "${currentStatus}" to "${nextStatus}" is forbidden.`,
      409,
      { currentStatus, nextStatus }
    );
  }
  return nextStatus;
}

/**
 * Derives monotonic non-regressing legStatus from provider planes.
 * Ensures e.g. an orders/paid event never regresses FULFILLED or REFUNDED states.
 */
export function deriveLegStatusFromPlanes({ currentStatus, orderPlane, paymentPlane, refundPlane }) {
  if (paymentPlane === 'DISPUTED') {
    return 'DISPUTED';
  }
  if (refundPlane === 'FULL_REFUND') {
    return 'REFUNDED';
  }
  if (refundPlane === 'PARTIAL_REFUND') {
    return 'PARTIALLY_REFUNDED';
  }
  if (orderPlane === 'FULFILLED' && ['CAPTURED', 'AUTHORIZED'].includes(paymentPlane)) {
    return 'FULFILLED';
  }
  if (orderPlane === 'PARTIALLY_FULFILLED' && ['CAPTURED', 'AUTHORIZED'].includes(paymentPlane)) {
    return 'PARTIALLY_FULFILLED';
  }
  if (orderPlane === 'CANCELLED' && paymentPlane !== 'CAPTURED') {
    return 'CANCELLED';
  }
  if (paymentPlane === 'CAPTURED') {
    if (['FULFILLED', 'PARTIALLY_FULFILLED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'].includes(currentStatus)) {
      return currentStatus;
    }
    return 'PAID';
  }
  if (paymentPlane === 'AUTHORIZED') {
    if (['PAID', 'PARTIALLY_FULFILLED', 'FULFILLED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED', 'CANCELLED'].includes(currentStatus)) {
      return currentStatus;
    }
    return 'AUTHORIZED';
  }
  return currentStatus;
}

export function evaluatePreCaptureFulfillmentEligibility({ leg, partnerRecord = null, fulfillmentContext = {}, nowMs }) {
  if (!leg || typeof leg !== 'object') {
    fail('MISSING_TARGET_LEG', 'Target leg is required for fulfillment eligibility evaluation.', 400);
  }
  if ((Array.isArray(fulfillmentContext?.holds) && fulfillmentContext.holds.length > 0) || fulfillmentContext?.hasActiveHold === true) {
    fail('FULFILLMENT_HOLD_ACTIVE', 'Fulfillment is blocked while one or more fulfillment holds are active.', 409);
  }
  if (
    fulfillmentContext?.fulfillmentOrderStatus !== undefined &&
    fulfillmentContext?.fulfillmentOrderStatus !== null &&
    fulfillmentContext.fulfillmentOrderStatus !== 'OPEN'
  ) {
    fail(
      'NON_OPEN_FULFILLMENT_ORDER_BLOCKED',
      `Fulfillment order status "${fulfillmentContext.fulfillmentOrderStatus}" is not OPEN.`,
      409
    );
  }
  if (leg.paymentPlane === 'CAPTURED') {
    return deepFreeze({ eligible: true, mode: 'POST_CAPTURE_STANDARD', provesPaymentCapture: false });
  }
  if (leg.paymentPlane !== 'AUTHORIZED') {
    fail(
      'LEG_NOT_ELIGIBLE_FOR_SUBMISSION',
      `Leg in paymentPlane "${leg.paymentPlane || 'NONE'}" cannot fulfill before authorization/capture.`,
      409
    );
  }
  if (
    fulfillmentContext?.collectiveEnabled === true ||
    partnerRecord?.collectiveModeEnabled === true ||
    fulfillmentContext?.channelKind === 'HYPOTHETICAL_MARKETPLACE_COLLECTIVE_COMBO' ||
    partnerRecord?.fulfillmentPolicy?.channelKind === 'HYPOTHETICAL_MARKETPLACE_COLLECTIVE_COMBO'
  ) {
    fail(
      'HYPOTHETICAL_MARKETPLACE_COLLECTIVE_UNVERIFIED',
      'Combining marketplace authorize-first fulfillment with Collective is hypothetical and unverified.',
      422
    );
  }
  const channelKind = fulfillmentContext?.channelKind ?? partnerRecord?.fulfillmentPolicy?.channelKind ?? 'UNKNOWN';
  const channelAllowedByPartner = partnerRecord !== null
    ? partnerRecord.fulfillmentPolicy?.allowFulfillmentBeforeCapture === true
    : fulfillmentContext?.allowFulfillmentBeforeCapture === true;
  if (!channelAllowedByPartner || !ALLOWED_PRE_CAPTURE_FULFILLMENT_CHANNELS.includes(channelKind)) {
    fail(
      'UNSUPPORTED_PRE_CAPTURE_FULFILLMENT_CHANNEL',
      `Channel "${channelKind}" is not verified for authorize-first fulfillment before capture.`,
      409,
      { channelKind }
    );
  }
  if (fulfillmentContext?.fulfillmentOrderStatus !== 'OPEN') {
    fail('NON_OPEN_FULFILLMENT_ORDER_BLOCKED', 'Pre-capture fulfillment requires an OPEN fulfillment order without holds.', 409);
  }
  const authExpiresAtMs = fulfillmentContext?.authorizationExpiresAtMs ?? leg.authorizationExpiresAtMs ?? null;
  if (!Number.isInteger(authExpiresAtMs) || !Number.isInteger(nowMs) || nowMs >= authExpiresAtMs) {
    fail(
      'EXPIRED_AUTHORIZATION_BLOCKS_FULFILLMENT',
      'Authorization is expired or missing verified authorizationExpiresAtMs; pre-capture fulfillment blocked.',
      409,
      { authorizationExpiresAtMs: authExpiresAtMs, nowMs }
    );
  }
  return deepFreeze({
    eligible: true,
    mode: 'AUTHORIZE_FIRST_CAPTURE_AFTER_FULFILLMENT',
    channelKind,
    fulfillmentOrderStatus: 'OPEN',
    authorizationExpiresAtMs: authExpiresAtMs,
    provesPaymentCapture: false
  });
}

/**
 * Evaluates historical fulfillment observation webhooks (e.g. orders/fulfilled)
 * separately from initiation permission gating. Preserves real provider fulfillment
 * evidence (even on delayed delivery after authorization expiry or CLOSED status)
 * without fabricating payment capture, emitting deterministic anomaly flags instead.
 */
export function evaluateObservedFulfillmentEvidence({
  leg,
  partnerRecord = null,
  fulfillmentContext = {},
  eventTimestampMs = null,
  nowMs
}) {
  if (!leg || typeof leg !== 'object') {
    fail('MISSING_TARGET_LEG', 'Target leg is required for observed fulfillment evaluation.', 400);
  }
  const anomalyFlags = [];
  if ((Array.isArray(fulfillmentContext?.holds) && fulfillmentContext.holds.length > 0) || fulfillmentContext?.hasActiveHold === true) {
    anomalyFlags.push('FULFILLMENT_OBSERVED_WITH_HOLD_ANOMALY');
  }
  if (
    fulfillmentContext?.fulfillmentOrderStatus !== undefined &&
    fulfillmentContext?.fulfillmentOrderStatus !== null &&
    !['OPEN', 'IN_PROGRESS', 'CLOSED', 'FULFILLED'].includes(fulfillmentContext.fulfillmentOrderStatus)
  ) {
    anomalyFlags.push('FULFILLMENT_OBSERVED_UNEXPECTED_FO_STATUS_ANOMALY');
  }
  if ((leg.paymentPlane || 'NONE') === 'NONE') {
    anomalyFlags.push('FULFILLED_WITHOUT_PAYMENT_AUTHORIZATION_ANOMALY');
  } else if (leg.paymentPlane === 'AUTHORIZED') {
    if (
      fulfillmentContext?.collectiveEnabled === true ||
      partnerRecord?.collectiveModeEnabled === true ||
      fulfillmentContext?.channelKind === 'HYPOTHETICAL_MARKETPLACE_COLLECTIVE_COMBO' ||
      partnerRecord?.fulfillmentPolicy?.channelKind === 'HYPOTHETICAL_MARKETPLACE_COLLECTIVE_COMBO'
    ) {
      anomalyFlags.push('HYPOTHETICAL_MARKETPLACE_COLLECTIVE_OBSERVED_ANOMALY');
    }
    const channelKind = fulfillmentContext?.channelKind ?? partnerRecord?.fulfillmentPolicy?.channelKind ?? 'UNKNOWN';
    const channelAllowed =
      partnerRecord !== null
        ? partnerRecord.fulfillmentPolicy?.allowFulfillmentBeforeCapture === true
        : fulfillmentContext?.allowFulfillmentBeforeCapture === true;
    if (!channelAllowed || !ALLOWED_PRE_CAPTURE_FULFILLMENT_CHANNELS.includes(channelKind)) {
      anomalyFlags.push('UNVERIFIED_PRE_CAPTURE_FULFILLMENT_OBSERVED_ANOMALY');
    }
    const authExpiresAtMs = fulfillmentContext?.authorizationExpiresAtMs ?? leg.authorizationExpiresAtMs ?? null;
    const observedFulfilledAtMs = fulfillmentContext?.fulfilledAtMs ?? eventTimestampMs ?? null;
    if (!Number.isInteger(authExpiresAtMs)) {
      anomalyFlags.push('UNVERIFIED_FULFILLMENT_AUTH_TIMING_ANOMALY');
    } else if (Number.isInteger(observedFulfilledAtMs)) {
      if (observedFulfilledAtMs >= authExpiresAtMs) {
        anomalyFlags.push('FULFILLED_AFTER_AUTH_EXPIRY_ANOMALY');
      }
    } else if (Number.isInteger(nowMs) && nowMs >= authExpiresAtMs) {
      anomalyFlags.push('UNVERIFIED_FULFILLMENT_AUTH_TIMING_ANOMALY');
    }
  }
  return deepFreeze({
    observed: true,
    provesPaymentCapture: false,
    anomalyFlags
  });
}

export function acquireOrRenewAttemptLease({ attempt, expectedAttemptVersion, leaseOwner, nowMs, leaseDurationMs = DEFAULT_LEASE_DURATION_MS }) {
  assertCanonicalUuid(attempt?.attemptId, 'INVALID_ATTEMPT_UUID');
  const validatedLeaseOwner = assertValidLeaseOwner(leaseOwner);
  if (!Number.isInteger(leaseDurationMs) || leaseDurationMs < MIN_LEASE_DURATION_MS || leaseDurationMs > MAX_LEASE_DURATION_MS) {
    fail(
      'INVALID_LEASE_DURATION',
      `leaseDurationMs must be an integer between ${MIN_LEASE_DURATION_MS} and ${MAX_LEASE_DURATION_MS} ms.`,
      400,
      { leaseDurationMs }
    );
  }
  if (!Number.isInteger(expectedAttemptVersion) || expectedAttemptVersion !== attempt.stateVersion) {
    fail(
      'CONCURRENT_STATE_CONFLICT',
      `Attempt stateVersion mismatch: expected ${expectedAttemptVersion}, observed ${attempt.stateVersion}.`,
      409,
      { expectedAttemptVersion, actualAttemptVersion: attempt.stateVersion }
    );
  }
  if (
    attempt.activeLeaseOwner &&
    attempt.activeLeaseOwner !== validatedLeaseOwner &&
    Number.isInteger(attempt.leaseExpiresAtMs) &&
    attempt.leaseExpiresAtMs > nowMs
  ) {
    fail('CONCURRENT_STATE_CONFLICT', 'Another worker currently holds the active attempt lease.', 409, {
      activeLeaseOwner: attempt.activeLeaseOwner
    });
  }
  const nextEpoch = (attempt.lastFencingEpoch || 0) + 1;
  return deepFreeze({
    ...attempt,
    status: attempt.status === 'CONSENTED' ? 'EXECUTING' : attempt.status,
    stateVersion: attempt.stateVersion + 1,
    activeLeaseOwner: validatedLeaseOwner,
    leaseExpiresAtMs: nowMs + leaseDurationMs,
    lastFencingEpoch: nextEpoch,
    updatedAtMs: nowMs
  });
}

export function prepareLegSubmissionIntent({
  attempt,
  consentSnapshot,
  leg,
  expectedLegVersion,
  quoteSnapshot,
  nowMs
}) {
  if (!attempt || !consentSnapshot || !leg || !quoteSnapshot) {
    fail('MISSING_SUBMISSION_CONTEXT', 'Attempt, consentSnapshot, quoteSnapshot, and leg are required.', 400);
  }
  if (attempt.retentionState && attempt.retentionState !== 'ACTIVE') {
    fail('ATTEMPT_RETENTION_LOCKED', 'Cannot submit against non-ACTIVE retention attempt.', 409);
  }
  if (consentSnapshot.attemptId !== attempt.attemptId || consentSnapshot.quoteRevision !== attempt.quoteRevision) {
    fail('STALE_CONSENT_REVISION', 'Consent does not match current attempt quoteRevision.', 409);
  }
  if (nowMs > quoteSnapshot.expiresAtMs) {
    fail('QUOTE_EXPIRED', 'Quote expired before execution dispatch.', 409);
  }
  if (!consentSnapshot.consentedLegIds.includes(leg.legId)) {
    fail('LEG_NOT_IN_CONSENT_SNAPSHOT', `Leg "${leg.legId}" is not covered by explicit consent.`, 403);
  }
  if (leg.stateVersion !== expectedLegVersion) {
    fail('CONCURRENT_LEG_STATE_CONFLICT', `Leg stateVersion mismatch for "${leg.legId}".`, 409);
  }
  if (!['CONSENTED', 'QUOTE_READY', 'FAILED_VERIFIED_UNCHARGED'].includes(leg.legStatus)) {
    fail(
      'LEG_NOT_ELIGIBLE_FOR_SUBMISSION',
      `Leg "${leg.legId}" in status "${leg.legStatus}" cannot start submission without prior reconciliation.`,
      409,
      { legStatus: leg.legStatus }
    );
  }

  const nextRetry = (leg.retryGeneration || 0) + (leg.legStatus === 'FAILED_VERIFIED_UNCHARGED' ? 1 : 0);
  const submissionIdempotencyKey = `${attempt.attemptId}:${leg.legId}:rev${attempt.quoteRevision}:try${nextRetry}`;
  const intentId = deterministicUuid('checkout-submission-intent', attempt.attemptId, leg.legId, attempt.quoteRevision, nextRetry);

  const intent = deepFreeze({
    intentId,
    consentId: consentSnapshot.consentId,
    attemptId: attempt.attemptId,
    legId: leg.legId,
    partnerId: leg.partnerId,
    quoteRevision: attempt.quoteRevision,
    morModel: ALLOWED_MOR_MODEL,
    expectedCurrency: CURRENCY_USD,
    expectedAmountCents: assertIntegerCents(leg.finalLegTotalCents, 'INVALID_LEG_TOTAL', 'Consented leg total must be integer >= 0.'),
    submissionIdempotencyKey,
    retryGeneration: nextRetry,
    fencingEpoch: attempt.lastFencingEpoch || 1,
    lastReconciledFencingEpoch: null,
    intentStatus: 'DISPATCHED_AWAITING_OUTCOME',
    createdAtMs: nowMs
  });

  const nextLeg = deepFreeze({
    ...leg,
    legStatus: 'SUBMITTING',
    retryGeneration: nextRetry,
    dispatchFencingEpoch: intent.fencingEpoch,
    lastFencingEpoch: intent.fencingEpoch,
    stateVersion: leg.stateVersion + 1,
    updatedAtMs: nowMs
  });

  return deepFreeze({ intent, nextLeg });
}

function assertBoundSubmissionOutcomeContext({ leg, intent, outcome }) {
  if (outcome.legId !== leg.legId || outcome.partnerId !== leg.partnerId || String(outcome.shopDomain || '').trim().toLowerCase() !== leg.shopDomain.toLowerCase()) {
    fail('SUBMIT_OUTCOME_MERCHANT_OR_LEG_MISMATCH', 'Submission outcome merchant/leg identity does not match leg.', 409);
  }
  if (
    outcome.submissionIdempotencyKey !== intent.submissionIdempotencyKey ||
    (outcome.intentId !== undefined && outcome.intentId !== intent.intentId)
  ) {
    fail('SUBMIT_OUTCOME_INTENT_MISMATCH', 'Submission outcome intent or idempotency key does not match intent.', 409);
  }
}

/**
 * Applies synchronous or timeout outcomes cleanly after verifying submission intent,
 * leg/merchant identity, provider order/payment identifiers, and exact amount/currency.
 */
export function applyLegDispatchOutcome({ leg, intent, outcome, err = null, nowMs }) {
  if (!leg || !intent) {
    fail('MISSING_SUBMISSION_CONTEXT', 'Leg and submission intent are required for dispatch outcome application.', 400);
  }
  if (leg.legStatus !== 'SUBMITTING') {
    fail('INVALID_LEG_STATE_TRANSITION', `Leg "${leg.legId}" in status "${leg.legStatus}" cannot apply dispatch outcome.`, 409);
  }
  if (
    intent.attemptId !== leg.attemptId ||
    intent.legId !== leg.legId ||
    intent.partnerId !== leg.partnerId ||
    intent.expectedCurrency !== CURRENCY_USD ||
    !Number.isInteger(intent.expectedAmountCents) ||
    intent.expectedAmountCents !== leg.finalLegTotalCents
  ) {
    fail('SUBMISSION_INTENT_INVARIANT_MISMATCH', 'Submission intent does not match leg identity or consented amount/currency.', 409);
  }
  const legDispatchEpoch = leg.dispatchFencingEpoch || leg.lastFencingEpoch || 0;
  if ((leg.lastFencingEpoch || 0) !== intent.fencingEpoch || legDispatchEpoch !== intent.fencingEpoch) {
    fail('CONCURRENT_STATE_CONFLICT', 'Submission intent fencingEpoch does not match active leg fencingEpoch.', 409);
  }

  if (err) {
    if (err.beforeProviderAcceptance === true) {
      const nextLeg = deepFreeze({
        ...leg,
        legStatus: 'FAILED_VERIFIED_UNCHARGED',
        stateVersion: leg.stateVersion + 1,
        updatedAtMs: nowMs
      });
      const nextIntent = deepFreeze({
        ...intent,
        intentStatus: 'FAILED_BEFORE_DISPATCH',
        updatedAtMs: nowMs
      });
      return deepFreeze({ nextLeg, nextIntent, requiresSecretTokenStorage: null });
    }
    const nextLeg = deepFreeze({
      ...leg,
      legStatus: 'IN_FLIGHT_AMBIGUOUS',
      stateVersion: leg.stateVersion + 1,
      updatedAtMs: nowMs
    });
    const nextIntent = deepFreeze({
      ...intent,
      intentStatus: 'TIMED_OUT_AMBIGUOUS',
      updatedAtMs: nowMs
    });
    return deepFreeze({ nextLeg, nextIntent, requiresSecretTokenStorage: null });
  }

  if (!outcome || typeof outcome !== 'object') {
    return applyLegDispatchOutcome({
      leg,
      intent,
      outcome: null,
      err: Object.assign(new Error('Empty dispatch outcome treated as ambiguous'), { beforeProviderAcceptance: false }),
      nowMs
    });
  }

  if (outcome.status === 'ACTION_REQUIRED') {
    assertBoundSubmissionOutcomeContext({ leg, intent, outcome });
    const safeHost = (() => {
      try {
        return new URL(String(outcome.actionUrl || '')).hostname;
      } catch {
        return leg.shopDomain;
      }
    })();
    const nextLeg = deepFreeze({
      ...leg,
      legStatus: 'ACTION_REQUIRED',
      safeActionPrompt: deepFreeze({
        kind: outcome.actionKind || 'CHALLENGE_3DS',
        host: safeHost,
        publicReference: outcome.publicReference || null,
        expiresAtMs: outcome.expiresAtMs || nowMs + 600_000
      }),
      stateVersion: leg.stateVersion + 1,
      updatedAtMs: nowMs
    });
    const nextIntent = deepFreeze({
      ...intent,
      intentStatus: 'ACTION_REQUIRED',
      updatedAtMs: nowMs
    });
    const secretPayload =
      outcome.rawCheckoutToken || outcome.rawCartKey || outcome.actionUrl
        ? deepFreeze({
            attemptId: leg.attemptId,
            legId: leg.legId,
            partnerId: leg.partnerId,
            tokenKey: `${leg.legId}:action:${intent.intentId}`,
            rawCheckoutToken: outcome.rawCheckoutToken || null,
            rawCartKey: outcome.rawCartKey || null,
            actionUrl: outcome.actionUrl || null
          })
        : null;
    return deepFreeze({ nextLeg, nextIntent, requiresSecretTokenStorage: secretPayload });
  }

  if (outcome.status === 'AUTHORIZED' || outcome.status === 'PAID') {
    assertBoundSubmissionOutcomeContext({ leg, intent, outcome });
    assertNoForbiddenStatusRepairMutation(outcome, 'submitOutcome');
    if (outcome.surchargeCents !== undefined && outcome.surchargeCents > 0) {
      fail('UNCONSENTED_SHIPPING_SURCHARGE_FORBIDDEN', 'Submit outcome attempted an unconsented customer surcharge.', 409);
    }
    if (outcome.shippingCents !== undefined && outcome.shippingCents !== leg.shippingCents) {
      if (outcome.shippingCents > leg.shippingCents) {
        fail('UNCONSENTED_SHIPPING_SURCHARGE_FORBIDDEN', 'Submit outcome shippingCents exceeds buyer-consented shippingCents.', 409);
      }
      fail('POST_CONSENT_SHIPPING_DRIFT_REJECTED', 'Submit outcome shippingCents drifted from buyer-consented shippingCents.', 409);
    }
    if (
      (outcome.deliveryHandle && leg.selectedDeliveryHandle && outcome.deliveryHandle !== leg.selectedDeliveryHandle) ||
      (outcome.destinationHash && leg.destinationHash && outcome.destinationHash !== leg.destinationHash) ||
      (outcome.shippingProfileId && leg.shippingProfileId && outcome.shippingProfileId !== leg.shippingProfileId)
    ) {
      fail('POST_CONSENT_SHIPPING_DRIFT_REJECTED', 'Submit outcome altered consented shipping profile, delivery handle, or destination.', 409);
    }
    const providerOrderId = assertNonEmptyString(
      outcome.providerOrderId,
      'MISSING_PROVIDER_ORDER_ID',
      `${outcome.status} outcome requires non-empty providerOrderId.`,
      128
    );
    const providerPaymentRef = assertNonEmptyString(
      outcome.providerPaymentRef,
      'MISSING_PROVIDER_PAYMENT_ID',
      `${outcome.status} outcome requires non-empty providerPaymentRef.`,
      128
    );
    if (leg.providerOrderId && leg.providerOrderId !== providerOrderId) {
      fail('SUBMIT_OUTCOME_ORDER_ID_CONFLICT', 'Outcome providerOrderId conflicts with existing leg providerOrderId.', 409);
    }
    if (leg.providerPaymentRef && leg.providerPaymentRef !== providerPaymentRef) {
      fail('SUBMIT_OUTCOME_PAYMENT_ID_CONFLICT', 'Outcome providerPaymentRef conflicts with existing leg providerPaymentRef.', 409);
    }
    if (outcome.currency !== intent.expectedCurrency || outcome.currency !== CURRENCY_USD) {
      fail('SUBMIT_OUTCOME_CURRENCY_MISMATCH', 'Outcome currency does not match submission intent expectedCurrency.', 409);
    }
    if (!Number.isInteger(outcome.amountCents) || outcome.amountCents !== intent.expectedAmountCents || outcome.amountCents !== leg.finalLegTotalCents) {
      fail('SUBMIT_OUTCOME_AMOUNT_MISMATCH', 'Outcome amountCents does not match consented leg/intent expectedAmountCents.', 409);
    }

    const isPaid = outcome.status === 'PAID';
    const verifiedOutcomeCaptureMs = isPaid
      ? normalizeVerifiedProviderTimestampMs(outcome.capturedAtMs, {
          nowMs,
          minBoundMs: leg.quotedAtMs ?? null,
          fieldName: 'outcome.capturedAtMs'
        })
      : null;
    let authorizationExpiresAtMs = leg.authorizationExpiresAtMs ?? null;
    if (outcome.authorizationExpiresAtMs !== undefined && outcome.authorizationExpiresAtMs !== null) {
      if (!Number.isInteger(outcome.authorizationExpiresAtMs) || outcome.authorizationExpiresAtMs <= 0) {
        fail('IMPLAUSIBLE_PROVIDER_TIMESTAMP_REJECTED', 'outcome.authorizationExpiresAtMs must be a positive epoch timestamp.', 422);
      }
      authorizationExpiresAtMs = outcome.authorizationExpiresAtMs;
    }
    const nextLeg = deepFreeze({
      ...leg,
      legStatus: isPaid ? 'PAID' : 'AUTHORIZED',
      orderPlane: 'CREATED',
      paymentPlane: isPaid ? 'CAPTURED' : 'AUTHORIZED',
      // Capture by merchant checkout != observed merchant bank settlement payout.
      settlementPlane: isPaid ? 'UNOBSERVED_MERCHANT_PSP' : 'NOT_APPLICABLE',
      supplierSettlementPlane: leg.supplierSettlementPlane || 'NOT_APPLICABLE',
      providerOrderId,
      providerPaymentRef,
      providerOrderName: outcome.providerOrderName || leg.providerOrderName || null,
      capturedAtMs: leg.capturedAtMs ?? verifiedOutcomeCaptureMs,
      authorizationExpiresAtMs,
      stateVersion: leg.stateVersion + 1,
      updatedAtMs: nowMs
    });
    const nextIntent = deepFreeze({
      ...intent,
      intentStatus: 'CONFIRMED',
      updatedAtMs: nowMs
    });
    return deepFreeze({ nextLeg, nextIntent, requiresSecretTokenStorage: null });
  }

  fail('UNRECOGNIZED_SUBMIT_OUTCOME', `Unsupported leg dispatch outcome "${outcome.status}".`, 502);
}

export function deriveAggregateAttemptStatus({ currentStatus, legs }) {
  const activeLegs = legs.filter(
    l => l.legStatus !== 'SKIPPED_BY_USER_PARTIAL' && l.legStatus !== 'BLOCKED_UNAVAILABLE' && l.legStatus !== 'RETIRED_ON_REQUOTE'
  );
  if (activeLegs.length === 0) {
    return currentStatus;
  }
  if (activeLegs.some(l => ['SUBMITTING', 'IN_FLIGHT_AMBIGUOUS', 'ACTION_REQUIRED'].includes(l.legStatus))) {
    if (activeLegs.some(l => l.legStatus === 'IN_FLIGHT_AMBIGUOUS')) {
      return 'IN_FLIGHT_AMBIGUOUS';
    }
    if (activeLegs.some(l => l.legStatus === 'ACTION_REQUIRED')) {
      return 'ACTION_REQUIRED';
    }
    return 'EXECUTING';
  }
  const positiveDone = new Set(['AUTHORIZED', 'PAID', 'PARTIALLY_FULFILLED', 'FULFILLED', 'PARTIALLY_REFUNDED', 'REFUNDED']);
  const successCount = activeLegs.filter(l => positiveDone.has(l.legStatus)).length;
  const failedCount = activeLegs.filter(l => l.legStatus === 'FAILED_VERIFIED_UNCHARGED').length;
  const cancelledCount = activeLegs.filter(l => l.legStatus === 'CANCELLED').length;

  if (cancelledCount === activeLegs.length) {
    return 'CANCELLED';
  }
  if (successCount === activeLegs.length) {
    return 'COMPLETED_FULL';
  }
  if (failedCount === activeLegs.length) {
    return 'FAILED_NO_CHARGE';
  }
  if (successCount > 0) {
    return 'COMPLETED_PARTIAL';
  }
  return currentStatus;
}
