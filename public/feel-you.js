/* MATCHLATCH V1.2 — Me -> Feel You (Progressive-Disclosure 120-Setting Preference Hub)
 * Implements:
 * - Summary header: "Your answers", "Explore more", "What we've picked up"
 * - Embedded Unlock Your Style (<=15 skippable onboarding launcher)
 * - Instant search, state/capability filters, and "Show all 120 options" accordion toggle
 * - 12 categories x 10 controls (P001-P120) with honest V/R/C/U capability disclosure
 * - 6 value states: unknown, answered, skipped, no_preference, not_applicable, clear
 * - Owner + authGeneration scoped drafts (never leaks or submits Account A's draft under Account B)
 * - Truthful storage durability status banners (never claims "Saved" when browser storage failed)
 * - Category local Save/Cancel, retained client conflicts, scoped contradiction actions
 * R13 proposed bytes only: no runtime or independent acceptance. No account-wide CAS.
 * Strictly DOM-constructed (zero raw HTML string injection).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(
      require("./preference-definitions.js"),
      require("./style-profile-client.js"),
      require("./unlock-your-style.js"),
      typeof globalThis !== "undefined" ? globalThis : {}
    );
  } else {
    root.MatchlatchFeelYou = factory(
      root.MatchlatchPreferenceDefinitions,
      root.MatchlatchStyleProfileV12,
      root.MatchlatchUnlockYourStyle,
      root
    );
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (defs, profileClient, uysModule, globalRoot) {
  "use strict";
  let mountSequence = 0;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function wireRovingChoiceGroup(groupNode) {
    if (!groupNode || typeof groupNode.addEventListener !== "function") return;
    groupNode.addEventListener("keydown", event => {
      const keyName = event?.key;
      if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(keyName)) return;
      const buttons = Array.from(groupNode.querySelectorAll("button") || []).filter(btn => !btn.disabled);
      if (!buttons.length) return;
      const doc = groupNode.ownerDocument || (typeof document !== "undefined" ? document : null);
      const currentIdx = doc ? buttons.indexOf(doc.activeElement) : -1;
      let nextIdx = currentIdx;
      if (keyName === "Home") nextIdx = 0;
      else if (keyName === "End") nextIdx = buttons.length - 1;
      else if (keyName === "ArrowRight" || keyName === "ArrowDown") {
        nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % buttons.length;
      } else if (keyName === "ArrowLeft" || keyName === "ArrowUp") {
        nextIdx = currentIdx <= 0 ? buttons.length - 1 : currentIdx - 1;
      }
      if (nextIdx >= 0 && buttons[nextIdx] && typeof buttons[nextIdx].focus === "function") {
        event.preventDefault();
        buttons[nextIdx].focus({ preventScroll: true });
      }
    });
  }

  function createPhotoFallbackNode(card, reasons = [], isLoadError = false) {
    const baseText = card?.textDescription || card?.alt || card?.title || "Clothing style reference";
    let disclosure = "Garment reference · verified photo asset receipt pending";
    if (isLoadError) {
      disclosure = "Photo failed to load — garment description shown";
    } else if (reasons.includes("asset_revoked")) {
      disclosure = "Photo withheld: display authorization revoked";
    } else if (reasons.includes("asset_authorization_expired")) {
      disclosure = "Photo withheld: display authorization expired";
    } else if (reasons.includes("ai_processing_must_remain_false") || reasons.includes("disallowed_asset_source")) {
      disclosure = "Photo withheld: asset provenance policy check failed";
    }
    const fallback = el("div", "uys-photo-fallback", baseText + " · " + disclosure);
    fallback.setAttribute("role", "note");
    if (isLoadError) fallback.dataset.photoLoadError = "true";
    else if (reasons.length) fallback.dataset.withheldReason = reasons.join(",");
    return fallback;
  }

  function renderVisualChoiceCard(card, label, active, manifest, nowMs, onClick, focusKey) {
    const btn = el("button", "uys-photo-card" + (active ? " is-selected" : ""));
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(Boolean(active)));
    if (card?.id) btn.dataset.cardId = card.id;
    if (focusKey) btn.dataset.focusKey = focusKey;
    const decision = typeof defs.evaluatePhotoCardDisplayAuthorization === "function"
      ? defs.evaluatePhotoCardDisplayAuthorization(card?.id, manifest?.[card?.id] || null, nowMs)
      : { eligible: false, reasons: ["asset_provenance_receipt_pending"] };
    const mediaBox = el("div", "uys-photo-media");
    if (decision.eligible && decision.assetSrc) {
      const img = el("img", "uys-photo-img");
      img.setAttribute("src", decision.assetSrc);
      img.setAttribute("alt", decision.alt || card?.alt || label || card?.title || "Reference outfit");
      img.setAttribute("loading", "lazy");
      img.setAttribute("decoding", "async");
      img.setAttribute("referrerpolicy", "no-referrer");
      img.dataset.cardId = card.id;
      img.dataset.aiProcessingAuthorized = "false";
      img.addEventListener("error", () => {
        if (typeof img.replaceWith === "function") img.replaceWith(createPhotoFallbackNode(card, [], true));
      }, { once: true });
      mediaBox.append(img);
    } else {
      mediaBox.append(createPhotoFallbackNode(card, decision.reasons || ["asset_provenance_receipt_pending"], false));
    }
    btn.append(
      mediaBox,
      el("span", "uys-selected-pill", active ? "Selected" : "Choose look"),
      el("strong", "uys-photo-title", label || card?.title || ""),
      el("p", "uys-photo-desc", card?.textDescription || card?.alt || card?.title || "")
    );
    btn.addEventListener("click", onClick);
    return btn;
  }

  function describeStyleEntry(id) {
    if (defs.STYLE_DIRECTIONS?.[id]) {
      return {
        label: defs.STYLE_DIRECTIONS[id].label,
        summary: defs.STYLE_DIRECTIONS[id].summary,
        badge: null
      };
    }
    if (defs.LEGACY_EXPLORATION_THEMES?.[id]) {
      return {
        label: defs.LEGACY_EXPLORATION_THEMES[id].label,
        summary: defs.LEGACY_EXPLORATION_THEMES[id].summary,
        badge: id === "keep_current" ? "Mode" : "Legacy theme"
      };
    }
    if (defs.PHOTO_REFERENCE_CARDS?.[id]) {
      return {
        label: "Earlier reference card: " + defs.PHOTO_REFERENCE_CARDS[id].title,
        summary: defs.PHOTO_REFERENCE_CARDS[id].textDescription,
        badge: "Earlier reference card"
      };
    }
    return { label: String(id || ""), summary: "", badge: null };
  }

  function formatRoundStateLabel(prompt, roundRec) {
    if (roundRec?.versionQuarantined === true) {
      return "Quarantined version (" + String(roundRec.rawSemanticsVersion ?? roundRec.semanticsVersion ?? "ambiguous") + " · review required)";
    }
    if (!roundRec || roundRec.state === "unknown") return "Not set yet";
    if (roundRec.state === "cleared") return "Cleared (tombstoned rev " + (roundRec.updatedRevision || 0) + ")";
    if (roundRec.state === "skipped") return "Skipped (rev " + (roundRec.updatedRevision || 0) + ")";
    const base = roundRec.choice === "A"
      ? (prompt.optionA?.label || "Look A")
      : roundRec.choice === "B"
        ? (prompt.optionB?.label || "Look B")
        : roundRec.choice === "both"
          ? "Both work"
          : roundRec.choice === "neither"
            ? (roundRec.semanticsVersion === "v1_soft_avoid"
                ? "Neither · earlier soft-avoid preserved"
                : "Neither · no positive inference")
            : String(roundRec.choice || "");
    return base + " (rev " + (roundRec.updatedRevision || 0) + ")";
  }

  const CAPABILITY_BADGE = Object.freeze({
    V: { label: "Catalog constraint (V)", desc: "Requires supported, verified product evidence; coverage is not guaranteed." },
    R: { label: "Ranking preference (R)", desc: "Intended ranking input after hard constraints; effect depends on supported discovery paths." },
    C: { label: "Styling context (C)", desc: "Context where supported; not proof of catalog enforcement." },
    U: { label: "Profile preference (U)", desc: "Limited catalog support; recording a preference does not verify its effect." }
  });

  const PROVENANCE_LABELS = Object.freeze({
    explicit: "Set by you",
    onboarding: "From Unlock Your Style",
    accepted_inferred: "Accepted suggestion",
    proposed_inferred: "Suggested (pending review)",
    default: "Not set yet"
  });

  const STATE_LABELS = Object.freeze({
    unknown: "Unanswered",
    answered: "Answered",
    skipped: "Skipped",
    no_preference: "No preference",
    not_applicable: "Doesn’t apply to me"
  });

  const CATEGORY_BUDGET_SLOTS = Object.freeze([
    ["shirt", "Tops"], ["pants", "Bottoms"], ["jacket", "Outerwear"],
    ["shoes", "Footwear"], ["hat", "Hats"], ["scarf", "Scarves"],
    ["watch", "Watches"], ["belt", "Belts"], ["socks", "Socks"]
  ]);

  function formatDisplayValue(rec) {
    if (!rec || rec.state === "unknown") return "Not set yet";
    if (rec.state === "skipped") return "Skipped";
    if (rec.state === "no_preference") return "No preference";
    if (rec.state === "not_applicable") return "Doesn’t apply to me";
    const val = rec.value;
    if (Array.isArray(val)) return val.join(", ");
    if (val && typeof val === "object") {
      if (val.max !== undefined) return [val.currency || "Currency unresolved", val.min, val.max, val.basis].filter(v => v !== undefined).join(" · ");
      if (val.size !== undefined || val.system !== undefined) {
        return [val.category, val.system, val.size].filter(Boolean).join(" · ");
      }
      return Object.entries(val).map(([k, v]) => k + ": " + v).join(", ");
    }
    if (typeof val === "boolean") return val ? "Yes" : "No";
    return String(val ?? "");
  }

  function mountFeelYouHub(container, options = {}) {
    if (!container || !defs || !profileClient) return null;
    const store = options.store || profileClient.store;
    const resolveManifest = () => options.photoAssetManifest !== undefined
      ? options.photoAssetManifest
      : (globalRoot?.MatchlatchPhotoAssetManifest ?? defs.DEFAULT_VERIFIED_PHOTO_ASSET_MANIFEST ?? null);
    const nowFn = typeof options.now === "function" ? options.now : () => Date.now();
    const mountId = Date.now() + "_" + (++mountSequence);

    let searchQuery = "";
    let activeFilter = "all"; // all | answered | unanswered | V | R | C | U
    let expandAllCategories = false;
    let openOnboardingDrawer = false;
    let openPersonalityQuizDrawer = false;
    const resolveQuizApi = () => options.personalityQuizApi || globalRoot?.MatchlatchStylePersonalityQuiz || null;
    const quizStorage = options.storage !== undefined
      ? options.storage
      : (() => { try { return globalRoot?.localStorage || null; } catch { return null; } })();
    const quizStateByOwner = new Map();
    const lastQuizErrorByOwner = new Map();
    let internalQuizWriteDepth = 0;
    const syncFeelYouQuizState = (ownerId, activeQuizApi, { forceDiscardDirty = false } = {}) => {
      if (!ownerId || !activeQuizApi || typeof activeQuizApi.getQuestions !== "function") return null;
      const inspected = typeof activeQuizApi.inspectQuiz === "function"
        ? activeQuizApi.inspectQuiz(ownerId, quizStorage)
        : { ok: true, record: activeQuizApi.loadQuiz?.(ownerId, quizStorage) || null, retainedDraft: null };
      const saved = inspected?.record || null;
      const latestRev = saved ? saved.revision : 0;
      const existingState = quizStateByOwner.get(ownerId) || null;
      if (!existingState || forceDiscardDirty || !existingState.dirty) {
        const initial = {};
        const sourceAnswers = (!forceDiscardDirty && inspected?.retainedDraft?.answers) || saved?.answers || null;
        if (sourceAnswers && typeof sourceAnswers === "object") {
          for (const [k, v] of Object.entries(sourceAnswers)) {
            if (typeof v === "string" && v) initial[k] = v;
          }
        }
        const nextState = {
          answers: initial,
          baseRevision: latestRev,
          dirty: Boolean(!forceDiscardDirty && inspected?.retainedDraft),
          conflict: null
        };
        quizStateByOwner.set(ownerId, nextState);
        if (forceDiscardDirty) {
          activeQuizApi.clearRetainedDraft?.(ownerId);
          lastQuizErrorByOwner.delete(ownerId);
        }
        return { state: nextState, inspected, saved };
      }
      if (inspected?.status === "storage_failed" && existingState?.dirty && !forceDiscardDirty) {
        return { state: existingState, inspected, saved };
      }
      if ((inspected?.ok || inspected?.corrupted) && latestRev !== existingState.baseRevision) {
        existingState.conflict = {
          expectedRevision: existingState.baseRevision,
          currentRevision: latestRev,
          currentRecord: saved ? JSON.parse(JSON.stringify(saved)) : null
        };
      }
      return { state: existingState, inspected, saved };
    };
    const onExternalQuizReady = event => {
      if (internalQuizWriteDepth > 0) return;
      const ownerId = viewScope?.ownerId;
      const activeQuizApi = resolveQuizApi();
      if (ownerId && activeQuizApi) {
        if (event?.type === "storage" && event.key && activeQuizApi.STORAGE_PREFIX && event.key !== activeQuizApi.STORAGE_PREFIX + ownerId) {
          return;
        }
        syncFeelYouQuizState(ownerId, activeQuizApi, { forceDiscardDirty: false });
      }
      if (openPersonalityQuizDrawer) render();
    };
    // Owner + authGeneration scoped drafts: Map<ownerGenKey, Map<categoryId, Map<paramId, { state, value }>>> (C24-03)
    const draftsByOwnerGen = new Map();
    let activeConflicts = [];
    let statusBannerText = "";
    let lastSaveNonDurable = false;
    const attempts = new Map();
    const unpersistedCategories = new Set();
    const expandedCategories = new Set();
    const expandedStylePickers = new Set();
    const pendingActions = new Map();
    let sequence = 0;
    let viewScope = store.captureScope();
    let unsubscribe = null;
    let onboardingController = null;
    const onboardingNode = el("div", "fy-uys-drawer");

    function matches(scope) {
      const now = store.captureScope();
      if (!scope || !scope.ownerId || scope.ownerId !== now.ownerId ||
          scope.expectedOwnerId !== now.expectedOwnerId || scope.expectedAuthGeneration !== now.expectedAuthGeneration || scope.authSwitch !== now.authSwitch) return false;
      if (typeof window !== "undefined" && window.MatchlatchLibrary) {
        const receipt = window.MatchlatchLibrary.getCommittedAuthReceipt?.();
        return receipt?.committed === true && receipt.user?.id === scope.ownerId && receipt.authSwitch === scope.authSwitch;
      }
      return true;
    }

    function operation(scope) {
      return { ...scope, operationId: "fy_" + mountId + "_" + Date.now() + "_" + (++sequence) };
    }

    function currentView(scope) {
      if (matches(scope)) return true;
      const now = store.captureScope();
      return !scope.ownerId && !now.ownerId && scope.expectedAuthGeneration === now.expectedAuthGeneration && scope.authSwitch === now.authSwitch;
    }

    function diskReceipt(res, scope) {
      const r = res?.receipt;
      return res?.ok === true && res.storagePersisted === true && r?.localDisk === true &&
        r.ownerId === scope.ownerId && r.authGeneration === scope.expectedAuthGeneration &&
        r.authSwitch === scope.authSwitch && (r.operationId === scope.operationId || r.idempotencyKey === scope.operationId);
    }

    function resultStatus(res, scope) {
      const syncStatus = typeof store.getSyncStatus === "function" ? store.getSyncStatus(scope.ownerId) : null;
      lastSaveNonDurable = !diskReceipt(res, scope) || ["cloud_failed", "held_cas_unavailable", "conflict_blocked"].includes(syncStatus?.status);
      if (res?.ok === false) {
        statusBannerText = res.message || res.error || "Changes were not accepted. Draft retained.";
      } else if (!diskReceipt(res, scope)) {
        statusBannerText = "Held in session memory or unconfirmed — retry local save. Account persistence unverified.";
      } else if (syncStatus?.backendConfirmed && syncStatus?.casVerified === true) {
        statusBannerText = "Saved locally and confirmed on your account profile (revision " + syncStatus.confirmedProfileVersion + ").";
      } else if (syncStatus?.status === "conflict_blocked") {
        statusBannerText = "Saved on this device only — account cloud save blocked by a newer remote revision or conflict. Account save not confirmed.";
      } else if (syncStatus?.status === "held_cas_unavailable") {
        statusBannerText = "Saved on this device only — account cloud save held because conditional CAS RPC is unavailable. Account save not confirmed.";
      } else if (syncStatus?.status === "cloud_failed") {
        statusBannerText = "Saved on this device only — account sync failed" + (syncStatus.lastError ? " (" + syncStatus.lastError + ")" : "") + ". Account save not confirmed.";
      } else if (syncStatus?.status === "cloud_pending") {
        statusBannerText = "Saved locally and queued for account sync; backend confirmation pending.";
      } else {
        statusBannerText = "Saved locally; account persistence unverified.";
      }
    }

    function runAction(scope, invoke) {
      if (!matches(scope)) return;
      const res = invoke(scope);
      if (!matches(scope)) return;
      resultStatus(res, scope);
      if (res?.ok === false && res.status === 409) {
        activeConflicts = res.conflicts || [];
        render();
        return;
      }
      if (diskReceipt(res, scope) || res?.ok === false) pendingActions.delete(scope.operationId);
      else pendingActions.set(scope.operationId, { scope, invoke });
      render();
    }

    function currentDraftScopeKey() {
      return [viewScope.ownerId || "__guest__", viewScope.expectedAuthGeneration, viewScope.authSwitch].join(":");
    }

    function getActiveCategoryDrafts(scopeKey = currentDraftScopeKey()) {
      if (!draftsByOwnerGen.has(scopeKey)) {
        draftsByOwnerGen.set(scopeKey, new Map());
      }
      return draftsByOwnerGen.get(scopeKey);
    }

    function ensureAuthenticated(onReady, scope = viewScope) {
      if (!matches(scope)) return false; // Never retarget a draft through a sign-in callback.
      onReady(scope.ownerId, scope.expectedAuthGeneration, scope);
      return true;
    }

    function getDraftOrSavedRecord(profile, categoryId, paramId) {
      const catMap = getActiveCategoryDrafts().get(categoryId);
      if (catMap && catMap.has(paramId)) {
        return {
          ...profile.preferences[paramId],
          ...catMap.get(paramId),
          isDirty: true
        };
      }
      return { ...(profile.preferences[paramId] || { id: paramId, state: "unknown", value: null, provenance: "default" }), isDirty: false };
    }

    function setCategoryDraft(categoryId, paramId, nextState, nextValue, scope = viewScope) {
      if (!matches(scope)) return;
      if (unpersistedCategories.has(currentDraftScopeKey() + ":" + categoryId)) return;
      attempts.delete(currentDraftScopeKey() + ":" + categoryId);
      const activeDrafts = getActiveCategoryDrafts();
      if (!activeDrafts.has(categoryId)) activeDrafts.set(categoryId, new Map());
      activeDrafts.get(categoryId).set(paramId, { state: nextState, value: nextValue });
    }

    function saveCategoryChanges(profile, categoryId) {
      const captured = viewScope;
      if (!matches(captured)) return;
      const capturedScopeKey = currentDraftScopeKey();
      const capturedCatMap = draftsByOwnerGen.get(capturedScopeKey)?.get(categoryId);
      if (!capturedCatMap || !capturedCatMap.size) return;

      ensureAuthenticated((authedUid, authedGen) => {
        const updates = [];
        for (const [paramId, draft] of capturedCatMap.entries()) {
          if (paramId === "P086" && draft.state === "answered") {
            const check = profileClient.validateAndNormalizeParameterValue(paramId, draft.state, draft.value);
            if (check.ok !== true || Object.keys(check.value || {}).length !== Object.keys(draft.value).length ||
                Object.entries(draft.value).some(([key, value]) => check.value[key] !== value)) {
              statusBannerText = "Category caps contain values this client cannot preserve exactly. Draft retained; no save attempted.";
              render();
              return;
            }
          }
          updates.push({
            parameterId: paramId,
            state: draft.state,
            value: draft.value,
            provenance: "explicit"
          });
        }
        const attemptKey = capturedScopeKey + ":" + categoryId;
        let request = attempts.get(attemptKey);
        if (!request) {
          const scope = operation(captured);
          request = { ...scope, idempotencyKey: scope.operationId, expectedProfileVersion: profile.profileVersion, updates };
          attempts.set(attemptKey, request);
        }
        // The same request/key survives a storage failure. Do not queue an unscoped duplicate.
        const res = store.mutatePreferences(request);
        if (!matches(request)) return;
        resultStatus(res, request);
        if (!res.ok && res.status === 409) {
          activeConflicts = res.conflicts || [];
          statusBannerText = res.message || "Conflicting changes detected.";
          render();
          return;
        }
        if (res.ok !== true) {
          if (!unpersistedCategories.has(attemptKey)) attempts.delete(attemptKey);
          statusBannerText = res.message || "Could not save changes. Check your inputs.";
          render();
          return;
        }
        if (diskReceipt(res, request)) {
          draftsByOwnerGen.get(capturedScopeKey)?.delete(categoryId);
          attempts.delete(attemptKey);
          unpersistedCategories.delete(attemptKey);
        } else {
          unpersistedCategories.add(attemptKey);
        }
        activeConflicts = [];
        render();
      }, captured);
    }

    function renderControlEditor(profile, categoryId, paramDef) {
      const rec = getDraftOrSavedRecord(profile, categoryId, paramDef.id);
      const card = el("div", "fy-control-card" + (rec.isDirty ? " is-dirty" : ""));
      card.dataset.parameterId = paramDef.id;

      const topRow = el("div", "fy-control-header");
      const titleGroup = el("div", "fy-control-title-group");
      titleGroup.append(
        el("span", "fy-param-code", paramDef.id),
        el("strong", "fy-param-label", paramDef.label)
      );
      if (paramDef.hardConstraint) {
        titleGroup.append(el("span", "fy-hard-badge", "Hard rule"));
      }
      topRow.append(titleGroup);

      const capInfo = CAPABILITY_BADGE[paramDef.capability] || CAPABILITY_BADGE.U;
      const capBadge = el("span", "fy-cap-badge fy-cap-" + paramDef.capability, capInfo.label);
      capBadge.title = capInfo.desc;
      topRow.append(capBadge);
      card.append(topRow);

      const metaRow = el("div", "fy-control-meta");
      metaRow.append(
        el("span", "fy-state-pill state-" + rec.state, STATE_LABELS[rec.state] || rec.state),
        el("span", "fy-prov-pill", PROVENANCE_LABELS[rec.provenance] || "Not set yet"),
        el("span", "fy-current-value", "Current: " + formatDisplayValue(rec))
      );
      card.append(metaRow);
      card.append(el("small", "fy-control-desc", paramDef.description));

      // Editor widget by controlType (C24-05)
      const widget = el("div", "fy-control-widget");
      const type = paramDef.controlType;

      if (type === "single_select" || type === "this_or_that" || type === "date") {
        if (type === "date") {
          const input = el("input", "fy-input");
          input.type = "date";
          input.setAttribute("aria-label", paramDef.label);
          input.value = rec.state === "answered" && typeof rec.value === "string" ? rec.value : "";
          input.addEventListener("change", () => {
            if (input.value) setCategoryDraft(categoryId, paramDef.id, "answered", input.value);
            else setCategoryDraft(categoryId, paramDef.id, "clear", null);
            render();
          });
          widget.append(input);
        } else {
          const select = el("select", "fy-select");
          select.setAttribute("aria-label", paramDef.label);
          select.add(new Option("Select an option…", ""));
          for (const opt of (paramDef.options || [])) {
            select.add(new Option(opt, opt));
          }
          select.value = rec.state === "answered" && typeof rec.value === "string" ? rec.value : "";
          select.addEventListener("change", () => {
            if (select.value === "no_preference") setCategoryDraft(categoryId, paramDef.id, "no_preference", null);
            else if (select.value) setCategoryDraft(categoryId, paramDef.id, "answered", select.value);
            else setCategoryDraft(categoryId, paramDef.id, "clear", null);
            render();
          });
          widget.append(select);
        }
      } else if (type === "multi_select" || type === "chip_list" || type === "text_tags" || type === "exclusions" || type === "rank_list" || type === "photo_refs" || type === "style_directions") {
        const currentList = rec.state === "answered" && Array.isArray(rec.value)
          ? [...rec.value]
          : rec.state === "answered" && typeof rec.value === "string"
            ? rec.value.split(",").map(s => s.trim()).filter(Boolean)
            : [];
        const maxSelect = paramDef.maxSelect || ((paramDef.id === "P007" || paramDef.id === "P062" || paramDef.id === "P117") ? 3 : 20);
        const retainedExtras = currentList.filter(v => !(paramDef.options || []).includes(v));
        const allOptions = [...(paramDef.options || []), ...retainedExtras];

        if (allOptions.length) {
          const isExpandedControl = expandedStylePickers.has(paramDef.id);
          const progressiveCap = paramDef.progressiveInitialCount || null;
          const visibleOptions = (progressiveCap && !isExpandedControl)
            ? allOptions.filter((opt, idx) => idx < progressiveCap || currentList.includes(opt) || retainedExtras.includes(opt) || opt === "keep_current")
            : allOptions;
          const chips = el("div", "fy-chip-group" + (type === "photo_refs" ? " uys-photo-grid" : ""));
          if (type === "photo_refs" || type === "style_directions") {
            chips.setAttribute("role", "group");
            chips.setAttribute("aria-label", paramDef.label);
          }
          const manifest = type === "photo_refs" ? resolveManifest() : null;
          const nowMs = type === "photo_refs" ? nowFn() : 0;
          for (const opt of visibleOptions) {
            const active = currentList.includes(opt);
            const reference = type === "photo_refs" ? defs.PHOTO_REFERENCE_CARDS?.[opt] : null;
            const styleInfo = (type === "style_directions" || paramDef.id === "P014") ? describeStyleEntry(opt) : null;
            const toggleOption = () => {
              let next = [...currentList];
              const idx = next.indexOf(opt);
              if (opt === "no_preference" || opt === "no_strong_preference") {
                setCategoryDraft(categoryId, paramDef.id, "no_preference", null);
                render();
                return;
              }
              if (opt === "keep_current") {
                setCategoryDraft(categoryId, paramDef.id, idx >= 0 ? "clear" : "answered", idx >= 0 ? null : ["keep_current"]);
                render();
                return;
              }
              next = next.filter(v => v !== "keep_current");
              if (idx >= 0) {
                next.splice(next.indexOf(opt), 1);
              } else {
                if (next.length >= maxSelect) {
                  statusBannerText = "Choose up to " + maxSelect + " options for " + paramDef.label + ". Remove one before adding another — existing draft retained.";
                  render();
                  return;
                }
                next.push(opt);
              }
              if (paramDef.ordered !== true && paramDef.preserveSelectionOrder !== true) next.sort();
              setCategoryDraft(categoryId, paramDef.id, next.length ? "answered" : "clear", next.length ? next : null);
              render();
            };
            let chip;
            if (type === "photo_refs" && reference) {
              chip = renderVisualChoiceCard(reference, reference.title, active, manifest, nowMs, toggleOption, paramDef.id + ":" + opt);
              chip.title = reference.textDescription;
            } else {
              const displayLabel = styleInfo ? styleInfo.label : (reference?.title || opt);
              chip = el("button", "fy-chip" + (active ? " is-active" : ""), displayLabel);
              if (reference?.textDescription) chip.title = reference.textDescription;
              else if (styleInfo?.summary) chip.title = styleInfo.summary;
              chip.type = "button";
              chip.setAttribute("aria-pressed", String(active));
              chip.addEventListener("click", toggleOption);
            }
            chips.append(chip);
          }
          if (type === "photo_refs" || type === "style_directions") wireRovingChoiceGroup(chips);
          widget.append(chips);
          if (progressiveCap && allOptions.length > progressiveCap) {
            const toggleBtn = el("button", "library-subtle uys-see-more-btn", isExpandedControl ? "Show fewer options" : "See more options");
            toggleBtn.type = "button";
            toggleBtn.setAttribute("aria-expanded", String(isExpandedControl));
            toggleBtn.addEventListener("click", () => {
              if (isExpandedControl) expandedStylePickers.delete(paramDef.id);
              else expandedStylePickers.add(paramDef.id);
              render();
            });
            widget.append(toggleBtn);
          }
          if (paramDef.ordered) {
            const ranked = el("ol", "fy-ranked-values");
            currentList.forEach((value, index) => {
              const row = el("li", null, value);
              for (const [delta, label] of [[-1, "Move up"], [1, "Move down"]]) {
                const move = el("button", "fy-state-btn", label + " " + value);
                move.type = "button";
                move.disabled = index + delta < 0 || index + delta >= currentList.length;
                move.addEventListener("click", () => {
                  const next = [...currentList];
                  [next[index], next[index + delta]] = [next[index + delta], next[index]];
                  setCategoryDraft(categoryId, paramDef.id, "answered", next);
                  render();
                });
                row.append(move);
              }
              ranked.append(row);
            });
            widget.append(ranked);
          }
        } else {
          const input = el("input", "fy-input");
          input.type = "text";
          input.placeholder = "Comma-separated values";
          input.setAttribute("aria-label", paramDef.label);
          input.value = currentList.join(", ");
          input.addEventListener("change", () => {
            const items = [...new Set(input.value.split(",").map(s => s.trim()).filter(Boolean))];
            if (items.length > maxSelect) { statusBannerText = "Too many values. Nothing was truncated or submitted."; render(); return; }
            setCategoryDraft(categoryId, paramDef.id, items.length ? "answered" : "clear", items.length ? items : null);
            render();
          });
          widget.append(input);
        }
        if (["text_tags", "exclusions"].includes(type) && paramDef.options.length) {
          const custom = el("input", "fy-input");
          custom.type = "text";
          custom.setAttribute("aria-label", paramDef.label + " custom values (comma separated)");
          custom.value = currentList.filter(value => !paramDef.options.includes(value)).join(", ");
          custom.addEventListener("change", () => {
            const next = [...new Set([...currentList.filter(value => paramDef.options.includes(value)),
              ...custom.value.split(",").map(value => value.trim()).filter(Boolean)])];
            if (next.length > maxSelect) {
              statusBannerText = "Too many values. Existing draft retained.";
              render();
              return;
            }
            setCategoryDraft(categoryId, paramDef.id, next.length ? "answered" : "clear", next.length ? next : null);
            render();
          });
          widget.append(custom);
        }
      } else if (type === "category_budgets") {
        const curMap = (rec.state === "answered" && rec.value && typeof rec.value === "object" && !Array.isArray(rec.value))
          ? { ...rec.value }
          : {};
        const budgetGrid = el("div", "fy-category-budgets-grid");
        const syncCategoryBudgetsDraft = (slotKey, inp, explicitClear = false) => {
          const nextMap = { ...curMap };
          if (explicitClear) delete nextMap[slotKey];
          else {
            const n = Number(inp.value);
            if (inp.value.trim() === "" || !Number.isFinite(n) || n <= 0) {
              statusBannerText = "Enter a positive cap or use Clear this cap. Other caps are retained.";
              render();
              return;
            }
            nextMap[slotKey] = n;
          }
          if (Object.keys(nextMap).length > 0) {
            setCategoryDraft(categoryId, paramDef.id, "answered", nextMap);
          } else {
            setCategoryDraft(categoryId, paramDef.id, "clear", null);
          }
          render();
        };
        for (const [slotKey, slotLabel] of CATEGORY_BUDGET_SLOTS) {
          const wrap = el("label", "fy-cat-budget-field");
          wrap.append(el("span", "fy-cat-budget-label", slotLabel));
          const inp = el("input", "fy-input");
          inp.type = "number";
          inp.min = String(paramDef.min ?? 1);
          inp.max = String(paramDef.max ?? 5000);
          inp.step = "any";
          inp.placeholder = "Not set";
          inp.setAttribute("aria-label", paramDef.label + " " + slotLabel);
          inp.value = curMap[slotKey] !== undefined ? String(curMap[slotKey]) : "";
          inp.addEventListener("change", () => syncCategoryBudgetsDraft(slotKey, inp));
          const clearSlot = el("button", "fy-state-btn", "Clear this cap");
          clearSlot.type = "button";
          clearSlot.setAttribute("aria-label", "Clear " + slotLabel + " cap only");
          clearSlot.addEventListener("click", () => syncCategoryBudgetsDraft(slotKey, inp, true));
          wrap.append(inp, clearSlot);
          budgetGrid.append(wrap);
        }
        widget.append(budgetGrid);
        widget.append(el("small", null, "Other retained category keys are preserved. Currency is unresolved unless explicitly recorded; this form does not convert amounts."));
      } else if (type === "budget_cap") {
        const current = rec.value && typeof rec.value === "object" ? rec.value : {};
        const amount = el("input", "fy-input");
        amount.type = "number";
        amount.min = "0";
        amount.step = "any";
        amount.value = rec.state === "answered" ? String(current.max ?? (typeof rec.value === "number" ? rec.value : "")) : "";
        amount.setAttribute("aria-label", paramDef.label + " amount");
        const currency = el("select", "fy-select");
        currency.setAttribute("aria-label", paramDef.label + " currency");
        currency.add(new Option("Choose currency", ""));
        for (const value of ["USD", "GBP", "EUR", "CAD"]) currency.add(new Option(value, value));
        currency.value = current.currency || "";
        const change = () => {
          if (!currency.value || amount.value === "" || Number(amount.value) <= 0) {
            statusBannerText = "A positive amount and explicit currency are required. Use Clear to remove the cap.";
            return;
          }
          setCategoryDraft(categoryId, paramDef.id, "answered", { max: Number(amount.value), currency: currency.value,
            basis: paramDef.id === "P085" ? "item_merchandise" : "outfit_merchandise" });
          render();
        };
        amount.addEventListener("change", change);
        currency.addEventListener("change", change);
        widget.append(amount, currency);
      } else if (type === "slider" || type === "currency_range" || type === "budget_cap" || type === "range") {
        const input = el("input", "fy-input");
        input.type = "number";
        input.min = String(paramDef.min ?? 0);
        input.max = String(paramDef.max ?? 10000);
        input.step = String(paramDef.step ?? 1);
        input.setAttribute("aria-label", paramDef.label);
        const numericVal = rec.state === "answered"
          ? (typeof rec.value === "object" && rec.value !== null ? rec.value.max : rec.value)
          : "";
        input.value = numericVal !== null && numericVal !== undefined ? String(numericVal) : "";
        input.placeholder = (paramDef.min ?? 0) + " – " + (paramDef.max ?? 1000);
        input.addEventListener("change", () => {
          const n = Number(input.value);
          if (input.value.trim() !== "" && Number.isFinite(n)) {
            setCategoryDraft(categoryId, paramDef.id, "answered", n);
          } else {
            setCategoryDraft(categoryId, paramDef.id, "clear", null);
          }
          render();
        });
        widget.append(input);
      } else if (type === "toggle") {
        const select = el("select", "fy-select");
        select.setAttribute("aria-label", paramDef.label);
        select.add(new Option("Not set", ""));
        select.add(new Option("Yes / Enabled", "true"));
        select.add(new Option("No / Disabled", "false"));
        select.value = rec.state === "answered" ? String(Boolean(rec.value)) : "";
        select.addEventListener("change", () => {
          if (select.value === "true" || select.value === "false") {
            setCategoryDraft(categoryId, paramDef.id, "answered", select.value === "true");
          } else {
            setCategoryDraft(categoryId, paramDef.id, "clear", null);
          }
          render();
        });
        widget.append(select);
      } else if (type === "size_picker") {
        const curObj = rec.state === "answered" && rec.value && typeof rec.value === "object"
          ? rec.value
          : { system: "", size: rec.state === "answered" && typeof rec.value === "string" ? rec.value : "" };
        const row = el("div", "fy-size-row");
        const sysInput = el("input", "fy-input");
        sysInput.type = "text";
        sysInput.setAttribute("aria-label", paramDef.label + " system");
        sysInput.placeholder = "System, if known";
        sysInput.value = curObj.system || "";
        const sizeInput = el("input", "fy-input");
        sizeInput.type = "text";
        sizeInput.placeholder = "Size (e.g. M, 32, 10)";
        sizeInput.setAttribute("aria-label", paramDef.label + " value");
        sizeInput.value = curObj.size || "";

        const updateSizeDraft = () => {
          const sz = sizeInput.value.trim();
          if (sz) {
            setCategoryDraft(categoryId, paramDef.id, "answered", { ...curObj, system: sysInput.value, size: sz });
          } else {
            setCategoryDraft(categoryId, paramDef.id, "clear", null);
          }
          render();
        };
        sysInput.addEventListener("change", updateSizeDraft);
        sizeInput.addEventListener("change", updateSizeDraft);
        row.append(sysInput, sizeInput);
        widget.append(row);
      } else {
        // short_text
        const input = el("input", "fy-input");
        input.type = "text";
        input.maxLength = 240;
        input.placeholder = "Enter preference note…";
        input.setAttribute("aria-label", paramDef.label);
        input.value = rec.state === "answered" && rec.value ? String(rec.value) : "";
        input.addEventListener("change", () => {
          const val = input.value.trim();
          setCategoryDraft(categoryId, paramDef.id, val ? "answered" : "clear", val || null);
          render();
        });
        widget.append(input);
      }
      card.append(widget);

      // Quick state buttons: No preference / Not applicable / Clear
      const stateActions = el("div", "fy-state-actions");
      const skipBtn = el("button", "fy-state-btn", "Skip");
      skipBtn.type = "button";
      skipBtn.addEventListener("click", () => { setCategoryDraft(categoryId, paramDef.id, "skipped", null); render(); });
      const noPrefBtn = el("button", "fy-state-btn" + (rec.state === "no_preference" ? " is-active" : ""), "No preference");
      noPrefBtn.type = "button";
      noPrefBtn.addEventListener("click", () => {
        setCategoryDraft(categoryId, paramDef.id, "no_preference", null);
        render();
      });

      const naBtn = el("button", "fy-state-btn" + (rec.state === "not_applicable" ? " is-active" : ""), "Not applicable");
      naBtn.type = "button";
      naBtn.addEventListener("click", () => {
        setCategoryDraft(categoryId, paramDef.id, "not_applicable", null);
        render();
      });

      const clearBtn = el("button", "fy-state-btn", "Clear");
      clearBtn.type = "button";
      clearBtn.addEventListener("click", () => {
        setCategoryDraft(categoryId, paramDef.id, "clear", null);
        render();
      });

      stateActions.append(skipBtn, noPrefBtn, naBtn, clearBtn);
      card.append(stateActions);
      const locked = !matches(viewScope) || unpersistedCategories.has(currentDraftScopeKey() + ":" + categoryId);
      Array.from(card.querySelectorAll("button,input,select")).forEach((control, index) => {
        control.dataset.focusKey = paramDef.id + ":" + index;
        if (locked) control.disabled = true;
      });
      return card;
    }

    function renderContradictionsBanner() {
      const contradictions = store.detectContradictions();
      if (!contradictions.length) return null;
      const box = el("section", "fy-alert-banner fy-contradiction-banner");
      box.setAttribute("role", "alert");
      box.append(
        el("strong", null, "Preference contradiction detected"),
        el("p", null, "Hard exclusions always take precedence until you choose how to resolve the overlap:")
      );
      for (const c of contradictions) {
        const row = el("div", "fy-contradiction-item");
        row.append(el("p", null, c.message));
        const btnRow = el("div", "fy-contradiction-actions");
        for (const opt of c.resolutionOptions) {
          const b = el("button", "library-subtle", opt.label);
          b.type = "button";
          b.addEventListener("click", () => {
            const scope = operation(viewScope);
            runAction(scope, captured => store.resolveContradiction(c, opt.action, captured.ownerId, captured));
          });
          btnRow.append(b);
        }
        row.append(btnRow);
        box.append(row);
      }
      return box;
    }

    function renderConflictsBanner() {
      if (!activeConflicts.length) return null;
      const box = el("section", "fy-alert-banner fy-conflict-banner");
      box.setAttribute("role", "alert");
      box.append(
        el("strong", null, "Concurrent edit conflict (409)"),
        el("p", null, "Client revision conflict. Drafts and conflicting values are retained; this is not cross-device account CAS. Canonical merge conflicts need the owner-reviewed resolution contract.")
      );
      for (const conflict of activeConflicts) {
        const row = el("div", "fy-conflict-item");
        const localDisplay = conflict.serverValue !== undefined ? formatDisplayValue(conflict.serverValue) : formatDisplayValue(conflict.local);
        const attemptedDisplay = conflict.attemptedValue !== undefined ? formatDisplayValue(conflict.attemptedValue) : formatDisplayValue(conflict.remote);
        row.append(
          el("strong", null, conflict.parameterId + " · " + (conflict.label || conflict.roundId || "Profile field")),
          el("p", null, "Client value: " + localDisplay + " | Conflicting value: " + attemptedDisplay)
        );
        const actions = el("div", "fy-contradiction-actions");
        const keepMine = el("button", "library-primary", "Review my retained draft");
        keepMine.type = "button";
        keepMine.addEventListener("click", () => {
          statusBannerText = "Draft retained. Review the category values before a new save; unresolved canonical conflicts block mutation.";
          render();
        });
        const useServer = el("button", "library-subtle", "Dismiss this notice (keep draft)");
        useServer.type = "button";
        useServer.addEventListener("click", () => {
          activeConflicts = activeConflicts.filter(c => c.parameterId !== conflict.parameterId);
          render();
        });
        actions.append(keepMine, useServer);
        row.append(actions);
        box.append(row);
      }
      return box;
    }

    function renderSyncStatusPill(profile) {
      const sync = typeof store.getSyncStatus === "function" ? store.getSyncStatus(viewScope.ownerId) : null;
      const status = sync?.status || "local_only";
      let text = "Saved on this device · account persistence unconfirmed.";
      if (status === "backend_confirmed" && sync?.casVerified === true) {
        text = "Saved to your account profile (revision " + sync.confirmedProfileVersion + ").";
      } else if (status === "held_cas_unavailable") {
        text = "Saved on this device only — account cloud save held (conditional CAS RPC unavailable).";
      } else if (status === "cloud_pending" || status === "local_pending") {
        text = "Saved on this device · syncing to your account profile…";
      } else if (status === "cloud_failed") {
        text = "Saved on this device only — account sync failed" + (sync?.lastError ? " (" + sync.lastError + ")" : "") + ". Account save not confirmed.";
      } else if (status === "conflict_blocked" || profile?.mergeConflicts?.length) {
        text = "Account sync paused due to a newer cloud revision, profile version, or clock conflict.";
      }
      const pill = el("p", "uys-sync-pill is-" + status, text);
      pill.dataset.syncStatus = status;
      pill.setAttribute("role", "status");
      return pill;
    }

    function renderLegacyCapReviewBanner(profile) {
      const reviews = typeof store.detectLegacyCapReviews === "function"
        ? store.detectLegacyCapReviews(viewScope.ownerId)
        : (typeof profileClient.detectLegacyCapReviews === "function" ? profileClient.detectLegacyCapReviews(profile) : []);
      if (!reviews.length) return null;
      const box = el("section", "fy-alert-banner fy-legacy-cap-banner");
      box.setAttribute("role", "alert");
      box.append(el("strong", null, "Saved style selections need review"));
      for (const rev of reviews) {
        box.append(el("p", null, rev.message + " Retained: " + rev.retainedValues.map(v => describeStyleEntry(v).label).join(", ")));
      }
      return box;
    }

    function renderStyleDirectionsPanel(profile) {
      const panel = el("section", "fy-style-breadth-panel");
      panel.setAttribute("aria-label", "Style directions and exploration");
      const allDirections = defs.STYLE_DIRECTIONS_LIST || [];
      const initialCount = defs.STYLE_PREFERENCE_CAPS?.progressiveInitialCount || 6;
      const estCap = defs.STYLE_PREFERENCE_CAPS?.profileEstablished || 8;
      const expCap = defs.STYLE_PREFERENCE_CAPS?.exploration || 4;

      const submitStyleParam = (paramId, nextValues) => {
        const opScope = operation(viewScope);
        runAction(opScope, captured => store.mutatePreferences({
          ...captured,
          idempotencyKey: captured.operationId,
          expectedProfileVersion: profile.profileVersion,
          updates: [{
            parameterId: paramId,
            state: nextValues && nextValues.length ? "answered" : "clear",
            value: nextValues && nextValues.length ? nextValues : null,
            provenance: "explicit"
          }],
          sourceReason: "style_breadth_panel"
        }));
      };

      const renderBlock = ({ paramId, heading, subtext, capLimit, pickerKey, allowKeepCurrent }) => {
        const block = el("div", "fy-style-block");
        block.dataset.parameterId = paramId;
        const rec = profile.preferences?.[paramId];
        const current = rec?.state === "answered" && Array.isArray(rec.value) ? [...rec.value] : [];
        block.append(el("strong", null, heading), el("p", "fy-control-desc", subtext));

        const pillsWrap = el("div", "fy-selected-pills");
        if (!current.length) {
          pillsWrap.append(el("small", "fy-control-desc", "None selected yet."));
        } else {
          current.forEach((id, idx) => {
            const info = describeStyleEntry(id);
            const pill = el("button", "fy-chip is-active fy-selected-pill-item", "#" + (idx + 1) + " · " + info.label + (info.badge ? " [" + info.badge + "]" : "") + " ×");
            pill.type = "button";
            pill.setAttribute("aria-label", "Remove " + info.label);
            pill.dataset.focusKey = "fy:" + paramId + ":remove:" + id;
            pill.addEventListener("click", () => {
              const next = current.filter(v => v !== id);
              submitStyleParam(paramId, next);
            });
            pillsWrap.append(pill);
          });
        }
        if (current.length > 0) {
          const resetBtn = el("button", "fy-state-btn", paramId === "P007" ? "Reset established styles" : "Reset exploration");
          resetBtn.type = "button";
          resetBtn.dataset.focusKey = "fy:" + paramId + ":reset";
          resetBtn.addEventListener("click", () => submitStyleParam(paramId, []));
          pillsWrap.append(resetBtn);
        }
        block.append(pillsWrap);

        if (allowKeepCurrent) {
          const keepActive = current.includes("keep_current");
          const keepBtn = el("button", "fy-chip" + (keepActive ? " is-active" : ""), "Keep close to my current style");
          keepBtn.type = "button";
          keepBtn.setAttribute("aria-pressed", String(keepActive));
          keepBtn.dataset.focusKey = "fy:P014:keep_current";
          keepBtn.addEventListener("click", () => submitStyleParam(paramId, keepActive ? [] : ["keep_current"]));
          block.append(keepBtn);
        }

        const isExpanded = expandedStylePickers.has(pickerKey);
        const visible = isExpanded ? allDirections : allDirections.slice(0, initialCount);
        const grid = el("div", "uys-style-grid");
        grid.setAttribute("role", "group");
        grid.setAttribute("aria-label", heading);
        for (const dir of visible) {
          const activeIdx = current.indexOf(dir.id);
          const active = activeIdx >= 0;
          const cardBtn = el("button", "uys-style-card" + (active ? " is-selected" : ""));
          cardBtn.type = "button";
          cardBtn.setAttribute("aria-pressed", String(active));
          cardBtn.dataset.styleId = dir.id;
          cardBtn.dataset.focusKey = "fy:" + paramId + ":pick:" + dir.id;
          cardBtn.append(
            el("span", "uys-selected-pill", active ? "Selected · #" + (activeIdx + 1) : "Select style"),
            el("strong", "uys-style-title", dir.label),
            el("small", "uys-style-plain", dir.plainLabel),
            el("p", "uys-style-summary", dir.summary)
          );
          cardBtn.addEventListener("click", () => {
            if (active) {
              submitStyleParam(paramId, current.filter(v => v !== dir.id));
            } else {
              const cleaned = allowKeepCurrent ? current.filter(v => v !== "keep_current") : [...current];
              cleaned.push(dir.id);
              submitStyleParam(paramId, cleaned);
            }
          });
          grid.append(cardBtn);
        }
        wireRovingChoiceGroup(grid);
        block.append(grid);

        if (allDirections.length > initialCount) {
          const seeMoreBtn = el("button", "library-subtle uys-see-more-btn", isExpanded ? "Show fewer style directions" : "See " + (allDirections.length - initialCount) + " more style directions");
          seeMoreBtn.type = "button";
          seeMoreBtn.setAttribute("aria-expanded", String(isExpanded));
          seeMoreBtn.dataset.focusKey = "fy:" + pickerKey + ":see-more";
          seeMoreBtn.addEventListener("click", () => {
            if (isExpanded) expandedStylePickers.delete(pickerKey);
            else expandedStylePickers.add(pickerKey);
            render();
          });
          block.append(seeMoreBtn);
        }
        return block;
      };

      const lookOptions = defs.LOOK_EXPRESSIONS_LIST || [];
      const submitLookExpression = payload => {
        const opScope = operation(viewScope);
        const invokeFn = typeof store.setLookExpression === "function"
          ? captured => store.setLookExpression({
              ...captured,
              idempotencyKey: captured.operationId,
              expectedProfileVersion: profile.profileVersion,
              lookExpression: payload,
              sourceReason: "look_expression_panel"
            })
          : captured => store.mutatePreferences({
              ...captured,
              idempotencyKey: captured.operationId,
              expectedProfileVersion: profile.profileVersion,
              updates: [],
              lookExpression: payload,
              sourceReason: "look_expression_panel"
            });
        runAction(opScope, invokeFn);
      };

      const renderLookExpressionBlock = () => {
        const block = el("div", "fy-look-expression-block");
        block.dataset.parameterId = "lookExpression";
        const lookRec = profile.lookExpression || { state: "unknown", value: null };
        const currentLooks = lookRec.state === "answered" && Array.isArray(lookRec.value) ? [...lookRec.value] : [];
        const isNoPref = lookRec.state === "no_preference";
        block.append(
          el("strong", null, "Look Expression (Separate from Collection Scope P004 · up to " + (defs.LOOK_EXPRESSION_MAX_SELECT || 4) + ")"),
          el("p", "fy-control-desc", "Choose masculine, feminine, in-between, or mixed look expressions independently of which catalog collections (P004) you browse.")
        );
        const lookGrid = el("div", "fy-look-expression-grid");
        lookGrid.setAttribute("role", "group");
        lookGrid.setAttribute("aria-label", "Look expression choices");
        for (const opt of lookOptions) {
          const active = currentLooks.includes(opt.id);
          const chip = el("button", "fy-chip" + (active ? " is-active" : ""), opt.label);
          chip.type = "button";
          chip.setAttribute("aria-pressed", String(active));
          chip.dataset.lookId = opt.id;
          chip.dataset.focusKey = "fy:lookExpression:" + opt.id;
          chip.addEventListener("click", () => {
            if (active) {
              const next = currentLooks.filter(v => v !== opt.id);
              submitLookExpression(next.length ? { state: "answered", value: next, provenance: "explicit" } : { action: "clear", provenance: "explicit" });
            } else {
              const next = [...currentLooks, opt.id].slice(0, defs.LOOK_EXPRESSION_MAX_SELECT || 4);
              submitLookExpression({ state: "answered", value: next, provenance: "explicit" });
            }
          });
          lookGrid.append(chip);
        }
        const noPrefChip = el("button", "fy-chip" + (isNoPref ? " is-active" : ""), "No preference");
        noPrefChip.type = "button";
        noPrefChip.setAttribute("aria-pressed", String(isNoPref));
        noPrefChip.dataset.focusKey = "fy:lookExpression:no_preference";
        noPrefChip.addEventListener("click", () => {
          submitLookExpression(isNoPref ? { action: "clear", provenance: "explicit" } : { state: "no_preference", provenance: "explicit" });
        });
        lookGrid.append(noPrefChip);
        if (currentLooks.length || isNoPref) {
          const clearLookBtn = el("button", "fy-state-btn", "Clear look expression");
          clearLookBtn.type = "button";
          clearLookBtn.dataset.focusKey = "fy:lookExpression:clear";
          clearLookBtn.addEventListener("click", () => submitLookExpression({ action: "clear", provenance: "explicit" }));
          lookGrid.append(clearLookBtn);
        }
        block.append(lookGrid);
        return block;
      };

      panel.append(
        renderLookExpressionBlock(),
        renderBlock({
          paramId: "P007",
          heading: "Established Style Directions (P007 · up to " + estCap + ")",
          subtext: "Multiple styles coexist in your selection order. Dislikes and exploration stay separate.",
          capLimit: estCap,
          pickerKey: "established",
          allowKeepCurrent: false
        }),
        renderBlock({
          paramId: "P014",
          heading: "Exploration Directions (P014 · up to " + expCap + ")",
          subtext: "Lightweight directions to explore next — ranked strictly below your explicit preferences.",
          capLimit: expCap,
          pickerKey: "exploration",
          allowKeepCurrent: true
        })
      );
      return panel;
    }

    function renderThisVsThatPanel(profile) {
      const panel = el("section", "fy-tvt-panel");
      panel.setAttribute("aria-label", "This vs That visual preferences");
      const header = el("div", "fy-suggestions-header");
      const headCopy = el("div", null);
      headCopy.append(
        el("strong", null, "This vs That Visual Choices (Q4 · Q6 · Q9)"),
        el("p", null, "Pick a visual look per round, both, neither, skip, or clear. Explicit Studio session inputs and hard constraints always override visual preferences. External AI image processing stays off.")
      );
      header.append(headCopy, renderSyncStatusPill(profile));
      panel.append(header);

      const manifest = resolveManifest();
      const nowMs = nowFn();
      const roundsGrid = el("div", "fy-tvt-rounds");

      for (const prompt of defs.ONBOARDING_PROMPTS.filter(p => p.roundId)) {
        const roundId = prompt.roundId;
        const roundRec = profile.thisOrThatRounds?.[roundId];
        const cardWrap = el("article", "fy-tvt-round-card");
        cardWrap.dataset.roundId = roundId;
        cardWrap.append(
          el("strong", null, prompt.id + " · " + prompt.title),
          el("small", "fy-control-desc", "Current: " + formatRoundStateLabel(prompt, roundRec))
        );

        const group = el("div", "uys-photo-grid fy-tvt-grid");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", prompt.title);

        const submitChoice = nextChoice => {
          if (typeof store.setThisOrThatRound !== "function") return;
          const opScope = operation(viewScope);
          runAction(opScope, captured => store.setThisOrThatRound({
            ...captured,
            idempotencyKey: captured.operationId,
            expectedProfileVersion: profile.profileVersion,
            roundId,
            choice: nextChoice,
            provenance: "explicit"
          }));
        };

        for (const [choiceKey, option] of [["A", prompt.optionA], ["B", prompt.optionB]]) {
          if (!option?.card) continue;
          const active = roundRec?.state === "answered" && roundRec.choice === choiceKey;
          group.append(renderVisualChoiceCard(option.card, option.label, active, manifest, nowMs, () => submitChoice(choiceKey), "fy:" + roundId + ":" + choiceKey));
        }

        const extraRow = el("div", "uys-round-controls");
        for (const [choiceKey, label] of [["both", "Both work"], ["neither", "Neither"], ["skip", "Skip"], ["clear", "Clear"]]) {
          const active = choiceKey === "skip"
            ? roundRec?.state === "skipped"
            : choiceKey === "clear"
              ? roundRec?.state === "cleared"
              : (roundRec?.state === "answered" && roundRec.choice === choiceKey);
          const btn = el("button", "fy-state-btn" + (active ? " is-active" : ""), label);
          btn.type = "button";
          btn.setAttribute("aria-pressed", String(Boolean(active)));
          btn.dataset.focusKey = "fy:" + roundId + ":" + choiceKey;
          btn.addEventListener("click", () => submitChoice(choiceKey));
          extraRow.append(btn);
        }
        group.append(extraRow);
        wireRovingChoiceGroup(group);
        cardWrap.append(group);
        if (roundRec?.versionQuarantined === true && typeof store.resolveQuarantinedRound === "function") {
          const qBanner = el("div", "fy-alert-banner fy-round-quarantine-banner");
          qBanner.setAttribute("role", "alert");
          qBanner.append(
            el("strong", null, "Quarantined round version — edits & sync paused until reviewed"),
            el("p", null, "Saved version (" + String(roundRec.rawSemanticsVersion ?? roundRec.semanticsVersion ?? "ambiguous") + ") is not recognized by this client. Original data is preserved for recovery; confirm clearing to unlock saves.")
          );
          const resolveBtn = el("button", "library-subtle", "Archive original & clear quarantined round");
          resolveBtn.type = "button";
          resolveBtn.dataset.focusKey = "fy:" + roundId + ":resolve-quarantine-clear";
          resolveBtn.addEventListener("click", () => {
            const opScope = operation(viewScope);
            runAction(opScope, captured => store.resolveQuarantinedRound({
              ...captured,
              idempotencyKey: captured.operationId,
              expectedProfileVersion: profile.profileVersion,
              roundId,
              resolution: "clear",
              userConfirmed: true
            }));
          });
          qBanner.append(resolveBtn);
          cardWrap.append(qBanner);
        }
        roundsGrid.append(cardWrap);
      }
      const unknownQuarantined = (typeof store.getQuarantinedRounds === "function" ? store.getQuarantinedRounds(viewScope.ownerId) : [])
        .filter(q => q && q.knownRoundId === false);
      for (const q of unknownQuarantined) {
        const uCard = el("article", "fy-tvt-round-card is-unknown-round");
        uCard.dataset.roundId = q.roundId;
        uCard.append(
          el("strong", null, "Unrecognized round (" + q.roundId + ")"),
          el("small", "fy-control-desc", "Quarantined future round · edits & sync paused until reviewed")
        );
        const qBanner = el("div", "fy-alert-banner fy-round-quarantine-banner");
        qBanner.setAttribute("role", "alert");
        qBanner.append(
          el("strong", null, "Quarantined unknown round — edits & sync paused until reviewed"),
          el("p", null, "Saved round \"" + q.roundId + "\" is unrecognized by this client. Exact original data is preserved for recovery; confirm clearing to archive and unlock saves.")
        );
        if (typeof store.resolveQuarantinedRound === "function") {
          const resolveBtn = el("button", "library-subtle", "Archive original & clear unknown round");
          resolveBtn.type = "button";
          resolveBtn.dataset.focusKey = "fy:" + q.roundId + ":resolve-quarantine-clear";
          resolveBtn.addEventListener("click", () => {
            const opScope = operation(viewScope);
            runAction(opScope, captured => store.resolveQuarantinedRound({
              ...captured,
              idempotencyKey: captured.operationId,
              expectedProfileVersion: profile.profileVersion,
              roundId: q.roundId,
              resolution: "clear",
              userConfirmed: true
            }));
          });
          qBanner.append(resolveBtn);
        }
        uCard.append(qBanner);
        roundsGrid.append(uCard);
      }
      panel.append(roundsGrid);

      if (typeof store.resetThisOrThatRounds === "function") {
        const resetBtn = el("button", "library-subtle", "Reset all This vs That choices");
        resetBtn.type = "button";
        resetBtn.dataset.focusKey = "fy:reset-all-rounds";
        resetBtn.addEventListener("click", () => {
          const opScope = operation(viewScope);
          runAction(opScope, captured => store.resetThisOrThatRounds({
            ...captured,
            idempotencyKey: captured.operationId,
            expectedProfileVersion: profile.profileVersion
          }));
        });
        panel.append(resetBtn);
      }
      return panel;
    }

    function renderSuggestionsPanel(profile) {
      const proposed = (profile.suggestions || []).filter(s => s.status === "proposed");
      const panel = el("section", "fy-suggestions-panel");
      const header = el("div", "fy-suggestions-header");
      header.append(
        el("div", null, "What we’ve picked up (" + proposed.length + " pending review)"),
        el("small", null, "Inferred signals never overwrite your explicit choices without your permission.")
      );

      const modeWrap = el("label", "fy-inference-mode");
      modeWrap.append(el("span", null, "Suggestion mode: "));
      const modeSelect = el("select", "fy-select-inline");
      modeSelect.add(new Option("Review first (Recommended)", "review_first"));
      modeSelect.add(new Option("Use labeled suggestions from This vs That (P119)", "use_labeled_suggestions"));
      modeSelect.add(new Option("Apply high-confidence suggestions to non-protected fields", "auto_apply_high_confidence"));
      modeSelect.add(new Option("Turn off style suggestions", "off"));
      modeSelect.value = profile.inferenceMode || "review_first";
      modeSelect.addEventListener("change", () => {
        const scope = operation(viewScope);
        const mode = modeSelect.value;
        runAction(scope, captured => store.mutatePreferences({
            ...captured,
            idempotencyKey: captured.operationId,
            expectedProfileVersion: profile.profileVersion,
            updates: [],
            inferenceMode: mode
          }));
      });
      modeWrap.append(modeSelect);
      header.append(modeWrap);
      panel.append(header);

      if (proposed.length > 0) {
        const list = el("div", "fy-suggestions-list");
        for (const sug of proposed) {
          const def = defs.PREFERENCE_BY_ID[sug.parameterId];
          const item = el("div", "fy-suggestion-card");
          item.append(
            el("strong", null, (def?.label || sug.parameterId) + ": " + String(sug.proposedValue)),
            el("small", null, sug.reason || "Observed from recent styling activity")
          );
          const btns = el("div", "fy-suggestion-actions");
          const acceptBtn = el("button", "library-primary", "Accept");
          acceptBtn.type = "button";
          acceptBtn.addEventListener("click", () => {
            const scope = operation(viewScope);
            runAction(scope, captured => store.reviewSuggestion(sug.id, "accept", captured.ownerId, captured));
          });
          const dismissBtn = el("button", "library-subtle", "Dismiss");
          dismissBtn.type = "button";
          dismissBtn.addEventListener("click", () => {
            const scope = operation(viewScope);
            runAction(scope, captured => store.reviewSuggestion(sug.id, "dismiss", captured.ownerId, captured));
          });
          btns.append(acceptBtn, dismissBtn);
          item.append(btns);
          list.append(item);
        }
        panel.append(list);
      }
      return panel;
    }

    function matchesSearchAndFilter(paramDef, rec) {
      if (activeFilter === "answered" && rec.state !== "answered") return false;
      if (activeFilter === "unanswered" && rec.state !== "unknown") return false;
      if (["V", "R", "C", "U"].includes(activeFilter) && paramDef.capability !== activeFilter) return false;
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      return (
        paramDef.id.toLowerCase().includes(q) ||
        paramDef.label.toLowerCase().includes(q) ||
        paramDef.key.toLowerCase().includes(q) ||
        (paramDef.options || []).some(o => String(o).toLowerCase().includes(q))
      );
    }

    function render() {
      const focused = typeof document !== "undefined" && container.contains(document.activeElement) ? document.activeElement?.dataset?.focusKey : null;
      const profile = store.getProfile();
      container.replaceChildren();
      if (!currentView(viewScope) || !profile || profile.ownerId !== viewScope.ownerId) {
        container.append(el("p", "fy-status-banner", "Sign in through the account controls to edit Feel You. Earlier drafts remain isolated; nothing is submitted during an account transition."));
        return;
      }

      const allParams = defs.PREFERENCE_REGISTRY;
      const answeredCount = allParams.filter(p => profile.preferences[p.id]?.state === "answered").length;
      const unansweredCount = allParams.filter(p => (profile.preferences[p.id]?.state || "unknown") === "unknown").length;
      const proposedCount = (profile.suggestions || []).filter(s => s.status === "proposed").length;

      const rootWrap = el("div", "fy-hub");
      const renderedScope = { ...viewScope };
      for (const eventName of ["click", "input", "change"]) rootWrap.addEventListener(eventName, event => {
        if (!currentView(renderedScope)) { event.preventDefault(); event.stopImmediatePropagation(); }
      }, true);

      function renderPersonalityQuizDrawer() {
        const panel = el("section", "fy-personality-quiz-panel");
        panel.id = "fy-personality-quiz-panel";
        panel.setAttribute("aria-label", "Optional 20-question style personality test");
        const activeQuizApi = resolveQuizApi();
        if (!activeQuizApi || typeof activeQuizApi.getQuestions !== "function") {
          panel.append(
            el("strong", null, "Style Personality Test (Optional · Return Anytime)"),
            el("p", "fy-control-desc", "Optional 20-question personality quiz is separate from Unlock Your Style (<=15 steps) and This vs That visual rounds. Load account-experience quiz controls to edit.")
          );
          return panel;
        }
        const ownerId = profile.ownerId;
        const synced = syncFeelYouQuizState(ownerId, activeQuizApi, { forceDiscardDirty: false });
        const { state: quizState, inspected, saved } = synced;
        const draft = quizState.answers;
        const questionsList = activeQuizApi.getQuestions();
        const answeredCount = Object.values(draft).filter(Boolean).length;
        const lastErr = lastQuizErrorByOwner.get(ownerId) || null;
        const activeConflict = quizState.conflict || null;
        const versionQuarantined = Boolean(inspected?.versionQuarantined);
        const statusSummary = versionQuarantined
          ? "Unsupported stored version (" + String(inspected.observedVersion) + ")"
          : activeConflict
            ? answeredCount + "/" + questionsList.length + " conflict (device rev " + activeConflict.currentRevision + ")"
            : (inspected?.retainedDraft || lastErr)
              ? answeredCount + "/" + questionsList.length + " retained in tab memory (unsaved to device)"
              : saved?.status === "completed"
                ? "Completed · " + questionsList.length + "/" + questionsList.length
                : saved?.status === "skipped"
                  ? "Skipped for later · " + answeredCount + "/" + questionsList.length
                  : answeredCount > 0
                    ? "In progress · " + answeredCount + "/" + questionsList.length
                    : "Not started · 0/" + questionsList.length;

        panel.append(
          el("strong", null, "Style Personality Test (Optional · " + statusSummary + ")"),
          el("p", "fy-control-desc", "Separate from Unlock Your Style (<=15 steps) and This vs That photo choices. Skip any questions or pause and return anytime without changing your profile picks.")
        );
        if (versionQuarantined) {
          const qWarn = el("p", "fy-status-banner fy-status-warning", "Stored Style Personality Test uses an unsupported version (" + String(inspected.observedVersion) + "). Existing storage was left untouched.");
          qWarn.setAttribute("role", "status");
          panel.append(qWarn);
        } else if (activeConflict) {
          const cfWarn = el("p", "fy-status-banner fy-status-warning", "Newer quiz answers were saved in this browser (revision " + activeConflict.currentRevision + "). Your edits remain in this tab — load the latest saved answers or overwrite with your draft.");
          cfWarn.setAttribute("role", "status");
          panel.append(cfWarn);
        } else if (inspected?.error === "STORAGE_READ_FAILED") {
          const rfWarn = el("p", "fy-status-banner fy-status-warning", "Device storage could not be read to verify saved quiz answers. Edits remain in tab memory only until storage access recovers.");
          rfWarn.setAttribute("role", "status");
          panel.append(rfWarn);
        } else if (inspected?.corrupted) {
          const cWarn = el("p", "fy-status-banner fy-status-warning", "Previously stored quiz data on this device was unreadable. Save fresh answers to repair local storage.");
          cWarn.setAttribute("role", "status");
          panel.append(cWarn);
        }
        if (!activeConflict && lastErr) {
          const errBanner = el("p", "fy-status-banner fy-status-warning", lastErr.message || "Could not write quiz to device storage; answers are preserved in this tab.");
          errBanner.setAttribute("role", "status");
          panel.append(errBanner);
        }

        const commitQuiz = (actionName, { expectedRevOverride } = {}) => {
          const expectedRev = expectedRevOverride !== undefined ? expectedRevOverride : quizState.baseRevision;
          internalQuizWriteDepth += 1;
          let res;
          try {
            res = activeQuizApi.saveQuiz?.(ownerId, draft, {
              action: actionName,
              storage: quizStorage,
              nowIso: () => new Date(nowFn()).toISOString(),
              expectedRevision: expectedRev,
              sourceSurface: "feel-you"
            });
          } finally {
            internalQuizWriteDepth -= 1;
          }
          if (res?.conflict) {
            quizState.dirty = true;
            quizState.conflict = {
              expectedRevision: res.expectedRevision,
              currentRevision: res.currentRevision,
              currentRecord: res.currentRecord ? JSON.parse(JSON.stringify(res.currentRecord)) : null
            };
            lastQuizErrorByOwner.set(ownerId, { ...res, failedAction: actionName });
            statusBannerText = res.message || "Newer quiz answers exist on this device. Load the latest saved answers or overwrite with your draft.";
            lastSaveNonDurable = true;
            render();
            return;
          }
          if (!res?.ok || !res.storagePersisted) {
            lastQuizErrorByOwner.set(ownerId, { ...(res || { ok: false, error: "STORAGE_FAILED", retryable: true }), failedAction: actionName });
            statusBannerText = res?.message || "Style personality test could not be saved to device storage; answers remain preserved in this tab.";
            lastSaveNonDurable = true;
            render();
            return;
          }
          quizState.answers = { ...res.record.answers };
          quizState.baseRevision = res.record.revision;
          quizState.dirty = false;
          quizState.conflict = null;
          lastQuizErrorByOwner.delete(ownerId);
          const rec = res.record;
          if (actionName === "skip") {
            openPersonalityQuizDrawer = false;
            statusBannerText = "Style personality test skipped for now (" + rec.answeredCount + "/" + questionsList.length + " saved on this device). Return anytime without losing progress.";
            lastSaveNonDurable = false;
          } else if (rec.status === "completed") {
            statusBannerText = "Style personality test completed (" + questionsList.length + "/" + questionsList.length + ") and saved on this device (not account-cloud synced). Separate from This vs That choices.";
            lastSaveNonDurable = true;
          } else {
            statusBannerText = "Style personality test progress saved on this device (" + rec.answeredCount + "/" + questionsList.length + "). Return anytime to finish.";
            lastSaveNonDurable = true;
          }
          render();
        };

        const listWrap = el("div", "fy-quiz-questions");
        for (const q of questionsList) {
          const fieldWrap = el("label", "fy-quiz-question");
          fieldWrap.append(el("strong", null, (q.index + 1) + ". " + q.prompt));
          const select = el("select", "fy-select");
          select.dataset.focusKey = "fy:quiz:q:" + q.index;
          select.disabled = versionQuarantined;
          select.add(new Option("Skip this question", ""));
          for (const opt of q.options) select.add(new Option(opt, opt));
          select.value = draft[String(q.index)] || "";
          select.addEventListener("change", () => {
            if (select.value) draft[String(q.index)] = select.value;
            else delete draft[String(q.index)];
            quizState.dirty = true;
            internalQuizWriteDepth += 1;
            let autoRes;
            try {
              autoRes = activeQuizApi.saveQuiz?.(ownerId, draft, {
                action: "autosave",
                storage: quizStorage,
                nowIso: () => new Date(nowFn()).toISOString(),
                expectedRevision: quizState.baseRevision,
                sourceSurface: "feel-you"
              });
            } finally {
              internalQuizWriteDepth -= 1;
            }
            if (autoRes?.conflict) {
              quizState.conflict = {
                expectedRevision: autoRes.expectedRevision,
                currentRevision: autoRes.currentRevision,
                currentRecord: autoRes.currentRecord ? JSON.parse(JSON.stringify(autoRes.currentRecord)) : null
              };
              lastQuizErrorByOwner.set(ownerId, { ...autoRes, failedAction: "save" });
              statusBannerText = autoRes.message || "Newer quiz answers exist on this device.";
              lastSaveNonDurable = true;
              render();
            } else if (!autoRes?.ok || !autoRes.storagePersisted) {
              lastQuizErrorByOwner.set(ownerId, { ...(autoRes || { ok: false, error: "STORAGE_FAILED", retryable: true }), failedAction: "save" });
              statusBannerText = autoRes?.message || "Could not write quiz progress to device storage; answers remain in this tab.";
              lastSaveNonDurable = true;
              render();
            } else {
              quizState.answers = { ...autoRes.record.answers };
              quizState.baseRevision = autoRes.record.revision;
              quizState.dirty = false;
              quizState.conflict = null;
              if (lastQuizErrorByOwner.has(ownerId)) {
                lastQuizErrorByOwner.delete(ownerId);
                render();
              }
            }
          });
          fieldWrap.append(select);
          listWrap.append(fieldWrap);
        }
        panel.append(listWrap);
        const actions = el("div", "fy-quiz-actions");
        const saveQuizBtn = el("button", "library-primary", "Save personality test answers");
        saveQuizBtn.type = "button";
        saveQuizBtn.dataset.focusKey = "fy:quiz:save";
        saveQuizBtn.disabled = versionQuarantined || Boolean(activeConflict);
        saveQuizBtn.addEventListener("click", () => commitQuiz("save"));
        const skipQuizBtn = el("button", "library-subtle", "Skip for now — return later");
        skipQuizBtn.type = "button";
        skipQuizBtn.dataset.focusKey = "fy:quiz:skip";
        skipQuizBtn.disabled = versionQuarantined || Boolean(activeConflict);
        skipQuizBtn.addEventListener("click", () => commitQuiz("skip"));
        actions.append(saveQuizBtn, skipQuizBtn);
        if (activeConflict) {
          const reloadLatestBtn = el("button", "library-primary", "Load latest saved answers");
          reloadLatestBtn.type = "button";
          reloadLatestBtn.dataset.focusKey = "fy:quiz:reload-latest";
          reloadLatestBtn.addEventListener("click", () => {
            syncFeelYouQuizState(ownerId, activeQuizApi, { forceDiscardDirty: true });
            statusBannerText = "Loaded latest saved style personality test answers.";
            lastSaveNonDurable = false;
            render();
          });
          const overwriteConflictBtn = el("button", "library-subtle", "Overwrite with my current draft");
          overwriteConflictBtn.type = "button";
          overwriteConflictBtn.dataset.focusKey = "fy:quiz:overwrite-conflict";
          overwriteConflictBtn.addEventListener("click", () => commitQuiz(lastErr?.failedAction || "save", { expectedRevOverride: activeConflict.currentRevision }));
          actions.append(reloadLatestBtn, overwriteConflictBtn);
        }
        if (!activeConflict && lastErr && lastErr.retryable !== false) {
          const retryQuizBtn = el("button", "library-primary", "Retry saving answers");
          retryQuizBtn.type = "button";
          retryQuizBtn.dataset.focusKey = "fy:quiz:retry";
          retryQuizBtn.addEventListener("click", () => commitQuiz(lastErr.failedAction || "save"));
          actions.append(retryQuizBtn);
        }
        if (activeConflict || lastErr) {
          const closeMemBtn = el("button", "library-subtle", "Hide panel (keep in tab memory only)");
          closeMemBtn.type = "button";
          closeMemBtn.dataset.focusKey = "fy:quiz:close-memory-only";
          closeMemBtn.addEventListener("click", () => {
            openPersonalityQuizDrawer = false;
            statusBannerText = "Quiz answers remain in tab memory only for this session; device storage write has not succeeded.";
            lastSaveNonDurable = true;
            render();
          });
          actions.append(closeMemBtn);
        }
        panel.append(actions);
        return panel;
      }

      // Header & Unlock Your Style Launcher
      const topCard = el("div", "fy-hero-bar");
      const heroCopy = el("div", "fy-hero-copy");
      heroCopy.append(
        el("span", "micro-title", "ME → FEEL YOU · 120 PERSONAL STYLE CONTROLS"),
        el("h3", "fy-hero-title", "Feel You — Your Complete Style Profile"),
        el("p", "fy-hero-sub", "120 optional controls across 12 categories. Catalog and styling effects depend on supported paths and verified product evidence. Local recording does not confirm account persistence.")
      );
      const heroActions = el("div", "fy-hero-actions");
      const launchUysBtn = el("button", "library-primary fy-uys-launch-btn", openOnboardingDrawer ? "Hide Unlock Your Style" : "Unlock Your Style (Quick <=15 Steps) ↗");
      launchUysBtn.type = "button";
      launchUysBtn.addEventListener("click", () => {
        openOnboardingDrawer = !openOnboardingDrawer;
        render();
      });
      const launchQuizBtn = el("button", "library-subtle fy-quiz-launch-btn", openPersonalityQuizDrawer ? "Hide Style Personality Test" : "Style Personality Test (Optional · Return Anytime)");
      launchQuizBtn.type = "button";
      launchQuizBtn.setAttribute("aria-controls", "fy-personality-quiz-panel");
      launchQuizBtn.setAttribute("aria-expanded", String(openPersonalityQuizDrawer));
      launchQuizBtn.dataset.focusKey = "fy:launch-personality-quiz";
      launchQuizBtn.addEventListener("click", () => {
        openPersonalityQuizDrawer = !openPersonalityQuizDrawer;
        render();
      });
      heroActions.append(launchUysBtn, launchQuizBtn);
      topCard.append(heroCopy, heroActions);
      rootWrap.append(topCard);
      if (!viewScope.ownerId) rootWrap.append(el("p", "fy-status-banner", "Browse all 120 optional settings. Sign in through the account controls to edit; no draft is automatically submitted after sign-in."));

      // Optional embedded Unlock Your Style container
      if (openOnboardingDrawer && uysModule?.mountUnlockYourStyle) {
        rootWrap.append(onboardingNode);
        if (!onboardingController) onboardingController = uysModule.mountUnlockYourStyle(onboardingNode, {
          store,
          photoAssetManifest: options.photoAssetManifest,
          now: options.now,
          onClose: () => {
            openOnboardingDrawer = false;
            render();
          },
          onComplete: () => {
            openOnboardingDrawer = false;
            render();
          },
          onOpenFeelYou: () => {
            openOnboardingDrawer = false;
            render();
          }
        });
      }

      if (openPersonalityQuizDrawer) {
        rootWrap.append(renderPersonalityQuizDrawer());
      }

      // Three Summary Cards: Your answers | Explore more | What we've picked up
      const summaryGrid = el("div", "fy-summary-grid");
      const cardAnswers = el("button", "fy-summary-card" + (activeFilter === "answered" ? " is-active" : ""));
      cardAnswers.type = "button";
      cardAnswers.append(
        el("span", "micro-title", "YOUR ANSWERS"),
        el("strong", "fy-summary-metric", answeredCount + " / 120"),
        el("small", null, "Answered in this client profile; supported effects vary")
      );
      cardAnswers.addEventListener("click", () => {
        activeFilter = activeFilter === "answered" ? "all" : "answered";
        render();
      });

      const cardExplore = el("button", "fy-summary-card" + (activeFilter === "unanswered" ? " is-active" : ""));
      cardExplore.type = "button";
      cardExplore.append(
        el("span", "micro-title", "EXPLORE MORE"),
        el("strong", "fy-summary-metric", unansweredCount + " open"),
        el("small", null, "Optional controls ready whenever you want to fine-tune")
      );
      cardExplore.addEventListener("click", () => {
        activeFilter = activeFilter === "unanswered" ? "all" : "unanswered";
        render();
      });

      const cardPickedUp = el("div", "fy-summary-card");
      cardPickedUp.append(
        el("span", "micro-title", "WHAT WE’VE PICKED UP"),
        el("strong", "fy-summary-metric", proposedCount + " suggestion" + (proposedCount === 1 ? "" : "s")),
        el("small", null, "Mode: " + (profile.inferenceMode || "review_first").replace(/_/g, " "))
      );
      summaryGrid.append(cardAnswers, cardExplore, cardPickedUp);
      rootWrap.append(summaryGrid);

      // Status, Contradiction, and CAS Conflict banners
      if (statusBannerText) {
        const statusEl = el("p", "fy-status-banner" + (lastSaveNonDurable ? " fy-status-warning" : ""), statusBannerText);
        statusEl.setAttribute("role", "status");
        rootWrap.append(statusEl);
      }
      for (const action of pendingActions.values()) {
        if (!matches(action.scope)) continue;
        const retry = el("button", "library-subtle", "Retry unconfirmed local action");
        retry.type = "button";
        retry.addEventListener("click", () => runAction(action.scope, action.invoke));
        rootWrap.append(retry);
      }
      const contradictionEl = renderContradictionsBanner();
      if (contradictionEl) rootWrap.append(contradictionEl);
      const conflictEl = renderConflictsBanner();
      if (conflictEl) rootWrap.append(conflictEl);
      const legacyCapEl = renderLegacyCapReviewBanner(profile);
      if (legacyCapEl) rootWrap.append(legacyCapEl);

      // Interactive Style Directions (P007/P014) + This vs That visual choices + Suggestions panel
      if (matches(viewScope)) {
        rootWrap.append(renderStyleDirectionsPanel(profile));
        rootWrap.append(renderThisVsThatPanel(profile));
        rootWrap.append(renderSuggestionsPanel(profile));
      }

      // Search & Filter Toolbar + "Show all 120 options"
      const toolbar = el("div", "fy-toolbar");
      const searchInput = el("input", "fy-search-input");
      searchInput.type = "search";
      searchInput.placeholder = "Search all 120 settings (e.g., budget, wool, inseam, P064)…";
      searchInput.setAttribute("aria-label", "Search all 120 style settings");
      searchInput.value = searchQuery;
      searchInput.addEventListener("input", () => {
        searchQuery = searchInput.value.trim();
        renderCategoriesList(profile, categoriesContainer);
      });

      const filterRow = el("div", "fy-filter-pills");
      const filters = [
        ["all", "All (120)"],
        ["answered", "Answered (" + answeredCount + ")"],
        ["unanswered", "Unanswered (" + unansweredCount + ")"],
        ["V", "Catalog Filter (18V)"],
        ["R", "Ranked (10R)"],
        ["C", "AI Context (23C)"],
        ["U", "Profile only (69U)"]
      ];
      for (const [id, label] of filters) {
        const pill = el("button", "fy-filter-pill" + (activeFilter === id ? " is-active" : ""), label);
        pill.type = "button";
        pill.setAttribute("aria-pressed", String(activeFilter === id));
        pill.addEventListener("click", () => {
          activeFilter = id;
          render();
        });
        filterRow.append(pill);
      }

      const showAllBtn = el("button", "library-subtle fy-show-all-btn", expandAllCategories ? "Collapse all categories" : "Show all 120 options");
      showAllBtn.type = "button";
      showAllBtn.setAttribute("aria-pressed", String(expandAllCategories));
      showAllBtn.addEventListener("click", () => {
        expandAllCategories = !expandAllCategories;
        render();
      });

      toolbar.append(searchInput, filterRow, showAllBtn);
      rootWrap.append(toolbar);

      const categoriesContainer = el("div", "fy-categories-list");
      renderCategoriesList(profile, categoriesContainer);
      rootWrap.append(categoriesContainer);

      container.append(rootWrap);
      if (focused) for (const control of container.querySelectorAll("[data-focus-key]")) {
        if (control.dataset.focusKey === focused && !control.disabled) { control.focus({ preventScroll: true }); break; }
      }
    }

    function renderCategoriesList(profile, targetContainer) {
      targetContainer.replaceChildren();
      const activeDrafts = getActiveCategoryDrafts();
      for (const category of defs.PREFERENCE_CATEGORIES) {
        const catParams = defs.PREFERENCES_BY_CATEGORY[category.id] || [];
        const visibleParams = catParams.filter(p => matchesSearchAndFilter(p, getDraftOrSavedRecord(profile, category.id, p.id)));
        if (!visibleParams.length) continue;

        const catAnswered = catParams.filter(p => profile.preferences[p.id]?.state === "answered").length;
        const hasDirty = activeDrafts.get(category.id)?.size > 0;

        const details = el("details", "fy-category-accordion");
        if (expandAllCategories || expandedCategories.has(category.id) || Boolean(searchQuery) || hasDirty || activeFilter !== "all") {
          details.open = true;
        }
        details.addEventListener("toggle", () => {
          if (details.open) expandedCategories.add(category.id);
          else expandedCategories.delete(category.id);
        });

        const summary = el("summary", "fy-category-summary");
        const sumLeft = el("div", "fy-category-summary-left");
        sumLeft.append(
          el("strong", "fy-category-title", category.order + ". " + category.title),
          el("small", "fy-category-desc", category.description)
        );
        const sumRight = el("span", "fy-category-count", catAnswered + "/" + catParams.length + " answered");
        summary.append(sumLeft, sumRight);
        details.append(summary);

        const grid = el("div", "fy-controls-grid");
        for (const paramDef of visibleParams) {
          grid.append(renderControlEditor(profile, category.id, paramDef));
        }
        details.append(grid);

        const catFooter = el("div", "fy-category-footer");
        const pendingLocal = unpersistedCategories.has(currentDraftScopeKey() + ":" + category.id);
        const saveLabel = hasDirty
          ? (pendingLocal ? "Retry local save in " : "Save changes in ") + category.title
          : "No unsaved category edits";
        const saveCatBtn = el("button", "library-primary fy-save-cat-btn", saveLabel);
        saveCatBtn.type = "button";
        saveCatBtn.dataset.focusKey = "save:" + category.id;
        saveCatBtn.disabled = !hasDirty;
        saveCatBtn.addEventListener("click", () => saveCategoryChanges(profile, category.id));

        const cancelCatBtn = el("button", "library-subtle fy-cancel-cat-btn", "Discard unsaved changes");
        cancelCatBtn.type = "button";
        cancelCatBtn.hidden = !hasDirty;
        cancelCatBtn.disabled = pendingLocal;
        cancelCatBtn.addEventListener("click", () => {
          activeDrafts.delete(category.id);
          attempts.delete(currentDraftScopeKey() + ":" + category.id);
          render();
        });

        catFooter.append(saveCatBtn, cancelCatBtn);
        details.append(catFooter);
        targetContainer.append(details);
      }
    }

    function bindView() {
      if (unsubscribe) unsubscribe();
      container.replaceChildren();
      const prevOwner = viewScope?.ownerId || null;
      viewScope = store.captureScope();
      if (prevOwner !== viewScope.ownerId) {
        openPersonalityQuizDrawer = false;
        quizStateByOwner.clear();
        lastQuizErrorByOwner.clear();
      }
      activeConflicts = [];
      statusBannerText = "";
      lastSaveNonDurable = false;
      // The child owns its captured auth subscriber and retains its own draft maps.
      // Do not destroy/remount it on account changes or silently discard pending UYS work.
      const scope = { ...viewScope };
      unsubscribe = store.subscribe((_profile, meta) => {
        if (matches(scope) && ["cloud_import", "sync_status"].includes(meta?.reason)) render();
      }, scope);
      onboardingController?.render?.(); // Clear a stale child's visible scope before reattaching its node.
      render();
    }
    if (typeof window !== "undefined") {
      window.addEventListener("matchlatch:auth-transition", bindView);
      window.addEventListener("matchlatch:auth-user", bindView);
      window.addEventListener("matchlatch:style-quiz", onExternalQuizReady);
      window.addEventListener("matchlatch:account-ui-ready", onExternalQuizReady);
      window.addEventListener("storage", onExternalQuizReady);
    }

    bindView();
    return {
      render,
      destroy: () => {
        unsubscribe?.();
        onboardingController?.destroy?.();
        quizStateByOwner.clear();
        lastQuizErrorByOwner.clear();
        if (typeof window !== "undefined") {
          window.removeEventListener("matchlatch:auth-transition", bindView);
          window.removeEventListener("matchlatch:auth-user", bindView);
          window.removeEventListener("matchlatch:style-quiz", onExternalQuizReady);
          window.removeEventListener("matchlatch:account-ui-ready", onExternalQuizReady);
          window.removeEventListener("storage", onExternalQuizReady);
        }
        container.replaceChildren();
      },
      setCategoryDraft,
      saveCategoryChanges: categoryId => saveCategoryChanges(store.getProfile(), categoryId),
      openOnboarding: () => {
        openOnboardingDrawer = true;
        render();
      },
      openPersonalityQuiz: () => {
        openPersonalityQuizDrawer = true;
        render();
      },
      expandAll: () => {
        expandAllCategories = true;
        render();
      }
    };
  }

  return Object.freeze({
    mountFeelYouHub,
    CAPABILITY_BADGE,
    PROVENANCE_LABELS,
    STATE_LABELS
  });
});
