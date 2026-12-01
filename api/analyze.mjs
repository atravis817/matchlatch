import {paidAIUnavailable} from '../lib/ai-accounting-gate.mjs';
import { timingSafeEqual } from "node:crypto";
import { clean as cleanText, session } from "../lib/catalog-server.mjs";
import { allowRequest } from "../lib/request-limits.mjs";
import { rpc } from "../scripts/awin-bulk.mjs";

const APPROVED_MODEL = "gpt-5.4-mini";
const MODEL = process.env.OPENAI_MODEL || APPROVED_MODEL;
const LIMIT = 2_400_000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function authorized(received, expected) {
  if (typeof received !== "string" || received.length > 256) return false;
  const a = Buffer.from(received, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

const itemSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    label: { type: "string" },
    category: { type: "string" },
    color: { type: "string" },
    details: { type: "string" }
  },
  required: ["label", "category", "color", "details"]
};
const pieceSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    type: { type: "string" },
    slot: { type: "string", enum: ["hat","scarf","jacket","shirt","watch","belt","pants","socks","shoes"] },
    color: { type: "string" },
    description: { type: "string" },
    searchQuery: { type: "string" }
  },
  required: ["type", "slot", "color", "description", "searchQuery"]
};
const schema = {
  type: "object",
  additionalProperties: false,
  properties: {
    item: itemSchema,
    styleNotes: { type: "string" },
    pieces: { type: "array", items: pieceSchema }
  },
  required: ["item", "styleNotes", "pieces"]
};

