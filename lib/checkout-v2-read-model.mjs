// PROPOSED SOURCE-ONLY MODULE (R9, 2026-11-16) — NOT EXECUTED, LIVE CHECKOUT DISABLED BY DEFAULT.
import {
  ALLOWED_MOR_MODEL,
  assertCanonicalUuid,
  assertPrivacySafeObject,
  deepFreeze,
  fail
} from './checkout-v2-domain.mjs';
import { PRESENTATION_FRAME_MODES } from './checkout-v2-adapters.mjs';

export const CUSTOMER_FLOW_STAGES = Object.freeze([
  'BASKET_AND_QUOTE',
  'TOTALS_AND_DISCLOSURES',
  'EXPLICIT_CONSENT',
  'ACTION_REQUIRED',
  'PENDING_AND_RECOVERY',
  'CONSOLIDATED_RECEIPT_AND_SUPPORT'
]);

export function determineCustomerFlowStage({ attempt, quoteSnapshot, consentSnapshot, legs = [] }) {
  if (!attempt || attempt.status === 'DRAFT' || attempt.status === 'QUOTING' || !quoteSnapshot) {
    return 'BASKET_AND_QUOTE';
  }
  if (legs.some(l => l.legStatus === 'ACTION_REQUIRED')) {
    return 'ACTION_REQUIRED';
  }
  if (legs.some(l => ['SUBMITTING', 'IN_FLIGHT_AMBIGUOUS', 'FAILED_VERIFIED_UNCHARGED'].includes(l.legStatus)) || attempt.status === 'IN_FLIGHT_AMBIGUOUS') {
    return 'PENDING_AND_RECOVERY';
  }
  if (['COMPLETED_FULL', 'COMPLETED_PARTIAL', 'CANCELLED'].includes(attempt.status)) {
    return 'CONSOLIDATED_RECEIPT_AND_SUPPORT';
  }
  if (!consentSnapshot || attempt.status === 'AWAITING_PARTIAL_CONSENT' || attempt.status === 'REQUOTE_REQUIRED') {
    return quoteSnapshot.partialFulfillmentRequired ? 'EXPLICIT_CONSENT' : 'TOTALS_AND_DISCLOSURES';
  }
  return 'EXPLICIT_CONSENT';
}

export function projectCustomerLegSafe(leg) {
  const firstGroup = leg.deliveryGroups?.[0] || null;
  const selectedDelivery = leg.selectedDeliveryHandle
    ? {
        groupId: firstGroup?.id || 'dg_default',
        handle: leg.selectedDeliveryHandle,
        title: leg.selectedDeliveryTitle || leg.selectedDeliveryHandle,
        priceCents: leg.selectedDeliveryPriceCents ?? leg.shippingCents ?? 0
      }
    : null;

  return {
    legId: leg.legId,
    partnerId: leg.partnerId,
    shopDomain: leg.shopDomain,
    merchantOfRecord: leg.merchantOfRecord,
    morModel: leg.morModel || ALLOWED_MOR_MODEL,
    completionMode: leg.completionMode || 'MATCHLATCH_ONE_STOP_INTERNAL_ORCHESTRATION',
    legStatus: leg.legStatus,
    stateVersion: leg.stateVersion || 1,
    orderPlane: leg.orderPlane || 'NONE',
    paymentPlane: leg.paymentPlane || 'NONE',
    refundPlane: leg.refundPlane || 'NONE',
    settlementPlane: leg.settlementPlane || 'NOT_APPLICABLE',
    providerOrderName: leg.providerOrderName || null,
    items: (leg.items || []).map(i => ({
      cartItemId: i.cartItemId,
      productId: i.productId,
      variantId: i.variantId,
      quantity: i.quantity,
      unitCents: i.unitCents,
      lineSubtotalCents: i.lineSubtotalCents,
      priceChanged: Boolean(i.priceChanged),
      description: i.description || ''
    })),
    selectedDelivery,
    availableDeliveryOptions: (firstGroup?.options || []).map(opt => ({
      handle: opt.handle,
      title: opt.title,
      priceCents: opt.priceCents,
      selected: opt.handle === leg.selectedDeliveryHandle
    })),
    subtotalCents: leg.subtotalCents,
    shippingCents: leg.shippingCents ?? null,
    taxCents: leg.taxCents ?? null,
    taxDisplay: leg.taxCents === null || leg.taxCents === undefined ? 'UNKNOWN_NOT_ZERO' : 'AUTHORITATIVE',
    finalLegTotalCents: leg.finalLegTotalCents ?? null,
    chargeDisclosure:
      leg.morModel === ALLOWED_MOR_MODEL
        ? `Separate charge billed directly by Merchant of Record: ${leg.merchantOfRecord}`
        : 'Disclosed retailer charge',
    ambiguousNotice:
      leg.legStatus === 'IN_FLIGHT_AMBIGUOUS'
        ? 'Submission timed out or awaits confirmation. Do not resubmit or assume uncharged until provider reconciliation completes.'
        : null,
    actionPrompt:
      leg.legStatus === 'ACTION_REQUIRED' && leg.safeActionPrompt
        ? {
            kind: leg.safeActionPrompt.kind,
            host: leg.safeActionPrompt.host,
            publicReference: leg.safeActionPrompt.publicReference || null,
            expiresAtMs: leg.safeActionPrompt.expiresAtMs
          }
        : null,
    confirmedRefundTotalCents: leg.confirmedRefundTotalCents || 0,
    pendingRefundTotalCents: leg.pendingRefundTotalCents || 0,
    returnWindowDays: leg.returnWindowDays ?? null,
    supportContact: leg.supportContact || null
  };
}

