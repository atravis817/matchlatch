/* MATCHLATCH V1.2 Canonical StyleProfile Store & Mutation Engine
 * Implements:
 * - Canonical 120-parameter StyleProfile (P001-P120) per authenticated owner
 * - 6 value states: unknown, answered, skipped, no_preference, not_applicable, clear
 * - Provenance hierarchy: explicit > onboarding > accepted_inferred > proposed_inferred > default
 * - Compare-and-Swap (CAS) expectedProfileVersion + field-level merge / 409 conflict detection
 * - Owner-bound idempotency keys & lost-ACK recovery queue with truthful storage durability receipts
 * - Canonical exclusion synchronization (P016, P064, P082, P084 <-> P118)
 * - Contradiction detection (preferred vs excluded colors/materials/brands/retailers)
 * - Unlock Your Style <=15 prompt session engine (10 core + up to 5 adaptive, Back/Skip/Resume)
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./preference-definitions.js"));
  } else {
    root.MatchlatchStyleProfileV12 = factory(root.MatchlatchPreferenceDefinitions);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (defs) {
  "use strict";

  if (!defs || !Array.isArray(defs.PREFERENCE_REGISTRY)) {
    throw new Error("MatchlatchPreferenceDefinitions must be loaded before style-profile-client.js");
  }

  const STORAGE_PREFIX = "matchlatch-style-profile-v12-";
  const PENDING_MUTATION_PREFIX = "matchlatch-style-pending-mut-v12-";
  const VALID_STATES = new Set(defs.VALUE_STATES);
  const VALID_INFERENCE_MODES = new Set(["review_first", "auto_apply_high_confidence", "off"]);

  const PROVENANCE_RANK = Object.freeze({
    default: 0,
    proposed_inferred: 1,
    accepted_inferred: 2,
    onboarding: 3,
    explicit: 4
  });

  // Never auto-apply inferred values to sizing, fit, budget, or hard exclusions (C24-04)
  const PROTECTED_FROM_AUTO_INFERENCE = new Set([
    ...defs.PREFERENCE_REGISTRY.filter(
      p => p.category === "fit_size" ||
           p.category === "value_constraints" ||
           p.strength === "hard" ||
           p.hardConstraint === true
    ).map(p => p.id),
    "P009", "P031", "P061", "P016", "P064", "P082", "P084", "P085", "P086", "P087", "P118"
  ]);

  const DEFAULT_Q11_CATEGORY_MAP = Object.freeze({
    shirt: "P052",
    pants: "P053",
    dress: "P054",
    jacket: "P055",
    shoes: "P056"
  });

  function nowIso() {
    return new Date().toISOString();
  }

  function stableStringify(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
    const keys = Object.keys(value).sort();
    return "{" + keys.map(k => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
  }

  function simpleHash(input) {
    const str = String(input || "");
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
  }

  function computeEtag(profileVersion, preferences) {
    return 'W/"v' + Number(profileVersion || 1) + "-" + simpleHash(stableStringify(preferences)) + '"';
  }

  function createDefaultParameterRecord(paramDef) {
    return {
      id: paramDef.id,
      state: "unknown",
      value: null,
      provenance: "default",
      confidence: null,
      updatedAt: null,
      updatedRevision: 0
    };
  }

  function createEmptyStyleProfile(ownerId = null) {
    const preferences = {};
    for (const paramDef of defs.PREFERENCE_REGISTRY) {
      preferences[paramDef.id] = createDefaultParameterRecord(paramDef);
    }
    const profileVersion = 1;
    return {
      schemaVersion: "1.2.0",
      questionnaireVersion: defs.QUESTIONNAIRE_VERSION || "v1.2",
      ownerId: ownerId || null,
      profileVersion,
      etag: computeEtag(profileVersion, preferences),
      curationCacheVersion: 1,
      inferenceMode: "review_first",
      updatedAt: nowIso(),
      preferences,
      thisOrThatRounds: {
        q4_shape: { choice: null, photoPairId: "pair_q4_silhouette", updatedAt: null },
        q6_pattern: { choice: null, photoPairId: "pair_q6_surface", updatedAt: null },
        q9_details: { choice: null, photoPairId: "pair_q9_finish", updatedAt: null }
      },
      suggestions: [],
      scopedOverrides: [],
      onboardingSession: {
        questionnaireVersion: defs.QUESTIONNAIRE_VERSION || "v1.2",
        status: "not_started", // not_started | in_progress | paused | completed
        displayedPromptIds: [],
        currentPromptIndex: 0,
        adaptiveUnlocked: false,
        primaryCategoryForQ11: null,
        startedAt: null,
        updatedAt: null,
        completedAt: null
      },
      idempotencyLedger: {}
    };
  }

  function sanitizeText(val, maxLen = 280) {
    return String(val == null ? "" : val).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLen);
  }

  function normalizeStringList(val, maxItems = 15, maxLen = 60) {
    const raw = Array.isArray(val)
      ? val
      : typeof val === "string" && val.trim()
        ? val.split(/[,;\n]+/)
        : [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      const clean = sanitizeText(item, maxLen);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= maxItems) break;
    }
    return out;
  }

  function validateAndNormalizeParameterValue(paramId, state, rawValue) {
    const paramDef = defs.PREFERENCE_BY_ID[paramId];
    if (!paramDef) {
      return { ok: false, error: "UNKNOWN_PARAMETER_ID", parameterId: paramId };
    }
    if (!VALID_STATES.has(state)) {
      return { ok: false, error: "INVALID_PARAMETER_STATE", parameterId: paramId, state };
    }
    if (state === "clear") {
      return { ok: true, state: "unknown", value: null };
    }
    if (state === "unknown" || state === "skipped" || state === "no_preference" || state === "not_applicable") {
      return { ok: true, state, value: null };
    }
    // state === "answered"
    if(['P085','P087'].includes(paramId)){
      if(!rawValue||typeof rawValue!=='object'||!Number.isFinite(rawValue.max)||rawValue.max<=0||!['USD','GBP','EUR','CAD'].includes(rawValue.currency)||rawValue.basis!==(paramId==='P085'?'item_merchandise':'outfit_merchandise'))return {ok:false,error:'EXPLICIT_BUDGET_CURRENCY_BASIS_REQUIRED'};
      return {ok:true,state:'answered',value:{max:rawValue.max,currency:rawValue.currency,basis:rawValue.basis}};
    }
    const type = paramDef.controlType;
    if (type === "single_select" || type === "date") {
      const s = sanitizeText(rawValue, 80);
      if (!s) return { ok: false, error: "EMPTY_SINGLE_SELECT", parameterId: paramId };
      return { ok: true, state: "answered", value: s };
    }
    if (type === "multi_select" || type === "chip_list" || type === "text_tags" || type === "exclusions" || type === "rank_list" || type === "photo_refs") {
      const maxItems = (paramId === "P007" || paramId === "P062" || paramId === "P117") ? (paramDef.maxSelect || 3) : 20;
      const list = normalizeStringList(rawValue, maxItems, 64);
      if (!list.length) return { ok: false, error: "EMPTY_LIST_VALUE", parameterId: paramId };
      return { ok: true, state: "answered", value: list };
    }
    if (type === "category_budgets") {
      if (rawValue && typeof rawValue === "object" && !Array.isArray(rawValue)) {
        const hasSlotKeys = Object.keys(rawValue).some(k => k !== "min" && k !== "max" && k !== "value");
        if (hasSlotKeys) {
          const outMap = {};
          for (const [slotKey, v] of Object.entries(rawValue)) {
            const cleanKey = sanitizeText(slotKey, 30).toLowerCase();
            const num = Number(v);
            if (cleanKey && Number.isFinite(num) && num > 0) {
              outMap[cleanKey] = Math.max(paramDef.min ?? 1, Math.min(paramDef.max ?? 10000, num));
            }
          }
          if (!Object.keys(outMap).length) {
            return { ok: false, error: "EMPTY_CATEGORY_BUDGETS", parameterId: paramId };
          }
          return { ok: true, state: "answered", value: outMap };
        }
      }
    }
    if (type === "slider" || type === "currency_range" || type === "budget_cap" || type === "category_budgets" || type === "range") {
      if (rawValue && typeof rawValue === "object" && !Array.isArray(rawValue)) {
        const min = Number(rawValue.min ?? rawValue.value ?? paramDef.min ?? 0);
        const max = Number(rawValue.max ?? rawValue.value ?? paramDef.max ?? 1000);
        if (!Number.isFinite(min) || !Number.isFinite(max)) {
          return { ok: false, error: "INVALID_RANGE_VALUE", parameterId: paramId };
        }
        return {
          ok: true,
          state: "answered",
          value: {
            min: Math.max(paramDef.min ?? 0, Math.min(paramDef.max ?? 10000, Math.min(min, max))),
            max: Math.max(paramDef.min ?? 0, Math.min(paramDef.max ?? 10000, Math.max(min, max)))
          }
        };
      }
      const num = Number(rawValue);
      if (!Number.isFinite(num)) {
        return { ok: false, error: "INVALID_NUMERIC_VALUE", parameterId: paramId };
      }
      const clamped = Math.max(paramDef.min ?? 0, Math.min(paramDef.max ?? 10000, num));
      return { ok: true, state: "answered", value: clamped };
    }
    if (type === "toggle") {
      if (typeof rawValue === "boolean") {
        return { ok: true, state: "answered", value: rawValue };
      }
      const s = sanitizeText(rawValue, 40).toLowerCase();
      if (s === "true" || s === "yes" || s === "1" || s === "on") {
        return { ok: true, state: "answered", value: true };
      }
      if (s === "false" || s === "no" || s === "0" || s === "off") {
        return { ok: true, state: "answered", value: false };
      }
      return { ok: true, state: "answered", value: Boolean(rawValue) };
    }
    if (type === "this_or_that") {
      const s = sanitizeText(rawValue, 80);
      if (!s) return { ok: false, error: "EMPTY_THIS_OR_THAT", parameterId: paramId };
      return { ok: true, state: "answered", value: s };
    }
    if (type === "size_picker") {
      if (rawValue && typeof rawValue === "object" && !Array.isArray(rawValue)) {
        const system = sanitizeText(rawValue.system || "", 50);
        const size = sanitizeText(rawValue.size || "", 40);
        const category = sanitizeText(rawValue.category || "", 40);
        if (!size && !system) return { ok: false, error: "EMPTY_SIZE_PICKER", parameterId: paramId };
        return { ok: true, state: "answered", value: { ...(category ? { category } : {}), system, size } };
      }
      const s = sanitizeText(rawValue, 60);
      if (!s) return { ok: false, error: "EMPTY_SIZE_VALUE", parameterId: paramId };
      return { ok: true, state: "answered", value: s };
    }
    // short_text or fallback
    const text = sanitizeText(rawValue, 240);
    if (!text) return { ok: false, error: "EMPTY_TEXT_VALUE", parameterId: paramId };
    return { ok: true, state: "answered", value: text };
  }

  // Synchronize canonical exclusions (P016, P064, P082, P084 <-> P118)
  function synchronizeCanonicalExclusions(preferences, touchedIds, revision, timestamp) {
    const touched = new Set(touchedIds || []);
    const specificIds = ["P016", "P064", "P082", "P084"];
    const p118 = preferences.P118;
    if (!p118) return;

    const getList = id => {
      const rec = preferences[id];
      if (!rec || rec.state !== "answered") return [];
      return normalizeStringList(rec.value, 20, 64);
    };

    if (specificIds.some(id => touched.has(id)) && !touched.has("P118")) {
      // Rebuild P118 as union of specific exclusions + any non-prefixed/category custom items in P118
      const existingCustom = getList("P118").filter(
        item => !/^(color|material|brand|retailer):/i.test(item)
      );
      const combined = [
        ...getList("P016").map(c => "color:" + c.toLowerCase()),
        ...getList("P064").map(m => "material:" + m.toLowerCase()),
        ...getList("P082").map(b => "brand:" + b),
        ...getList("P084").map(r => "retailer:" + r),
        ...existingCustom
      ];
      const normalized = normalizeStringList(combined, 30, 64);
      preferences.P118 = {
        id: "P118",
        state: normalized.length ? "answered" : "unknown",
        value: normalized.length ? normalized : null,
        provenance: "explicit",
        confidence: null,
        updatedAt: timestamp,
        updatedRevision: revision
      };
    } else if (touched.has("P118")) {
      // Propagate prefixed entries from P118 back to P016, P064, P082, P084 if present
      const items = getList("P118");
      const byPrefix = { color: [], material: [], brand: [], retailer: [] };
      for (const entry of items) {
        const match = /^(color|material|brand|retailer):(.+)$/i.exec(entry);
        if (match) {
          byPrefix[match[1].toLowerCase()].push(match[2].trim());
        }
      }
      const mapping = [
        ["color", "P016"],
        ["material", "P064"],
        ["brand", "P082"],
        ["retailer", "P084"]
      ];
      for (const [prefix, targetId] of mapping) {
        if (byPrefix[prefix].length > 0 && !touched.has(targetId)) {
          const merged = normalizeStringList([...getList(targetId), ...byPrefix[prefix]], 15, 64);
          preferences[targetId] = {
            id: targetId,
            state: "answered",
            value: merged,
            provenance: "explicit",
            confidence: null,
            updatedAt: timestamp,
            updatedRevision: revision
          };
        }
      }
    }
  }

  function detectContradictions(profile) {
    const prefs = profile?.preferences || {};
    const getLowerSet = id => {
      const rec = prefs[id];
      if (!rec || rec.state !== "answered") return new Set();
      return new Set(normalizeStringList(rec.value, 25, 64).map(s => s.toLowerCase()));
    };
    const p118List = prefs.P118?.state === "answered" ? normalizeStringList(prefs.P118.value, 30, 64) : [];
    const p118ByType = { color: new Set(), material: new Set(), brand: new Set(), retailer: new Set(), raw: new Set() };
    for (const item of p118List) {
      const m = /^(color|material|brand|retailer):(.+)$/i.exec(item);
      if (m) p118ByType[m[1].toLowerCase()].add(m[2].trim().toLowerCase());
      else if (!/^category:/i.test(item)) p118ByType.raw.add(item.toLowerCase());
    }

    const pairs = [
      {
        type: "color",
        preferredId: "P015",
        excludedId: "P016",
        label: "Color contradiction: preferred color is also in Colors to avoid"
      },
      {
        type: "material",
        preferredId: "P063",
        excludedId: "P064",
        label: "Material contradiction: preferred fabric is also in Fabrics to avoid"
      },
      {
        type: "brand",
        preferredId: "P081",
        excludedId: "P082",
        label: "Brand contradiction: favorite brand is also in Brands to avoid"
      },
      {
        type: "retailer",
        preferredId: "P083",
        excludedId: "P084",
        label: "Retailer contradiction: preferred retailer is also in Retailers to avoid"
      }
    ];

    const contradictions = [];
    for (const pair of pairs) {
      const preferred = getLowerSet(pair.preferredId);
      const excluded = new Set([
        ...getLowerSet(pair.excludedId),
        ...p118ByType[pair.type],
        ...p118ByType.raw
      ]);
      const overlapping = [...preferred].filter(val => excluded.has(val));
      if (overlapping.length > 0) {
        contradictions.push({
          type: pair.type,
          preferredParameterId: pair.preferredId,
          excludedParameterId: pair.excludedId,
          overlappingValues: overlapping,
          message: pair.label + " (" + overlapping.join(", ") + "). Hard exclusions take safety precedence until resolved.",
          resolutionOptions: [
            { action: "keep_exclusion", label: "Keep exclusion (remove from preferred)" },
            { action: "allow_item", label: "Allow item (remove from exclusions)" }
          ]
        });
      }
    }
    return contradictions;
  }

  // Bi-directional mapping between Studio legacy fields and canonical P001-P120 (C24-01 / C24-02)
  const LEGACY_FIELD_TO_PARAM = Object.freeze({aesthetic:"P010",look:"P004",fit:"P009",palette:"P015",coordination:"P006",occasion:"P001",climate:"P095",topSize:"P052",bottomSize:"P053",dressSize:"P054",suitJacketSize:"P055",shoeSize:"P056",shoeWidth:"P057",inseam:"P058",budget:"P087",itemCeiling:"P085"});
  function mapCanonicalToLegacyStudio(profile, currentLegacy = {}) {
    const out={...currentLegacy},prefs=profile?.preferences||{};
    for(const [key,id] of Object.entries(LEGACY_FIELD_TO_PARAM)){
      if(['topSize','bottomSize','dressSize','suitJacketSize','shoeSize'].includes(key))continue;
      const rec=prefs[id]; if(!rec||!(rec.updatedRevision>0))continue;
      if(rec.state!=='answered'){out[key]='';continue;}
      const v=rec.value;
      if(['budget','itemCeiling'].includes(key)){out[key]=v&&typeof v==='object'&&v.currency==='USD'?String(v.max??''):'';continue;}
      // Never project item ceiling as outfit budget or a multi-answer into a false scalar answer.
      out[key]=Array.isArray(v)?v.slice():v;
    }
    for(const [id,sys,size] of [['P052','topSystem','topSize'],['P053','bottomSystem','bottomSize'],['P054','dressSystem','dressSize'],['P055','suitJacketSystem','suitJacketSize'],['P056','shoeSystem','shoeSize']]){
      const rec=prefs[id];if(!rec||!(rec.updatedRevision>0))continue;
      out[sys]=rec.state==='answered'&&typeof rec.value==='object'?rec.value.system||'':'';
      out[size]=rec.state==='answered'?(typeof rec.value==='object'?rec.value.size||'':rec.value):'';
    }
    // No generic notes parameter exists: retain original legacy text without assigning P120.
    return out;
  }

  function createStyleProfileStore(options = {}) {
    const storage = options.storage !== undefined ? options.storage : (typeof localStorage !== "undefined" ? localStorage : null);
    let currentOwnerId = null;
    let authGeneration = 1;
    let lastStoragePersisted = false;
    let currentAuthSwitch = null;
    let committedAuthHighWater = -1;
    let operationScope = null;
    const operationReceipts = new Map();
    const onboardingStartOperations = new Map();

    // Local revision high-water only; this is not a server/distributed CAS clock.
    function profileRevisionHighWater(...profiles) {
      let high = 1;
      const observe = value => {
        if (value === undefined || value === null) return;
        // Unusable local clocks must block further writes, not roll back to revision1.
        high = Number.isSafeInteger(value) && value >= 0 ? Math.max(high, value) : Number.MAX_SAFE_INTEGER;
      };
      for (const profile of profiles) {
        observe(profile?.profileVersion);
        for (const record of Object.values(profile?.preferences || {})) observe(record?.updatedRevision);
        for (const conflict of profile?.mergeConflicts || []) {
          observe(conflict?.local?.updatedRevision);
          observe(conflict?.remote?.updatedRevision);
        }
      }
      return high;
    }
    // Proposed local import envelope, not a server clock or owner-policy change.
    // The numeric jump bound requires focused independent contract review.
    function hasClockQuarantine(profile) {
      if(!profile||!Object.prototype.hasOwnProperty.call(profile,'quarantinedRemoteClocks'))return false;
      const marker=profile.quarantinedRemoteClocks;
      return !Array.isArray(marker)||marker.length>0;
    }
    const REMOTE_REVISION_JUMP_LIMIT = 1000000;
    function remoteClockWithinEnvelope(value, ceiling, allowZero = false) {
      return Number.isSafeInteger(value) && value >= (allowZero ? 0 : 1) && value <= ceiling;
    }
    let lastCloudQueueOk = true;
    let memoryProfiles = new Map();
    let historySnapshots = new Map(); // ownerId -> Map<version, preferencesClone>
    const listeners = new Set();

    function clone(obj) {
      return JSON.parse(JSON.stringify(obj));
    }

    function storageKeyFor(ownerId) {
      return ownerId ? STORAGE_PREFIX + ownerId : null;
    }

    function pendingKeyFor(ownerId) {
      return ownerId ? PENDING_MUTATION_PREFIX + ownerId : null;
    }

    function recordVersionSnapshot(ownerId, profile) {
      if (!ownerId || !profile) return;
      if (!historySnapshots.has(ownerId)) historySnapshots.set(ownerId, new Map());
      const map = historySnapshots.get(ownerId);
      map.set(profile.profileVersion, clone(profile.preferences));
      if (map.size > 25) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
      }
    }

    function loadProfileForOwner(ownerId) {
      if (!ownerId) return createEmptyStyleProfile(null);
      if (memoryProfiles.has(ownerId)) {
        return clone(memoryProfiles.get(ownerId));
      }
      if (storage) {
        try {
          const raw = storage.getItem(storageKeyFor(ownerId));
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object" && parsed.preferences) {
              const base = createEmptyStyleProfile(ownerId);
              const mergedPrefs = { ...base.preferences };
              for (const paramDef of defs.PREFERENCE_REGISTRY) {
                const incoming = parsed.preferences[paramDef.id];
                if (incoming && typeof incoming === "object" && VALID_STATES.has(incoming.state)) {
                  mergedPrefs[paramDef.id] = {
                    ...createDefaultParameterRecord(paramDef),
                    ...incoming,
                    id: paramDef.id
                  };
                }
              }
              const ver = profileRevisionHighWater(parsed, { preferences: mergedPrefs });
              const hydrated = {
                ...base,
                ...parsed,
                ownerId,
                profileVersion: ver,
                preferences: mergedPrefs,
                etag: computeEtag(ver, mergedPrefs)
              };
              memoryProfiles.set(ownerId, clone(hydrated));
              recordVersionSnapshot(ownerId, hydrated);
              return hydrated;
            }
          }
        } catch {}
      }
      const fresh = createEmptyStyleProfile(ownerId);
      memoryProfiles.set(ownerId, clone(fresh));
      recordVersionSnapshot(ownerId, fresh);
      return fresh;
    }

    function persistProfileForOwner(ownerId, profile) {
      if (ownerId!==currentOwnerId) return {storagePersisted:false};
      if (!ownerId) return { storagePersisted: false };
      const copy = clone(profile);
      memoryProfiles.set(ownerId, copy);
      recordVersionSnapshot(ownerId, copy);
      if (storage) {
        try {
          storage.setItem(storageKeyFor(ownerId), JSON.stringify(copy));
          lastStoragePersisted = true;
          return { storagePersisted: true };
        } catch {
          lastStoragePersisted = false;
          return { storagePersisted: false };
        }
      }
      const ok = false;
      lastStoragePersisted = ok;
      return { storagePersisted: ok };
    }

    function emitChange(profile, meta = {}) {
      const scope=captureScope();
      if(profile?.ownerId!==currentOwnerId||!currentOwnerId)return;
      meta={...meta,...scope};
      for (const fn of listeners) {
        try {
          if(scopeValid(scope)&&profile.ownerId===currentOwnerId)fn(clone(profile), meta);
        } catch {}
      }
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
        try {
          window.dispatchEvent(new CustomEvent("matchlatch:style-profile-v12", {
            detail: { profile: clone(profile), ...meta }
          }));
        } catch {}
      }
    }

    function captureScope(){return {ownerId:currentOwnerId,expectedOwnerId:currentOwnerId,expectedAuthGeneration:authGeneration,authSwitch:currentAuthSwitch};}
    function scopeValid(scope){return Boolean(scope&&currentOwnerId&&scope.expectedOwnerId===currentOwnerId&&(!scope.ownerId||scope.ownerId===currentOwnerId)&&scope.expectedAuthGeneration===authGeneration&&scope.authSwitch===currentAuthSwitch);}
    function denied(){return {ok:false,status:409,error:'AUTH_SCOPE_MISMATCH',storagePersisted:false,durable:false};}
    function scoped(fn,args,scope){if(!scopeValid(scope))return denied();
      if(!scope.operationId&&!args[0]?.idempotencyKey)return {ok:false,status:428,error:'OPERATION_ID_REQUIRED',durable:false};
      // Helper owner arguments must agree too; a valid B receipt never permits mutation of A.
      const ownerIndex=new Map([[recoverPendingMutations,0],[reviewSuggestion,2],[setScopedOverride,1],[promoteScopedOverrideToProfile,1],[resolveContradiction,2],[startOrResumeOnboarding,0],[goBackOnboardingPrompt,0],[decideAfterCoreTen,1],[pauseOrCompleteOnboarding,1],[syncFromLegacyStudio,1],[exportCloudProfilePayload,0],[importCloudProfilePayload,0],[queuePendingMutation,0],[clearPendingMutation,0]]).get(fn);
      if(ownerIndex!==undefined&&args[ownerIndex]!==undefined&&args[ownerIndex]!==currentOwnerId)return denied();const prior=operationScope;operationScope=scope;try{const res=fn(...args);
        if(!scopeValid(scope))return denied();
        if(res&&typeof res==='object'&&!Array.isArray(res)&&res.ok!==false){
          res.receipt=res.receipt||{ownerId:currentOwnerId,authGeneration,authSwitch:currentAuthSwitch,operationId:scope.operationId||args[0]?.idempotencyKey,localDisk:res.storagePersisted===true,sessionMemory:true,cloudQueued:false,serverCommitted:false,completeAccountRecovery:false};
          res.durable=false;
        }
        return res;
      }finally{operationScope=prior;}}
    function setOwner(ownerId, receipt) {
      if(!receipt||receipt.committed!==true||(receipt.user?.id||null)!==(ownerId||null)||!Number.isSafeInteger(receipt.authSwitch))return denied();
      if(receipt.authSwitch<committedAuthHighWater)return denied();
      committedAuthHighWater=receipt.authSwitch;
      const receiptChanged=receipt.authSwitch!==currentAuthSwitch;
      currentAuthSwitch=receipt.authSwitch;
      const nextOwner = ownerId ? String(ownerId) : null;
      const changed = nextOwner !== currentOwnerId || receiptChanged;
      currentOwnerId = nextOwner;
      if (changed) {
        authGeneration += 1;
      }
      const profile = loadProfileForOwner(currentOwnerId);
      if (changed) {
        emitChange(profile, { reason: "owner_switch", ownerId: currentOwnerId, authGeneration });
      }
      return profile;
    }

    function getProfile(ownerId = currentOwnerId) {
      if(ownerId!==currentOwnerId)return null;
      return loadProfileForOwner(ownerId);
    }

    // Core CAS mutation method
    function mutatePreferences(request = {}) {
      const scope=operationScope||request;
      if(!scopeValid(scope))return denied();
      if(request.ownerId!==undefined&&request.ownerId!==currentOwnerId)return denied();
      const targetOwner = request.ownerId !== undefined ? request.ownerId : currentOwnerId;
      if (!targetOwner) {
        return {
          ok: false,
          status: 401,
          error: "AUTH_REQUIRED",
          message: "Sign in to save personal style preferences."
        };
      }
      if (request.expectedAuthGeneration !== undefined &&
          request.expectedAuthGeneration !== null &&
          Number(request.expectedAuthGeneration) !== authGeneration) {
        return {
          ok: false,
          status: 409,
          error: "AUTH_GENERATION_MISMATCH",
          message: "Active account session changed before this draft could be submitted."
        };
      }

      const profile = loadProfileForOwner(targetOwner);
      if(profile.mergeConflicts?.length)return {ok:false,status:409,error:'CANONICAL_MERGE_CONFLICT',conflicts:clone(profile.mergeConflicts),durable:false};
      const idempotencyKey = String(request.idempotencyKey || scope.operationId || "").trim();
      if(!idempotencyKey)return {ok:false,status:428,error:"OPERATION_ID_REQUIRED",durable:false};
      const scopedIdempotencyKey = idempotencyKey ? targetOwner + ":" + idempotencyKey : "";
      const updates = Array.isArray(request.updates) ? request.updates : [];
      const payloadDigest = simpleHash(stableStringify({
        updates,
        thisOrThatRounds: request.thisOrThatRounds || null,
        inferenceMode: request.inferenceMode || null
      }));

      // 1. Check owner-bound idempotency ledger
      if (scopedIdempotencyKey && profile.idempotencyLedger && profile.idempotencyLedger[scopedIdempotencyKey]) {
        const previous = profile.idempotencyLedger[scopedIdempotencyKey];
        if (previous.payloadDigest !== payloadDigest) {
          return {
            ok: false,
            status: 422,
            error: "IDEMPOTENCY_PAYLOAD_MISMATCH",
            message: "Idempotency key was already used with a different mutation payload."
          };
        }
        // Retry actual unpersisted work rather than treating an in-memory ledger as a disk ACK.
        const retryReceipt=persistProfileForOwner(targetOwner,profile);
        const receipt={ownerId:targetOwner,authGeneration,authSwitch:currentAuthSwitch,idempotencyKey,payloadDigest,profileVersion:previous.profileVersion,localDisk:retryReceipt.storagePersisted,sessionMemory:true,cloudQueued:false,serverCommitted:false,completeAccountRecovery:false};
        operationReceipts.set(scopedIdempotencyKey,receipt);
        if(receipt.localDisk)clearPendingMutation(targetOwner,idempotencyKey);
        return {
          ok: true,
          status: 200,
          replayed: true,
          receipt,
          storagePersisted: receipt.localDisk,
          durable: false,
          profile: clone(profile),
          profileVersion: profile.profileVersion,
          etag: profile.etag,
          contradictions: detectContradictions(profile)
        };
      }

      // 2. Compare-and-Swap (CAS) concurrency check
      const expectedVersion = request.expectedProfileVersion !== undefined && request.expectedProfileVersion !== null
        ? Number(request.expectedProfileVersion)
        : profile.profileVersion;

      const conflicts = [];
      if (expectedVersion !== profile.profileVersion) {
        const baseSnapshot = historySnapshots.get(targetOwner)?.get(expectedVersion) || null;
        for (const item of updates) {
          const paramId = item?.parameterId || item?.id;
          const currentRec = profile.preferences[paramId];
          if (!currentRec) continue;
          const modifiedSinceExpected = currentRec.updatedRevision > expectedVersion;
          if (modifiedSinceExpected) {
            const sameValue = currentRec.state === item.state &&
              stableStringify(currentRec.value) === stableStringify(item.value);
            if (!sameValue) {
              conflicts.push({
                parameterId: paramId,
                label: defs.PREFERENCE_BY_ID[paramId]?.label || paramId,
                expectedProfileVersion: expectedVersion,
                currentProfileVersion: profile.profileVersion,
                baseValue: baseSnapshot?.[paramId] || null,
                serverValue: clone(currentRec),
                attemptedValue: { state: item.state, value: item.value ?? null }
              });
            }
          }
        }
        if (conflicts.length > 0) {
          return {
            ok: false,
            status: 409,
            error: "PROFILE_VERSION_CONFLICT",
            message: "One or more preferences were updated in another session. Review the conflicting fields to resolve.",
            conflicts,
            serverProfile: clone(profile),
            profileVersion: profile.profileVersion,
            etag: profile.etag
          };
        }
      }

      // 3. Validate all updates before mutating
      const timestamp = nowIso();
      const highWater = profileRevisionHighWater(profile);
      if (highWater >= Number.MAX_SAFE_INTEGER) return { ok: false, status: 409, error: "PROFILE_REVISION_EXHAUSTED", storagePersisted: false, durable: false };
      const nextVersion = highWater + 1;
      const nextPreferences = clone(profile.preferences);
      const touchedIds = [];

      for (const item of updates) {
        const paramId = item?.parameterId || item?.id;
        const incomingProvenance = item?.provenance || "explicit";
        if(!Object.hasOwn(PROVENANCE_RANK,incomingProvenance))return {ok:false,status:422,error:"INVALID_PROVENANCE"};
        const currentRec = nextPreferences[paramId];
        if (!currentRec) {
          return { ok: false, status: 400, error: "UNKNOWN_PARAMETER_ID", parameterId: paramId };
        }

        // Enforce provenance hierarchy: proposed_inferred cannot overwrite explicit/onboarding/accepted
        if (incomingProvenance === "proposed_inferred") {
          if (profile.inferenceMode === "off") continue;
          const confidence = Number(item.confidence ?? 0);
          const canAutoApply =
            profile.inferenceMode === "auto_apply_high_confidence" &&
            confidence >= 0.8 &&
            currentRec.state === "unknown" &&
            !PROTECTED_FROM_AUTO_INFERENCE.has(paramId);

          if (!canAutoApply) {
            // Queue in suggestions instead of mutating canonical parameter
            const suggestionId = "sug_" + paramId + "_" + simpleHash(stableStringify(item.value));
            const existingIdx = profile.suggestions.findIndex(s => s.parameterId === paramId && s.status === "proposed");
            const suggestion = {
              id: suggestionId,
              parameterId: paramId,
              proposedValue: item.value,
              confidence,
              reason: sanitizeText(item.reason || "Observed from recent styling activity", 160),
              status: "proposed",
              createdAt: timestamp
            };
            if (existingIdx >= 0) profile.suggestions[existingIdx] = suggestion;
            else profile.suggestions.push(suggestion);
            continue;
          }
        } else {
          const currentRank = PROVENANCE_RANK[currentRec.provenance] ?? 0;
          const nextRank = PROVENANCE_RANK[incomingProvenance] ?? 4;
          // Explicit & onboarding user edits can always update or clear; lower provenance cannot overwrite higher provenance
          if (nextRank < currentRank && incomingProvenance !== "explicit" && incomingProvenance !== "onboarding") {
            continue;
          }
        }

        const validated = validateAndNormalizeParameterValue(paramId, item.state || "answered", item.value);
        if (!validated.ok) {
          return {
            ok: false,
            status: 400,
            error: validated.error,
            parameterId: paramId,
            message: "Invalid value for parameter " + paramId
          };
        }

        nextPreferences[paramId] = {
          id: paramId,
          state: validated.state,
          value: validated.value,
          provenance: incomingProvenance,
          ...(item.state==='clear'?{clearCause:{ownerId:targetOwner,authGeneration,authSwitch:currentAuthSwitch,operationId:idempotencyKey||null,revision:nextVersion}}:{}),
          confidence: item.confidence ?? null,
          updatedAt: timestamp,
          updatedRevision: nextVersion
        };
        touchedIds.push(paramId);
      }

      // 4. Handle This-or-That rounds if provided
      if (request.thisOrThatRounds && typeof request.thisOrThatRounds === "object") {
        for (const [roundKey, roundVal] of Object.entries(request.thisOrThatRounds)) {
          if (Object.hasOwn(profile.thisOrThatRounds, roundKey) && roundVal) {
            profile.thisOrThatRounds[roundKey] = {
              ...profile.thisOrThatRounds[roundKey],
              choice: sanitizeText(roundVal.choice || roundVal, 80),
              updatedAt: timestamp
            };
          }
        }
      }

      // 5. Handle inferenceMode change if provided
      if (request.inferenceMode && VALID_INFERENCE_MODES.has(request.inferenceMode)) {
        profile.inferenceMode = request.inferenceMode;
      }

      // 6. Synchronize canonical exclusions (P016, P064, P082, P084 <-> P118)
      if (touchedIds.length > 0) {
        synchronizeCanonicalExclusions(nextPreferences, touchedIds, nextVersion, timestamp);
      }

      profile.preferences = nextPreferences;
      profile.profileVersion = nextVersion;
      profile.curationCacheVersion = (Number(profile.curationCacheVersion) || 1) + 1;
      profile.updatedAt = timestamp;
      profile.etag = computeEtag(nextVersion, nextPreferences);

      if (scopedIdempotencyKey) {
        profile.idempotencyLedger = profile.idempotencyLedger || {};
        profile.idempotencyLedger[scopedIdempotencyKey] = {
          payloadDigest,
          profileVersion: nextVersion,
          etag: profile.etag,
          completedAt: timestamp
        };
      }

      const persistRes = persistProfileForOwner(targetOwner, profile);
      if (persistRes.storagePersisted) {
        clearPendingMutation(targetOwner, idempotencyKey);
      } else if (idempotencyKey) {
        queuePendingMutation(targetOwner, {
          ...scope,
          idempotencyKey,
          expectedProfileVersion: expectedVersion,
          updates,
          thisOrThatRounds:request.thisOrThatRounds||null,
          inferenceMode:request.inferenceMode||null
        });
      }
      emitChange(profile, {
        reason: request.sourceReason || "mutation",
        touchedIds,
        profileVersion: nextVersion,
        storagePersisted: persistRes.storagePersisted
      });

      return {
        ok: true,
        status: 200,
        replayed: false,
        storagePersisted: persistRes.storagePersisted,
        durable: false,
        receipt: {ownerId:targetOwner,authGeneration,authSwitch:currentAuthSwitch,idempotencyKey,payloadDigest,profileVersion:nextVersion,sessionMemory:true,localDisk:persistRes.storagePersisted,cloudQueued:false,serverCommitted:false,completeAccountRecovery:false},
        profile: clone(profile),
        profileVersion: profile.profileVersion,
        etag: profile.etag,
        contradictions: detectContradictions(profile)
      };
    }

    // Pending mutation queue for lost-ACK / reload recovery
    const memoryPendingQueue = new Map();
    function queuePendingMutation(ownerId, mutationPayload) {
      if (!ownerId || !mutationPayload?.idempotencyKey) return;
      const entry = { ...mutationPayload, ownerId, queuedAt: nowIso() };
      const memList = memoryPendingQueue.get(ownerId) || [];
      const nextMem = memList.filter(m => m.idempotencyKey !== mutationPayload.idempotencyKey);
      nextMem.push(entry);
      memoryPendingQueue.set(ownerId, nextMem);
      if (!storage) return;
      try {
        const key = pendingKeyFor(ownerId);
        const list = JSON.parse(storage.getItem(key) || "[]");
        const filtered = Array.isArray(list) ? list.filter(m => m.idempotencyKey !== mutationPayload.idempotencyKey) : [];
        filtered.push(entry);
        storage.setItem(key, JSON.stringify(filtered));
      } catch {}
    }

    function clearPendingMutation(ownerId, idempotencyKey) {
      if (!ownerId || !idempotencyKey) return;
      const memList = memoryPendingQueue.get(ownerId) || [];
      memoryPendingQueue.set(ownerId, memList.filter(m => m.idempotencyKey !== idempotencyKey));
      if (!storage) return;
      try {
        const key = pendingKeyFor(ownerId);
        const list = JSON.parse(storage.getItem(key) || "[]");
        if (!Array.isArray(list)) return;
        const next = list.filter(m => m.idempotencyKey !== idempotencyKey);
        if (next.length) storage.setItem(key, JSON.stringify(next));
        else storage.removeItem(key);
      } catch {}
    }

    function getPendingMutations(ownerId = currentOwnerId) {
      if (!ownerId) return [];
      const byKey = new Map();
      for (const m of (memoryPendingQueue.get(ownerId) || [])) {
        if (m?.idempotencyKey) byKey.set(m.idempotencyKey, clone(m));
      }
      if (storage) {
        try {
          const list = JSON.parse(storage.getItem(pendingKeyFor(ownerId)) || "[]");
          if (Array.isArray(list)) {
            for (const m of list) {
              if (m?.idempotencyKey && m.ownerId === ownerId) if(!byKey.has(m.idempotencyKey))byKey.set(m.idempotencyKey, clone(m));
            }
          }
        } catch {}
      }
      return [...byKey.values()];
    }

    function recoverPendingMutations(ownerId = currentOwnerId) {
      if (!ownerId) return [];
      const results = [];
      for (const item of getPendingMutations(ownerId)) {
        if (item.ownerId !== ownerId) continue;
        if(item.expectedAuthGeneration!==authGeneration||item.authSwitch!==currentAuthSwitch){
          results.push({ok:false,status:409,error:'PENDING_REBIND_REQUIRED',idempotencyKey:item.idempotencyKey});
          continue; // Preserve original pending metadata; never silently reauthorize an old generation.
        }
        const res = mutatePreferences({ ...item, ownerId });
        results.push(res);
      }
      return results;
    }

    // Suggestion review actions (Accept / Dismiss)
    function reviewSuggestion(suggestionId, decision, ownerId = currentOwnerId) {
      if (!ownerId) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const profile = loadProfileForOwner(ownerId);
      const idx = profile.suggestions.findIndex(s => s.id === suggestionId);
      if (idx < 0) return { ok: false, status: 404, error: "SUGGESTION_NOT_FOUND" };
      const sug = profile.suggestions[idx];
      if (decision === "accept") {
        sug.status = "accepted";
        sug.reviewedAt = nowIso();
        persistProfileForOwner(ownerId, profile);
        return mutatePreferences({
          ownerId,
          expectedProfileVersion: profile.profileVersion,
          updates: [{
            parameterId: sug.parameterId,
            state: "answered",
            value: sug.proposedValue,
            provenance: "accepted_inferred",
            confidence: sug.confidence
          }]
        });
      }
      sug.status = "dismissed";
      sug.reviewedAt = nowIso();
      const persistRes = persistProfileForOwner(ownerId, profile);
      emitChange(profile, { reason: "suggestion_dismissed", suggestionId, storagePersisted: persistRes.storagePersisted });
      return { ok: true, status: 200, storagePersisted: persistRes.storagePersisted, profile: clone(profile) };
    }

    // Scoped task override management (never mutates permanent profile unless explicitly confirmed)
    function setScopedOverride(overrideInput, ownerId = currentOwnerId) {
      if (!ownerId) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const profile = loadProfileForOwner(ownerId);
      const override = {
        id: overrideInput.id || "ovr_" + Date.now(),
        taskId: sanitizeText(overrideInput.taskId || "studio_task", 64),
        parameterId: overrideInput.parameterId,
        value: overrideInput.value,
        expiresAt: overrideInput.expiresAt || new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
        createdAt: nowIso()
      };
      profile.scopedOverrides = (profile.scopedOverrides || []).filter(o => o.parameterId !== override.parameterId);
      profile.scopedOverrides.push(override);
      const persistRes = persistProfileForOwner(ownerId, profile);
      emitChange(profile, { reason: "scoped_override", override, storagePersisted: persistRes.storagePersisted });
      return { ok: true, storagePersisted: persistRes.storagePersisted, override, profile: clone(profile) };
    }

    function promoteScopedOverrideToProfile(overrideId, ownerId = currentOwnerId) {
      if (!ownerId) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const profile = loadProfileForOwner(ownerId);
      const ovr = (profile.scopedOverrides || []).find(o => o.id === overrideId);
      if (!ovr) return { ok: false, status: 404, error: "OVERRIDE_NOT_FOUND" };
      profile.scopedOverrides = profile.scopedOverrides.filter(o => o.id !== overrideId);
      persistProfileForOwner(ownerId, profile);
      return mutatePreferences({
        ownerId,
        expectedProfileVersion: profile.profileVersion,
        updates: [{
          parameterId: ovr.parameterId,
          state: "answered",
          value: ovr.value,
          provenance: "explicit"
        }]
      });
    }

    // Resolve contradiction helper
    function resolveContradiction(contradiction, resolutionAction, ownerId = currentOwnerId) {
      if (!ownerId) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const profile = loadProfileForOwner(ownerId);
      const overlapSet = new Set((contradiction.overlappingValues || []).map(v => String(v).toLowerCase()));
      if (!overlapSet.size) return { ok: true, status: 200, profile: clone(profile) };

      if (resolutionAction === "keep_exclusion") {
        const prefRec = profile.preferences[contradiction.preferredParameterId];
        const remaining = normalizeStringList(prefRec?.value, 20, 64).filter(v => !overlapSet.has(v.toLowerCase()));
        return mutatePreferences({
          ownerId,
          expectedProfileVersion: profile.profileVersion,
          updates: [{
            parameterId: contradiction.preferredParameterId,
            state: remaining.length ? "answered" : "clear",
            value: remaining.length ? remaining : null,
            provenance: "explicit"
          }]
        });
      }
      if (resolutionAction === "allow_item") {
        const exclRec = profile.preferences[contradiction.excludedParameterId];
        const remainingExcl = normalizeStringList(exclRec?.value, 20, 64).filter(v => !overlapSet.has(v.toLowerCase()));
        const p118Rec = profile.preferences.P118;
        const remainingP118 = normalizeStringList(p118Rec?.value, 30, 64).filter(v => {
          const clean = v.replace(/^(color|material|brand|retailer):/i, "").trim().toLowerCase();
          return !overlapSet.has(clean);
        });
        return mutatePreferences({
          ownerId,
          expectedProfileVersion: profile.profileVersion,
          updates: [
            {
              parameterId: contradiction.excludedParameterId,
              state: remainingExcl.length ? "answered" : "clear",
              value: remainingExcl.length ? remainingExcl : null,
              provenance: "explicit"
            },
            {
              parameterId: "P118",
              state: remainingP118.length ? "answered" : "clear",
              value: remainingP118.length ? remainingP118 : null,
              provenance: "explicit"
            }
          ]
        });
      }
      return { ok: false, status: 400, error: "UNKNOWN_RESOLUTION_ACTION" };
    }

    // Unlock Your Style <=15 Onboarding Session Engine
    function getEligibleOnboardingPrompts(profile) {
      const core = defs.ONBOARDING_PROMPTS.filter(q => q.phase === "core");
      if (!profile?.onboardingSession?.adaptiveUnlocked) {
        return core.slice(0, 10);
      }
      const adaptive = [];
      for (const q of defs.ONBOARDING_PROMPTS.filter(p => p.phase === "adaptive")) {
        if (q.id === "Q11") {
          // Q11 only eligible if Q1 was answered with a concrete garment category
          const cat = profile.onboardingSession?.primaryCategoryForQ11;
          if (!cat || cat === "Skip" || cat === "No preference") continue;
        }
        adaptive.push(q);
      }
      return [...core, ...adaptive].slice(0, defs.ONBOARDING_MAX_PROMPTS || 15);
    }

    function startOrResumeOnboarding(ownerId = currentOwnerId, primaryCategory = null) {
      if (!scopeValid(operationScope) || ownerId !== currentOwnerId) return denied();
      const operationId = operationScope.operationId;
      if (!operationId) return { ok: false, status: 428, error: "OPERATION_ID_REQUIRED", storagePersisted: false };
      const operationKey = stableStringify([ownerId, authGeneration, currentAuthSwitch, operationId]);
      const payloadDigest = stableStringify({ primaryCategory });
      const accepted = onboardingStartOperations.get(operationKey);
      if (accepted && accepted.payloadDigest !== payloadDigest) {
        return { ok: false, status: 422, error: "IDEMPOTENCY_PAYLOAD_MISMATCH", storagePersisted: false };
      }
      const profile = loadProfileForOwner(ownerId);
      const sess = profile.onboardingSession;
      if (accepted) {
        // Never rewind a subsequently edited session to retry an earlier start.
        if (stableStringify(sess) !== accepted.sessionDigest) {
          return {
            ok: false, status: 409, error: "ONBOARDING_START_SESSION_CHANGED", storagePersisted: false, durable: false,
            recovery: currentOnboardingRecoveryBinding(profile, accepted, operationScope)
          };
        }
      } else {
        if (primaryCategory && Object.hasOwn(DEFAULT_Q11_CATEGORY_MAP, primaryCategory)) sess.primaryCategoryForQ11 = primaryCategory;
        if (sess.status === "not_started") {
          sess.status = "in_progress";
          sess.startedAt = nowIso();
          sess.updatedAt = sess.startedAt;
          sess.displayedPromptIds = ["Q1"];
          sess.currentPromptIndex = 0;
        } else if (sess.status === "paused") {
          sess.status = "in_progress";
          sess.updatedAt = nowIso();
          if (!sess.displayedPromptIds.length) sess.displayedPromptIds = ["Q1"];
        }
        onboardingStartOperations.set(operationKey, { payloadDigest, sessionDigest: stableStringify(sess) });
      }
      // The same accepted operation retries the real write even when memory is in_progress.
      const persistRes = persistProfileForOwner(ownerId, profile);
      return {
        ok: true,
        storagePersisted: persistRes.storagePersisted,
        session: clone(profile.onboardingSession),
        currentPrompt: getCurrentOnboardingPrompt(profile),
        eligiblePrompts: getEligibleOnboardingPrompts(profile),
        profile: clone(profile)
      };
    }

    // U1 proposal v1: a binding for a separate explicit local persistence action.
    // These stable strings contain private data; they are not cryptographic tokens or export payloads.
    function currentOnboardingRecoveryBinding(profile, accepted, scope) {
      return {
        contractVersion: 1,
        ownerId: scope.expectedOwnerId,
        authGeneration: scope.expectedAuthGeneration,
        authSwitch: scope.authSwitch,
        operationId: scope.operationId,
        acceptedSessionDigest: accepted.sessionDigest,
        currentSessionDigest: stableStringify(profile.onboardingSession),
        currentProfileDigest: stableStringify(profile),
        profileVersion: profile.profileVersion,
        etag: profile.etag
      };
    }

    function persistCurrentOnboardingSession(request = {}) {
      const scope = operationScope;
      if (!scopeValid(scope)) return denied();
      const reject = (status, error) => ({ ok: false, status, error, storagePersisted: false, durable: false });
      if (!scope.operationId) return reject(428, "OPERATION_ID_REQUIRED");
      if (request.userConfirmed !== true) return reject(428, "EXPLICIT_SESSION_PERSISTENCE_REQUIRED");
      const binding = request.recovery;
      if (!binding || binding.contractVersion !== 1) return reject(422, "ONBOARDING_RECOVERY_CONTRACT_REQUIRED");
      if (binding.ownerId !== scope.expectedOwnerId || binding.authGeneration !== scope.expectedAuthGeneration ||
          binding.authSwitch !== scope.authSwitch || binding.operationId !== scope.operationId) return denied();
      const operationKey = stableStringify([scope.expectedOwnerId, scope.expectedAuthGeneration, scope.authSwitch, scope.operationId]);
      const accepted = onboardingStartOperations.get(operationKey);
      // A reload/evicted ledger is not authority to reconstruct or mint an accepted start.
      if (!accepted) return reject(409, "ONBOARDING_START_ACCEPTANCE_UNAVAILABLE");
      if (accepted.payloadDigest !== stableStringify({ primaryCategory: request.primaryCategory })) {
        return reject(422, "IDEMPOTENCY_PAYLOAD_MISMATCH");
      }
      if (binding.acceptedSessionDigest !== accepted.sessionDigest) return reject(409, "ONBOARDING_START_BINDING_MISMATCH");
      const profile = loadProfileForOwner(scope.expectedOwnerId);
      const current = currentOnboardingRecoveryBinding(profile, accepted, scope);
      if (stableStringify(binding) !== stableStringify(current)) {
        return reject(409, "ONBOARDING_RECOVERY_SNAPSHOT_CHANGED");
      }
      if (!scopeValid(scope)) return denied();
      // No session/profile fields or accepted-start digest are reassigned. Every manual retry writes again.
      const saved = persistProfileForOwner(scope.expectedOwnerId, profile);
      if (!scopeValid(scope)) return denied();
      return {
        ok: true, status: 200, recoveryContractVersion: 1, storagePersisted: saved.storagePersisted,
        session: clone(profile.onboardingSession),
        currentPrompt: getCurrentOnboardingPrompt(profile),
        eligiblePrompts: getEligibleOnboardingPrompts(profile),
        profile: clone(profile),
        receipt: {
          ownerId: scope.expectedOwnerId, authGeneration: scope.expectedAuthGeneration, authSwitch: scope.authSwitch,
          operationId: scope.operationId, localDisk: saved.storagePersisted === true, sessionMemory: true,
          cloudQueued: false, serverCommitted: false, completeAccountRecovery: false,
          recoveryContractVersion: 1, currentSessionDigest: current.currentSessionDigest,
          profileVersion: current.profileVersion, etag: current.etag
        }
      };
    }

    function getCurrentOnboardingPrompt(profile) {
      const eligible = getEligibleOnboardingPrompts(profile);
      const idx = Math.max(0, Math.min(eligible.length - 1, Number(profile?.onboardingSession?.currentPromptIndex) || 0));
      return eligible[idx] || eligible[0];
    }

    function recordDisplayedPrompt(sess, promptId) {
      if (!promptId) return true;
      if (sess.displayedPromptIds.includes(promptId)) return true;
      if (sess.displayedPromptIds.length >= (defs.ONBOARDING_MAX_PROMPTS || 15)) {
        return false;
      }
      sess.displayedPromptIds.push(promptId);
      return true;
    }

    function answerOnboardingPrompt(request = {}) {
      if(!scopeValid(operationScope)||request.ownerId&&request.ownerId!==currentOwnerId)return denied();
      const ownerId = request.ownerId !== undefined ? request.ownerId : currentOwnerId;
      if (!ownerId) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const profile = loadProfileForOwner(ownerId);
      const prompt = defs.ONBOARDING_PROMPTS.find(q => q.id === request.promptId) || getCurrentOnboardingPrompt(profile);
      if (!prompt) return { ok: false, status: 400, error: "INVALID_PROMPT" };

      const sess = profile.onboardingSession;
      const action = request.action || "answer"; // answer | skip | no_preference
      let q11Target = null;
      let q11Value = null;
      let q11State = "answered";
      if (prompt.id === "Q11") {
        const category = sess.primaryCategoryForQ11;
        const expectedIds = { shirt: "P052", pants: "P053", dress: "P054", jacket: "P055", shoes: "P056" };
        const entry = category && Object.prototype.hasOwnProperty.call(expectedIds, category) &&
          prompt.categoryMap && Object.prototype.hasOwnProperty.call(prompt.categoryMap, category) && prompt.categoryMap[category];
        if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
            typeof entry.parameterId !== "string" || entry.parameterId !== expectedIds[category] ||
            defs.PREFERENCE_BY_ID[entry.parameterId]?.controlType !== "size_picker" ||
            !Array.isArray(entry.systems) || !Array.isArray(entry.sizes)) {
          return { ok: false, status: 422, error: "EXPLICIT_PRIMARY_CATEGORY_REQUIRED" };
        }
        q11Target = entry.parameterId;
        if (!["answer", "skip", "no_preference"].includes(action)) {
          return { ok: false, status: 422, error: "INVALID_Q11_ACTION" };
        }
        if (action === "answer") {
          const size = request.size ?? request.value;
          const system = request.system;
          if (size === "Unsure" && entry.sizes.includes(size)) {
            q11State = "unknown";
          } else {
            if (typeof system !== "string" || typeof size !== "string" ||
                !entry.systems.includes(system) || !entry.sizes.includes(size)) {
              return { ok: false, status: 422, error: "INVALID_Q11_SYSTEM_OR_SIZE" };
            }
            q11Value = { category, system, size };
          }
        }
      }
      if (!recordDisplayedPrompt(sess, prompt.id)) {
        return { ok: false, status: 400, error: "MAX_ONBOARDING_PROMPTS_REACHED" };
      }

      const updates = [];
      const thisOrThatRounds = {};

      if (action === "skip" || action === "no_preference") {
        const targetState = action === "no_preference" ? "no_preference" : "skipped";
        const targetIds = prompt.id === "Q11" ? [q11Target] : (prompt.WriteIds || prompt.writesTo || []);
        for (const paramId of targetIds) {
          updates.push({
            parameterId: paramId,
            state: targetState,
            value: null,
            provenance: "onboarding"
          });
        }
        if (prompt.roundKey) {
          thisOrThatRounds[prompt.roundKey] = { choice: targetState };
        }
      } else {
        // Answered
        if(prompt.id==='Q1'){
          updates.push({parameterId:'P001',state:'answered',value:normalizeStringList(request.value,3,60),provenance:'onboarding'});
        }else if(prompt.id==='Q2'){
          const choices=normalizeStringList(request.value,5,60);
          updates.push({parameterId:'P004',state:choices.includes('no_preference')?'no_preference':'answered',value:choices.includes('no_preference')?null:choices,provenance:'onboarding'});
        }else if(prompt.id==='Q3'){
          updates.push({parameterId:'P007',state:'answered',value:normalizeStringList(request.selectedCardIds,3,64),provenance:'onboarding'});
        }else if(prompt.roundKey||prompt.roundId){
          const choice=String(request.choice||request.value||'');
          if(!['A','B','both','neither','skip'].includes(choice))return {ok:false,status:422,error:'INVALID_REFERENCE_CHOICE'};
          thisOrThatRounds[prompt.roundId||prompt.roundKey]={choice};
          // Reference choice only: proposed attributes are not canonical confirmed answers.
        } else if (prompt.id === "Q5") {
          if (request.palette || request.value) {
            updates.push({
              parameterId: "P015",
              state: "answered",
              value: normalizeStringList(request.palette || request.value, 10, 60),
              provenance: "onboarding"
            });
          }
          if (request.colorsToAvoid) {
            const avoid = normalizeStringList(request.colorsToAvoid, 10, 40);
            updates.push({
              parameterId: "P016",
              state: avoid.length ? "answered" : "clear",
              value: avoid.length ? avoid : null,
              provenance: "onboarding"
            });
          }
        } else if (prompt.id === "Q7") {
          if(!Array.isArray(request.value)||request.value.length>3)return {ok:false,status:422,error:'Q7_MAX_THREE_UNORDERED'};
          const list = normalizeStringList(request.value, 3, 60).sort();
          updates.push({
            parameterId: prompt.parameterId || "P062",
            state: list.includes('no_strong_preference') ? 'no_preference' : 'answered',
            value: list.includes('no_strong_preference') ? null : list,
            provenance: "onboarding"
          });
        } else if(prompt.id==='Q8'){
          if(!request.currency)return {ok:false,status:422,error:'EXPLICIT_BUDGET_CURRENCY_REQUIRED'};
          updates.push({parameterId:'P085',state:'answered',value:{max:Number(request.itemCeiling??request.value),currency:request.currency,basis:'item_merchandise'},provenance:'onboarding'});
        } else if (prompt.id === "Q10") {
          const list = normalizeStringList(request.value, 15, 64);
          updates.push({
            parameterId: "P118",
            state: list.length ? "answered" : "no_preference",
            value: list.length ? list : null,
            provenance: "onboarding"
          });
        } else if (prompt.id === "Q11") {
          updates.push({
            parameterId: q11Target,
            state: q11State,
            value: q11Value,
            provenance: "onboarding"
          });
        } else {
          // Q12, Q13, Q14, Q15
          const targetParam = prompt.writesTo[0];
          updates.push({
            parameterId: targetParam,
            state: "answered",
            value: request.value,
            provenance: "onboarding"
          });
        }
      }

      // Advance index if requested
      const eligible = getEligibleOnboardingPrompts(profile);
      const currentIdx = eligible.findIndex(q => q.id === prompt.id);
      if (currentIdx >= 0 && currentIdx + 1 < eligible.length) {
        const nextPrompt = eligible[currentIdx + 1];
        if (recordDisplayedPrompt(sess, nextPrompt.id)) {
          sess.currentPromptIndex = currentIdx + 1;
        }
      }
      sess.updatedAt = nowIso();
      persistProfileForOwner(ownerId, profile);

      const mutRes = mutatePreferences({
        ownerId,
        expectedProfileVersion: profile.profileVersion,
        updates,
        thisOrThatRounds
      });

      const updatedProfile = loadProfileForOwner(ownerId);
      return {
        ...mutRes,
        session: clone(updatedProfile.onboardingSession),
        currentPrompt: getCurrentOnboardingPrompt(updatedProfile),
        atCoreTenBoundary: prompt.id === "Q10" && !updatedProfile.onboardingSession.adaptiveUnlocked
      };
    }

    function goBackOnboardingPrompt(ownerId = currentOwnerId) {
      if (!ownerId) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const profile = loadProfileForOwner(ownerId);
      const sess = profile.onboardingSession;
      sess.currentPromptIndex = Math.max(0, (Number(sess.currentPromptIndex) || 0) - 1);
      sess.updatedAt = nowIso();
      const persistRes = persistProfileForOwner(ownerId, profile);
      return {
        ok: true,
        storagePersisted: persistRes.storagePersisted,
        session: clone(sess),
        currentPrompt: getCurrentOnboardingPrompt(profile),
        profile: clone(profile)
      };
    }

    function decideAfterCoreTen(decision, ownerId = currentOwnerId) {
      if (!ownerId) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const profile = loadProfileForOwner(ownerId);
      const sess = profile.onboardingSession;
      if (decision === "fine_tune") {
        sess.adaptiveUnlocked = true;
        const eligible = getEligibleOnboardingPrompts(profile);
        if (eligible.length > 10) {
          sess.currentPromptIndex = 10;
          recordDisplayedPrompt(sess, eligible[10].id);
        }
        sess.updatedAt = nowIso();
        const persistRes = persistProfileForOwner(ownerId, profile);
        emitChange(profile, { reason: "onboarding_adaptive_unlocked", storagePersisted: persistRes.storagePersisted });
        return {
          ok: true,
          storagePersisted: persistRes.storagePersisted,
          session: clone(sess),
          currentPrompt: getCurrentOnboardingPrompt(profile),
          eligiblePrompts: eligible,
          profile: clone(profile)
        };
      }
      // decision === "finish"
      sess.status = "completed";
      sess.completedAt = nowIso();
      sess.updatedAt = sess.completedAt;
      const persistRes = persistProfileForOwner(ownerId, profile);
      emitChange(profile, { reason: "onboarding_completed", storagePersisted: persistRes.storagePersisted });
      return {
        ok: true,
        storagePersisted: persistRes.storagePersisted,
        session: clone(sess),
        profile: clone(profile)
      };
    }

    function pauseOrCompleteOnboarding(status = "completed", ownerId = currentOwnerId) {
      if (!ownerId) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const profile = loadProfileForOwner(ownerId);
      const sess = profile.onboardingSession;
      sess.status = status === "paused" ? "paused" : "completed";
      sess.updatedAt = nowIso();
      if (sess.status === "completed") sess.completedAt = sess.updatedAt;
      const persistRes = persistProfileForOwner(ownerId, profile);
      emitChange(profile, { reason: "onboarding_" + sess.status, storagePersisted: persistRes.storagePersisted });
      return { ok: true, storagePersisted: persistRes.storagePersisted, session: clone(sess), profile: clone(profile) };
    }

    // Synchronize legacy Studio form edits into canonical P001-P120 without clobbering 120-parameter state (C24-02)
    function syncFromLegacyStudio(legacyStudioProfile = {}, ownerId = currentOwnerId, changedFields = []) {
      if(!scopeValid(operationScope)||ownerId!==currentOwnerId||!Array.isArray(changedFields))return denied();
      const profile=loadProfileForOwner(ownerId), updates=[],unmapped={};
      const fields=new Set(changedFields);
      for(const key of fields){
        const id=LEGACY_FIELD_TO_PARAM[key]; const raw=legacyStudioProfile[key];
        if(!id||['topSize','bottomSize','dressSize','suitJacketSize','shoeSize'].includes(key)){unmapped[key]=clone(raw??null);continue;}
        if(raw===''||raw===null){updates.push({parameterId:id,state:'clear',value:null,provenance:'explicit'});continue;}
        const def=defs.PREFERENCE_BY_ID[id],isList=def?.controlType==='multi_select';
        const val=isList?(Array.isArray(raw)?raw:[raw]):raw;
        const allowed=(def?.options||[]).map(x=>typeof x==='object'?x.id||x.value:x);
        if(id==='P087'||id==='P085'||allowed.length&&!(Array.isArray(val)?val:[val]).every(x=>allowed.includes(x))){unmapped[key]=clone(raw);continue;}
        updates.push({parameterId:id,state:'answered',value:val,provenance:'explicit'});
      }
      for(const [id,sys,size] of [['P052','topSystem','topSize'],['P053','bottomSystem','bottomSize'],['P054','dressSystem','dressSize'],['P055','suitJacketSystem','suitJacketSize'],['P056','shoeSystem','shoeSize']]){
        if(!fields.has(sys)&&!fields.has(size))continue;
        const label=String(legacyStudioProfile[size]||'');
        updates.push({parameterId:id,state:label?'answered':'clear',value:label?{size:label,system:String(legacyStudioProfile[sys]||'')}:null,provenance:'explicit'});
      }
      if(Object.keys(unmapped).length){profile.legacyOriginals=[...(profile.legacyOriginals||[]),{ownerId,authSwitch:currentAuthSwitch,fields:unmapped}];persistProfileForOwner(ownerId,profile);}
      const res=updates.length?mutatePreferences({ownerId,updates,expectedProfileVersion:profile.profileVersion,sourceReason:'legacy_studio_sync'}):{ok:true,profile};
      if(!res.ok)return res;
      return exportCloudProfilePayload(ownerId,legacyStudioProfile);
    }
    function exportCloudProfilePayload(ownerId = currentOwnerId, legacyStudioProfile = {}) {
      if(!scopeValid(operationScope)||ownerId!==currentOwnerId)return denied();
      const profile=loadProfileForOwner(ownerId);
      if(profile.mergeConflicts?.length)return {ok:false,status:409,error:'CANONICAL_MERGE_CONFLICT'};
      if(hasClockQuarantine(profile))return {ok:false,status:409,error:'REMOTE_CLOCK_QUARANTINE',durable:false};
      const safe=clone(profile);
      delete safe.legacyOriginals; delete safe.remoteMetadataOriginals;
      delete safe.idempotencyLedger; delete safe.scopedOverrides;
      delete safe.onboardingOriginals; delete safe.quarantinedRemoteClocks;
      // Original legacy/private text is not implicitly authorized for ordinary canonical upload.
      return {styleProfileV12:safe};
    }
    function importCloudProfilePayload(ownerId, cloudProfile) {
      if(!scopeValid(operationScope)||ownerId!==currentOwnerId)return denied();
      const local=loadProfileForOwner(ownerId),remote=cloudProfile?.styleProfileV12;
      if(!remote?.preferences||remote.ownerId!==ownerId)return local;
      const prefs=clone(local.preferences),conflicts=[...(local.mergeConflicts||[])];
      const localHighWater=profileRevisionHighWater(local);
      const ceiling=Math.min(Number.MAX_SAFE_INTEGER-REMOTE_REVISION_JUMP_LIMIT,localHighWater+REMOTE_REVISION_JUMP_LIMIT);
      const unsafe=[];
      const quarantines=Array.isArray(local.quarantinedRemoteClocks)?clone(local.quarantinedRemoteClocks):
        hasClockQuarantine(local)?[{reason:'UNRECOGNIZED_QUARANTINE_SHAPE',original:local.quarantinedRemoteClocks===undefined?{type:'undefined',present:true}:clone(local.quarantinedRemoteClocks)}]:[];
      const remoteProfileClockSafe=remoteClockWithinEnvelope(remote.profileVersion,ceiling);
      if(!remoteProfileClockSafe)unsafe.push({parameterId:'_profileVersion',observedRevision:remote.profileVersion??null,reason:'UNSAFE_REMOTE_CLOCK'});
      if(hasClockQuarantine(remote))unsafe.push({parameterId:'_quarantine',reason:'REMOTE_QUARANTINE_REQUIRES_REVIEW'});
      for(const def of defs.PREFERENCE_REGISTRY){
        const id=def.id,r=remote.preferences[id],l=prefs[id];
        if(!r)continue;
        if (!remoteClockWithinEnvelope(r.updatedRevision,ceiling,true)) {
          unsafe.push({parameterId:id,observedRevision:r.updatedRevision??null,reason:'UNSAFE_REMOTE_CLOCK'});
          continue;
        }
        if(!VALID_STATES.has(r.state))continue;
        const rv=r.updatedRevision,lv=Number(l?.updatedRevision)||0;
        if(rv===lv&&stableStringify({state:r.state,value:r.value,provenance:r.provenance,revision:rv,clearCause:r.clearCause||null})!==stableStringify({state:l.state,value:l.value,provenance:l.provenance,revision:lv,clearCause:l.clearCause||null})){
          const conflict={parameterId:id,local:clone(l),remote:clone(r),reason:'equal_revision_divergence'};
          if(!conflicts.some(c=>stableStringify(c)===stableStringify(conflict)))conflicts.push(conflict);
        }else if(rv>lv)prefs[id]=clone(r);
      }
      // Unsafe raw values stay local/nonupload, never feed accepted clock arithmetic.
      if(unsafe.length){
        const entry={reason:'UNSAFE_REMOTE_CLOCK',unsafe,remoteOriginal:clone(remote)};
        if(!quarantines.some(x=>stableStringify(x)===stableStringify(entry)))quarantines.push(entry);
      }
      const originals=[...(local.remoteMetadataOriginals||[])];
      if(!originals.some(x=>stableStringify(x)===stableStringify(remote)))originals.push(clone(remote));
      const merged={...local,preferences:prefs,mergeConflicts:conflicts,quarantinedRemoteClocks:quarantines,remoteMetadataOriginals:originals};
      // Do not lower an already-poisoned local clock; that requires separate recovery.
      merged.profileVersion=profileRevisionHighWater(local,merged,{profileVersion:remoteProfileClockSafe?remote.profileVersion:localHighWater});
      merged.etag=computeEtag(merged.profileVersion,prefs);
      const saved=persistProfileForOwner(ownerId,merged);
      emitChange(merged,{reason:'cloud_import',storagePersisted:saved.storagePersisted,conflicted:conflicts.length>0||quarantines.length>0});
      return merged;
    }

    return {
      setOwner,
      getOwner: () => currentOwnerId,
      getAuthGeneration: () => authGeneration,
      captureScope,
      suspendAuth: observedSwitch => {committedAuthHighWater=Math.max(committedAuthHighWater,Number.isSafeInteger(observedSwitch)?observedSwitch:committedAuthHighWater+1);authGeneration++;currentOwnerId=null;currentAuthSwitch=null;},
      isLastSaveDurable: () => false,
      setLastCloudQueueStatus: (ok,scope) => {if(!scopeValid(scope))return denied();lastCloudQueueOk=Boolean(ok);return {ok:true,durable:false};},
      getProfile,
      mutatePreferences,
      queuePendingMutation: (...args) => {const scope=args.pop();return scoped(queuePendingMutation,args,scope);},
      clearPendingMutation: (...args) => {const scope=args.pop();return scoped(clearPendingMutation,args,scope);},
      getPendingMutations,
      recoverPendingMutations: (...args) => {const scope=args.pop();return scoped(recoverPendingMutations,args,scope);},
      reviewSuggestion: (...args) => {const scope=args.pop();return scoped(reviewSuggestion,args,scope);},
      setScopedOverride: (...args) => {const scope=args.pop();return scoped(setScopedOverride,args,scope);},
      promoteScopedOverrideToProfile: (...args) => {const scope=args.pop();return scoped(promoteScopedOverrideToProfile,args,scope);},
      detectContradictions: (ownerId = currentOwnerId) => ownerId===currentOwnerId?detectContradictions(loadProfileForOwner(ownerId)):[],
      resolveContradiction: (...args) => {const scope=args.pop();return scoped(resolveContradiction,args,scope);},
      startOrResumeOnboarding: (...args) => {const scope=args.pop();return scoped(startOrResumeOnboarding,args,scope);},
      persistCurrentOnboardingSession: request => scoped(persistCurrentOnboardingSession,[request],request),
      getCurrentOnboardingPrompt: (ownerId = currentOwnerId) => ownerId===currentOwnerId?getCurrentOnboardingPrompt(loadProfileForOwner(ownerId)):null,
      getEligibleOnboardingPrompts: (ownerId = currentOwnerId) => ownerId===currentOwnerId?getEligibleOnboardingPrompts(loadProfileForOwner(ownerId)):[],
      answerOnboardingPrompt: request => scoped(answerOnboardingPrompt,[request],request),
      goBackOnboardingPrompt: (...args) => {const scope=args.pop();return scoped(goBackOnboardingPrompt,args,scope);},
      decideAfterCoreTen: (...args) => {const scope=args.pop();return scoped(decideAfterCoreTen,args,scope);},
      pauseOrCompleteOnboarding: (...args) => {const scope=args.pop();return scoped(pauseOrCompleteOnboarding,args,scope);},
      mapCanonicalToLegacyStudio,
      syncFromLegacyStudio: (...args) => {const scope=args.pop();return scoped(syncFromLegacyStudio,args,scope);},
      exportCloudProfilePayload: (...args) => {const scope=args.pop();return scoped(exportCloudProfilePayload,args,scope);},
      importCloudProfilePayload: (...args) => {const scope=args.pop();return scoped(importCloudProfilePayload,args,scope);},
      subscribe: (fn,scope) => {
        const guarded=(profile,meta)=>{if(scopeValid(scope)&&profile.ownerId===scope.expectedOwnerId)fn(profile,meta);};
        if (typeof fn === "function"&&scopeValid(scope)) listeners.add(guarded);
        return () => listeners.delete(guarded);
      }
    };
  }

  // Create singleton browser instance and wire to auth + legacy Studio profile if in DOM
  const defaultStore = createStyleProfileStore();

  if(typeof window!=='undefined'){
    let unsubscribe=null;
    const syncOwnerFromLibrary=()=>{
      const receipt=window.MatchlatchLibrary?.getCommittedAuthReceipt?.();
      if(!receipt?.committed)return;
      if(unsubscribe)unsubscribe();
      defaultStore.setOwner(receipt.user?.id||null,receipt);
      const scope={...defaultStore.captureScope(),operationId:"auth-hydration-"+receipt.authSwitch};
      if(!scope.ownerId)return;
      unsubscribe=defaultStore.subscribe((profile,meta)=>{
        if(profile.ownerId!==scope.ownerId||window.MatchlatchLibrary?.getUserId?.()!==scope.ownerId||window.MatchlatchLibrary?.getAuthSwitch?.()!==scope.authSwitch)return;
        const legacy=window.MatchlatchStyleProfile?.get?.()||{};
        window.MatchlatchStyleProfile?.apply?.(mapCanonicalToLegacyStudio(profile,legacy),{fromCanonicalSync:true});
        if(meta.reason==='cloud_import'||profile.mergeConflicts?.length)return;
        const payload=defaultStore.exportCloudProfilePayload(scope.ownerId,{},scope);
        if(payload?.styleProfileV12)window.MatchlatchCloud?.updateProfile?.(payload,scope);
      },scope);
      const held=window.MatchlatchCloud?.getProfileSnapshot?.();
      if(held?.styleProfileV12)defaultStore.importCloudProfilePayload(scope.ownerId,held,scope);
      const merged=defaultStore.getProfile();
      window.MatchlatchStyleProfile?.apply?.(mapCanonicalToLegacyStudio(merged,window.MatchlatchStyleProfile?.get?.()||{}),{fromCanonicalSync:true});
      defaultStore.recoverPendingMutations(scope.ownerId,scope);
    };
    window.addEventListener('matchlatch:auth-transition',event=>{if(unsubscribe)unsubscribe();defaultStore.suspendAuth(event?.detail?.authSwitch);});
    window.addEventListener('matchlatch:auth-user',syncOwnerFromLibrary);
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',syncOwnerFromLibrary,{once:true});else syncOwnerFromLibrary();
  }

  return Object.freeze({
    createEmptyStyleProfile,
    createStyleProfileStore,
    validateAndNormalizeParameterValue,
    detectContradictions,
    mapCanonicalToLegacyStudio,
    syncFromLegacyStudio: (legacy, ownerId, changedFields, scope) => defaultStore.syncFromLegacyStudio(legacy, ownerId, changedFields, scope),
     importCloudProfilePayload: (ownerId, payload, scope) => defaultStore.importCloudProfilePayload(ownerId, payload, scope),
    LEGACY_FIELD_TO_PARAM,
    PROTECTED_FROM_AUTO_INFERENCE,
    store: defaultStore
  });
});
