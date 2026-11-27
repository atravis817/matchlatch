// PROPOSED SOURCE-ONLY MODULE (R9, 2026-11-16) — NOT EXECUTED, LIVE CHECKOUT DISABLED BY DEFAULT.
import {
  CURRENCY_USD,
  CUSTOMER_MAX_BODY_BYTES,
  WEBHOOK_MAX_BODY_BYTES,
  assertCanonicalUuid,
  assertNonEmptyString,
  assertPartnerDispatchEligible,
  deepFreeze,
  deterministicUuid,
  fail,
  hashDestination,
  isSafePublicCheckoutDomainError,
  computeBasketFingerprint,
  normalizeUsDestination,
  readBoundedRawBytes,
  routeUnifiedBasket
} from './checkout-v2-domain.mjs';
import {
  buildQuoteSnapshot,
  createImmutableConsentSnapshot,
  normalizeVerifiedLegQuote
} from './checkout-v2-quotes-and-consent.mjs';
import {
  DEFAULT_LEASE_DURATION_MS,
  acquireOrRenewAttemptLease,
  applyLegDispatchOutcome,
  assertAttemptMutableForQuoteOrDelivery,
  deriveAggregateAttemptStatus,
  prepareLegSubmissionIntent
} from './checkout-v2-state-machine.mjs';
import {
  applyVoidOrRefundOutcome,
  createOwnerSubjectHmac,
  parseVerifiedWebhookEnvelope,
  planAccountDeletionRetention,
  prepareVoidOrRefund,
  reconcileLegFromProviderLookup,
  resolveConcurrentWebhookAndLocalRefundRace,
  verifyAndEvaluateWebhook,
  verifyWebhookSignature
} from './checkout-v2-reconciliation.mjs';
import {
  createDisabledPartnerAdapter,
  createReplaceablePresentationFrame,
  validateAdapterInterface
} from './checkout-v2-adapters.mjs';
import { buildCustomerCheckoutReadModel } from './checkout-v2-read-model.mjs';

const VALID_HTTP_ACTIONS = new Set([
  'checkout-v2-quote',
  'checkout-v2-delivery',
  'checkout-v2-consent',
  'checkout-v2-execute',
  'checkout-v2-reconcile',
  'checkout-v2-refund',
  'checkout-v2-reconcile-refund',
  'checkout-v2-status',
  'checkout-v2-webhook'
]);

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    }
  });
}

function errorToResponse(err) {
  if (isSafePublicCheckoutDomainError(err)) {
    return jsonResponse({ error: err.message, code: err.code }, err.httpStatus);
  }
  return jsonResponse(
    {
      error: 'Internal checkout error.',
      code: 'INTERNAL_CHECKOUT_ERROR'
    },
    500
  );
}

async function checkRateLimit(rateLimiter, request, bucket, limit) {
  if (!rateLimiter) {
    return true;
  }
  if (typeof rateLimiter === 'function') {
    return Boolean(await rateLimiter(request, bucket, limit));
  }
  if (typeof rateLimiter.allowRequest === 'function') {
    return Boolean(await rateLimiter.allowRequest(request, bucket, limit));
  }
  if (typeof rateLimiter.check === 'function') {
    return Boolean(await rateLimiter.check(request, bucket, limit));
  }
  return true;
}

