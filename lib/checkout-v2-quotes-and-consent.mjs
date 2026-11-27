// PROPOSED SOURCE-ONLY MODULE (R9, 2026-11-16) — NOT EXECUTED, LIVE CHECKOUT DISABLED BY DEFAULT.
import {
  ALLOWED_MOR_MODEL,
  CURRENCY_USD,
  SUPPORTED_REFUND_WINDOW_ANCHORS,
  assertCanonicalUuid,
  assertIntegerCents,
  assertNonEmptyString,
  assertOptionAMorEnforced,
  assertValidQuantity,
  buildReplacementSearchCriteria,
  deepFreeze,
  deterministicUuid,
  fail,
  hashDestination,
  normalizeUsDestination,
  resolveRefundPolicyMode,
  resolveRefundPolicyOwnership,
  sanitizeCustomerUrl,
  sha256Hex
} from './checkout-v2-domain.mjs';

export function evaluateLegShippingEconomics({ customerShippingCents, supplierShipping = null }) {
  assertIntegerCents(customerShippingCents, 'INVALID_DELIVERY_PRICE_CENTS', 'customerShippingCents must be >= 0 integer.');
  if (supplierShipping === null || supplierShipping === undefined) {
    return deepFreeze({
      liabilityMode: 'DIRECT_RETAILER_CARRIER',
      supplierLiabilityState: 'NOT_APPLICABLE',
      customerShippingCents,
      supplierShippingCostCents: null,
      supplierCostFinalized: true,
      retailerShippingSubsidyCents: 0,
      netShippingMarginCents: null,
      finalMarginKnown: false,
      marginStatus: 'NO_SEPARATE_SUPPLIER_SHIPPING_INVOICE'
    });
  }
  if (typeof supplierShipping !== 'object' || Array.isArray(supplierShipping)) {
    fail('INVALID_SHIPPING_SUBSIDY_CONFIGURATION', 'supplierShipping must be an object when provided.', 422);
  }
  if (supplierShipping.passThroughCustomerSurchargeCents !== undefined && supplierShipping.passThroughCustomerSurchargeCents !== 0) {
    fail('UNCONSENTED_SHIPPING_SURCHARGE_FORBIDDEN', 'Supplier shipping liability cannot attach silent or unconsented customer surcharges.', 422);
  }
  const rawCost = supplierShipping.supplierShippingCostCents;
  if (rawCost !== null && rawCost !== undefined) {
    assertIntegerCents(rawCost, 'INVALID_SHIPPING_SUBSIDY_CONFIGURATION', 'supplierShippingCostCents must be null or integer >= 0.');
  }
  const costKnownAndFinal = Number.isInteger(rawCost) && supplierShipping.supplierCostFinalized === true;
  if (!costKnownAndFinal) {
    if (supplierShipping.claimFinalMargin === true) {
      fail('FALSE_FINAL_MARGIN_CLAIM_REJECTED', 'Cannot claim finalized shipping margin while supplier shipping invoice liability is unknown or unfinalized.', 422);
    }
    return deepFreeze({
      liabilityMode: String(supplierShipping.billingMode || 'MANUAL_SUPPLIER_INVOICE'),
      supplierLiabilityState: 'PAYABLE_AMOUNT_UNKNOWN_MANUAL_INVOICE',
      customerShippingCents,
      supplierShippingCostCents: Number.isInteger(rawCost) ? rawCost : null,
      supplierCostFinalized: false,
      retailerShippingSubsidyCents: null,
      netShippingMarginCents: null,
      finalMarginKnown: false,
      marginStatus: 'UNFINALIZED_PENDING_SUPPLIER_INVOICE'
    });
  }
  const retailerShippingSubsidyCents = Math.max(0, rawCost - customerShippingCents);
  const netShippingMarginCents = customerShippingCents - rawCost;
  return deepFreeze({
    liabilityMode: String(supplierShipping.billingMode || 'CUSTOM_PROFILE_VERIFIED_SYNTHETIC'),
    supplierLiabilityState: rawCost > 0 ? 'PAYABLE_KNOWN_SUPPLIER_COST' : 'ZERO_SUPPLIER_COST',
    customerShippingCents,
    supplierShippingCostCents: rawCost,
    supplierCostFinalized: true,
    retailerShippingSubsidyCents,
    netShippingMarginCents,
    finalMarginKnown: true,
    marginStatus: 'FINALIZED_KNOWN_SUPPLIER_COST'
  });
}

export const DEFAULT_QUOTE_TTL_MS = 300_000;
export const AUTHORITATIVE_TAX_SOURCES = Object.freeze([
  'SHOPIFY_CHECKOUT_AUTHORITATIVE',
  'PARTNER_CHECKOUT_QUOTE_AUTHORITATIVE',
  'VERIFIED_MERCHANT_TAX_ENGINE'
]);

const SIZE_OPTION_NAMES = new Set(['size', 'shoe size', 'waist size']);
const COLOR_OPTION_NAMES = new Set(['color', 'colour']);
const SHOPIFY_CART_ID_RE = /^gid:\/\/shopify\/Cart\/[A-Za-z0-9_-]+$/;

