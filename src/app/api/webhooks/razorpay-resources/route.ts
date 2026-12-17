import { recordInbound, settleInbound } from "@/lib/integrations/inbox";
import { secretOr } from "@/lib/integrations/runtime";
import { ORDER_ID_RE, isValidWebhookSignature } from "@/lib/razorpay";
import { failOrder, fulfilOrder } from "@/lib/resources/orders";

export const dynamic = "force-dynamic";

/**
 * Razorpay -> IBGram Resources. Grants access to a paid resource.
 *
 * Configured in Razorpay as https://www.ibgram.com/api/webhooks/razorpay-resources
 * with the events order.paid, payment.captured and payment.failed, and its own
 * secret (RAZORPAY_RESOURCES_WEBHOOK_SECRET, or the integrations hub's
 * "Resources webhook secret"; else the shared webhook secret).
 *
 * The same discipline as the Teacher Pro endpoint next door:
 * - the HMAC is checked over the raw bytes before anything is parsed;
 * - the body only says which order changed; whether it is ours, paid, and for
 *   the amount we created it at is re-read from Razorpay in `fulfilOrder`;
 * - the grant is idempotent at the database (a guarded update plus a unique
 *   order id on the access row), so Razorpay's retries grant nothing twice.
 *
 * The buyer's own browser usually confirms first (the confirm action calls the
 * same `fulfilOrder`); this is the path that still works when they closed the
 * tab the moment they paid.
 */
export async function POST(request: Request) {
  const raw = await request.text();

  const secret =
    (await secretOr("razorpay", "resourcesWebhookSecret", "RAZORPAY_RESOURCES_WEBHOOK_SECRET")) ??
    (await secretOr("razorpay", "webhookSecret", "RAZORPAY_WEBHOOK_SECRET"));
  const valid = isValidWebhookSignature(raw, request.headers.get("x-razorpay-signature") ?? "", secret ?? undefined);

  // Recorded even when the signature fails: a 401 with no record cannot be
  // told apart from Razorpay never calling. Never throws.
  const eventId = await recordInbound({ source: "razorpay", request, rawBody: raw, signatureOk: valid, kind: eventName(raw) });
  if (!valid) return Response.json({ error: "Invalid signature" }, { status: 401 });

  let event = "";
  let orderId: unknown;
  try {
    const body = JSON.parse(raw) as { event?: unknown; payload?: Record<string, { entity?: Record<string, unknown> }> };
    event = typeof body.event === "string" ? body.event : "";
    orderId = body.payload?.payment?.entity?.order_id ?? body.payload?.order?.entity?.id;
  } catch {
    await settleInbound(eventId, { ok: false, error: "The body was not valid JSON." });
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }

  if (typeof orderId !== "string" || !ORDER_ID_RE.test(orderId)) {
    // A real delivery with nothing to act on. 200, or Razorpay retries it for hours.
    await settleInbound(eventId, { ok: true, kind: event || undefined });
    return Response.json({ ok: true, ignored: "no order id" });
  }

  try {
    const applied =
      event === "payment.failed"
        ? await failOrder(orderId)
        : event === "order.paid" || event === "payment.captured"
          ? await fulfilOrder(orderId)
          : "ignored";
    await settleInbound(eventId, { ok: true, kind: event || undefined });
    return Response.json({ ok: true, applied });
  } catch (error) {
    // Stamped failed and rethrown: the 500 makes Razorpay retry, and the retry grants.
    await settleInbound(eventId, {
      ok: false,
      error: error instanceof Error ? error.message : "The order could not be re-read from Razorpay.",
    });
    throw error;
  }
}

function eventName(raw: string): string {
  try {
    const event = (JSON.parse(raw) as { event?: unknown }).event;
    return typeof event === "string" && event ? event : "unknown";
  } catch {
    return "unparseable";
  }
}