export function createCheckoutV2Orchestrator({
  clock,
  repository,
  secretStore,
  partnerRegistry,
  adaptersByPartnerId = {},
  presentationFrameProvider = null,
  subjectHmacKey,
  webhookSecretsByPartnerId = {}
}) {
  if (!clock || typeof clock.nowMs !== 'function') {
    fail('MISSING_CLOCK', 'Orchestrator requires injected clock.nowMs().', 500);
  }
  if (!repository || !secretStore || !partnerRegistry) {
    fail('MISSING_DEPENDENCIES', 'Orchestrator requires repository, secretStore, and partnerRegistry.', 500);
  }
  if (typeof subjectHmacKey !== 'string' || !subjectHmacKey.trim()) {
    fail('MISSING_SUBJECT_HMAC_KEY', 'Orchestrator requires subjectHmacKey.', 500);
  }

  const frame = createReplaceablePresentationFrame(presentationFrameProvider);

  function resolveAdapter(partnerRecord) {
    const candidate = adaptersByPartnerId[partnerRecord.partnerId] || createDisabledPartnerAdapter(partnerRecord);
    validateAdapterInterface(candidate, partnerRecord);
    return candidate;
  }

  function buildReadModelForBundle(actorUserId, bundle) {
    const actionLeg = (bundle.legs || []).find(l => l.legStatus === 'ACTION_REQUIRED') || null;
    const presentationFrame = frame.buildStepPresentation({
      attempt: bundle.attempt,
      legs: bundle.legs,
      quoteSnapshot: bundle.quoteSnapshot,
      actionLeg
    });
    return buildCustomerCheckoutReadModel({
      actorUserId,
      attempt: bundle.attempt,
      quoteSnapshot: bundle.quoteSnapshot,
      consentSnapshot: bundle.activeConsent || null,
      legs: bundle.legs || [],
      adjustments: bundle.adjustments || [],
      presentationFrame
    });
  }

  async function persistResolvedAdjustmentOutcomeWithCasRetry({
    attemptId,
    legId,
    targetAdjustmentId,
    localPendingAdjustment,
    providerOutcome,
    err,
    fencingEpoch
  }) {
    // Retry ONLY persistence against latest DB state; never re-dispatch the external refund/reconcile call.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const latestBundle = await repository.loadAttemptBundle(attemptId);
      const latestLeg = latestBundle?.legs?.find(l => l.legId === legId) || null;
      const latestAdj = (latestBundle?.adjustments || []).find(a => a.adjustmentId === targetAdjustmentId) || null;
      if (!latestLeg || !latestAdj) {
        fail('ADJUSTMENT_NOT_FOUND', 'Target refund adjustment or leg disappeared before CAS persistence.', 404);
      }
      const raceRes = resolveConcurrentWebhookAndLocalRefundRace({
        leg: latestLeg,
        persistedAdjustment: latestAdj,
        localPendingAdjustment,
        providerOutcome,
        err,
        existingAdjustments: latestBundle.adjustments || [],
        nowMs: clock.nowMs()
      });
      if (raceRes.convergedSingleEffect) {
        return latestBundle;
      }
      try {
        return await repository.finalizeAdjustmentOutcomeCas({
          leg: raceRes.nextLeg,
          expectedLegVersion: latestLeg.stateVersion,
          adjustment: raceRes.targetAdjustmentUpdate || latestAdj,
          fencingEpoch,
          distinctDuplicateAdjustment: raceRes.distinctDuplicateAdjustment,
          anomaly: raceRes.anomaly
        });
      } catch (persistErr) {
        if (persistErr?.code === 'CONCURRENT_LEG_STATE_CONFLICT' && attempt < 3) {
          continue;
        }
        throw persistErr;
      }
    }
    fail('CONCURRENT_LEG_STATE_CONFLICT', 'Exceeded adjustment outcome CAS persistence retries.', 409);
  }

  return Object.freeze({
    async quoteUnifiedCheckout({ actorUserId, clientIdempotencyKey, cartItems, destination, leaseOwner = null }) {
      const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be a canonical RFC 9562 UUID.');
      const idemKey = assertNonEmptyString(clientIdempotencyKey, 'INVALID_IDEMPOTENCY_KEY', 'clientIdempotencyKey is required.', 128);
      const nowMs = clock.nowMs();
      const normDest = normalizeUsDestination(destination);
      const destHash = hashDestination(normDest);
      const basketFingerprint = computeBasketFingerprint(cartItems, destHash);

      const existing = await repository.findAttemptByIdempotency(canonicalUserId, idemKey);
      let attemptId;
      let quoteRevision = 1;
      let expectedAttemptVersion = 0;
      let createdAtMs = nowMs;
      let ownerSubjectHmac;
      let priorLegsByPartner = new Map();

      if (existing) {
        const existingBundle = await repository.loadAttemptBundle(existing.attemptId);
        assertAttemptMutableForQuoteOrDelivery({
          attempt: existingBundle.attempt,
          legs: existingBundle.legs,
          leaseOwner,
          nowMs
        });
        attemptId = existingBundle.attempt.attemptId;
        quoteRevision = existingBundle.attempt.quoteRevision + 1;
        expectedAttemptVersion = existingBundle.attempt.stateVersion;
        createdAtMs = existingBundle.attempt.createdAtMs;
        ownerSubjectHmac = existingBundle.attempt.ownerSubjectHmac;
        for (const leg of existingBundle.legs || []) {
          priorLegsByPartner.set(leg.partnerId, leg);
        }
      } else {
        attemptId = deterministicUuid('checkout-attempt', canonicalUserId, idemKey);
        ownerSubjectHmac = createOwnerSubjectHmac(subjectHmacKey, canonicalUserId);
      }

      const routed = routeUnifiedBasket({ cartItems, partnerRegistry });
      const legQuotes = [];
      const allUnresolved = [...routed.unresolvedItems];

      for (const slice of routed.routableSlices) {
        const adapter = resolveAdapter(slice.partnerRecord);
        const providerQuote = await adapter.quoteLeg({
          attemptId,
          partnerRecord: slice.partnerRecord,
          requestItems: slice.items,
          destination: normDest,
          quoteRevision,
          nowMs
        });
        const priorLeg = priorLegsByPartner.get(slice.partnerRecord.partnerId) || null;
        const normalized = normalizeVerifiedLegQuote({
          attemptId,
          partnerRecord: slice.partnerRecord,
          requestItems: slice.items,
          providerQuote,
          destination: normDest,
          quoteRevision,
          selectedDeliveryHandle: priorLeg?.selectedDeliveryHandle || null,
          nowMs
        });
        legQuotes.push(normalized.legQuote);
        allUnresolved.push(...normalized.unresolvedItems);
      }

      const quoteSnapshot = buildQuoteSnapshot({
        attemptId,
        basketFingerprint,
        quoteRevision,
        legQuotes,
        unresolvedItems: allUnresolved,
        destinationHash: destHash,
        nowMs
      });

      const nextStatus =
        quoteSnapshot.activeLegs.length === 0
          ? 'QUOTE_READY'
          : quoteSnapshot.partialFulfillmentRequired
            ? 'AWAITING_PARTIAL_CONSENT'
            : 'QUOTE_READY';

      const nextAttempt = deepFreeze({
        attemptId,
        userId: canonicalUserId,
        ownerSubjectHmac,
        clientIdempotencyKey: idemKey,
        basketFingerprint,
        destinationHash: destHash,
        destinationSnapshot: normDest,
        currency: CURRENCY_USD,
        status: nextStatus,
        quoteRevision,
        stateVersion: expectedAttemptVersion + 1,
        activeLeaseOwner: null,
        leaseExpiresAtMs: null,
        lastFencingEpoch: existing?.lastFencingEpoch || 0,
        activeConsentId: null,
        retentionState: 'ACTIVE',
        retentionPolicyRef: null,
        retentionExpiresAtMs: null,
        createdAtMs,
        updatedAtMs: nowMs
      });

      const nextActiveLegs = legQuotes.map(lq => {
        const prev = priorLegsByPartner.get(lq.partnerId);
        return deepFreeze({
          ...lq,
          requestItems: routed.routableSlices.find(s => s.partnerRecord.partnerId === lq.partnerId)?.items || [],
          orderPlane: 'NONE',
          paymentPlane: 'NONE',
          refundPlane: 'NONE',
          settlementPlane: 'NOT_APPLICABLE',
          supplierSettlementPlane: 'NOT_APPLICABLE',
          providerOrderId: null,
          providerPaymentRef: null,
          providerOrderName: null,
          capturedAtMs: null,
          authorizationExpiresAtMs: null,
          confirmedRefundTotalCents: 0,
          pendingRefundTotalCents: 0,
          lastWebhookWatermarkMs: 0,
          orderWatermarkMs: 0,
          paymentWatermarkMs: 0,
          settlementWatermarkMs: 0,
          supplierSettlementWatermarkMs: 0,
          retryGeneration: 0,
          dispatchFencingEpoch: 0,
          lastFencingEpoch: nextAttempt.lastFencingEpoch,
          stateVersion: (prev?.stateVersion || 0) + 1,
          updatedAtMs: nowMs
        });
      });

      const activePartnerIds = new Set(legQuotes.map(lq => lq.partnerId));
      const retiredLegs = [];
      for (const [partnerId, prev] of priorLegsByPartner.entries()) {
        if (!activePartnerIds.has(partnerId)) {
          if (typeof secretStore.purgeLeg === 'function') {
            await secretStore.purgeLeg(attemptId, prev.legId);
          }
          retiredLegs.push(
            deepFreeze({
              ...prev,
              quoteRevision,
              providerCartIdSha256: null,
              shippingProfileId: null,
              shippingEconomics: null,
              legStatus: 'RETIRED_ON_REQUOTE',
              items: [],
              requestItems: [],
              deliveryGroups: [],
              selectedDeliveryHandle: null,
              selectedDeliveryTitle: null,
              selectedDeliveryPriceCents: null,
              subtotalCents: 0,
              shippingCents: 0,
              taxCents: null,
              finalLegTotalCents: null,
              capturedAtMs: null,
              authorizationExpiresAtMs: null,
              supplierSettlementPlane: 'NOT_APPLICABLE',
              supplierSettlementWatermarkMs: 0,
              dispatchFencingEpoch: 0,
              stateVersion: (prev.stateVersion || 0) + 1,
              updatedAtMs: nowMs
            })
          );
        }
      }
      const nextLegs = [...nextActiveLegs, ...retiredLegs];

      const savedBundle = await repository.saveQuoteRevisionCas({
        attempt: nextAttempt,
        expectedAttemptVersion,
        legs: nextLegs,
        quoteSnapshot
      });

      return buildReadModelForBundle(canonicalUserId, savedBundle);
    },

    async selectDeliveryOption({ actorUserId, attemptId, legId, deliveryHandle, destination = null, leaseOwner = null }) {
      const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
      const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID');
      const canonicalLegId = assertCanonicalUuid(legId, 'INVALID_LEG_UUID');
      const handle = assertNonEmptyString(deliveryHandle, 'INVALID_DELIVERY_HANDLE', 'deliveryHandle required.', 128);
      const nowMs = clock.nowMs();

      const bundle = await repository.loadAttemptBundle(canonicalAttemptId);
      if (!bundle) {
        fail('ATTEMPT_NOT_FOUND', 'Checkout attempt does not exist.', 404);
      }
      if (bundle.attempt.userId === null || bundle.attempt.userId !== canonicalUserId) {
        fail('CROSS_USER_DELIVERY_DENIED', 'Buyer does not own this checkout attempt.', 403);
      }
      assertAttemptMutableForQuoteOrDelivery({
        attempt: bundle.attempt,
        legs: bundle.legs,
        leaseOwner,
        nowMs
      });

      const effectiveDestination = destination || bundle.attempt.destinationSnapshot;
      if (!effectiveDestination) {
        fail('DESTINATION_REQUIRED_FOR_DELIVERY_REQUOTE', 'Delivery selection requires full US destination matching attempt destinationHash.', 400);
      }
      const normDest = normalizeUsDestination(effectiveDestination);
      if (hashDestination(normDest) !== bundle.attempt.destinationHash) {
        fail('DESTINATION_HASH_MISMATCH', 'Supplied destination does not match checkout attempt destinationHash.', 409);
      }

      const targetLeg = bundle.legs.find(l => l.legId === canonicalLegId);
      if (!targetLeg) {
        fail('CROSS_ATTEMPT_OR_UNKNOWN_LEG', 'Target leg does not belong to this checkout attempt.', 403);
      }
      if (targetLeg.legStatus !== 'QUOTE_READY') {
        fail('LEG_NOT_MUTABLE_FOR_DELIVERY', `Delivery cannot be altered when leg is in status "${targetLeg.legStatus}".`, 409);
      }

      const partnerRecord = partnerRegistry[targetLeg.partnerId];
      const adapter = resolveAdapter(partnerRecord);
      const nextRevision = bundle.attempt.quoteRevision + 1;
      const activeRequestItems = targetLeg.items;
      const providerQuote = await adapter.selectDelivery({
        attemptId: canonicalAttemptId,
        partnerRecord,
        leg: targetLeg,
        requestItems: activeRequestItems,
        deliveryHandle: handle,
        destination: normDest,
        quoteRevision: nextRevision,
        nowMs
      });

      const reQuoted = normalizeVerifiedLegQuote({
        attemptId: canonicalAttemptId,
        partnerRecord,
        requestItems: activeRequestItems,
        providerQuote,
        destination: normDest,
        quoteRevision: nextRevision,
        selectedDeliveryHandle: handle,
        nowMs
      });

      const updatedLegs = bundle.legs.map(l => {
        if (l.legId !== canonicalLegId) {
          return deepFreeze({
            ...l,
            quoteRevision: nextRevision,
            legStatus: l.legStatus === 'CONSENTED' ? 'QUOTE_READY' : l.legStatus,
            stateVersion: l.stateVersion + 1,
            updatedAtMs: nowMs
          });
        }
        return deepFreeze({
          ...reQuoted.legQuote,
          requestItems: activeRequestItems,
          orderPlane: 'NONE',
          paymentPlane: 'NONE',
          refundPlane: 'NONE',
          settlementPlane: 'NOT_APPLICABLE',
          supplierSettlementPlane: 'NOT_APPLICABLE',
          providerOrderId: null,
          providerPaymentRef: null,
          providerOrderName: null,
          capturedAtMs: null,
          authorizationExpiresAtMs: null,
          confirmedRefundTotalCents: 0,
          pendingRefundTotalCents: 0,
          lastWebhookWatermarkMs: 0,
          orderWatermarkMs: 0,
          paymentWatermarkMs: 0,
          settlementWatermarkMs: 0,
          supplierSettlementWatermarkMs: 0,
          retryGeneration: 0,
          dispatchFencingEpoch: 0,
          lastFencingEpoch: bundle.attempt.lastFencingEpoch || 0,
          stateVersion: l.stateVersion + 1,
          updatedAtMs: nowMs
        });
      });

      const unresolvedMap = new Map();
      for (const item of [...(bundle.quoteSnapshot?.unresolvedItems || []), ...reQuoted.unresolvedItems]) {
        unresolvedMap.set(item.cartItemId, item);
      }
      const unresolved = [...unresolvedMap.values()];
      const nextQuoteSnapshot = buildQuoteSnapshot({
        attemptId: canonicalAttemptId,
        basketFingerprint: bundle.attempt.basketFingerprint,
        quoteRevision: nextRevision,
        legQuotes: updatedLegs,
        unresolvedItems: unresolved,
        destinationHash: bundle.attempt.destinationHash,
        nowMs
      });

      const nextAttempt = deepFreeze({
        ...bundle.attempt,
        status: nextQuoteSnapshot.partialFulfillmentRequired ? 'AWAITING_PARTIAL_CONSENT' : 'QUOTE_READY',
        quoteRevision: nextRevision,
        activeConsentId: null,
        stateVersion: bundle.attempt.stateVersion + 1,
        updatedAtMs: nowMs
      });

      const saved = await repository.saveQuoteRevisionCas({
        attempt: nextAttempt,
        expectedAttemptVersion: bundle.attempt.stateVersion,
        legs: updatedLegs,
        quoteSnapshot: nextQuoteSnapshot
      });
      return buildReadModelForBundle(canonicalUserId, saved);
    },

    async confirmCheckoutConsent({
      actorUserId,
      attemptId,
      requestedLegIds,
      expectedFinalTotalCents,
      disclosureVersion = 'v1',
      partialFulfillmentAgreed = false,
      retainedCartItemIds = []
    }) {
      const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
      const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID');
      const nowMs = clock.nowMs();

      const bundle = await repository.loadAttemptBundle(canonicalAttemptId);
      if (!bundle) {
        fail('ATTEMPT_NOT_FOUND', 'Checkout attempt not found.', 404);
      }
      assertAttemptMutableForQuoteOrDelivery({ attempt: bundle.attempt, legs: bundle.legs, nowMs });

      const consentSnapshot = createImmutableConsentSnapshot({
        attempt: bundle.attempt,
        quoteSnapshot: bundle.quoteSnapshot,
        actorUserId: canonicalUserId,
        requestedLegIds,
        expectedFinalTotalCents,
        disclosureVersion,
        partialFulfillmentAgreed,
        retainedCartItemIds,
        nowMs
      });

      const consentedSet = new Set(consentSnapshot.consentedLegIds);
      const nextLegs = bundle.legs.map(leg => {
        if (!consentedSet.has(leg.legId)) {
          return leg;
        }
        return deepFreeze({
          ...leg,
          legStatus: 'CONSENTED',
          stateVersion: leg.stateVersion + 1,
          updatedAtMs: nowMs
        });
      });

      const nextAttempt = deepFreeze({
        ...bundle.attempt,
        status: 'CONSENTED',
        activeConsentId: consentSnapshot.consentId,
        stateVersion: bundle.attempt.stateVersion + 1,
        updatedAtMs: nowMs
      });

      const saved = await repository.commitConsentAndLegsCas({
        attempt: nextAttempt,
        expectedAttemptVersion: bundle.attempt.stateVersion,
        consentSnapshot,
        legs: nextLegs,
        nowMs
      });
      return buildReadModelForBundle(canonicalUserId, saved);
    },

    async executeConsentedCheckout({ actorUserId, attemptId, leaseOwner, expectedAttemptVersion, leaseDurationMs = DEFAULT_LEASE_DURATION_MS }) {
      const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
      const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID');
      const nowMs = clock.nowMs();

      const initialBundle = await repository.loadAttemptBundle(canonicalAttemptId);
      if (!initialBundle) {
        fail('ATTEMPT_NOT_FOUND', 'Checkout attempt not found.', 404);
      }
      if (initialBundle.attempt.userId === null || initialBundle.attempt.userId !== canonicalUserId) {
        fail('CROSS_USER_EXECUTION_DENIED', 'Buyer does not own this checkout attempt.', 403);
      }
      if (initialBundle.attempt.retentionState !== 'ACTIVE') {
        fail('ATTEMPT_RETENTION_LOCKED', 'Cannot execute non-ACTIVE retention attempt.', 409);
      }
      if (!initialBundle.activeConsent) {
        fail('EXPLICIT_CONSENT_REQUIRED', 'Cannot execute checkout without committed buyer consent.', 409);
      }
      if (!['CONSENTED', 'COMPLETED_PARTIAL', 'FAILED_NO_CHARGE'].includes(initialBundle.attempt.status)) {
        fail('CONCURRENT_STATE_CONFLICT', `Attempt status "${initialBundle.attempt.status}" is not eligible for execution start.`, 409);
      }
      if (initialBundle.legs.some(l => ['IN_FLIGHT_AMBIGUOUS', 'SUBMITTING', 'ACTION_REQUIRED'].includes(l.legStatus))) {
        fail('RECONCILIATION_REQUIRED_BEFORE_RETRY', 'Attempt has ambiguous or pending legs requiring reconciliation first.', 409);
      }

      const leasedAttemptCheck = acquireOrRenewAttemptLease({
        attempt: initialBundle.attempt,
        expectedAttemptVersion,
        leaseOwner,
        nowMs,
        leaseDurationMs
      });

      let currentBundle = await repository.acquireAttemptLeaseCas({
        attemptId: canonicalAttemptId,
        expectedAttemptVersion,
        leaseOwner,
        leaseDurationMs,
        leaseExpiresAtMs: leasedAttemptCheck.leaseExpiresAtMs,
        nowMs
      });
      const activeEpoch = currentBundle.attempt.lastFencingEpoch;

      try {
        for (const origLeg of currentBundle.legs) {
          if (!['CONSENTED', 'FAILED_VERIFIED_UNCHARGED'].includes(origLeg.legStatus)) {
            continue;
          }
          // Revalidate current partner checkout capability & consented policy/shipping profile IMMEDIATELY before persisting SUBMITTING or calling submitLeg.
          const partnerRecord = partnerRegistry[origLeg.partnerId];
          assertPartnerDispatchEligible(partnerRecord, origLeg.items, origLeg);
          const adapter = resolveAdapter(partnerRecord);

          const legNowMs = clock.nowMs();
          const prep = prepareLegSubmissionIntent({
            attempt: currentBundle.attempt,
            consentSnapshot: currentBundle.activeConsent,
            leg: origLeg,
            expectedLegVersion: origLeg.stateVersion,
            quoteSnapshot: currentBundle.quoteSnapshot,
            nowMs: legNowMs
          });

          await repository.persistLegSubmissionIntentCas({
            leg: prep.nextLeg,
            expectedLegVersion: origLeg.stateVersion,
            intent: prep.intent,
            leaseOwner,
            nowMs: legNowMs
          });

          let submitOutcome = null;
          let submitErr = null;
          try {
            submitOutcome = await adapter.submitLeg({
              attempt: currentBundle.attempt,
              leg: prep.nextLeg,
              intent: prep.intent,
              consentSnapshot: currentBundle.activeConsent,
              nowMs: legNowMs
            });
          } catch (err) {
            submitErr = err;
          }

          const applied = applyLegDispatchOutcome({
            leg: prep.nextLeg,
            intent: prep.intent,
            outcome: submitOutcome,
            err: submitErr,
            nowMs: clock.nowMs()
          });

          if (applied.requiresSecretTokenStorage) {
            await secretStore.put(canonicalAttemptId, applied.requiresSecretTokenStorage);
          }

          currentBundle = await repository.persistLegStateCas({
            leg: applied.nextLeg,
            expectedLegVersion: prep.nextLeg.stateVersion,
            intent: applied.nextIntent,
            leaseOwner,
            fencingEpoch: activeEpoch
          });

          if (['FAILED_VERIFIED_UNCHARGED', 'IN_FLIGHT_AMBIGUOUS', 'ACTION_REQUIRED'].includes(applied.nextLeg.legStatus)) {
            break;
          }
        }
      } catch (err) {
        if (err?.beforeProviderAcceptance === true || err?.code === 'PARTNER_CHECKOUT_CAPABILITY_REVOKED') {
          const derived = deriveAggregateAttemptStatus({
            currentStatus: initialBundle.attempt.status,
            legs: currentBundle.legs
          });
          await repository.finalizeAttemptExecutionCas({
            attemptId: canonicalAttemptId,
            expectedAttemptVersion: currentBundle.attempt.stateVersion,
            nextStatus: derived,
            releaseLease: true,
            leaseOwner,
            fencingEpoch: activeEpoch,
            updatedAtMs: clock.nowMs()
          });
        }
        throw err;
      }

      const finalStatus = deriveAggregateAttemptStatus({
        currentStatus: currentBundle.attempt.status,
        legs: currentBundle.legs
      });

      const finalized = await repository.finalizeAttemptExecutionCas({
        attemptId: canonicalAttemptId,
        expectedAttemptVersion: currentBundle.attempt.stateVersion,
        nextStatus: finalStatus,
        releaseLease: true,
        leaseOwner,
        fencingEpoch: activeEpoch,
        updatedAtMs: clock.nowMs()
      });

      return buildReadModelForBundle(canonicalUserId, finalized);
    },

    async reconcileAmbiguousLeg({ actorUserId, attemptId, legId, expectedLegVersion = null }) {
      const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
      const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID');
      const canonicalLegId = assertCanonicalUuid(legId, 'INVALID_LEG_UUID');
      const nowMs = clock.nowMs();

      const bundle = await repository.loadAttemptBundle(canonicalAttemptId);
      if (!bundle) {
        fail('ATTEMPT_NOT_FOUND', 'Checkout attempt not found.', 404);
      }
      if (bundle.attempt.userId === null || bundle.attempt.userId !== canonicalUserId) {
        fail('CROSS_USER_RECONCILE_DENIED', 'Buyer does not own this checkout attempt.', 403);
      }
      const leg = bundle.legs.find(l => l.legId === canonicalLegId);
      if (!leg) {
        fail('CROSS_ATTEMPT_OR_UNKNOWN_LEG', 'Target leg does not belong to attempt.', 403);
      }

      const latestSubmissionIntent =
        (bundle.submissionIntents || [])
          .filter(i => i.legId === canonicalLegId)
          .sort((a, b) => (b.retryGeneration || 0) - (a.retryGeneration || 0))[0] || null;
      const effectiveExpectedLegVersion = expectedLegVersion ?? leg.stateVersion;

      const partnerRecord = partnerRegistry[leg.partnerId];
      const adapter = resolveAdapter(partnerRecord);
      const lookupResult = await adapter.reconcileLeg({
        attempt: bundle.attempt,
        leg,
        latestSubmissionIntent,
        nowMs
      });

      const reconciled = reconcileLegFromProviderLookup({
        leg,
        expectedLegVersion: effectiveExpectedLegVersion,
        latestSubmissionIntent,
        targetAttemptFencingEpoch: bundle.attempt.lastFencingEpoch,
        lookupResult,
        nowMs
      });
      const saved = await repository.persistLegStateCas({
        leg: reconciled.nextLeg,
        expectedLegVersion: effectiveExpectedLegVersion,
        anomaly: reconciled.anomaly,
        leaseOwner: null,
        fencingEpoch: bundle.attempt.lastFencingEpoch,
        reconcileBinding: reconciled.reconcileBinding
      });

      const nextStatus = deriveAggregateAttemptStatus({
        currentStatus: saved.attempt.status,
        legs: saved.legs
      });
      const finalized =
        nextStatus !== saved.attempt.status
          ? await repository.finalizeAttemptExecutionCas({
              attemptId: canonicalAttemptId,
              expectedAttemptVersion: saved.attempt.stateVersion,
              nextStatus,
              releaseLease: true,
              leaseOwner: null,
              fencingEpoch: saved.attempt.lastFencingEpoch,
              updatedAtMs: clock.nowMs()
            })
          : saved;

      return buildReadModelForBundle(canonicalUserId, finalized);
    },

    async voidOrRefundLeg({
      actorUserId,
      attemptId,
      legId,
      kind,
      merchandiseRefundCents = 0,
      shippingRefundCents = 0,
      taxRefundCents = 0,
      requestNonce,
      economicAdjustmentKey = null
    }) {
      const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
      const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID');
      const canonicalLegId = assertCanonicalUuid(legId, 'INVALID_LEG_UUID');
      const nowMs = clock.nowMs();

      const bundle = await repository.loadAttemptBundle(canonicalAttemptId);
      if (!bundle) {
        fail('ATTEMPT_NOT_FOUND', 'Checkout attempt not found.', 404);
      }
      if (bundle.attempt.activeLeaseOwner && Number.isInteger(bundle.attempt.leaseExpiresAtMs) && bundle.attempt.leaseExpiresAtMs > nowMs) {
        fail('ACTIVE_EXECUTION_LEASE_CONFLICT', 'Cannot adjust leg while an active execution lease is held.', 409);
      }
      const leg = bundle.legs.find(l => l.legId === canonicalLegId);
      if (!leg) {
        fail('CROSS_ATTEMPT_OR_UNKNOWN_LEG', 'Target leg does not belong to attempt.', 403);
      }

      const partnerRecord = partnerRegistry[leg.partnerId];
      const prep = prepareVoidOrRefund({
        attempt: bundle.attempt,
        leg,
        partnerRecord,
        actorUserId: canonicalUserId,
        kind,
        merchandiseRefundCents,
        shippingRefundCents,
        taxRefundCents,
        existingAdjustments: bundle.adjustments || [],
        requestNonce,
        economicAdjustmentKey,
        nowMs
      });

      if (prep.idempotentReuse) {
        return buildReadModelForBundle(canonicalUserId, bundle);
      }

      // Blocker (2): persist durable PENDING_DISPATCH intent/reservation BEFORE external call.
      const preDispatchBundle = await repository.persistPreDispatchAdjustmentCas({
        leg: prep.nextLeg,
        expectedLegVersion: leg.stateVersion,
        adjustment: prep.adjustment,
        fencingEpoch: prep.adjustment.fencingEpoch
      });

      const adapter = resolveAdapter(partnerRecord);

      let providerOutcome = null;
      let dispatchErr = null;
      try {
        providerOutcome = await adapter.cancelOrRefundLeg({
          attempt: bundle.attempt,
          leg: prep.nextLeg,
          adjustment: prep.adjustment,
          nowMs
        });
      } catch (err) {
        dispatchErr = err;
      }

      const persisted = await persistResolvedAdjustmentOutcomeWithCasRetry({
        attemptId: canonicalAttemptId,
        legId: canonicalLegId,
        targetAdjustmentId: prep.adjustment.adjustmentId,
        localPendingAdjustment: prep.adjustment,
        providerOutcome,
        err: dispatchErr,
        fencingEpoch: prep.adjustment.fencingEpoch
      });

      return buildReadModelForBundle(canonicalUserId, persisted);
    },

    async reconcileAmbiguousRefund({ actorUserId, attemptId, legId, adjustmentId }) {
      const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
      const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID');
      const canonicalLegId = assertCanonicalUuid(legId, 'INVALID_LEG_UUID');
      const canonicalAdjustmentId = assertCanonicalUuid(adjustmentId, 'INVALID_ADJUSTMENT_UUID');
      const nowMs = clock.nowMs();

      const bundle = await repository.loadAttemptBundle(canonicalAttemptId);
      if (!bundle) {
        fail('ATTEMPT_NOT_FOUND', 'Checkout attempt not found.', 404);
      }
      if (bundle.attempt.userId === null || bundle.attempt.userId !== canonicalUserId) {
        fail('CROSS_USER_REFUND_DENIED', 'Buyer does not own this checkout attempt.', 403);
      }
      if (bundle.attempt.activeLeaseOwner && Number.isInteger(bundle.attempt.leaseExpiresAtMs) && bundle.attempt.leaseExpiresAtMs > nowMs) {
        fail('ACTIVE_EXECUTION_LEASE_CONFLICT', 'Cannot reconcile adjustment while an active execution lease is held.', 409);
      }
      const leg = bundle.legs.find(l => l.legId === canonicalLegId);
      const adjustment = (bundle.adjustments || []).find(a => a.adjustmentId === canonicalAdjustmentId && a.legId === canonicalLegId);
      if (!leg || !adjustment) {
        fail('ADJUSTMENT_NOT_FOUND', 'Target refund adjustment not found on leg.', 404);
      }
      if (!['IN_FLIGHT_AMBIGUOUS', 'PENDING_PROVIDER', 'PENDING_DISPATCH'].includes(adjustment.status)) {
        fail('IMMUTABLE_ADJUSTMENT_STATUS_TRANSITION', `Adjustment already in terminal status "${adjustment.status}".`, 409);
      }

      const partnerRecord = partnerRegistry[leg.partnerId];
      const adapter = resolveAdapter(partnerRecord);
      let providerOutcome = null;
      let lookupErr = null;
      try {
        providerOutcome = await adapter.reconcileRefund({
          attempt: bundle.attempt,
          leg,
          adjustment,
          nowMs
        });
      } catch (err) {
        lookupErr = err;
      }

      if (lookupErr) {
        throw lookupErr;
      }

      const persisted = await persistResolvedAdjustmentOutcomeWithCasRetry({
        attemptId: canonicalAttemptId,
        legId: canonicalLegId,
        targetAdjustmentId: adjustment.adjustmentId,
        localPendingAdjustment: adjustment,
        providerOutcome,
        err: null,
        fencingEpoch: adjustment.fencingEpoch
      });

      return buildReadModelForBundle(canonicalUserId, persisted);
    },

    async ingestWebhook({
      provider,
      shopDomain,
      providerEventId,
      topic,
      rawBodyBytes,
      signatureBase64 = null,
      signatureHex = null,
      eventTimestampMs
    }) {
      const domain = assertNonEmptyString(shopDomain, 'MISSING_SHOP_DOMAIN', 'Webhook shopDomain required.', 256);
      const webhookSecret = webhookSecretsByPartnerId[domain];
      if (!webhookSecret) {
        fail('MISSING_WEBHOOK_SECRET', `No webhook secret registered for shopDomain "${domain}".`, 401);
      }

      // Blocker (7) & (8): verify signature over rawBodyBytes FIRST before any lookup or parse.
      verifyWebhookSignature({ provider, webhookSecret, rawBodyBytes, signatureBase64, signatureHex });

      const { fields } = parseVerifiedWebhookEnvelope({ topic, rawBodyBytes });
      const initialLeg = await repository.findLegForWebhook({
        legId: fields.legId,
        providerOrderId: fields.providerOrderId,
        shopDomain: domain
      });
      if (!initialLeg) {
        fail('MISSING_TARGET_LEG', 'No matching checkout leg found inside signed webhook body.', 404);
      }

      const partnerRecord =
        Object.values(partnerRegistry).find(
          p => typeof p?.shopDomain === 'string' && p.shopDomain.trim().toLowerCase() === domain.toLowerCase()
        ) || null;

      for (let attempt = 0; attempt < 4; attempt += 1) {
        const bundle = await repository.loadAttemptBundle(initialLeg.attemptId);
        const leg = bundle?.legs?.find(l => l.legId === initialLeg.legId) || initialLeg;
        const nowMs = clock.nowMs();
        const evaluated = verifyAndEvaluateWebhook({
          provider,
          shopDomain: domain,
          providerEventId,
          topic,
          rawBodyBytes,
          signatureBase64,
          signatureHex,
          webhookSecret,
          eventTimestampMs: eventTimestampMs ?? null,
          seenEventKeys: bundle?.seenWebhookEventKeys || new Set(),
          leg,
          existingAdjustments: bundle?.adjustments || [],
          partnerRecord,
          nowMs
        });

        if (evaluated.duplicate) {
          return evaluated;
        }

        try {
          await repository.recordWebhookOutcomeCas({
            inboxEntry: evaluated.inboxEntry,
            nextLeg: evaluated.nextLeg,
            expectedLegVersion: leg.stateVersion,
            createdAdjustment: evaluated.createdAdjustment,
            updatedAdjustment: evaluated.updatedAdjustment,
            anomaly: evaluated.anomaly || null
          });
          return evaluated;
        } catch (err) {
          if (err?.code === 'CONCURRENT_LEG_STATE_CONFLICT' && attempt < 3) {
            continue;
          }
          throw err;
        }
      }
      fail('CONCURRENT_LEG_STATE_CONFLICT', 'Exceeded webhook CAS persistence retries.', 409);
    },

    async getCustomerReadModel({ actorUserId, attemptId }) {
      const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
      const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID');
      const bundle = await repository.loadAttemptBundle(canonicalAttemptId);
      if (!bundle) {
        fail('ATTEMPT_NOT_FOUND', 'Checkout attempt not found.', 404);
      }
      return buildReadModelForBundle(canonicalUserId, bundle);
    },

    async processAccountDeletionRetention({ actorUserId, attemptId, retentionPolicyRef, retentionExpiryMs = null }) {
      const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be canonical UUID.');
      const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID');
      const nowMs = clock.nowMs();
      const bundle = await repository.loadAttemptBundle(canonicalAttemptId);
      if (!bundle) {
        fail('ATTEMPT_NOT_FOUND', 'Checkout attempt not found.', 404);
      }
      const hasFinancial =
        Boolean(bundle.activeConsent) ||
        (bundle.adjustments && bundle.adjustments.length > 0) ||
        bundle.legs.some(l => l.paymentPlane !== 'NONE' || l.orderPlane !== 'NONE');

      const plan = planAccountDeletionRetention({
        attempt: bundle.attempt,
        actorUserId: canonicalUserId,
        hasConsentedOrFinancialHistory: hasFinancial,
        retentionPolicyRef,
        retentionExpiryMs,
        nowMs
      });

      if (plan.purgeSecretTokensForAttempt) {
        await secretStore.purgeAttempt(canonicalAttemptId);
      }
      await repository.applyRetentionPlanCas({
        nextAttempt: plan.nextAttempt,
        expectedAttemptVersion: bundle.attempt.stateVersion
      });
      return plan;
    }
  });
}

