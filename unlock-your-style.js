/* MATCHLATCH V1.2 — Unlock Your Style, R13 inert proposed adapter.
 * Ten core + up to five adaptive prompts, all optional. No account-commit claim.
 * Reference choices do not authorize imagery processing or infer explicit attributes.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./preference-definitions.js"), require("./style-profile-client.js"));
  } else root.MatchlatchUnlockYourStyle = factory(root.MatchlatchPreferenceDefinitions, root.MatchlatchStyleProfileV12);
})(typeof globalThis !== "undefined" ? globalThis : this, function (defs, profileClient) {
  "use strict";
  let mountSequence = 0;
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function optionValue(option) { return typeof option === "object" ? (option.id ?? option.value) : option; }
  function optionLabel(option) { return typeof option === "object" ? (option.label ?? optionValue(option)) : option; }
  function promptOptions(prompt) {
    return Array.isArray(prompt.options) ? prompt.options : (defs.PREFERENCE_BY_ID[prompt.parameterId]?.options || []);
  }
  function referenceCard(card, label, active, select) {
    const button = el("button", "uys-photo-card" + (active ? " is-selected" : ""));
    button.type = "button";
    button.setAttribute("aria-pressed", String(active));
    button.append(el("strong", "uys-photo-title", label || card.title),
      el("p", "uys-photo-desc", card.textDescription || card.alt || card.title));
    // Registry rightsStatus/card IDs alone are not a current display-rights receipt.
    // Keep the exact garment text equivalent; no image request or opaque upload here.
    button.append(el("small", "uys-helper-note", "Text reference · photo display authority not established by this adapter"));
    button.addEventListener("click", select);
    return button;
  }
  function mountUnlockYourStyle(container, options = {}) {
    if (!container || !defs || !profileClient) return null;
    const store = options.store || profileClient.store;
    const mountId = Date.now() + "_" + (++mountSequence);
    const sessions = new Map();
    let scope = store.captureScope();
    let unsubscribe = null;
    let sequence = 0;
    let disposed = false;
    function key(value = scope) { return [value.ownerId || "guest", value.expectedAuthGeneration, value.authSwitch].join(":"); }
    function state() {
      if (!sessions.has(key())) sessions.set(key(), { mode: options.initialMode || "welcome", drafts: new Map(), pending: null, message: "", primaryCategory: "" });
      return sessions.get(key());
    }
    function matches(captured) {
      const now = store.captureScope();
      if (disposed || !captured?.ownerId || captured.ownerId !== now.ownerId || captured.expectedOwnerId !== now.expectedOwnerId ||
          captured.expectedAuthGeneration !== now.expectedAuthGeneration || captured.authSwitch !== now.authSwitch) return false;
      if (typeof window !== "undefined" && window.MatchlatchLibrary) {
        const receipt = window.MatchlatchLibrary.getCommittedAuthReceipt?.();
        return receipt?.committed === true && receipt.user?.id === captured.ownerId && receipt.authSwitch === captured.authSwitch;
      }
      return true;
    }
    function newOperation() { return { ...scope, operationId: "uys_" + mountId + "_" + Date.now() + "_" + (++sequence) }; }
    function diskReceipt(result, captured) {
      const receipt = result?.receipt;
      return result?.ok === true && result.storagePersisted === true && receipt?.localDisk === true &&
        receipt.ownerId === captured.ownerId && receipt.authGeneration === captured.expectedAuthGeneration && receipt.authSwitch === captured.authSwitch &&
        (receipt.operationId === captured.operationId || receipt.idempotencyKey === captured.operationId);
    }
    // EXACT U1 stable JSON semantics. These strings may contain private originals:
    // compare only in owner-scoped memory, never render/log/export/persist them.
    function stableSnapshot(value) {
      if (value === null || typeof value !== "object") return JSON.stringify(value);
      if (Array.isArray(value)) return "[" + value.map(stableSnapshot).join(",") + "]";
      const keys = Object.keys(value).sort();
      return "{" + keys.map(key => JSON.stringify(key) + ":" + stableSnapshot(value[key])).join(",") + "}";
    }
    function currentPending(pending) { return matches(pending.scope) && state().pending === pending; }
    function uiSnapshot(local) {
      return stableSnapshot({ mode: local.mode, primaryCategory: local.primaryCategory, drafts: Array.from(local.drafts.entries()) });
    }
    function validRecovery(binding, pending) {
      const keys = ["contractVersion", "ownerId", "authGeneration", "authSwitch", "operationId", "acceptedSessionDigest",
        "currentSessionDigest", "currentProfileDigest", "profileVersion", "etag"];
      return binding && typeof binding === "object" && !Array.isArray(binding) &&
        Object.keys(binding).length === keys.length && keys.every(key => Object.hasOwn(binding, key)) &&
        binding.contractVersion === 1 && binding.ownerId === pending.scope.ownerId &&
        binding.authGeneration === pending.scope.expectedAuthGeneration && binding.authSwitch === pending.scope.authSwitch &&
        binding.operationId === pending.scope.operationId && Number.isSafeInteger(binding.profileVersion) &&
        ["acceptedSessionDigest", "currentSessionDigest", "currentProfileDigest", "etag"].every(key => typeof binding[key] === "string") &&
        (!pending.originalAcceptedSession || pending.originalAcceptedSession === binding.acceptedSessionDigest);
    }
    function snapshotMatches(binding, pending) {
      if (!currentPending(pending) || !validRecovery(binding, pending)) return false;
      const profile = store.getProfile(pending.scope.ownerId);
      return profile?.ownerId === pending.scope.ownerId && profile.profileVersion === binding.profileVersion && profile.etag === binding.etag &&
        stableSnapshot(profile.onboardingSession) === binding.currentSessionDigest && stableSnapshot(profile) === binding.currentProfileDigest;
    }
    function holdRecovery(pending, reason) {
      if (!currentPending(pending)) return;
      pending.startRecovery = { blocked: true, reason };
      const local = state();
      local.message = reason === "acceptance_unavailable"
        ? "The original start acceptance is unavailable in this session. Progress has not been reconstructed or restarted. Existing data is retained; local recovery is blocked."
        : reason === "snapshot_changed"
          ? "Progress changed after the recovery snapshot. Nothing was replayed or rewound. Explicitly refresh the snapshot, then review and confirm again."
          : "Recovery could not be verified for this retained operation. Current progress is unchanged; local saving remains blocked.";
      local.recoveryFocus = true;
      render();
    }
    function captureRecovery(pending, binding) {
      if (!currentPending(pending) || !validRecovery(binding, pending) || !snapshotMatches(binding, pending)) return false;
      if (!pending.originalAcceptedSession) pending.originalAcceptedSession = binding.acceptedSessionDigest;
      if (pending.recoveryBinding) (pending.recoveryHistory ||= []).push(pending.recoveryBinding);
      if (pending.recoveryAttempt) (pending.attemptHistory ||= []).push(pending.recoveryAttempt);
      pending.recoveryBinding = Object.freeze({ ...binding });
      pending.recoveryAttempt = null; // Refreshed binding needs a NEW explicit confirmation click, never a new start ID.
      pending.startRecovery = { blocked: true, reason: "session_changed" };
      return true;
    }
    function recoveryResultMatches(result, pending, attempt) {
      const binding = attempt.binding;
      const receipt = result?.receipt;
      return result?.ok === true && result.recoveryContractVersion === 1 && receipt?.recoveryContractVersion === 1 &&
        receipt.ownerId === pending.scope.ownerId && receipt.authGeneration === pending.scope.expectedAuthGeneration &&
        receipt.authSwitch === pending.scope.authSwitch && receipt.operationId === pending.scope.operationId &&
        receipt.sessionMemory === true && receipt.cloudQueued === false && receipt.serverCommitted === false && receipt.completeAccountRecovery === false &&
        receipt.currentSessionDigest === binding.currentSessionDigest && receipt.profileVersion === binding.profileVersion && receipt.etag === binding.etag &&
        stableSnapshot(result.profile) === binding.currentProfileDigest && stableSnapshot(result.session) === binding.currentSessionDigest;
    }
    function attemptIsCurrent(pending, attempt) {
      return currentPending(pending) && pending.recoveryAttempt === attempt && pending.recoveryBinding === attempt.binding &&
        snapshotMatches(attempt.binding, pending) && uiSnapshot(state()) === attempt.uiSnapshot;
    }
    function saveCurrentProgress(pending, binding, renderedUI) {
      // Called ONLY by a separate labelled user click, including manual same-request retry.
      if (!currentPending(pending) || pending.recoveryBinding !== binding || pending.startRecovery?.reason !== "session_changed") return;
      if (uiSnapshot(state()) !== renderedUI) { holdRecovery(pending, "snapshot_changed"); return; }
      if (!snapshotMatches(binding, pending)) { holdRecovery(pending, "snapshot_changed"); return; }
      if (typeof store.persistCurrentOnboardingSession !== "function") { holdRecovery(pending, "contract_unavailable"); return; }
      if (!pending.recoveryAttempt) pending.recoveryAttempt = {
        binding, uiSnapshot: uiSnapshot(state()),
        request: Object.freeze({ ...pending.scope, userConfirmed: true, primaryCategory: pending.originalCategory, recovery: binding })
      };
      const attempt = pending.recoveryAttempt;
      if (!attemptIsCurrent(pending, attempt)) { holdRecovery(pending, "snapshot_changed"); return; }
      const result = store.persistCurrentOnboardingSession(attempt.request);
      // Synchronous v1 contract; also guard reentrant/stale effects before ANY UI acceptance.
      if (!attemptIsCurrent(pending, attempt)) return;
      if (result?.ok === false) {
        holdRecovery(pending, result.error === "ONBOARDING_START_ACCEPTANCE_UNAVAILABLE" ? "acceptance_unavailable" :
          result.error === "ONBOARDING_RECOVERY_SNAPSHOT_CHANGED" ? "snapshot_changed" : "binding_rejected");
        return;
      }
      const local = state();
      if (recoveryResultMatches(result, pending, attempt) && diskReceipt(result, pending.scope)) {
        const currentPrompt = store.getCurrentOnboardingPrompt(pending.scope.ownerId);
        if (!attemptIsCurrent(pending, attempt) || !currentPrompt || result.currentPrompt?.id !== currentPrompt.id) return;
        local.pending = null;
        local.mode = "prompt"; // Open CURRENT progress, never pending.afterDisk (the historical start callback).
        local.message = "Current profile saved locally. Unsubmitted answer drafts remain in this tab; account persistence and complete account recovery are unverified.";
      } else {
        local.message = recoveryResultMatches(result, pending, attempt) && result.storagePersisted === false && result.receipt.localDisk === false
          ? "Current progress is held in memory. Retry this same confirmed local-save request; account persistence is unverified."
          : "No matching local-save receipt was received. Keep this tab open; only a manual retry of the same confirmed request is available while progress is unchanged.";
      }
      local.recoveryFocus = true;
      render();
    }
    function refreshRecovery(pending, binding, renderedUI) {
      if (!currentPending(pending) || pending.recoveryBinding !== binding ||
          ["acceptance_unavailable", "binding_rejected", "contract_unavailable"].includes(pending.startRecovery?.reason)) return;
      if (uiSnapshot(state()) !== renderedUI) { holdRecovery(pending, "snapshot_changed"); return; }
      // Explicit refresh may write if the session has returned to its accepted state. NOT a read-only token fetch.
      const before = stableSnapshot(store.getProfile(pending.scope.ownerId));
      const beforeUI = uiSnapshot(state());
      const beforeAttempt = pending.recoveryAttempt;
      const result = pending.invoke(pending.scope); // ORIGINAL scope/category/operation, no new ID.
      if (!currentPending(pending) || pending.recoveryBinding !== binding || pending.recoveryAttempt !== beforeAttempt || uiSnapshot(state()) !== beforeUI ||
          stableSnapshot(store.getProfile(pending.scope.ownerId)) !== before) return;
      if (result?.error === "ONBOARDING_START_SESSION_CHANGED" && captureRecovery(pending, result.recovery)) {
        state().message = "Recovery snapshot refreshed. Review current progress and separately choose Save current progress locally.";
      } else if (diskReceipt(result, pending.scope)) {
        state().pending = null;
        state().mode = "prompt"; // CURRENT prompt getter is used by render; no historical afterDisk.
        state().message = "The explicit refresh retried the original start write and saved the unchanged current profile locally. Account persistence is unverified.";
      } else {
        holdRecovery(pending, result?.ok === true && result.storagePersisted === false ? "snapshot_changed" :
          result?.error === "ONBOARDING_START_ACCEPTANCE_UNAVAILABLE" ? "acceptance_unavailable" : "binding_rejected");
        return;
      }
      state().recoveryFocus = true;
      render();
    }
    function button(label, className, action, focusKey) {
      const node = el("button", className, label);
      node.type = "button";
      if (focusKey) node.dataset.focusKey = focusKey;
      const captured = { ...scope };
      node.addEventListener("click", () => { if (matches(captured)) action(); });
      return node;
    }
    function execute(pending) {
      if (!currentPending(pending)) return;
      if (pending.kind === "onboarding_start_resume" && pending.startRecovery?.blocked) return;
      const local = state();
      const beforeUI = uiSnapshot(local);
      const result = pending.invoke(pending.scope);
      if (!currentPending(pending) || uiSnapshot(local) !== beforeUI) return;
      local.pending = pending; // Never discard merely because ok:true accepted memory state.
      local.message = result?.ok === false ? (result.message || result.error || "Not accepted. Your draft is retained.") :
        "Held in session memory or unconfirmed — retry local save. Account persistence unverified.";
      if (diskReceipt(result, pending.scope)) {
        if (pending.kind === "onboarding_start_resume") {
          const profile = store.getProfile(pending.scope.ownerId);
          if (stableSnapshot(result.profile) !== stableSnapshot(profile) ||
              stableSnapshot(result.session) !== stableSnapshot(profile?.onboardingSession)) {
            holdRecovery(pending, "snapshot_changed"); return;
          }
        }
        local.pending = null;
        local.message = "Saved locally; account persistence unverified. No server-commit or complete-recovery receipt is available.";
        pending.afterDisk?.(result);
        if (pending.kind === "onboarding_start_resume") local.recoveryFocus = true;
      } else if (pending.kind === "onboarding_start_resume") {
        const receipt = result?.receipt;
        const sameOperation = receipt?.ownerId === pending.scope.ownerId &&
          receipt.authGeneration === pending.scope.expectedAuthGeneration && receipt.authSwitch === pending.scope.authSwitch &&
          receipt.operationId === pending.scope.operationId;
        const retryableStorageFailure = result?.ok === true && result.storagePersisted === false &&
          sameOperation && receipt.sessionMemory === true && receipt.localDisk === false;
        const reason = result?.error === "ONBOARDING_START_SESSION_CHANGED" ? "session_changed" :
          result?.error === "IDEMPOTENCY_PAYLOAD_MISMATCH" ? "payload_changed" : "unverified";
        pending.startRecovery = { blocked: !retryableStorageFailure, reason: retryableStorageFailure ? "storage_retry" : reason };
        if (reason === "session_changed" && !retryableStorageFailure) captureRecovery(pending, result.recovery);
        local.message = retryableStorageFailure
          ? "Your start or resume is held in this tab's memory. Retry the same local save; account persistence is unverified."
          : reason === "session_changed"
            ? pending.recoveryBinding
              ? "The session changed after this pending start or resume. Review current progress and separately choose Save current progress locally; the old start will not be replayed by that action."
              : "The session changed after this pending start or resume. Current answers and position are unchanged. A verified recovery snapshot is unavailable; local saving remains blocked."
            : reason === "payload_changed"
              ? "The pending start or resume request no longer matches its accepted operation. It has been retained without replay or replacement. Local saving is blocked."
              : "Local saving could not be confirmed for the retained start or resume. Your answers and pending operation remain in memory; no new save or replay has been attempted.";
        local.recoveryFocus = true;
      }
      render();
    }
    function perform(invoke, afterDisk, promptId = null, kind = "profile_change", originalCategory = null) {
      if (!matches(scope)) return;
      const local = state();
      if (local.pending) { local.message = "Retry the retained operation before submitting another change."; render(); return; }
      const pending = { scope: Object.freeze(newOperation()), invoke, afterDisk, promptId, kind, originalCategory };
      local.pending = pending;
      execute(pending);
    }
    function draft(profile, prompt) {
      const local = state();
      if (local.drafts.has(prompt.id)) return local.drafts.get(prompt.id);
      let value;
      const rec = profile.preferences[prompt.parameterId];
      if (prompt.roundId) value = profile.thisOrThatRounds?.[prompt.roundId]?.choice || "";
      else if (prompt.id === "Q8") {
        const cap = profile.preferences.P085;
        value = { itemCeiling: cap?.state === "answered" ? (cap.value?.max ?? (typeof cap.value === "number" ? cap.value : "")) : "",
          currency: cap?.state === "answered" ? cap.value?.currency || "" : "" };
      } else if (prompt.id === "Q11") {
        const category = profile.onboardingSession?.primaryCategoryForQ11;
        const entry = prompt.categoryMap?.[category];
        const size = entry && profile.preferences[entry.parameterId];
        value = size?.state === "answered" && typeof size.value === "object" ? { ...size.value } : { category, system: "", size: "" };
      } else if (rec?.state === "answered") value = Array.isArray(rec.value) ? [...rec.value] : rec.value;
      else value = prompt.maxSelect === 1 ? "" : [];
      local.drafts.set(prompt.id, value);
      return value;
    }
    function replaceDraft(prompt, value) { if (matches(scope)) state().drafts.set(prompt.id, value); }
    function selectSet(prompt, value) {
      let selected = Array.isArray(state().drafts.get(prompt.id)) ? [...state().drafts.get(prompt.id)] : [];
      if (selected.includes(value)) selected = selected.filter(item => item !== value);
      else if (["no_preference", "no_strong_preference"].includes(value)) selected = [value];
      else {
        selected = selected.filter(item => !["no_preference", "no_strong_preference"].includes(item));
        if (selected.length >= (prompt.maxSelect || 10)) return;
        selected.push(value);
      }
      if (!prompt.ordered) selected.sort();
      replaceDraft(prompt, selected);
      render();
    }
    function labelInput(label, input) {
      const wrap = el("label", "me-setting");
      wrap.append(el("span", "me-setting-label", label), input);
      return wrap;
    }
    function picker(label, values, current, change, focusKey) {
      const select = el("select", "fy-select");
      select.add(new Option("Choose (optional)", ""));
      for (const value of values) select.add(new Option(value, value));
      select.value = current || "";
      select.dataset.focusKey = focusKey;
      const captured = { ...scope };
      select.addEventListener("change", () => { if (matches(captured)) change(select.value); });
      return labelInput(label, select);
    }
    function renderBody(profile, prompt) {
      const body = el("div", "uys-prompt-body");
      const value = draft(profile, prompt);
      const locked = Boolean(state().pending);
      if (prompt.id === "Q3") {
        const grid = el("div", "uys-photo-grid");
        for (const card of prompt.cards || []) {
          const choice = referenceCard(card, card.title, Array.isArray(value) && value.includes(card.id), () => selectSet(prompt, card.id));
          choice.dataset.focusKey = prompt.id + ":" + card.id;
          grid.append(choice);
        }
        body.append(grid);
      } else if (prompt.roundId) {
        const grid = el("div", "uys-photo-grid uys-pair-grid");
        for (const [choice, option] of [["A", prompt.optionA], ["B", prompt.optionB]]) {
          if (!option?.card || typeof option.proposedValue !== "string") {
            body.append(el("p", "uys-helper-note", "Reference pair contract unavailable. Do not substitute unrelated cards."));
            continue;
          }
          const card = referenceCard(option.card, option.label, value === choice, () => { replaceDraft(prompt, choice); render(); });
          card.dataset.focusKey = prompt.id + ":" + choice;
          grid.append(card);
        }
        body.append(grid);
        for (const [choice, label] of [["both", "Both work"], ["neither", "Neither"]]) {
          const item = button(label, "uys-chip", () => { replaceDraft(prompt, choice); render(); }, prompt.id + ":" + choice);
          item.setAttribute("aria-pressed", String(value === choice));
          body.append(item);
        }
        body.append(el("small", "uys-helper-note", "Records a reference choice, not a confirmed silhouette, pattern or accessory attribute."));
      } else if (prompt.id === "Q8") {
        const amount = el("input", "fy-input");
        amount.type = "number"; amount.min = "0"; amount.step = "any";
        amount.value = String(value.itemCeiling ?? ""); amount.dataset.focusKey = "Q8:amount";
        const captured = { ...scope };
        amount.addEventListener("input", () => { if (matches(captured)) replaceDraft(prompt, { ...state().drafts.get(prompt.id), itemCeiling: amount.value }); });
        body.append(labelInput("Per-item merchandise maximum (P085)", amount),
          picker("Currency", prompt.currencies || [], value.currency, currency => replaceDraft(prompt, { ...state().drafts.get(prompt.id), currency }), "Q8:currency"));
        body.append(el("small", "uys-helper-note", "No default currency, conversion or outfit-cap change."));
      } else if (prompt.id === "Q11") {
        const category = profile.onboardingSession?.primaryCategoryForQ11;
        const entry = prompt.categoryMap?.[category];
        if (!entry || typeof entry.parameterId !== "string") {
          body.append(el("p", "uys-helper-note", "An explicit primary category is required. No default size category is substituted."));
        } else {
          body.append(el("p", "uys-field-label", entry.label + " · " + entry.parameterId),
            picker("Size system", entry.systems, value.system, system => replaceDraft(prompt, { ...state().drafts.get(prompt.id), system }), "Q11:system"),
            picker("Size label", entry.sizes, value.size, size => replaceDraft(prompt, { ...state().drafts.get(prompt.id), size }), "Q11:size"),
            el("small", "uys-helper-note", "Unsure records unknown size. No chart conversion or verified-fit claim."));
        }
      } else {
        const group = el("div", "uys-choice-chips");
        for (const option of promptOptions(prompt)) {
          const id = optionValue(option);
          if (typeof id !== "string") continue;
          const active = Array.isArray(value) ? value.includes(id) : value === id;
          const item = button(optionLabel(option), "uys-chip" + (active ? " is-active" : ""), () => {
            if (prompt.maxSelect === 1) { replaceDraft(prompt, id); render(); }
            else selectSet(prompt, id);
          }, prompt.id + ":" + id);
          item.setAttribute("aria-pressed", String(active));
          group.append(item);
          if (prompt.usesPhoto && option.card) {
            group.append(referenceCard(option.card, option.label, active, () => selectSet(prompt, id)));
          }
        }
        body.append(group);
        if (prompt.ordered && Array.isArray(value)) {
          const ranked = el("ol", "fy-ranked-values");
          value.forEach((id, index) => {
            const row = el("li", null, optionLabel(promptOptions(prompt).find(option => optionValue(option) === id) || id));
            for (const [delta, label] of [[-1, "Move up"], [1, "Move down"]]) {
              const move = button(label + " " + id, "uys-chip", () => {
                const next = [...value];
                [next[index], next[index + delta]] = [next[index + delta], next[index]];
                replaceDraft(prompt, next); render();
              }, prompt.id + ":" + id + ":" + delta);
              move.disabled = index + delta < 0 || index + delta >= value.length;
              row.append(move);
            }
            ranked.append(row);
          });
          body.append(ranked);
        }
        if (prompt.id === "Q7") body.append(el("small", "uys-helper-note", "Up to three distinct qualities, unordered and equally weighted."));
        if (prompt.id === "Q10") {
          const custom = el("input", "fy-input");
          custom.type = "text"; custom.dataset.focusKey = "Q10:custom";
          const ids = promptOptions(prompt).map(optionValue);
          custom.value = Array.isArray(value) ? value.filter(item => !ids.includes(item)).join(", ") : "";
          const captured = { ...scope };
          custom.addEventListener("input", () => {
            if (!matches(captured)) return;
            const selected = state().drafts.get(prompt.id);
            replaceDraft(prompt, [...new Set([...(Array.isArray(selected) ? selected.filter(item => ids.includes(item)) : []),
              ...custom.value.split(",").map(item => item.trim()).filter(Boolean)])]);
          });
          body.append(labelInput("Optional custom exclusion text (preserved, not interpreted as instructions)", custom));
        }
      }
      // A pending operation retains its exact payload; editing waits for receipt or explicit close.
      if (locked) for (const control of body.querySelectorAll("button,input,select")) control.disabled = true;
      return body;
    }
    function submit(profile, prompt, action) {
      const value = draft(profile, prompt);
      const payload = { promptId: prompt.id, action };
      // Pair skip must use the round-choice branch. The generic inactive branch
      // follows normalized writesTo (the proposed attribute), which is not an answer.
      if (prompt.roundId && action !== "answer") {
        payload.action = "answer";
        payload.choice = "skip";
      }
      if (action === "answer") {
        if (prompt.id === "Q3") payload.selectedCardIds = value;
        else if (prompt.roundId) payload.choice = value;
        else if (prompt.id === "Q8") { payload.itemCeiling = Number(value.itemCeiling); payload.currency = value.currency; }
        else if (prompt.id === "Q11") { payload.system = value.system; payload.size = value.size; }
        else payload.value = value;
        if (!prompt.roundId && (value === "no_preference" || Array.isArray(value) && value.includes("no_preference"))) payload.action = "no_preference";
        const empty = Array.isArray(value) ? value.length === 0 : !value;
        if (empty || prompt.id === "Q8" && (!value.currency || value.itemCeiling === "" || !Number.isFinite(payload.itemCeiling) || payload.itemCeiling <= 0) ||
            prompt.id === "Q11" && (!value.size || value.size !== "Unsure" && !value.system)) {
          state().message = "Choose an answer or skip this optional question. No default answer was added.";
          render(); return;
        }
        if (prompt.id === "Q10" && value.length > 15) { state().message = "Up to 15 exclusion entries are supported; draft retained."; render(); return; }
      }
      const eligible = store.getEligibleOnboardingPrompts(scope.ownerId);
      const last = eligible[eligible.length - 1]?.id === prompt.id;
      // Payload is captured once. Retrying does not reread the next prompt or current account.
      perform(captured => store.answerOnboardingPrompt({ ...payload, ...captured }), result => {
        state().drafts.delete(prompt.id);
        if (result.atCoreTenBoundary) state().mode = "core_checkpoint";
        else if (last) perform(captured => store.pauseOrCompleteOnboarding("completed", captured.ownerId, captured), () => { state().mode = "review"; });
        else state().mode = "prompt";
      }, prompt.id);
    }
    function begin() {
      if (!matches(scope)) return;
      const local = state();
      if (local.pending) { local.message = "Retry the retained operation before starting another change."; render(); return; }
      const before = store.getProfile(scope.ownerId)?.onboardingSession?.status;
      if (before === "in_progress" || before === "completed") {
        // Opening existing state is not a new save and requires no invented disk ACK.
        local.mode = before === "completed" ? "review" : "prompt";
        local.message = "Opened existing client state; account persistence unverified.";
        render();
        return;
      }
      const primary = state().primaryCategory || null;
      perform(captured => store.startOrResumeOnboarding(captured.ownerId, primary, captured), () => { state().mode = "prompt"; }, null, "onboarding_start_resume", primary);
    }
    function render() {
      const focused = typeof document !== "undefined" && container.contains(document.activeElement) ? document.activeElement?.dataset?.focusKey : null;
      container.replaceChildren();
      if (!matches(scope)) {
        container.append(el("p", "uys-status-message", "Sign in through the account controls to start. Previous drafts stay isolated; no automatic submission after sign-in."));
        return;
      }
      const profile = store.getProfile(scope.ownerId);
      if (!profile || profile.ownerId !== scope.ownerId) return;
      const local = state();
      let recoveryUI = null;
      const captured = { ...scope };
      const wrap = el("section", "uys-card");
      for (const name of ["click", "change", "input"]) wrap.addEventListener(name, event => {
        if (!matches(captured)) { event.preventDefault(); event.stopImmediatePropagation(); }
      }, true);
      if (local.message) { const message = el("p", "uys-status-message", local.message); message.setAttribute("role", "status"); wrap.append(message); }
      if (local.pending) {
        const pending = local.pending;
        const recovery = pending.startRecovery;
        const retry = button(recovery?.blocked ? "Local save blocked" : "Retry local save of retained operation", "library-primary", () => execute(pending), "retry");
        retry.disabled = recovery?.blocked === true;
        if (local.pending.kind === "onboarding_start_resume") {
          const summary = el("section", "uys-recovery-status");
          summary.tabIndex = -1;
          summary.dataset.focusKey = "start-recovery-status";
          summary.setAttribute("aria-label", "Retained start or resume status");
          const currentPrompt = store.getCurrentOnboardingPrompt(scope.ownerId);
          summary.append(el("h3", null, recovery?.blocked ? "Local save needs recovery" : "Local save is unconfirmed"),
            el("p", null, "Current session: " + (profile.onboardingSession?.status || "unknown") +
              "; current question: " + (currentPrompt?.title || "unavailable") + "."),
            el("p", null, "Current answers, constraints and position are retained. Keep this tab open; memory-held work is not a complete account backup."), retry);
          const binding = pending.recoveryBinding;
          if (binding) {
            const renderedUI = { snapshot: null };
            recoveryUI = renderedUI;
            const ready = recovery?.reason === "session_changed" && snapshotMatches(binding, pending) &&
              typeof store.persistCurrentOnboardingSession === "function";
            const confirm = button(pending.recoveryAttempt ? "Retry saving this confirmed progress locally" : "Save current progress locally", "library-primary",
              () => saveCurrentProgress(pending, binding, renderedUI.snapshot), "save-current-progress");
            confirm.disabled = !ready;
            summary.append(el("p", null, "This separate action saves the current profile on this device, not unsubmitted answer drafts. It does not confirm an account save."), confirm);
            if (!["acceptance_unavailable", "binding_rejected", "contract_unavailable"].includes(recovery?.reason)) {
              summary.append(button("Refresh recovery snapshot / retry original start (may save locally)", "library-subtle",
                () => refreshRecovery(pending, binding, renderedUI.snapshot), "refresh-recovery"));
            }
            if (!ready) summary.append(el("p", null, "Recovery is blocked or this snapshot is no longer current. No automatic refresh or replay will occur."));
          }
          wrap.append(summary);
        } else wrap.append(retry);
      }
      if (local.mode === "welcome") {
        wrap.append(el("h2", "uys-title", "Tell us as much or as little as you want."),
          el("p", "uys-subtitle", "Ten optional core questions, then up to five optional details. All 120 controls remain available in Feel You. Reference choices do not authorize AI image processing."));
        const q11 = defs.ONBOARDING_PROMPTS.find(prompt => prompt.id === "Q11");
        if (profile.onboardingSession?.status === "not_started") {
          const select = el("select", "fy-select");
          select.add(new Option("No primary category selected", ""));
          for (const [category, entry] of Object.entries(q11?.categoryMap || {})) select.add(new Option(entry.label, category));
          select.value = local.primaryCategory;
          select.disabled = Boolean(local.pending);
          select.addEventListener("change", () => { if (matches(captured)) local.primaryCategory = select.value; });
          wrap.append(labelInput("Optional explicit primary category for the later size question", select));
        }
        const start = button("Start / resume Unlock Your Style", "library-primary", begin, "start");
        start.disabled = Boolean(local.pending);
        wrap.append(start);
        wrap.append(button("Skip for now / close", "library-subtle", () => options.onClose?.(), "close"));
      } else if (local.mode === "core_checkpoint") {
        wrap.append(el("h2", "uys-title", "Core ten reached"), el("p", "uys-subtitle", "Finish here or choose up to five optional details: size, weather, care, exploration and ranked priorities."));
        for (const [decision, label] of [["finish", "Finish and review"], ["fine_tune", "Fine-tune up to five more"]]) {
          const control = button(label, "library-primary", () => perform(c => store.decideAfterCoreTen(decision, c.ownerId, c), () => { state().mode = decision === "finish" ? "review" : "prompt"; }), decision);
          control.disabled = Boolean(local.pending); wrap.append(control);
        }
      } else if (local.mode === "review") {
        wrap.append(el("h2", "uys-title", "Review your client profile"),
          el("p", "uys-subtitle", "Local answers remain editable. Account persistence and complete recovery are unverified; preference effects depend on supported catalog and discovery paths."));
        const summary = el("div", "uys-review-grid");
        for (const definition of defs.PREFERENCE_REGISTRY) {
          const rec = profile.preferences[definition.id];
          if (rec?.state !== "answered") continue;
          const formatted = Array.isArray(rec.value) ? rec.value.join(", ") : rec.value && typeof rec.value === "object" ? Object.entries(rec.value).map(([key, value]) => key + ": " + value).join(" · ") : rec.value;
          const item = el("div", "uys-review-item"); item.append(el("strong", null, definition.label), el("p", null, formatted)); summary.append(item);
        }
        wrap.append(summary, button("Explore all 120 controls in Feel You", "library-subtle", () => options.onOpenFeelYou?.(), "feel-you"),
          button("Start styling in Studio", "library-primary", () => { options.onComplete?.(profile); if (typeof window !== "undefined") window.MatchlatchLibrary?.showPage?.("studio"); }, "studio"));
      } else {
        const prompt = local.pending?.promptId ? defs.ONBOARDING_PROMPTS.find(item => item.id === local.pending.promptId) : store.getCurrentOnboardingPrompt(scope.ownerId);
        const eligible = store.getEligibleOnboardingPrompts(scope.ownerId);
        if (!prompt) { wrap.append(el("p", null, "Prompt unavailable. No substitute question was created.")); container.append(wrap); return; }
        draft(profile, prompt);
        const index = eligible.findIndex(item => item.id === prompt.id);
        const back = button(index === 0 ? "Overview" : "Previous", "flow-back", () => {
          if (index === 0) { local.mode = "welcome"; render(); }
          else perform(c => store.goBackOnboardingPrompt(c.ownerId, c), () => { local.mode = "prompt"; });
        }, "back");
        back.disabled = Boolean(local.pending);
        wrap.append(back, el("span", "uys-step-badge", "Question " + (index + 1) + " of " + eligible.length + " · " + (profile.onboardingSession?.displayedPromptIds?.length || 0) + "/15 displayed cap"),
          el("h2", "uys-title", prompt.title), el("p", "uys-subtitle", prompt.subtitle), renderBody(profile, prompt));
        for (const [action, label] of [["answer", "Save locally and continue"], ["no_preference", "No preference"], ["skip", "Skip question"]]) {
          if (prompt.roundId && action === "no_preference") continue; // Round contract has A/B/both/neither/skip only.
          const control = button(label, action === "answer" ? "library-primary" : "library-subtle", () => submit(profile, prompt, action), action);
          control.disabled = Boolean(local.pending); wrap.append(control);
        }
      }
      container.append(wrap);
      if (recoveryUI) recoveryUI.snapshot = uiSnapshot(local); // Bind after any normal draft initialization during this render.
      if (local.recoveryFocus) {
        local.recoveryFocus = false;
        const targetKey = !local.pending && local.mode === "prompt" ? "back" :
          local.pending?.recoveryBinding || local.pending?.startRecovery?.blocked ? "start-recovery-status" : "retry";
        for (const node of container.querySelectorAll("[data-focus-key]")) if (node.dataset.focusKey === targetKey) {
          node.focus({ preventScroll: true }); return;
        }
      }
      if (focused) for (const node of container.querySelectorAll("[data-focus-key]")) if (node.dataset.focusKey === focused && !node.disabled) { node.focus({ preventScroll: true }); break; }
    }
    function bindView() {
      unsubscribe?.();
      scope = store.captureScope();
      const captured = { ...scope };
      unsubscribe = store.subscribe((_profile, meta) => { if (matches(captured) && meta?.reason === "cloud_import") render(); }, captured);
      render();
    }
    if (typeof window !== "undefined") {
      window.addEventListener("matchlatch:auth-transition", bindView);
      window.addEventListener("matchlatch:auth-user", bindView);
    }
    bindView();
    return {
      render,
      openWelcome: () => { if (matches(scope)) { state().mode = "welcome"; render(); } },
      openPrompt: begin,
      openReview: () => { if (matches(scope)) { state().mode = "review"; render(); } },
      destroy: () => {
        disposed = true; unsubscribe?.();
        if (typeof window !== "undefined") {
          window.removeEventListener("matchlatch:auth-transition", bindView);
          window.removeEventListener("matchlatch:auth-user", bindView);
        }
        container.replaceChildren();
      }
    };
  }
  return Object.freeze({ mountUnlockYourStyle });
});
