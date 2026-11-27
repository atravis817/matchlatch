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
const PROMPT_SERIALIZE_MAX_BYTES = 4000;
const STYLE_SUMMARY_MAX_BYTES = 1600;
const KNOWN_CATEGORY_SLOTS = new Set(["hat", "scarf", "jacket", "shirt", "watch", "belt", "pants", "socks", "shoes", "dress"]);

export const STYLE_PREFERENCE_CAPS = Object.freeze({
  onboardingQ3: 3,
  profileEstablished: 8,
  exploration: 4,
  progressiveInitialCount: 6
});

export const THIS_OR_THAT_SEMANTICS_VERSIONS = Object.freeze({
  LEGACY_V1_SOFT_AVOID: "v1_soft_avoid",
  V2_NO_POSITIVE_INFERENCE: "v2_no_positive_inference"
});
export const CURRENT_THIS_OR_THAT_SEMANTICS_VERSION = THIS_OR_THAT_SEMANTICS_VERSIONS.V2_NO_POSITIVE_INFERENCE;
export const CURRENT_ROUND_DEFINITION_VERSION = "1.0";

export const AUTHORITATIVE_LOOK_EXPRESSIONS = Object.freeze({
  masculine: Object.freeze({
    id: "masculine",
    order: 1,
    label: "Masculine",
    studioLabel: "Masculine",
    summary: "Tailored, structured, and classic menswear-inspired proportions regardless of catalog collection.",
    garmentSignals: Object.freeze(["masculine", "structured", "tailored", "sharp"])
  }),
  feminine: Object.freeze({
    id: "feminine",
    order: 2,
    label: "Feminine",
    studioLabel: "Feminine",
    summary: "Soft, sculpted, or waist-defined silhouettes and delicate details regardless of catalog collection.",
    garmentSignals: Object.freeze(["feminine", "sculpted", "fluid", "draped"])
  }),
  in_between: Object.freeze({
    id: "in_between",
    order: 3,
    label: "In-between",
    studioLabel: "In-between",
    summary: "Balanced blend of masculine and feminine cues across silhouette, drape, and tailoring.",
    garmentSignals: Object.freeze(["in-between", "balanced", "bridged", "adaptable"])
  }),
  masculine_leaning: Object.freeze({
    id: "masculine_leaning",
    order: 4,
    label: "Masculine-leaning",
    studioLabel: "Masculine-leaning",
    summary: "Mostly structured tailoring softened with relaxed ease or expressive details.",
    garmentSignals: Object.freeze(["masculine-leaning", "structured", "tailored", "relaxed"])
  }),
  feminine_leaning: Object.freeze({
    id: "feminine_leaning",
    order: 5,
    label: "Feminine-leaning",
    studioLabel: "Feminine-leaning",
    summary: "Mostly fluid or sculpted silhouettes anchored with structured or relaxed counterweights.",
    garmentSignals: Object.freeze(["feminine-leaning", "fluid", "sculpted", "balanced"])
  }),
  androgynous: Object.freeze({
    id: "androgynous",
    order: 6,
    label: "Androgynous",
    studioLabel: "Androgynous",
    summary: "Clean linear silhouettes and restrained details between traditional tailoring poles.",
    garmentSignals: Object.freeze(["androgynous", "linear", "column", "minimalist"])
  }),
  unisex: Object.freeze({
    id: "unisex",
    order: 7,
    label: "Unisex",
    studioLabel: "Unisex",
    summary: "Shared everyday fits and relaxed essentials built without cut-specific styling assumptions.",
    garmentSignals: Object.freeze(["unisex", "straight", "relaxed", "shared"])
  }),
  fluid_mix: Object.freeze({
    id: "fluid_mix",
    order: 8,
    label: "Mix / varies by outfit",
    studioLabel: "Mix / varies by outfit",
    summary: "Switch freely between masculine, feminine, and in-between looks by mood or occasion.",
    garmentSignals: Object.freeze(["versatile", "adaptable", "modular", "layered"])
  })
});

export const AUTHORITATIVE_LOOK_EXPRESSION_IDS = Object.freeze(
  Object.values(AUTHORITATIVE_LOOK_EXPRESSIONS)
    .sort((a, b) => a.order - b.order)
    .map(entry => entry.id)
);

const LOOK_ALIAS_TO_ID = Object.freeze({
  masculine: "masculine",
  feminine: "feminine",
  "in-between": "in_between",
  in_between: "in_between",
  "in between": "in_between",
  "masculine-leaning": "masculine_leaning",
  masculine_leaning: "masculine_leaning",
  "feminine-leaning": "feminine_leaning",
  feminine_leaning: "feminine_leaning",
  androgynous: "androgynous",
  unisex: "unisex",
  "mix / varies by outfit": "fluid_mix",
  "mix/varies by outfit": "fluid_mix",
  "fluid / varies by outfit": "fluid_mix",
  fluid_mix: "fluid_mix",
  ["gender" + "-fluid"]: "fluid_mix",
  ["gender" + "_fluid"]: "fluid_mix"
});

export const AUTHORITATIVE_STYLE_DIRECTIONS = Object.freeze({
  classic_tailored: Object.freeze({
    id: "classic_tailored",
    order: 1,
    label: "Classic / tailored",
    plainLabel: "Tailored & structured",
    summary: "Clean blazer, straight trousers, restrained finishing.",
    garmentSignals: Object.freeze(["tailored", "blazer", "trouser", "structured", "collared", "polished"]),
    assetSlotId: "slot_look_01_classic_tailored",
    nonExclusive: true
  }),
  minimal_clean: Object.freeze({
    id: "minimal_clean",
    order: 2,
    label: "Minimal / clean",
    plainLabel: "Uncomplicated & tonal",
    summary: "Uncomplicated shapes, limited palette, few details.",
    garmentSignals: Object.freeze(["minimal", "clean", "tonal", "solid", "streamlined"]),
    assetSlotId: "slot_look_02_minimal_clean",
    nonExclusive: true
  }),
  relaxed_casual: Object.freeze({
    id: "relaxed_casual",
    order: 3,
    label: "Relaxed / casual",
    plainLabel: "Easy everyday layers",
    summary: "Easy knits, comfortable trousers, low-fuss layers.",
    garmentSignals: Object.freeze(["relaxed", "casual", "easy", "knit", "comfortable"]),
    assetSlotId: "slot_look_03_relaxed_casual",
    nonExclusive: true
  }),
  sporty_athleisure: Object.freeze({
    id: "sporty_athleisure",
    order: 4,
    label: "Sporty / athleisure",
    plainLabel: "Active & track-inspired",
    summary: "Track-inspired layers, technical textures, trainers.",
    garmentSignals: Object.freeze(["sporty", "athletic", "track", "technical", "trainer", "jogger"]),
    assetSlotId: "slot_look_04_sporty_athleisure",
    nonExclusive: true
  }),
  streetwear: Object.freeze({
    id: "streetwear",
    order: 5,
    label: "Streetwear",
    plainLabel: "Roomy graphic layers",
    summary: "Roomy proportions, graphic layers, casual accessories.",
    garmentSignals: Object.freeze(["streetwear", "street", "graphic", "roomy", "hoodie", "snapback"]),
    assetSlotId: "slot_look_05_streetwear",
    nonExclusive: true
  }),
  denim_workwear: Object.freeze({
    id: "denim_workwear",
    order: 6,
    label: "Denim / workwear",
    plainLabel: "Utility & sturdy denim",
    summary: "Utility pockets, denim, sturdy layered pieces.",
    garmentSignals: Object.freeze(["denim", "workwear", "utility", "chore", "canvas", "pocket"]),
    assetSlotId: "slot_look_06_denim_workwear",
    nonExclusive: true
  }),
  preppy_collegiate: Object.freeze({
    id: "preppy_collegiate",
    order: 7,
    label: "Preppy / collegiate",
    plainLabel: "Knits, shirts & stripes",
    summary: "Knit layers, shirts, checked or striped details.",
    garmentSignals: Object.freeze(["oxford", "striped", "checked", "cardigan", "loafer", "pleated"]),
    assetSlotId: "slot_look_07_preppy_collegiate",
    nonExclusive: true
  }),
  romantic_soft: Object.freeze({
    id: "romantic_soft",
    order: 8,
    label: "Romantic / soft",
    plainLabel: "Soft drape & delicate texture",
    summary: "Drape, delicate texture, flowing shapes.",
    garmentSignals: Object.freeze(["draped", "flowing", "soft", "delicate", "fluid"]),
    assetSlotId: "slot_look_08_romantic_soft",
    nonExclusive: true
  }),
  bohemian_artisanal: Object.freeze({
    id: "bohemian_artisanal",
    order: 9,
    label: "Bohemian / artisanal",
    plainLabel: "Craft-textured layers",
    summary: "Textured layers, craft-inspired details, relaxed pattern.",
    garmentSignals: Object.freeze(["textured", "woven", "embroidered", "artisanal", "linen"]),
    assetSlotId: "slot_look_09_bohemian_artisanal",
    nonExclusive: true
  }),
  edgy_rock: Object.freeze({
    id: "edgy_rock",
    order: 10,
    label: "Edgy / rock-inspired",
    plainLabel: "Sharper layers & hardware",
    summary: "Sharper layers, hardware, darker contrasts.",
    garmentSignals: Object.freeze(["moto", "hardware", "zip", "leather", "angular", "structured"]),
    assetSlotId: "slot_look_10_edgy_rock",
    nonExclusive: true
  }),
  vintage_inspired: Object.freeze({
    id: "vintage_inspired",
    order: 11,
    label: "Vintage-inspired",
    plainLabel: "Retro garment silhouettes",
    summary: "Visibly retro garment silhouettes, heritage cuts, or archival prints.",
    garmentSignals: Object.freeze(["retro", "vintage", "heritage", "corduroy", "houndstooth"]),
    assetSlotId: "slot_look_11_vintage_inspired",
    nonExclusive: true
  }),
  bold_eclectic: Object.freeze({
    id: "bold_eclectic",
    order: 12,
    label: "Bold / eclectic",
    plainLabel: "Expressive color & print mix",
    summary: "Stronger color, mixed prints, expressive combinations.",
    garmentSignals: Object.freeze(["bold", "vivid", "color-blocked", "patterned", "statement", "eclectic"]),
    assetSlotId: "slot_look_12_bold_eclectic",
    nonExclusive: true
  })
});