export async function POST(request) {
  if (process.env.VERCEL_ENV !== "preview") {
    return json({ error: "Preview photo styling is disabled outside preview deployments." }, 403);
  }
  const hold=paidAIUnavailable();
  if(hold)return json({error:hold.message,code:hold.code,aiProcessing:false,model:null},hold.status);
  if (process.env.MATCHLATCH_SHOPIFY_FIRST_PHASE === "true") {
    return json({ error: "Photo styling is unavailable right now." }, 403);
  }

  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "Cross-origin requests are not allowed." }, 403);
  }

  if (!allowRequest(request, "analyze", 6)) {
    return json({ error: "Too many photo analysis requests. Please wait a minute and try again." }, 429);
  }

  const apiKey = process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY;
  const betaCode = process.env.MATCHLATCH_BETA_CODE;
  if (!apiKey || !betaCode || betaCode.length < 16) {
    const missing = [
      ...(!apiKey ? ["MATCHLATCH_PREVIEW_OPENAI_API_KEY"] : []),
      ...(!betaCode || betaCode.length < 16 ? ["MATCHLATCH_BETA_CODE (at least 16 characters)"] : [])
    ];
    return json({
      error: "AI_NOT_CONFIGURED",
      message: "Vercel configuration missing or incomplete: " + missing.join("; ") + ". Set it for Preview, then redeploy."
    }, 503);
  }
  const activeModel = process.env.OPENAI_MODEL || APPROVED_MODEL;
  if (activeModel !== APPROVED_MODEL) {
    return json({
      error: "AI_MODEL_NOT_APPROVED",
      message: "The configured model is not approved for the metered preview budget."
    }, 503);
  }

  const account = await session(request);
  if (!account?.user?.id) {
    return json({ error: "Sign in with a non-anonymous account to use AI styling." }, 401);
  }

  let input;
  try {
    const raw = await request.text();
    if (raw.length > LIMIT) return json({ error: "Photo is too large. Try a smaller photo." }, 413);
    input = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid request." }, 400);
  }

  if (!authorized(input?.betaCode, betaCode)) {
    return json({ error: "BETA_ACCESS_DENIED", message: "The private beta access code is incorrect." }, 403);
  }

  if (input?.consent !== true) {
    return json({ error: "Explicit photo consent is required before analysis." }, 400);
  }

  const image = input?.image;
  if (typeof image !== "string" ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image) ||
      image.length > 2_200_000) {
    return json({ error: "Please select a valid photo." }, 400);
  }

  const prefs = input?.profile && typeof input.profile === "object" ? input.profile : {};
  const clean = (value, max = 100) => cleanText(value, max);
  const budget = Math.max(25, Math.min(10000, Number(prefs.budget) || 200));
  const prompt = [
    "You are MATCHLATCH, a practical personal stylist.",
    "Analyze the attached clothing or accessory photo, using only visible clothing details.",
    "Return JSON matching the provided schema. 'pieces' MUST have exactly three entries.",
    "For item: describe the main garment or accessory. If the image contains many garments, pick the clearest piece.",
    "For pieces: recommend exactly three wearable complementary products, with concise search queries.",
    "PERSONAL CURATION IS ALWAYS THE FIRST OBJECTIVE. Respect all explicit shopper-set preferences and prohibitions in their notes, selected style direction, silhouette, fit, occasion, palette, coordination, climate, sizing and budget. Never knowingly contradict them for a retailer promotion.",
    "Your three suggestions must be personally appropriate and cohesive. Better to suggest a precise query with no available results than a wrong-style item, discounted item, paid-placement item or affiliate-sponsored substitute.",
    "This stage generates desired garments, never retailer offers. Do NOT reason about or prioritize discounts, coupon codes, sale percentages, advertiser payments, affiliate commission or sponsored placement. Savings are considered only AFTER verified suitable products have been found.",
    "Do not duplicate the photographed item's category unless layering makes sense.",
    "Style expression: " + clean(prefs.look) + ". Fit preference: " + clean(prefs.fit) + ".",
    "Style direction: " + clean(prefs.aesthetic || "No preference") + ". Color palette: " + clean(prefs.palette || "No preference") + ".",
    "Coordination preference: " + clean(prefs.coordination || "Balance / let AI decide") + ". Weather/season: " + clean(prefs.climate || "Any season") + ".",
    "Occasion: " + clean(prefs.occasion) + ". Total shopping target for three additional pieces: $" + budget + ".",
    "The following are user-entered sizes and sizing-system preferences, not verified fits. Use category-specific systems independent of gender expression:",
    "Preferred apparel sizing category: " + clean(prefs.sizeAudience || "Unisex") + ".",
    "Tops and jackets: " + clean(prefs.topSystem || "Unisex alpha") + " " + clean(prefs.topSize || "unspecified") + ".",
    "Bottoms: " + clean(prefs.bottomSystem || "Unisex alpha") + " " + clean(prefs.bottomSize || "unspecified") + "; waist (inches): " + clean(prefs.waist || "unspecified") + "; inseam (inches): " + clean(prefs.inseam || "unspecified") + ".",
    "Dresses and one-pieces: " + clean(prefs.dressSystem || "Unisex alpha") + " " + clean(prefs.dressSize || "unspecified") + ".",
    "Suit jacket / blazer: " + clean(prefs.suitJacketSystem || "unspecified") + " " + clean(prefs.suitJacketSize || "unspecified") + "; chest measurement (inches): " + clean(prefs.suitChest || "unspecified") + "; jacket length: " + clean(prefs.suitJacketLength || "unspecified") + "; sleeve measurement (inches): " + clean(prefs.suitSleeve || "unspecified") + ".",
    "Suit pants / trousers: " + clean(prefs.suitPantSystem || "unspecified") + " " + clean(prefs.suitPantSize || "unspecified") + "; waist (inches): " + clean(prefs.suitPantWaist || "unspecified") + "; inseam (inches): " + clean(prefs.suitPantInseam || "unspecified") + ".",
    "For suits, consider the jacket and trouser sizes separately, even when an ensemble is sold as one set. Do not assume a drop size, automatic jacket-to-pants conversion, or fit from stated chest/waist measurements.",
    "Use up to 6XL in apparel categories when the user selects a corresponding letter size, but never claim a retailer carries that size without live inventory evidence.",
    "Sneakers, shoes and boots: " + clean(prefs.shoeSystem || "unspecified") + " " + clean(prefs.shoeSize || "unspecified") + "; shoe width: " + clean(prefs.shoeWidth || "unspecified") + ".",
    "Hats and caps: " + clean(prefs.hatSystem || "unspecified") + " " + clean(prefs.hatSize || "unspecified") + ".",
    "Belts: " + clean(prefs.beltSystem || "unspecified") + " " + clean(prefs.beltSize || "unspecified") + ". Gloves: " + clean(prefs.gloveSize || "unspecified") + ". Rings: " + clean(prefs.ringSystem || "unspecified") + " " + clean(prefs.ringSize || "unspecified") + ".",
    "For EACH of the three complementary pieces, use one exact shopping category slot: hat, scarf, jacket, shirt, watch, belt, pants, socks or shoes. Use a different slot for each complementary piece and do not repeat the starting-photo category.",
    "For EACH complementary piece, set color to one specific garment color (e.g. navy, black, camel, olive) or an empty string if it cannot be specified. Do not use aesthetic palette labels as literal SKU colors.",
    "For EACH complementary piece, write a concise searchQuery combining garment description, suggested color and aesthetic. These are query suggestions, NOT confirmed offers or stock.",
    "Respect specified sizing in descriptions and shopping search queries for relevant categories only. Never infer sizes from a photo, assume a cross-brand conversion, or claim availability or guaranteed fit. Sizing labels are retailer-specific.",
    "Other preferences: " + clean(prefs.notes, 260) + ".",
    "Coordinate colors and realistic clothing. Be specific and useful.",
    "Do not infer demographic or sensitive traits of any person pictured.",
    "Do not claim a specific brand, product identification, price, store, discount, stock, or exact match unless clearly evident from photo.",
    "You are generating search suggestions, not checking live retailer inventory. Never fabricate products or links.",
    "Use concise labels, style notes, descriptions and shopping search phrases."
  ].join("\n");

  if (Buffer.byteLength(prompt, "utf8") > 12000) {
    return json({ error: "Styling prompt exceeds approved budget." }, 400);
  }

  let reserve;
  try {
    reserve = await rpc("matchlatch_ai_reserve", { p_user: account.user.id }, { retries: 0, signal: request.signal });
  } catch {
    return json({ error: "AI usage metering is unavailable. Photo analysis was not started." }, 503);
  }
  const reservation = Array.isArray(reserve) ? reserve[0] : reserve;
  if (reservation?.allowed === false) {
    return json({
      error: "AI_USAGE_LIMITED",
      reason: reservation?.reason || "AI usage limit reached.",
      message: "Photo analysis is currently limited by the preview usage budget."
    }, 429);
  }
  const validUsageId = typeof reservation?.usage_id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reservation.usage_id);
  if (reservation?.allowed !== true || !validUsageId) {
    return json({
      error: "AI_ACCOUNTING_INVALID",
      message: "AI usage reservation could not be confirmed. Photo analysis was not started."
    }, 503);
  }

  const settle = async (outcome, inputTokens = 0, outputTokens = 0) => {
    try {
      const res = await rpc("matchlatch_ai_meter", {
        p_id: reservation.usage_id,
        p_input: inputTokens,
        p_output: outputTokens,
        p_outcome: outcome
      }, { retries: 0 });
      const row = Array.isArray(res) ? res[0] : res;
      return Boolean(row && typeof row === "object" && !Array.isArray(row) && row?.settled === true);
    } catch {
      console.error("MATCHLATCH AI usage settlement failed");
      return false;
    }
  };
  if (typeof reservation.alert !== "boolean") {
    await settle("invalid_reserve_contract", 0, 0);
    return json({
      error: "AI_ACCOUNTING_INVALID",
      message: "AI usage reservation alert state could not be confirmed. Photo analysis was not started."
    }, 503);
  }
  if (reservation.alert !== false) {
    console.warn("Development AI budget alert: reserved usage reached $3 — halting photo analysis for reconciliation");
    await settle("halted_budget_alert", 0, 0);
    return json({
      error: "AI_BUDGET_ALERT_HALT",
      message: "Development AI budget alert ($3) reached; paused for reconciliation."
    }, 503);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  let response;
  try {
    response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": "Bearer " + apiKey
      },
      body: JSON.stringify({
        model: activeModel || MODEL,
        reasoning: { effort: "none" },
        store: false,
        input: [{
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            { type: "input_image", image_url: image, detail: "low" }
          ]
        }],
        text: {
          format: {
            type: "json_schema",
            name: "matchlatch_look",
            strict: true,
            schema
          }
        },
        max_output_tokens: 1700
      }),
      signal: controller.signal
    });
  } catch (error) {
    await settle("request_failed", 0, 0);
    console.error("MATCHLATCH OpenAI request failed:", error?.name || "Unknown");
    return json({ error: "The vision engine could not connect. Try again later or use Guided Styling." }, 502);
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    await settle("http_" + response.status, 0, 0);
    console.error("MATCHLATCH OpenAI HTTP status:", response.status);
    const message = response.status === 429
      ? "AI usage is temporarily limited. Check API credits or try again later."
      : response.status === 401
        ? "OpenAI rejected the configured API key. Check it in Vercel settings."
        : "The vision engine is unavailable right now. Try Guided Styling instead.";
    return json({ error: message }, 502);
  }

  try {
    const result = await response.json();
    const inputTokens = Number(result?.usage?.input_tokens);
    const outputTokens = Number(result?.usage?.output_tokens);
    const output = (result.output || [])
      .filter(x => x.type === "message")
      .flatMap(x => x.content || [])
      .filter(x => x.type === "output_text")
      .map(x => x.text || "")
      .join("");
    if (!output) {
      await settle("empty_output", Number.isFinite(inputTokens) ? inputTokens : 0, Number.isFinite(outputTokens) ? outputTokens : 0);
      return json({ error: "The AI returned an empty response. Try again." }, 502);
    }
    const parsed = JSON.parse(output);
    if (!parsed.item || !Array.isArray(parsed.pieces) || parsed.pieces.length !== 3) {
      await settle("invalid_schema", Number.isFinite(inputTokens) ? inputTokens : 0, Number.isFinite(outputTokens) ? outputTokens : 0);
      return json({ error: "The outfit response was incomplete. Try again." }, 502);
    }
    if (!Number.isInteger(inputTokens) || inputTokens <= 0 || !Number.isInteger(outputTokens) || outputTokens <= 0) {
      await settle("unmetered_usage_retained", 0, 0);
      return json({ error: "AI usage metering did not return valid token counts. Photo analysis remained capped at the reserved budget." }, 503);
    }
    const settledOk = await settle("completed", inputTokens, outputTokens);
    if (!settledOk) {
      return json({ error: "AI usage settlement could not be confirmed. Photo analysis result withheld." }, 503);
    }
    return json({
      mode: "ai",
      item: {
        label: clean(parsed.item.label, 100),
        category: clean(parsed.item.category, 50),
        color: clean(parsed.item.color, 50),
        details: clean(parsed.item.details, 260)
      },
      styleNotes: clean(parsed.styleNotes, 320),
      pieces: parsed.pieces.map(p => ({
        type: clean(p.type, 55),
        slot: p.slot,
        color: clean(p.color, 40),
        description: clean(p.description, 160),
        searchQuery: clean(p.searchQuery, 180)
      }))
    });
  } catch (error) {
    await settle("parse_failed", 0, 0);
    console.error("MATCHLATCH parsing error:", error?.name || "Unknown");
    return json({ error: "The vision engine returned an unexpected result. Try again." }, 502);
  }
}

export function GET(request) {
  if (process.env.VERCEL_ENV !== "preview") return json({ error: "Not found" }, 404);
  if (request && !allowRequest(request, "analyze-status", 20)) return json({ error: "Rate limited" }, 429);
  const hold=paidAIUnavailable();
  if(hold)return json({status:"accounting_unavailable",code:hold.code,message:hold.message,ready:false,aiProcessing:false},hold.status);
  const keyReady = Boolean(process.env.MATCHLATCH_PREVIEW_OPENAI_API_KEY);
  const betaReady = Boolean(process.env.MATCHLATCH_BETA_CODE && process.env.MATCHLATCH_BETA_CODE.length >= 16);
  const modelApproved = (process.env.OPENAI_MODEL || APPROVED_MODEL) === APPROVED_MODEL;
  return json({
    status: keyReady && betaReady && modelApproved ? "ready" : "configuration_needed",
    provider: "openai",
    openaiKeyPresent: keyReady,
    betaCodePresentAndLongEnough: betaReady,
    modelApproved,
    note: "Presence checks only. Secret values are never returned. API credit and model access are not verified by this check."
  });
}
