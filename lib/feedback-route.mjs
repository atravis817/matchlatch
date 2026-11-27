import { randomBytes } from "node:crypto";
import { clean, json, session } from "./catalog-server.mjs";
import { allowRequest } from "./request-limits.mjs";
import { resolveServerServiceCustomerTarget } from "./customer-target-selector.mjs";

export const FEEDBACK_RECIPIENT = "support@matchlatch.company";
export const ALLOWED_CATEGORIES = Object.freeze(["bug", "styling", "store", "closet", "general"]);
export const ALLOWED_SURFACES = Object.freeze(["mood", "closet", "studio", "store", "me", "other"]);

const ALLOWED_KEYS = new Set(["category", "surface", "message", "replyEmail", "pageUrl"]);
const EMAIL_RE = /^[^\s@<>()[\]\\.,;:"']+(?:\.[^\s@<>()[\]\\.,;:"']+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const CARD_PAN_RE = /\b(?:\d[ -]*?){13,19}\b/;

function sanitizeMultiline(value, max = 2000) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
}

export function generateFeedbackTicketId(now = new Date()) {
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const rand = randomBytes(4).toString("hex").toUpperCase();
  return `ML-FB-${yyyy}${mm}${dd}-${rand}`;
}

export function buildFeedbackMailtoUrl({ ticketId, category, surface, message, replyEmail }) {
  const subject = `[MATCHLATCH Feedback ${ticketId}] (${category} · ${surface})`;
  const lines = [
    `Ticket ID: ${ticketId}`,
    `To: ${FEEDBACK_RECIPIENT}`,
    `Category: ${category}`,
    `Surface: ${surface}`,
    ...(replyEmail ? [`Reply-To: ${replyEmail}`] : []),
    "",
    message
  ];
  return (
    `mailto:${FEEDBACK_RECIPIENT}?subject=` +
    encodeURIComponent(subject) +
    "&body=" +
    encodeURIComponent(lines.join("\n"))
  );
}

export function validateFeedbackInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Invalid feedback payload.", status: 400 };
  }
  for (const key of Object.keys(body)) {
    if (!ALLOWED_KEYS.has(key)) {
      return { error: `Unsupported field: ${clean(key, 40)}.`, status: 400 };
    }
  }

  const category = clean(body.category, 32).toLowerCase();
  if (!ALLOWED_CATEGORIES.includes(category)) {
    return { error: "Choose a valid feedback category.", status: 422 };
  }

  const surface = clean(body.surface || "studio", 32).toLowerCase();
  if (!ALLOWED_SURFACES.includes(surface)) {
    return { error: "Choose a valid app destination.", status: 422 };
  }

  const rawMessage = typeof body.message === "string" ? body.message : "";
  const message = sanitizeMultiline(rawMessage, 2000);
  if (message.length < 10) {
    return { error: "Please enter at least 10 characters describing your feedback.", status: 422 };
  }
  if (rawMessage.trim().length > 2000) {
    return { error: "Feedback message must be 2,000 characters or fewer.", status: 422 };
  }
  if (CARD_PAN_RE.test(message)) {
    return { error: "Do not include payment card numbers in feedback.", status: 400 };
  }

  let replyEmail = null;
  if (body.replyEmail !== undefined && body.replyEmail !== null && String(body.replyEmail).trim() !== "") {
    const candidateEmail = clean(body.replyEmail, 254);
    if (candidateEmail.length > 254 || !EMAIL_RE.test(candidateEmail)) {
      return { error: "Enter a valid reply email address or leave it blank.", status: 422 };
    }
    replyEmail = candidateEmail;
  }

  return {
    ok: true,
    value: {
      category,
      surface,
      message,
      replyEmail
    }
  };
}

async function resolveOptionalAccount(request, sessionResolver, reviewedBinding) {
  try {
    if (sessionResolver === session && reviewedBinding !== undefined) {
      return await session(request, { reviewedBinding });
    }
    return await sessionResolver(request);
  } catch {
    return null;
  }
}

