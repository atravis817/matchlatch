// Source-only Netlify fail-closed synthetic adapter (MSG-075)
export const DEFAULT_REVIEWED_NONPRODUCTION_CUSTOMER_TARGET_BINDING = null;
export const ALLOWED_DEPLOY_CONTEXTS = new Set(["deploy-preview"]);

export const config = {
  path: [
    "/api/auth-config",
    "/api/capabilities",
    "/api/catalog",
    "/api/style",
    "/api/analyze",
    "/api/commerce",
    "/api/admin-summary",
    "/api/feedback",
    "/api/catalog-refresh",
    "/api/savings",
    "/api/*"
  ]
};

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

export default async function handler(request, context) {
  const deploy = context && typeof context.deploy === "object" ? context.deploy : null;
  const deployCtx = deploy && typeof deploy.context === "string" ? deploy.context : "";
  if (!deploy || deploy.published !== false || !ALLOWED_DEPLOY_CONTEXTS.has(deployCtx)) {
    return json({ ok: false, error: "DEPLOY_CONTEXT_OR_PUBLISHED_DENIED" }, 403);
  }

  const url = new URL(request.url);
  if (url.pathname.startsWith("/.netlify/functions/")) {
    return json({ ok: false, error: "DIRECT_FUNCTION_URL_DENIED" }, 403);
  }

  if (request.method === "GET" && url.pathname === "/api/auth-config") {
    return json({
      ok: true,
      enabled: false,
      configured: false,
      url: null,
      publishableKey: null
    }, 200);
  }

  if (request.method === "GET" && url.pathname === "/api/catalog" && url.searchParams.get("mode") === "capabilities") {
    return json({
      ok: true,
      simulated: true,
      catalogEnabled: false,
      checkoutEnabled: false,
      paidAiEnabled: false,
      authEnabled: false,
      dataBinding: DEFAULT_REVIEWED_NONPRODUCTION_CUSTOMER_TARGET_BINDING
    }, 200);
  }

  return json({
    ok: false,
    simulated: true,
    paidAiEnabled: false,
    checkoutEnabled: false,
    dataBinding: DEFAULT_REVIEWED_NONPRODUCTION_CUSTOMER_TARGET_BINDING,
    error: "NETLIFY_SYNTHETIC_PREVIEW_DISABLED"
  }, 503);
}
