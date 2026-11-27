// PROPOSED SOURCE-ONLY MODULE (R9, 2026-11-16) — NOT EXECUTED, LIVE CHECKOUT DISABLED BY DEFAULT.
import {
  ALLOWED_MOR_MODEL,
  CURRENCY_USD,
  assertOptionAMorEnforced,
  deepFreeze,
  fail
} from './checkout-v2-domain.mjs';

export const SHOPIFY_UNIVERSAL_CART_APPLICATION = deepFreeze({
  provider: 'shopify_universal_cart',
  submittedDate: '2026-10-24',
  confirmationRecorded: true,
  partnerId: '5278119',
  status: 'APPLIED_APPROVAL_AND_PROVISIONING_UNVERIFIED',
  emailVerificationConnected: false,
  platformSelected: false,
  liveCheckoutCleared: false,
  duplicateApplicationProhibited: true,
  notes: 'Owner applied Oct 24 under Shopify Partner 5278119; awaiting independent approval/channel provisioning verification. MATCHLATCH builds provider-neutral Option A checkout now with a replaceable framing contract.'
});

export const PRESENTATION_FRAME_MODES = Object.freeze({
  ONE_STOP_INTERNAL_ORCHESTRATOR: 'ONE_STOP_INTERNAL_ORCHESTRATOR',
  PARTNER_CHECKOUT_KIT_FRAME: 'PARTNER_CHECKOUT_KIT_FRAME',
  FUTURE_SHOPIFY_UNIVERSAL_FRAME: 'FUTURE_SHOPIFY_UNIVERSAL_FRAME'
});

export const RETAILER_MOR_CAPABILITY_MATRIX = deepFreeze([
  {
    adapterClass: 'shopify_storefront_direct_partner_v2',
    provider: 'shopify',
    morModel: ALLOWED_MOR_MODEL,
    chargeSemantics: 'ONE_DISCLOSED_CHARGE_PER_PARTICIPATING_STORE',
    requiresShopifyWrittenExemptionForInlineEmbed: true,
    verifiedLiveDefault: false,
    knownBlockers: [
      'Per-partner Storefront App token and domain allowlist not yet provisioned',
      'Shopify API Terms 2.3.18 written clearance required for non-Pop-Up inline web embedding',
      'Authoritative pre-submit tax unavailable from Storefront Cart API alone',
      'Shopify Collective, custom shipping profiles, and Marketplace+Collective compatibility are UNVERIFIED on MATCHLATCH stores (not mandated); 2026-07 orderMarkAsPaid docs cited as forbidden status-repair reference only, not a verified app version pin'
    ]
  },
  {
    adapterClass: 'shopify_ucp_universal_frame_future',
    provider: 'shopify_ucp',
    morModel: ALLOWED_MOR_MODEL,
    chargeSemantics: 'CONSOLIDATED_UCP_ORCHESTRATION_IF_GRANTED',
    applicationRecord: SHOPIFY_UNIVERSAL_CART_APPLICATION,
    verifiedLiveDefault: false,
    knownBlockers: [
      'Partner 5278119 Oct 24 application approval and provisioned sales channel UNVERIFIED',
      'ucp-agent.json currently declares catalog search/lookup only with empty payment_handlers',
      'Participating merchant stores must individually enable the MATCHLATCH agent sales channel'
    ]
  },
  {
    adapterClass: 'partner_authorized_direct_order_psp_slot',
    provider: 'partner_psp_authorized',
    morModel: ALLOWED_MOR_MODEL,
    chargeSemantics: 'ONE_DISCLOSED_CHARGE_TO_PARTNER_PSP_ACCOUNT',
    pspAllocationSelected: false,
    verifiedLiveDefault: false,
    knownBlockers: [
      'Provider/PSP allocation intentionally UNSELECTED pending partner agreements and written Shopify ToS 2.1.3 exemption where Shopify stores apply',
      'Zero live PSP/merchant token vaulting implemented in V1.2'
    ]
  },
  {
    adapterClass: 'awin_publisher_feed_partner',
    provider: 'awin',
    morModel: ALLOWED_MOR_MODEL,
    chargeSemantics: 'UNSUPPORTED_DEFERRED',
    verifiedLiveDefault: false,
    knownBlockers: ['Awin explicitly deferred out of active checkout scope']
  }
]);