export const AUTHORITATIVE_STYLE_DIRECTION_IDS = Object.freeze(
  Object.values(AUTHORITATIVE_STYLE_DIRECTIONS)
    .sort((a, b) => a.order - b.order)
    .map(d => d.id)
);

export const AUTHORITATIVE_LEGACY_EXPLORATION_THEMES = Object.freeze({
  keep_current: Object.freeze({
    id: "keep_current",
    order: 0,
    label: "Keep close to my current style",
    summary: "Stay close to my established wardrobe preferences.",
    garmentSignals: Object.freeze([]),
    isKeepCurrent: true,
    legacy: true
  }),
  minimal_architectural: Object.freeze({
    id: "minimal_architectural",
    order: 101,
    label: "Minimal architectural lines (legacy option)",
    summary: "Clean, high-contrast minimal silhouettes.",
    garmentSignals: Object.freeze(["minimal", "clean", "architectural", "structured"]),
    legacy: true
  }),
  relaxed_workwear: Object.freeze({
    id: "relaxed_workwear",
    order: 102,
    label: "Relaxed everyday comfort (legacy option)",
    summary: "Soft casual fabrics and easy movement.",
    garmentSignals: Object.freeze(["relaxed", "workwear", "easy", "comfortable"]),
    legacy: true
  }),
  expressive_color: Object.freeze({
    id: "expressive_color",
    order: 103,
    label: "Structured statement outer layers (legacy option)",
    summary: "Defined outerwear and bolder texture combinations.",
    garmentSignals: Object.freeze(["statement", "bold", "structured", "layered"]),
    legacy: true
  }),
  street_utility: Object.freeze({
    id: "street_utility",
    order: 104,
    label: "Street utility details (legacy option)",
    summary: "Functional pockets and casual urban outerwear.",
    garmentSignals: Object.freeze(["street", "utility", "pocket", "casual"]),
    legacy: true
  })
});

export const AUTHORITATIVE_STYLE_ASSET_SLOTS = Object.freeze(
  Object.fromEntries(
    AUTHORITATIVE_STYLE_DIRECTION_IDS.map(dirId => {
      const dir = AUTHORITATIVE_STYLE_DIRECTIONS[dirId];
      return [
        dir.assetSlotId,
        Object.freeze({
          slotId: dir.assetSlotId,
          directionId: dir.id,
          role: "moodboard_look",
          imageBinding: null,
          assetSrc: null,
          imageUrl: null,
          productId: null,
          assetByteSha256: null,
          ownerDisplayAttestation: null,
          rightsStatus: "unacquired_brief_slot",
          displayAuthorized: false,
          aiProcessingAuthorized: false,
          humanApprovedGarmentTags: null,
          briefNote: "Unacquired full-outfit look brief for " + dir.label + " (" + dir.summary + ")"
        })
      ];
    })
  )
);

export const AUTHORITATIVE_FUTURE_PAIR_BANK = Object.freeze({
  polished_vs_casual: Object.freeze({
    pairId: "future_polished_vs_casual",
    dimension: "finish_formality",
    labelA: "Polished",
    labelB: "Casual",
    activeInOnboarding: false,
    independentDimensionsNotOpposingIdentities: true,
    imageBindingA: null,
    imageBindingB: null,
    status: "planned_unactivated_requires_review"
  }),
  neutral_vs_colorful: Object.freeze({
    pairId: "future_neutral_vs_colorful",
    dimension: "palette_saturation",
    labelA: "Neutral",
    labelB: "Colorful",
    activeInOnboarding: false,
    independentDimensionsNotOpposingIdentities: true,
    imageBindingA: null,
    imageBindingB: null,
    status: "planned_unactivated_requires_review"
  }),
  close_fitting_vs_roomy: Object.freeze({
    pairId: "future_close_fitting_vs_roomy",
    dimension: "garment_room",
    labelA: "Close-fitting",
    labelB: "Roomy",
    activeInOnboarding: false,
    independentDimensionsNotOpposingIdentities: true,
    imageBindingA: null,
    imageBindingB: null,
    status: "planned_unactivated_requires_review"
  }),
  smooth_vs_tactile: Object.freeze({
    pairId: "future_smooth_vs_tactile",
    dimension: "surface_texture",
    labelA: "Smooth",
    labelB: "Tactile",
    activeInOnboarding: false,
    independentDimensionsNotOpposingIdentities: true,
    imageBindingA: null,
    imageBindingB: null,
    status: "planned_unactivated_requires_review"
  }),
  coordinated_vs_mixed: Object.freeze({
    pairId: "future_coordinated_vs_mixed",
    dimension: "outfit_coordination",
    labelA: "Coordinated",
    labelB: "Mixed",
    activeInOnboarding: false,
    independentDimensionsNotOpposingIdentities: true,
    imageBindingA: null,
    imageBindingB: null,
    status: "planned_unactivated_requires_review"
  })
});

export const AUTHORITATIVE_PHOTO_CARDS = Object.freeze({
  ref_minimal_crop: Object.freeze({
    id: "ref_minimal_crop",
    productId: "gid://shopify/Product/15499321999554",
    merchantId: "pfcdgt-is.myshopify.com",
    imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/Gemini_Generated_Image_gxqvlagxqvlagxqv.png?v=1791808816",
    alt: "Three-quarter sleeve washed basalt jersey crop top with clean, unfussy lines.",
    textDescription: "Minimalist look: three-quarter sleeve washed dark jersey crop top with clean, unfussy lines.",
    aiProcessingAuthorized: false
  }),
  ref_expressive_moto: Object.freeze({
    id: "ref_expressive_moto",
    productId: "gid://shopify/Product/15499322130626",
    merchantId: "pfcdgt-is.myshopify.com",
    imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/GeneratedImageDecember07_2025-6_05PM_2d86b0a6-49fb-48bc-ad62-f53cf5b80d76.png?v=1791808815",
    alt: "Structured faux-leather cropped jacket with snap front and boxy silhouette.",
    textDescription: "Expressive architectural look: structured faux-leather cropped jacket with defined shoulders.",
    aiProcessingAuthorized: false
  }),
  ref_relaxed_terry: Object.freeze({
    id: "ref_relaxed_terry",
    productId: "gid://shopify/Product/15499322785986",
    merchantId: "pfcdgt-is.myshopify.com",
    imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/Gemini_Generated_Image_ymj2hjymj2hjymj2.png?v=1791808821",
    alt: "Washed French terry stacked jogger pants with a relaxed silhouette.",
    textDescription: "Relaxed everyday look: washed French terry jogger pants with an easy relaxed silhouette.",
    aiProcessingAuthorized: false
  }),
  ref_classic_flats: Object.freeze({
    id: "ref_classic_flats",
    productId: "gid://shopify/Product/15507099615426",
    merchantId: "pfcdgt-is.myshopify.com",
    imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/shoes-premium-black-flats-1.jpg?v=1791899127",
    alt: "Minimal black flat shoes with a clean, understated profile.",
    textDescription: "Classic understated look: smooth black flats with minimal hardware.",
    aiProcessingAuthorized: false
  }),
  ref_street_snapback: Object.freeze({
    id: "ref_street_snapback",
    productId: "gid://shopify/Product/15507092111554",
    merchantId: "pfcdgt-is.myshopify.com",
    imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/G5-Snap-Back-Hat01.jpg?v=1791898958",
    alt: "Flat-billed snapback cap in black with crisp structured crown.",
    textDescription: "Streetwear look: structured flat-billed snapback cap with bold accessory presence.",
    aiProcessingAuthorized: false
  }),
  ref_patterned_knit: Object.freeze({
    id: "ref_patterned_knit",
    productId: "gid://shopify/Product/15507093749954",
    merchantId: "pfcdgt-is.myshopify.com",
    imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/bamboo-sports-socks-medium-purple-black-bamboo-sports-bamboo-ski-snowboard-socks-4-03-013-01-01-13654058074167.jpg?v=1791898989",
    alt: "Patterned multi-tone purple and black bamboo rayon knit socks with geometric panels.",
    textDescription: "Patterned knit motif: purple and black geometric color-blocked knit detail.",
    aiProcessingAuthorized: false
  })
});

export const AUTHORITATIVE_THIS_OR_THAT_ROUNDS = Object.freeze({
  q4_shape: Object.freeze({
    roundId: "q4_shape",
    promptId: "Q4",
    photoPairId: "pair_q4_silhouette",
    definitionVersion: CURRENT_ROUND_DEFINITION_VERSION,
    contrastDimension: "silhouette_volume",
    proposedParameterId: "P009",
    title: "Silhouette shape",
    optionA: Object.freeze({
      cardId: "ref_minimal_crop",
      label: "Look A · Clean fitted / straight",
      proposedValue: "fitted",
      garmentTokens: Object.freeze(["fitted", "tailored", "slim", "cropped", "clean"]),
      avoidTokens: Object.freeze([]),
      conflictSessionTokens: Object.freeze(["relaxed", "oversized", "baggy", "boxy", "loose"])
    }),
    optionB: Object.freeze({
      cardId: "ref_relaxed_terry",
      label: "Look B · Relaxed / easy volume",
      proposedValue: "relaxed",
      garmentTokens: Object.freeze(["relaxed", "easy", "jogger", "boxy", "loose", "terry"]),
      avoidTokens: Object.freeze([]),
      conflictSessionTokens: Object.freeze(["fitted", "tailored", "slim", "skinny"])
    })
  }),
  q6_pattern: Object.freeze({
    roundId: "q6_pattern",
    promptId: "Q6",
    photoPairId: "pair_q6_surface",
    definitionVersion: CURRENT_ROUND_DEFINITION_VERSION,
    contrastDimension: "surface_pattern",
    proposedParameterId: "P019",
    title: "Surface pattern",
    optionA: Object.freeze({
      cardId: "ref_minimal_crop",
      label: "Look A · Mostly solid & clean",
      proposedValue: "solid",
      garmentTokens: Object.freeze(["solid", "clean", "minimal", "plain", "tonal"]),
      avoidTokens: Object.freeze(["patterned", "print", "geometric", "multi-tone", "striped", "floral"]),
      conflictSessionTokens: Object.freeze(["patterned", "print", "geometric", "striped", "floral", "statement"])
    }),
    optionB: Object.freeze({
      cardId: "ref_patterned_knit",
      label: "Look B · Clearly patterned",
      proposedValue: "statement",
      garmentTokens: Object.freeze(["patterned", "geometric", "color-blocked", "multi-tone", "print", "stripe", "motif"]),
      avoidTokens: Object.freeze([]),
      conflictSessionTokens: Object.freeze(["solid", "plain", "minimal"])
    })
  }),
  q9_details: Object.freeze({
    roundId: "q9_details",
    promptId: "Q9",
    photoPairId: "pair_q9_finish",
    definitionVersion: CURRENT_ROUND_DEFINITION_VERSION,
    contrastDimension: "finishing_presence",
    proposedParameterId: "P075",
    title: "Finishing details",
    optionA: Object.freeze({
      cardId: "ref_classic_flats",
      label: "Look A · Quiet, understated details",
      proposedValue: "understated",
      garmentTokens: Object.freeze(["classic", "understated", "minimal", "polished", "smooth", "flats"]),
      avoidTokens: Object.freeze([]),
      conflictSessionTokens: Object.freeze(["bold", "statement", "graphic", "snapback"])
    }),
    optionB: Object.freeze({
      cardId: "ref_street_snapback",
      label: "Look B · Bold statement details",
      proposedValue: "bold",
      garmentTokens: Object.freeze(["bold", "statement", "snapback", "graphic", "street", "structured"]),
      avoidTokens: Object.freeze([]),
      conflictSessionTokens: Object.freeze(["understated", "quiet", "classic", "minimal"])
    })
  })
});