/**
 * Bounded fail-closed HTTP request front door multiplexed behind api/commerce.mjs.
 * Enforces preview host, POST, allowlisted action, same-origin (customer routes),
 * JSON content-type, rate limiting (429), and bounded raw-byte cap (413) BEFORE
 * returning 503 CHECKOUT_LIVE_CAPABILITY_DISABLED.
 */
export async function handleCheckoutV2HttpRequest(
  request,
  { env = null, rateLimiter = null, orchestrator = null, sessionVerifier = null } = {}
) {
  const activeEnv = env || {};
  if (activeEnv.VERCEL_ENV !== 'preview') {
    return jsonResponse({ error: 'Not found', code: 'CHECKOUT_PREVIEW_ONLY' }, 404);
  }
  if (!request || request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, 405);
  }

  let reqUrl;
  try {
    reqUrl = new URL(request.url);
  } catch {
    return jsonResponse({ error: 'Invalid request URL', code: 'INVALID_REQUEST_URL' }, 400);
  }

  const action = reqUrl.searchParams.get('action') || '';
  if (!VALID_HTTP_ACTIONS.has(action)) {
    return jsonResponse({ error: 'Unknown checkout v2 action.', code: 'UNKNOWN_CHECKOUT_ACTION' }, 400);
  }

  const isWebhook = action === 'checkout-v2-webhook';
  if (!isWebhook) {
    const originHeader = request.headers?.get?.('origin');
    if (!originHeader || originHeader !== reqUrl.origin) {
      return jsonResponse({ error: 'Cross-origin checkout request denied.', code: 'CROSS_ORIGIN_FORBIDDEN' }, 403);
    }
  }

  const contentType = String(request.headers?.get?.('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return jsonResponse({ error: 'Content-Type must be application/json.', code: 'UNSUPPORTED_MEDIA_TYPE' }, 415);
  }

  try {
    const allowed = await checkRateLimit(rateLimiter, request, isWebhook ? 'checkout-v2-webhook' : 'checkout-v2', isWebhook ? 120 : 30);
    if (!allowed) {
      return jsonResponse({ error: 'Too many requests.', code: 'RATE_LIMITED' }, 429);
    }

    const maxBytes = isWebhook ? WEBHOOK_MAX_BODY_BYTES : CUSTOMER_MAX_BODY_BYTES;
    const rawBodyBytes = await readBoundedRawBytes(request, maxBytes);

    if (String(activeEnv.MATCHLATCH_CHECKOUT_V2_ENABLED || '').toLowerCase() !== 'true' || !orchestrator) {
      return jsonResponse(
        {
          error: 'One-stop live checkout is disabled pending capability, contract, and authorization gates.',
          code: 'CHECKOUT_LIVE_CAPABILITY_DISABLED'
        },
        503
      );
    }

    if (isWebhook) {
      const signatureBase64 = request.headers?.get?.('x-shopify-hmac-sha256') || '';
      const shopDomain = request.headers?.get?.('x-shopify-shop-domain') || '';
      const providerEventId = request.headers?.get?.('x-shopify-webhook-id') || '';
      const topic = request.headers?.get?.('x-shopify-topic') || '';
      const result = await orchestrator.ingestWebhook({
        provider: 'shopify',
        shopDomain,
        providerEventId,
        topic,
        rawBodyBytes,
        signatureBase64
      });
      return jsonResponse({ ok: true, duplicate: result.duplicate, status: result.inboxEntry.status }, 200);
    }

    if (typeof sessionVerifier !== 'function') {
      return jsonResponse({ error: 'Authentication verifier required.', code: 'UNAUTHENTICATED' }, 401);
    }
    const account = await sessionVerifier(request);
    const actorUserId = account?.id || account?.userId;
    if (!actorUserId) {
      return jsonResponse({ error: 'Verified user session required.', code: 'UNAUTHENTICATED' }, 401);
    }

    let payload;
    try {
      payload = JSON.parse(rawBodyBytes.toString('utf8'));
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.', code: 'INVALID_JSON' }, 400);
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonResponse({ error: 'Request JSON must be an object.', code: 'INVALID_JSON_OBJECT' }, 400);
    }

    if (action === 'checkout-v2-quote') {
      return jsonResponse(await orchestrator.quoteUnifiedCheckout({ ...payload, actorUserId }), 200);
    }
    if (action === 'checkout-v2-delivery') {
      return jsonResponse(await orchestrator.selectDeliveryOption({ ...payload, actorUserId }), 200);
    }
    if (action === 'checkout-v2-consent') {
      return jsonResponse(await orchestrator.confirmCheckoutConsent({ ...payload, actorUserId }), 200);
    }
    if (action === 'checkout-v2-execute') {
      return jsonResponse(await orchestrator.executeConsentedCheckout({ ...payload, actorUserId }), 200);
    }
    if (action === 'checkout-v2-reconcile') {
      return jsonResponse(await orchestrator.reconcileAmbiguousLeg({ ...payload, actorUserId }), 200);
    }
    if (action === 'checkout-v2-refund') {
      return jsonResponse(await orchestrator.voidOrRefundLeg({ ...payload, actorUserId }), 200);
    }
    if (action === 'checkout-v2-reconcile-refund') {
      return jsonResponse(await orchestrator.reconcileAmbiguousRefund({ ...payload, actorUserId }), 200);
    }
    if (action === 'checkout-v2-status') {
      return jsonResponse(await orchestrator.getCustomerReadModel({ ...payload, actorUserId }), 200);
    }
    return jsonResponse({ error: 'Unhandled checkout v2 action.', code: 'UNKNOWN_CHECKOUT_ACTION' }, 400);
  } catch (err) {
    return errorToResponse(err);
  }
}