export function createReplaceablePresentationFrame(frameProvider = null) {
  if (!frameProvider) {
    return Object.freeze({
      frameMode: PRESENTATION_FRAME_MODES.ONE_STOP_INTERNAL_ORCHESTRATOR,
      buildStepPresentation({ attempt, legs, quoteSnapshot, actionLeg }) {
        return deepFreeze({
          frameMode: PRESENTATION_FRAME_MODES.ONE_STOP_INTERNAL_ORCHESTRATOR,
          replaceableBoundaryVersion: 'checkout-frame-contract-r9',
          universalCartStatus: SHOPIFY_UNIVERSAL_CART_APPLICATION.status,
          partnerId: SHOPIFY_UNIVERSAL_CART_APPLICATION.partnerId,
          activeAttemptId: attempt.attemptId,
          expectedChargeCount: legs.filter(l => !['SKIPPED_BY_USER_PARTIAL', 'BLOCKED_UNAVAILABLE', 'RETIRED_ON_REQUOTE'].includes(l.legStatus)).length,
          currency: CURRENCY_USD,
          quoteSnapshotSha256: quoteSnapshot?.quoteSnapshotSha256 || null,
          requiresChallengeSurface: Boolean(actionLeg),
          challengeHost: actionLeg?.safeActionPrompt?.host || null,
          challengeKind: actionLeg?.safeActionPrompt?.kind || null
        });
      }
    });
  }
  return frameProvider;
}

export function createDisabledPartnerAdapter(partnerRecord) {
  assertOptionAMorEnforced(partnerRecord);
  const blocked = op => async () => {
    fail(
      'CHECKOUT_LIVE_CAPABILITY_DISABLED',
      `Live adapter operation "${op}" is disabled (fail-closed) for partner "${partnerRecord.partnerId}"; no network call attempted.`,
      503,
      { partnerId: partnerRecord.partnerId, shopDomain: partnerRecord.shopDomain }
    );
  };
  return Object.freeze({
    partnerId: partnerRecord.partnerId,
    shopDomain: partnerRecord.shopDomain,
    quoteLeg: blocked('quoteLeg'),
    selectDelivery: blocked('selectDelivery'),
    submitLeg: blocked('submitLeg'),
    reconcileLeg: blocked('reconcileLeg'),
    cancelOrRefundLeg: blocked('cancelOrRefundLeg'),
    reconcileRefund: blocked('reconcileRefund')
  });
}

export function validateAdapterInterface(adapter, partnerRecord) {
  assertOptionAMorEnforced(partnerRecord);
  const required = ['quoteLeg', 'selectDelivery', 'submitLeg', 'reconcileLeg', 'cancelOrRefundLeg', 'reconcileRefund'];
  for (const method of required) {
    if (!adapter || typeof adapter[method] !== 'function') {
      fail('INVALID_CHECKOUT_ADAPTER', `Partner adapter "${partnerRecord.partnerId}" is missing required method "${method}".`, 500);
    }
  }
  if (
    adapter.partnerId !== partnerRecord.partnerId ||
    typeof adapter.shopDomain !== 'string' ||
    adapter.shopDomain.trim().toLowerCase() !== partnerRecord.shopDomain.toLowerCase()
  ) {
    fail(
      'ADAPTER_PARTNER_BINDING_MISMATCH',
      `Adapter partnerId/shopDomain (${adapter.partnerId}/${adapter.shopDomain}) does not match registry partner (${partnerRecord.partnerId}/${partnerRecord.shopDomain}).`,
      500
    );
  }
  if (
    typeof adapter.orderMarkAsPaid === 'function' ||
    typeof adapter.markOrderAsPaid === 'function' ||
    adapter.usesOrderMarkAsPaidForRepair === true
  ) {
    fail(
      'FORBIDDEN_ORDER_MARK_AS_PAID_REPAIR',
      `Partner adapter "${partnerRecord.partnerId}" exposes forbidden orderMarkAsPaid status-repair mutation.`,
      422,
      { partnerId: partnerRecord.partnerId }
    );
  }
  return true;
}
