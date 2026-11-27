// Same-origin ESM loader for pinned @supabase/supabase-js@2.119.2 (SEC-02).
// Eliminates mutable third-party CDN imports under strict script-src 'self'.
let loadPromise = null;

function ensureLoaded() {
  if (typeof globalThis.supabase?.createClient === "function") {
    return Promise.resolve(globalThis.supabase);
  }
  if (!loadPromise) {
    loadPromise = new Promise((resolve, reject) => {
      if (typeof document === "undefined") {
        reject(new Error("Browser document unavailable for vendored Supabase client."));
        return;
      }
      const existing = document.querySelector('script[data-ml-vendor="supabase-umd"]');
      if (existing) {
        existing.addEventListener("load", () => resolve(globalThis.supabase), { once: true });
        existing.addEventListener("error", () => reject(new Error("Failed to load vendored Supabase client.")), { once: true });
        return;
      }
      const script = document.createElement("script");
      script.src = "/vendor/supabase.umd.js";
      script.async = true;
      script.dataset.mlVendor = "supabase-umd";
      script.onload = () => {
        if (typeof globalThis.supabase?.createClient === "function") {
          resolve(globalThis.supabase);
        } else {
          reject(new Error("Vendored Supabase bundle loaded without createClient."));
        }
      };
      script.onerror = () => reject(new Error("Failed to load vendored Supabase client."));
      (document.head || document.documentElement).appendChild(script);
    });
  }
  return loadPromise;
}

const mod = await ensureLoaded();
export const createClient = mod.createClient;
export default mod;
