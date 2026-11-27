(function () {
  "use strict";

  const RECIPIENT = "support@matchlatch.company";
  const TICKET_ID_RE = /^ML-FB-\d{8}-[A-F0-9]{8}$/;
  const CATEGORIES = [
    ["bug", "Bug or broken feature"],
    ["styling", "Styling or sizing quality"],
    ["store", "Store or product discovery"],
    ["closet", "Closet or account saving"],
    ["general", "General beta suggestion"]
  ];
  const SURFACES = [
    ["studio", "Studio"],
    ["store", "Store"],
    ["closet", "My Closet"],
    ["mood", "Mood"],
    ["me", "Me / Account"],
    ["other", "Other page"]
  ];

  let authGeneration = 0;
  let draftRevision = 0;
  let currentUserId = null;
  let submitting = false;
  let lastReceipt = null;
  let retainedTicketId = null;

  let backdrop = null;
  let categorySelect = null;
  let surfaceSelect = null;
  let messageInput = null;
  let replyEmailInput = null;
  let counterNode = null;
  let statusNode = null;
  let submitBtn = null;
  let mailtoFallbackLink = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function detectActiveSurface() {
    const activeDock = document.querySelector('.dock-link.active[data-page], .dock-link[aria-current="page"][data-page]');
    const page = activeDock?.getAttribute("data-page") || "";
    if (["mood", "closet", "studio", "store", "me"].includes(page)) return page;
    return "studio";
  }

  function validateServerMailtoUrl(candidate) {
    if (typeof candidate !== "string" || candidate.length < RECIPIENT.length + 7 || candidate.length > 12000) {
      return "";
    }
    if (/[\u0000-\u001f\u007f]/.test(candidate) || candidate.includes("#")) {
      return "";
    }
    const base = `mailto:${RECIPIENT}`;
    if (candidate === base) {
      return base;
    }
    if (!candidate.startsWith(`${base}?`)) {
      return "";
    }
    const query = candidate.slice(base.length + 1);
    if (!query) {
      return "";
    }
    const seen = new Set();
    for (const part of query.split("&")) {
      if (!part) return "";
      const eq = part.indexOf("=");
      if (eq <= 0) return "";
      let key;
      try {
        key = decodeURIComponent(part.slice(0, eq));
        decodeURIComponent(part.slice(eq + 1));
      } catch {
        return "";
      }
      const lowerKey = key.toLowerCase();
      if ((lowerKey !== "subject" && lowerKey !== "body") || seen.has(lowerKey)) {
        return "";
      }
      seen.add(lowerKey);
    }
    return seen.size > 0 ? candidate : "";
  }

  function buildClientMailtoHref(ticketRef = retainedTicketId) {
    const category = categorySelect?.value || "general";
    const surface = surfaceSelect?.value || "studio";
    const msg = (messageInput?.value || "").trim();
    const reply = (replyEmailInput?.value || "").trim();
    const safeRef = typeof ticketRef === "string" && TICKET_ID_RE.test(ticketRef) ? ticketRef : "";
    const subject = safeRef
      ? `[MATCHLATCH Feedback ${safeRef}] (${category} · ${surface})`
      : `[MATCHLATCH Beta Feedback] (${category} · ${surface})`;
    const body = [
      ...(safeRef ? [`Ticket ID: ${safeRef}`] : []),
      `To: ${RECIPIENT}`,
      `Category: ${category}`,
      `Surface: ${surface}`,
      ...(reply ? [`Reply-To: ${reply}`] : []),
      "",
      msg || "(Describe your feedback here)"
    ].join("\n");
    return `mailto:${RECIPIENT}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  function updateCounterAndMailto() {
    if (!messageInput || !counterNode || !mailtoFallbackLink) return;
    const len = messageInput.value.length;
    counterNode.textContent = `${len} / 2000 characters`;
    const safeReceiptMailto = validateServerMailtoUrl(lastReceipt?.mailtoUrl);
    mailtoFallbackLink.href = safeReceiptMailto || buildClientMailtoHref();
  }

  function captureDraftSnapshot() {
    return {
      revision: draftRevision,
      category: categorySelect?.value || "bug",
      surface: surfaceSelect?.value || "studio",
      message: messageInput?.value || "",
      replyEmail: replyEmailInput?.value || ""
    };
  }

  function isDraftUnchangedSince(snapshot) {
    if (!snapshot) return false;
    return (
      draftRevision === snapshot.revision &&
      (categorySelect?.value || "bug") === snapshot.category &&
      (surfaceSelect?.value || "studio") === snapshot.surface &&
      (messageInput?.value || "") === snapshot.message &&
      (replyEmailInput?.value || "") === snapshot.replyEmail
    );
  }

  function applyRetainedRecovery(data, fallbackStatus, isOutcomeUnknown) {
    const safeTicketId = typeof data?.ticketId === "string" && TICKET_ID_RE.test(data.ticketId) ? data.ticketId : null;
    const safeServerMailto = validateServerMailtoUrl(data?.mailtoUrl);
    retainedTicketId = safeTicketId;
    lastReceipt = {
      ticketId: safeTicketId,
      deliveryStatus: data?.deliveryStatus || fallbackStatus,
      outcomeUnknown: Boolean(isOutcomeUnknown),
      mailtoUrl: safeServerMailto || buildClientMailtoHref(safeTicketId)
    };
    updateCounterAndMailto();
    return { safeTicketId, resolvedMailto: mailtoFallbackLink?.href || "" };
  }

  function setStatus(text, tone) {
    if (!statusNode) return;
    if (!text) {
      statusNode.hidden = true;
      statusNode.textContent = "";
      statusNode.removeAttribute("data-tone");
      return;
    }
    statusNode.hidden = false;
    statusNode.textContent = text;
    if (tone) statusNode.setAttribute("data-tone", tone);
    else statusNode.removeAttribute("data-tone");
  }

  function resetDraftForAuthTransition() {
    authGeneration += 1;
    draftRevision += 1;
    submitting = false;
    lastReceipt = null;
    retainedTicketId = null;
    if (categorySelect) categorySelect.value = "bug";
    if (surfaceSelect) surfaceSelect.value = detectActiveSurface();
    if (messageInput) messageInput.value = "";
    if (replyEmailInput) replyEmailInput.value = "";
    if (submitBtn) submitBtn.disabled = false;
    setStatus("", "");
    updateCounterAndMailto();
    if (backdrop) backdrop.hidden = true;
  }

  function ensureModalDom() {
    if (backdrop) return backdrop;

    backdrop = el("div", "feedback-modal-backdrop");
    backdrop.id = "matchlatch-feedback-dialog";
    backdrop.hidden = true;
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-labelledby", "feedback-modal-title");

    const card = el("div", "feedback-modal-card");
    const header = el("div", "feedback-modal-header");
    const titleWrap = el("div");
    const title = el("h2", "feedback-modal-title", "Send Beta Feedback");
    title.id = "feedback-modal-title";
    const pill = el("span", "feedback-recipient-pill", `Direct to ${RECIPIENT}`);
    titleWrap.append(title, pill);

    const closeBtn = el("button", "feedback-close-btn", "Close");
    closeBtn.type = "button";
    closeBtn.id = "feedback-modal-close";
    closeBtn.addEventListener("click", () => close());
    header.append(titleWrap, closeBtn);

    const form = el("form", "feedback-form-grid");
    form.id = "matchlatch-feedback-form";
    form.noValidate = true;

    const catField = el("label", "feedback-field", "Category");
    categorySelect = el("select");
    categorySelect.name = "category";
    categorySelect.id = "feedback-category";
    for (const [val, label] of CATEGORIES) {
      const opt = el("option", "", label);
      opt.value = val;
      categorySelect.append(opt);
    }
    catField.append(categorySelect);

    const surfField = el("label", "feedback-field", "Where in MATCHLATCH?");
    surfaceSelect = el("select");
    surfaceSelect.name = "surface";
    surfaceSelect.id = "feedback-surface";
    for (const [val, label] of SURFACES) {
      const opt = el("option", "", label);
      opt.value = val;
      surfaceSelect.append(opt);
    }
    surfField.append(surfaceSelect);

    const msgField = el("label", "feedback-field", "Your feedback (10–2,000 characters)");
    messageInput = el("textarea");
    messageInput.name = "message";
    messageInput.id = "feedback-message";
    messageInput.maxLength = 2000;
    messageInput.required = true;
    messageInput.placeholder = "Tell us what worked, what felt confusing, or what broke. Do not include payment card numbers.";
    counterNode = el("span", "feedback-char-counter", "0 / 2000 characters");
    msgField.append(messageInput, counterNode);

    const emailField = el("label", "feedback-field", "Reply-to email (optional)");
    replyEmailInput = el("input");
    replyEmailInput.type = "email";
    replyEmailInput.name = "replyEmail";
    replyEmailInput.id = "feedback-reply-email";
    replyEmailInput.placeholder = "you@example.com (optional)";
    emailField.append(replyEmailInput);

    statusNode = el("p", "feedback-status-banner");
    statusNode.id = "feedback-status-banner";
    statusNode.setAttribute("role", "status");
    statusNode.hidden = true;

    const actions = el("div", "feedback-actions-row");
    submitBtn = el("button", "feedback-submit-btn", `Send to ${RECIPIENT}`);
    submitBtn.type = "submit";
    submitBtn.id = "feedback-submit-button";

    mailtoFallbackLink = el("a", "feedback-mailto-link", `Open email draft to ${RECIPIENT} ↗`);
    mailtoFallbackLink.id = "feedback-mailto-fallback";
    mailtoFallbackLink.href = `mailto:${RECIPIENT}?subject=MATCHLATCH%20beta%20feedback`;
    actions.append(submitBtn, mailtoFallbackLink);

    const onDraftInputChanged = () => {
      draftRevision += 1;
      lastReceipt = null;
      retainedTicketId = null;
      updateCounterAndMailto();
    };
    categorySelect.addEventListener("change", onDraftInputChanged);
    surfaceSelect.addEventListener("change", onDraftInputChanged);
    messageInput.addEventListener("input", onDraftInputChanged);
    replyEmailInput.addEventListener("input", onDraftInputChanged);

    form.addEventListener("submit", event => {
      event.preventDefault();
      void submitDraft();
    });

    form.append(catField, surfField, msgField, emailField, statusNode, actions);
    card.append(header, form);
    backdrop.append(card);

    backdrop.addEventListener("click", event => {
      if (event.target === backdrop) close();
    });

    document.body.append(backdrop);
    updateCounterAndMailto();
    return backdrop;
  }

  async function resolveBearerToken() {
    try {
      const sessionRes = await window.MatchlatchAuth?.client?.auth?.getSession?.();
      return sessionRes?.data?.session?.access_token || "";
    } catch {
      return "";
    }
  }

  async function submitDraft() {
    ensureModalDom();
    if (submitting) return null;

    const capturedGeneration = authGeneration;
    const submittedSnapshot = captureDraftSnapshot();
    const payload = {
      category: submittedSnapshot.category,
      surface: submittedSnapshot.surface,
      message: submittedSnapshot.message,
      replyEmail: submittedSnapshot.replyEmail.trim() || undefined
    };

    if ((payload.message || "").trim().length < 10) {
      setStatus("Please enter at least 10 characters describing your feedback.", "error");
      return { ok: false, status: 422 };
    }

    submitting = true;
    submitBtn.disabled = true;
    setStatus(`Sending feedback to ${RECIPIENT}...`, "info");

    try {
      const token = await resolveBearerToken();
      if (capturedGeneration !== authGeneration) return null;

      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;

      const resp = await fetch("/api/feedback", {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      });
      const data = await resp.json().catch(() => ({}));
      if (capturedGeneration !== authGeneration) return null;

      const draftUnchanged = isDraftUnchangedSince(submittedSnapshot);
      const safeTicketId = typeof data?.ticketId === "string" && TICKET_ID_RE.test(data.ticketId) ? data.ticketId : null;
      const hasRelay = data?.dispatchedByEmailRelay === true;
      const hasDb = data?.persistedInDatabase === true;
      const isOutcomeUnknown = Boolean(
        data?.outcomeUnknown ||
        data?.deliveryStatus === "outcome_unknown" ||
        data?.code === "FEEDBACK_OUTCOME_UNKNOWN"
      );

      if (!resp.ok || !data?.ok) {
        if (draftUnchanged) {
          const { resolvedMailto } = applyRetainedRecovery(
            data,
            isOutcomeUnknown ? "outcome_unknown" : "not_sent",
            isOutcomeUnknown
          );
          const defaultErr = isOutcomeUnknown
            ? `Cannot confirm whether feedback ${safeTicketId || ""} was delivered or saved. Your draft is retained — avoid automatic resend.`.replace(/\s+/g, " ")
            : `Feedback could not be confirmed (${resp.status}). Your draft is preserved.`;
          setStatus(data?.error || defaultErr, "error");
          return {
            ok: false,
            status: resp.status,
            error: data?.error || (isOutcomeUnknown ? "OUTCOME_UNKNOWN" : "FAILED"),
            ticketId: safeTicketId,
            deliveryStatus: data?.deliveryStatus || (isOutcomeUnknown ? "outcome_unknown" : "not_sent"),
            outcomeUnknown: isOutcomeUnknown,
            mailtoUrl: resolvedMailto
          };
        }

        lastReceipt = null;
        retainedTicketId = null;
        updateCounterAndMailto();
        setStatus(
          isOutcomeUnknown
            ? `Cannot confirm whether your earlier feedback ${safeTicketId || ""} was delivered. Your newer edits remain in the form.`.replace(/\s+/g, " ")
            : `Earlier feedback ${safeTicketId || ""} could not be confirmed (${resp.status}). Your newer edits remain in the form.`.replace(/\s+/g, " "),
          "error"
        );
        return {
          ok: false,
          status: resp.status,
          error: data?.error || (isOutcomeUnknown ? "OUTCOME_UNKNOWN" : "FAILED"),
          ticketId: safeTicketId,
          deliveryStatus: data?.deliveryStatus || (isOutcomeUnknown ? "outcome_unknown" : "not_sent"),
          outcomeUnknown: isOutcomeUnknown,
          preservedNewerDraft: true,
          mailtoUrl: mailtoFallbackLink?.href || ""
        };
      }

      if (data.deliveryStatus === "not_sent" || data.deliveryStatus === "outcome_unknown" || (!hasRelay && !hasDb)) {
        if (draftUnchanged) {
          const { resolvedMailto } = applyRetainedRecovery(data, "not_sent", true);
          setStatus(
            `Feedback could not be confirmed as sent or saved. Your draft is retained in this form${safeTicketId ? ` (Ref: ${safeTicketId})` : ""}.`,
            "error"
          );
          return {
            ok: false,
            status: resp.status,
            error: "UNVERIFIED_DELIVERY",
            ticketId: safeTicketId,
            deliveryStatus: data?.deliveryStatus || "not_sent",
            mailtoUrl: resolvedMailto
          };
        }
        lastReceipt = null;
        retainedTicketId = null;
        updateCounterAndMailto();
        setStatus(
          `Earlier feedback ${safeTicketId || ""} could not be verified. Your newer edits remain in the form.`.replace(/\s+/g, " "),
          "error"
        );
        return {
          ok: false,
          status: resp.status,
          error: "UNVERIFIED_DELIVERY",
          ticketId: safeTicketId,
          deliveryStatus: data?.deliveryStatus || "not_sent",
          preservedNewerDraft: true,
          mailtoUrl: mailtoFallbackLink?.href || ""
        };
      }

      if (!draftUnchanged) {
        // User edited draft while submission was in flight: preserve newer unsent draft and update mailto for newer edits.
        lastReceipt = null;
        retainedTicketId = null;
        updateCounterAndMailto();
        setStatus(
          `Earlier feedback ${safeTicketId || ""} was ${hasRelay ? `sent to ${RECIPIENT}` : "saved to the feedback database"}. Your newer edits remain in the form unsent.`.replace(/\s+/g, " "),
          hasRelay ? "success" : "info"
        );
        return {
          ...data,
          preservedNewerDraft: true
        };
      }

      retainedTicketId = null;
      const safeServerMailto = validateServerMailtoUrl(data?.mailtoUrl);
      lastReceipt = {
        ...data,
        mailtoUrl: safeServerMailto || buildClientMailtoHref(safeTicketId)
      };
      messageInput.value = "";
      updateCounterAndMailto();
      if (hasRelay) {
        setStatus(
          `${data.message || `Thank you — feedback ${data.ticketId} was sent to ${RECIPIENT}.`} (Ticket: ${data.ticketId})`,
          "success"
        );
      } else {
        setStatus(
          `${data.message || `Feedback ${data.ticketId} was saved to the MatchLatch feedback database; direct email relay confirmation is unavailable.`} (Ticket: ${data.ticketId})`,
          "info"
        );
      }
      return data;
    } catch {
      if (capturedGeneration !== authGeneration) return null;
      const draftUnchanged = isDraftUnchangedSince(submittedSnapshot);
      if (!draftUnchanged) {
        lastReceipt = null;
        retainedTicketId = null;
      }
      updateCounterAndMailto();
      setStatus(
        draftUnchanged
          ? `Connection lost — cannot confirm whether your feedback was received. Your draft is retained in this form; please avoid immediate duplicate sends.`
          : `Connection lost on your earlier submission — cannot confirm whether it was received. Your newer edits remain in the form.`,
        "error"
      );
      return {
        ok: false,
        status: 0,
        error: "TRANSPORT_OUTCOME_UNKNOWN",
        outcomeUnknown: true,
        preservedNewerDraft: !draftUnchanged
      };
    } finally {
      if (capturedGeneration === authGeneration) {
        submitting = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    }
  }

  function open(initialSurface) {
    ensureModalDom();
    surfaceSelect.value = initialSurface || detectActiveSurface();
    setStatus("", "");
    updateCounterAndMailto();
    backdrop.hidden = false;
    messageInput?.focus?.();
  }

  function close() {
    if (backdrop) backdrop.hidden = true;
  }

  let shortcutsObserverBound = false;

  function ensureProfileShortcut(shortcuts) {
    if (!shortcuts || document.getElementById("profile-feedback-shortcut")) return;
    const btn = el("button", "profile-shortcut profile-shortcut-card");
    btn.type = "button";
    btn.id = "profile-feedback-shortcut";
    const copy = el("span", "profile-shortcut-copy");
    copy.append(
      el("span", "micro-title", "Beta support"),
      el("strong", "", "Send Beta Feedback"),
      el("small", "", `Report a bug or suggestion to ${RECIPIENT}`)
    );
    const arrow = el("span", "profile-shortcut-arrow", "↗");
    btn.append(copy, arrow);
    btn.addEventListener("click", () => open("me"));
    shortcuts.append(btn);
  }

  function attachTriggers() {
    const footerLink = document.getElementById("beta-feedback-trigger");
    if (footerLink && !footerLink.dataset.feedbackBound) {
      footerLink.dataset.feedbackBound = "1";
      footerLink.href = `mailto:${RECIPIENT}?subject=MATCHLATCH%20beta%20feedback`;
      footerLink.addEventListener("click", event => {
        event.preventDefault();
        open();
      });
    }

    const shortcuts = document.getElementById("profile-shortcuts");
    if (shortcuts) {
      ensureProfileShortcut(shortcuts);
      if (!shortcutsObserverBound && typeof MutationObserver === "function") {
        shortcutsObserverBound = true;
        const obs = new MutationObserver(() => {
          ensureProfileShortcut(shortcuts);
        });
        obs.observe(shortcuts, { childList: true });
      }
    }
  }

  window.addEventListener("matchlatch:auth-transition", () => {
    resetDraftForAuthTransition();
  });

  window.addEventListener("matchlatch:auth-user", event => {
    const nextUserId = event?.detail?.user?.id || null;
    if (nextUserId !== currentUserId) {
      currentUserId = nextUserId;
      resetDraftForAuthTransition();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", attachTriggers);
  } else {
    attachTriggers();
  }

  window.MatchlatchFeedback = Object.freeze({
    RECIPIENT,
    open,
    close,
    submitDraft,
    getState: () => ({
      open: Boolean(backdrop && !backdrop.hidden),
      authGeneration,
      draftRevision,
      currentUserId,
      category: categorySelect?.value || "bug",
      surface: surfaceSelect?.value || "studio",
      message: messageInput?.value || "",
      replyEmail: replyEmailInput?.value || "",
      retainedTicketId,
      lastReceipt
    })
  });
})();