function assertSelectedOptionMatches(selectedOptions, optionNames, expectedVal, partnerId, optionLabel) {
  if (!expectedVal || !String(expectedVal).trim()) {
    return true;
  }
  const normalizedExpected = String(expectedVal).trim().toLowerCase();
  if (!Array.isArray(selectedOptions) || selectedOptions.length === 0) {
    fail('PROVIDER_OPTION_MISMATCH', `Provider line omitted required "${optionLabel}" selectedOption for partner "${partnerId}".`, 422);
  }
  const found = selectedOptions.find(o => optionNames.has(String(o?.name || '').trim().toLowerCase()));
  if (!found || String(found.value || '').trim().toLowerCase() !== normalizedExpected) {
    fail('PROVIDER_OPTION_MISMATCH', `Provider line mismatched requested ${optionLabel} for partner "${partnerId}".`, 422);
  }
  return true;
}

function validateDeliveryAddressMatch(groupAddress, normDest, legPartnerId) {
  if (!groupAddress || typeof groupAddress !== 'object' || Array.isArray(groupAddress)) {
    fail(
      'DELIVERY_DESTINATION_MISMATCH',
      `Partner "${legPartnerId}" omitted required returned delivery destination address.`,
      422
    );
  }
  const gc = String(groupAddress.countryCode || '').trim().toUpperCase();
  const gp = String(groupAddress.provinceCode || '').trim().toUpperCase();
  const gz = String(groupAddress.zip || '').trim();
  const gCity = String(groupAddress.city || '').trim().toUpperCase();
  const gAddress1 = typeof groupAddress.address1 === 'string' ? groupAddress.address1.trim().toUpperCase() : '';
  const gAddress2 = groupAddress.address2 === undefined || groupAddress.address2 === null
    ? ''
    : (typeof groupAddress.address2 === 'string' ? groupAddress.address2.trim().toUpperCase() : null);

  if (
    gc !== normDest.countryCode ||
    gp !== normDest.provinceCode ||
    gz !== normDest.zip ||
    gCity !== normDest.city.toUpperCase() ||
    !gAddress1 ||
    gAddress1 !== normDest.address1.toUpperCase() ||
    gAddress2 === null ||
    gAddress2 !== normDest.address2.toUpperCase()
  ) {
    fail(
      'DELIVERY_DESTINATION_MISMATCH',
      `Partner "${legPartnerId}" returned delivery rates for a mismatched destination (street, apartment, city, state, or ZIP).`,
      422,
      { expectedCountry: normDest.countryCode, actualCountry: gc }
    );
  }
}

function validateQuotedItemIdentityAndCurrency(reqItem, quotedLine, partnerId) {
  if (quotedLine.productId !== reqItem.productId) {
    fail('PROVIDER_PRODUCT_MISMATCH', `Provider line mismatched productId for partner "${partnerId}".`, 422);
  }
  if (quotedLine.variantId !== reqItem.variantId) {
    fail('PROVIDER_VARIANT_MISMATCH', `Provider line mismatched variantId for partner "${partnerId}".`, 422);
  }
  if (quotedLine.currency !== CURRENCY_USD) {
    fail('UNSUPPORTED_PROVIDER_CURRENCY', `Partner "${partnerId}" returned non-USD quote currency.`, 422);
  }
}

function assertProviderAvailabilityFields(quotedLine, partnerId) {
  if (
    typeof quotedLine.availableForSale !== 'boolean' ||
    typeof quotedLine.currentlyNotInStock !== 'boolean' ||
    !Number.isSafeInteger(quotedLine.quantityAvailable) ||
    quotedLine.quantityAvailable < 0
  ) {
    fail(
      'INVALID_PROVIDER_AVAILABILITY_FIELDS',
      `Partner "${partnerId}" quote line missing strict WO-ML-015 availability/stock booleans or quantityAvailable.`,
      422
    );
  }
}

function isQuotedItemUnavailable(reqItem, quotedLine, unavailableSet) {
  if (unavailableSet.has(reqItem.cartItemId) || unavailableSet.has(reqItem.variantId)) {
    return true;
  }
  if (quotedLine.availableForSale === false || quotedLine.currentlyNotInStock === true) {
    return true;
  }
  if (quotedLine.quantityAvailable < reqItem.quantity) {
    return true;
  }
  return false;
}

/**
 * Normalizes a partner leg quote while enforcing WO-ML-015 provider cart identity,
 * destination verification, exact requested line multiset, quantity/availability/option match,
 * rate-completeness guards, and internal MATCHLATCH orchestration.
 */