export function buildCustomerCheckoutReadModel({
  actorUserId,
  attempt,
  quoteSnapshot = null,
  consentSnapshot = null,
  legs = [],
  adjustments = [],
  presentationFrame = null
}) {
  const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
  if (!attempt || typeof attempt !== 'object') {
    fail('CROSS_USER_OR_UNAVAILABLE_READ', 'Checkout attempt does not exist for this verified user.', 403);
  }
  const canonicalAttemptId = assertCanonicalUuid(attempt.attemptId, 'INVALID_ATTEMPT_UUID', 'attempt.attemptId must be canonical UUID.');
  if (
    attempt.userId === null ||
    attempt.userId !== canonicalUserId ||
    (attempt.retentionState && attempt.retentionState !== 'ACTIVE')
  ) {
    fail('CROSS_USER_OR_UNAVAILABLE_READ', 'Checkout attempt does not exist for this verified user.', 403);
  }

  if (!Array.isArray(legs) || !Array.isArray(adjustments)) {
    fail('CROSS_ATTEMPT_BUNDLE_MISMATCH', 'Read model legs and adjustments must be arrays.', 409);
  }

  const legById = new Map();
  const seenPartners = new Set();
  for (const leg of legs) {
    const legId = assertCanonicalUuid(leg?.legId, 'CROSS_ATTEMPT_BUNDLE_MISMATCH', 'Read model leg missing canonical legId.');
    if (
      leg.attemptId !== canonicalAttemptId ||
      leg.quoteRevision !== attempt.quoteRevision ||
      legById.has(legId) ||
      seenPartners.has(leg.partnerId)
    ) {
      fail('CROSS_ATTEMPT_BUNDLE_MISMATCH', 'Supplied leg does not match attemptId/quoteRevision or contains duplicate entries.', 409);
    }
    legById.set(legId, leg);
    seenPartners.add(leg.partnerId);
  }

  if (quoteSnapshot !== null) {
    if (
      quoteSnapshot.attemptId !== canonicalAttemptId ||
      quoteSnapshot.quoteRevision !== attempt.quoteRevision ||
      (attempt.destinationHash && quoteSnapshot.destinationHash !== attempt.destinationHash)
    ) {
      fail('CROSS_ATTEMPT_BUNDLE_MISMATCH', 'Supplied quoteSnapshot does not match attemptId, quoteRevision, or destinationHash.', 409);
    }
    for (const qLeg of [...(quoteSnapshot.activeLegs || []), ...(quoteSnapshot.blockedLegs || [])]) {
      if (qLeg?.attemptId !== canonicalAttemptId || qLeg?.quoteRevision !== attempt.quoteRevision) {
        fail('CROSS_ATTEMPT_BUNDLE_MISMATCH', 'Supplied quoteSnapshot contains a leg from another attempt or revision.', 409);
      }
    }
  }

  if (consentSnapshot !== null) {
    if (
      consentSnapshot.attemptId !== canonicalAttemptId ||
      consentSnapshot.userId !== canonicalUserId ||
      consentSnapshot.quoteRevision !== attempt.quoteRevision ||
      (attempt.activeConsentId && consentSnapshot.consentId !== attempt.activeConsentId) ||
      (quoteSnapshot && consentSnapshot.quoteSnapshotSha256 !== quoteSnapshot.quoteSnapshotSha256)
    ) {
      fail('CROSS_ATTEMPT_BUNDLE_MISMATCH', 'Supplied consentSnapshot does not match attempt owner, attemptId, consentId, or quoteRevision.', 409);
    }
    for (const cid of consentSnapshot.consentedLegIds || []) {
      if (!legById.has(cid)) {
        fail('CROSS_ATTEMPT_BUNDLE_MISMATCH', `Consented legId "${cid}" is absent from current attempt bundle.`, 409);
      }
    }
  }

  const seenAdjustments = new Set();
  for (const adj of adjustments) {
    const adjId = assertCanonicalUuid(adj?.adjustmentId, 'CROSS_ATTEMPT_BUNDLE_MISMATCH', 'Adjustment missing canonical adjustmentId.');
    const targetLeg = legById.get(adj?.legId);
    if (
      seenAdjustments.has(adjId) ||
      adj.attemptId !== canonicalAttemptId ||
      !targetLeg ||
      targetLeg.legStatus === 'RETIRED_ON_REQUOTE' ||
      adj.partnerId !== targetLeg.partnerId
    ) {
      fail('CROSS_ATTEMPT_BUNDLE_MISMATCH', 'Supplied adjustment belongs to a different attempt, retired leg, or mismatched partner leg.', 409);
    }
    seenAdjustments.add(adjId);
  }

  const activeCustomerLegs = legs.filter(l => l.legStatus !== 'RETIRED_ON_REQUOTE');
  const safeLegs = activeCustomerLegs.map(projectCustomerLegSafe);
  const stage = determineCustomerFlowStage({ attempt, quoteSnapshot, consentSnapshot, legs: activeCustomerLegs });
  const unresolvedItems = (quoteSnapshot?.unresolvedItems || []).map(u => ({
    cartItemId: u.cartItemId,
    reasonCode: u.reasonCode,
    retainedInCart: true,
    recoveryOptions: [
      { action: 'SEARCH_REPLACEMENT_PIECE', criteria: u.replacementCriteria },
      { action: 'SEARCH_NEW_OUTFIT_OR_ITEMS' }
    ]
  }));

  const failedLegs = safeLegs.filter(l => ['FAILED_VERIFIED_UNCHARGED', 'BLOCKED_UNAVAILABLE', 'SKIPPED_BY_USER_PARTIAL'].includes(l.legStatus));
  const ambiguousLegs = safeLegs.filter(l => l.legStatus === 'IN_FLIGHT_AMBIGUOUS');

  const model = {
    schemaVersion: 'checkout-read-model-r6',
    flowStage: stage,
    matchlatchCoordinationId: attempt.attemptId,
    coordinationNotice: 'MATCHLATCH coordinates your unified basket and routing. Individual Merchant-of-Record sellers handle charges, fulfillment, and refunds separately.',
    attemptStatus: attempt.status,
    stateVersion: attempt.stateVersion,
    quoteRevision: attempt.quoteRevision,
    quoteExpiresAtIso: quoteSnapshot?.expiresAtIso || null,
    partialConsentRequired: Boolean(quoteSnapshot?.partialFulfillmentRequired),
    consented: Boolean(consentSnapshot),
    consentKind: consentSnapshot?.consentKind || null,
    consentedFinalTotalCents: consentSnapshot?.consentedFinalTotalCents ?? null,
    currency: attempt.currency,
    totals: {
      merchandiseSubtotalCents: quoteSnapshot?.merchandiseSubtotalCents ?? safeLegs.reduce((s, l) => s + l.subtotalCents, 0),
      shippingTotalCents: quoteSnapshot?.shippingTotalCents ?? null,
      taxTotalCents: quoteSnapshot?.taxTotalCents ?? null,
      taxPolicy: quoteSnapshot?.taxTotalCents === null || quoteSnapshot?.taxTotalCents === undefined ? 'UNKNOWN_TAX_NEVER_ZERO' : 'AUTHORITATIVE_TAX_INCLUDED',
      finalTotalCents: quoteSnapshot?.finalTotalCents ?? null
    },
    expectedChargeCount: safeLegs.filter(l => !['SKIPPED_BY_USER_PARTIAL', 'BLOCKED_UNAVAILABLE'].includes(l.legStatus)).length,
    legs: safeLegs,
    unresolvedCartItemsRetained: unresolvedItems,
    recoveryActions: {
      canAcceptPartialWithExplicitConsent: safeLegs.some(l => l.legStatus === 'QUOTE_READY') && unresolvedItems.length > 0 && stage !== 'CONSOLIDATED_RECEIPT_AND_SUPPORT',
      canRetryFailedUncharged: failedLegs.some(l => l.legStatus === 'FAILED_VERIFIED_UNCHARGED') && ambiguousLegs.length === 0,
      reconciliationRequiredBeforeRetry: ambiguousLegs.length > 0,
      hasPostExecutionRecovery: failedLegs.length > 0 || unresolvedItems.length > 0
    },
    adjustments: adjustments.map(a => ({
      adjustmentId: a.adjustmentId,
      legId: a.legId,
      kind: a.kind,
      merchandiseRefundCents: a.merchandiseRefundCents,
      shippingRefundCents: a.shippingRefundCents,
      taxRefundCents: a.taxRefundCents,
      totalRefundCents: a.totalRefundCents,
      status: a.status
    })),
    presentation: presentationFrame || {
      frameMode: PRESENTATION_FRAME_MODES.ONE_STOP_INTERNAL_ORCHESTRATOR,
      universalCartStatus: 'APPLIED_APPROVAL_AND_PROVISIONING_UNVERIFIED'
    }
  };

  assertPrivacySafeObject(model);
  return deepFreeze(model);
}
