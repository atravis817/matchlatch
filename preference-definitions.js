/* MATCHLATCH V1.2 Canonical Preference Registry (P001–P120) & Unlock Your Style (Q1–Q15)
 * Reconciled per SALLY-P001-P120-REGISTRY-CONTROL-CATALOG-MATRIX-OCT22.md:
 * - 12 categories x 10 parameters = 120 unique optional parameters (P001–P120)
 * - Capability distribution: 18 V (verified filter), 10 R (ranking), 23 C (context), 69 U (unsupported catalog attribute disclosed)
 * - 6 value states: unknown, answered, skipped, no_preference, not_applicable, clear
 * - Unlock Your Style: 10 core + up to 5 adaptive prompts (hard cap <= 15)
 * - Commerce photos: aiProcessingAuthorized: false, accessible garment alt text & text fallback
 */
(function (root) {
  "use strict";

  const VALUE_STATES = Object.freeze([
    "unknown",
    "answered",
    "skipped",
    "no_preference",
    "not_applicable",
    "clear"
  ]);

  const CAPABILITY_TIERS = Object.freeze({
    V: Object.freeze({
      code: "V",
      badge: "Used in your picks",
      detail: "Applied as a verified catalog filter when matching product metadata is present."
    }),
    R: Object.freeze({
      code: "R",
      badge: "Used in your picks",
      detail: "Used to rank eligible catalog pieces after hard filters."
    }),
    C: Object.freeze({
      code: "C",
      badge: "Styling context",
      detail: "Included in styling context and outfit assembly; not a standalone catalog SKU filter."
    }),
    U: Object.freeze({
      code: "U",
      badge: "Saved for your profile · limited catalog data",
      detail: "Saved to your profile for future coverage; current retailer feeds do not supply verified data to enforce this filter."
    })
  });

  const CATEGORIES = Object.freeze([
    { id: "style_direction", order: 1, title: "Style direction and shopping intent", description: "Occasions, wardrobe collections, reference looks, and overall silhouette." },
    { id: "color_pattern", order: 2, title: "Color and pattern", description: "Favorite palettes, avoided colors, neutrals, contrast, and pattern scale." },
    { id: "garment_details", order: 3, title: "Garment details", description: "Necklines, sleeves, collars, closures, pockets, and surface finish." },
    { id: "tops_layers", order: 4, title: "Tops and layers", description: "Top fit and length, knitwear weight, layering, and outerwear structure." },
    { id: "bottoms_onepiece", order: 5, title: "Bottoms and one-piece outfits", description: "Trouser leg shapes, rise, denim wash, skirts, and dress silhouettes." },
    { id: "fit_size", order: 6, title: "Fit and size", description: "Optional category-specific size systems and labels without body inference." },
    { id: "comfort_materials", order: 7, title: "Comfort, materials and care", description: "Comfort priorities, preferred or excluded fibers, wash care, and fabric feel." },
    { id: "shoes_bags_accessories", order: 8, title: "Shoes, bags and accessories", description: "Footwear categories, heel height, bag carry styles, and finishing touches." },
    { id: "value_constraints", order: 9, title: "Value and shopping constraints", description: "Item, category, and outfit budgets, brand preferences, and retailer exclusions." },
    { id: "practical_contexts", order: 10, title: "Practical contexts", description: "Shipping market, delivery deadlines, weather context, and dress-code rules." },
    { id: "wardrobe_compatibility", order: 11, title: "Wardrobe compatibility and purchase priorities", description: "Existing wardrobe anchors, gaps to fill, versatility, and sourcing disclosures." },
    { id: "coverage_personalization", order: 12, title: "Coverage and personalization controls", description: "Garment coverage preferences, selection priorities, never-show rules, and inference controls." }
  ]);

  const V_SET = new Set(["P003","P015","P016","P017","P052","P053","P054","P055","P056","P071","P080","P081","P082","P085","P086","P091","P094","P118"]);
  const R_SET = new Set(["P001","P005","P010","P012","P013","P062","P075","P083","P117","P120"]);
  const C_SET = new Set(["P002","P006","P007","P008","P011","P014","P034","P036","P060","P088","P095","P096","P097","P099","P101","P102","P103","P104","P105","P106","P107","P116","P119"]);

  function capabilityFor(id) {
    if (V_SET.has(id)) return "V";
    if (R_SET.has(id)) return "R";
    if (C_SET.has(id)) return "C";
    return "U";
  }

  // Commerce photo reference cards: rights-evidenced participating Shopify storefront imagery
  // with aiProcessingAuthorized: false and complete garment text equivalents.
  const PHOTO_REFERENCE_CARDS = Object.freeze({
    ref_minimal_crop: Object.freeze({
      id: "ref_minimal_crop",
      styleFamily: "minimal",
      title: "Clean minimal jersey & tailored line",
      imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/Gemini_Generated_Image_gxqvlagxqvlagxqv.png?v=1791808816",
      alt: "Three-quarter sleeve basalt jersey crop top paired with clean straight trousers.",
      textDescription: "Minimalist look: three-quarter sleeve dark jersey top with clean, unfussy lines.",
      merchantId: "pfcdgt-is.myshopify.com",
      rightsStatus: "verified_participating_storefront",
      aiProcessingAuthorized: false,
      hypothesisTags: Object.freeze([{ parameterId: "P009", value: "fitted", label: "You may like clean fitted shapes" }])
    }),
    ref_expressive_moto: Object.freeze({
      id: "ref_expressive_moto",
      styleFamily: "expressive",
      title: "Structured faux-leather outer layer",
      imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/GeneratedImageDecember07_2025-6_05PM_2d86b0a6-49fb-48bc-ad62-f53cf5b80d76.png?v=1791808815",
      alt: "Structured faux-leather cropped jacket over a simple base layer.",
      textDescription: "Expressive architectural look: structured faux-leather cropped jacket with defined shoulders.",
      merchantId: "pfcdgt-is.myshopify.com",
      rightsStatus: "verified_participating_storefront",
      aiProcessingAuthorized: false,
      hypothesisTags: Object.freeze([{ parameterId: "P037", value: "tailored", label: "You may like structured jackets" }])
    }),
    ref_relaxed_terry: Object.freeze({
      id: "ref_relaxed_terry",
      styleFamily: "relaxed",
      title: "Relaxed washed French terry",
      imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/Gemini_Generated_Image_ymj2hjymj2hjymj2.png?v=1791808821",
      alt: "Washed French terry stacked jogger trousers with a relaxed silhouette.",
      textDescription: "Relaxed everyday look: soft washed French terry joggers with easy movement.",
      merchantId: "pfcdgt-is.myshopify.com",
      rightsStatus: "verified_participating_storefront",
      aiProcessingAuthorized: false,
      hypothesisTags: Object.freeze([{ parameterId: "P009", value: "relaxed", label: "You may like relaxed silhouettes" }])
    }),
    ref_classic_flats: Object.freeze({
      id: "ref_classic_flats",
      styleFamily: "classic",
      title: "Polished classic black footwear",
      imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/shoes-premium-black-flats-1.jpg?v=1791899127",
      alt: "Minimal black flat shoes with a clean, understated profile.",
      textDescription: "Classic understated look: smooth black flats with minimal hardware.",
      merchantId: "pfcdgt-is.myshopify.com",
      rightsStatus: "verified_participating_storefront",
      aiProcessingAuthorized: false,
      hypothesisTags: Object.freeze([{ parameterId: "P075", value: "understated", label: "You may like understated finishing touches" }])
    }),
    ref_street_snapback: Object.freeze({
      id: "ref_street_snapback",
      styleFamily: "streetwear",
      title: "Streetwear cap & graphic statement",
      imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/G5-Snap-Back-Hat01.jpg?v=1791898958",
      alt: "Flat-billed snapback cap in black with crisp structured crown.",
      textDescription: "Streetwear look: structured flat-billed snapback cap with bold accessory presence.",
      merchantId: "pfcdgt-is.myshopify.com",
      rightsStatus: "verified_participating_storefront",
      aiProcessingAuthorized: false,
      hypothesisTags: Object.freeze([{ parameterId: "P075", value: "bold", label: "You may like statement accessories" }])
    }),
    ref_patterned_knit: Object.freeze({
      id: "ref_patterned_knit",
      styleFamily: "romantic",
      title: "Color-blocked & patterned knit",
      imageUrl: "https://cdn.shopify.com/s/files/1/0791/5749/3954/files/bamboo-sports-socks-medium-purple-black-bamboo-sports-bamboo-ski-snowboard-socks-4-03-013-01-01-13654058074167.jpg?v=1791898989",
      alt: "Patterned multi-tone bamboo rayon knit with contrasting geometric panels.",
      textDescription: "Patterned look: contrasting multi-tone knit motif with visible pattern detail.",
      merchantId: "pfcdgt-is.myshopify.com",
      rightsStatus: "verified_participating_storefront",
      aiProcessingAuthorized: false,
      hypothesisTags: Object.freeze([{ parameterId: "P019", value: "statement", label: "You may like patterned pieces" }])
    })
  });

  function def(id, category, label, description, controlType, options, extra = {}) {
    const cap = capabilityFor(id);
    const tier = CAPABILITY_TIERS[cap];
    const strength = extra.strength || (["P016","P064","P082","P084","P085","P086","P087","P091","P094","P100","P118"].includes(id) ? "hard" : "soft");
    return Object.freeze({
      id,
      key: id.toLowerCase(),
      schemaVersion: "v1.2",
      category,
      categoryId: category,
      label,
      description,
      controlType, // "multi_select" | "single_select" | "range" | "size_picker" | "budget_cap" | "category_budgets" | "rank_list" | "exclusions" | "photo_refs" | "text_tags" | "date"
      options: Object.freeze(Array.isArray(options) ? options : []),
      maxSelect: extra.maxSelect || (controlType === "single_select" ? 1 : 10),
      ordered: Boolean(extra.ordered),
      strength,
      hardConstraint: strength === "hard",
      scopeType: extra.scopeType || "global",
      applicableCategory: extra.applicableCategory || null,
      legacyField: extra.legacyField || null,
      onboardingPromptId: extra.onboardingPromptId || null,
      capability: cap,
      usedInPicks: cap === "V" || cap === "R",
      capabilityBadge: tier.badge,
      limitationDisclosure: tier.detail
    });
  }

  const RAW_DEFINITIONS = [
    // 1. Style direction and shopping intent (P001–P010)
    def("P001", "style_direction", "Primary occasions", "What you dress for most often; drives occasion ranking.", "multi_select", ["everyday","work","weekend","evening","occasion","active","travel"], { maxSelect: 3, legacyField: "occasion", onboardingPromptId: "Q1" }),
    def("P002", "style_direction", "Current shopping mission", "Focus for your current session unless saved explicitly.", "single_select", ["refresh_basics","one_outfit","replace_a_piece","explore","custom"], { scopeType: "session" }),
    def("P003", "style_direction", "Wanted product categories", "Catalog garment categories you want to browse or prioritize.", "multi_select", ["shirt","pants","jacket","shoes","hat","scarf","watch","belt","socks"], { maxSelect: 9 }),
    def("P004", "style_direction", "Collection scope", "Catalog collections to explore without gender inference.", "multi_select", ["womenswear","menswear","unisex","mix_all","no_preference"], { maxSelect: 5, legacyField: "look", onboardingPromptId: "Q2" }),
    def("P005", "style_direction", "Formality level", "Preferred formality from very casual to formal.", "single_select", ["very_casual","casual","smart_casual","business_casual","formal","depends"]),
    def("P006", "style_direction", "Outfit coordination", "How closely pieces in an outfit should coordinate.", "single_select", ["matching","tonal","contrasting","freely_mixed"], { legacyField: "coordination" }),
    def("P007", "style_direction", "Favorite reference looks", "Selected licensed outfit reference cards; garment attributes remain separate hypotheses until confirmed.", "photo_refs", Object.keys(PHOTO_REFERENCE_CARDS), { maxSelect: 6, onboardingPromptId: "Q3" }),
    def("P008", "style_direction", "Disliked reference looks", "Dismissed outfit reference cards; never treats a model's appearance as an exclusion.", "photo_refs", Object.keys(PHOTO_REFERENCE_CARDS), { maxSelect: 6 }),
    def("P009", "style_direction", "Overall silhouette", "Broad outfit volume and shape preference (confirmed directly in Feel You).", "multi_select", ["fitted","straight","relaxed","oversized","mixed_volume"], { maxSelect: 5, legacyField: "fit" }),
    def("P010", "style_direction", "Visual simplicity", "Decorative complexity from clean minimal to richly detailed.", "single_select", ["clean","mostly_clean","balanced","detailed","statement"], { legacyField: "aesthetic" }),

    // 2. Color and pattern (P011–P020)
    def("P011", "color_pattern", "Contrast level", "Color contrast across an assembled outfit.", "single_select", ["low","medium","high","depends"]),
    def("P012", "color_pattern", "Era influences", "Styling era references without age inference.", "multi_select", ["contemporary","70s_inspired","80s_inspired","90s_inspired","Y2K_inspired","timeless","custom"]),
    def("P013", "color_pattern", "Trend appetite", "Preference for established staples versus newer trends.", "single_select", ["established_staples","occasional_trends","experimental","depends"]),
    def("P014", "color_pattern", "Exploration direction", "Style themes to try next or keep close to your current style.", "multi_select", ["keep_current","minimal_architectural","relaxed_workwear","classic_tailored","expressive_color","street_utility"], { maxSelect: 4, onboardingPromptId: "Q14" }),
    def("P015", "color_pattern", "Favorite color families", "Named color families and accessible swatches you reach for.", "multi_select", ["neutrals","earth_tones","pastels","jewel_tones","brights","monochrome","mixed","black","navy","olive","white","gray"], { maxSelect: 8, legacyField: "palette", onboardingPromptId: "Q5" }),
    def("P016", "color_pattern", "Avoided colors", "Named color exclusions applied when verified color metadata exists (synced with P118).", "multi_select", ["black","white","navy","blue","gray","green","olive","red","brown","beige","silver","gold","pink","yellow","orange","purple"], { strength: "hard" }),
    def("P017", "color_pattern", "Preferred neutrals", "Core neutral colors for foundational wardrobe pieces.", "multi_select", ["black","navy","gray","cream","white","brown","taupe","custom"]),
    def("P018", "color_pattern", "Accent colors", "Colors welcomed in small details or accessories.", "multi_select", ["red","cobalt","emerald","mustard","burgundy","pastel_blue","silver","gold","custom"]),
    def("P019", "color_pattern", "Pattern intensity", "Solid, subtle, or statement pattern density (confirmed directly in Feel You).", "single_select", ["solid","subtle","statement","mixed","depends"]),
    def("P020", "color_pattern", "Pattern families", "Specific pattern motifs you enjoy wearing.", "multi_select", ["stripes","checks","florals","geometric","abstract","animal_inspired","other"]),

    // 3. Garment details (P021–P030)
    def("P021", "garment_details", "Pattern scale", "Scale of motifs on patterned garments.", "single_select", ["small","medium","large","mixed"]),
    def("P022", "garment_details", "Visible branding", "Logo and wordmark prominence.", "single_select", ["none","subtle","statement","no_preference"]),
    def("P023", "garment_details", "Surface finish", "Fabric luster and surface sheen.", "single_select", ["matte","satin","glossy","mixed"]),
    def("P024", "garment_details", "Texture appearance", "Visible surface texture of garments.", "multi_select", ["smooth","ribbed","cable_knit","quilted","woven","other"]),
    def("P025", "garment_details", "Neckline preferences", "Preferred necklines for tops and dresses.", "multi_select", ["crew","v_neck","scoop","square","high_neck","collared","other"], { applicableCategory: "shirt" }),
    def("P026", "garment_details", "Sleeve length", "Preferred sleeve lengths.", "multi_select", ["sleeveless","short","elbow","three_quarter","long"], { applicableCategory: "shirt" }),
    def("P027", "garment_details", "Sleeve shape", "Sleeve cut and construction.", "multi_select", ["straight","fitted","relaxed","puff","bell","other"], { applicableCategory: "shirt" }),
    def("P028", "garment_details", "Collar style", "Collar construction on shirts and jackets.", "multi_select", ["no_collar","pointed","band","spread","lapel","other"], { applicableCategory: "shirt" }),
    def("P029", "garment_details", "Fastening preference", "Garment closure types without asking medical reasons.", "multi_select", ["pull_on","buttons","zip","snaps","ties","hook_and_loop"]),
    def("P030", "garment_details", "Pocket preference", "Functional pocket priority on garments and bags.", "single_select", ["essential_functional","useful","no_preference"]),

    // 4. Tops and layers (P031–P040)
    def("P031", "tops_layers", "Top fit", "Fit preference specifically for tops.", "single_select", ["fitted","regular","relaxed","oversized"], { applicableCategory: "shirt" }),
    def("P032", "tops_layers", "Top length", "Hem length for shirts and tops.", "multi_select", ["cropped","waist","hip","longline"], { applicableCategory: "shirt" }),
    def("P033", "tops_layers", "Hem shape", "Bottom hem cut on tops and tunics.", "multi_select", ["straight","curved","asymmetric","other"], { applicableCategory: "shirt" }),
    def("P034", "tops_layers", "Tucking style", "How you usually wear tops with bottoms.", "single_select", ["usually_untucked","half_tuck","full_tuck","varies"], { applicableCategory: "shirt" }),
    def("P035", "tops_layers", "Knit weight", "Gauge and thickness for sweaters and knitwear.", "multi_select", ["fine","midweight","chunky","varies"], { applicableCategory: "shirt" }),
    def("P036", "tops_layers", "Layering preference", "Number of layers in assembled outfits.", "single_select", ["minimal","light_layers","multiple_layers"]),
    def("P037", "tops_layers", "Jacket structure", "Internal tailoring and shoulder structure on jackets.", "single_select", ["soft","lightly_structured","tailored"], { applicableCategory: "jacket" }),
    def("P038", "tops_layers", "Outerwear length", "Length of coats and jackets.", "multi_select", ["waist","hip","thigh","knee","long"], { applicableCategory: "jacket" }),
    def("P039", "tops_layers", "Hood preference", "Preference for hoods on outerwear and tops.", "single_select", ["prefer","avoid","removable","no_preference"], { applicableCategory: "jacket" }),
    def("P040", "tops_layers", "Shoulder styling", "Garment shoulder construction tags only.", "multi_select", ["natural","dropped","structured","statement"], { applicableCategory: "jacket" }),

    // 5. Bottoms and one-piece outfits (P041–P050)
    def("P041", "bottoms_onepiece", "Trouser leg shape", "Cut of trousers and jeans through the leg.", "multi_select", ["skinny","slim","straight","tapered","wide","flared"], { applicableCategory: "pants" }),
    def("P042", "bottoms_onepiece", "Rise preference", "Waist rise on trousers, jeans, and skirts.", "single_select", ["low","mid","high","varies"], { applicableCategory: "pants" }),
    def("P043", "bottoms_onepiece", "Trouser length", "Hem break and length on trousers.", "multi_select", ["cropped","ankle","full","extra_long"], { applicableCategory: "pants" }),
    def("P044", "bottoms_onepiece", "Waistband construction", "Waistband closure and adjustability.", "multi_select", ["fixed","elastic","drawstring","adjustable"], { applicableCategory: "pants" }),
    def("P045", "bottoms_onepiece", "Denim wash", "Preferred denim shade and finish.", "multi_select", ["dark","mid","light","black","white","colored","raw"], { applicableCategory: "pants" }),
    def("P046", "bottoms_onepiece", "Denim distressing", "Level of distressing or wear detail on denim.", "single_select", ["none","light","pronounced","no_preference"], { applicableCategory: "pants" }),
    def("P047", "bottoms_onepiece", "Shorts length", "Inseam style for shorts.", "multi_select", ["short","mid_thigh","above_knee","knee","longer"], { applicableCategory: "pants" }),
    def("P048", "bottoms_onepiece", "Skirt length", "Preferred skirt lengths.", "multi_select", ["mini","knee","midi","maxi"], { applicableCategory: "pants" }),
    def("P049", "bottoms_onepiece", "Skirt shape", "Silhouette for skirts.", "multi_select", ["straight","a_line","pleated","flowing","fitted"], { applicableCategory: "pants" }),
    def("P050", "bottoms_onepiece", "Dress or jumpsuit silhouette", "Cut for one-piece outfits.", "multi_select", ["shift","fitted","wrap","fit_and_flare","flowing","straight"], { applicableCategory: "shirt" }),

    // 6. Fit and size (P051–P060)
    def("P051", "fit_size", "Dress or jumpsuit length", "Hemline length for dresses and jumpsuits.", "multi_select", ["short","knee","midi","full"], { applicableCategory: "shirt" }),
    def("P052", "fit_size", "Top size", "Size system and label for shirts and tops (never converted across systems without chart evidence).", "size_picker", ["XS","S","M","L","XL","XXL","3XL","4XL","5XL","6XL"], { applicableCategory: "shirt", legacyField: "topSize", onboardingPromptId: "Q11" }),
    def("P053", "fit_size", "Bottom size", "Size system and label for trousers, jeans, and bottoms.", "size_picker", ["XS","S","M","L","XL","XXL","28","30","32","34","36","38","40","42"], { applicableCategory: "pants", legacyField: "bottomSize", onboardingPromptId: "Q11" }),
    def("P054", "fit_size", "Dress size", "Size system and label for dresses and one-pieces.", "size_picker", ["XS","S","M","L","XL","XXL","2","4","6","8","10","12","14","16"], { applicableCategory: "shirt", legacyField: "dressSize", onboardingPromptId: "Q11" }),
    def("P055", "fit_size", "Outerwear size", "Size system and label for coats and jackets.", "size_picker", ["XS","S","M","L","XL","XXL","3XL","38","40","42","44","46"], { applicableCategory: "jacket", legacyField: "suitJacketSize", onboardingPromptId: "Q11" }),
    def("P056", "fit_size", "Shoe size", "Region/system and label for footwear.", "size_picker", ["5","6","7","7.5","8","8.5","9","9.5","10","10.5","11","12","13","14"], { applicableCategory: "shoes", legacyField: "shoeSize", onboardingPromptId: "Q11" }),
    def("P057", "fit_size", "Shoe width", "Width label for supported footwear ranges.", "single_select", ["narrow","standard","wide","extra_wide","brand_specific"], { applicableCategory: "shoes", legacyField: "shoeWidth", onboardingPromptId: "Q11" }),
    def("P058", "fit_size", "Trouser inseam option", "Published garment inseam or short/regular/long label.", "single_select", ["short","regular","long","28 in","30 in","32 in","34 in","36 in"], { applicableCategory: "pants", legacyField: "inseam", onboardingPromptId: "Q11" }),
    def("P059", "fit_size", "Preferred length range", "Garment proportion range (petite, regular, tall) without stature inference.", "single_select", ["petite","regular","tall","brand_specific","no_preference"], { onboardingPromptId: "Q11" }),
    def("P060", "fit_size", "Fit behavior by brand", "User-confirmed brand and category size overrides.", "text_tags", ["brand:category:size"]),

    // 7. Comfort, materials and care (P061–P070)
    def("P061", "comfort_materials", "Movement allowance", "Ease of movement alongside category fit.", "single_select", ["close_fit","everyday_room","generous_movement"]),
    def("P062", "comfort_materials", "Comfort priorities", "Unordered comfort qualities you value all day (up to 3 in onboarding).", "multi_select", ["soft","breathable","stretchy","lightweight","structured","easy_to_move_in","no_strong_preference"], { maxSelect: 3, ordered: false, onboardingPromptId: "Q7" }),
    def("P063", "comfort_materials", "Preferred fibers", "Fibers to prioritize when composition is provided.", "multi_select", ["cotton","linen","wool","silk","cashmere","tencel_lyocell","recycled_synthetics","blends","custom"]),
    def("P064", "comfort_materials", "Excluded fibers or materials", "Strict material exclusions requiring verified composition evidence (synced with P118; never asks health or religious reasons).", "multi_select", ["wool","silk","leather","down","fur","polyester","acrylic","nylon","spandex_elastane","nickel_metal"], { strength: "hard" }),
    def("P065", "comfort_materials", "Fabric weight", "Fabric weight preference where reliable tags exist.", "single_select", ["light","medium","heavy","seasonal"]),
    def("P066", "comfort_materials", "Washing preference", "Care method that works for your routine.", "single_select", ["machine_wash_priorities","happy_to_hand_wash","dry_cleaning_is_fine","no_preference"], { onboardingPromptId: "Q13" }),
    def("P067", "comfort_materials", "Ironing tolerance", "Preference for low-wrinkle or iron-free care.", "single_select", ["avoid_ironing","occasional","comfortable_ironing"]),
    def("P068", "comfort_materials", "Drying preference", "Drying care requirement.", "single_select", ["tumble_dry_suitable","line_dry_fine","no_preference"]),
    def("P069", "comfort_materials", "Stretch preference", "Desired garment stretch.", "single_select", ["no_stretch","slight","moderate","high"]),
    def("P070", "comfort_materials", "Fabric feel exclusions", "Surface feel exclusions applied where verified texture tags exist.", "multi_select", ["rough","clingy","stiff","fuzzy","sheer_unlined","custom"]),

    // 8. Shoes, bags and accessories (P071–P080)
    def("P071", "shoes_bags_accessories", "Footwear categories", "Types of shoes to include in discovery.", "multi_select", ["trainers","flats","loafers","boots","sandals","heels","formal_shoes","other"], { applicableCategory: "shoes" }),
    def("P072", "shoes_bags_accessories", "Heel height", "Flat or maximum heel height for footwear.", "single_select", ["flat_only","low_under_1_5in","medium_under_2_5in","high_welcome","no_preference"], { applicableCategory: "shoes" }),
    def("P073", "shoes_bags_accessories", "Shoe fastening", "Closure style for footwear.", "multi_select", ["slip_on","laces","buckles","zip","straps"], { applicableCategory: "shoes" }),
    def("P074", "shoes_bags_accessories", "Toe shape", "Toe box shape for shoes and boots.", "multi_select", ["round","almond","pointed","square","open"], { applicableCategory: "shoes" }),
    def("P075", "shoes_bags_accessories", "Accessory styling", "Finishing-touch direction (confirmed directly in Feel You).", "multi_select", ["understated","polished","sporty","bold","vintage_inspired","custom"]),
    def("P076", "shoes_bags_accessories", "Bag capacity", "Carry capacity when verified bag dimensions exist.", "single_select", ["essentials","daily_carry","laptop_13in","laptop_16in","overnight"]),
    def("P077", "shoes_bags_accessories", "Bag carry style", "Strap and carry configuration.", "multi_select", ["crossbody","shoulder","handheld","backpack","waist"]),
    def("P078", "shoes_bags_accessories", "Jewelry scale", "Scale of watches and jewelry accents.", "single_select", ["delicate","medium","statement","varies"], { applicableCategory: "watch" }),
    def("P079", "shoes_bags_accessories", "Metal finish", "Visible hardware and jewelry tone.", "multi_select", ["gold_tone","silver_tone","rose_tone","mixed","non_metal"]),
    def("P080", "shoes_bags_accessories", "Accessory categories", "Accessory slots to include in outfit completion.", "multi_select", ["hat","scarf","watch","belt","socks","jewelry","bags","eyewear","none"]),

    // 9. Value and shopping constraints (P081–P090)
    def("P081", "value_constraints", "Favorite brands", "Brands to prioritize in ranking without excluding other matches.", "text_tags", ["Emporio Armani","Hugo Boss","Michael Kors","Gucci","Diesel","Burberry","Tommy Hilfiger","Guess","Marc Jacobs","Versace"], { legacyField: "preferredBrands" }),
    def("P082", "value_constraints", "Excluded brands", "Hard brand exclusions (synced with P118).", "text_tags", ["Emporio Armani","Hugo Boss","Michael Kors","Gucci","Diesel","Burberry","Tommy Hilfiger","Guess","Marc Jacobs","Versace"], { strength: "hard" }),
    def("P083", "value_constraints", "Retailer preferences", "Participating retailers to prioritize in ranking.", "text_tags", ["MATCHLATCH","pfcdgt-is.myshopify.com"]),
    def("P084", "value_constraints", "Excluded retailers", "Explicit retailer exclusions (synced with P118).", "text_tags", [], { strength: "hard" }),
    def("P085", "value_constraints", "General item budget cap", "Maximum price per single item with currency (does not replace outfit cap).", "budget_cap", ["USD"], { strength: "hard", onboardingPromptId: "Q8" }),
    def("P086", "value_constraints", "Category budget caps", "Per-category maximum price overrides in your selected currency.", "category_budgets", ["shirt","pants","jacket","shoes","hat","scarf","watch","belt","socks"], { strength: "hard" }),
    def("P087", "value_constraints", "Outfit budget cap", "Maximum merchandise total for a complete multi-piece outfit.", "budget_cap", ["USD"], { strength: "hard", legacyField: "budget" }),
    def("P088", "value_constraints", "Price flexibility", "Whether slightly higher-priced alternatives may be shown separately without relaxing hard caps.", "single_select", ["strict_no_flexibility","up_to_10_percent_labelled","up_to_20_percent_labelled"]),
    def("P089", "value_constraints", "Discount preference", "How verified retailer sale offers are treated after style matching.", "single_select", ["full_price_fine","prioritize_verified_sale","verified_sale_only"]),
    def("P090", "value_constraints", "Product condition", "New or pre-owned preference where condition metadata is supplied.", "single_select", ["new_only","pre_owned_welcome","either"]),

    // 10. Practical contexts (P091–P100)
    def("P091", "practical_contexts", "Shipping market", "Destination country/region for purchasability checks without requiring a street address.", "single_select", ["US","CA","GB","EU"], { strength: "hard" }),
    def("P092", "practical_contexts", "Delivery deadline", "Optional arrival date for a current shopping task; requires retailer-confirmed transit evidence.", "date", [], { scopeType: "task" }),
    def("P093", "practical_contexts", "Return-policy priority", "Preference for flexible or free return policies where verified.", "single_select", ["flexible_returns_preferred","free_returns_preferred","no_preference"]),
    def("P094", "practical_contexts", "Availability preference", "Current stock state requirement.", "single_select", ["in_stock_now_only","preorders_acceptable","restock_suggestions_acceptable"], { strength: "hard" }),
    def("P095", "practical_contexts", "Weather context", "Manual weather and temperature context; never uses location tracking.", "multi_select", ["warm","cool","cold","variable","wet","dry","no_preference"], { legacyField: "climate", onboardingPromptId: "Q12" }),
    def("P096", "practical_contexts", "Indoor or outdoor balance", "Setting balance for practical layering.", "single_select", ["mainly_indoor","mainly_outdoor","mixed"]),
    def("P097", "practical_contexts", "Day-to-day activity", "Movement profile for garment functionality without occupation or health inference.", "single_select", ["mostly_sitting","mixed_movement","frequent_walking","other"]),
    def("P098", "practical_contexts", "Packability", "Wrinkle resistance and folding ease for travel tasks.", "single_select", ["not_important","useful","essential_for_trip"]),
    def("P099", "practical_contexts", "Layer removal needs", "Preference for easily removable outer or mid layers.", "single_select", ["prefer_removable_layers","no_preference"]),
    def("P100", "practical_contexts", "Dress-code constraints", "Permitted or required garment features for an occasion without asking employer or religion.", "multi_select", ["collared_shirt_required","closed_toe_shoes_required","no_denim","no_athletic_wear","blazer_or_jacket_required","custom"], { strength: "hard" }),

    // 11. Wardrobe compatibility and purchase priorities (P101–P110)
    def("P101", "wardrobe_compatibility", "Existing anchor colors", "Colors already common in your closet for easy coordination.", "multi_select", ["black","navy","charcoal","white","cream","olive","camel","denim_blue","brown"]),
    def("P102", "wardrobe_compatibility", "Existing anchor pieces", "Short descriptions of pieces you already own and build around.", "text_tags", ["navy blazer","white leather trainers","straight dark jeans","black overcoat"]),
    def("P103", "wardrobe_compatibility", "Wardrobe gaps", "Categories or functional roles you want to fill next.", "multi_select", ["everyday_top","tailored_trouser","transitional_jacket","versatile_shoes","occasion_layer","accessories"]),
    def("P104", "wardrobe_compatibility", "Duplicate tolerance", "Whether to avoid pieces similar to your owned wardrobe.", "single_select", ["avoid_near_duplicates","useful_basics_okay","no_preference"]),
    def("P105", "wardrobe_compatibility", "Repeat-wear preference", "Preference for a compact capsule versus high outfit variety.", "single_select", ["few_versatile_outfits","varied_looks","balance"]),
    def("P106", "wardrobe_compatibility", "Mix-and-match priority", "How interchangeable new pieces should be across outfits.", "single_select", ["low","medium","high"]),
    def("P107", "wardrobe_compatibility", "Statement-piece balance", "How many focal pieces an outfit should include.", "single_select", ["none","one_focal_piece","several","depends"]),
    def("P108", "wardrobe_compatibility", "Season-spanning preference", "Year-round weight versus seasonal specialization.", "single_select", ["year_round_pieces","seasonal_specialization","no_preference"]),
    def("P109", "wardrobe_compatibility", "Repairability priority", "Preference for documented repairability or replaceable parts.", "single_select", ["prefer_repairable","no_preference"]),
    def("P110", "wardrobe_compatibility", "Material sourcing priorities", "Specific documented disclosures (recycled content, certified fibers) when evidenced.", "multi_select", ["documented_recycled_content","certified_organic_natural","traceable_wool_down","no_preference"]),

    // 12. Coverage and personalization controls (P111–P120)
    def("P111", "coverage_personalization", "Neckline coverage preference", "Preferred neckline height without inferring personal reasons.", "single_select", ["higher","medium","lower","varies"]),
    def("P112", "coverage_personalization", "Arm coverage preference", "Preferred sleeve coverage by occasion.", "single_select", ["covered","partly_covered","uncovered","varies"]),
    def("P113", "coverage_personalization", "Leg coverage preference", "Preferred leg coverage by occasion.", "single_select", ["covered","partly_covered","uncovered","varies"]),
    def("P114", "coverage_personalization", "Sheerness preference", "Fabric opacity preference.", "single_select", ["opaque_only","lined_sheer_acceptable","sheer_acceptable","varies"]),
    def("P115", "coverage_personalization", "Cutout preference", "Preference regarding garment cutouts.", "single_select", ["avoid","subtle","welcome","varies"]),
    def("P116", "coverage_personalization", "Explanation detail", "How much styling reasoning to display with recommendations.", "single_select", ["brief_reasons","detailed_reasoning","minimal_explanation"]),
    def("P117", "coverage_personalization", "Selection priorities", "Ranked priorities (up to 3) used for soft ranking after hard constraints.", "rank_list", ["comfort","fit","price","versatility","originality","material_preferences","longevity"], { maxSelect: 3, ordered: true, onboardingPromptId: "Q15" }),
    def("P118", "coverage_personalization", "Never-show rules", "Canonical exclusion editor (colors, materials, categories, brands, retailers, plus unclassified custom text).", "exclusions", ["color:red","color:yellow","material:wool","material:leather","category:hat","category:watch","brand:example"], { strength: "hard", onboardingPromptId: "Q10" }),
    def("P119", "coverage_personalization", "Inferred-preference use", "Controls whether style suggestions from photo choices are off, shown for review first, or applied with labels.", "single_select", ["off","review_first","use_labeled_suggestions"]),
    def("P120", "coverage_personalization", "Discovery mix", "Balance between familiar preferences and new style directions within hard constraints.", "single_select", ["familiar_only","mostly_familiar","balanced_exploration","adventurous"])
  ];

  const DEFINITIONS = Object.freeze(RAW_DEFINITIONS);
  const BY_ID = Object.freeze(Object.fromEntries(DEFINITIONS.map(d => [d.id, d])));

  // Exact 15-prompt Unlock Your Style flow (10 core + up to 5 adaptive, hard cap <= 15)
  const ONBOARDING_PROMPTS = Object.freeze([
    Object.freeze({
      id: "Q1",
      number: 1,
      phase: "core",
      parameterId: "P001",
      kind: "chips",
      usesPhoto: false,
      title: "What are you dressing for most?",
      subtitle: "Pick up to three occasions, or skip to explore right away.",
      maxSelect: 3,
      ordered: false,
      options: Object.freeze([
        { id: "everyday", label: "Everyday" },
        { id: "work", label: "Work" },
        { id: "weekend", label: "Relaxed weekends" },
        { id: "evening", label: "Nights out" },
        { id: "occasion", label: "Occasions" },
        { id: "active", label: "Active days" },
        { id: "travel", label: "Travel" }
      ])
    }),
    Object.freeze({
      id: "Q2",
      number: 2,
      phase: "core",
      parameterId: "P004",
      kind: "chips",
      usesPhoto: false,
      title: "Which wardrobes should we explore?",
      subtitle: "Select any collections you want to browse. We never infer gender from your choice.",
      maxSelect: 5,
      ordered: false,
      options: Object.freeze([
        { id: "womenswear", label: "Womenswear" },
        { id: "menswear", label: "Menswear" },
        { id: "unisex", label: "Unisex" },
        { id: "mix_all", label: "Mix across collections" },
        { id: "no_preference", label: "No preference" }
      ])
    }),
    Object.freeze({
      id: "Q3",
      number: 3,
      phase: "core",
      parameterId: "P007",
      kind: "photo_moodboard",
      usesPhoto: true,
      title: "Which looks feel most like you?",
      subtitle: "Pick up to three outfit styles, or none yet. Choosing a look selects the clothing style, never the person wearing it.",
      maxSelect: 3,
      ordered: false,
      cards: Object.freeze([
        PHOTO_REFERENCE_CARDS.ref_minimal_crop,
        PHOTO_REFERENCE_CARDS.ref_classic_flats,
        PHOTO_REFERENCE_CARDS.ref_relaxed_terry,
        PHOTO_REFERENCE_CARDS.ref_street_snapback,
        PHOTO_REFERENCE_CARDS.ref_expressive_moto,
        PHOTO_REFERENCE_CARDS.ref_patterned_knit
      ])
    }),
    Object.freeze({
      id: "Q4",
      number: 4,
      phase: "core",
      parameterId: "P007",
      roundId: "q4_shape",
      proposedParameterId: "P009",
      kind: "this_or_that",
      usesPhoto: true,
      title: "This or That: which shape feels more you?",
      subtitle: "Compare clean fitted lines with a relaxed silhouette. Both, Neither, and Skip are equally valid.",
      optionA: Object.freeze({
        card: PHOTO_REFERENCE_CARDS.ref_minimal_crop,
        label: "Look A · Clean fitted / straight",
        proposedValue: "fitted"
      }),
      optionB: Object.freeze({
        card: PHOTO_REFERENCE_CARDS.ref_relaxed_terry,
        label: "Look B · Relaxed / easy volume",
        proposedValue: "relaxed"
      })
    }),
    Object.freeze({
      id: "Q5",
      number: 5,
      phase: "core",
      parameterId: "P015",
      kind: "color_chips",
      usesPhoto: false,
      title: "What colors do you reach for?",
      subtitle: "Named color families with accessible labels—never color swatches alone.",
      maxSelect: 7,
      ordered: false,
      options: Object.freeze([
        { id: "neutrals", label: "Neutrals (black, white, gray, navy)", swatch: "#2c3034" },
        { id: "earth_tones", label: "Earth tones (olive, camel, brown)", swatch: "#6b5b3e" },
        { id: "pastels", label: "Pastels (sage, soft blue, blush)", swatch: "#a8c0b0" },
        { id: "jewel_tones", label: "Jewel tones (emerald, burgundy, cobalt)", swatch: "#1f4e5b" },
        { id: "brights", label: "Brights (vivid red, yellow, electric blue)", swatch: "#c83e2b" },
        { id: "monochrome", label: "Monochrome (all-dark or tonal)", swatch: "#181818" },
        { id: "mixed", label: "Mixed palette", swatch: "#5a6670" }
      ])
    }),
    Object.freeze({
      id: "Q6",
      number: 6,
      phase: "core",
      parameterId: "P007",
      roundId: "q6_pattern",
      proposedParameterId: "P019",
      kind: "this_or_that",
      usesPhoto: true,
      title: "This or That: clean or patterned?",
      subtitle: "One paired comparison—solid surfaces versus visible pattern motifs.",
      optionA: Object.freeze({
        card: PHOTO_REFERENCE_CARDS.ref_minimal_crop,
        label: "Look A · Mostly solid & clean",
        proposedValue: "solid"
      }),
      optionB: Object.freeze({
        card: PHOTO_REFERENCE_CARDS.ref_patterned_knit,
        label: "Look B · Clearly patterned",
        proposedValue: "statement"
      })
    }),
    Object.freeze({
      id: "Q7",
      number: 7,
      phase: "core",
      parameterId: "P062",
      kind: "chips",
      usesPhoto: false,
      title: "What feels comfortable all day?",
      subtitle: "Pick up to three qualities in any order (unranked).",
      maxSelect: 3,
      ordered: false,
      options: Object.freeze([
        { id: "soft", label: "Soft against skin" },
        { id: "breathable", label: "Breathable" },
        { id: "stretchy", label: "Stretchy" },
        { id: "lightweight", label: "Lightweight" },
        { id: "structured", label: "Structured support" },
        { id: "easy_to_move_in", label: "Easy to move in" },
        { id: "no_strong_preference", label: "No strong preference" }
      ])
    }),
    Object.freeze({
      id: "Q8",
      number: 8,
      phase: "core",
      parameterId: "P085",
      kind: "budget",
      usesPhoto: false,
      title: "What is a comfortable starting budget per item?",
      subtitle: "Choose a per-item maximum and currency, or select Set later.",
      currencies: Object.freeze(["USD", "GBP", "EUR", "CAD"])
    }),
    Object.freeze({
      id: "Q9",
      number: 9,
      phase: "core",
      parameterId: "P007",
      roundId: "q9_details",
      proposedParameterId: "P075",
      kind: "this_or_that",
      usesPhoto: true,
      title: "This or That: quiet details or a statement?",
      subtitle: "Compare understated finishing touches with bold statement accessories.",
      optionA: Object.freeze({
        card: PHOTO_REFERENCE_CARDS.ref_classic_flats,
        label: "Look A · Quiet, understated details",
        proposedValue: "understated"
      }),
      optionB: Object.freeze({
        card: PHOTO_REFERENCE_CARDS.ref_street_snapback,
        label: "Look B · Bold statement details",
        proposedValue: "bold"
      })
    }),
    Object.freeze({
      id: "Q10",
      number: 10,
      phase: "core",
      parameterId: "P118",
      kind: "exclusions",
      usesPhoto: false,
      title: "Anything you never want in your picks?",
      subtitle: "Optional checklist of hard exclusions plus custom notes, or choose None for now.",
      options: Object.freeze([
        { id: "color:red", label: "Avoid red" },
        { id: "color:yellow", label: "Avoid yellow" },
        { id: "material:wool", label: "No wool (requires verified composition)" },
        { id: "material:leather", label: "No leather (requires verified composition)" },
        { id: "material:polyester", label: "No polyester (requires verified composition)" },
        { id: "category:hat", label: "No hats" },
        { id: "category:watch", label: "No watches" }
      ])
    }),
    Object.freeze({
      id: "Q11",
      number: 11,
      phase: "adaptive",
      parameterId: "P052",
      kind: "single_category_size",
      usesPhoto: false,
      requiresExplicitCategory: true,
      title: "Which size should we start with for your main category?",
      subtitle: "Shown only when you have an explicit garment category. One category selector with Unsure allowed—never inferred from photos.",
      categoryMap: Object.freeze({
        shirt: { parameterId: "P052", label: "Tops & shirts", systems: ["Unisex alpha", "Women's alpha", "Men's alpha"], sizes: ["XS", "S", "M", "L", "XL", "XXL", "3XL", "Unsure"] },
        pants: { parameterId: "P053", label: "Trousers & bottoms", systems: ["Unisex alpha", "Waist (in)", "Women's numeric"], sizes: ["XS", "S", "M", "L", "XL", "28", "30", "32", "34", "36", "Unsure"] },
        jacket: { parameterId: "P055", label: "Outerwear & jackets", systems: ["Unisex alpha", "US chest (in)"], sizes: ["XS", "S", "M", "L", "XL", "XXL", "38", "40", "42", "44", "Unsure"] },
        shoes: { parameterId: "P056", label: "Shoes & footwear", systems: ["US men's", "US women's", "EU", "UK"], sizes: ["6", "7", "8", "8.5", "9", "9.5", "10", "10.5", "11", "12", "36", "37", "38", "39", "40", "41", "42", "43", "44", "45", "46", "Unsure"] },
        dress: { parameterId: "P054", label: "Dresses & one-pieces", systems: ["Unisex alpha", "US numeric"], sizes: ["XS", "S", "M", "L", "XL", "4", "6", "8", "10", "12", "Unsure"] }
      })
    }),
    Object.freeze({
      id: "Q12",
      number: 12,
      phase: "adaptive",
      parameterId: "P095",
      kind: "chips",
      usesPhoto: false,
      title: "What kind of weather are you dressing for?",
      subtitle: "Manual climate chips—no location permission is ever requested.",
      maxSelect: 4,
      ordered: false,
      options: Object.freeze([
        { id: "warm", label: "Warm" },
        { id: "cool", label: "Cool" },
        { id: "cold", label: "Cold" },
        { id: "variable", label: "Variable layers" },
        { id: "wet", label: "Wet / rain-ready" },
        { id: "dry", label: "Dry" },
        { id: "no_preference", label: "No preference" }
      ])
    }),
    Object.freeze({
      id: "Q13",
      number: 13,
      phase: "adaptive",
      parameterId: "P066",
      kind: "chips",
      usesPhoto: false,
      title: "How much outfit care works for you?",
      subtitle: "Choose your preferred care level.",
      maxSelect: 1,
      ordered: false,
      options: Object.freeze([
        { id: "machine_wash_priorities", label: "Machine-wash priorities" },
        { id: "happy_to_hand_wash", label: "Happy to hand wash" },
        { id: "dry_cleaning_is_fine", label: "Dry cleaning is fine" },
        { id: "no_preference", label: "No preference" }
      ])
    }),
    Object.freeze({
      id: "Q14",
      number: 14,
      phase: "adaptive",
      parameterId: "P014",
      kind: "photo_exploration",
      usesPhoto: true,
      title: "What would you like to try next?",
      subtitle: "Optional styling directions with garment text equivalents, or keep close to your current style.",
      maxSelect: 2,
      ordered: false,
      options: Object.freeze([
        { id: "keep_current", label: "Keep close to my current style", card: null, textEquivalent: "Stay close to my established wardrobe preferences." },
        { id: "minimal_architectural", label: "Minimal architectural lines", card: PHOTO_REFERENCE_CARDS.ref_minimal_crop, textEquivalent: "Clean, high-contrast minimal silhouettes." },
        { id: "expressive_color", label: "Structured statement outer layers", card: PHOTO_REFERENCE_CARDS.ref_expressive_moto, textEquivalent: "Defined outerwear and bolder texture combinations." },
        { id: "relaxed_workwear", label: "Relaxed everyday comfort", card: PHOTO_REFERENCE_CARDS.ref_relaxed_terry, textEquivalent: "Soft French terry and easy movement." }
      ])
    }),
    Object.freeze({
      id: "Q15",
      number: 15,
      phase: "adaptive",
      parameterId: "P117",
      kind: "rank",
      usesPhoto: false,
      title: "What should lead when we choose?",
      subtitle: "Rank up to three priorities in order. Hard exclusions and budgets always stay hard regardless of ranking.",
      maxSelect: 3,
      ordered: true,
      options: Object.freeze([
        { id: "comfort", label: "Comfort" },
        { id: "fit", label: "Fit" },
        { id: "price", label: "Price" },
        { id: "versatility", label: "Versatility" },
        { id: "originality", label: "Originality" },
        { id: "material_preferences", label: "Material preferences" },
        { id: "longevity", label: "Longevity" }
      ])
    })
  ]);

  function getDefinition(id) {
    return BY_ID[id] || null;
  }

  function getByCategory(categoryId) {
    return DEFINITIONS.filter(d => d.category === categoryId);
  }

  function resolveOnboardingPrompts(profile = {}, entryCategory = "") {
    const core = ONBOARDING_PROMPTS.filter(p => p.phase === "core");
    const explicitCat = String(entryCategory || "").trim() ||
      (Array.isArray(profile?.preferences?.P003?.value) && profile.preferences.P003.value[0]) || "";
    const hasValidQ11Cat = Boolean(explicitCat && ONBOARDING_PROMPTS[10].categoryMap[explicitCat]);
    const adaptive = ONBOARDING_PROMPTS.filter(p => {
      if (p.phase !== "adaptive") return false;
      if (p.id === "Q11") return hasValidQ11Cat;
      return true;
    });
    return {
      core,
      adaptive,
      allApplicable: [...core, ...adaptive].slice(0, 15),
      q11Category: hasValidQ11Cat ? explicitCat : null
    };
  }

  function tallyCapabilities() {
    const counts = { V: 0, R: 0, C: 0, U: 0, total: DEFINITIONS.length };
    for (const d of DEFINITIONS) counts[d.capability] = (counts[d.capability] || 0) + 1;
    return counts;
  }

  const PREFERENCES_BY_CATEGORY = Object.freeze(
    Object.fromEntries(CATEGORIES.map(c => [c.id, Object.freeze(DEFINITIONS.filter(d => d.category === c.id))]))
  );
  const CATEGORY_BY_ID = Object.freeze(Object.fromEntries(CATEGORIES.map(c => [c.id, c])));
  const PHOTO_REFERENCE_CARDS_LIST = Object.freeze(Object.values(PHOTO_REFERENCE_CARDS));
  const NORMALIZED_PROMPTS = Object.freeze(
    ONBOARDING_PROMPTS.map(p => Object.freeze({
      ...p,
      writesTo: Object.freeze(p.proposedParameterId ? [p.proposedParameterId] : [p.parameterId]),
      roundKey: p.roundId || null,
      controlType: p.kind === "this_or_that" ? "this_or_that" : p.kind === "budget" ? "currency_range" : p.kind === "single_category_size" ? "size_picker" : "multi_select"
    }))
  );

  const api = Object.freeze({
    SCHEMA_VERSION: "v1.2",
    QUESTIONNAIRE_VERSION: "v1.2",
    MAX_ONBOARDING_PROMPTS: 15,
    ONBOARDING_MAX_PROMPTS: 15,
    CORE_ONBOARDING_PROMPTS: 10,
    MAX_ADAPTIVE_PROMPTS: 5,
    VALUE_STATES,
    CAPABILITY_TIERS,
    CATEGORIES,
    PREFERENCE_CATEGORIES: CATEGORIES,
    CATEGORY_BY_ID,
    PHOTO_REFERENCE_CARDS,
    PHOTO_REFERENCE_CARDS_LIST,
    DEFINITIONS,
    PREFERENCE_REGISTRY: DEFINITIONS,
    BY_ID,
    PREFERENCE_BY_ID: BY_ID,
    PREFERENCES_BY_CATEGORY,
    CAPABILITY_SUMMARY: Object.freeze(tallyCapabilities()),
    ONBOARDING_PROMPTS: NORMALIZED_PROMPTS,
    getDefinition,
    getByCategory,
    resolveOnboardingPrompts,
    tallyCapabilities
  });

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.MatchlatchPreferenceDefinitions = api;
})(typeof window === "object" ? window : globalThis);