export function normalizeVerifiedLegQuote({
  attemptId,
  partnerRecord,
  requestItems,
  providerQuote,
  destination,
  quoteRevision,
  selectedDeliveryHandle = null,
  nowMs
}) {
  const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID', 'attemptId must be a canonical UUID.');
  assertOptionAMorEnforced(partnerRecord);
  const normDest = normalizeUsDestination(destination);
  const expectedDestinationHash = hashDestination(normDest);

  if (!Number.isInteger(quoteRevision) || quoteRevision < 1) {
    fail('INVALID_QUOTE_REVISION', 'quoteRevision must be an integer >= 1.', 400);
  }
  if (!Array.isArray(requestItems) || requestItems.length === 0) {
    fail('EMPTY_REQUEST_ITEMS', 'At least one requested item is required per routable slice.', 400);
  }
  if (!providerQuote || typeof providerQuote !== 'object') {
    fail('MISSING_PROVIDER_QUOTE', `Partner "${partnerRecord.partnerId}" did not return a quote object.`, 422);
  }

  if (
    providerQuote.partnerId !== partnerRecord.partnerId ||
    String(providerQuote.shopDomain || '').trim().toLowerCase() !== partnerRecord.shopDomain.toLowerCase()
  ) {
    fail(
      'PROVIDER_QUOTE_MERCHANT_MISMATCH',
      `Provider quote merchant identity does not match partner "${partnerRecord.partnerId}".`,
      422
    );
  }

  const rawCartId = typeof providerQuote.providerCartId === 'string' ? providerQuote.providerCartId.trim() : '';
  if (!rawCartId || rawCartId.length > 256 || /[?&]key=/i.test(rawCartId)) {
    fail('MISSING_OR_INVALID_PROVIDER_CART_ID', `Partner "${partnerRecord.partnerId}" quote missing valid providerCartId.`, 422);
  }
  if (partnerRecord.integrationMode === 'shopify_storefront_direct_partner_v2' && !SHOPIFY_CART_ID_RE.test(rawCartId)) {
    fail('MISSING_OR_INVALID_PROVIDER_CART_ID', `Shopify partner "${partnerRecord.partnerId}" requires canonical gid://shopify/Cart/<id>.`, 422);
  }
  const providerCartIdSha256 = sha256Hex(rawCartId);

  const allowedHosts = [partnerRecord.shopDomain, ...(Array.isArray(partnerRecord.allowedHosts) ? partnerRecord.allowedHosts : [])];
  const safeStoreUrl = sanitizeCustomerUrl(providerQuote.onlineStoreUrl || `https://${partnerRecord.shopDomain}`, {
    allowedHosts,
    checkout: true
  });
  if (!safeStoreUrl) {
    fail('UNSAFE_MERCHANT_URL', `Partner "${partnerRecord.partnerId}" returned unsafe onlineStoreUrl.`, 422);
  }

  if (providerQuote.currency !== CURRENCY_USD) {
    fail('UNSUPPORTED_PROVIDER_CURRENCY', `Partner "${partnerRecord.partnerId}" quote currency must be USD.`, 422);
  }
  if (providerQuote.linesHasNextPage !== false || providerQuote.deliveryGroupsHasNextPage !== false) {
    fail('PAGINATED_PROVIDER_QUOTE_INCOMPLETE', `Partner "${partnerRecord.partnerId}" returned truncated or unverified quote pagination.`, 422);
  }
  if (typeof providerQuote.destinationHash !== 'string' || providerQuote.destinationHash !== expectedDestinationHash) {
    fail('QUOTE_DESTINATION_MISMATCH', `Partner "${partnerRecord.partnerId}" returned missing or mismatched destinationHash.`, 422);
  }
  validateDeliveryAddressMatch(providerQuote.deliveryAddress, normDest, partnerRecord.partnerId);

  const reqByCartItemId = new Map();
  const reqVariantIds = new Set();
  for (const reqItem of requestItems) {
    assertValidQuantity(reqItem.quantity);
    assertIntegerCents(reqItem.unitCents, 'INVALID_REQUEST_UNIT_CENTS', 'Item unitCents required.');
    const cid = assertNonEmptyString(reqItem.cartItemId, 'INVALID_CART_ITEM_ID', 'cartItemId required.', 128);
    const vid = assertNonEmptyString(reqItem.variantId, 'INVALID_VARIANT_ID', 'variantId required.', 128);
    if (reqByCartItemId.has(cid) || reqVariantIds.has(vid)) {
      fail('DUPLICATE_REQUEST_VARIANT', `Duplicate cartItemId or variantId in request for partner "${partnerRecord.partnerId}".`, 400);
    }
    reqByCartItemId.set(cid, reqItem);
    reqVariantIds.add(vid);
  }

  if (!Array.isArray(providerQuote.quotedItems)) {
    fail('PROVIDER_QUOTE_LINE_MULTISET_MISMATCH', `Partner "${partnerRecord.partnerId}" quotedItems must be an array.`, 422);
  }

  const rawUnavailable = providerQuote.unavailableIds === undefined ? [] : providerQuote.unavailableIds;
  if (!Array.isArray(rawUnavailable)) {
    fail('PROVIDER_QUOTE_LINE_MULTISET_MISMATCH', `Partner "${partnerRecord.partnerId}" unavailableIds must be an array.`, 422);
  }
  const unavailableSet = new Set();
  for (const uid of rawUnavailable) {
    if (typeof uid !== 'string' || (!reqByCartItemId.has(uid) && !reqVariantIds.has(uid))) {
      fail('PROVIDER_QUOTE_LINE_MULTISET_MISMATCH', `Partner "${partnerRecord.partnerId}" unavailableIds contains unknown id "${String(uid)}".`, 422);
    }
    unavailableSet.add(uid);
  }

  const quotedByCartItem = new Map();
  const seenQuotedVariants = new Set();
  for (const line of providerQuote.quotedItems) {
    if (!line || typeof line !== 'object') {
      fail('PROVIDER_QUOTE_LINE_MULTISET_MISMATCH', `Malformed quoted line returned by "${partnerRecord.partnerId}".`, 422);
    }
    const lineCid = typeof line.cartItemId === 'string' ? line.cartItemId : '';
    const lineVid = typeof line.variantId === 'string' ? line.variantId : '';
    if (!lineCid || !reqByCartItemId.has(lineCid)) {
      fail('PROVIDER_QUOTE_LINE_MULTISET_MISMATCH', `Partner "${partnerRecord.partnerId}" returned extra or unrequested line "${lineCid || lineVid}".`, 422);
    }
    if (quotedByCartItem.has(lineCid) || (lineVid && seenQuotedVariants.has(lineVid))) {
      fail('PROVIDER_QUOTE_LINE_MULTISET_MISMATCH', `Partner "${partnerRecord.partnerId}" returned duplicate line for "${lineCid}".`, 422);
    }
    quotedByCartItem.set(lineCid, line);
    if (lineVid) {
      seenQuotedVariants.add(lineVid);
    }
  }

  const survivingItems = [];
  const unresolvedItems = [];

  for (const reqItem of requestItems) {
    const qty = reqItem.quantity;
    const reqUnitCents = reqItem.unitCents;
    const quotedLine = quotedByCartItem.get(reqItem.cartItemId) || null;
    const explicitlyUnavailable = unavailableSet.has(reqItem.cartItemId) || unavailableSet.has(reqItem.variantId);

    if (!quotedLine && !explicitlyUnavailable) {
      fail('MISSING_QUOTED_VARIANT', `Partner "${partnerRecord.partnerId}" quote omitted requested item "${reqItem.cartItemId}".`, 422);
    }

    if (quotedLine) {
      validateQuotedItemIdentityAndCurrency(reqItem, quotedLine, partnerRecord.partnerId);
      assertProviderAvailabilityFields(quotedLine, partnerRecord.partnerId);
      if (
        explicitlyUnavailable &&
        quotedLine.availableForSale === true &&
        quotedLine.currentlyNotInStock === false &&
        quotedLine.quantityAvailable >= qty
      ) {
        fail('PROVIDER_QUOTE_LINE_MULTISET_MISMATCH', `Conflicting availability state for item "${reqItem.cartItemId}".`, 422);
      }
    }

    if (explicitlyUnavailable || isQuotedItemUnavailable(reqItem, quotedLine, unavailableSet)) {
      unresolvedItems.push(
        deepFreeze({
          cartItemId: reqItem.cartItemId,
          partnerId: partnerRecord.partnerId,
          productId: reqItem.productId,
          variantId: reqItem.variantId,
          reasonCode: 'OUT_OF_STOCK_AT_MERCHANT',
          retainedInCart: true,
          replacementCriteria: buildReplacementSearchCriteria(reqItem)
        })
      );
      continue;
    }

    if (!Number.isInteger(quotedLine.quantity) || quotedLine.quantity !== qty) {
      fail('PROVIDER_QUANTITY_MISMATCH', `Partner "${partnerRecord.partnerId}" changed quantity for "${reqItem.cartItemId}".`, 422);
    }
    assertSelectedOptionMatches(quotedLine.selectedOptions, SIZE_OPTION_NAMES, reqItem.size, partnerRecord.partnerId, 'size');
    assertSelectedOptionMatches(quotedLine.selectedOptions, COLOR_OPTION_NAMES, reqItem.color, partnerRecord.partnerId, 'color');

    const authoritativeUnitCents = assertIntegerCents(
      quotedLine.unitCents,
      'INVALID_QUOTED_UNIT_CENTS',
      `Partner "${partnerRecord.partnerId}" returned invalid unitCents.`
    );
    const lineSubtotalCents = authoritativeUnitCents * qty;
    survivingItems.push(
      deepFreeze({
        cartItemId: reqItem.cartItemId,
        productId: reqItem.productId,
        variantId: reqItem.variantId,
        quantity: qty,
        unitCents: authoritativeUnitCents,
        previousUnitCents: reqUnitCents,
        priceChanged: authoritativeUnitCents !== reqUnitCents,
        lineSubtotalCents,
        size: reqItem.size || null,
        color: reqItem.color || null,
        description: String(reqItem.description || '')
      })
    );
  }

  const legId = deterministicUuid('checkout-leg', canonicalAttemptId, partnerRecord.partnerId);
  const { policyMode: refundPolicyMode, provenance: refundPolicyModeProvenance } = resolveRefundPolicyOwnership(
    partnerRecord.refundPolicy,
    { partnerId: partnerRecord.partnerId }
  );
  const sharedProviderRefundIdempotencyVerified = Boolean(partnerRecord.refundPolicy?.sharedProviderIdempotencyVerified === true);
  const shippingProfileId = providerQuote.shippingProfileId
    ? assertNonEmptyString(providerQuote.shippingProfileId, 'INVALID_DELIVERY_GROUP_ID', 'shippingProfileId invalid.', 128)
    : (partnerRecord.shippingProfileId
        ? assertNonEmptyString(partnerRecord.shippingProfileId, 'INVALID_DELIVERY_GROUP_ID', 'shippingProfileId invalid.', 128)
        : null);
  if (providerQuote.shippingProfileId && partnerRecord.shippingProfileId && providerQuote.shippingProfileId !== partnerRecord.shippingProfileId) {
    fail(
      'SHIPPING_PROFILE_DRIFT_REQUIRES_REQUOTE',
      `Provider quote shippingProfileId "${providerQuote.shippingProfileId}" does not match partner configuration "${partnerRecord.shippingProfileId}".`,
      422
    );
  }

  if (survivingItems.length === 0) {
    return deepFreeze({
      legQuote: {
        legId,
        attemptId: canonicalAttemptId,
        partnerId: partnerRecord.partnerId,
        shopDomain: partnerRecord.shopDomain,
        merchantOfRecord: partnerRecord.merchantOfRecord || partnerRecord.shopDomain,
        morModel: ALLOWED_MOR_MODEL,
        currency: CURRENCY_USD,
        quoteRevision,
        providerCartIdSha256,
        destinationHash: expectedDestinationHash,
        shippingProfileId: null,
        shippingEconomics: null,
        refundPolicyMode,
        refundPolicyModeProvenance,
        sharedProviderRefundIdempotencyVerified,
        completionMode: 'MATCHLATCH_ONE_STOP_INTERNAL_ORCHESTRATION',
        externalHandoffCompletion: false,
        legStatus: 'BLOCKED_UNAVAILABLE',
        items: [],
        deliveryGroups: [],
        selectedDeliveryHandle: null,
        selectedDeliveryTitle: null,
        selectedDeliveryPriceCents: null,
        subtotalCents: 0,
        shippingCents: 0,
        taxCents: null,
        finalLegTotalCents: null,
        returnWindowDays: partnerRecord.refundPolicy?.returnWindowDays ?? partnerRecord.returnWindowDays ?? null,
        supportContact: partnerRecord.supportContact || null,
        quotedAtMs: nowMs
      },
      unresolvedItems
    });
  }

  const rawGroups = Array.isArray(providerQuote.deliveryGroups) ? providerQuote.deliveryGroups : [];
  if (rawGroups.length !== 1) {
    fail(
      'MULTI_OR_EMPTY_DELIVERY_GROUPS_UNSUPPORTED',
      `Partner "${partnerRecord.partnerId}" must provide exactly 1 delivery group per leg (received ${rawGroups.length}).`,
      422
    );
  }

  const rawGroup = rawGroups[0];
  if (rawGroup.ratesComplete !== true) {
    fail('INCOMPLETE_DELIVERY_RATES', `Partner "${partnerRecord.partnerId}" reported incomplete shipping rates.`, 422);
  }
  validateDeliveryAddressMatch(rawGroup.deliveryAddress, normDest, partnerRecord.partnerId);

  const rawOptions = Array.isArray(rawGroup.options) ? rawGroup.options : [];
  const rawOptionByHandle = new Map();
  const seenOptionHandles = new Set();
  const options = rawOptions.map(opt => {
    const handle = assertNonEmptyString(opt?.handle, 'INVALID_DELIVERY_HANDLE', 'Delivery option missing handle.', 128);
    if (seenOptionHandles.has(handle)) {
      fail('DUPLICATE_DELIVERY_HANDLE', `Duplicate shipping option handle "${handle}" for partner "${partnerRecord.partnerId}".`, 422);
    }
    seenOptionHandles.add(handle);
    if (opt?.available === false || opt?.rateState === 'UNAVAILABLE' || opt?.rateState === 'UNPRICED') {
      fail('UNAVAILABLE_DELIVERY_RATE_REJECTED', `Shipping option "${handle}" for partner "${partnerRecord.partnerId}" is unavailable or unpriced.`, 422);
    }
    if (opt?.surchargeCents !== undefined && opt?.surchargeCents !== 0) {
      fail('UNCONSENTED_SHIPPING_SURCHARGE_FORBIDDEN', `Shipping option "${handle}" carries unconsented customer surcharge.`, 422);
    }
    if (opt?.currency !== CURRENCY_USD) {
      fail('UNSUPPORTED_DELIVERY_CURRENCY', `Shipping option "${handle}" for partner "${partnerRecord.partnerId}" must carry USD currency.`, 422);
    }
    const title = assertNonEmptyString(opt?.title || handle, 'INVALID_DELIVERY_TITLE', 'Delivery option missing title.', 128);
    const priceCents = assertIntegerCents(opt?.priceCents, 'INVALID_DELIVERY_PRICE_CENTS', 'Delivery option priceCents must be >= 0 integer.');
    if (priceCents === 0 && opt?.freeRateVerified !== true) {
      fail(
        'UNVERIFIED_ZERO_DELIVERY_RATE_REJECTED',
        `Shipping option "${handle}" for partner "${partnerRecord.partnerId}" reported 0 cents without freeRateVerified=true; unverified zero rates cannot be treated as free shipping.`,
        422
      );
    }
    rawOptionByHandle.set(handle, opt);
    return deepFreeze({
      handle,
      title,
      priceCents,
      currency: opt.currency
    });
  });

  if (options.length === 0) {
    fail('NO_DELIVERY_OPTIONS_AVAILABLE', `Partner "${partnerRecord.partnerId}" returned zero US shipping options.`, 422);
  }

  const chosenHandle = selectedDeliveryHandle || rawGroup.selectedHandle || options[0].handle;
  const chosenOption = options.find(o => o.handle === chosenHandle);
  if (!chosenOption) {
    fail('UNKNOWN_DELIVERY_OPTION', `Delivery handle "${chosenHandle}" is not offered by partner "${partnerRecord.partnerId}".`, 400);
  }
  const chosenRawOpt = rawOptionByHandle.get(chosenOption.handle) || null;

  const subtotalCents = survivingItems.reduce((sum, item) => sum + item.lineSubtotalCents, 0);
  const shippingCents = chosenOption.priceCents;
  const shippingEconomics = evaluateLegShippingEconomics({
    customerShippingCents: shippingCents,
    supplierShipping: chosenRawOpt?.supplierShipping ?? providerQuote.supplierShipping ?? null
  });

  let taxCents = null;
  if (providerQuote.taxCents !== null && providerQuote.taxCents !== undefined) {
    if (providerQuote.taxAuthoritative !== true || !AUTHORITATIVE_TAX_SOURCES.includes(providerQuote.taxSource)) {
      fail(
        'NON_AUTHORITATIVE_TAX_REJECTED',
        'Numeric tax requires explicit taxAuthoritative=true and an allowlisted authoritative taxSource.',
        422
      );
    }
    taxCents = assertIntegerCents(providerQuote.taxCents, 'INVALID_TAX_CENTS', 'Authoritative taxCents must be an integer >= 0.');
  } else if (providerQuote.taxAuthoritative === true) {
    fail('INVALID_TAX_CENTS', 'taxAuthoritative=true cannot omit numeric taxCents.', 422);
  }

  const finalLegTotalCents = taxCents === null ? null : subtotalCents + shippingCents + taxCents;
  const windowAnchor = partnerRecord.refundPolicy?.windowAnchor ?? 'CAPTURED_AT';
  if (!SUPPORTED_REFUND_WINDOW_ANCHORS.includes(windowAnchor)) {
    fail(
      'UNSUPPORTED_REFUND_WINDOW_ANCHOR',
      `Partner "${partnerRecord.partnerId}" specifies unsupported refundPolicy.windowAnchor "${windowAnchor}"; only "CAPTURED_AT" is supported.`,
      422,
      { partnerId: partnerRecord.partnerId, windowAnchor }
    );
  }

  return deepFreeze({
    legQuote: {
      legId,
      attemptId: canonicalAttemptId,
      partnerId: partnerRecord.partnerId,
      shopDomain: partnerRecord.shopDomain,
      merchantOfRecord: partnerRecord.merchantOfRecord || partnerRecord.shopDomain,
      morModel: ALLOWED_MOR_MODEL,
      currency: CURRENCY_USD,
      quoteRevision,
      providerCartIdSha256,
      destinationHash: expectedDestinationHash,
      shippingProfileId,
      shippingEconomics,
      refundPolicyMode,
      refundPolicyModeProvenance,
      sharedProviderRefundIdempotencyVerified,
      completionMode: 'MATCHLATCH_ONE_STOP_INTERNAL_ORCHESTRATION',
      externalHandoffCompletion: false,
      legStatus: 'QUOTE_READY',
      items: survivingItems,
      deliveryGroups: [
        {
          id: assertNonEmptyString(rawGroup.id || 'dg_default', 'INVALID_DELIVERY_GROUP_ID', 'deliveryGroup.id required.', 128),
          selectedHandle: chosenOption.handle,
          options
        }
      ],
      selectedDeliveryHandle: chosenOption.handle,
      selectedDeliveryTitle: chosenOption.title,
      selectedDeliveryPriceCents: chosenOption.priceCents,
      subtotalCents,
      shippingCents,
      taxCents,
      finalLegTotalCents,
      shippingRefundable: partnerRecord.refundPolicy ? Boolean(partnerRecord.refundPolicy.refundableShipping) : true,
      allowPartialRefund: partnerRecord.refundPolicy ? Boolean(partnerRecord.refundPolicy.allowPartialRefund) : true,
      allowCancelVoid: partnerRecord.refundPolicy ? Boolean(partnerRecord.refundPolicy.allowCancelVoid) : true,
      refundWindowAnchor: 'CAPTURED_AT',
      returnWindowDays: partnerRecord.refundPolicy?.returnWindowDays ?? partnerRecord.returnWindowDays ?? null,
      supportContact: partnerRecord.supportContact || null,
      quotedAtMs: nowMs
    },
    unresolvedItems
  });
}

