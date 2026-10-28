/* MATCHLATCH V1.2 — Server-Side StyleProfile Task Context Compiler & Deterministic Hard-Constraint Engine
 * Implements:
 * - Bounded task-specific compilation from canonical 120-parameter StyleProfile (P001-P120)
 * - Strict separation of Hard Constraints vs Soft Preferences vs Prompt-Delimited Custom Text
 * - Deterministic pre/post candidate filtering:
 *   * Budget caps (P085 single-item ceiling, P086 per-category budgets, P087 assembled outfit budget cap)
 *   * Color exclusions (P016, P118 color:*)
 *   * Category exclusions (P118 category:*)
 *   * Strict material exclusions (P064, P118 material:*) — products with missing/unverified composition FAIL CLOSED when a material exclusion is active
 *   * Brand & retailer exclusions (P082, P084, P118 brand:*, retailer:*)
 *   * Shipping market & stock constraints (P091, P094)
 *   * Size/system matching (P052-P058) without cross-chart conversion and fail-closed sizeSystem enforcement
 * - Grounded explainability ("Why this matches your style") citing only real preference IDs and honest product provenance
 * - Zero raw image or unauthorized merchant asset transmission to external models (aiProcessingAuthorized: false)
 */

const SAFE_TEXT_MAX = 200;
const KNOWN_CATEGORY_SLOTS = new Set(["hat", "scarf", "jacket", "shirt", "watch", "belt", "pants", "socks", "shoes", "dress"]);