export function evaluateServerPhotoCardDisplayAuthorization(cardId, manifestEntry = null, nowMs = Date.now()) {
  const verificationScope = "manifest_metadata_only_bytes_verified_offline";
  if (
    typeof cardId === "string" &&
    (Object.prototype.hasOwnProperty.call(AUTHORITATIVE_STYLE_ASSET_SLOTS, cardId) ||
     Object.prototype.hasOwnProperty.call(AUTHORITATIVE_STYLE_DIRECTIONS, cardId))
  ) {
    return Object.freeze({
      eligible: false,
      cardId,
      productId: null,
      assetSrc: null,
      aiProcessingAuthorized: false,
      ownerDisplayScopeAttested: false,
      verificationScope,
      reasons: Object.freeze(["style_slot_image_unbound"])
    });
  }
  if (typeof cardId !== "string" || !Object.prototype.hasOwnProperty.call(AUTHORITATIVE_PHOTO_CARDS, cardId)) {
    return Object.freeze({ eligible: false, cardId: null, assetSrc: null, aiProcessingAuthorized: false, verificationScope, reasons: Object.freeze(["unknown_card_id"]) });
  }
  const card = AUTHORITATIVE_PHOTO_CARDS[cardId];
  if (!manifestEntry || typeof manifestEntry !== "object" || Array.isArray(manifestEntry)) {
    return Object.freeze({ eligible: false, cardId: card.id, productId: card.productId, assetSrc: null, aiProcessingAuthorized: false, verificationScope, reasons: Object.freeze(["asset_provenance_receipt_pending"]) });
  }
  const reasons = [];
  if (manifestEntry.cardId !== card.id || manifestEntry.merchantId !== card.merchantId || manifestEntry.productId !== card.productId) {
    reasons.push("asset_identity_mismatch");
  }
  if (manifestEntry.revoked === true) reasons.push("asset_revoked");
  if (manifestEntry.displayAuthorized !== true) reasons.push("display_not_authorized");
  if (manifestEntry.aiProcessingAuthorized !== false) reasons.push("ai_processing_must_remain_false");
  if (manifestEntry.inventoryFreshnessUsedAsRightsExpiry === true) {
    reasons.push("inventory_freshness_not_rights_expiry");
  }
  const sha = typeof manifestEntry.assetByteSha256 === "string" ? manifestEntry.assetByteSha256.trim().toLowerCase() : "";
  const hasValidSha = /^[a-f0-9]{64}$/.test(sha);
  const hasOwnerAttestation = typeof manifestEntry.ownerAttestationRef === "string" && Boolean(manifestEntry.ownerAttestationRef.trim());
  const hasInstrumentOrNotApplicable =
    (typeof manifestEntry.instrumentReceiptRef === "string" && Boolean(manifestEntry.instrumentReceiptRef.trim())) ||
    manifestEntry.separateInstrumentApplicable === false;
  if (!hasOwnerAttestation || !hasInstrumentOrNotApplicable || !hasValidSha) {
    reasons.push("asset_receipt_incomplete");
  }
  const hasFiniteExpiry = typeof manifestEntry.expiresAt === "string" && Number.isFinite(Date.parse(manifestEntry.expiresAt));
  const nonExpiringConfirmed =
    manifestEntry.expiresAt === null &&
    (manifestEntry.nonExpiringInstrumentConfirmed === true || manifestEntry.expiryApplicable === false);
  if (!nonExpiringConfirmed && (!hasFiniteExpiry || Date.parse(manifestEntry.expiresAt) <= nowMs)) {
    reasons.push("asset_authorization_expired");
  }
  const rawSrc = typeof manifestEntry.assetSrc === "string" ? manifestEntry.assetSrc.trim() : "";
  const isPinnedLocalCardAsset =
    manifestEntry.syntheticFixture !== true &&
    hasValidSha &&
    rawSrc.startsWith("/assets/onboarding/" + card.id + "." + sha.slice(0, 16) + ".") &&
    /^\/assets\/onboarding\/ref_[a-z0-9_]+\.[a-f0-9]{16}\.(?:png|jpg|jpeg|webp)$/.test(rawSrc);
  if (!isPinnedLocalCardAsset) {
    reasons.push("disallowed_asset_source");
  }
  if (reasons.length > 0) {
    return Object.freeze({ eligible: false, cardId: card.id, productId: card.productId, assetSrc: null, aiProcessingAuthorized: false, verificationScope, reasons: Object.freeze([...new Set(reasons)]) });
  }
  return Object.freeze({ eligible: true, cardId: card.id, productId: card.productId, assetSrc: rawSrc, aiProcessingAuthorized: false, verificationScope, reasons: Object.freeze([]) });
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesGarmentToken(textBlob, token) {
  const t = String(token || "").trim().toLowerCase();
  if (!t || !textBlob) return false;
  const rx = new RegExp("(?:^|[^a-z0-9])" + escapeRegExp(t) + "(?:s|ed|ing)?(?:$|[^a-z0-9])");
  return rx.test(textBlob);
}

function sanitizePromptValue(value, maxLen = 120) {
  return sanitizeUntrustedText(value, maxLen).replace(/https?:\/\/\S+|data:image\/\S+/gi, "[redacted]");
}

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

const SESSION_QUERY_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "over", "under", "below", "above", "without",
  "need", "want", "find", "show", "make", "give", "some", "more", "less", "very", "just", "only", "like",
  "wear", "wearing", "something", "anything", "outfit", "outfits", "complete", "look", "looks", "style",
  "styles", "styled", "build", "everyday", "work", "shirt", "shirts", "top", "tops", "pant", "pants",
  "trouser", "trousers", "jean", "jeans", "shoe", "shoes", "sneaker", "sneakers", "boot", "boots",
  "jacket", "jackets", "coat", "coats", "blazer", "cardigan", "hoodie", "shorts", "dress", "dresses",
  "skirt", "skirts", "sweater", "sweaters", "knit", "tee", "tees", "item", "items", "piece", "pieces"
]);

const LEGACY_PHOTO_CARD_ORDER = Object.freeze({
  ref_minimal_crop: 201,
  ref_expressive_moto: 202,
  ref_relaxed_terry: 203,
  ref_classic_flats: 204,
  ref_street_snapback: 205,
  ref_patterned_knit: 206
});

const AUTHORITATIVE_LEGACY_PHOTO_CARD_INFERENCES = Object.freeze({
  ref_minimal_crop: Object.freeze({
    cardId: "ref_minimal_crop",
    proposedParameterId: "P009",
    proposedValue: "fitted",
    label: "Earlier reference card · clean fitted top",
    garmentTokens: Object.freeze(["minimal", "clean", "cropped", "fitted"]),
    conflictSessionTokens: Object.freeze(["relaxed", "oversized", "baggy", "boxy", "loose"])
  }),
  ref_expressive_moto: Object.freeze({
    cardId: "ref_expressive_moto",
    proposedParameterId: "P009",
    proposedValue: "structured",
    label: "Earlier reference card · structured cropped jacket",
    garmentTokens: Object.freeze(["structured", "moto", "jacket"]),
    conflictSessionTokens: Object.freeze(["relaxed", "draped", "flowing", "loose"])
  }),
  ref_relaxed_terry: Object.freeze({
    cardId: "ref_relaxed_terry",
    proposedParameterId: "P009",
    proposedValue: "relaxed",
    label: "Earlier reference card · relaxed jogger silhouette",
    garmentTokens: Object.freeze(["relaxed", "terry", "easy"]),
    conflictSessionTokens: Object.freeze(["fitted", "tailored", "slim", "skinny"])
  }),
  ref_classic_flats: Object.freeze({
    cardId: "ref_classic_flats",
    proposedParameterId: "P075",
    proposedValue: "understated",
    label: "Earlier reference card · classic understated flats",
    garmentTokens: Object.freeze(["classic", "understated", "polished", "flats"]),
    conflictSessionTokens: Object.freeze(["bold", "statement", "graphic", "snapback"])
  }),
  ref_street_snapback: Object.freeze({
    cardId: "ref_street_snapback",
    proposedParameterId: "P075",
    proposedValue: "bold",
    label: "Earlier reference card · structured snapback detail",
    garmentTokens: Object.freeze(["streetwear", "bold", "snapback", "structured"]),
    conflictSessionTokens: Object.freeze(["understated", "quiet", "classic", "minimal"])
  }),
  ref_patterned_knit: Object.freeze({
    cardId: "ref_patterned_knit",
    proposedParameterId: "P019",
    proposedValue: "statement",
    label: "Earlier reference card · geometric patterned knit",
    garmentTokens: Object.freeze(["patterned", "geometric", "color-blocked"]),
    conflictSessionTokens: Object.freeze(["solid", "plain", "minimal"])
  })
});

