(function () {
  if (typeof document === "undefined") return;

  const SCREEN_MAP = {
    mood: "screen-mood",
    closet: "screen-styles",
    studio: "screen-studio",
    store: "screen-store",
    me: "screen-account"
  };

  const banner = document.createElement("div");
  banner.id = "ml-owner-preview-banner";
  banner.setAttribute("role", "status");
  banner.style.cssText = "position:sticky;top:0;z-index:99999;background:#18181b;color:#fde68a;font:600 12px/1.4 system-ui,sans-serif;padding:8px 12px;text-align:center;border-bottom:2px solid #f59e0b;";
  banner.textContent = "OWNER PREVIEW ONLY (NOT FULL BETA) — LOCAL SHELL ROUTER · AUTH / CATALOG / AI / CAMERA / CHECKOUT / FEEDBACK UNAVAILABLE";
  document.body.prepend(banner);

  // Populate visible Owner Preview Studio panel (satisfies flow-pages.css data-studio-view & #studio-workspace)
  const studioScreen = document.getElementById("screen-studio");
  if (studioScreen) {
    studioScreen.setAttribute("data-studio-view", "preview");
    const ws = document.getElementById("studio-workspace") || studioScreen;
    if (!ws.textContent.trim()) {
      const card = document.createElement("div");
      card.id = "owner-preview-studio-card";
      card.style.cssText = "max-width:640px;margin:24px auto;padding:20px;border:1px solid #d6d0c4;border-radius:12px;background:#fff;color:#1f1e1c;";
      const h = document.createElement("h2");
      h.textContent = "Studio — Owner Preview Only";
      const p = document.createElement("p");
      p.textContent = "AI outfit generation, photo/camera uploads, and live catalog discovery are unavailable in this static Owner Preview shell.";
      card.appendChild(h);
      card.appendChild(p);
      ws.appendChild(card);
    }
  }

  // Ensure every screen has truthful nonempty unavailable copy
  for (const [key, id] of Object.entries(SCREEN_MAP)) {
    const sec = document.getElementById(id);
    if (sec && !sec.textContent.trim()) {
      const note = document.createElement("p");
      note.className = "owner-preview-unavailable-note";
      note.textContent = key.toUpperCase() + " — Unavailable in Owner Preview (no live auth, catalog, or persistence).";
      sec.appendChild(note);
    }
  }

  // Disable nonfunctional data-entry controls & non-dock buttons
  document.querySelectorAll("input, textarea, select").forEach((el) => {
    el.disabled = true;
    el.setAttribute("aria-disabled", "true");
  });
  document.querySelectorAll("button:not(.dock-link)").forEach((btn) => {
    btn.disabled = true;
    btn.setAttribute("aria-disabled", "true");
    btn.title = "Unavailable in Owner Preview";
  });

  function activatePage(pageKey) {
    const activeKey = SCREEN_MAP[pageKey] ? pageKey : "studio";
    const targetId = SCREEN_MAP[activeKey];

    document.querySelectorAll('[id^="screen-"]').forEach((sec) => {
      const show = sec.id === targetId;
      sec.hidden = !show;
      sec.style.display = show ? "" : "none";
      sec.setAttribute("aria-hidden", show ? "false" : "true");
    });

    document.querySelectorAll(".dock-link[data-page]").forEach((btn) => {
      const selected = btn.dataset.page === activeKey;
      if (selected) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
      btn.classList.toggle("active", selected);
    });
  }

  // Wire brand back to Studio
  document.querySelectorAll(".brand, .brand-mark, [data-brand]").forEach((b) => {
    b.addEventListener("click", (ev) => {
      ev.preventDefault();
      activatePage("studio");
    });
  });

  document.querySelectorAll(".dock-link[data-page]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      activatePage(btn.dataset.page);
    });
    btn.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        activatePage(btn.dataset.page);
      }
    });
  });

  activatePage("studio");
})();