function sanitizeUntrustedText(value, maxLen = SAFE_TEXT_MAX) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/```/g, "")
    .trim()
    .slice(0, maxLen);
}

function toLowerArray(val, maxItems = 20) {
  const raw = Array.isArray(val)
    ? val
    : typeof val === "string" && val.trim()
      ? val.split(/[,;\n]+/)
      : [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const clean = sanitizeUntrustedText(item, 64).toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function resolveOpenAICredential(env = process.env, { allowFallback = false } = {}) {
  if (env.MATCHLATCH_PREVIEW_OPENAI_API_KEY && String(env.MATCHLATCH_PREVIEW_OPENAI_API_KEY).trim()) {
    return {
      configured: true,
      key: String(env.MATCHLATCH_PREVIEW_OPENAI_API_KEY).trim(),
      source: "MATCHLATCH_PREVIEW_OPENAI_API_KEY"
    };
  }
  if ((allowFallback || env.MATCHLATCH_ALLOW_OPENAI_KEY_FALLBACK === "true") && env.OPENAI_API_KEY && String(env.OPENAI_API_KEY).trim()) {
    return {
      configured: true,
      key: String(env.OPENAI_API_KEY).trim(),
      source: "OPENAI_API_KEY"
    };
  }
  return {
    configured: false,
    key: null,
    source: null
  };
}

export function compileStyleTaskContext(styleProfileOrLegacy = {}, options = {}) {
  const isCanonical = Boolean(
    styleProfileOrLegacy &&
    typeof styleProfileOrLegacy === "object" &&
    styleProfileOrLegacy.preferences &&
    typeof styleProfileOrLegacy.preferences === "object"
  );
  const prefs = isCanonical ? styleProfileOrLegacy.preferences : {};
  const legacy = isCanonical ? {} : (styleProfileOrLegacy || {});

  const getAnswered = id => {
    const rec = prefs[id];
    if (!rec || rec.state !== "answered") return undefined;
    // Never include unaccepted proposed_inferred values in active styling context
    if (!["explicit","onboarding","accepted_inferred"].includes(rec.provenance)) return undefined;
    return rec.value;
  };

  // Parse canonical P118 prefixed and unprefixed exclusions
  const p118List = toLowerArray(getAnswered("P118"), 30);
  const p118ByPrefix = { color: [], material: [], brand: [], retailer: [], category: [], general: [] };
  for (const item of p118List) {
    const m = /^(color|material|brand|retailer|category):(.+)$/i.exec(item);
    if (m) p118ByPrefix[m[1].toLowerCase()].push(m[2].trim().toLowerCase());
    else p118ByPrefix.general.push(item);
  }

  const excludedColors = [...new Set([
    ...toLowerArray(getAnswered("P016"), 15),
    ...p118ByPrefix.color,
    ...toLowerArray(legacy.excludedColors, 15)
  ])];

  const excludedMaterials = [...new Set([
    ...toLowerArray(getAnswered("P064"), 15),
    ...p118ByPrefix.material,
    ...toLowerArray(legacy.excludedMaterials, 15)
  ])];

  const excludedBrands = [...new Set([
    ...toLowerArray(getAnswered("P082"), 15),
    ...p118ByPrefix.brand,
    ...toLowerArray(legacy.excludedBrands, 15)
  ])];

  const excludedRetailers = [...new Set([
    ...toLowerArray(getAnswered("P084"), 15),
    ...p118ByPrefix.retailer,
    ...toLowerArray(legacy.excludedRetailers, 15)
  ])];

  const excludedCategories = [...new Set([
    ...p118ByPrefix.category,
    ...toLowerArray(legacy.excludedCategories, 15)
  ])];

  // Budgets: P085 single-item ceiling, P086 per-category budgets, P087 total outfit budget cap
  const rawOutfitBudget = getAnswered("P087") ?? legacy.outfitBudget ?? legacy.budget;
  const outfitBudget = typeof rawOutfitBudget === "number" && Number.isFinite(rawOutfitBudget)
    ? Math.max(1, Math.min(10000, rawOutfitBudget))
    : (rawOutfitBudget && typeof rawOutfitBudget === "object" && Number.isFinite(Number(rawOutfitBudget.max)))
      ? Math.max(1, Math.min(10000, Number(rawOutfitBudget.max)))
      : (Number.isFinite(Number(rawOutfitBudget)) && Number(rawOutfitBudget) > 0)
        ? Math.max(1, Math.min(10000, Number(rawOutfitBudget)))
        : null;

  const rawItemCeiling = getAnswered("P085") ?? legacy.itemCeiling;
  const itemCeiling = typeof rawItemCeiling === "number" && Number.isFinite(rawItemCeiling) && rawItemCeiling > 0
    ? Math.max(1, Math.min(10000, rawItemCeiling))
    : (rawItemCeiling && typeof rawItemCeiling === "object" && Number.isFinite(Number(rawItemCeiling.max)) && Number(rawItemCeiling.max) > 0)
      ? Math.max(1, Math.min(10000, Number(rawItemCeiling.max)))
      : (Number.isFinite(Number(rawItemCeiling)) && Number(rawItemCeiling) > 0)
        ? Math.max(1, Math.min(10000, Number(rawItemCeiling)))
        : null;

  const rawCatBudgets = getAnswered("P086") ?? legacy.categoryBudgets;
  const categoryBudgets = {};
  if (rawCatBudgets && typeof rawCatBudgets === "object" && !Array.isArray(rawCatBudgets)) {
    for (const [slotKey, val] of Object.entries(rawCatBudgets)) {
      if (slotKey === "min" || slotKey === "max") continue;
      const cleanSlot = sanitizeUntrustedText(slotKey, 30).toLowerCase();
      const cap = Number(val);
      if (cleanSlot && Number.isFinite(cap) && cap > 0) {
        categoryBudgets[cleanSlot] = Math.max(1, Math.min(10000, cap));
      }
    }
  }

  // Canonical sizes per slot (P052-P058 exclusively; never cross-converted across systems)
  const extractSize = (paramId, legacySizeField, legacySystemField) => {
    const v = (paramId ? getAnswered(paramId) : undefined) ?? (legacySizeField ? legacy[legacySizeField] : undefined);
    if (!v) return null;
    if (typeof v === "object") {
      return {
        system: sanitizeUntrustedText(v.system || (legacySystemField ? legacy[legacySystemField] : "") || "", 40),
        size: sanitizeUntrustedText(v.size || "", 40)
      };
    }
    return {
      system: sanitizeUntrustedText((legacySystemField ? legacy[legacySystemField] : "") || "", 40),
      size: sanitizeUntrustedText(v, 40)
    };
  };

  const sizesBySlot = {
    shirt: extractSize("P052", "topSize", "topSystem"),
    jacket: extractSize("P055", "suitJacketSize", "suitJacketSystem"),
    pants: extractSize("P053", "bottomSize", "bottomSystem"),
    dress: extractSize("P054", "dressSize", "dressSystem"),
    shoes: extractSize("P056", "shoeSize", "shoeSystem"),
    hat: extractSize(null, "hatSize", "hatSystem"),
    belt: extractSize(null, "beltSize", "beltSystem")
  };
  const shoeWidth = sanitizeUntrustedText(getAnswered("P057") ?? legacy.shoeWidth ?? "", 40);
  const inseam = sanitizeUntrustedText(getAnswered("P058") ?? legacy.inseam ?? "", 40);

  // Shipping market (P091) and stock requirement (P094)
  const shippingMarket = sanitizeUntrustedText(getAnswered("P091") ?? legacy.shippingMarket ?? "", 20).toUpperCase();

  // Soft ranking & styling signals
  const archetypes = []; // No registry archetype parameter or inferred photo attribute.
  const vibeWords = []; // P003 is wanted categories, not vibe words.
  const priorities = toLowerArray(getAnswered("P117"), 3);
  const preferredColors = toLowerArray(getAnswered("P015"), 8);
  const preferredMaterials = toLowerArray(getAnswered("P063"), 8);
  const preferredBrands = toLowerArray(getAnswered("P081") ?? legacy.preferredBrands, 8);
  const preferredRetailers = toLowerArray(getAnswered("P083"), 8);
  const silhouette = toLowerArray(getAnswered("P009") ?? legacy.fit, 5).join(", ");
  const palette = toLowerArray(getAnswered("P015") ?? legacy.palette, 8).join(", ");
  const occasion = toLowerArray(getAnswered("P001") ?? legacy.occasion, 3).join(", ");
  const climate = toLowerArray(getAnswered("P095") ?? legacy.climate, 6).join(", ");

  // Delimited custom user notes (prompt-injection hardened: data-only block)
  const rawNotes = options.consentUserNotes===true ? legacy.notes || "" : "";
  const delimitedUserNotes = rawNotes
    ? {
        dataOnly: true,
        instructionalAuthority: "none",
        text: sanitizeUntrustedText(rawNotes, 200)
      }
    : null;

  const constraintIssues=[];
  for(const [id,raw] of [['P085',rawItemCeiling],['P087',rawOutfitBudget]]){
    if(raw!==undefined&&raw!==null&&(!raw||typeof raw!=='object'||raw.currency!=='USD'||raw.basis!==(id==='P085'?'item_merchandise':'outfit_merchandise')||!(raw.max>0)))constraintIssues.push('budget_currency_or_basis_unverified:'+id);
  }
  if(Object.keys(categoryBudgets).length&&!styleProfileOrLegacy.budgetCurrency)constraintIssues.push('category_budget_currency_unverified:P086');
  if(p118ByPrefix.general.length)constraintIssues.push('unclassified_exclusion_P118');
  if(getAnswered('P100')!==undefined)constraintIssues.push('unsupported_hard_parameter:P100');
  if(styleProfileOrLegacy.mergeConflicts?.length)constraintIssues.push('profile_merge_conflict');
  return {
    constraintIssues,
    schemaVersion: "1.2.0",
    profileVersion: isCanonical ? (Number(styleProfileOrLegacy.profileVersion) || 1) : 1,
    curationCacheVersion: isCanonical ? (Number(styleProfileOrLegacy.curationCacheVersion) || 1) : 1,
    aiImagePolicy: {
      onboardingPhotosAuthorizedForExternalAI: false,
      merchantCatalogImagesAuthorizedForExternalAI: false
    },
    hardConstraints: {
      outfitBudget,
      itemCeiling,
      categoryBudgets,
      excludedColors,
      excludedMaterials,
      excludedBrands,
      excludedRetailers,
      excludedCategories,
      wantedCategories:toLowerArray(getAnswered("P003"),10),
      sizesBySlot,
      shoeWidth: shoeWidth || null,
      inseam: inseam || null,
      shippingMarket,
      requireInStock: getAnswered("P094") !== false,
      requireUsShipping: shippingMarket === "US"
    },
    softPreferences: {
      archetypes,
      vibeWords,
      priorities,
      preferredColors,
      preferredMaterials,
      preferredBrands,
      preferredRetailers,
      silhouette,
      palette,
      occasion,
      climate
    },
    delimitedUserNotes
  };
}

export function checkCandidateAgainstHardConstraints(candidate, compiledContext, options = {}) {
  const hard = compiledContext?.hardConstraints || {};
  const reasons = [...(compiledContext?.constraintIssues||[])];

  if (!candidate || typeof candidate !== "object") {
    return { eligible: false, reasons: ["invalid_candidate"] };
  }

  // 1. Availability, currency & shipping market (P091, P094)
  if (hard.requireInStock !== false && candidate.available !== true) {
    reasons.push("unavailable");
  }
  if (candidate.currency !== "USD") {
    reasons.push("non_usd_currency");
  }
  const targetMarket=String(hard.shippingMarket||'').toUpperCase();
  if(targetMarket){
    const evidence=candidate.shippingEvidence;
    if(!evidence||evidence.kind!=='reviewed_merchant_shipping'||!evidence.evidenceRef||String(evidence.country||'').toUpperCase()!==targetMarket||!Number.isFinite(Date.parse(candidate.checkedAt)))reasons.push('shipping_market_evidence_missing:'+targetMarket);
    if(targetMarket==='US'&&candidate.shippingUsEligible===false)reasons.push('shipping_market_ineligible:US');
  }

  // 2. Price caps (single-item ceiling P085, per-category cap P086, and outfit budget P087)
  const price = Number(candidate.price ?? candidate.price_usd);
  if (!Number.isFinite(price) || price < 0) {
    reasons.push("invalid_price");
  } else {
    if (hard.itemCeiling !== null && hard.itemCeiling !== undefined && price > hard.itemCeiling) {
      reasons.push("exceeds_item_ceiling_P085");
    }
    const candSlot = String(candidate.slot || candidate.category || "").trim().toLowerCase();
    const slotCap = candSlot && hard.categoryBudgets && Number.isFinite(Number(hard.categoryBudgets[candSlot]))
      ? Number(hard.categoryBudgets[candSlot])
      : null;
    if (slotCap !== null && price > slotCap) {
      reasons.push("exceeds_category_budget_P086:" + candSlot);
    }
    if (hard.outfitBudget !== null && hard.outfitBudget !== undefined && price > hard.outfitBudget) {
      reasons.push("exceeds_outfit_budget_P087");
    }
  }

  if(hard.wantedCategories?.length&&!hard.wantedCategories.includes(String(candidate.slot||'')))reasons.push('wanted_category_unverified_or_mismatch:P003');
  // 3. Category exclusions (P118 category:*)
  if (Array.isArray(hard.excludedCategories) && hard.excludedCategories.length > 0) {
    const catSurface = [candidate.slot, candidate.category, candidate.productType].filter(Boolean).map(s => String(s).toLowerCase());
    for (const exclCat of hard.excludedCategories) {
      const cleanCat = String(exclCat || "").toLowerCase();
      if (cleanCat && catSurface.some(s => s === cleanCat || s.includes(cleanCat))) {
        reasons.push("excluded_category:" + cleanCat);
      }
    }
  }

  // 4. Color exclusions (P016 / P118 color:*)
  const colorSurface = String(candidate.color||'').toLowerCase();
  if(hard.excludedColors?.length&&!colorSurface)reasons.push('missing_color_evidence');
  if (Array.isArray(hard.excludedColors) && hard.excludedColors.length > 0) {
    for (const exclColor of hard.excludedColors) {
      if (exclColor && colorSurface.includes(exclColor.toLowerCase())) {
        reasons.push("excluded_color:" + exclColor);
      }
    }
  }

  // 5. Strict Material / Fabric Exclusions (P064 / P118 material:*)
  // Critical safety rule: When a user specifies a material exclusion (e.g. wool sensitivity),
  // products with missing or unverified material composition FAIL CLOSED!
  if (Array.isArray(hard.excludedMaterials) && hard.excludedMaterials.length > 0) {
    const rawMaterial = String(candidate.material || candidate.fabric || "").trim().toLowerCase();
    if (!rawMaterial || rawMaterial === "unknown" || rawMaterial === "unspecified") {
      reasons.push("missing_material_evidence_for_strict_exclusion_P064");
    } else {
      // Retained catalog has no attributable complete composition receipt contract.
      // A flag, vendor description or nonempty string cannot establish exclusion compliance.
      reasons.push('unverified_material_provenance_P064');
      const materialSurface = [rawMaterial, candidate.title, candidate.description].filter(Boolean).join(" ").toLowerCase();
      for (const exclMat of hard.excludedMaterials) {
        if (exclMat && materialSurface.includes(exclMat.toLowerCase())) {
          reasons.push("excluded_material:" + exclMat);
        }
      }
    }
  }

  // 6. Brand exclusions (P082 / P118 brand:*)
  const brandLower = String(candidate.brand || "").trim().toLowerCase();
  if(hard.excludedBrands?.length&&!brandLower)reasons.push('missing_brand_evidence');
  if (Array.isArray(hard.excludedBrands) && hard.excludedBrands.length > 0) {
    for (const exclBrand of hard.excludedBrands) {
      if (exclBrand && brandLower && brandLower.includes(exclBrand.toLowerCase())) {
        reasons.push("excluded_brand:" + exclBrand);
      }
    }
  }

  // 7. Retailer exclusions (P084 / P118 retailer:*)
  const merchantLower = String(candidate.merchantId || "").trim().toLowerCase();
  if(hard.excludedRetailers?.length&&!merchantLower)reasons.push('missing_merchant_identity');
  if (Array.isArray(hard.excludedRetailers) && hard.excludedRetailers.length > 0) {
    for (const exclRet of hard.excludedRetailers) {
      if (exclRet && merchantLower && merchantLower.includes(exclRet.toLowerCase())) {
        reasons.push("excluded_retailer:" + exclRet);
      }
    }
  }

  if(hard.shoeWidth||hard.inseam)reasons.push('width_or_inseam_evidence_unsupported');
  // 8. Exact size & fail-closed size-system gate (P052-P056)
  const enforceSlotSize = options.enforceSlotSize !== false;
  if (enforceSlotSize && candidate.slot) {
    const slotSizeSpec = hard.sizesBySlot?.[candidate.slot];
    if (slotSizeSpec?.size) {
      if(!slotSizeSpec.system)reasons.push("size_system_unknown:"+candidate.slot);
      const candSize = String(candidate.size || "").trim().toLowerCase();
      if (!candSize || candSize !== slotSizeSpec.size.toLowerCase()) {
        reasons.push("size_mismatch:" + slotSizeSpec.size);
      }
      if (slotSizeSpec.system) {
        const candSystem = String(candidate.sizeSystem || "").trim().toLowerCase();
        if (!candSystem || candSystem !== slotSizeSpec.system.toLowerCase()) {
          reasons.push("size_system_mismatch:" + slotSizeSpec.system);
        }
      }
    }
  }

  return {
    eligible: reasons.length === 0,
    reasons
  };
}

export function checkAssembledOutfitAgainstHardConstraints(products = [], compiledContext) {
  const hard = compiledContext?.hardConstraints || {};
  const list = Array.isArray(products) ? products : [];
  const invalid=list.flatMap(item=>checkCandidateAgainstHardConstraints(item,compiledContext).reasons);
  if(invalid.length)return {eligible:false,products:[],total:0,outfitBudget:hard.outfitBudget??null,trimmed:list.map(p=>({id:p.id,reason:'hard_constraint_failure'})),reasons:invalid};
  const outfitBudget = hard.outfitBudget;
  if (outfitBudget === null || outfitBudget === undefined || !Number.isFinite(Number(outfitBudget))) {
    const totalCents = list.reduce((sum, p) => sum + Math.round((Number(p?.price ?? p?.price_usd) || 0) * 100), 0);
    return { eligible: true, products: list, total: totalCents / 100, outfitBudget: null, trimmed: [] };
  }
  const budgetCents = Math.round(Number(outfitBudget) * 100);
  const kept = [];
  const trimmed = [];
  let runningCents = 0;
  for (const item of list) {
    const priceCents = Math.round((Number(item?.price ?? item?.price_usd) || 0) * 100);
    if (runningCents + priceCents <= budgetCents) {
      kept.push(item);
      runningCents += priceCents;
    } else {
      trimmed.push({ id: item?.id, reason: "exceeds_assembled_outfit_budget_P087" });
    }
  }
  return {
    eligible: trimmed.length === 0 && runningCents <= budgetCents,
    products: kept,
    total: runningCents / 100,
    outfitBudget: Number(outfitBudget),
    trimmed
  };
}

export function filterAndRankByStyleProfile(candidates = [], compiledContext, options = {}) {
  const soft = compiledContext?.softPreferences || {};
  const kept = [];
  const rejected = [];

  for (const item of candidates) {
    const check = checkCandidateAgainstHardConstraints(item, compiledContext, options);
    if (!check.eligible) {
      rejected.push({ id: item?.id, reasons: check.reasons });
      continue;
    }

    let styleScore = 0;
    const matchedSignals = [];
    const textBlob = [item.title, item.description, item.color, item.material, item.brand, item.fit].filter(Boolean).join(" ").toLowerCase();

    for (const color of (soft.preferredColors || [])) {
      if (color && textBlob.includes(color)) {
        styleScore += 3;
        matchedSignals.push({ parameterId: "P015", label: "Preferred color: " + color });
      }
    }
    for (const mat of (soft.preferredMaterials || [])) {
      if (mat && textBlob.includes(mat)) {
        styleScore += 3;
        matchedSignals.push({ parameterId: "P063", label: "Preferred material: " + mat });
      }
    }
    for (const brand of (soft.preferredBrands || [])) {
      if (brand && String(item.brand || "").toLowerCase().includes(brand)) {
        styleScore += 4;
        matchedSignals.push({ parameterId: "P081", label: "Preferred brand: " + brand });
      }
    }
    for (const arch of (soft.archetypes || [])) {
      if (arch && textBlob.includes(arch)) {
        styleScore += 2;
        matchedSignals.push({ parameterId: "P001", label: "Style archetype: " + arch });
      }
    }
    if (soft.silhouette && textBlob.includes(soft.silhouette.toLowerCase().split(" ")[0])) {
      styleScore += 2;
      matchedSignals.push({ parameterId: "P011", label: "Silhouette: " + soft.silhouette });
    }

    kept.push({
      ...item,
      _styleScore: styleScore,
      _matchedStyleSignals: matchedSignals
    });
  }

  kept.sort((a, b) => (b._styleScore - a._styleScore) || ((a.price || 0) - (b.price || 0)) || String(a.id || "").localeCompare(String(b.id || "")));

  return {
    items: kept,
    rejected
  };
}

export function buildGroundedExplainability(product, compiledContext) {
  const reasons = [];
  const hard = compiledContext?.hardConstraints || {};
  const price = Number(product?.price ?? product?.price_usd);

  if (Number.isFinite(price)) {
    if (hard.itemCeiling) {
      reasons.push("Within your $" + hard.itemCeiling + " single-item ceiling (P085)");
    }
    const slotCap = product?.slot && hard.categoryBudgets && Number.isFinite(Number(hard.categoryBudgets[product.slot]))
      ? Number(hard.categoryBudgets[product.slot])
      : null;
    if (slotCap !== null) {
      reasons.push("Within your $" + slotCap + " " + product.slot + " category budget (P086)");
    }
    if (hard.outfitBudget) {
      reasons.push("Fits within your $" + hard.outfitBudget + " outfit budget (P087)");
    }
  }
  if (Array.isArray(hard.excludedMaterials) && hard.excludedMaterials.length > 0 && product?.material) {
    const isVerified = product.materialVerified === true || product.compositionVerified === true;
    reasons.push(
      (isVerified ? "Verified material (" : "Listed material (") +
      product.material +
      ") respects your fabric exclusions (P064" +
      (isVerified ? ")" : "; retailer composition unverified)")
    );
  }
  if (Array.isArray(product?._matchedStyleSignals)) {
    for (const sig of product._matchedStyleSignals.slice(0, 3)) {
      reasons.push(sig.label + " (" + sig.parameterId + ")");
    }
  }
  if (!reasons.length) {
    reasons.push("Matches your selected category and price constraints");
  }
  return reasons;
}