const CATEGORY_SYNONYM_MAP = Object.freeze({
  hat: ["hat", "cap", "snapback"],
  shoes: ["shoes", "trainer", "loafer", "flats", "boot"],
  pants: ["pants", "trouser", "jogger", "jeans"],
  jacket: ["jacket", "blazer", "moto", "chore"]
});

const OPPOSING_SOFT_TOKEN_MAP = Object.freeze({
  fitted: ["relaxed", "oversized", "roomy", "loose", "easy", "jogger", "boxy"],
  tailored: ["relaxed", "oversized", "roomy", "loose", "jogger", "track"],
  structured: ["relaxed", "draped", "flowing", "fluid", "loose"],
  minimal: ["patterned", "print", "bold", "vivid", "color-blocked", "statement", "eclectic", "embroidered"],
  clean: ["patterned", "print", "bold", "vivid", "color-blocked", "statement", "eclectic", "embroidered"],
  solid: ["patterned", "print", "geometric", "color-blocked", "striped", "floral", "statement", "eclectic"],
  relaxed: ["fitted", "tailored", "structured", "slim"],
  oversized: ["fitted", "tailored", "slim"],
  patterned: ["solid", "minimal", "clean", "plain", "tonal"],
  statement: ["understated", "quiet", "minimal", "clean", "restrained"],
  bold: ["understated", "quiet", "minimal", "restrained"],
  understated: ["bold", "statement", "vivid", "eclectic", "snapback", "graphic"]
});

function resolveServerRoundVersion(roundDef, rec, enclosingProfile) {
  if (rec.versionQuarantined === true) {
    return {
      ok: false,
      reason: rec.quarantineReason === "UNSUPPORTED_ROUND_DEFINITION_VERSION"
        ? "unsupported_round_definition_version"
        : "unsupported_or_ambiguous_semantics_version",
      rawSemanticsVersion: Object.prototype.hasOwnProperty.call(rec, "rawSemanticsVersion")
        ? rec.rawSemanticsVersion
        : (rec.semanticsVersion ?? null),
      rawDefinitionVersion: Object.prototype.hasOwnProperty.call(rec, "rawDefinitionVersion")
        ? rec.rawDefinitionVersion
        : (rec.definitionVersion ?? null)
    };
  }
  if (rec.definitionVersion !== undefined && rec.definitionVersion !== null && rec.definitionVersion !== roundDef.definitionVersion) {
    return {
      ok: false,
      reason: "unsupported_round_definition_version",
      rawSemanticsVersion: rec.semanticsVersion ?? null,
      rawDefinitionVersion: rec.definitionVersion
    };
  }
  const rawSem = rec.semanticsVersion;
  if (rawSem === THIS_OR_THAT_SEMANTICS_VERSIONS.V2_NO_POSITIVE_INFERENCE || rawSem === THIS_OR_THAT_SEMANTICS_VERSIONS.LEGACY_V1_SOFT_AVOID) {
    return {
      ok: true,
      semanticsVersion: rawSem,
      definitionVersion: rec.definitionVersion ?? roundDef.definitionVersion,
      legacyUntaggedPreserved: false
    };
  }
  if (rawSem !== undefined && rawSem !== null) {
    return {
      ok: false,
      reason: "unsupported_or_ambiguous_semantics_version",
      rawSemanticsVersion: rawSem,
      rawDefinitionVersion: rec.definitionVersion ?? null
    };
  }
  const schemaOk = enclosingProfile && enclosingProfile.schemaVersion === "1.2.0";
  const questVer = enclosingProfile?.questionnaireVersion;
  const questOk = questVer === undefined || questVer === "v1.2";
  if (schemaOk && questOk) {
    return {
      ok: true,
      semanticsVersion: THIS_OR_THAT_SEMANTICS_VERSIONS.LEGACY_V1_SOFT_AVOID,
      definitionVersion: rec.definitionVersion ?? roundDef.definitionVersion,
      legacyUntaggedPreserved: true
    };
  }
  return {
    ok: false,
    reason: "unsupported_or_ambiguous_semantics_version",
    rawSemanticsVersion: null,
    rawDefinitionVersion: rec.definitionVersion ?? null
  };
}

function buildExcludedTokenSet({ excludedColors, excludedMaterials, excludedBrands, excludedCategories }) {
  const out = new Set([
    ...excludedColors,
    ...excludedMaterials,
    ...excludedBrands,
    ...excludedCategories
  ]);
  for (const cat of excludedCategories) {
    for (const syn of (CATEGORY_SYNONYM_MAP[cat] || [])) out.add(syn);
  }
  return out;
}