export function buildQuoteSnapshot({
  attemptId,
  basketFingerprint,
  quoteRevision,
  legQuotes,
  unresolvedItems = [],
  destinationHash,
  nowMs,
  ttlMs = DEFAULT_QUOTE_TTL_MS
}) {
  const canonicalAttemptId = assertCanonicalUuid(attemptId, 'INVALID_ATTEMPT_UUID', 'attemptId must be canonical UUID.');
  if (!Number.isInteger(quoteRevision) || quoteRevision < 1) {
    fail('INVALID_QUOTE_REVISION', 'quoteRevision must be an integer >= 1.', 400);
  }
  const activeLegs = legQuotes.filter(l => l.legStatus === 'QUOTE_READY');
  const blockedLegs = legQuotes.filter(l => l.legStatus === 'BLOCKED_UNAVAILABLE');
  const partialFulfillmentRequired = unresolvedItems.length > 0 || blockedLegs.length > 0;
  const taxUnknown = activeLegs.some(l => l.taxCents === null || l.taxCents === undefined);

  const merchandiseSubtotalCents = activeLegs.reduce((s, l) => s + l.subtotalCents, 0);
  const shippingTotalCents = activeLegs.reduce((s, l) => s + l.shippingCents, 0);
  const taxTotalCents = taxUnknown ? null : activeLegs.reduce((s, l) => s + l.taxCents, 0);
  const finalTotalCents = taxUnknown ? null : merchandiseSubtotalCents + shippingTotalCents + taxTotalCents;

  const expiresAtMs = nowMs + ttlMs;
  const payloadForHash = {
    attemptId: canonicalAttemptId,
    basketFingerprint,
    quoteRevision,
    destinationHash,
    partialFulfillmentRequired,
    unresolvedItemIds: unresolvedItems.map(u => `${u.cartItemId}:${u.reasonCode}`).sort(),
    activeLegs: activeLegs.map(l => ({
      legId: l.legId,
      partnerId: l.partnerId,
      selectedDeliveryHandle: l.selectedDeliveryHandle,
      shippingProfileId: l.shippingProfileId || null,
      refundPolicyMode: l.refundPolicyMode ?? 'UNKNOWN',
      refundPolicyModeProvenance: l.refundPolicyModeProvenance ?? 'UNVERIFIED_DEFAULT',
      sharedProviderRefundIdempotencyVerified: Boolean(l.sharedProviderRefundIdempotencyVerified),
      subtotalCents: l.subtotalCents,
      shippingCents: l.shippingCents,
      taxCents: l.taxCents,
      finalLegTotalCents: l.finalLegTotalCents,
      items: l.items.map(i => [i.cartItemId, i.variantId, i.quantity, i.unitCents])
    })),
    merchandiseSubtotalCents,
    shippingTotalCents,
    taxTotalCents,
    finalTotalCents,
    expiresAtMs
  };
  const quoteSnapshotSha256 = sha256Hex(JSON.stringify(payloadForHash));

  return deepFreeze({
    attemptId: canonicalAttemptId,
    basketFingerprint,
    quoteRevision,
    destinationHash,
    partialFulfillmentRequired,
    activeLegs,
    blockedLegs,
    unresolvedItems,
    merchandiseSubtotalCents,
    shippingTotalCents,
    taxTotalCents,
    finalTotalCents,
    createdAtMs: nowMs,
    expiresAtMs,
    expiresAtIso: new Date(expiresAtMs).toISOString(),
    quoteSnapshotSha256
  });
}