function classifyHttpFailureOutcome(resp, prefix) {
  const status = resp?.status;
  if (!Number.isInteger(status) || status === 408 || status >= 500) {
    return {
      outcome: "unknown",
      status: Number.isInteger(status) ? status : null,
      reason: Number.isInteger(status)
        ? `${prefix}_http_${status}_outcome_unknown`
        : `${prefix}_invalid_response_outcome_unknown`
    };
  }
  return {
    outcome: "rejected",
    status,
    reason: `${prefix}_http_${status}`
  };
}

async function tryPersistFeedbackRow(row, { env = process.env, fetcher = fetch, reviewedBinding } = {}) {
  const anyDbConfigPresent = Boolean(
    (typeof env?.MATCHLATCH_SUPABASE_URL === "string" && env.MATCHLATCH_SUPABASE_URL !== "") ||
      (typeof env?.SUPABASE_URL === "string" && env.SUPABASE_URL !== "") ||
      (typeof env?.SUPABASE_SERVICE_ROLE_KEY === "string" && env.SUPABASE_SERVICE_ROLE_KEY !== "") ||
      (typeof env?.MATCHLATCH_SUPABASE_SERVICE_ROLE_KEY === "string" && env.MATCHLATCH_SUPABASE_SERVICE_ROLE_KEY !== "")
  );
  const target = resolveServerServiceCustomerTarget(
    "feedback_write",
    env,
    reviewedBinding !== undefined ? { reviewedBinding } : undefined
  );
  if (!target.ok) {
    return {
      outcome: "unconfigured",
      persisted: false,
      attempted: false,
      reason: anyDbConfigPresent ? `db_target_${target.reason}` : "db_not_configured"
    };
  }
  try {
    const resp = await fetcher(`${target.url}/rest/v1/matchlatch_feedback_submissions`, {
      method: "POST",
      headers: {
        apikey: target.serviceKey,
        Authorization: `Bearer ${target.serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal"
      },
      body: JSON.stringify(row),
      redirect: "error",
      signal: AbortSignal.timeout(5000)
    });
    if (resp && resp.ok === true) {
      return { outcome: "confirmed", persisted: true, attempted: true, status: resp.status };
    }
    const classified = classifyHttpFailureOutcome(resp, "db");
    return { ...classified, persisted: false, attempted: true };
  } catch {
    return { outcome: "unknown", persisted: false, attempted: true, reason: "db_transport_outcome_unknown" };
  }
}

async function tryDispatchSupportEmail(ticket, { env = process.env, fetcher = fetch } = {}) {
  const rawKey =
    typeof env.RESEND_API_KEY === "string" && env.RESEND_API_KEY.length > 0
      ? env.RESEND_API_KEY
      : typeof env.MATCHLATCH_FEEDBACK_RESEND_KEY === "string"
        ? env.MATCHLATCH_FEEDBACK_RESEND_KEY
        : "";
  const resendKey = rawKey.trim();
  const fromEmail = env.MATCHLATCH_FEEDBACK_FROM_EMAIL || "MATCHLATCH Beta <feedback@matchlatch.company>";
  if (!resendKey) {
    return { outcome: "unconfigured", dispatched: false, attempted: false, reason: "mailbox_relay_not_configured" };
  }
  try {
    const resp = await fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [FEEDBACK_RECIPIENT],
        ...(ticket.replyEmail ? { reply_to: ticket.replyEmail } : {}),
        subject: `[MATCHLATCH Feedback ${ticket.ticketId}] (${ticket.category} · ${ticket.surface})`,
        text: [
          `Ticket ID: ${ticket.ticketId}`,
          `Recipient: ${FEEDBACK_RECIPIENT}`,
          `Category: ${ticket.category}`,
          `Surface: ${ticket.surface}`,
          `Authenticated User ID: ${ticket.userId || "guest"}`,
          `Reply-To: ${ticket.replyEmail || "none provided"}`,
          `Submitted At: ${ticket.submittedAt}`,
          "",
          ticket.message
        ].join("\n")
      }),
      redirect: "error",
      signal: AbortSignal.timeout(6000)
    });
    if (resp && resp.ok === true) {
      return { outcome: "confirmed", dispatched: true, attempted: true, status: resp.status };
    }
    const classified = classifyHttpFailureOutcome(resp, "relay");
    return { ...classified, dispatched: false, attempted: true };
  } catch {
    return { outcome: "unknown", dispatched: false, attempted: true, reason: "relay_transport_outcome_unknown" };
  }
}

export async function handleFeedbackSubmission(
  request,
  { env = process.env, fetcher = fetch, sessionResolver = session, now = () => new Date(), reviewedBinding } = {}
) {
  if (env.VERCEL_ENV !== "preview") {
    return json({ error: "Not found" }, 404);
  }
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "Cross-origin feedback submission denied." }, 403);
  }
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return json({ error: "JSON content-type required." }, 415);
  }
  if (!allowRequest(request, "feedback", 10)) {
    return json({ error: "Too many feedback submissions. Please wait a minute and try again." }, 429);
  }

  let raw = "";
  try {
    raw = await request.text();
  } catch {
    return json({ error: "Invalid request body." }, 400);
  }
  if (raw.length > 8192) {
    return json({ error: "Feedback payload too large." }, 413);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON payload." }, 400);
  }

  const validation = validateFeedbackInput(parsed);
  if (!validation.ok) {
    return json({ error: validation.error }, validation.status);
  }

  const account = await resolveOptionalAccount(request, sessionResolver, reviewedBinding);
  const currentNow = now();
  const ticketId = generateFeedbackTicketId(currentNow);
  const submittedAt = currentNow.toISOString();
  const { category, surface, message, replyEmail } = validation.value;

  const emailDispatch = await tryDispatchSupportEmail(
    {
      ticketId,
      category,
      surface,
      message,
      replyEmail,
      userId: account?.user?.id || null,
      submittedAt
    },
    { env, fetcher }
  );

  // Use SQL-constrained durable status when persisting unconfirmed-relay rows; never claim an active background queue.
  const rowDeliveryStatus = emailDispatch.outcome === "confirmed"
    ? "dispatched_to_support_mailbox"
    : "relay_deferred";

  const dbPersist = await tryPersistFeedbackRow(
    {
      ticket_id: ticketId,
      user_id: account?.user?.id || null,
      recipient: FEEDBACK_RECIPIENT,
      category,
      surface,
      message,
      reply_email: replyEmail,
      delivery_status: rowDeliveryStatus,
      created_at: submittedAt
    },
    { env, fetcher, ...(reviewedBinding !== undefined ? { reviewedBinding } : {}) }
  );

  const mailtoUrl = buildFeedbackMailtoUrl({
    ticketId,
    category,
    surface,
    message,
    replyEmail
  });

  const relayOutcome = emailDispatch.outcome;
  const databaseOutcome = dbPersist.outcome;
  const outcomeUnknown = relayOutcome === "unknown" || databaseOutcome === "unknown";
  const dispatchedByEmailRelay = relayOutcome === "confirmed";
  const persistedInDatabase = databaseOutcome === "confirmed";
  const authenticatedUser = Boolean(account?.user?.id);

  if (dispatchedByEmailRelay) {
    let messageText = `Thank you — feedback ${ticketId} was sent to ${FEEDBACK_RECIPIENT}.`;
    if (persistedInDatabase) {
      messageText = `Thank you — feedback ${ticketId} was sent to ${FEEDBACK_RECIPIENT} and saved.`;
    } else if (databaseOutcome === "unknown") {
      messageText = `Thank you — feedback ${ticketId} was sent to ${FEEDBACK_RECIPIENT}. Database backup confirmation could not be verified; please do not resend.`;
    }
    return json(
      {
        ok: true,
        ticketId,
        recipient: FEEDBACK_RECIPIENT,
        category,
        surface,
        deliveryStatus: "dispatched_to_support_mailbox",
        relayOutcome,
        databaseOutcome,
        outcomeUnknown,
        persistedInDatabase,
        dispatchedByEmailRelay: true,
        ...(persistedInDatabase ? {} : { databaseReason: dbPersist.reason }),
        authenticatedUser,
        submittedAt,
        mailtoUrl,
        message: messageText
      },
      201
    );
  }

  if (persistedInDatabase) {
    let savedMessage = `Feedback ${ticketId} was saved to the MatchLatch feedback database; direct email relay to ${FEEDBACK_RECIPIENT} is not configured right now.`;
    if (relayOutcome === "unknown") {
      savedMessage = `Feedback ${ticketId} is saved in the MatchLatch feedback database. We cannot confirm whether the immediate email copy to ${FEEDBACK_RECIPIENT} also completed — please do not send a duplicate email.`;
    } else if (relayOutcome === "rejected") {
      savedMessage = `Feedback ${ticketId} was saved to the MatchLatch feedback database; direct email relay returned an HTTP rejection (${emailDispatch.reason}).`;
    }
    return json(
      {
        ok: true,
        ticketId,
        recipient: FEEDBACK_RECIPIENT,
        category,
        surface,
        deliveryStatus: "relay_deferred",
        relayOutcome,
        databaseOutcome,
        outcomeUnknown,
        persistedInDatabase: true,
        dispatchedByEmailRelay: false,
        relayReason: emailDispatch.reason,
        authenticatedUser,
        submittedAt,
        mailtoUrl,
        message: savedMessage
      },
      202
    );
  }

  if (outcomeUnknown) {
    return json(
      {
        ok: false,
        code: "FEEDBACK_OUTCOME_UNKNOWN",
        ticketId,
        recipient: FEEDBACK_RECIPIENT,
        category,
        surface,
        deliveryStatus: "outcome_unknown",
        relayOutcome,
        databaseOutcome,
        outcomeUnknown: true,
        persistedInDatabase: false,
        dispatchedByEmailRelay: false,
        relayReason: emailDispatch.reason,
        databaseReason: dbPersist.reason,
        authenticatedUser,
        submittedAt,
        mailtoUrl,
        error: `We cannot confirm whether feedback ${ticketId} was delivered or saved because a service connection failed before confirmation (${emailDispatch.reason}; ${dbPersist.reason}). Your draft and ticket reference (${ticketId}) are retained in the form — do not automatically resend, as ${ticketId} may already have been received.`
      },
      502
    );
  }

  if (relayOutcome === "rejected" || databaseOutcome === "rejected") {
    return json(
      {
        ok: false,
        code: "FEEDBACK_DELIVERY_REJECTED",
        ticketId,
        recipient: FEEDBACK_RECIPIENT,
        category,
        surface,
        deliveryStatus: "delivery_rejected",
        relayOutcome,
        databaseOutcome,
        outcomeUnknown: false,
        persistedInDatabase: false,
        dispatchedByEmailRelay: false,
        relayReason: emailDispatch.reason,
        databaseReason: dbPersist.reason,
        authenticatedUser,
        submittedAt,
        mailtoUrl,
        error: `Feedback ${ticketId} could not be confirmed delivered because upstream delivery returned an HTTP rejection (${emailDispatch.reason}; ${dbPersist.reason}). Your draft and ticket reference (${ticketId}) are retained — if you follow up via email to ${FEEDBACK_RECIPIENT}, keep reference ${ticketId} in the subject.`
      },
      503
    );
  }

  return json(
    {
      ok: false,
      code: "FEEDBACK_NOT_SENT",
      ticketId,
      recipient: FEEDBACK_RECIPIENT,
      category,
      surface,
      deliveryStatus: "not_sent",
      relayOutcome,
      databaseOutcome,
      outcomeUnknown: false,
      persistedInDatabase: false,
      dispatchedByEmailRelay: false,
      relayReason: emailDispatch.reason,
      databaseReason: dbPersist.reason,
      authenticatedUser,
      submittedAt,
      mailtoUrl,
      error: `Feedback ${ticketId} was not sent because neither email relay nor feedback storage is configured in this environment. Your draft is preserved — use "Open email draft to ${FEEDBACK_RECIPIENT}" below to send it with reference ${ticketId}.`
    },
    503
  );
}

export async function POST(request, options) {
  return handleFeedbackSubmission(request, options);
}

export function GET(_request, { env = process.env } = {}) {
  if (env.VERCEL_ENV !== "preview") {
    return json({ error: "Not found" }, 404);
  }
  return json({ error: "Method not allowed", recipient: FEEDBACK_RECIPIENT }, 405);
}