function scrubStyleTokens(rawTokens, { paramId, styleId, excludedTokenSet, opposingTokens, suppressedContradictions }) {
  const compiledTokens = [];
  for (const rawTok of (rawTokens || [])) {
    const tok = String(rawTok || "").trim().toLowerCase();
    if (!tok) continue;
    if (excludedTokenSet.has(tok)) {
      suppressedContradictions.push({
        sourceParameterId: paramId,
        styleId,
        token: tok,
        reason: "suppressed_by_hard_exclusion"
      });
      continue;
    }
    if (opposingTokens && opposingTokens.has(tok)) {
      suppressedContradictions.push({
        sourceParameterId: paramId,
        styleId,
        token: tok,
        reason: "suppressed_by_higher_precedence_preference"
      });
      continue;
    }
    compiledTokens.push(tok);
  }
  return compiledTokens;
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

  const sessionReq = options.sessionConstraints && typeof options.sessionConstraints === "object" ? options.sessionConstraints : {};
  const sessionMaxRaw = Number(sessionReq.max ?? sessionReq.intent?.budget);
  const sessionMaxCeiling = Number.isFinite(sessionMaxRaw) && sessionMaxRaw > 0
    ? Math.max(1, Math.min(10000, sessionMaxRaw))
    : null;
  const sessionSize = sanitizeUntrustedText(sessionReq.size ?? sessionReq.intent?.size ?? "", 40) || null;
  const sessionPrefFit = sessionReq.explicitSessionFit !== undefined
    ? toLowerArray(sessionReq.explicitSessionFit, 4)
    : toLowerArray(sessionReq.preferences?.fit ?? sessionReq.intent?.fit ?? "", 4);
  const sessionPrefColors = toLowerArray(sessionReq.intent?.colors ?? [], 8);
  const sessionQueryStr = sanitizeUntrustedText(sessionReq.query ?? sessionReq.intent?.query ?? "", 300).toLowerCase();
  const sessionTextTokens = [...new Set([
    ...sessionPrefFit,
    ...sessionPrefColors,
    ...(sessionQueryStr.match(/\b[a-z]{3,24}\b/g) || []).filter(w => !SESSION_QUERY_STOPWORDS.has(w))
  ])].slice(0, 12);

  if (options.consent === false) {
    return {
      constraintIssues: [],
      schemaVersion: "1.2.0",
      profileVersion: isCanonical ? (Number(styleProfileOrLegacy.profileVersion) || 1) : 1,
      curationCacheVersion: isCanonical ? (Number(styleProfileOrLegacy.curationCacheVersion) || 1) : 1,
      aiImagePolicy: {
        onboardingPhotosAuthorizedForExternalAI: false,
        merchantCatalogImagesAuthorizedForExternalAI: false
      },
      hardConstraints: {
        outfitBudget: null,
        itemCeiling: null,
        sessionMaxCeiling,
        sessionSize,
        categoryBudgets: {},
        excludedColors: toLowerArray(sessionReq.excludedColors ?? sessionReq.intent?.excludedColors, 15),
        excludedMaterials: toLowerArray(sessionReq.excludedMaterials, 15),
        excludedBrands: toLowerArray(sessionReq.excludedBrands, 15),
        excludedRetailers: toLowerArray(sessionReq.excludedRetailers, 15),
        excludedCategories: toLowerArray(sessionReq.excludedCategories ?? sessionReq.intent?.excludedSlots, 15),
        wantedCategories: [],
        sizesBySlot: {},
        shoeWidth: null,
        inseam: null,
        shippingMarket: "",
        requireInStock: true,
        requireUsShipping: false
      },
      softPreferences: {
        archetypes: [],
        vibeWords: [],
        priorities: [],
        preferredColors: [],
        preferredMaterials: [],
        preferredBrands: [],
        preferredRetailers: [],
        silhouette: "",
        patternIntensity: "",
        accessoryStyling: [],
        palette: "",
        occasion: "",
        climate: ""
      },
      sessionPreferences: {
        fit: sessionPrefFit,
        colors: sessionPrefColors,
        tokens: sessionTextTokens
      },
      visualPreferences: {
        consentMode: "off",
        appliedSignals: [],
        neutralRounds: [],
        pendingReview: [],
        supersededSignals: [],
        quarantinedRounds: []
      },
      styleDirections: {
        established: [],
        exploration: [],
        retainedLegacyReferenceCards: [],
        quarantinedIds: [],
        legacyOverCapReview: [],
        suppressedContradictions: [],
        keepCurrentActive: false
      },
      lookExpression: {
        state: "unknown",
        selected: [],
        collectionScope: [],
        independentOfCollections: true,
        quarantinedIds: []
      },
      delimitedUserNotes: null
    };
  }

  const rawP119Val = prefs.P119?.state === "answered" && ["explicit", "onboarding"].includes(prefs.P119?.provenance)
    ? prefs.P119.value
    : null;
  const rawInfMode = isCanonical ? styleProfileOrLegacy.inferenceMode : null;
  let visualConsentMode = "review_first";
  if (rawP119Val === "off" || rawInfMode === "off") {
    visualConsentMode = "off";
  } else if (rawP119Val === "use_labeled_suggestions" || rawInfMode === "use_labeled_suggestions" || rawInfMode === "auto_apply_high_confidence") {
    visualConsentMode = "use_labeled_suggestions";
  }

  const getAnswered = (id, { includeAcceptedInferred = true } = {}) => {
    const rec = prefs[id];
    if (!rec || rec.state !== "answered") return undefined;
    if (!["explicit", "onboarding", "accepted_inferred"].includes(rec.provenance)) return undefined;
    if (!includeAcceptedInferred && rec.provenance === "accepted_inferred") return undefined;
    if (visualConsentMode === "off" && rec.provenance === "accepted_inferred") return undefined;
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
    ...toLowerArray(legacy.excludedColors, 15),
    ...toLowerArray(sessionReq.excludedColors ?? sessionReq.intent?.excludedColors, 15)
  ])];

  const excludedMaterials = [...new Set([
    ...toLowerArray(getAnswered("P064"), 15),
    ...p118ByPrefix.material,
    ...toLowerArray(legacy.excludedMaterials, 15),
    ...toLowerArray(sessionReq.excludedMaterials, 15)
  ])];

  const excludedBrands = [...new Set([
    ...toLowerArray(getAnswered("P082"), 15),
    ...p118ByPrefix.brand,
    ...toLowerArray(legacy.excludedBrands, 15),
    ...toLowerArray(sessionReq.excludedBrands, 15)
  ])];

  const excludedRetailers = [...new Set([
    ...toLowerArray(getAnswered("P084"), 15),
    ...p118ByPrefix.retailer,
    ...toLowerArray(legacy.excludedRetailers, 15),
    ...toLowerArray(sessionReq.excludedRetailers, 15)
  ])];

  const excludedCategories = [...new Set([
    ...p118ByPrefix.category,
    ...toLowerArray(legacy.excludedCategories, 15),
    ...toLowerArray(sessionReq.excludedCategories ?? sessionReq.intent?.excludedSlots, 15)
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
  const explicitSilhouetteTokens = toLowerArray(getAnswered("P009", { includeAcceptedInferred: false }) ?? legacy.fit, 5);
  const explicitPatternToken = sanitizeUntrustedText(getAnswered("P019", { includeAcceptedInferred: false }) ?? "", 40).toLowerCase();
  const explicitAccessoryTokens = toLowerArray(getAnswered("P075", { includeAcceptedInferred: false }), 6);
  const silhouette = explicitSilhouetteTokens.join(", ");
  const palette = toLowerArray(getAnswered("P015") ?? legacy.palette, 8).join(", ");
  const occasion = toLowerArray(getAnswered("P001") ?? legacy.occasion, 3).join(", ");
  const climate = toLowerArray(getAnswered("P095") ?? legacy.climate, 6).join(", ");

  // Visual preference compilation from authoritative server round definitions + P119 consent gate
  const visualPreferences = {
    consentMode: visualConsentMode,
    appliedSignals: [],
    neutralRounds: [],
    pendingReview: [],
    supersededSignals: [],
    quarantinedRounds: []
  };
  const conflictRoundIds = new Set();
  for (const c of (isCanonical && Array.isArray(styleProfileOrLegacy.mergeConflicts) ? styleProfileOrLegacy.mergeConflicts : [])) {
    const cid = typeof c?.roundId === "string"
      ? c.roundId
      : (typeof c?.parameterId === "string" && c.parameterId.startsWith("round:") ? c.parameterId.slice(6) : null);
    if (cid) conflictRoundIds.add(cid);
  }
  for (const q of (isCanonical && Array.isArray(styleProfileOrLegacy.quarantinedRemoteClocks) ? styleProfileOrLegacy.quarantinedRemoteClocks : [])) {
    for (const u of (Array.isArray(q?.unsafe) ? q.unsafe : [])) {
      if (typeof u?.parameterId === "string" && u.parameterId.startsWith("round:")) {
        conflictRoundIds.add(u.parameterId.slice(6));
      }
    }
  }
  const roundsObj = isCanonical && styleProfileOrLegacy.thisOrThatRounds && typeof styleProfileOrLegacy.thisOrThatRounds === "object" && !Array.isArray(styleProfileOrLegacy.thisOrThatRounds)
    ? styleProfileOrLegacy.thisOrThatRounds
    : null;
  if (visualConsentMode !== "off" && roundsObj) {
    for (const rawRoundKey of Object.keys(roundsObj)) {
      if (!Object.hasOwn(AUTHORITATIVE_THIS_OR_THAT_ROUNDS, rawRoundKey)) {
        visualPreferences.quarantinedRounds.push({
          roundId: sanitizePromptValue(rawRoundKey, 64),
          promptId: null,
          reason: "unknown_round_id"
        });
      }
    }
    for (const [roundId, roundDef] of Object.entries(AUTHORITATIVE_THIS_OR_THAT_ROUNDS)) {
      if (conflictRoundIds.has(roundId)) {
        visualPreferences.quarantinedRounds.push({ roundId, promptId: roundDef.promptId, reason: "merge_or_clock_conflict" });
        continue;
      }
      const rec = roundsObj[roundId];
      if (!rec || typeof rec !== "object" || rec.state !== "answered" || !["A", "B", "both", "neither"].includes(rec.choice)) {
        continue;
      }
      const verRes = resolveServerRoundVersion(roundDef, rec, isCanonical ? styleProfileOrLegacy : null);
      if (!verRes.ok) {
        visualPreferences.quarantinedRounds.push({
          roundId,
          promptId: roundDef.promptId,
          reason: verRes.reason,
          rawSemanticsVersion: verRes.rawSemanticsVersion ?? (rec.semanticsVersion ?? null),
          rawDefinitionVersion: verRes.rawDefinitionVersion ?? (rec.definitionVersion ?? null)
        });
        continue;
      }
      const explicitParamVal = getAnswered(roundDef.proposedParameterId, { includeAcceptedInferred: false });
      if (explicitParamVal !== undefined) {
        visualPreferences.supersededSignals.push({
          roundId,
          promptId: roundDef.promptId,
          choice: rec.choice,
          parameterId: roundDef.proposedParameterId,
          semanticsVersion: verRes.semanticsVersion,
          reason: "superseded_by_explicit_parameter"
        });
        continue;
      }
      const optForConflict = rec.choice === "A" ? roundDef.optionA : rec.choice === "B" ? roundDef.optionB : null;
      if (optForConflict && optForConflict.conflictSessionTokens.some(tok => sessionTextTokens.includes(tok))) {
        visualPreferences.supersededSignals.push({
          roundId,
          promptId: roundDef.promptId,
          choice: rec.choice,
          parameterId: roundDef.proposedParameterId,
          semanticsVersion: verRes.semanticsVersion,
          reason: "superseded_by_session_constraint"
        });
        continue;
      }
      if (rec.choice === "neither" && verRes.semanticsVersion === THIS_OR_THAT_SEMANTICS_VERSIONS.V2_NO_POSITIVE_INFERENCE) {
        visualPreferences.neutralRounds.push({
          roundId,
          promptId: roundDef.promptId,
          choice: "neither",
          proposedParameterId: roundDef.proposedParameterId,
          semanticsVersion: verRes.semanticsVersion,
          definitionVersion: verRes.definitionVersion,
          positiveTokens: [],
          avoidTokens: [],
          scoreEffect: "none"
        });
        continue;
      }
      const acceptedSug = isCanonical && Array.isArray(styleProfileOrLegacy.suggestions)
        ? styleProfileOrLegacy.suggestions.find(s => s && s.id === "sug_round_" + roundId && s.status === "accepted" && s.choice === rec.choice)
        : null;
      const acceptedParam = prefs[roundDef.proposedParameterId]?.state === "answered" && prefs[roundDef.proposedParameterId]?.provenance === "accepted_inferred";
      const isAccepted = Boolean(acceptedSug || acceptedParam);
      if (visualConsentMode === "review_first" && !isAccepted) {
        visualPreferences.pendingReview.push({
          roundId,
          promptId: roundDef.promptId,
          choice: rec.choice,
          semanticsVersion: verRes.semanticsVersion,
          proposedParameterId: roundDef.proposedParameterId
        });
        continue;
      }
      if (rec.choice === "A" || rec.choice === "B") {
        const chosenOpt = rec.choice === "A" ? roundDef.optionA : roundDef.optionB;
        visualPreferences.appliedSignals.push({
          roundId,
          promptId: roundDef.promptId,
          choice: rec.choice,
          proposedParameterId: roundDef.proposedParameterId,
          proposedValue: chosenOpt.proposedValue,
          label: chosenOpt.label,
          positiveTokens: [...chosenOpt.garmentTokens],
          avoidTokens: [...chosenOpt.avoidTokens],
          semanticsVersion: verRes.semanticsVersion,
          definitionVersion: verRes.definitionVersion,
          weight: 2,
          provenance: isAccepted ? "accepted_inferred" : "labeled_visual_suggestion"
        });
      } else if (rec.choice === "both") {
        visualPreferences.appliedSignals.push({
          roundId,
          promptId: roundDef.promptId,
          choice: "both",
          proposedParameterId: roundDef.proposedParameterId,
          proposedValue: "versatile_both",
          label: roundDef.title + ": open to both styles",
          positiveTokens: [...new Set([...roundDef.optionA.garmentTokens, ...roundDef.optionB.garmentTokens])],
          avoidTokens: [],
          semanticsVersion: verRes.semanticsVersion,
          definitionVersion: verRes.definitionVersion,
          weight: 1,
          provenance: "labeled_visual_suggestion"
        });
      } else if (rec.choice === "neither") {
        visualPreferences.appliedSignals.push({
          roundId,
          promptId: roundDef.promptId,
          choice: "neither",
          proposedParameterId: roundDef.proposedParameterId,
          proposedValue: "avoid_pair_extremes",
          label: roundDef.title + ": prefers neutral alternatives (legacy v1 soft-avoid)",
          positiveTokens: [],
          avoidTokens: [...new Set([...roundDef.optionA.garmentTokens.slice(0, 2), ...roundDef.optionB.garmentTokens.slice(0, 2)])],
          semanticsVersion: verRes.semanticsVersion,
          neitherSemantics: THIS_OR_THAT_SEMANTICS_VERSIONS.LEGACY_V1_SOFT_AVOID,
          definitionVersion: verRes.definitionVersion,
          weight: 0,
          provenance: "labeled_visual_suggestion"
        });
      }
    }
  }

  // Compile established P007 style directions (deterministic registry order) & separate P014 exploration directions
  // Retained P007 ref_* legacy photo cards stay distinct from explicit styleDirections.established and
  // any derived garment hypotheses are gated strictly through P119 visual inference consent/review rules.
  const styleDirections = {
    established: [],
    exploration: [],
    retainedLegacyReferenceCards: [],
    quarantinedIds: [],
    legacyOverCapReview: [],
    suppressedContradictions: [],
    keepCurrentActive: false
  };
  const excludedTokenSet = buildExcludedTokenSet({
    excludedColors,
    excludedMaterials,
    excludedBrands,
    excludedCategories
  });
  const higherPrecedenceTokens = [
    ...sessionTextTokens,
    ...explicitSilhouetteTokens,
    ...(explicitPatternToken ? [explicitPatternToken] : []),
    ...explicitAccessoryTokens
  ];
  const opposingForExploration = new Set();
  for (const tok of higherPrecedenceTokens) {
    for (const opp of (OPPOSING_SOFT_TOKEN_MAP[tok] || [])) opposingForExploration.add(opp);
  }

  const compileStyleList = (paramId, rawVal, capLimit, allowKeepCurrent, allowLegacyCards) => {
    if (rawVal === undefined || rawVal === null) return [];
    const rawList = Array.isArray(rawVal) ? rawVal : (typeof rawVal === "string" && rawVal.trim() ? [rawVal.trim()] : null);
    if (!rawList) {
      styleDirections.quarantinedIds.push({ parameterId: paramId, rawValue: typeof rawVal, reason: "invalid_style_container" });
      return [];
    }
    const valid = [];
    const seen = new Set();
    for (const entry of rawList) {
      if (typeof entry !== "string") {
        styleDirections.quarantinedIds.push({ parameterId: paramId, rawValue: sanitizePromptValue(String(entry), 64), reason: "untrusted_non_string_style_entry" });
        continue;
      }
      const cleanId = sanitizeUntrustedText(entry, 64);
      if (!cleanId || /https?:\/\/|data:image\//i.test(cleanId)) {
        styleDirections.quarantinedIds.push({ parameterId: paramId, rawValue: sanitizePromptValue(cleanId, 64), reason: "disallowed_url_or_empty_style_id" });
        continue;
      }
      const isDir = Object.hasOwn(AUTHORITATIVE_STYLE_DIRECTIONS, cleanId);
      const isLegacyCard = allowLegacyCards && Object.hasOwn(AUTHORITATIVE_PHOTO_CARDS, cleanId);
      const isLegacyExp = !allowLegacyCards && Object.hasOwn(AUTHORITATIVE_LEGACY_EXPLORATION_THEMES, cleanId);
      const isKeepCur = allowKeepCurrent && cleanId === "keep_current";
      if (!isDir && !isLegacyCard && !isLegacyExp && !isKeepCur) {
        styleDirections.quarantinedIds.push({
          parameterId: paramId,
          rawValue: sanitizePromptValue(cleanId, 64),
          reason: cleanId.startsWith("ref_") ? "unknown_photo_card_id" : (paramId === "P014" ? "unknown_exploration_style_id" : "unknown_style_direction_id")
        });
        continue;
      }
      if (!seen.has(cleanId)) {
        seen.add(cleanId);
        valid.push(cleanId);
      }
    }
    const nonKeepValid = valid.filter(id => id !== "keep_current");
    if (nonKeepValid.length > capLimit) {
      styleDirections.legacyOverCapReview.push({
        parameterId: paramId,
        count: nonKeepValid.length,
        cap: capLimit,
        retainedIds: [...valid],
        reason: "legacy_over_cap_retained_for_review"
      });
    }
    return valid;
  };

  const rawP007Val = getAnswered("P007", { includeAcceptedInferred: false });
  const p007Provenance = prefs.P007?.provenance || "explicit";
  const validP007Ids = compileStyleList("P007", rawP007Val, STYLE_PREFERENCE_CAPS.profileEstablished, false, true);
  const establishedEntries = [];
  const retainedLegacyCards = [];
  const establishedIdSet = new Set();
  const p007HasMergeConflict = isCanonical && Array.isArray(styleProfileOrLegacy.mergeConflicts)
    ? styleProfileOrLegacy.mergeConflicts.some(c => c?.parameterId === "P007")
    : false;
  for (const id of validP007Ids) {
    establishedIdSet.add(id);
    if (Object.hasOwn(AUTHORITATIVE_STYLE_DIRECTIONS, id)) {
      const dir = AUTHORITATIVE_STYLE_DIRECTIONS[id];
      const compiledTokens = scrubStyleTokens(dir.garmentSignals, {
        paramId: "P007",
        styleId: dir.id,
        excludedTokenSet,
        opposingTokens: null,
        suppressedContradictions: styleDirections.suppressedContradictions
      });
      establishedEntries.push({
        id: dir.id,
        order: dir.order,
        label: dir.label,
        plainLabel: dir.plainLabel,
        summary: dir.summary,
        garmentSignals: [...dir.garmentSignals],
        compiledTokens,
        legacyReferenceCard: false,
        provenance: p007Provenance
      });
    } else if (Object.hasOwn(AUTHORITATIVE_PHOTO_CARDS, id)) {
      const card = AUTHORITATIVE_PHOTO_CARDS[id];
      retainedLegacyCards.push({
        id: card.id,
        order: LEGACY_PHOTO_CARD_ORDER[id] || 299,
        label: card.textDescription,
        legacyReferenceCard: true,
        provenance: p007Provenance
      });
      const cardInf = AUTHORITATIVE_LEGACY_PHOTO_CARD_INFERENCES[id];
      if (!cardInf || visualConsentMode === "off") continue;
      if (p007HasMergeConflict) {
        visualPreferences.quarantinedRounds.push({
          roundId: null,
          cardId: card.id,
          promptId: "P007_legacy_card",
          reason: "merge_or_clock_conflict"
        });
        continue;
      }
      const explicitTargetVal = getAnswered(cardInf.proposedParameterId, { includeAcceptedInferred: false });
      if (explicitTargetVal !== undefined) {
        visualPreferences.supersededSignals.push({
          source: "legacy_photo_card",
          roundId: null,
          promptId: "P007_legacy_card",
          cardId: card.id,
          parameterId: cardInf.proposedParameterId,
          reason: "superseded_by_explicit_parameter"
        });
        continue;
      }
      if (cardInf.conflictSessionTokens.some(tok => sessionTextTokens.includes(tok))) {
        visualPreferences.supersededSignals.push({
          source: "legacy_photo_card",
          roundId: null,
          promptId: "P007_legacy_card",
          cardId: card.id,
          parameterId: cardInf.proposedParameterId,
          reason: "superseded_by_session_constraint"
        });
        continue;
      }
      // Per-card review_first acceptance for legacy P007 ref_* cards is held pending/unsupported;
      // raw or injected sug_card_* / source:"legacy_photo_card" entries never count as confirmation.
      if (visualConsentMode === "review_first") {
        visualPreferences.pendingReview.push({
          source: "legacy_photo_card",
          roundId: null,
          promptId: "P007_legacy_card",
          cardId: card.id,
          parameterId: "P007",
          proposedParameterId: cardInf.proposedParameterId,
          proposedValue: cardInf.proposedValue,
          label: cardInf.label,
          reviewStatus: "held_pending_unsupported"
        });
        continue;
      }
      const positiveTokens = scrubStyleTokens(cardInf.garmentTokens, {
        paramId: "P007",
        styleId: card.id,
        excludedTokenSet,
        opposingTokens: null,
        suppressedContradictions: styleDirections.suppressedContradictions
      });
      if (positiveTokens.length > 0) {
        visualPreferences.appliedSignals.push({
          source: "legacy_photo_card",
          roundId: null,
          promptId: "P007_legacy_card",
          cardId: card.id,
          choice: "liked_card",
          proposedParameterId: cardInf.proposedParameterId,
          proposedValue: cardInf.proposedValue,
          label: cardInf.label,
          positiveTokens,
          avoidTokens: [],
          semanticsVersion: null,
          definitionVersion: null,
          weight: 2,
          provenance: "labeled_visual_suggestion"
        });
      }
    }
  }
  establishedEntries.sort((a, b) => (a.order - b.order) || String(a.id).localeCompare(String(b.id)));
  retainedLegacyCards.sort((a, b) => (a.order - b.order) || String(a.id).localeCompare(String(b.id)));
  styleDirections.established = establishedEntries;
  styleDirections.retainedLegacyReferenceCards = retainedLegacyCards;

  const rawP014Val = getAnswered("P014", { includeAcceptedInferred: false });
  const p120Mode = getAnswered("P120", { includeAcceptedInferred: false });
  const validP014Ids = compileStyleList("P014", rawP014Val, STYLE_PREFERENCE_CAPS.exploration, true, false);
  styleDirections.keepCurrentActive = validP014Ids.includes("keep_current") || p120Mode === "familiar_only";
  if (!styleDirections.keepCurrentActive) {
    const explorationEntries = [];
    for (const id of validP014Ids) {
      if (id === "keep_current" || establishedIdSet.has(id)) continue;
      if (Object.hasOwn(AUTHORITATIVE_STYLE_DIRECTIONS, id)) {
        const dir = AUTHORITATIVE_STYLE_DIRECTIONS[id];
        const compiledTokens = scrubStyleTokens(dir.garmentSignals, {
          paramId: "P014",
          styleId: dir.id,
          excludedTokenSet,
          opposingTokens: opposingForExploration,
          suppressedContradictions: styleDirections.suppressedContradictions
        });
        explorationEntries.push({
          id: dir.id,
          order: dir.order,
          label: dir.label,
          plainLabel: dir.plainLabel,
          summary: dir.summary,
          garmentSignals: [...dir.garmentSignals],
          compiledTokens,
          legacyTheme: false,
          provenance: "exploration"
        });
      } else if (Object.hasOwn(AUTHORITATIVE_LEGACY_EXPLORATION_THEMES, id)) {
        const leg = AUTHORITATIVE_LEGACY_EXPLORATION_THEMES[id];
        const compiledTokens = scrubStyleTokens(leg.garmentSignals, {
          paramId: "P014",
          styleId: leg.id,
          excludedTokenSet,
          opposingTokens: opposingForExploration,
          suppressedContradictions: styleDirections.suppressedContradictions
        });
        explorationEntries.push({
          id: leg.id,
          order: leg.order,
          label: leg.label,
          plainLabel: leg.label,
          summary: leg.summary,
          garmentSignals: [...leg.garmentSignals],
          compiledTokens,
          legacyTheme: true,
          provenance: "exploration"
        });
      }
    }
    explorationEntries.sort((a, b) => (a.order - b.order) || String(a.id).localeCompare(String(b.id)));
    styleDirections.exploration = explorationEntries;
  }

  const resolveCanonicalLookId = rawToken => {
    if (typeof rawToken !== "string") return null;
    const clean = rawToken.trim();
    if (!clean || clean.length > 80 || /https?:\/\//i.test(clean)) return null;
    if (Object.hasOwn(AUTHORITATIVE_LOOK_EXPRESSIONS, clean)) return clean;
    const lower = clean.toLowerCase();
    if (Object.hasOwn(AUTHORITATIVE_LOOK_EXPRESSIONS, lower)) return lower;
    if (Object.hasOwn(LOOK_ALIAS_TO_ID, lower)) return LOOK_ALIAS_TO_ID[lower];
    return null;
  };

  const lookExpression = {
    state: "unknown",
    selected: [],
    collectionScope: toLowerArray(isCanonical ? getAnswered("P004") : (legacy.collectionScope ?? legacy.P004), 5),
    independentOfCollections: true,
    quarantinedIds: []
  };
  const rawLookSource = styleProfileOrLegacy?.lookExpression;
  let candidateLookIds = null;
  if (rawLookSource && typeof rawLookSource === "object" && !Array.isArray(rawLookSource)) {
    const prov = rawLookSource.provenance;
    const provAllowed = !prov || (["explicit", "onboarding", "accepted_inferred"].includes(prov) && !(visualConsentMode === "off" && prov === "accepted_inferred"));
    if (provAllowed && rawLookSource.state === "answered") {
      lookExpression.state = "answered";
      candidateLookIds = Array.isArray(rawLookSource.value) ? rawLookSource.value : (typeof rawLookSource.value === "string" ? [rawLookSource.value] : []);
    } else if (provAllowed && ["no_preference", "skipped"].includes(rawLookSource.state)) {
      lookExpression.state = rawLookSource.state;
    }
  } else if (!isCanonical && typeof legacy.look === "string" && legacy.look.trim()) {
    const legTrim = legacy.look.trim().toLowerCase();
    if (legTrim === "no preference" || legTrim === "no_preference") {
      lookExpression.state = "no_preference";
    } else {
      lookExpression.state = "answered";
      candidateLookIds = [legacy.look.trim()];
    }
  }
  if (Array.isArray(candidateLookIds)) {
    const seenLooks = new Set();
    const lookEntries = [];
    for (const rawEntry of candidateLookIds) {
      const lookId = resolveCanonicalLookId(rawEntry);
      if (!lookId) {
        lookExpression.quarantinedIds.push({ rawValue: sanitizePromptValue(String(rawEntry ?? ""), 64), reason: "unrecognized_or_collection_token" });
        continue;
      }
      if (seenLooks.has(lookId) || lookEntries.length >= STYLE_PREFERENCE_CAPS.exploration) continue;
      seenLooks.add(lookId);
      const spec = AUTHORITATIVE_LOOK_EXPRESSIONS[lookId];
      const compiledSignals = scrubStyleTokens(spec.garmentSignals, {
        paramId: "lookExpression",
        styleId: lookId,
        excludedTokenSet,
        opposingTokens: new Set(),
        suppressedContradictions: styleDirections.suppressedContradictions
      });
      lookEntries.push({
        id: spec.id,
        order: spec.order,
        label: spec.label,
        summary: spec.summary,
        garmentSignals: compiledSignals
      });
    }
    lookEntries.sort((a, b) => (a.order - b.order) || String(a.id).localeCompare(String(b.id)));
    lookExpression.selected = lookEntries;
    if (lookEntries.length === 0) lookExpression.state = "unknown";
  }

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
      sessionMaxCeiling,
      sessionSize,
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
      patternIntensity: explicitPatternToken,
      accessoryStyling: explicitAccessoryTokens,
      palette,
      occasion,
      climate
    },
    sessionPreferences: {
      fit: sessionPrefFit,
      colors: sessionPrefColors,
      tokens: sessionTextTokens
    },
    visualPreferences,
    styleDirections,
    lookExpression,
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

  // 2. Price caps (single-item ceiling P085, per-category cap P086, outfit budget P087, and session max)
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
    if (hard.sessionMaxCeiling !== null && hard.sessionMaxCeiling !== undefined && price > hard.sessionMaxCeiling) {
      reasons.push("exceeds_session_budget_max");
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
  // 8. Exact size & fail-closed size-system gate (P052-P056 and explicit session size)
  if (hard.sessionSize) {
    const candSize = String(candidate.size || "").trim().toLowerCase();
    if (!candSize || candSize !== hard.sessionSize.toLowerCase()) {
      reasons.push("session_size_mismatch:" + hard.sessionSize);
    }
  }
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
  const sessionPrefs = compiledContext?.sessionPreferences || {};
  const sessionFitTokens = toLowerArray(options.sessionIntent?.fit ?? sessionPrefs.fit ?? "", 4);
  const sessionTokens = [...new Set([...sessionFitTokens, ...(sessionPrefs.tokens || [])])];
  const establishedStyles = compiledContext?.styleDirections?.established || [];
  const explorationStyles = compiledContext?.styleDirections?.exploration || [];
  const appliedVisual = compiledContext?.visualPreferences?.consentMode === "off"
    ? []
    : (compiledContext?.visualPreferences?.appliedSignals || []);
  const kept = [];
  const rejected = [];

  for (const item of candidates) {
    const check = checkCandidateAgainstHardConstraints(item, compiledContext, options);
    if (!check.eligible) {
      rejected.push({ id: item?.id, reasons: check.reasons });
      continue;
    }

    let sessionScore = 0;
    let explicitSavedScore = 0;
    let inferredStyleScore = 0;
    let explorationScore = 0;
    const matchedSignals = [];
    const textBlob = [
      item.title,
      item.description,
      item.color,
      item.material,
      item.brand,
      item.fit,
      item.productType,
      item.slot,
      item.category,
      Array.isArray(item.tags) ? item.tags.join(" ") : ""
    ].filter(Boolean).join(" ").toLowerCase();

    // Tier 1: Explicit current-session constraints
    for (const sTok of sessionTokens) {
      if (sTok && matchesGarmentToken(textBlob, sTok)) {
        sessionScore += 6;
        matchedSignals.push({ source: "session", parameterId: "session", label: "Current request match: " + sTok });
      }
    }

    // Tier 2: Explicit saved preferences (canonical fields + established P007 style directions)
    for (const color of (soft.preferredColors || [])) {
      if (color && textBlob.includes(color)) {
        explicitSavedScore += 3;
        matchedSignals.push({ source: "canonical", parameterId: "P015", label: "Preferred color: " + color });
      }
    }
    for (const mat of (soft.preferredMaterials || [])) {
      if (mat && textBlob.includes(mat)) {
        explicitSavedScore += 3;
        matchedSignals.push({ source: "canonical", parameterId: "P063", label: "Preferred material: " + mat });
      }
    }
    for (const brand of (soft.preferredBrands || [])) {
      if (brand && String(item.brand || "").toLowerCase().includes(brand)) {
        explicitSavedScore += 4;
        matchedSignals.push({ source: "canonical", parameterId: "P081", label: "Preferred brand: " + brand });
      }
    }
    for (const arch of (soft.archetypes || [])) {
      if (arch && textBlob.includes(arch)) {
        explicitSavedScore += 2;
        matchedSignals.push({ source: "canonical", parameterId: "P001", label: "Style archetype: " + arch });
      }
    }
    if (soft.silhouette) {
      const silTokens = soft.silhouette.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
      if (silTokens.some(tok => matchesGarmentToken(textBlob, tok))) {
        explicitSavedScore += 4;
        matchedSignals.push({ source: "canonical", parameterId: "P009", label: "Explicit silhouette: " + soft.silhouette });
      }
    }
    if (soft.patternIntensity && matchesGarmentToken(textBlob, soft.patternIntensity)) {
      explicitSavedScore += 4;
      matchedSignals.push({ source: "canonical", parameterId: "P019", label: "Explicit pattern preference: " + soft.patternIntensity });
    }
    for (const acc of (soft.accessoryStyling || [])) {
      if (acc && matchesGarmentToken(textBlob, acc)) {
        explicitSavedScore += 4;
        matchedSignals.push({ source: "canonical", parameterId: "P075", label: "Explicit finishing detail: " + acc });
      }
    }
    for (const styleEntry of establishedStyles) {
      if ((styleEntry.compiledTokens || []).some(tok => matchesGarmentToken(textBlob, tok))) {
        explicitSavedScore += 2;
        matchedSignals.push({
          source: "established_style",
          parameterId: "P007",
          styleId: styleEntry.id,
          provenance: styleEntry.provenance || "explicit",
          label: "Established style: " + styleEntry.label
        });
      }
    }
    for (const lookEntry of (compiledContext?.lookExpression?.selected || [])) {
      if ((lookEntry.garmentSignals || []).some(tok => matchesGarmentToken(textBlob, tok))) {
        explicitSavedScore += 2;
        matchedSignals.push({
          source: "look_expression",
          parameterId: "lookExpression",
          lookId: lookEntry.id,
          label: "Look expression: " + lookEntry.label
        });
      }
    }

    // Tier 3: Consent-permitted inferred style signals from allowlisted This vs That choices and retained P007 ref_* photo cards
    for (const sig of appliedVisual) {
      const posHit = (sig.positiveTokens || []).some(tok => matchesGarmentToken(textBlob, tok));
      const avoidHit = (sig.avoidTokens || []).some(tok => matchesGarmentToken(textBlob, tok));
      if (sig.choice === "A" || sig.choice === "B" || sig.choice === "liked_card") {
        if (posHit && !avoidHit) {
          inferredStyleScore += sig.weight || 2;
          matchedSignals.push(
            sig.source === "legacy_photo_card"
              ? {
                  source: "legacy_photo_card",
                  cardId: sig.cardId,
                  promptId: sig.promptId,
                  choice: sig.choice,
                  parameterId: sig.proposedParameterId,
                  provenance: sig.provenance,
                  label: sig.label
                }
              : {
                  source: "this_vs_that",
                  roundId: sig.roundId,
                  promptId: sig.promptId,
                  choice: sig.choice,
                  parameterId: sig.proposedParameterId,
                  provenance: sig.provenance,
                  label: "From This vs That (" + sig.promptId + " · " + sig.label + ")"
                }
          );
        } else if (avoidHit) {
          inferredStyleScore -= 1;
        }
      } else if (sig.choice === "both" && posHit) {
        inferredStyleScore += 1;
        matchedSignals.push({
          source: "this_vs_that",
          roundId: sig.roundId,
          promptId: sig.promptId,
          choice: "both",
          parameterId: sig.proposedParameterId,
          provenance: sig.provenance,
          label: "From This vs That (" + sig.promptId + " · Both styles welcome)"
        });
      } else if (
        sig.choice === "neither" &&
        sig.neitherSemantics !== THIS_OR_THAT_SEMANTICS_VERSIONS.V2_NO_POSITIVE_INFERENCE &&
        avoidHit
      ) {
        inferredStyleScore -= 1;
      }
    }

    // Tier 4: Exploration directions (P014) — weaker and separately labeled
    for (const expEntry of explorationStyles) {
      if ((expEntry.compiledTokens || []).some(tok => matchesGarmentToken(textBlob, tok))) {
        explorationScore += 1;
        matchedSignals.push({
          source: "exploration",
          parameterId: "P014",
          styleId: expEntry.id,
          provenance: "exploration",
          label: "Exploration direction: " + expEntry.label
        });
      }
    }

    const savedStyleScore = explicitSavedScore + inferredStyleScore;
    kept.push({
      ...item,
      _sessionScore: sessionScore,
      _explicitSavedScore: explicitSavedScore,
      _inferredStyleScore: inferredStyleScore,
      _explorationScore: explorationScore,
      _savedStyleScore: savedStyleScore,
      _styleScore: sessionScore + savedStyleScore + explorationScore,
      _matchedStyleSignals: matchedSignals
    });
  }

  kept.sort((a, b) =>
    (b._sessionScore - a._sessionScore) ||
    (b._explicitSavedScore - a._explicitSavedScore) ||
    (b._inferredStyleScore - a._inferredStyleScore) ||
    (b._explorationScore - a._explorationScore) ||
    ((a.price || 0) - (b.price || 0)) ||
    String(a.id || "").localeCompare(String(b.id || ""))
  );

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
    if (hard.sessionMaxCeiling) {
      reasons.push("Within your $" + hard.sessionMaxCeiling + " session budget");
    }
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
    for (const sig of product._matchedStyleSignals.slice(0, 6)) {
      if (sig.source === "this_vs_that" || sig.source === "legacy_photo_card") {
        const provLabel = sig.provenance === "accepted_inferred" ? "accepted suggestion" : "labeled suggestion";
        reasons.push(sig.label + " (" + provLabel + ", " + sig.parameterId + ")");
      } else if (sig.source === "session") {
        reasons.push(sig.label);
      } else if (sig.source === "established_style") {
        reasons.push(sig.label + " (" + sig.parameterId + ")");
      } else if (sig.source === "exploration") {
        reasons.push("Exploration idea: " + sig.label.replace(/^Exploration direction:\s*/i, "") + " (exploratory, " + sig.parameterId + ")");
      } else if (sig.source === "look_expression") {
        reasons.push(sig.label);
      } else {
        reasons.push(sig.label + " (" + sig.parameterId + ")");
      }
    }
  }
  if (!reasons.length) {
    reasons.push("Matches your selected category and price constraints");
  }
  return reasons;
}

export function serializeStyleContextForPrompt(compiledContext, options = {}) {
  const ctx = compiledContext && typeof compiledContext === "object" ? compiledContext : {};
  const hard = ctx.hardConstraints || {};
  const soft = ctx.softPreferences || {};
  const session = ctx.sessionPreferences || {};
  const vis = ctx.visualPreferences || {};
  const dirs = ctx.styleDirections || {};
  const lookExpr = ctx.lookExpression || {};
  const maxPromptBytes = Number.isFinite(Number(options.maxPromptBytes)) && Number(options.maxPromptBytes) > 0
    ? Number(options.maxPromptBytes)
    : PROMPT_SERIALIZE_MAX_BYTES;
  const maxStyleSummaryBytes = Number.isFinite(Number(options.maxStyleSummaryBytes)) && Number(options.maxStyleSummaryBytes) > 0
    ? Number(options.maxStyleSummaryBytes)
    : STYLE_SUMMARY_MAX_BYTES;
  const diagnostics = [];

  const establishedStyles = (dirs.established || []).map(s => ({
    id: sanitizePromptValue(s.id, 64),
    label: sanitizePromptValue(s.label, 64),
    garmentSignals: (s.compiledTokens || []).slice(0, 3).map(v => sanitizePromptValue(v, 24))
  }));
  const explorationStyles = (dirs.exploration || []).map(s => ({
    id: sanitizePromptValue(s.id, 64),
    label: sanitizePromptValue(s.label, 64),
    garmentSignals: (s.compiledTokens || []).slice(0, 2).map(v => sanitizePromptValue(v, 24))
  }));
  const lookExpressions = (lookExpr.selected || []).map(l => ({
    id: sanitizePromptValue(l.id, 40),
    label: sanitizePromptValue(l.label, 48),
    garmentSignals: (l.garmentSignals || []).slice(0, 3).map(v => sanitizePromptValue(v, 24))
  }));

  const payload = {
    schemaVersion: "1.2.0",
    aiProcessingAuthorized: false,
    providerCalls: 0,
    imagesIncluded: 0,
    hardConstraints: {
      outfitBudget: hard.outfitBudget ?? null,
      itemCeiling: hard.itemCeiling ?? null,
      sessionMaxCeiling: hard.sessionMaxCeiling ?? null,
      sessionSize: hard.sessionSize ? sanitizePromptValue(hard.sessionSize, 40) : null,
      excludedColors: (hard.excludedColors || []).map(v => sanitizePromptValue(v, 30)),
      excludedMaterials: (hard.excludedMaterials || []).map(v => sanitizePromptValue(v, 30)),
      excludedCategories: (hard.excludedCategories || []).map(v => sanitizePromptValue(v, 30)),
      excludedBrands: (hard.excludedBrands || []).map(v => sanitizePromptValue(v, 40)),
      excludedRetailers: (hard.excludedRetailers || []).map(v => sanitizePromptValue(v, 40)),
      wantedCategories: (hard.wantedCategories || []).map(v => sanitizePromptValue(v, 24)),
      shippingMarket: sanitizePromptValue(hard.shippingMarket || "", 12)
    },
    sessionConstraints: {
      fit: (session.fit || []).map(v => sanitizePromptValue(v, 32)),
      colors: (session.colors || []).map(v => sanitizePromptValue(v, 32)),
      tokens: (session.tokens || []).map(v => sanitizePromptValue(v, 32))
    },
    softPreferences: {
      preferredColors: (soft.preferredColors || []).slice(0, 6).map(v => sanitizePromptValue(v, 24)),
      preferredMaterials: (soft.preferredMaterials || []).slice(0, 6).map(v => sanitizePromptValue(v, 24)),
      preferredBrands: (soft.preferredBrands || []).slice(0, 6).map(v => sanitizePromptValue(v, 32)),
      silhouette: sanitizePromptValue(soft.silhouette || "", 60),
      patternIntensity: sanitizePromptValue(soft.patternIntensity || "", 32)
    },
    styleSignalSummary: (establishedStyles.length || explorationStyles.length || lookExpressions.length || dirs.keepCurrentActive)
      ? {
          establishedStyles,
          explorationStyles,
          ...(lookExpressions.length ? { lookExpressions } : {}),
          keepCurrentActive: Boolean(dirs.keepCurrentActive),
          quarantinedCount: (dirs.quarantinedIds || []).length,
          suppressedContradictionCount: (dirs.suppressedContradictions || []).length
        }
      : null,
    visualPreferences: {
      consentMode: vis.consentMode || "off",
      appliedSignals: vis.consentMode === "off"
        ? []
        : (vis.appliedSignals || []).slice(0, 6).map(s => ({
            source: s.source || "this_vs_that",
            ...(s.cardId ? { cardId: sanitizePromptValue(s.cardId, 40) } : {}),
            roundId: s.roundId ?? null,
            promptId: s.promptId,
            choice: s.choice,
            semanticsVersion: s.semanticsVersion || null,
            proposedParameterId: s.proposedParameterId,
            proposedValue: sanitizePromptValue(s.proposedValue, 40),
            label: sanitizePromptValue(s.label, 80),
            positiveTokens: (s.positiveTokens || []).slice(0, 6).map(v => sanitizePromptValue(v, 24)),
            provenance: s.provenance
          }))
    },
    diagnostics
  };
  if (options.includeDelimitedUserNotes === true && ctx.delimitedUserNotes?.text) {
    payload.delimitedUserNotes = {
      dataOnly: true,
      instructionalAuthority: "none",
      text: sanitizePromptValue(ctx.delimitedUserNotes.text, 160)
    };
  }
  const measureBytes = obj => Buffer.byteLength(JSON.stringify(obj), "utf8");
  if (payload.delimitedUserNotes && measureBytes(payload) > maxPromptBytes) {
    delete payload.delimitedUserNotes;
    diagnostics.push("delimited_user_notes_omitted_for_budget");
  }
  if (
    payload.styleSignalSummary &&
    (measureBytes(payload.styleSignalSummary) > maxStyleSummaryBytes || measureBytes(payload) > maxPromptBytes)
  ) {
    // Never partially slice style signals inside the summary: omit whole and record diagnostic.
    payload.styleSignalSummary = null;
    diagnostics.push("style_signal_summary_omitted_whole_budget_exceeded");
  }
  if (payload.visualPreferences.appliedSignals.length > 0 && measureBytes(payload) > maxPromptBytes) {
    payload.visualPreferences.appliedSignals = [];
    diagnostics.push("visual_preferences_omitted_whole_budget_exceeded");
  }
  if (payload.softPreferences && measureBytes(payload) > maxPromptBytes) {
    payload.softPreferences = null;
    diagnostics.push("soft_preferences_omitted_whole_budget_exceeded");
  }
  const serializedText = JSON.stringify(payload);
  return {
    schemaVersion: "1.2.0",
    aiProcessingAuthorized: false,
    providerCalls: 0,
    imagesIncluded: 0,
    diagnostics: Object.freeze([...diagnostics]),
    payload,
    serializedText,
    byteLength: Buffer.byteLength(serializedText, "utf8")
  };
}
