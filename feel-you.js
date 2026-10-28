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
      require("./unlock-your-style.js")
    );
  } else {
    root.MatchlatchFeelYou = factory(
      root.MatchlatchPreferenceDefinitions,
      root.MatchlatchStyleProfileV12,
      root.MatchlatchUnlockYourStyle
    );
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (defs, profileClient, uysModule) {
  "use strict";
  let mountSequence = 0;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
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
    const mountId = Date.now() + "_" + (++mountSequence);

    let searchQuery = "";
    let activeFilter = "all"; // all | answered | unanswered | V | R | C | U
    let expandAllCategories = false;
    let openOnboardingDrawer = false;
    // Owner + authGeneration scoped drafts: Map<ownerGenKey, Map<categoryId, Map<paramId, { state, value }>>> (C24-03)
    const draftsByOwnerGen = new Map();
    let activeConflicts = [];
    let statusBannerText = "";
    let lastSaveNonDurable = false;
    const attempts = new Map();
    const unpersistedCategories = new Set();
    const expandedCategories = new Set();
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
      lastSaveNonDurable = !diskReceipt(res, scope);
      statusBannerText = res?.ok === false ? (res.message || res.error || "Changes were not accepted. Draft retained.") :
        !lastSaveNonDurable ? "Saved locally; account persistence unverified." :
        "Held in session memory or unconfirmed — retry local save. Account persistence unverified.";
    }

    function runAction(scope, invoke) {
      if (!matches(scope)) return;
      const res = invoke(scope);
      if (!matches(scope)) return;
      resultStatus(res, scope);
      if (diskReceipt(res, scope)) pendingActions.delete(scope.operationId);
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
      } else if (type === "multi_select" || type === "chip_list" || type === "text_tags" || type === "exclusions" || type === "rank_list" || type === "photo_refs") {
        const currentList = rec.state === "answered" && Array.isArray(rec.value)
          ? [...rec.value]
          : rec.state === "answered" && typeof rec.value === "string"
            ? rec.value.split(",").map(s => s.trim()).filter(Boolean)
            : [];
        const maxSelect = paramDef.maxSelect || ((paramDef.id === "P007" || paramDef.id === "P062" || paramDef.id === "P117") ? 3 : 20);

        if (Array.isArray(paramDef.options) && paramDef.options.length) {
          const chips = el("div", "fy-chip-group");
          for (const opt of paramDef.options) {
            const active = currentList.includes(opt);
            const reference = type === "photo_refs" ? defs.PHOTO_REFERENCE_CARDS?.[opt] : null;
            const chip = el("button", "fy-chip" + (active ? " is-active" : ""), reference?.title || opt);
            if (reference?.textDescription) chip.title = reference.textDescription;
            chip.type = "button";
            chip.setAttribute("aria-pressed", String(active));
            chip.addEventListener("click", () => {
              let next = [...currentList];
              const idx = next.indexOf(opt);
              if (idx >= 0) next.splice(idx, 1);
              else if (next.length < maxSelect) next.push(opt);
              if (opt === "no_preference" || opt === "no_strong_preference") {
                setCategoryDraft(categoryId, paramDef.id, "no_preference", null);
                render();
                return;
              }
              if (paramDef.ordered !== true) next.sort();
              setCategoryDraft(categoryId, paramDef.id, next.length ? "answered" : "clear", next.length ? next : null);
              render();
            });
            chips.append(chip);
          }
          widget.append(chips);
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
        row.append(
          el("strong", null, conflict.parameterId + " · " + conflict.label),
          el("p", null, "Client value: " + formatDisplayValue(conflict.serverValue) + " | Your draft: " + formatDisplayValue(conflict.attemptedValue))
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
      const focused = container.contains(document.activeElement) ? document.activeElement?.dataset?.focusKey : null;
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

      // Header & Unlock Your Style Launcher
      const topCard = el("div", "fy-hero-bar");
      const heroCopy = el("div", "fy-hero-copy");
      heroCopy.append(
        el("span", "micro-title", "ME → FEEL YOU · 120 PERSONAL STYLE CONTROLS"),
        el("h3", "fy-hero-title", "Feel You — Your Complete Style Profile"),
        el("p", "fy-hero-sub", "120 optional controls across 12 categories. Catalog and styling effects depend on supported paths and verified product evidence. Local recording does not confirm account persistence.")
      );
      const launchUysBtn = el("button", "library-primary fy-uys-launch-btn", openOnboardingDrawer ? "Hide Unlock Your Style" : "Unlock Your Style (Quick <=15 Steps) ↗");
      launchUysBtn.type = "button";
      launchUysBtn.addEventListener("click", () => {
        openOnboardingDrawer = !openOnboardingDrawer;
        render();
      });
      topCard.append(heroCopy, launchUysBtn);
      rootWrap.append(topCard);
      if (!viewScope.ownerId) rootWrap.append(el("p", "fy-status-banner", "Browse all 120 optional settings. Sign in through the account controls to edit; no draft is automatically submitted after sign-in."));

      // Optional embedded Unlock Your Style container
      if (openOnboardingDrawer && uysModule?.mountUnlockYourStyle) {
        rootWrap.append(onboardingNode);
        if (!onboardingController) onboardingController = uysModule.mountUnlockYourStyle(onboardingNode, {
          store,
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

      // Suggestions panel
      if (matches(viewScope)) rootWrap.append(renderSuggestionsPanel(profile));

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
      viewScope = store.captureScope();
      activeConflicts = [];
      statusBannerText = "";
      lastSaveNonDurable = false;
      // The child owns its captured auth subscriber and retains its own draft maps.
      // Do not destroy/remount it on account changes or silently discard pending UYS work.
      const scope = { ...viewScope };
      unsubscribe = store.subscribe((_profile, meta) => {
        if (matches(scope) && meta?.reason === "cloud_import") render();
      }, scope);
      onboardingController?.render?.(); // Clear a stale child's visible scope before reattaching its node.
      render();
    }
    if (typeof window !== "undefined") {
      window.addEventListener("matchlatch:auth-transition", bindView);
      window.addEventListener("matchlatch:auth-user", bindView);
    }

    bindView();
    return {
      render,
      destroy: () => {
        unsubscribe?.();
        onboardingController?.destroy?.();
        if (typeof window !== "undefined") {
          window.removeEventListener("matchlatch:auth-transition", bindView);
          window.removeEventListener("matchlatch:auth-user", bindView);
        }
        container.replaceChildren();
      },
      setCategoryDraft,
      saveCategoryChanges: categoryId => saveCategoryChanges(store.getProfile(), categoryId),
      openOnboarding: () => {
        openOnboardingDrawer = true;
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