export function createImmutableConsentSnapshot({
  attempt,
  quoteSnapshot,
  actorUserId,
  requestedLegIds,
  expectedFinalTotalCents,
  disclosureVersion = 'v1',
  partialFulfillmentAgreed = false,
  retainedCartItemIds = [],
  nowMs
}) {
  const canonicalAttemptId = assertCanonicalUuid(attempt?.attemptId, 'INVALID_ATTEMPT_UUID', 'Attempt ID must be canonical UUID.');
  const canonicalUserId = assertCanonicalUuid(actorUserId, 'INVALID_USER_UUID', 'actorUserId must be a canonical UUID.');
  if (!attempt || attempt.userId === null || attempt.userId !== canonicalUserId) {
    fail('CROSS_USER_CONSENT_DENIED', 'Authenticated buyer does not own this checkout attempt.', 403);
  }
  if (!quoteSnapshot || quoteSnapshot.attemptId !== canonicalAttemptId || quoteSnapshot.quoteRevision !== attempt.quoteRevision) {
    fail('STALE_OR_MISSING_QUOTE_SNAPSHOT', 'Active quote snapshot does not match current attempt quoteRevision.', 409);
  }
  if (!Number.isInteger(nowMs) || nowMs > quoteSnapshot.expiresAtMs) {
    fail('QUOTE_EXPIRED', 'Quote expired before explicit buyer consent; requote is required.', 409, {
      expiresAtMs: quoteSnapshot.expiresAtMs,
      nowMs
    });
  }
  if (quoteSnapshot.activeLegs.length === 0) {
    fail('NO_PURCHASABLE_LEGS', 'Basket has zero purchasable merchant legs.', 409);
  }
  if (quoteSnapshot.taxTotalCents === null || quoteSnapshot.finalTotalCents === null) {
    fail('CONSENT_REQUIRES_AUTHORITATIVE_TAX', 'Cannot consent to a checkout total while tax is unknown/null.', 409);
  }
  if (!Array.isArray(requestedLegIds) || requestedLegIds.length === 0) {
    fail('EMPTY_CONSENTED_LEGS', 'At least one quote legId must be explicitly consented.', 400);
  }

  const normalizedReqLegIds = [...new Set(requestedLegIds.map(id => assertCanonicalUuid(id, 'INVALID_LEG_UUID', 'Every consented legId must be a canonical UUID.')))].sort();
  if (normalizedReqLegIds.length !== requestedLegIds.length) {
    fail('DUPLICATE_CONSENTED_LEG', 'Duplicate legId supplied in consent request.', 400);
  }

  const activeById = new Map(quoteSnapshot.activeLegs.map(l => [l.legId, l]));
  for (const legId of normalizedReqLegIds) {
    if (!activeById.has(legId)) {
      fail('CROSS_ATTEMPT_OR_UNKNOWN_LEG', `Requested leg "${legId}" does not belong to current attempt/quoteRevision.`, 403, { legId });
    }
  }
  if (normalizedReqLegIds.length !== activeById.size) {
    fail('PARTIAL_LEG_DROP_REQUIRES_REQUOTE', 'Consent leg selection must match all active legs in the current quoteRevision.', 409);
  }

  if (quoteSnapshot.partialFulfillmentRequired) {
    if (partialFulfillmentAgreed !== true) {
      fail('EXPLICIT_PARTIAL_CONSENT_REQUIRED', 'Unresolved/deferred items remain in cart; explicit partial fulfillment agreement is required.', 409);
    }
    const expectedRetained = new Set((quoteSnapshot.unresolvedItems || []).map(u => u.cartItemId));
    const providedRetained = new Set(Array.isArray(retainedCartItemIds) ? retainedCartItemIds : []);
    for (const missing of expectedRetained) {
      if (!providedRetained.has(missing)) {
        fail('RETAINED_CART_ACK_MISMATCH', `Partial fulfillment acknowledgment omitted retained cart item "${missing}".`, 409);
      }
    }
  }

  assertIntegerCents(expectedFinalTotalCents, 'INVALID_EXPECTED_TOTAL_CENTS', 'expectedFinalTotalCents must be an integer >= 0.');
  if (expectedFinalTotalCents !== quoteSnapshot.finalTotalCents) {
    fail('CONSENT_TOTAL_MISMATCH', 'Client expectedFinalTotalCents does not match authoritative server quote finalTotalCents.', 409, {
      expectedFinalTotalCents,
      serverFinalTotalCents: quoteSnapshot.finalTotalCents
    });
  }

  const consentKind = quoteSnapshot.partialFulfillmentRequired
    ? 'EXPLICIT_PARTIAL_FULFILLMENT_COMMIT'
    : 'FULL_BASKET_COMMIT';
  const consentId = deterministicUuid('checkout-consent', canonicalAttemptId, quoteSnapshot.quoteRevision, canonicalUserId);
  const disclosure = assertNonEmptyString(disclosureVersion, 'INVALID_DISCLOSURE_VERSION', 'disclosureVersion required.', 64);

  const consentedLegs = normalizedReqLegIds.map(id => {
    const leg = activeById.get(id);
    return deepFreeze({
      legId: leg.legId,
      partnerId: leg.partnerId,
      quoteRevision: quoteSnapshot.quoteRevision,
      subtotalCents: leg.subtotalCents,
      shippingCents: leg.shippingCents,
      taxCents: leg.taxCents,
      finalLegTotalCents: leg.finalLegTotalCents
    });
  });

  const consentPayloadSha256 = sha256Hex(JSON.stringify({
    consentId,
    attemptId: canonicalAttemptId,
    userId: canonicalUserId,
    quoteRevision: quoteSnapshot.quoteRevision,
    quoteSnapshotSha256: quoteSnapshot.quoteSnapshotSha256,
    consentKind,
    disclosureVersion: disclosure,
    consentedLegs,
    consentedFinalTotalCents: quoteSnapshot.finalTotalCents,
    retainedCartItemIds: [...new Set(retainedCartItemIds || [])].sort(),
    consentedAtMs: nowMs
  }));

  return deepFreeze({
    consentId,
    attemptId: canonicalAttemptId,
    userId: canonicalUserId,
    quoteRevision: quoteSnapshot.quoteRevision,
    quoteSnapshotSha256: quoteSnapshot.quoteSnapshotSha256,
    consentKind,
    disclosureVersion: disclosure,
    consentedLegIds: normalizedReqLegIds,
    consentedLegs,
    consentedFinalTotalCents: quoteSnapshot.finalTotalCents,
    retainedCartItemIds: [...new Set(retainedCartItemIds || [])].sort(),
    consentedAtMs: nowMs,
    consentPayloadSha256
  });
}
