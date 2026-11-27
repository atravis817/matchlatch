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
  const VALID_INFERENCE_MODES = new Set(["review_first", "use_labeled_suggestions", "auto_apply_high_confidence", "off"]);
  const ALLOWED_PHOTO_CARDS = Object.freeze({ ...(defs.PHOTO_REFERENCE_CARDS || {}) });
  const ALLOWED_STYLE_DIRECTIONS = Object.freeze({ ...(defs.STYLE_DIRECTIONS || {}) });
  const ALLOWED_LEGACY_EXPLORATION_THEMES = Object.freeze({ ...(defs.LEGACY_EXPLORATION_THEMES || {}) });
  const ALLOWED_LOOK_EXPRESSIONS = Object.freeze({ ...(defs.LOOK_EXPRESSIONS || {}) });
  const LOOK_EXPRESSION_MAX_SELECT = Number(defs.LOOK_EXPRESSION_MAX_SELECT) || 4;
  // Normalize historical Studio labels cleanly to canonical IDs without leaking identity tokens.
  const LEGACY_LOOK_ALIAS_MAP = Object.freeze({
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
  const STYLE_PREFERENCE_CAPS = Object.freeze(defs.STYLE_PREFERENCE_CAPS || {
    onboardingQ3: 3,
    profileEstablished: 8,
    exploration: 4,
    progressiveInitialCount: 6
  });
  const THIS_OR_THAT_SEMANTICS_VERSIONS = Object.freeze(defs.THIS_OR_THAT_SEMANTICS_VERSIONS || {
    LEGACY_V1_SOFT_AVOID: "v1_soft_avoid",
    V2_NO_POSITIVE_INFERENCE: "v2_no_positive_inference"
  });
  const CURRENT_THIS_OR_THAT_SEMANTICS_VERSION = defs.CURRENT_THIS_OR_THAT_SEMANTICS_VERSION || THIS_OR_THAT_SEMANTICS_VERSIONS.V2_NO_POSITIVE_INFERENCE;
  const CURRENT_ROUND_DEFINITION_VERSION = defs.CURRENT_ROUND_DEFINITION_VERSION || "1.0";
  const ROUND_DEFS = Object.freeze(defs.THIS_OR_THAT_ROUNDS || {
    q4_shape: Object.freeze({ roundId: "q4_shape", promptId: "Q4", photoPairId: "pair_q4_silhouette", definitionVersion: CURRENT_ROUND_DEFINITION_VERSION, proposedParameterId: "P009", optionA: { cardId: "ref_minimal_crop", label: "Look A · Clean fitted / straight", proposedValue: "fitted" }, optionB: { cardId: "ref_relaxed_terry", label: "Look B · Relaxed / easy volume", proposedValue: "relaxed" } }),
    q6_pattern: Object.freeze({ roundId: "q6_pattern", promptId: "Q6", photoPairId: "pair_q6_surface", definitionVersion: CURRENT_ROUND_DEFINITION_VERSION, proposedParameterId: "P019", optionA: { cardId: "ref_minimal_crop", label: "Look A · Mostly solid & clean", proposedValue: "solid" }, optionB: { cardId: "ref_patterned_knit", label: "Look B · Clearly patterned", proposedValue: "statement" } }),
    q9_details: Object.freeze({ roundId: "q9_details", promptId: "Q9", photoPairId: "pair_q9_finish", definitionVersion: CURRENT_ROUND_DEFINITION_VERSION, proposedParameterId: "P075", optionA: { cardId: "ref_classic_flats", label: "Look A · Quiet, understated details", proposedValue: "understated" }, optionB: { cardId: "ref_street_snapback", label: "Look B · Bold statement details", proposedValue: "bold" } })
  });
  const VALID_ROUND_STATES = new Set(["unknown", "answered", "skipped", "cleared"]);
  const FORBIDDEN_CLIENT_CARD_FIELDS = [
    "imageUrl", "label", "hypothesisTags", "textDescription", "alt",
    "garmentTokens", "avoidTokens", "proposedValue",
    "ownerDisplayAttestation", "rightsStatus", "merchantId"
  ];
  const MAX_CLOUD_PROFILE_BYTES = 200000;
  const MAX_QUARANTINE_RECORD_BYTES = 16384;
  const MAX_QUARANTINE_ARCHIVE_META_BYTES = 2048;
  const MAX_QUARANTINE_ARCHIVE_ITEM_BYTES = MAX_QUARANTINE_RECORD_BYTES + MAX_QUARANTINE_ARCHIVE_META_BYTES;
  const MAX_QUARANTINE_ENVELOPE_BYTES = 65536;
  const MAX_STORED_ROUND_KEYS = 20;
  const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const KNOWN_STORED_ROUND_KEYS = new Set([
    "roundId", "promptId", "photoPairId", "definitionVersion", "semanticsVersion",
    "proposedParameterId", "state", "choice", "selectedCardIds", "provenance",
    "updatedAt", "updatedRevision", "clearCause"
  ]);
  const INTERNAL_QUARANTINE_META_KEYS = new Set([
    "versionQuarantined", "quarantineReason", "unknownRoundId", "unresolvableEnvelope",
    "rawSemanticsVersion", "rawDefinitionVersion", "rawEnclosingSchemaVersion",
    "rawState", "rawChoice", "rawQuarantinedRecord"
  ]);

  function utf8ByteLength(str) {
    if (typeof TextEncoder === "function") return new TextEncoder().encode(str).length;
    return unescape(encodeURIComponent(str)).length;
  }

  function isPlainSafeObject(val) {
    if (!val || typeof val !== "object" || Array.isArray(val)) return false;
    const proto = Object.getPrototypeOf(val);
    return proto === Object.prototype || proto === null;
  }

  function hasForbiddenOwnKeys(obj) {
    if (!obj || typeof obj !== "object") return false;
    return Object.getOwnPropertyNames(obj).some(k => FORBIDDEN_OBJECT_KEYS.has(k));
  }

  function inspectRepresentableJsonEnvelope(value, maxBytes = MAX_QUARANTINE_RECORD_BYTES) {
    const seen = new WeakSet();
    const walk = (v, depth) => {
      if (depth > 32) return false;
      if (v === null) return true;
      const t = typeof v;
      if (t === "boolean" || t === "string") return true;
      if (t === "number") return Number.isFinite(v);
      if (t !== "object") return false; // rejects undefined, bigint, function, symbol
      if (seen.has(v)) return false;
      seen.add(v);
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) {
          if (!Object.prototype.hasOwnProperty.call(v, i)) return false;
          if (!walk(v[i], depth + 1)) return false;
        }
        return true;
      }
      if (!isPlainSafeObject(v)) return false;
      if (Object.getOwnPropertySymbols(v).length > 0) return false;
      for (const k of Object.getOwnPropertyNames(v)) {
        if (FORBIDDEN_OBJECT_KEYS.has(k)) return false;
        if (!walk(v[k], depth + 1)) return false;
      }
      return true;
    };
    if (!walk(value, 0)) {
      return { ok: false, reason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
    }
    try {
      const serialized = JSON.stringify(value);
      if (typeof serialized !== "string") return { ok: false, reason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
      const byteLength = utf8ByteLength(serialized);
      if (byteLength > maxBytes) {
        return { ok: false, reason: "QUARANTINE_ENVELOPE_OVERSIZE", byteLength, maxBytes };
      }
      return { ok: true, byteLength, snapshot: JSON.parse(serialized) };
    } catch {
      return { ok: false, reason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
    }
  }

  function isValidQuarantineRoundId(roundId) {
    return typeof roundId === "string" &&
      roundId.length > 0 &&
      roundId.length <= 64 &&
      !FORBIDDEN_OBJECT_KEYS.has(roundId) &&
      !/\s/.test(roundId);
  }

  function projectWithoutQuarantinePayload(obj, payloadField, fallbackOwnerId = null) {
    if (!isPlainSafeObject(obj) || hasForbiddenOwnKeys(obj) || Object.getOwnPropertySymbols(obj).length > 0) {
      return null;
    }
    const projected = {};
    for (const key of Object.getOwnPropertyNames(obj)) {
      projected[key] = key === payloadField ? null : obj[key];
    }
    if ((projected.ownerId === undefined || projected.ownerId === null) && fallbackOwnerId) {
      projected.ownerId = fallbackOwnerId;
    }
    return projected;
  }

  function validateQuarantineEnvelopeItem(entry, expectedRoundId, expectedOwnerId = null) {
    if (!isValidQuarantineRoundId(expectedRoundId)) {
      return { ok: false, holdReason: "UNSAFE_ROUND_KEY_OR_COUNT" };
    }
    if (!isPlainSafeObject(entry) ||
        hasForbiddenOwnKeys(entry) ||
        Object.getOwnPropertySymbols(entry).length > 0 ||
        entry.roundId !== expectedRoundId ||
        !Object.prototype.hasOwnProperty.call(entry, "rawRecord")) {
      return { ok: false, holdReason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
    }
    if (entry.ownerId !== undefined && entry.ownerId !== null && expectedOwnerId && entry.ownerId !== expectedOwnerId) {
      return { ok: false, holdReason: "ARCHIVE_OWNER_MISMATCH" };
    }
    const recCheck = inspectRepresentableJsonEnvelope(entry.rawRecord, MAX_QUARANTINE_RECORD_BYTES);
    if (!recCheck.ok) {
      return { ok: false, holdReason: recCheck.reason, byteLength: recCheck.byteLength ?? null };
    }
    const resolvedOwnerId = expectedOwnerId || entry.ownerId || null;
    const rawMetaProj = projectWithoutQuarantinePayload(entry, "rawRecord", resolvedOwnerId);
    const rawMetaCheck = inspectRepresentableJsonEnvelope(rawMetaProj, MAX_QUARANTINE_ARCHIVE_META_BYTES);
    if (!rawMetaCheck.ok) {
      return { ok: false, holdReason: rawMetaCheck.reason, byteLength: rawMetaCheck.byteLength ?? null };
    }
    const safeMeta = rawMetaCheck.snapshot;
    const canonicalMeta = {
      envelopeVersion: 1,
      ownerId: resolvedOwnerId,
      roundId: expectedRoundId,
      knownRoundId: Boolean(Object.hasOwn(ROUND_DEFS, expectedRoundId)),
      quarantineReason: typeof safeMeta.quarantineReason === "string" && safeMeta.quarantineReason
        ? safeMeta.quarantineReason
        : (Object.hasOwn(ROUND_DEFS, expectedRoundId) ? "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION" : "UNKNOWN_LOCAL_ROUND_ID"),
      byteLength: recCheck.byteLength,
      enclosingSchemaVersion: Object.prototype.hasOwnProperty.call(safeMeta, "enclosingSchemaVersion")
        ? safeMeta.enclosingSchemaVersion
        : null,
      enclosingQuestionnaireVersion: Object.prototype.hasOwnProperty.call(safeMeta, "enclosingQuestionnaireVersion")
        ? safeMeta.enclosingQuestionnaireVersion
        : null,
      rawRecord: null
    };
    const canonicalMetaCheck = inspectRepresentableJsonEnvelope(canonicalMeta, MAX_QUARANTINE_ARCHIVE_META_BYTES);
    if (!canonicalMetaCheck.ok) {
      return { ok: false, holdReason: canonicalMetaCheck.reason, byteLength: canonicalMetaCheck.byteLength ?? null };
    }
    const fullEnvelope = canonicalMetaCheck.snapshot;
    fullEnvelope.rawRecord = recCheck.snapshot;
    const fullCheck = inspectRepresentableJsonEnvelope(fullEnvelope, MAX_QUARANTINE_ARCHIVE_ITEM_BYTES);
    if (!fullCheck.ok) {
      return { ok: false, holdReason: fullCheck.reason, byteLength: fullCheck.byteLength ?? null };
    }
    return {
      ok: true,
      snapshot: fullCheck.snapshot,
      byteLength: fullCheck.byteLength,
      rawByteLength: recCheck.byteLength,
      metaByteLength: canonicalMetaCheck.byteLength
    };
  }

  function validateQuarantineArchiveItem(item, expectedOwnerId = null) {
    if (!isPlainSafeObject(item) || hasForbiddenOwnKeys(item) || Object.getOwnPropertySymbols(item).length > 0) {
      return { ok: false, holdReason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
    }
    if (item.ownerId !== undefined && item.ownerId !== null && expectedOwnerId && item.ownerId !== expectedOwnerId) {
      return { ok: false, holdReason: "ARCHIVE_OWNER_MISMATCH" };
    }
    if (!Object.prototype.hasOwnProperty.call(item, "originalRecord") || !isValidQuarantineRoundId(item.roundId)) {
      return { ok: false, holdReason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
    }
    const origCheck = inspectRepresentableJsonEnvelope(item.originalRecord, MAX_QUARANTINE_RECORD_BYTES);
    if (!origCheck.ok) {
      return { ok: false, holdReason: origCheck.reason, byteLength: origCheck.byteLength ?? null };
    }
    const resolvedOwnerId = (item.ownerId === undefined || item.ownerId === null)
      ? (expectedOwnerId || null)
      : item.ownerId;
    const metaProj = projectWithoutQuarantinePayload(item, "originalRecord", resolvedOwnerId);
    const metaCheck = inspectRepresentableJsonEnvelope(metaProj, MAX_QUARANTINE_ARCHIVE_META_BYTES);
    if (!metaCheck.ok) {
      return { ok: false, holdReason: metaCheck.reason, byteLength: metaCheck.byteLength ?? null };
    }
    const fullCandidate = metaCheck.snapshot;
    fullCandidate.originalRecord = origCheck.snapshot;
    const itemCheck = inspectRepresentableJsonEnvelope(fullCandidate, MAX_QUARANTINE_ARCHIVE_ITEM_BYTES);
    if (!itemCheck.ok) {
      return { ok: false, holdReason: itemCheck.reason, byteLength: itemCheck.byteLength ?? null };
    }
    return {
      ok: true,
      snapshot: itemCheck.snapshot,
      byteLength: itemCheck.byteLength,
      originalByteLength: origCheck.byteLength,
      metaByteLength: metaCheck.byteLength
    };
  }

  function validateQuarantineArchiveArray(rawOriginals, expectedOwnerId = null) {
    if (rawOriginals === undefined) return { ok: true, list: undefined, byteLength: 2 };
    if (!Array.isArray(rawOriginals)) return { ok: false, holdReason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
    const clean = [];
    for (let i = 0; i < rawOriginals.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(rawOriginals, i)) {
        return { ok: false, holdReason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
      }
      const itemRes = validateQuarantineArchiveItem(rawOriginals[i], expectedOwnerId);
      if (!itemRes.ok) {
        return { ok: false, holdReason: itemRes.holdReason, byteLength: itemRes.byteLength ?? null };
      }
      clean.push(itemRes.snapshot);
    }
    const totalCheck = inspectRepresentableJsonEnvelope(clean, MAX_QUARANTINE_ENVELOPE_BYTES);
    if (!totalCheck.ok) {
      return { ok: false, holdReason: totalCheck.reason, byteLength: totalCheck.byteLength ?? null };
    }
    return { ok: true, list: totalCheck.snapshot, byteLength: totalCheck.byteLength };
  }

  function validateQuarantineStateBounds(rawEnvelopes, rawOriginals, expectedOwnerId = null) {
    const cleanEnvelopes = {};
    if (rawEnvelopes !== undefined && rawEnvelopes !== null) {
      if (!isPlainSafeObject(rawEnvelopes) || hasForbiddenOwnKeys(rawEnvelopes) || Object.getOwnPropertySymbols(rawEnvelopes).length > 0) {
        return { ok: false, holdReason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
      }
      const envKeys = Object.getOwnPropertyNames(rawEnvelopes);
      if (envKeys.length > MAX_STORED_ROUND_KEYS) {
        return { ok: false, holdReason: "QUARANTINE_ENVELOPE_OVERSIZE" };
      }
      for (const envKey of envKeys) {
        const envRes = validateQuarantineEnvelopeItem(rawEnvelopes[envKey], envKey, expectedOwnerId);
        if (!envRes.ok) {
          return { ok: false, holdReason: envRes.holdReason, byteLength: envRes.byteLength ?? null };
        }
        cleanEnvelopes[envKey] = envRes.snapshot;
      }
    }
    const archiveRes = validateQuarantineArchiveArray(rawOriginals, expectedOwnerId);
    if (!archiveRes.ok) {
      return { ok: false, holdReason: archiveRes.holdReason, byteLength: archiveRes.byteLength ?? null };
    }
    const combinedCheck = inspectRepresentableJsonEnvelope(
      { envelopes: cleanEnvelopes, originals: archiveRes.list || [] },
      MAX_QUARANTINE_ENVELOPE_BYTES
    );
    if (!combinedCheck.ok) {
      return { ok: false, holdReason: combinedCheck.reason, byteLength: combinedCheck.byteLength ?? null };
    }
    return {
      ok: true,
      envelopes: combinedCheck.snapshot.envelopes,
      originals: archiveRes.list !== undefined ? combinedCheck.snapshot.originals : undefined,
      byteLength: combinedCheck.byteLength
    };
  }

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

  function clone(obj) {
    return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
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

  function computeEtag(profileVersion, preferences, thisOrThatRounds = null, inferenceMode = null, lookExpression = null) {
    const hasLook = Boolean(lookExpression && (Number(lookExpression.updatedRevision || 0) > 0 || (lookExpression.state && lookExpression.state !== "unknown")));
    return 'W/"v' + Number(profileVersion || 1) + "-" + simpleHash(stableStringify({
      preferences,
      ...(thisOrThatRounds ? { thisOrThatRounds } : {}),
      ...(inferenceMode ? { inferenceMode } : {}),
      ...(hasLook ? { lookExpression } : {})
    })) + '"';
  }

  function createDefaultLookExpressionRecord() {
    return {
      id: "lookExpression",
      state: "unknown",
      value: null,
      provenance: "default",
      confidence: null,
      updatedAt: null,
      updatedRevision: 0
    };
  }

  function normalizeSingleLookId(rawEntry) {
    if (typeof rawEntry !== "string") return null;
    const trimmed = rawEntry.trim();
    if (!trimmed || trimmed.length > 80 || /https?:\/\//i.test(trimmed)) return null;
    if (Object.hasOwn(ALLOWED_LOOK_EXPRESSIONS, trimmed)) return trimmed;
    const lowered = trimmed.toLowerCase();
    if (Object.hasOwn(ALLOWED_LOOK_EXPRESSIONS, lowered)) return lowered;
    if (Object.hasOwn(LEGACY_LOOK_ALIAS_MAP, lowered)) return LEGACY_LOOK_ALIAS_MAP[lowered];
    return null;
  }

  function sortUniqueLookIds(ids) {
    const orderRank = id => ALLOWED_LOOK_EXPRESSIONS[id]?.order ?? 999;
    return [...new Set(ids)].sort((a, b) => (orderRank(a) - orderRank(b)) || a.localeCompare(b));
  }

  function validateLookExpressionMutation(rawInput, { defaultProvenance = "explicit" } = {}) {
    if (rawInput === undefined || rawInput === null) {
      return { ok: false, status: 400, error: "INVALID_LOOK_EXPRESSION", message: "Look expression payload must be an object, string, or array." };
    }
    if (Array.isArray(rawInput)) {
      rawInput = { state: "answered", value: rawInput };
    } else if (typeof rawInput === "string") {
      const lowered = rawInput.trim().toLowerCase();
      if (lowered === "clear") rawInput = { action: "clear" };
      else if (lowered === "skip") rawInput = { action: "skip" };
      else if (lowered === "no preference" || lowered === "no_preference") rawInput = { state: "no_preference" };
      else rawInput = { state: "answered", value: [rawInput] };
    } else if (typeof rawInput !== "object") {
      return { ok: false, status: 400, error: "INVALID_LOOK_EXPRESSION", message: "Look expression payload must be an object, string, or array." };
    }

    const provenance = rawInput.provenance || defaultProvenance || "explicit";
    if (!Object.hasOwn(PROVENANCE_RANK, provenance)) {
      return { ok: false, status: 422, error: "INVALID_PROVENANCE", message: "Invalid look expression provenance." };
    }

    if (rawInput.action === "clear" || rawInput.state === "clear") {
      return { ok: true, status: 200, action: "clear", state: "unknown", value: null, provenance };
    }
    if (rawInput.action === "skip" || rawInput.state === "skipped") {
      return { ok: true, status: 200, action: "skip", state: "skipped", value: null, provenance };
    }
    if (rawInput.state === "no_preference") {
      return { ok: true, status: 200, action: "answer", state: "no_preference", value: null, provenance };
    }
    if (rawInput.state !== undefined && rawInput.state !== "answered") {
      return { ok: false, status: 422, error: "INVALID_LOOK_EXPRESSION", message: "Unsupported look expression state." };
    }

    const rawList = rawInput.value !== undefined ? rawInput.value : rawInput.values;
    const items = Array.isArray(rawList)
      ? rawList
      : (typeof rawList === "string" && rawList.trim() ? [rawList.trim()] : null);
    if (!items || items.length === 0) {
      return { ok: false, status: 422, error: "INVALID_LOOK_EXPRESSION", message: "Select at least one look expression or use No preference / Clear." };
    }
    const lowerItems = items.map(v => typeof v === "string" ? v.trim().toLowerCase() : "");
    if (lowerItems.some(v => v === "no_preference" || v === "no preference")) {
      if (lowerItems.length > 1) {
        return { ok: false, status: 422, error: "INVALID_LOOK_EXPRESSION", message: "No preference cannot be combined with specific look expressions." };
      }
      return { ok: true, status: 200, action: "answer", state: "no_preference", value: null, provenance };
    }

    const mapped = [];
    for (const entry of items) {
      const canonicalId = normalizeSingleLookId(entry);
      if (!canonicalId) {
        return {
          ok: false,
          status: 422,
          error: "INVALID_LOOK_EXPRESSION",
          message: "Unsupported look expression choice (collections P004 are configured separately)."
        };
      }
      mapped.push(canonicalId);
    }
    const unique = sortUniqueLookIds(mapped);
    if (unique.length > LOOK_EXPRESSION_MAX_SELECT) {
      return {
        ok: false,
        status: 422,
        error: "LOOK_EXPRESSION_CAP_EXCEEDED",
        maxSelect: LOOK_EXPRESSION_MAX_SELECT,
        message: "Select at most " + LOOK_EXPRESSION_MAX_SELECT + " look expressions."
      };
    }
    return {
      ok: true,
      status: 200,
      action: "answer",
      state: "answered",
      value: unique,
      provenance
    };
  }

  function normalizeLookExpressionRecord(raw) {
    const base = createDefaultLookExpressionRecord();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
    const rev = Number.isSafeInteger(raw.updatedRevision) && raw.updatedRevision >= 0 ? raw.updatedRevision : 0;
    const prov = typeof raw.provenance === "string" && Object.hasOwn(PROVENANCE_RANK, raw.provenance) ? raw.provenance : "default";
    if (raw.state === "no_preference") {
      return { ...base, state: "no_preference", value: null, provenance: prov, updatedAt: raw.updatedAt || null, updatedRevision: rev };
    }
    if (raw.state === "skipped") {
      return { ...base, state: "skipped", value: null, provenance: prov, updatedAt: raw.updatedAt || null, updatedRevision: rev };
    }
    if (raw.state === "answered") {
      const rawVals = Array.isArray(raw.value) ? raw.value : (typeof raw.value === "string" ? [raw.value] : []);
      const clean = sortUniqueLookIds(rawVals.map(normalizeSingleLookId).filter(Boolean)).slice(0, LOOK_EXPRESSION_MAX_SELECT);
      if (clean.length > 0) {
        return { ...base, state: "answered", value: clean, provenance: prov, confidence: raw.confidence ?? null, updatedAt: raw.updatedAt || null, updatedRevision: rev };
      }
    }
    return {
      ...base,
      state: "unknown",
      value: null,
      provenance: rev > 0 ? prov : "default",
      updatedAt: raw.updatedAt || null,
      updatedRevision: rev,
      ...(raw.clearCause ? { clearCause: clone(raw.clearCause) } : {})
    };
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

  function createDefaultRoundRecord(roundDef) {
    return {
      roundId: roundDef.roundId,
      promptId: roundDef.promptId,
      photoPairId: roundDef.photoPairId,
      definitionVersion: roundDef.definitionVersion || CURRENT_ROUND_DEFINITION_VERSION,
      semanticsVersion: null,
      proposedParameterId: roundDef.proposedParameterId,
      state: "unknown",
      choice: null,
      selectedCardIds: [],
      provenance: "default",
      updatedAt: null,
      updatedRevision: 0,
      clearCause: null
    };
  }

  function createDefaultThisOrThatRounds() {
    const out = {};
    for (const roundDef of Object.values(ROUND_DEFS)) {
      out[roundDef.roundId] = createDefaultRoundRecord(roundDef);
    }
    return out;
  }

  function authoritativeRoundCards(roundDef, normalizedChoice) {
    if (normalizedChoice === "A") return [roundDef.optionA.cardId];
    if (normalizedChoice === "B") return [roundDef.optionB.cardId];
    if (normalizedChoice === "both") return [roundDef.optionA.cardId, roundDef.optionB.cardId];
    return [];
  }

  function hasMismatchedRoundIdentity(roundDef, rawRound, expectedCards) {
    if (!rawRound || typeof rawRound !== "object" || Array.isArray(rawRound)) return false;
    if (rawRound.roundId !== undefined && rawRound.roundId !== roundDef.roundId) return true;
    if (rawRound.promptId !== undefined && rawRound.promptId !== roundDef.promptId) return true;
    if (rawRound.photoPairId !== undefined && rawRound.photoPairId !== roundDef.photoPairId) return true;
    if (rawRound.proposedParameterId !== undefined && rawRound.proposedParameterId !== roundDef.proposedParameterId) return true;
    if (rawRound.selectedCardIds !== undefined) {
      if (!Array.isArray(rawRound.selectedCardIds) ||
          rawRound.selectedCardIds.length !== expectedCards.length ||
          rawRound.selectedCardIds.some((id, idx) => id !== expectedCards[idx])) {
        return true;
      }
    }
    return false;
  }

  function validateThisOrThatRoundMutation(roundKey, roundVal, { defaultProvenance = "explicit" } = {}) {
    if (!Object.hasOwn(ROUND_DEFS, roundKey)) {
      return { ok: false, status: 400, error: "UNKNOWN_THIS_OR_THAT_ROUND", roundId: roundKey };
    }
    if (roundVal === null || roundVal === undefined || Array.isArray(roundVal) ||
        (typeof roundVal !== "string" && typeof roundVal !== "object")) {
      return { ok: false, status: 400, error: "INVALID_THIS_OR_THAT_PAYLOAD", roundId: roundKey };
    }
    const roundDef = ROUND_DEFS[roundKey];
    const expectedDefVer = roundDef.definitionVersion || CURRENT_ROUND_DEFINITION_VERSION;
    let rawChoice;
    let provenance = defaultProvenance;
    let requestedSemanticsVersion = CURRENT_THIS_OR_THAT_SEMANTICS_VERSION;
    if (typeof roundVal === "object") {
      for (const forbidden of FORBIDDEN_CLIENT_CARD_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(roundVal, forbidden)) {
          return { ok: false, status: 422, error: "UNTRUSTED_CLIENT_CARD_METADATA", roundId: roundKey, field: forbidden };
        }
      }
      if ((roundVal.roundId !== undefined && roundVal.roundId !== roundDef.roundId) ||
          (roundVal.promptId !== undefined && roundVal.promptId !== roundDef.promptId) ||
          (roundVal.photoPairId !== undefined && roundVal.photoPairId !== roundDef.photoPairId) ||
          (roundVal.proposedParameterId !== undefined && roundVal.proposedParameterId !== roundDef.proposedParameterId)) {
        return { ok: false, status: 422, error: "INVALID_THIS_OR_THAT_CARD", roundId: roundKey };
      }
      if (roundVal.definitionVersion !== undefined && roundVal.definitionVersion !== null && roundVal.definitionVersion !== expectedDefVer) {
        return { ok: false, status: 422, error: "INVALID_THIS_OR_THAT_VERSION", roundId: roundKey };
      }
      if (roundVal.semanticsVersion !== undefined && roundVal.semanticsVersion !== null) {
        if (!Object.values(THIS_OR_THAT_SEMANTICS_VERSIONS).includes(roundVal.semanticsVersion)) {
          return { ok: false, status: 422, error: "INVALID_THIS_OR_THAT_VERSION", roundId: roundKey };
        }
        requestedSemanticsVersion = roundVal.semanticsVersion;
      }
      if (roundVal.action === "clear" || roundVal.state === "clear" || roundVal.state === "cleared") {
        rawChoice = "clear";
      } else if (roundVal.action === "skip" || roundVal.state === "skipped") {
        rawChoice = "skip";
      } else {
        rawChoice = roundVal.choice ?? roundVal.value ?? "";
      }
      if (roundVal.provenance !== undefined) {
        if (!["explicit", "onboarding"].includes(roundVal.provenance)) {
          return { ok: false, status: 422, error: "INVALID_PROVENANCE", roundId: roundKey };
        }
        provenance = roundVal.provenance;
      }
    } else {
      rawChoice = roundVal;
    }
    const clean = sanitizeText(rawChoice, 40);
    const normalized = clean === "skipped" ? "skip" : clean === "cleared" ? "clear" : clean;
    if (!["A", "B", "both", "neither", "skip", "clear"].includes(normalized)) {
      return { ok: false, status: 422, error: "INVALID_THIS_OR_THAT_CHOICE", roundId: roundKey };
    }
    const expectedCards = authoritativeRoundCards(roundDef, normalized);
    if (typeof roundVal === "object") {
      if (roundVal.cardId !== undefined) {
        const expectedSingle = normalized === "A" ? roundDef.optionA.cardId : normalized === "B" ? roundDef.optionB.cardId : null;
        if (!expectedSingle || roundVal.cardId !== expectedSingle) {
          return { ok: false, status: 422, error: "INVALID_THIS_OR_THAT_CARD", roundId: roundKey };
        }
      }
      if (hasMismatchedRoundIdentity(roundDef, roundVal, expectedCards)) {
        return { ok: false, status: 422, error: "INVALID_THIS_OR_THAT_CARD", roundId: roundKey };
      }
    }
    if (normalized === "clear") {
      return { ok: true, action: "clear", state: "cleared", choice: null, selectedCardIds: [], provenance, definitionVersion: expectedDefVer, semanticsVersion: null };
    }
    if (normalized === "skip") {
      return { ok: true, action: "skip", state: "skipped", choice: "skip", selectedCardIds: [], provenance, definitionVersion: expectedDefVer, semanticsVersion: null };
    }
    return {
      ok: true,
      action: "answer",
      state: "answered",
      choice: normalized,
      selectedCardIds: expectedCards,
      provenance,
      definitionVersion: expectedDefVer,
      semanticsVersion: requestedSemanticsVersion
    };
  }

  function isKnownSemanticsVersion(v) {
    return v === THIS_OR_THAT_SEMANTICS_VERSIONS.LEGACY_V1_SOFT_AVOID ||
      v === THIS_OR_THAT_SEMANTICS_VERSIONS.V2_NO_POSITIVE_INFERENCE;
  }

  function hasDeclaredPreExpansionProvenance(enclosingProfile) {
    // Absent or non-v1.2 enclosing metadata is never treated as pre-expansion provenance.
    if (!enclosingProfile || typeof enclosingProfile !== "object" || Array.isArray(enclosingProfile)) {
      return false;
    }
    return enclosingProfile.schemaVersion === "1.2.0" &&
      (enclosingProfile.questionnaireVersion === undefined || enclosingProfile.questionnaireVersion === "v1.2");
  }

  function stripInternalQuarantineMeta(obj) {
    const clean = {};
    for (const k of Object.getOwnPropertyNames(obj)) {
      if (FORBIDDEN_OBJECT_KEYS.has(k) || INTERNAL_QUARANTINE_META_KEYS.has(k)) continue;
      clean[k] = obj[k];
    }
    return clean;
  }

  function normalizeStoredRoundRecord(roundDef, incoming, enclosingProfile = null) {
    const base = createDefaultRoundRecord(roundDef);
    if (incoming === undefined) return base;
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
      const malEnv = inspectRepresentableJsonEnvelope(incoming, MAX_QUARANTINE_RECORD_BYTES);
      const stub = {
        ...base,
        semanticsVersion: null,
        state: "unknown",
        choice: null,
        selectedCardIds: [],
        provenance: "default",
        versionQuarantined: true,
        quarantineReason: malEnv.ok ? "MALFORMED_LOCAL_ROUND_RECORD" : malEnv.reason
      };
      if (malEnv.ok) stub.rawQuarantinedRecord = malEnv.snapshot;
      else stub.unresolvableEnvelope = true;
      return stub;
    }
    let state = "unknown";
    if (VALID_ROUND_STATES.has(incoming.state)) state = incoming.state;
    else if (incoming.choice === "skip" || incoming.choice === "skipped") state = "skipped";
    else if (incoming.choice === "clear" || incoming.state === "clear") state = "cleared";
    else if (["A", "B", "both", "neither"].includes(incoming.choice)) state = "answered";
    let choice = null;
    if (state === "answered") {
      if (["A", "B", "both", "neither"].includes(incoming.choice)) choice = incoming.choice;
      else state = "unknown";
    } else if (state === "skipped") {
      choice = "skip";
    }
    const rev = Number.isSafeInteger(incoming.updatedRevision) && incoming.updatedRevision >= 0
      ? incoming.updatedRevision
      : 0;
    const provenance = ["explicit", "onboarding", "default"].includes(incoming.provenance)
      ? incoming.provenance
      : (state === "unknown" ? "default" : "onboarding");
    const expectedDefVer = roundDef.definitionVersion || CURRENT_ROUND_DEFINITION_VERSION;
    const rawDefProvided = Object.prototype.hasOwnProperty.call(incoming, "definitionVersion") &&
      incoming.definitionVersion !== undefined && incoming.definitionVersion !== null;
    const rawSemProvided = Object.prototype.hasOwnProperty.call(incoming, "semanticsVersion") &&
      incoming.semanticsVersion !== undefined && incoming.semanticsVersion !== null;
    const rawQuarantineFlag = incoming.versionQuarantined === true;
    const rawUnresolvableFlag = incoming.unresolvableEnvelope === true;
    const ownNames = Object.getOwnPropertyNames(incoming);
    const hasUnknownKeys = ownNames.some(k => !KNOWN_STORED_ROUND_KEYS.has(k) && !INTERNAL_QUARANTINE_META_KEYS.has(k));
    const hasUnrecognizedState = incoming.state !== undefined && incoming.state !== null &&
      !VALID_ROUND_STATES.has(incoming.state) && incoming.state !== "clear";
    const hasUnrecognizedChoice = state === "unknown" && incoming.state === "answered" &&
      !["A", "B", "both", "neither"].includes(incoming.choice);
    const expectedCardsForCheck = state === "answered" ? authoritativeRoundCards(roundDef, choice) : [];
    const identityMismatched = hasMismatchedRoundIdentity(roundDef, incoming, expectedCardsForCheck);

    let definitionVersion = rawDefProvided ? clone(incoming.definitionVersion) : expectedDefVer;
    let semanticsVersion = null;
    let versionQuarantined = rawQuarantineFlag || rawUnresolvableFlag;
    let quarantineReason = typeof incoming.quarantineReason === "string" && incoming.quarantineReason
      ? incoming.quarantineReason
      : null;
    let rawSemanticsVersion = Object.prototype.hasOwnProperty.call(incoming, "rawSemanticsVersion")
      ? clone(incoming.rawSemanticsVersion)
      : undefined;
    let rawDefinitionVersion = Object.prototype.hasOwnProperty.call(incoming, "rawDefinitionVersion")
      ? clone(incoming.rawDefinitionVersion)
      : undefined;
    let rawEnclosingSchemaVersion = Object.prototype.hasOwnProperty.call(incoming, "rawEnclosingSchemaVersion")
      ? clone(incoming.rawEnclosingSchemaVersion)
      : undefined;
    const rawState = Object.prototype.hasOwnProperty.call(incoming, "rawState")
      ? clone(incoming.rawState)
      : (incoming.state !== undefined && !VALID_ROUND_STATES.has(incoming.state) && incoming.state !== "clear" ? clone(incoming.state) : undefined);
    const rawChoice = Object.prototype.hasOwnProperty.call(incoming, "rawChoice")
      ? clone(incoming.rawChoice)
      : (incoming.choice !== undefined && incoming.choice !== null && incoming.choice !== choice && incoming.choice !== "skipped" && incoming.choice !== "cleared" ? clone(incoming.choice) : undefined);

    if (rawDefProvided && incoming.definitionVersion !== expectedDefVer) {
      versionQuarantined = true;
      quarantineReason = quarantineReason || "UNSUPPORTED_ROUND_DEFINITION_VERSION";
      if (rawDefinitionVersion === undefined) rawDefinitionVersion = clone(incoming.definitionVersion);
    }

    if (rawQuarantineFlag || rawUnresolvableFlag) {
      versionQuarantined = true;
      quarantineReason = quarantineReason || "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION";
      semanticsVersion = rawSemProvided
        ? clone(incoming.semanticsVersion)
        : (rawSemanticsVersion !== undefined ? clone(rawSemanticsVersion) : null);
      if (rawSemanticsVersion === undefined) {
        rawSemanticsVersion = rawSemProvided ? clone(incoming.semanticsVersion) : null;
      }
    } else if (rawSemProvided) {
      if (isKnownSemanticsVersion(incoming.semanticsVersion)) {
        semanticsVersion = state === "answered" ? incoming.semanticsVersion : null;
      } else {
        versionQuarantined = true;
        quarantineReason = quarantineReason || "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION";
        semanticsVersion = clone(incoming.semanticsVersion);
        rawSemanticsVersion = clone(incoming.semanticsVersion);
      }
    } else if (state === "answered") {
      if (hasDeclaredPreExpansionProvenance(enclosingProfile)) {
        semanticsVersion = THIS_OR_THAT_SEMANTICS_VERSIONS.LEGACY_V1_SOFT_AVOID;
      } else {
        versionQuarantined = true;
        quarantineReason = quarantineReason || "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION";
        semanticsVersion = null;
        if (rawSemanticsVersion === undefined) rawSemanticsVersion = null;
        if (rawEnclosingSchemaVersion === undefined) {
          rawEnclosingSchemaVersion = enclosingProfile && Object.prototype.hasOwnProperty.call(enclosingProfile, "schemaVersion")
            ? clone(enclosingProfile.schemaVersion)
            : null;
        }
      }
    }

    if (hasUnknownKeys || hasUnrecognizedState || hasUnrecognizedChoice) {
      versionQuarantined = true;
      quarantineReason = quarantineReason || (hasUnknownKeys ? "UNSUPPORTED_ROUND_DEFINITION_VERSION" : "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION");
    }
    if (!versionQuarantined && identityMismatched) {
      versionQuarantined = true;
      quarantineReason = quarantineReason || "INVALID_REMOTE_ROUND_IDENTITY";
    } else if (identityMismatched && !quarantineReason) {
      quarantineReason = "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION";
    }

    let rawEnvelopeCheck = null;
    if (versionQuarantined) {
      const rawCandidate = Object.prototype.hasOwnProperty.call(incoming, "rawQuarantinedRecord")
        ? incoming.rawQuarantinedRecord
        : (rawQuarantineFlag ? stripInternalQuarantineMeta(incoming) : incoming);
      rawEnvelopeCheck = rawUnresolvableFlag
        ? { ok: false, reason: quarantineReason || "QUARANTINE_ENVELOPE_UNREPRESENTABLE" }
        : inspectRepresentableJsonEnvelope(rawCandidate, MAX_QUARANTINE_RECORD_BYTES);
      if (!rawEnvelopeCheck.ok) {
        quarantineReason = rawEnvelopeCheck.reason;
      }
    }

    const out = {
      ...base,
      definitionVersion,
      semanticsVersion,
      state: versionQuarantined && (hasUnrecognizedState || hasUnrecognizedChoice || identityMismatched || hasUnknownKeys) ? "unknown" : state,
      choice: versionQuarantined && (hasUnrecognizedState || hasUnrecognizedChoice || identityMismatched || hasUnknownKeys) ? null : choice,
      selectedCardIds: versionQuarantined ? [] : (state === "answered" ? expectedCardsForCheck : []),
      provenance,
      updatedAt: typeof incoming.updatedAt === "string" ? incoming.updatedAt : null,
      updatedRevision: rev,
      clearCause: !versionQuarantined && state === "cleared" && incoming.clearCause && typeof incoming.clearCause === "object"
        ? clone(incoming.clearCause)
        : null
    };
    if (versionQuarantined) {
      out.versionQuarantined = true;
      out.quarantineReason = quarantineReason || "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION";
      if (rawSemanticsVersion !== undefined) out.rawSemanticsVersion = rawSemanticsVersion;
      if (rawDefinitionVersion !== undefined) out.rawDefinitionVersion = rawDefinitionVersion;
      if (rawEnclosingSchemaVersion !== undefined) out.rawEnclosingSchemaVersion = rawEnclosingSchemaVersion;
      if (rawState !== undefined) out.rawState = rawState;
      if (rawChoice !== undefined) out.rawChoice = rawChoice;
      if (rawEnvelopeCheck?.ok) out.rawQuarantinedRecord = rawEnvelopeCheck.snapshot;
      else out.unresolvableEnvelope = true;
    }
    return out;
  }

  function inspectAndNormalizeStoredRounds(rawRounds, enclosingProfile = null, options = {}) {
    const out = createDefaultThisOrThatRounds();
    const envelopes = {};
    const ownerId = options.ownerId ?? (typeof enclosingProfile?.ownerId === "string" ? enclosingProfile.ownerId : null);
    const existingEnvelopesRaw = options.existingEnvelopes !== undefined
      ? options.existingEnvelopes
      : enclosingProfile?.quarantinedRoundEnvelopes;
    const validatedExisting = {};

    const safeEnclosingVersionField = propName => {
      if (!enclosingProfile || !Object.prototype.hasOwnProperty.call(enclosingProfile, propName)) {
        return { ok: true, value: null };
      }
      const chk = inspectRepresentableJsonEnvelope(enclosingProfile[propName], MAX_QUARANTINE_ARCHIVE_META_BYTES);
      return chk.ok ? { ok: true, value: chk.snapshot } : { ok: false, holdReason: chk.reason, byteLength: chk.byteLength ?? null };
    };
    const enclosingSchemaCheck = safeEnclosingVersionField("schemaVersion");
    if (!enclosingSchemaCheck.ok) {
      return { ok: false, holdReason: enclosingSchemaCheck.holdReason, byteLength: enclosingSchemaCheck.byteLength ?? null };
    }
    const enclosingQuestionnaireCheck = safeEnclosingVersionField("questionnaireVersion");
    if (!enclosingQuestionnaireCheck.ok) {
      return { ok: false, holdReason: enclosingQuestionnaireCheck.holdReason, byteLength: enclosingQuestionnaireCheck.byteLength ?? null };
    }

    if (existingEnvelopesRaw !== undefined && existingEnvelopesRaw !== null) {
      if (!isPlainSafeObject(existingEnvelopesRaw) || hasForbiddenOwnKeys(existingEnvelopesRaw) || Object.getOwnPropertySymbols(existingEnvelopesRaw).length > 0) {
        return { ok: false, holdReason: "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
      }
      const envKeys = Object.getOwnPropertyNames(existingEnvelopesRaw);
      if (envKeys.length > MAX_STORED_ROUND_KEYS) {
        return { ok: false, holdReason: "QUARANTINE_ENVELOPE_OVERSIZE" };
      }
      for (const envKey of envKeys) {
        const envRes = validateQuarantineEnvelopeItem(existingEnvelopesRaw[envKey], envKey, ownerId);
        if (!envRes.ok) {
          return { ok: false, holdReason: envRes.holdReason, byteLength: envRes.byteLength ?? null };
        }
        validatedExisting[envKey] = envRes.snapshot;
      }
    }

    const buildAndValidateEnvelope = (roundId, knownRoundId, qReason, rawRecCheck) => validateQuarantineEnvelopeItem({
      envelopeVersion: 1,
      ownerId: ownerId || null,
      roundId,
      knownRoundId,
      quarantineReason: qReason,
      byteLength: rawRecCheck.byteLength,
      enclosingSchemaVersion: enclosingSchemaCheck.value,
      enclosingQuestionnaireVersion: enclosingQuestionnaireCheck.value,
      rawRecord: rawRecCheck.snapshot
    }, roundId, ownerId);

    if (rawRounds !== undefined && rawRounds !== null) {
      if (!isPlainSafeObject(rawRounds) || hasForbiddenOwnKeys(rawRounds)) {
        return { ok: false, holdReason: "UNSAFE_ROUND_KEY_OR_COUNT" };
      }
      const roundKeys = Object.getOwnPropertyNames(rawRounds);
      if (roundKeys.length > MAX_STORED_ROUND_KEYS) {
        return { ok: false, holdReason: "UNSAFE_ROUND_KEY_OR_COUNT" };
      }
      for (const rk of roundKeys) {
        if (!isValidQuarantineRoundId(rk)) {
          return { ok: false, holdReason: "UNSAFE_ROUND_KEY_OR_COUNT" };
        }
      }

      for (const roundDef of Object.values(ROUND_DEFS)) {
        const roundId = roundDef.roundId;
        if (Object.hasOwn(rawRounds, roundId)) {
          const norm = normalizeStoredRoundRecord(roundDef, rawRounds[roundId], enclosingProfile);
          if (norm.unresolvableEnvelope) {
            return { ok: false, holdReason: norm.quarantineReason || "QUARANTINE_ENVELOPE_UNREPRESENTABLE" };
          }
          if (norm.versionQuarantined) {
            const authRaw = Object.hasOwn(validatedExisting, roundId)
              ? clone(validatedExisting[roundId].rawRecord)
              : norm.rawQuarantinedRecord;
            const authCheck = inspectRepresentableJsonEnvelope(authRaw, MAX_QUARANTINE_RECORD_BYTES);
            if (!authCheck.ok) {
              return { ok: false, holdReason: authCheck.reason, byteLength: authCheck.byteLength ?? null };
            }
            norm.rawQuarantinedRecord = authCheck.snapshot;
            if (Object.hasOwn(validatedExisting, roundId)) {
              envelopes[roundId] = validatedExisting[roundId];
            } else {
              const builtEnv = buildAndValidateEnvelope(
                roundId,
                true,
                norm.quarantineReason || "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION",
                authCheck
              );
              if (!builtEnv.ok) {
                return { ok: false, holdReason: builtEnv.holdReason, byteLength: builtEnv.byteLength ?? null };
              }
              envelopes[roundId] = builtEnv.snapshot;
            }
          }
          out[roundId] = norm;
        } else if (Object.hasOwn(validatedExisting, roundId)) {
          const envEntry = validatedExisting[roundId];
          const restoredNorm = normalizeStoredRoundRecord(roundDef, envEntry.rawRecord, enclosingProfile);
          restoredNorm.versionQuarantined = true;
          restoredNorm.quarantineReason = envEntry.quarantineReason;
          restoredNorm.rawQuarantinedRecord = clone(envEntry.rawRecord);
          out[roundId] = restoredNorm;
          envelopes[roundId] = envEntry;
        }
      }

      for (const rk of roundKeys) {
        if (Object.hasOwn(ROUND_DEFS, rk)) continue;
        const incomingUnknown = rawRounds[rk];
        const rawSource = Object.hasOwn(validatedExisting, rk)
          ? clone(validatedExisting[rk].rawRecord)
          : (incomingUnknown && typeof incomingUnknown === "object" && !Array.isArray(incomingUnknown) && incomingUnknown.unknownRoundId === true && Object.prototype.hasOwnProperty.call(incomingUnknown, "rawQuarantinedRecord"))
            ? incomingUnknown.rawQuarantinedRecord
            : incomingUnknown;
        const envCheck = inspectRepresentableJsonEnvelope(rawSource, MAX_QUARANTINE_RECORD_BYTES);
        if (!envCheck.ok) {
          return { ok: false, holdReason: envCheck.reason, byteLength: envCheck.byteLength ?? null };
        }
        const safeRev = isPlainSafeObject(incomingUnknown) && Number.isSafeInteger(incomingUnknown.updatedRevision) && incomingUnknown.updatedRevision >= 0
          ? incomingUnknown.updatedRevision
          : 0;
        const qReason = isPlainSafeObject(incomingUnknown) && typeof incomingUnknown.quarantineReason === "string" && incomingUnknown.quarantineReason
          ? incomingUnknown.quarantineReason
          : "UNKNOWN_LOCAL_ROUND_ID";
        if (Object.hasOwn(validatedExisting, rk)) {
          envelopes[rk] = validatedExisting[rk];
        } else {
          const builtUnknownEnv = buildAndValidateEnvelope(rk, false, qReason, envCheck);
          if (!builtUnknownEnv.ok) {
            return { ok: false, holdReason: builtUnknownEnv.holdReason, byteLength: builtUnknownEnv.byteLength ?? null };
          }
          envelopes[rk] = builtUnknownEnv.snapshot;
        }
        out[rk] = {
          roundId: rk,
          unknownRoundId: true,
          versionQuarantined: true,
          quarantineReason: qReason,
          definitionVersion: isPlainSafeObject(incomingUnknown) && incomingUnknown.definitionVersion !== undefined
            ? clone(incomingUnknown.definitionVersion)
            : null,
          semanticsVersion: isPlainSafeObject(incomingUnknown) && incomingUnknown.semanticsVersion !== undefined
            ? clone(incomingUnknown.semanticsVersion)
            : null,
          state: "unknown",
          choice: null,
          selectedCardIds: [],
          provenance: "default",
          updatedAt: isPlainSafeObject(incomingUnknown) && typeof incomingUnknown.updatedAt === "string"
            ? incomingUnknown.updatedAt
            : null,
          updatedRevision: safeRev,
          clearCause: null,
          rawQuarantinedRecord: clone(envCheck.snapshot)
        };
      }
    }

    for (const [envKey, envEntry] of Object.entries(validatedExisting)) {
      if (!Object.hasOwn(envelopes, envKey) && !Object.hasOwn(ROUND_DEFS, envKey)) {
        envelopes[envKey] = envEntry;
        out[envKey] = {
          roundId: envKey,
          unknownRoundId: true,
          versionQuarantined: true,
          quarantineReason: envEntry.quarantineReason || "UNKNOWN_LOCAL_ROUND_ID",
          definitionVersion: isPlainSafeObject(envEntry.rawRecord) && envEntry.rawRecord.definitionVersion !== undefined
            ? clone(envEntry.rawRecord.definitionVersion)
            : null,
          semanticsVersion: isPlainSafeObject(envEntry.rawRecord) && envEntry.rawRecord.semanticsVersion !== undefined
            ? clone(envEntry.rawRecord.semanticsVersion)
            : null,
          state: "unknown",
          choice: null,
          selectedCardIds: [],
          provenance: "default",
          updatedAt: isPlainSafeObject(envEntry.rawRecord) && typeof envEntry.rawRecord.updatedAt === "string"
            ? envEntry.rawRecord.updatedAt
            : null,
          updatedRevision: isPlainSafeObject(envEntry.rawRecord) && Number.isSafeInteger(envEntry.rawRecord.updatedRevision) && envEntry.rawRecord.updatedRevision >= 0
            ? envEntry.rawRecord.updatedRevision
            : 0,
          clearCause: null,
          rawQuarantinedRecord: clone(envEntry.rawRecord)
        };
      }
    }

    const rawOriginalsSource = options.existingOriginals !== undefined
      ? options.existingOriginals
      : (enclosingProfile ? enclosingProfile.quarantinedRoundOriginals : undefined);
    const stateCheck = validateQuarantineStateBounds(envelopes, rawOriginalsSource, ownerId);
    if (!stateCheck.ok) {
      return { ok: false, holdReason: stateCheck.holdReason, byteLength: stateCheck.byteLength ?? null };
    }
    return { ok: true, rounds: out, envelopes: stateCheck.envelopes, originals: stateCheck.originals };
  }

  function normalizeStoredRoundMap(rawRounds, enclosingProfile = null) {
    const res = inspectAndNormalizeStoredRounds(rawRounds, enclosingProfile);
    if (res.ok) return res.rounds;
    const held = createDefaultThisOrThatRounds();
    for (const roundDef of Object.values(ROUND_DEFS)) {
      held[roundDef.roundId].versionQuarantined = true;
      held[roundDef.roundId].quarantineReason = res.holdReason || "QUARANTINE_ENVELOPE_UNREPRESENTABLE";
      held[roundDef.roundId].unresolvableEnvelope = true;
    }
    return held;
  }

  function serializeRoundRecordForWire(roundDef, incoming, enclosingProfile = null) {
    const norm = normalizeStoredRoundRecord(roundDef, incoming, enclosingProfile);
    // Canonical wire shape omits derived constants and never exposes local rawQuarantinedRecord envelopes.
    const wire = {
      roundId: norm.roundId,
      state: norm.state,
      choice: norm.choice,
      provenance: norm.provenance,
      updatedAt: norm.updatedAt,
      updatedRevision: norm.updatedRevision,
      clearCause: norm.clearCause
    };
    if (norm.definitionVersion !== null && norm.definitionVersion !== undefined) {
      wire.definitionVersion = norm.definitionVersion;
    }
    if (norm.semanticsVersion !== null && norm.semanticsVersion !== undefined) {
      wire.semanticsVersion = norm.semanticsVersion;
    }
    if (norm.versionQuarantined) {
      wire.versionQuarantined = true;
      wire.quarantineReason = norm.quarantineReason || "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION";
      if (Object.prototype.hasOwnProperty.call(norm, "rawSemanticsVersion")) {
        wire.rawSemanticsVersion = clone(norm.rawSemanticsVersion);
      }
      if (Object.prototype.hasOwnProperty.call(norm, "rawDefinitionVersion")) {
        wire.rawDefinitionVersion = clone(norm.rawDefinitionVersion);
      }
      if (Object.prototype.hasOwnProperty.call(norm, "rawEnclosingSchemaVersion")) {
        wire.rawEnclosingSchemaVersion = clone(norm.rawEnclosingSchemaVersion);
      }
      if (Object.prototype.hasOwnProperty.call(norm, "rawState")) wire.rawState = clone(norm.rawState);
      if (Object.prototype.hasOwnProperty.call(norm, "rawChoice")) wire.rawChoice = clone(norm.rawChoice);
    }
    return wire;
  }

  function serializeRoundMapForWire(rawRounds, enclosingProfile = null) {
    const res = inspectAndNormalizeStoredRounds(rawRounds, enclosingProfile);
    const normalized = res.ok ? res.rounds : normalizeStoredRoundMap(rawRounds, enclosingProfile);
    const out = {};
    for (const roundDef of Object.values(ROUND_DEFS)) {
      out[roundDef.roundId] = serializeRoundRecordForWire(roundDef, normalized[roundDef.roundId], enclosingProfile);
    }
    for (const [rKey, rRec] of Object.entries(normalized)) {
      if (Object.hasOwn(ROUND_DEFS, rKey) || !rRec) continue;
      out[rKey] = {
        roundId: rKey,
        unknownRoundId: true,
        versionQuarantined: true,
        quarantineReason: rRec.quarantineReason || "UNKNOWN_LOCAL_ROUND_ID",
        definitionVersion: rRec.definitionVersion ?? null,
        semanticsVersion: rRec.semanticsVersion ?? null,
        state: "unknown",
        choice: null,
        provenance: "default",
        updatedAt: rRec.updatedAt || null,
        updatedRevision: rRec.updatedRevision || 0,
        clearCause: null
      };
    }
    return out;
  }

  function getQuarantinedRounds(profile) {
    if (!profile || typeof profile !== "object") return [];
    const rounds = profile.thisOrThatRounds && typeof profile.thisOrThatRounds === "object" ? profile.thisOrThatRounds : {};
    const envelopes = profile.quarantinedRoundEnvelopes && typeof profile.quarantinedRoundEnvelopes === "object"
      ? profile.quarantinedRoundEnvelopes
      : {};
    const keys = [...new Set([...Object.keys(rounds), ...Object.keys(envelopes)])];
    const list = [];
    for (const roundId of keys) {
      const rec = rounds[roundId];
      const env = envelopes[roundId];
      if ((rec && (rec.versionQuarantined === true || rec.unknownRoundId === true)) || env) {
        const rawRec = env && Object.prototype.hasOwnProperty.call(env, "rawRecord")
          ? clone(env.rawRecord)
          : (rec && Object.prototype.hasOwnProperty.call(rec, "rawQuarantinedRecord") ? clone(rec.rawQuarantinedRecord) : null);
        list.push({
          roundId,
          knownRoundId: Boolean(Object.hasOwn(ROUND_DEFS, roundId)),
          quarantineReason: (rec?.quarantineReason || env?.quarantineReason || "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION"),
          semanticsVersion: rec?.semanticsVersion ?? null,
          rawSemanticsVersion: rec && Object.prototype.hasOwnProperty.call(rec, "rawSemanticsVersion")
            ? clone(rec.rawSemanticsVersion)
            : (rec?.semanticsVersion ?? (isPlainSafeObject(rawRec) ? clone(rawRec.semanticsVersion ?? null) : null)),
          definitionVersion: rec?.definitionVersion ?? null,
          rawDefinitionVersion: rec && Object.prototype.hasOwnProperty.call(rec, "rawDefinitionVersion")
            ? clone(rec.rawDefinitionVersion)
            : (rec?.definitionVersion ?? (isPlainSafeObject(rawRec) ? clone(rawRec.definitionVersion ?? null) : null)),
          rawEnclosingSchemaVersion: rec && Object.prototype.hasOwnProperty.call(rec, "rawEnclosingSchemaVersion")
            ? clone(rec.rawEnclosingSchemaVersion)
            : (env?.enclosingSchemaVersion ?? null),
          updatedRevision: rec?.updatedRevision ?? 0,
          rawRecord: rawRec
        });
      }
    }
    return list;
  }

  function hasRoundVersionQuarantine(profile) {
    if (!profile || typeof profile !== "object") return false;
    if (profile.storageHoldQuarantined === true) return true;
    if (profile.quarantinedRoundEnvelopes && typeof profile.quarantinedRoundEnvelopes === "object" && Object.keys(profile.quarantinedRoundEnvelopes).length > 0) {
      return true;
    }
    return getQuarantinedRounds(profile).length > 0;
  }

  function createEmptyStyleProfile(ownerId = null) {
    const preferences = {};
    for (const paramDef of defs.PREFERENCE_REGISTRY) {
      preferences[paramDef.id] = createDefaultParameterRecord(paramDef);
    }
    const thisOrThatRounds = createDefaultThisOrThatRounds();
    const lookExpression = createDefaultLookExpressionRecord();
    const profileVersion = 1;
    return {
      schemaVersion: "1.2.0",
      questionnaireVersion: defs.QUESTIONNAIRE_VERSION || "v1.2",
      ownerId: ownerId || null,
      profileVersion,
      etag: computeEtag(profileVersion, preferences, thisOrThatRounds, "review_first", lookExpression),
      curationCacheVersion: 1,
      inferenceMode: "review_first",
      updatedAt: nowIso(),
      lookExpression,
      preferences,
      thisOrThatRounds,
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

  function dedupePreservingOrder(rawVal, maxLen = 64) {
    let raw;
    if (Array.isArray(rawVal)) {
      raw = rawVal;
    } else if (typeof rawVal === "string") {
      raw = rawVal.trim() ? rawVal.split(/[,;\n]+/) : [];
    } else {
      return { ok: false, status: 422, error: "UNTRUSTED_CLIENT_STYLE_METADATA" };
    }
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (typeof item !== "string") {
        return { ok: false, status: 422, error: "UNTRUSTED_CLIENT_STYLE_METADATA" };
      }
      const clean = sanitizeText(item, maxLen);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
    return { ok: true, list: out };
  }

  function validateAndNormalizeParameterValue(paramId, state, rawValue, options = {}) {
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
    if (type === "style_directions") {
      const ordered = dedupePreservingOrder(rawValue, 64);
      if (!ordered.ok) return { ok: false, status: ordered.status, error: ordered.error, parameterId: paramId };
      const list = ordered.list;
      if (!list.length) return { ok: false, error: "EMPTY_LIST_VALUE", parameterId: paramId };
      for (const id of list) {
        if (!Object.prototype.hasOwnProperty.call(ALLOWED_STYLE_DIRECTIONS, id) &&
            !Object.prototype.hasOwnProperty.call(ALLOWED_PHOTO_CARDS, id)) {
          return {
            ok: false,
            status: 422,
            error: id.startsWith("ref_") ? "UNKNOWN_PHOTO_REFERENCE_CARD" : "UNKNOWN_STYLE_DIRECTION_ID",
            parameterId: paramId
          };
        }
      }
      const maxEstablished = paramDef.maxSelect || STYLE_PREFERENCE_CAPS.profileEstablished;
      if (list.length > maxEstablished) {
        const curRec = typeof options?.existingRecord === "object" ? options.existingRecord : null;
        const isStrictlyReducingOverCap = Boolean(
          curRec?.state === "answered" &&
          Array.isArray(curRec.value) &&
          curRec.value.length > maxEstablished &&
          list.length <= curRec.value.length &&
          list.every(id => curRec.value.includes(id))
        );
        if (!isStrictlyReducingOverCap) {
          return {
            ok: false,
            status: 422,
            error: "ESTABLISHED_STYLE_CAP_EXCEEDED",
            parameterId: paramId,
            maxSelect: maxEstablished,
            message: "Choose up to " + maxEstablished + " established style directions. Remove one before adding another — existing selections were kept."
          };
        }
      }
      return { ok: true, state: "answered", value: list };
    }
    if (paramId === "P014") {
      const ordered = dedupePreservingOrder(rawValue, 64);
      if (!ordered.ok) return { ok: false, status: ordered.status, error: ordered.error, parameterId: paramId };
      const list = ordered.list;
      if (!list.length) return { ok: false, error: "EMPTY_LIST_VALUE", parameterId: paramId };
      for (const id of list) {
        if (id !== "keep_current" &&
            !Object.prototype.hasOwnProperty.call(ALLOWED_STYLE_DIRECTIONS, id) &&
            !Object.prototype.hasOwnProperty.call(ALLOWED_LEGACY_EXPLORATION_THEMES, id)) {
          return { ok: false, status: 422, error: "UNKNOWN_EXPLORATION_STYLE_ID", parameterId: paramId };
        }
      }
      if (list.includes("keep_current") && list.length > 1) {
        return {
          ok: false,
          status: 422,
          error: "KEEP_CURRENT_EXCLUSIVE",
          parameterId: paramId,
          message: "Keep close to current style cannot be combined with exploration directions."
        };
      }
      const maxExploration = paramDef.maxSelect || STYLE_PREFERENCE_CAPS.exploration;
      if (list.length > maxExploration) {
        const curRec = typeof options?.existingRecord === "object" ? options.existingRecord : null;
        const isStrictlyReducingOverCap = Boolean(
          curRec?.state === "answered" &&
          Array.isArray(curRec.value) &&
          curRec.value.length > maxExploration &&
          list.length <= curRec.value.length &&
          list.every(id => curRec.value.includes(id))
        );
        if (!isStrictlyReducingOverCap) {
          return {
            ok: false,
            status: 422,
            error: "EXPLORATION_STYLE_CAP_EXCEEDED",
            parameterId: paramId,
            maxSelect: maxExploration,
            message: "Choose up to " + maxExploration + " exploration style directions. Remove one before adding another — existing selections were kept."
          };
        }
      }
      return { ok: true, state: "answered", value: list };
    }
    if (type === "photo_refs") {
      const ordered = dedupePreservingOrder(rawValue, 64);
      if (!ordered.ok) return { ok: false, status: ordered.status, error: ordered.error, parameterId: paramId };
      const list = ordered.list;
      if (!list.length) return { ok: false, error: "EMPTY_LIST_VALUE", parameterId: paramId };
      if (!list.every(id => Object.prototype.hasOwnProperty.call(ALLOWED_PHOTO_CARDS, id))) {
        return { ok: false, status: 422, error: "UNKNOWN_PHOTO_REFERENCE_CARD", parameterId: paramId };
      }
      const maxItems = paramDef.maxSelect || 6;
      if (list.length > maxItems) {
        return { ok: false, status: 422, error: "PARAMETER_MAX_SELECT_EXCEEDED", parameterId: paramId, maxSelect: maxItems };
      }
      return { ok: true, state: "answered", value: list };
    }
    if (type === "multi_select" || type === "chip_list" || type === "text_tags" || type === "exclusions" || type === "rank_list") {
      const ordered = dedupePreservingOrder(rawValue, 64);
      if (!ordered.ok) return { ok: false, status: ordered.status, error: ordered.error, parameterId: paramId };
      const list = ordered.list;
      if (!list.length) return { ok: false, error: "EMPTY_LIST_VALUE", parameterId: paramId };
      if ((type === "multi_select" || type === "rank_list") &&
          Array.isArray(paramDef.options) &&
          paramDef.options.length > 0 &&
          !paramDef.options.includes("custom") &&
          !paramDef.options.includes("other")) {
        const allowed = new Set([
          ...paramDef.options.map(o => (typeof o === "object" ? (o.id ?? o.value) : o)),
          ...(Array.isArray(paramDef.legacyAllowedValues) ? paramDef.legacyAllowedValues : [])
        ]);
        if (!list.every(v => allowed.has(v))) {
          return { ok: false, status: 422, error: "INVALID_OPTION_VALUE", parameterId: paramId };
        }
      }
      const maxItems = (paramId === "P062" || paramId === "P117")
        ? (paramDef.maxSelect || 3)
        : (type === "multi_select" ? (paramDef.maxSelect || 20) : 20);
      if (list.length > maxItems) {
        return {
          ok: false,
          status: 422,
          error: "PARAMETER_MAX_SELECT_EXCEEDED",
          parameterId: paramId,
          maxSelect: maxItems,
          message: "Up to " + maxItems + " selections are allowed for " + paramDef.label + "."
        };
      }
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

  function detectLegacyCapReviews(profile) {
    const prefs = profile?.preferences || {};
    const reviews = [];
    const p007 = prefs.P007;
    if (p007?.state === "answered" && Array.isArray(p007.value) && p007.value.length > STYLE_PREFERENCE_CAPS.profileEstablished) {
      reviews.push({
        parameterId: "P007",
        count: p007.value.length,
        cap: STYLE_PREFERENCE_CAPS.profileEstablished,
        retainedValues: [...p007.value],
        message: "Your saved profile has " + p007.value.length + " established style selections (current edit cap is " + STYLE_PREFERENCE_CAPS.profileEstablished + "). All selections are kept until you remove extras."
      });
    }
    const p014 = prefs.P014;
    if (p014?.state === "answered" && Array.isArray(p014.value)) {
      const nonKeep = p014.value.filter(v => v !== "keep_current");
      if (nonKeep.length > STYLE_PREFERENCE_CAPS.exploration) {
        reviews.push({
          parameterId: "P014",
          count: nonKeep.length,
          cap: STYLE_PREFERENCE_CAPS.exploration,
          retainedValues: [...p014.value],
          message: "Your saved profile has " + nonKeep.length + " exploration selections (current edit cap is " + STYLE_PREFERENCE_CAPS.exploration + "). All selections are kept until you remove extras."
        });
      }
    }
    return reviews;
  }

  // Bi-directional mapping between Studio legacy fields and canonical P001-P120 (C24-01 / C24-02)
  // Note: Studio's legacy "look" field maps to profile.lookExpression (never P004 collection scope).
  const LEGACY_FIELD_TO_PARAM = Object.freeze({aesthetic:"P010",fit:"P009",palette:"P015",coordination:"P006",occasion:"P001",climate:"P095",topSize:"P052",bottomSize:"P053",dressSize:"P054",suitJacketSize:"P055",shoeSize:"P056",shoeWidth:"P057",inseam:"P058",budget:"P087",itemCeiling:"P085"});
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
    const lookRec=profile?.lookExpression;
    if(lookRec&&lookRec.updatedRevision>0){
      if(lookRec.state==='no_preference')out.look='No preference';
      else if(lookRec.state==='answered'&&Array.isArray(lookRec.value)&&lookRec.value.length){
        out.look=lookRec.value.length===1?(ALLOWED_LOOK_EXPRESSIONS[lookRec.value[0]]?.studioLabel||lookRec.value[0]):'Mix / varies by outfit';
      }else{
        out.look='';
      }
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
        observe(profile?.lookExpression?.updatedRevision);
        for (const record of Object.values(profile?.preferences || {})) observe(record?.updatedRevision);
        for (const roundRec of Object.values(profile?.thisOrThatRounds || {})) observe(roundRec?.updatedRevision);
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
    let historySnapshots = new Map(); // ownerId -> Map<version, { preferences, thisOrThatRounds }>
    const storageHoldsByOwner = new Map();
    const syncStatesByOwner = new Map();
    const listeners = new Set();
    const INTERNAL_QUARANTINE_RESOLUTION_TOKEN = Symbol("resolve_quarantined_round");

    function hasStorageHold(ownerId, profile = null) {
      return Boolean((ownerId && storageHoldsByOwner.has(ownerId)) || profile?.storageHoldQuarantined === true);
    }

    function storageHoldError(ownerId, profile = null) {
      const hold = (ownerId ? storageHoldsByOwner.get(ownerId) : null) || {
        holdReason: profile?.storageHoldReason || "QUARANTINE_STORAGE_HOLD",
        rawByteLength: profile?.storageHoldByteLength ?? null
      };
      return {
        ok: false,
        status: 409,
        error: "QUARANTINE_STORAGE_HOLD",
        holdReason: hold.holdReason || "QUARANTINE_STORAGE_HOLD",
        message: "Stored profile or quarantine archive failed bounds or integrity checks; existing storage was left untouched.",
        storagePersisted: false,
        durable: false
      };
    }

    function enterStorageHold(ownerId, holdReason, rawByteLength = null) {
      const hold = { ownerId, holdReason: holdReason || "QUARANTINE_STORAGE_HOLD", rawByteLength, detectedAt: nowIso() };
      if (ownerId) storageHoldsByOwner.set(ownerId, hold);
      const heldProfile = createEmptyStyleProfile(ownerId);
      heldProfile.storageHoldQuarantined = true;
      heldProfile.storageHoldReason = hold.holdReason;
      heldProfile.storageHoldByteLength = rawByteLength;
      return heldProfile;
    }

    function roundVersionQuarantineError(profile) {
      return {
        ok: false,
        status: 409,
        error: "ROUND_VERSION_QUARANTINE",
        message: "One or more This vs That rounds use an unsupported or ambiguous version and are quarantined. Review and explicitly resolve quarantined rounds before saving or syncing.",
        quarantinedRounds: getQuarantinedRounds(profile),
        durable: false
      };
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
      const snap = clone(profile.preferences);
      const rRes = inspectAndNormalizeStoredRounds(profile.thisOrThatRounds, profile, {
        ownerId,
        existingEnvelopes: profile.quarantinedRoundEnvelopes,
        existingOriginals: profile.quarantinedRoundOriginals
      });
      snap.__thisOrThatRounds = rRes.ok ? rRes.rounds : normalizeStoredRoundMap(profile.thisOrThatRounds, profile);
      snap.__lookExpression = normalizeLookExpressionRecord(profile.lookExpression);
      map.set(profile.profileVersion, snap);
      if (map.size > 25) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
      }
    }

    function loadProfileForOwner(ownerId) {
      if (!ownerId) return createEmptyStyleProfile(null);
      if (storageHoldsByOwner.has(ownerId)) {
        const hold = storageHoldsByOwner.get(ownerId);
        return enterStorageHold(ownerId, hold.holdReason, hold.rawByteLength);
      }
      if (memoryProfiles.has(ownerId)) {
        const mem = clone(memoryProfiles.get(ownerId));
        const roundRes = inspectAndNormalizeStoredRounds(mem.thisOrThatRounds, mem, {
          ownerId,
          existingEnvelopes: mem.quarantinedRoundEnvelopes,
          existingOriginals: mem.quarantinedRoundOriginals
        });
        if (!roundRes.ok) {
          return enterStorageHold(ownerId, roundRes.holdReason, roundRes.byteLength ?? null);
        }
        mem.thisOrThatRounds = roundRes.rounds;
        if (Object.keys(roundRes.envelopes).length > 0) mem.quarantinedRoundEnvelopes = roundRes.envelopes;
        else delete mem.quarantinedRoundEnvelopes;
        if (roundRes.originals !== undefined) mem.quarantinedRoundOriginals = roundRes.originals;
        return mem;
      }
      if (storage) {
        let raw = null;
        try {
          raw = storage.getItem(storageKeyFor(ownerId));
        } catch {
          raw = null;
        }
        if (raw !== null && raw !== undefined && raw !== "") {
          if (typeof raw !== "string") {
            return enterStorageHold(ownerId, "QUARANTINE_ENVELOPE_UNREPRESENTABLE");
          }
          const rawBytes = utf8ByteLength(raw);
          if (rawBytes > MAX_CLOUD_PROFILE_BYTES * 2) {
            return enterStorageHold(ownerId, "QUARANTINE_ENVELOPE_OVERSIZE", rawBytes);
          }
          let parsed;
          try {
            parsed = JSON.parse(raw);
          } catch {
            return enterStorageHold(ownerId, "QUARANTINE_ENVELOPE_UNREPRESENTABLE", rawBytes);
          }
          if (!isPlainSafeObject(parsed) || hasForbiddenOwnKeys(parsed) || !isPlainSafeObject(parsed.preferences)) {
            return enterStorageHold(ownerId, "QUARANTINE_ENVELOPE_UNREPRESENTABLE", rawBytes);
          }
          if (parsed.ownerId !== undefined && parsed.ownerId !== null && parsed.ownerId !== ownerId) {
            return enterStorageHold(ownerId, "STORAGE_OWNER_MISMATCH", rawBytes);
          }
          const archiveCheck = validateQuarantineArchiveArray(parsed.quarantinedRoundOriginals, ownerId);
          if (!archiveCheck.ok) {
            return enterStorageHold(ownerId, archiveCheck.holdReason, rawBytes);
          }
          const roundRes = inspectAndNormalizeStoredRounds(parsed.thisOrThatRounds, parsed, {
            ownerId,
            existingEnvelopes: parsed.quarantinedRoundEnvelopes,
            existingOriginals: archiveCheck.list
          });
          if (!roundRes.ok) {
            return enterStorageHold(ownerId, roundRes.holdReason, rawBytes);
          }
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
          const mergedRounds = roundRes.rounds;
          const mergedLook = normalizeLookExpressionRecord(parsed.lookExpression);
          const ver = profileRevisionHighWater(parsed, { preferences: mergedPrefs, thisOrThatRounds: mergedRounds, lookExpression: mergedLook });
          const safeInference = VALID_INFERENCE_MODES.has(parsed.inferenceMode) ? parsed.inferenceMode : base.inferenceMode;
          const hydrated = {
            ...base,
            ...parsed,
            ownerId,
            profileVersion: ver,
            inferenceMode: safeInference,
            lookExpression: mergedLook,
            preferences: mergedPrefs,
            thisOrThatRounds: mergedRounds,
            etag: computeEtag(ver, mergedPrefs, mergedRounds, safeInference, mergedLook)
          };
          if (Object.keys(roundRes.envelopes).length > 0) hydrated.quarantinedRoundEnvelopes = roundRes.envelopes;
          else delete hydrated.quarantinedRoundEnvelopes;
          if (archiveCheck.list !== undefined) hydrated.quarantinedRoundOriginals = archiveCheck.list;
          memoryProfiles.set(ownerId, clone(hydrated));
          recordVersionSnapshot(ownerId, hydrated);
          return hydrated;
        }
      }
      const fresh = createEmptyStyleProfile(ownerId);
      memoryProfiles.set(ownerId, clone(fresh));
      recordVersionSnapshot(ownerId, fresh);
      return fresh;
    }

    function persistProfileForOwner(ownerId, profile) {
      if (ownerId!==currentOwnerId) return {storagePersisted:false};
      if (!ownerId) return { storagePersisted: false };
      if (hasStorageHold(ownerId, profile)) {
        return { storagePersisted: false, blockedByStorageHold: true };
      }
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
      if (hasStorageHold(targetOwner, profile)) return storageHoldError(targetOwner, profile);
      if(profile.mergeConflicts?.length)return {ok:false,status:409,error:'CANONICAL_MERGE_CONFLICT',conflicts:clone(profile.mergeConflicts),durable:false};
      const isQuarantineResolution = request._quarantineResolutionToken === INTERNAL_QUARANTINE_RESOLUTION_TOKEN &&
        request._quarantineArchive &&
        typeof request._quarantineArchive.roundId === "string";
      if (hasRoundVersionQuarantine(profile) && !isQuarantineResolution) {
        return roundVersionQuarantineError(profile);
      }
      const idempotencyKey = String(request.idempotencyKey || scope.operationId || "").trim();
      if(!idempotencyKey)return {ok:false,status:428,error:"OPERATION_ID_REQUIRED",durable:false};
      const scopedIdempotencyKey = idempotencyKey ? targetOwner + ":" + idempotencyKey : "";
      const updates = Array.isArray(request.updates) ? request.updates : [];
      const payloadDigest = simpleHash(stableStringify({
        updates,
        thisOrThatRounds: request.thisOrThatRounds || null,
        inferenceMode: request.inferenceMode || null,
        ...(request.lookExpression !== undefined ? { lookExpression: request.lookExpression } : {}),
        quarantineResolution: isQuarantineResolution
          ? { roundId: request._quarantineArchive.roundId, resolution: request._quarantineArchive.resolution }
          : null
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

      if (request.thisOrThatRounds !== undefined && request.thisOrThatRounds !== null &&
          (typeof request.thisOrThatRounds !== "object" || Array.isArray(request.thisOrThatRounds))) {
        return { ok: false, status: 400, error: "INVALID_THIS_OR_THAT_PAYLOAD" };
      }

      const validatedRoundMutations = new Map();
      if (request.thisOrThatRounds) {
        for (const [roundKey, roundVal] of Object.entries(request.thisOrThatRounds)) {
          const check = validateThisOrThatRoundMutation(roundKey, roundVal, {
            defaultProvenance: request.sourceReason === "onboarding" ? "onboarding" : "explicit"
          });
          if (!check.ok) {
            return {
              ok: false,
              status: check.status,
              error: check.error,
              roundId: roundKey,
              message: "Invalid This or That round update for " + roundKey
            };
          }
          validatedRoundMutations.set(roundKey, check);
        }
      }

      if (request.inferenceMode !== undefined && request.inferenceMode !== null &&
          !VALID_INFERENCE_MODES.has(request.inferenceMode)) {
        return { ok: false, status: 422, error: "INVALID_INFERENCE_MODE" };
      }

      let validatedLookMutation = null;
      if (request.lookExpression !== undefined) {
        const lookCheck = validateLookExpressionMutation(request.lookExpression, {
          defaultProvenance: request.sourceReason === "onboarding" ? "onboarding" : "explicit"
        });
        if (!lookCheck.ok) {
          return {
            ok: false,
            status: lookCheck.status || 422,
            error: lookCheck.error,
            ...(lookCheck.maxSelect ? { maxSelect: lookCheck.maxSelect } : {}),
            message: lookCheck.message || "Invalid look expression update"
          };
        }
        validatedLookMutation = lookCheck;
      }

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
        for (const [roundKey, roundCheck] of validatedRoundMutations.entries()) {
          const currentRound = profile.thisOrThatRounds?.[roundKey];
          if (!currentRound) continue;
          if (Number(currentRound.updatedRevision || 0) > expectedVersion) {
            const sameRound = currentRound.state === roundCheck.state &&
              (currentRound.choice ?? null) === (roundCheck.choice ?? null);
            if (!sameRound) {
              conflicts.push({
                parameterId: "round:" + roundKey,
                roundId: roundKey,
                label: ROUND_DEFS[roundKey]?.title || roundKey,
                expectedProfileVersion: expectedVersion,
                currentProfileVersion: profile.profileVersion,
                baseValue: baseSnapshot?.__thisOrThatRounds?.[roundKey] || null,
                serverValue: clone(currentRound),
                attemptedValue: { state: roundCheck.state, choice: roundCheck.choice }
              });
            }
          }
        }
        if (request._dropUnknownQuarantinedRoundId) {
          const currentUnknown = profile.thisOrThatRounds?.[request._dropUnknownQuarantinedRoundId];
          if (currentUnknown && Number(currentUnknown.updatedRevision || 0) > expectedVersion) {
            conflicts.push({
              parameterId: "round:" + request._dropUnknownQuarantinedRoundId,
              roundId: request._dropUnknownQuarantinedRoundId,
              label: request._dropUnknownQuarantinedRoundId,
              expectedProfileVersion: expectedVersion,
              currentProfileVersion: profile.profileVersion,
              baseValue: null,
              serverValue: clone(currentUnknown),
              attemptedValue: { state: "cleared", choice: null }
            });
          }
        }
        if (validatedLookMutation && profile.lookExpression && Number(profile.lookExpression.updatedRevision || 0) > expectedVersion) {
          const curLook = profile.lookExpression;
          const sameLook = curLook.state === validatedLookMutation.state &&
            stableStringify(curLook.value ?? null) === stableStringify(validatedLookMutation.value ?? null);
          if (!sameLook) {
            conflicts.push({
              parameterId: "lookExpression",
              label: "Look expression",
              expectedProfileVersion: expectedVersion,
              currentProfileVersion: profile.profileVersion,
              baseValue: baseSnapshot?.__lookExpression || null,
              serverValue: clone(curLook),
              attemptedValue: { state: validatedLookMutation.state, value: validatedLookMutation.value ?? null }
            });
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
      const roundInspect = inspectAndNormalizeStoredRounds(profile.thisOrThatRounds, profile, {
        ownerId: targetOwner,
        existingEnvelopes: profile.quarantinedRoundEnvelopes,
        existingOriginals: profile.quarantinedRoundOriginals
      });
      if (!roundInspect.ok) {
        return storageHoldError(targetOwner, { storageHoldReason: roundInspect.holdReason });
      }
      const nextRounds = roundInspect.rounds;
      const nextEnvelopes = { ...roundInspect.envelopes };
      const nextSuggestions = clone(profile.suggestions || []);
      let nextInferenceMode = profile.inferenceMode || "review_first";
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
          if (nextInferenceMode === "off") continue;
          const confidence = Number(item.confidence ?? 0);
          const canAutoApply =
            nextInferenceMode === "auto_apply_high_confidence" &&
            confidence >= 0.8 &&
            currentRec.state === "unknown" &&
            !PROTECTED_FROM_AUTO_INFERENCE.has(paramId);

          if (!canAutoApply) {
            // Queue in suggestions instead of mutating canonical parameter
            const suggestionId = "sug_" + paramId + "_" + simpleHash(stableStringify(item.value));
            const existingIdx = nextSuggestions.findIndex(s => s.parameterId === paramId && s.status === "proposed");
            const suggestion = {
              id: suggestionId,
              parameterId: paramId,
              proposedValue: item.value,
              confidence,
              reason: sanitizeText(item.reason || "Observed from recent styling activity", 160),
              status: "proposed",
              createdAt: timestamp
            };
            if (existingIdx >= 0) nextSuggestions[existingIdx] = suggestion;
            else nextSuggestions.push(suggestion);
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

        const validated = validateAndNormalizeParameterValue(paramId, item.state || "answered", item.value, { existingRecord: currentRec });
        if (!validated.ok) {
          return {
            ok: false,
            status: validated.status || 400,
            error: validated.error,
            parameterId: paramId,
            ...(validated.maxSelect ? { maxSelect: validated.maxSelect } : {}),
            message: validated.message || ("Invalid value for parameter " + paramId)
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

      // 4. Synchronize inferenceMode and P119 control bidirectionally
      if (touchedIds.includes("P119")) {
        const p119 = nextPreferences.P119;
        if (p119?.state === "answered" && VALID_INFERENCE_MODES.has(p119.value)) {
          nextInferenceMode = p119.value;
        } else if (["unknown", "no_preference", "skipped", "not_applicable"].includes(p119?.state)) {
          nextInferenceMode = "review_first";
        }
      }
      if (request.inferenceMode && VALID_INFERENCE_MODES.has(request.inferenceMode)) {
        nextInferenceMode = request.inferenceMode;
        if (["off", "review_first", "use_labeled_suggestions"].includes(nextInferenceMode) && !touchedIds.includes("P119")) {
          nextPreferences.P119 = {
            id: "P119",
            state: "answered",
            value: nextInferenceMode,
            provenance: "explicit",
            confidence: null,
            updatedAt: timestamp,
            updatedRevision: nextVersion
          };
          touchedIds.push("P119");
        }
      }

      // 5. Handle validated This-or-That rounds atomically with revision/clear tombstones
      const clearCauseForRound = {
        ownerId: targetOwner,
        authGeneration,
        authSwitch: currentAuthSwitch,
        operationId: idempotencyKey || null,
        revision: nextVersion
      };
      for (const [roundKey, roundCheck] of validatedRoundMutations.entries()) {
        const roundDef = ROUND_DEFS[roundKey];
        nextRounds[roundKey] = {
          roundId: roundDef.roundId,
          promptId: roundDef.promptId,
          photoPairId: roundDef.photoPairId,
          definitionVersion: roundCheck.definitionVersion || roundDef.definitionVersion || CURRENT_ROUND_DEFINITION_VERSION,
          semanticsVersion: roundCheck.semanticsVersion ?? null,
          proposedParameterId: roundDef.proposedParameterId,
          state: roundCheck.state,
          choice: roundCheck.choice,
          selectedCardIds: roundCheck.selectedCardIds,
          provenance: roundCheck.provenance,
          updatedAt: timestamp,
          updatedRevision: nextVersion,
          clearCause: roundCheck.action === "clear" ? clearCauseForRound : null
        };
      }

      // Keep bounded review suggestions synchronized with round edits / clears / P119=off
      for (const roundDef of Object.values(ROUND_DEFS)) {
        const roundKey = roundDef.roundId;
        const roundEdited = validatedRoundMutations.has(roundKey);
        const modeTurnedOff = nextInferenceMode === "off" && profile.inferenceMode !== "off";
        if (!roundEdited && !modeTurnedOff && nextInferenceMode !== "off") continue;
        const rRec = nextRounds[roundKey];
        const sugId = "sug_round_" + roundKey;
        const idx = nextSuggestions.findIndex(s => s.id === sugId);
        if (nextInferenceMode === "off" || !rRec || rRec.state !== "answered" || !["A", "B"].includes(rRec.choice)) {
          if (idx >= 0) {
            const existing = nextSuggestions[idx];
            if (existing.status === "accepted" && (nextInferenceMode === "off" || rRec?.state === "cleared" || rRec?.state === "skipped" || rRec?.choice === "neither" || rRec?.choice === "both" || (roundEdited && rRec?.choice !== existing.choice))) {
              nextSuggestions[idx] = { ...existing, status: "withdrawn", reviewedAt: timestamp };
              const targetPref = nextPreferences[roundDef.proposedParameterId];
              if (targetPref && targetPref.provenance === "accepted_inferred") {
                nextPreferences[roundDef.proposedParameterId] = {
                  id: roundDef.proposedParameterId,
                  state: "unknown",
                  value: null,
                  provenance: "default",
                  clearCause: clearCauseForRound,
                  confidence: null,
                  updatedAt: timestamp,
                  updatedRevision: nextVersion
                };
              }
            } else if (existing.status === "proposed") {
              nextSuggestions.splice(idx, 1);
            }
          }
        } else {
          const chosenOpt = rRec.choice === "A" ? roundDef.optionA : roundDef.optionB;
          const existing = idx >= 0 ? nextSuggestions[idx] : null;
          if (!existing || existing.status !== "accepted" || existing.proposedValue !== chosenOpt.proposedValue || existing.choice !== rRec.choice) {
            if (existing?.status === "accepted" && nextPreferences[roundDef.proposedParameterId]?.provenance === "accepted_inferred") {
              nextPreferences[roundDef.proposedParameterId] = {
                id: roundDef.proposedParameterId,
                state: "unknown",
                value: null,
                provenance: "default",
                clearCause: clearCauseForRound,
                confidence: null,
                updatedAt: timestamp,
                updatedRevision: nextVersion
              };
            }
            const newSug = {
              id: sugId,
              parameterId: roundDef.proposedParameterId,
              roundId: roundKey,
              source: "this_vs_that",
              choice: rRec.choice,
              proposedValue: chosenOpt.proposedValue,
              confidence: 0.75,
              reason: "From This vs That (" + roundDef.promptId + " · " + chosenOpt.label + ")",
              status: "proposed",
              createdAt: timestamp,
              updatedRevision: nextVersion
            };
            if (idx >= 0) nextSuggestions[idx] = newSug;
            else nextSuggestions.push(newSug);
          }
        }
      }

      // 6. Synchronize canonical exclusions (P016, P064, P082, P084 <-> P118)
      if (touchedIds.length > 0) {
        synchronizeCanonicalExclusions(nextPreferences, touchedIds, nextVersion, timestamp);
      }

      let nextLookExpression = normalizeLookExpressionRecord(profile.lookExpression);
      if (validatedLookMutation) {
        const curLookRank = PROVENANCE_RANK[nextLookExpression.provenance] ?? 0;
        const nextLookRank = PROVENANCE_RANK[validatedLookMutation.provenance] ?? 4;
        if (nextLookRank >= curLookRank || validatedLookMutation.provenance === "explicit" || validatedLookMutation.provenance === "onboarding") {
          nextLookExpression = {
            id: "lookExpression",
            state: validatedLookMutation.state,
            value: validatedLookMutation.value ? [...validatedLookMutation.value] : null,
            provenance: validatedLookMutation.provenance,
            confidence: validatedLookMutation.confidence ?? null,
            updatedAt: timestamp,
            updatedRevision: nextVersion,
            ...(validatedLookMutation.action === "clear" ? { clearCause: clearCauseForRound } : {})
          };
          touchedIds.push("lookExpression");
        }
      }

      let nextOriginals = profile.quarantinedRoundOriginals;
      if (isQuarantineResolution) {
        nextOriginals = [
          ...(Array.isArray(profile.quarantinedRoundOriginals) ? clone(profile.quarantinedRoundOriginals) : []),
          clone(request._quarantineArchive)
        ];
        delete nextEnvelopes[request._quarantineArchive.roundId];
        if (request._dropUnknownQuarantinedRoundId) {
          delete nextRounds[request._dropUnknownQuarantinedRoundId];
        }
      }
      const quarantineBoundsCheck = validateQuarantineStateBounds(nextEnvelopes, nextOriginals, targetOwner);
      if (!quarantineBoundsCheck.ok) {
        return {
          ok: false,
          status: 409,
          error: "QUARANTINE_ARCHIVE_BOUNDS_EXCEEDED",
          holdReason: quarantineBoundsCheck.holdReason,
          byteLength: quarantineBoundsCheck.byteLength ?? null,
          message: "Quarantine archive or envelope bounds exceeded before commit; existing profile and storage were left unchanged.",
          storagePersisted: false,
          durable: false
        };
      }
      const nextEtag = computeEtag(nextVersion, nextPreferences, nextRounds, nextInferenceMode, nextLookExpression);
      const nextCurationCacheVersion = (Number(profile.curationCacheVersion) || 1) + 1;
      const nextLedger = scopedIdempotencyKey
        ? {
            ...(profile.idempotencyLedger || {}),
            [scopedIdempotencyKey]: {
              payloadDigest,
              profileVersion: nextVersion,
              etag: nextEtag,
              completedAt: timestamp
            }
          }
        : profile.idempotencyLedger;
      const candidateProfile = {
        ...profile,
        lookExpression: nextLookExpression,
        preferences: nextPreferences,
        thisOrThatRounds: nextRounds,
        suggestions: nextSuggestions,
        inferenceMode: nextInferenceMode,
        profileVersion: nextVersion,
        curationCacheVersion: nextCurationCacheVersion,
        updatedAt: timestamp,
        etag: nextEtag,
        ...(nextLedger ? { idempotencyLedger: nextLedger } : {})
      };
      if (Object.keys(quarantineBoundsCheck.envelopes).length > 0) {
        candidateProfile.quarantinedRoundEnvelopes = quarantineBoundsCheck.envelopes;
      } else {
        delete candidateProfile.quarantinedRoundEnvelopes;
      }
      if (quarantineBoundsCheck.originals !== undefined) {
        candidateProfile.quarantinedRoundOriginals = quarantineBoundsCheck.originals;
      }
      const candidateSerializedBytes = utf8ByteLength(JSON.stringify(candidateProfile));
      if (candidateSerializedBytes > MAX_CLOUD_PROFILE_BYTES * 2) {
        return {
          ok: false,
          status: 409,
          error: "QUARANTINE_ARCHIVE_BOUNDS_EXCEEDED",
          holdReason: "QUARANTINE_ENVELOPE_OVERSIZE",
          byteLength: candidateSerializedBytes,
          message: "Serialized profile exceeds cold-reload storage limit; existing profile and storage were left unchanged.",
          storagePersisted: false,
          durable: false
        };
      }

      Object.assign(profile, candidateProfile);
      if (Object.keys(quarantineBoundsCheck.envelopes).length === 0) {
        delete profile.quarantinedRoundEnvelopes;
      }

      const priorSync = syncStatesByOwner.get(targetOwner);
      const confirmedRev = priorSync?.ownerId === targetOwner ? (priorSync.confirmedProfileVersion || 0) : 0;
      syncStatesByOwner.set(targetOwner, {
        ownerId: targetOwner,
        authGeneration,
        authSwitch: currentAuthSwitch,
        confirmedProfileVersion: confirmedRev,
        status: confirmedRev >= nextVersion ? "backend_confirmed" : "local_pending",
        lastError: null,
        updatedAt: timestamp
      });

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
          inferenceMode:request.inferenceMode||null,
          ...(request.lookExpression !== undefined ? { lookExpression: request.lookExpression } : {})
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
        contradictions: detectContradictions(profile),
        legacyCapReviews: detectLegacyCapReviews(profile)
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
      if (hasStorageHold(ownerId, profile)) return storageHoldError(ownerId, profile);
      if (hasRoundVersionQuarantine(profile)) return roundVersionQuarantineError(profile);
      const idx = profile.suggestions.findIndex(s => s.id === suggestionId);
      if (idx < 0) return { ok: false, status: 404, error: "SUGGESTION_NOT_FOUND" };
      const sug = profile.suggestions[idx];
      if (sug?.source === "legacy_photo_card" || String(sug?.id || "").startsWith("sug_card_")) {
        return {
          ok: false,
          status: 422,
          error: "LEGACY_CARD_REVIEW_UNSUPPORTED",
          message: "Per-card review-first acceptance for legacy photo reference cards is held pending/unsupported.",
          durable: false
        };
      }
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
      if (hasStorageHold(ownerId, profile)) return storageHoldError(ownerId, profile);
      if (hasRoundVersionQuarantine(profile)) return roundVersionQuarantineError(profile);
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
      if (hasStorageHold(ownerId, profile)) return storageHoldError(ownerId, profile);
      if (hasRoundVersionQuarantine(profile)) return roundVersionQuarantineError(profile);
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
      if (hasStorageHold(ownerId, profile)) return storageHoldError(ownerId, profile);
      if (hasRoundVersionQuarantine(profile)) return roundVersionQuarantineError(profile);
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
      if (hasStorageHold(ownerId, profile)) return storageHoldError(ownerId, profile);
      if (hasRoundVersionQuarantine(profile)) return roundVersionQuarantineError(profile);
      const prompt = defs.ONBOARDING_PROMPTS.find(q => q.id === request.promptId) || getCurrentOnboardingPrompt(profile);
      if (!prompt) return { ok: false, status: 400, error: "INVALID_PROMPT" };

      const sess = profile.onboardingSession;
      const action = request.action || "answer"; // answer | skip | no_preference | clear
      if (!["answer", "skip", "no_preference", "clear"].includes(action)) {
        return { ok: false, status: 422, error: "INVALID_ONBOARDING_ACTION" };
      }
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

      const updates = [];
      const thisOrThatRounds = {};

      if (action === "clear") {
        if (prompt.roundId || prompt.roundKey) {
          thisOrThatRounds[prompt.roundId || prompt.roundKey] = { choice: "clear", provenance: "onboarding" };
        } else {
          const targetIds = prompt.WriteIds || prompt.writesTo || [];
          for (const paramId of targetIds) {
            updates.push({ parameterId: paramId, state: "clear", value: null, provenance: "onboarding" });
          }
        }
      } else if (action === "skip" || action === "no_preference") {
        if (prompt.roundId || prompt.roundKey) {
          if (action === "no_preference") return { ok: false, status: 422, error: "INVALID_REFERENCE_CHOICE" };
          thisOrThatRounds[prompt.roundId || prompt.roundKey] = { choice: "skip", provenance: "onboarding" };
        } else {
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
        }
      } else {
        // Answered
        if(prompt.id==='Q1'){
          updates.push({parameterId:'P001',state:'answered',value:normalizeStringList(request.value,3,60),provenance:'onboarding'});
        }else if(prompt.id==='Q2'){
          const choices=normalizeStringList(request.value,5,60);
          updates.push({parameterId:'P004',state:choices.includes('no_preference')?'no_preference':'answered',value:choices.includes('no_preference')?null:choices,provenance:'onboarding'});
        }else if(prompt.id==='Q3'){
          const rawStyleInput = request.selectedStyleIds !== undefined
            ? request.selectedStyleIds
            : (request.value !== undefined ? request.value : request.selectedCardIds);
          const ordered = dedupePreservingOrder(rawStyleInput, 64);
          if (!ordered.ok) return { ok: false, status: ordered.status, error: ordered.error };
          const selected = ordered.list;
          if (!selected.length) return { ok: false, status: 422, error: "EMPTY_STYLE_SELECTION" };
          if (selected.length > STYLE_PREFERENCE_CAPS.onboardingQ3) {
            return {
              ok: false,
              status: 422,
              error: "ONBOARDING_STYLE_CAP_EXCEEDED",
              maxSelect: STYLE_PREFERENCE_CAPS.onboardingQ3,
              message: "Pick up to " + STYLE_PREFERENCE_CAPS.onboardingQ3 + " style directions in onboarding (you can add up to " + STYLE_PREFERENCE_CAPS.profileEstablished + " in Feel You)."
            };
          }
          for (const id of selected) {
            if (!Object.prototype.hasOwnProperty.call(ALLOWED_STYLE_DIRECTIONS, id) &&
                !Object.prototype.hasOwnProperty.call(ALLOWED_PHOTO_CARDS, id)) {
              return {
                ok: false,
                status: 422,
                error: id.startsWith("ref_") ? "UNKNOWN_PHOTO_REFERENCE_CARD" : "UNKNOWN_STYLE_DIRECTION_ID"
              };
            }
          }
          updates.push({parameterId:'P007',state:'answered',value:selected,provenance:'onboarding'});
        }else if(prompt.roundKey||prompt.roundId){
          const roundKey = prompt.roundId || prompt.roundKey;
          const choiceInput = request.choice ?? request.value ?? "";
          const check = validateThisOrThatRoundMutation(roundKey, choiceInput, { defaultProvenance: "onboarding" });
          if (!check.ok) return { ok: false, status: check.status, error: check.error, roundId: roundKey };
          thisOrThatRounds[roundKey] = { choice: check.action === "clear" ? "clear" : check.action === "skip" ? "skip" : check.choice, provenance: "onboarding" };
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
        } else if (prompt.id === "Q14") {
          const ordered = dedupePreservingOrder(request.value, 64);
          if (!ordered.ok) return { ok: false, status: ordered.status, error: ordered.error };
          const selected = ordered.list;
          if (!selected.length) return { ok: false, status: 422, error: "EMPTY_EXPLORATION_SELECTION" };
          for (const id of selected) {
            if (id !== "keep_current" &&
                !Object.prototype.hasOwnProperty.call(ALLOWED_STYLE_DIRECTIONS, id) &&
                !Object.prototype.hasOwnProperty.call(ALLOWED_LEGACY_EXPLORATION_THEMES, id)) {
              return { ok: false, status: 422, error: "UNKNOWN_EXPLORATION_STYLE_ID" };
            }
          }
          if (selected.includes("keep_current") && selected.length > 1) {
            return { ok: false, status: 422, error: "KEEP_CURRENT_EXCLUSIVE", message: "Keep close to current style cannot be combined with exploration directions." };
          }
          if (selected.length > STYLE_PREFERENCE_CAPS.exploration) {
            return {
              ok: false,
              status: 422,
              error: "EXPLORATION_STYLE_CAP_EXCEEDED",
              maxSelect: STYLE_PREFERENCE_CAPS.exploration,
              message: "Choose up to " + STYLE_PREFERENCE_CAPS.exploration + " exploration directions."
            };
          }
          updates.push({
            parameterId: "P014",
            state: "answered",
            value: selected,
            provenance: "onboarding"
          });
        } else {
          // Q12, Q13, Q15
          const targetParam = prompt.writesTo[0];
          updates.push({
            parameterId: targetParam,
            state: "answered",
            value: request.value,
            provenance: "onboarding"
          });
        }
      }

      if (!recordDisplayedPrompt(sess, prompt.id)) {
        return { ok: false, status: 400, error: "MAX_ONBOARDING_PROMPTS_REACHED" };
      }

      // Advance index if requested and not revisiting a single round in-place
      const eligible = getEligibleOnboardingPrompts(profile);
      const currentIdx = eligible.findIndex(q => q.id === prompt.id);
      if (request.stayOnPrompt !== true && action !== "clear" && currentIdx >= 0 && currentIdx + 1 < eligible.length) {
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
        idempotencyKey: request.idempotencyKey || operationScope?.operationId || ("onb_" + prompt.id + "_" + profile.profileVersion),
        updates,
        thisOrThatRounds,
        sourceReason: request.revisit ? "this_or_that_revisit" : "onboarding"
      });

      const updatedProfile = loadProfileForOwner(ownerId);
      return {
        ...mutRes,
        session: clone(updatedProfile.onboardingSession),
        currentPrompt: getCurrentOnboardingPrompt(updatedProfile),
        atCoreTenBoundary: request.revisit !== true && prompt.id === "Q10" && !updatedProfile.onboardingSession.adaptiveUnlocked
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
      if (hasStorageHold(ownerId, profile)) return storageHoldError(ownerId, profile);
      if (hasRoundVersionQuarantine(profile)) return roundVersionQuarantineError(profile);
      const fields=new Set(changedFields);
      let lookExprMutation;
      if(fields.has('look')){
        const rawLook=legacyStudioProfile.look;
        if(rawLook===''||rawLook===null||rawLook===undefined){
          lookExprMutation={action:'clear',provenance:'explicit'};
        }else{
          const lookCheck=validateLookExpressionMutation(rawLook,{defaultProvenance:'explicit'});
          if(lookCheck.ok){
            lookExprMutation=lookCheck.state==='no_preference'
              ? {state:'no_preference',provenance:'explicit'}
              : lookCheck.action==='skip'
                ? {action:'skip',provenance:'explicit'}
                : lookCheck.action==='clear'
                  ? {action:'clear',provenance:'explicit'}
                  : {state:'answered',value:lookCheck.value,provenance:'explicit'};
          }else{
            unmapped.look=clone(rawLook);
          }
        }
      }
      for(const key of fields){
        if(key==='look')continue;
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
      const res=(updates.length||lookExprMutation!==undefined)
        ? mutatePreferences({ownerId,updates,...(lookExprMutation!==undefined?{lookExpression:lookExprMutation}:{}),expectedProfileVersion:profile.profileVersion,sourceReason:'legacy_studio_sync'})
        : {ok:true,profile};
      if(!res.ok)return res;
      return exportCloudProfilePayload(ownerId,legacyStudioProfile);
    }
    function setLookExpression(request = {}) {
      if (!scopeValid(operationScope) || (request.ownerId !== undefined && request.ownerId !== currentOwnerId)) return denied();
      const targetOwner = currentOwnerId;
      if (!targetOwner) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const lookPayload = request.lookExpression !== undefined
        ? request.lookExpression
        : {
            action: request.action,
            state: request.state,
            value: request.value !== undefined ? request.value : request.values,
            provenance: request.provenance || "explicit"
          };
      return mutatePreferences({
        ...request,
        ownerId: targetOwner,
        idempotencyKey: request.idempotencyKey || operationScope.operationId,
        updates: [],
        lookExpression: lookPayload,
        sourceReason: request.sourceReason || "look_expression"
      });
    }
    function setThisOrThatRound(request = {}) {
      if (!scopeValid(operationScope) || (request.ownerId !== undefined && request.ownerId !== currentOwnerId)) return denied();
      const targetOwner = currentOwnerId;
      if (!targetOwner) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const roundId = request.roundId;
      const check = validateThisOrThatRoundMutation(roundId, request.choice ?? request.action ?? "", {
        defaultProvenance: request.provenance || "explicit"
      });
      if (!check.ok) return { ok: false, status: check.status, error: check.error, roundId };
      return mutatePreferences({
        ...request,
        ownerId: targetOwner,
        idempotencyKey: request.idempotencyKey || operationScope.operationId,
        updates: [],
        thisOrThatRounds: {
          [roundId]: {
            choice: check.action === "clear" ? "clear" : check.action === "skip" ? "skip" : check.choice,
            provenance: check.provenance
          }
        },
        sourceReason: "this_or_that_round"
      });
    }

    function resetThisOrThatRounds(request = {}) {
      if (!scopeValid(operationScope) || (request.ownerId !== undefined && request.ownerId !== currentOwnerId)) return denied();
      const targetOwner = currentOwnerId;
      if (!targetOwner) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const targetIds = Array.isArray(request.roundIds) && request.roundIds.length
        ? request.roundIds
        : Object.keys(ROUND_DEFS);
      for (const id of targetIds) {
        if (!Object.hasOwn(ROUND_DEFS, id)) return { ok: false, status: 400, error: "UNKNOWN_THIS_OR_THAT_ROUND", roundId: id };
      }
      const roundsPatch = {};
      for (const id of targetIds) {
        roundsPatch[id] = { choice: "clear", provenance: "explicit" };
      }
      return mutatePreferences({
        ...request,
        ownerId: targetOwner,
        idempotencyKey: request.idempotencyKey || operationScope.operationId,
        updates: [],
        thisOrThatRounds: roundsPatch,
        sourceReason: "this_or_that_reset"
      });
    }

    function resolveQuarantinedRound(request = {}) {
      if (!scopeValid(operationScope) || (request.ownerId !== undefined && request.ownerId !== currentOwnerId)) return denied();
      const targetOwner = currentOwnerId;
      if (!targetOwner) return { ok: false, status: 401, error: "AUTH_REQUIRED", durable: false };
      if (request.userConfirmed !== true) {
        return {
          ok: false,
          status: 428,
          error: "EXPLICIT_QUARANTINE_RESOLUTION_REQUIRED",
          message: "Confirm explicit review before clearing or replacing a quarantined This vs That round.",
          durable: false
        };
      }
      const roundId = request.roundId;
      if (!roundId || typeof roundId !== "string" || FORBIDDEN_OBJECT_KEYS.has(roundId)) {
        return { ok: false, status: 400, error: "UNKNOWN_THIS_OR_THAT_ROUND", roundId, durable: false };
      }
      const profile = loadProfileForOwner(targetOwner);
      if (hasStorageHold(targetOwner, profile)) return storageHoldError(targetOwner, profile);
      const isKnownRound = Object.hasOwn(ROUND_DEFS, roundId);
      const curRound = profile.thisOrThatRounds?.[roundId];
      const curEnvelope = profile.quarantinedRoundEnvelopes?.[roundId];
      const replayKey = String(request.idempotencyKey || operationScope.operationId || "").trim();
      const hasRecordedReplay = Boolean(replayKey && profile.idempotencyLedger?.[targetOwner + ":" + replayKey]);
      if (!curRound?.versionQuarantined && !curRound?.unknownRoundId && !curEnvelope && !hasRecordedReplay) {
        return { ok: false, status: 404, error: "QUARANTINED_ROUND_NOT_FOUND", roundId, durable: false };
      }
      const resolution = request.resolution || "clear";
      if (!["clear", "reanswer_v2"].includes(resolution)) {
        return { ok: false, status: 422, error: "INVALID_QUARANTINE_RESOLUTION", roundId, durable: false };
      }
      if (!isKnownRound && resolution !== "clear") {
        return {
          ok: false,
          status: 422,
          error: "CANNOT_REANSWER_UNKNOWN_ROUND_ID",
          message: "Unknown future round IDs cannot be re-answered on this client; clear to archive and unlock.",
          roundId,
          durable: false
        };
      }
      let roundsPatch = {};
      if (isKnownRound) {
        if (resolution === "clear") {
          roundsPatch[roundId] = { choice: "clear", provenance: "explicit" };
        } else {
          const check = validateThisOrThatRoundMutation(roundId, {
            choice: request.choice ?? "",
            semanticsVersion: THIS_OR_THAT_SEMANTICS_VERSIONS.V2_NO_POSITIVE_INFERENCE,
            provenance: request.provenance || "explicit"
          });
          if (!check.ok || check.action === "clear") {
            return { ok: false, status: check.status || 422, error: check.error || "INVALID_THIS_OR_THAT_CHOICE", roundId, durable: false };
          }
          roundsPatch[roundId] = {
            choice: check.action === "skip" ? "skip" : check.choice,
            semanticsVersion: THIS_OR_THAT_SEMANTICS_VERSIONS.V2_NO_POSITIVE_INFERENCE,
            provenance: check.provenance
          };
        }
      }
      const rawOriginal = curEnvelope && Object.prototype.hasOwnProperty.call(curEnvelope, "rawRecord")
        ? curEnvelope.rawRecord
        : (curRound && Object.prototype.hasOwnProperty.call(curRound, "rawQuarantinedRecord")
            ? curRound.rawQuarantinedRecord
            : curRound);
      let validatedArchiveSnapshot = {
        roundId,
        resolution,
        ownerId: targetOwner,
        originalRecord: rawOriginal
      };
      const isReplayCandidate = hasRecordedReplay && !curRound?.versionQuarantined && !curRound?.unknownRoundId && !curEnvelope;
      if (!isReplayCandidate) {
        const rawCheck = inspectRepresentableJsonEnvelope(rawOriginal, MAX_QUARANTINE_RECORD_BYTES);
        if (!rawCheck.ok) {
          return {
            ok: false,
            status: 409,
            error: "QUARANTINE_ARCHIVE_BOUNDS_EXCEEDED",
            holdReason: rawCheck.reason,
            byteLength: rawCheck.byteLength ?? null,
            message: "Quarantine record exceeds bounds before commit; existing profile and storage were left unchanged.",
            storagePersisted: false,
            durable: false
          };
        }
        const quarantineArchive = {
          archiveVersion: 1,
          roundId,
          knownRoundId: isKnownRound,
          quarantineReason: curRound?.quarantineReason || curEnvelope?.quarantineReason || (isKnownRound ? "UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION" : "UNKNOWN_LOCAL_ROUND_ID"),
          resolution,
          resolvedAt: nowIso(),
          ownerId: targetOwner,
          authGeneration,
          authSwitch: currentAuthSwitch,
          enclosingSchemaVersion: curEnvelope?.enclosingSchemaVersion ?? profile.schemaVersion ?? null,
          enclosingQuestionnaireVersion: curEnvelope?.enclosingQuestionnaireVersion ?? profile.questionnaireVersion ?? null,
          originalRecord: rawCheck.snapshot
        };
        const archiveItemCheck = validateQuarantineArchiveItem(quarantineArchive, targetOwner);
        if (!archiveItemCheck.ok) {
          return {
            ok: false,
            status: 409,
            error: "QUARANTINE_ARCHIVE_BOUNDS_EXCEEDED",
            holdReason: archiveItemCheck.holdReason,
            byteLength: archiveItemCheck.byteLength ?? null,
            message: "Quarantine archive entry exceeds bounds before commit; existing profile and storage were left unchanged.",
            storagePersisted: false,
            durable: false
          };
        }
        const previewEnvelopes = profile.quarantinedRoundEnvelopes && typeof profile.quarantinedRoundEnvelopes === "object"
          ? clone(profile.quarantinedRoundEnvelopes)
          : {};
        delete previewEnvelopes[roundId];
        const previewOriginals = [
          ...(Array.isArray(profile.quarantinedRoundOriginals) ? clone(profile.quarantinedRoundOriginals) : []),
          archiveItemCheck.snapshot
        ];
        const stateBoundsCheck = validateQuarantineStateBounds(previewEnvelopes, previewOriginals, targetOwner);
        if (!stateBoundsCheck.ok) {
          return {
            ok: false,
            status: 409,
            error: "QUARANTINE_ARCHIVE_BOUNDS_EXCEEDED",
            holdReason: stateBoundsCheck.holdReason,
            byteLength: stateBoundsCheck.byteLength ?? null,
            message: "Combined quarantine envelopes and archive exceed per-owner storage bounds before commit; existing profile and storage were left unchanged.",
            storagePersisted: false,
            durable: false
          };
        }
        validatedArchiveSnapshot = archiveItemCheck.snapshot;
      }
      return mutatePreferences({
        ...request,
        ownerId: targetOwner,
        expectedProfileVersion: request.expectedProfileVersion ?? profile.profileVersion,
        idempotencyKey: request.idempotencyKey || operationScope.operationId,
        updates: [],
        thisOrThatRounds: roundsPatch,
        sourceReason: "quarantined_round_resolved",
        _quarantineResolutionToken: INTERNAL_QUARANTINE_RESOLUTION_TOKEN,
        _quarantineArchive: validatedArchiveSnapshot,
        _dropUnknownQuarantinedRoundId: isKnownRound ? null : roundId
      });
    }

    function recordBackendProfileSync(syncEvent = {}) {
      if (!scopeValid(operationScope)) return denied();
      if (syncEvent.ownerId !== undefined && syncEvent.ownerId !== currentOwnerId) return denied();
      const targetOwner = currentOwnerId;
      if (!targetOwner) return { ok: false, status: 401, error: "AUTH_REQUIRED" };
      const profile = loadProfileForOwner(targetOwner);
      const prev = syncStatesByOwner.get(targetOwner);
      let confirmedRev = prev?.ownerId === targetOwner ? (prev.confirmedProfileVersion || 0) : 0;
      let status = prev?.status || "local_only";
      let casVerified = Boolean(prev?.casVerified);
      let holdReason = null;
      let remoteConflict = null;
      let lastError = null;
      const effStatus = syncEvent.status || (syncEvent.failed === true
        ? "cloud_failed"
        : syncEvent.conflictBlocked === true
          ? "conflict_blocked"
          : syncEvent.backendConfirmed === true
            ? "backend_confirmed"
            : syncEvent.pending === true
              ? "cloud_pending"
              : "local_only");
      if (syncEvent.failed === true || effStatus === "cloud_failed") {
        status = "cloud_failed";
        casVerified = false;
        lastError = sanitizeText(syncEvent.error || "Cloud save failed", 160);
      } else if (effStatus === "conflict_blocked" || syncEvent.conflictBlocked === true) {
        status = "conflict_blocked";
        casVerified = false;
        holdReason = sanitizeText(syncEvent.holdReason || "stale_expected_revision", 80);
        remoteConflict = syncEvent.remoteConflict && typeof syncEvent.remoteConflict === "object"
          ? clone(syncEvent.remoteConflict)
          : null;
        lastError = sanitizeText(syncEvent.error || "Cloud save blocked by newer remote revision", 160);
      } else if (effStatus === "held_cas_unavailable") {
        status = "held_cas_unavailable";
        casVerified = false;
        holdReason = sanitizeText(syncEvent.holdReason || "cas_rpc_unavailable", 80);
        lastError = sanitizeText(syncEvent.error || "Cloud save held until conditional CAS RPC is available", 160);
      } else if (effStatus === "backend_confirmed" && syncEvent.failed !== true) {
        if (syncEvent.casVerified !== true) {
          status = "held_cas_unavailable";
          casVerified = false;
          holdReason = sanitizeText(syncEvent.holdReason || "cas_not_verified", 80);
          lastError = sanitizeText(syncEvent.error || "Cloud save held because conditional CAS was not verified", 160);
        } else {
          const fallbackRev = Number(syncEvent.exportedProfileVersion || 0) || Number(syncEvent.ackedProfileRevision || 0);
          const rev = Number(syncEvent.confirmedProfileVersion ?? fallbackRev);
          casVerified = true;
          if (Number.isSafeInteger(rev) && rev > 0) {
            confirmedRev = Math.max(confirmedRev, rev);
            status = confirmedRev >= profile.profileVersion ? "backend_confirmed" : "local_pending";
          } else {
            status = "local_pending";
          }
        }
      } else if (effStatus === "cloud_pending") {
        status = "cloud_pending";
        casVerified = false;
      } else {
        casVerified = false;
      }
      const next = {
        ownerId: targetOwner,
        authGeneration,
        authSwitch: currentAuthSwitch,
        confirmedProfileVersion: confirmedRev,
        casVerified,
        holdReason,
        remoteConflict,
        status,
        lastError,
        updatedAt: nowIso()
      };
      syncStatesByOwner.set(targetOwner, next);
      emitChange(profile, { reason: "sync_status", syncStatus: next });
      return { ok: true, durable: status === "backend_confirmed" && casVerified, ...getSyncStatus(targetOwner) };
    }

    function getSyncStatus(ownerId = currentOwnerId) {
      if (!ownerId || ownerId !== currentOwnerId) return null;
      const profile = loadProfileForOwner(ownerId);
      const entry = syncStatesByOwner.get(ownerId);
      const storageHold = hasStorageHold(ownerId, profile);
      const versionQuarantined = hasRoundVersionQuarantine(profile);
      const localConflict = storageHold || Boolean(profile.mergeConflicts?.length) || hasClockQuarantine(profile) || versionQuarantined;
      const blocked = localConflict || entry?.status === "conflict_blocked";
      const heldCasUnavailable = !blocked && entry?.status === "held_cas_unavailable";
      const confirmedRev = entry?.ownerId === ownerId ? (entry.confirmedProfileVersion || 0) : 0;
      const casVerified = !blocked && !heldCasUnavailable && Boolean(entry?.casVerified);
      const upToDate = casVerified && entry?.status === "backend_confirmed" && confirmedRev >= profile.profileVersion;
      const status = blocked
        ? "conflict_blocked"
        : heldCasUnavailable
          ? "held_cas_unavailable"
          : entry?.status === "cloud_failed"
            ? "cloud_failed"
            : upToDate
              ? "backend_confirmed"
              : (entry?.status || "local_only");
      const holdReasonFromProfile = storageHold
        ? (profile.storageHoldReason || "quarantine_storage_hold")
        : (versionQuarantined ? "round_version_quarantine" : (localConflict ? "local_merge_conflict" : null));
      return {
        ownerId,
        profileVersion: profile.profileVersion,
        confirmedProfileVersion: confirmedRev,
        casVerified: upToDate,
        holdReason: entry?.holdReason || holdReasonFromProfile,
        remoteConflict: entry?.remoteConflict || null,
        backendConfirmed: upToDate,
        status,
        lastError: entry?.lastError || null
      };
    }

    function exportCloudProfilePayload(ownerId = currentOwnerId, legacyStudioProfile = {}) {
      if(!scopeValid(operationScope)||ownerId!==currentOwnerId)return denied();
      const profile=loadProfileForOwner(ownerId);
      if(hasStorageHold(ownerId,profile))return storageHoldError(ownerId,profile);
      if(profile.mergeConflicts?.length)return {ok:false,status:409,error:'CANONICAL_MERGE_CONFLICT'};
      if(hasClockQuarantine(profile))return {ok:false,status:409,error:'REMOTE_CLOCK_QUARANTINE',durable:false};
      if(hasRoundVersionQuarantine(profile))return roundVersionQuarantineError(profile);
      const safe=clone(profile);
      safe.thisOrThatRounds=serializeRoundMapForWire(safe.thisOrThatRounds,safe);
      for(const r of Object.values(safe.thisOrThatRounds||{})){
        if(r&&typeof r==='object')delete r.rawQuarantinedRecord;
      }
      delete safe.legacyOriginals; delete safe.remoteMetadataOriginals;
      delete safe.idempotencyLedger; delete safe.scopedOverrides;
      delete safe.onboardingOriginals; delete safe.quarantinedRemoteClocks;
      delete safe.quarantinedRoundOriginals; delete safe.quarantinedRoundEnvelopes;
      delete safe.storageHoldQuarantined; delete safe.storageHoldReason; delete safe.storageHoldByteLength;
      const wrapped={styleProfileV12:safe};
      if(utf8ByteLength(JSON.stringify(wrapped))>MAX_CLOUD_PROFILE_BYTES){
        return {ok:false,status:413,error:'PROFILE_PAYLOAD_TOO_LARGE',durable:false};
      }
      // Original legacy/private text is not implicitly authorized for ordinary canonical upload.
      return wrapped;
    }
    function importCloudProfilePayload(ownerId, cloudProfile) {
      if(!scopeValid(operationScope)||ownerId!==currentOwnerId)return denied();
      const local=loadProfileForOwner(ownerId),remote=cloudProfile?.styleProfileV12;
      if(hasStorageHold(ownerId,local))return local;
      if(!remote?.preferences||remote.ownerId!==ownerId)return local;
      const prefs=clone(local.preferences),conflicts=[...(local.mergeConflicts||[])];
      const localRoundRes=inspectAndNormalizeStoredRounds(local.thisOrThatRounds,local,{ownerId,existingEnvelopes:local.quarantinedRoundEnvelopes,existingOriginals:local.quarantinedRoundOriginals});
      if(!localRoundRes.ok)return enterStorageHold(ownerId,localRoundRes.holdReason);
      const rounds=localRoundRes.rounds;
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
        if(r.state==='answered'&&(id==='P007'||id==='P014')){
          const remoteList=Array.isArray(r.value)?r.value:null;
          const validStyleItems=Boolean(
            remoteList&&
            remoteList.length>0&&
            remoteList.every(v=>
              typeof v==='string'&&
              (id==='P007'
                ?(Object.hasOwn(ALLOWED_STYLE_DIRECTIONS,v)||Object.hasOwn(ALLOWED_PHOTO_CARDS,v))
                :(v==='keep_current'||Object.hasOwn(ALLOWED_STYLE_DIRECTIONS,v)||Object.hasOwn(ALLOWED_LEGACY_EXPLORATION_THEMES,v)))
            )&&
            (id!=='P014'||!remoteList.includes('keep_current')||remoteList.length===1)
          );
          if(!validStyleItems){
            unsafe.push({parameterId:id,reason:'UNKNOWN_REMOTE_STYLE_ID'});
            continue;
          }
        }
        const rv=r.updatedRevision,lv=Number(l?.updatedRevision)||0;
        if(rv===lv&&stableStringify({state:r.state,value:r.value,provenance:r.provenance,revision:rv,clearCause:r.clearCause||null})!==stableStringify({state:l.state,value:l.value,provenance:l.provenance,revision:lv,clearCause:l.clearCause||null})){
          const conflict={parameterId:id,local:clone(l),remote:clone(r),reason:'equal_revision_divergence'};
          if(!conflicts.some(c=>stableStringify(c)===stableStringify(conflict)))conflicts.push(conflict);
        }else if(rv>lv)prefs[id]=clone(r);
      }
      const wonRoundIds = new Set();
      if(remote.thisOrThatRounds!==undefined){
        if(!remote.thisOrThatRounds||typeof remote.thisOrThatRounds!=='object'||Array.isArray(remote.thisOrThatRounds)){
          unsafe.push({parameterId:'_thisOrThatRounds',reason:'MALFORMED_REMOTE_ROUNDS'});
        }else{
          for(const [rKey,rawRound] of Object.entries(remote.thisOrThatRounds)){
            if(!Object.hasOwn(ROUND_DEFS,rKey)||!rawRound||typeof rawRound!=='object'||Array.isArray(rawRound)){
              unsafe.push({parameterId:'round:'+rKey,reason:'UNKNOWN_OR_MALFORMED_REMOTE_ROUND'});
              continue;
            }
            const revVal=rawRound.updatedRevision===undefined?0:rawRound.updatedRevision;
            if(!remoteClockWithinEnvelope(revVal,ceiling,true)){
              unsafe.push({parameterId:'round:'+rKey,observedRevision:rawRound.updatedRevision??null,reason:'UNSAFE_REMOTE_CLOCK'});
              continue;
            }
            let hasSpoofed=false;
            for(const forbidden of FORBIDDEN_CLIENT_CARD_FIELDS){
              if(Object.prototype.hasOwnProperty.call(rawRound,forbidden)){hasSpoofed=true;break;}
            }
            if(hasSpoofed){
              unsafe.push({parameterId:'round:'+rKey,reason:'UNTRUSTED_REMOTE_ROUND_METADATA'});
              continue;
            }
            const roundDef=ROUND_DEFS[rKey];
            if(rawRound.state!==undefined&&!VALID_ROUND_STATES.has(rawRound.state)){
              unsafe.push({parameterId:'round:'+rKey,reason:'INVALID_REMOTE_ROUND_STATE'});
              continue;
            }
            if(rawRound.state==='answered'&&!['A','B','both','neither'].includes(rawRound.choice)){
              unsafe.push({parameterId:'round:'+rKey,reason:'INVALID_REMOTE_ROUND_CHOICE'});
              continue;
            }
            const rNorm=normalizeStoredRoundRecord(roundDef,{...rawRound,updatedRevision:revVal},remote);
            if(rNorm.versionQuarantined){
              unsafe.push({
                parameterId:'round:'+rKey,
                roundId:rKey,
                reason:rNorm.quarantineReason||'UNSUPPORTED_OR_AMBIGUOUS_ROUND_VERSION',
                rawSemanticsVersion:Object.prototype.hasOwnProperty.call(rNorm,'rawSemanticsVersion')?rNorm.rawSemanticsVersion:(rNorm.semanticsVersion??null),
                rawDefinitionVersion:Object.prototype.hasOwnProperty.call(rNorm,'rawDefinitionVersion')?rNorm.rawDefinitionVersion:(rNorm.definitionVersion??null)
              });
              continue;
            }
            if(rounds[rKey]?.versionQuarantined){
              unsafe.push({
                parameterId:'round:'+rKey,
                roundId:rKey,
                reason:'LOCAL_ROUND_VERSION_QUARANTINED'
              });
              continue;
            }
            if(hasMismatchedRoundIdentity(roundDef,rawRound,rNorm.selectedCardIds)){
              unsafe.push({parameterId:'round:'+rKey,reason:'INVALID_REMOTE_ROUND_IDENTITY'});
              continue;
            }
            const l=rounds[rKey]||createDefaultRoundRecord(roundDef);
            const rv=rNorm.updatedRevision,lv=Number(l.updatedRevision)||0;
            const sameRound=stableStringify({state:rNorm.state,choice:rNorm.choice,selectedCardIds:rNorm.selectedCardIds,definitionVersion:rNorm.definitionVersion||null,semanticsVersion:rNorm.semanticsVersion||null,provenance:rNorm.provenance,revision:rv,clearCause:rNorm.clearCause||null})===
              stableStringify({state:l.state,choice:l.choice,selectedCardIds:l.selectedCardIds,definitionVersion:l.definitionVersion||null,semanticsVersion:l.semanticsVersion||null,provenance:l.provenance,revision:lv,clearCause:l.clearCause||null});
            if(rv===lv&&!sameRound){
              const conflict={parameterId:'round:'+rKey,roundId:rKey,local:clone(l),remote:clone(rNorm),reason:'equal_revision_divergence'};
              if(!conflicts.some(c=>stableStringify(c)===stableStringify(conflict)))conflicts.push(conflict);
            }else if(rv>lv){
              rounds[rKey]=rNorm;
              wonRoundIds.add(rKey);
            }
          }
        }
      }
      // Unsafe raw values stay local/nonupload, never feed accepted clock arithmetic.
      if(unsafe.length){
        const entry={reason:'UNSAFE_REMOTE_CLOCK',unsafe,remoteOriginal:clone(remote)};
        if(!quarantines.some(x=>stableStringify(x)===stableStringify(entry)))quarantines.push(entry);
      }
      const originals=[...(local.remoteMetadataOriginals||[])];
      if(!originals.some(x=>stableStringify(x)===stableStringify(remote)))originals.push(clone(remote));
      let mergedInference=local.inferenceMode||'review_first';
      if(remoteProfileClockSafe&&!unsafe.length&&Number(remote.profileVersion||0)>=Number(local.profileVersion||1)){
        if(prefs.P119?.state==='answered'&&VALID_INFERENCE_MODES.has(prefs.P119.value))mergedInference=prefs.P119.value;
        else if(VALID_INFERENCE_MODES.has(remote.inferenceMode))mergedInference=remote.inferenceMode;
      }
      let mergedSuggestions=clone(local.suggestions||[]);
      if(wonRoundIds.size>0){
        for(const rKey of wonRoundIds){
          const sugId='sug_round_'+rKey;
          const remoteSug=Array.isArray(remote.suggestions)?remote.suggestions.find(s=>s&&s.id===sugId&&s.roundId===rKey):null;
          const localIdx=mergedSuggestions.findIndex(s=>s.id===sugId);
          if(remoteSug&&['proposed','accepted','dismissed','withdrawn'].includes(remoteSug.status)&&Number(remoteSug.updatedRevision||0)>=rounds[rKey].updatedRevision){
            if(localIdx>=0)mergedSuggestions[localIdx]=clone(remoteSug);
            else mergedSuggestions.push(clone(remoteSug));
          }else if(rounds[rKey].state!=='answered'||!['A','B'].includes(rounds[rKey].choice)){
            if(localIdx>=0)mergedSuggestions.splice(localIdx,1);
          }
        }
      }else if(remoteProfileClockSafe&&!unsafe.length&&localHighWater===1&&Array.isArray(remote.suggestions)&&mergedSuggestions.length===0){
        mergedSuggestions=clone(remote.suggestions).filter(s=>s&&s.source!=='legacy_photo_card'&&!String(s.id||'').startsWith('sug_card_'));
      }
      let mergedSession=clone(local.onboardingSession);
      if(remoteProfileClockSafe&&!unsafe.length&&localHighWater===1&&local.onboardingSession?.status==='not_started'&&remote.onboardingSession&&typeof remote.onboardingSession==='object'){
        const rs=remote.onboardingSession;
        if(['not_started','in_progress','paused','completed'].includes(rs.status)){
          mergedSession={...local.onboardingSession,status:rs.status,adaptiveUnlocked:Boolean(rs.adaptiveUnlocked),primaryCategoryForQ11:rs.primaryCategoryForQ11||null,displayedPromptIds:Array.isArray(rs.displayedPromptIds)?rs.displayedPromptIds.slice(0,15):[],currentPromptIndex:Number.isSafeInteger(rs.currentPromptIndex)?Math.max(0,rs.currentPromptIndex):0,startedAt:rs.startedAt||null,updatedAt:rs.updatedAt||null,completedAt:rs.completedAt||null};
        }
      }
      let mergedLook=normalizeLookExpressionRecord(local.lookExpression);
      if(remote.lookExpression!==undefined&&remote.lookExpression!==null){
        if(typeof remote.lookExpression!=='object'||Array.isArray(remote.lookExpression)){
          unsafe.push({parameterId:'_lookExpression',reason:'INVALID_REMOTE_LOOK_EXPRESSION'});
        }else{
          const remoteLookRev=remote.lookExpression.updatedRevision===undefined?0:remote.lookExpression.updatedRevision;
          if(!remoteClockWithinEnvelope(remoteLookRev,ceiling,true)){
            unsafe.push({parameterId:'_lookExpression',observedRevision:remote.lookExpression.updatedRevision??null,reason:'UNSAFE_REMOTE_CLOCK'});
          }else{
            const rLook=normalizeLookExpressionRecord({...remote.lookExpression,updatedRevision:remoteLookRev});
            const lv=Number(mergedLook.updatedRevision||0),rv=rLook.updatedRevision;
            const sameLook=stableStringify({state:rLook.state,value:rLook.value,provenance:rLook.provenance,revision:rv,clearCause:rLook.clearCause||null})===
              stableStringify({state:mergedLook.state,value:mergedLook.value,provenance:mergedLook.provenance,revision:lv,clearCause:mergedLook.clearCause||null});
            if(rv===lv&&!sameLook){
              const conflict={parameterId:'lookExpression',local:clone(mergedLook),remote:clone(rLook),reason:'equal_revision_divergence'};
              if(!conflicts.some(c=>stableStringify(c)===stableStringify(conflict)))conflicts.push(conflict);
            }else if(rv>lv){
              mergedLook=rLook;
            }
          }
        }
      }
      const merged={...local,lookExpression:mergedLook,preferences:prefs,thisOrThatRounds:rounds,suggestions:mergedSuggestions,inferenceMode:mergedInference,onboardingSession:mergedSession,mergeConflicts:conflicts,quarantinedRemoteClocks:quarantines,remoteMetadataOriginals:originals};
      if(Object.keys(localRoundRes.envelopes).length>0)merged.quarantinedRoundEnvelopes=localRoundRes.envelopes;
      else delete merged.quarantinedRoundEnvelopes;
      // Do not lower an already-poisoned local clock; that requires separate recovery.
      merged.profileVersion=profileRevisionHighWater(local,merged,{profileVersion:remoteProfileClockSafe?remote.profileVersion:localHighWater});
      merged.etag=computeEtag(merged.profileVersion,prefs,rounds,mergedInference,mergedLook);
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
      isLastSaveDurable: () => Boolean(getSyncStatus(currentOwnerId)?.backendConfirmed),
      setLastCloudQueueStatus: (ok,scope) => {if(!scopeValid(scope))return denied();lastCloudQueueOk=Boolean(ok);return {ok:true,durable:false};},
      getProfile,
      mutatePreferences,
      setLookExpression: request => scoped(setLookExpression,[request],request),
      setThisOrThatRound: request => scoped(setThisOrThatRound,[request],request),
      resetThisOrThatRounds: request => scoped(resetThisOrThatRounds,[request],request),
      resolveQuarantinedRound: request => scoped(resolveQuarantinedRound,[request],request),
      getQuarantinedRounds: (ownerId = currentOwnerId) => ownerId===currentOwnerId&&!hasStorageHold(ownerId)?getQuarantinedRounds(loadProfileForOwner(ownerId)):[],
      getQuarantinedRoundOriginals: (ownerId = currentOwnerId) => ownerId===currentOwnerId&&!hasStorageHold(ownerId)?clone(loadProfileForOwner(ownerId).quarantinedRoundOriginals||[]):[],
      hasRoundVersionQuarantine: (ownerId = currentOwnerId) => ownerId===currentOwnerId?hasRoundVersionQuarantine(loadProfileForOwner(ownerId)):false,
      hasStorageHold: (ownerId = currentOwnerId) => ownerId===currentOwnerId?hasStorageHold(ownerId,loadProfileForOwner(ownerId)):false,
      recordBackendProfileSync: (...args) => {const scope=args.pop();return scoped(recordBackendProfileSync,args,scope);},
      getSyncStatus,
      queuePendingMutation: (...args) => {const scope=args.pop();return scoped(queuePendingMutation,args,scope);},
      clearPendingMutation: (...args) => {const scope=args.pop();return scoped(clearPendingMutation,args,scope);},
      getPendingMutations,
      recoverPendingMutations: (...args) => {const scope=args.pop();return scoped(recoverPendingMutations,args,scope);},
      reviewSuggestion: (...args) => {const scope=args.pop();return scoped(reviewSuggestion,args,scope);},
      setScopedOverride: (...args) => {const scope=args.pop();return scoped(setScopedOverride,args,scope);},
      promoteScopedOverrideToProfile: (...args) => {const scope=args.pop();return scoped(promoteScopedOverrideToProfile,args,scope);},
      detectContradictions: (ownerId = currentOwnerId) => ownerId===currentOwnerId?detectContradictions(loadProfileForOwner(ownerId)):[],
      detectLegacyCapReviews: (ownerId = currentOwnerId) => ownerId===currentOwnerId?detectLegacyCapReviews(loadProfileForOwner(ownerId)):[],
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
        if(meta.reason==='cloud_import'||meta.reason==='sync_status'||profile.mergeConflicts?.length)return;
        const payload=defaultStore.exportCloudProfilePayload(scope.ownerId,{},scope);
        if(payload?.styleProfileV12){
          const queued=window.MatchlatchCloud?.updateProfile?.(payload,scope);
          if(queued!==undefined){
            defaultStore.recordBackendProfileSync({ownerId:scope.ownerId,status:queued?'cloud_pending':'cloud_failed',failed:!queued},scope);
          }
        }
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
    LOOK_EXPRESSIONS: ALLOWED_LOOK_EXPRESSIONS,
    LOOK_EXPRESSION_IDS: Object.freeze(Object.keys(ALLOWED_LOOK_EXPRESSIONS)),
    validateLookExpressionMutation,
    normalizeLookExpressionRecord,
    validateAndNormalizeParameterValue,
    validateThisOrThatRoundMutation,
    normalizeStoredRoundRecord,
    normalizeStoredRoundMap,
    inspectAndNormalizeStoredRounds,
    inspectRepresentableJsonEnvelope,
    validateQuarantineArchiveItem,
    validateQuarantineArchiveArray,
    validateQuarantineStateBounds,
    MAX_QUARANTINE_RECORD_BYTES,
    MAX_QUARANTINE_ARCHIVE_META_BYTES,
    MAX_QUARANTINE_ARCHIVE_ITEM_BYTES,
    MAX_QUARANTINE_ENVELOPE_BYTES,
    serializeRoundRecordForWire,
    serializeRoundMapForWire,
    getQuarantinedRounds,
    hasRoundVersionQuarantine,
    detectContradictions,
    detectLegacyCapReviews,
    mapCanonicalToLegacyStudio,
    syncFromLegacyStudio: (legacy, ownerId, changedFields, scope) => defaultStore.syncFromLegacyStudio(legacy, ownerId, changedFields, scope),
    importCloudProfilePayload: (ownerId, payload, scope) => defaultStore.importCloudProfilePayload(ownerId, payload, scope),
    LEGACY_FIELD_TO_PARAM,
    PROTECTED_FROM_AUTO_INFERENCE,
    store: defaultStore
  });
});
