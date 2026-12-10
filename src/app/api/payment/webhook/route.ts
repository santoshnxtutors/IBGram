import { fulfilPackage } from "@/lib/booking/checkout-loader";
import { recordInbound, settleInbound } from "@/lib/integrations/inbox";
import { secretOr } from "@/lib/integrations/runtime";
import { ORDER_ID_RE, isValidWebhookSignature, syncPayment } from "@/lib/razorpay";
import { settleInvoicePayment } from "@/lib/student/invoice-payment";

export const dynamic = "force-dynamic";

// Razorpay calls this (dashboard webhook) when a payment changes, so the DB updates even if the customer closes the tab.
export async function POST(request: Request) {
  const raw = await request.text();
  // The hub's webhook secret when it holds one, else RAZORPAY_WEBHOOK_SECRET.
  const secret = await secretOr("razorpay", "webhookSecret", "RAZORPAY_WEBHOOK_SECRET");
  const valid = isValidWebhookSignature(raw, request.headers.get("x-razorpay-signature") ?? "", secret ?? undefined);

  /**
   * Recorded BEFORE the verdict is acted on, and recorded even when it fails.
   *
   * A 401 with no record is indistinguishable from Razorpay never calling, and
   * the two have completely different fixes — one is a rotated webhook secret,
   * the other is a wrong endpoint URL. The inbox at /admin/webhooks is where
   * that difference becomes visible.
   *
   * Best effort by construction: `recordInbound` never throws. A webhook that
   * 500s because its own audit row could not be written has made the problem
   * worse, because Razorpay then retries for hours.
   */
  const eventId = await recordInbound({
    source: "razorpay",
    request,
    rawBody: raw,
    signatureOk: valid,
    kind: readEventName(raw),
  });

  if (!valid) return Response.json({ error: "Invalid signature" }, { status: 401 });

  let orderId: unknown;
  try {
    const entities = JSON.parse(raw)?.payload ?? {};
    // payment.* events carry the order id on the payment; order.paid carries the order itself.
    orderId = entities.payment?.entity?.order_id ?? entities.order?.entity?.id;
  } catch {
    await settleInbound(eventId, { ok: false, error: "The body was not valid JSON." });
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }

  // The payload only says which order changed; the status itself is re-read from Razorpay.
  // If that fails this throws a 500 and Razorpay retries the webhook.
  try {
    if (typeof orderId === "string" && ORDER_ID_RE.test(orderId)) {
      await syncPayment(orderId);
      // An issued invoice paid from the dashboard (`startInvoicePayment`).
      // Idempotent, and it throws on a database failure so this answers 500
      // and Razorpay retries.
      await settleInvoicePayment(orderId);
      /**
       * Then the thing that was bought.
       *
       * After the sync, because the sync is what marks the payment paid and
       * what links it to an account — `fulfilPackage` needs both and does
       * nothing without them. Idempotent, so this retrying for hours cannot
       * sell the package twice; a genuine database failure rethrows below and
       * the retry is what eventually creates it.
       */
      const fulfilment = await fulfilPackage(orderId);
      // Every other "none" is an answer. This one is a gateway read that
      // failed, and a 500 is what makes Razorpay call again.
      if (fulfilment.state === "none" && fulfilment.retry) {
        throw new Error("The paid order could not be read back from Razorpay, so its package is not written yet.");
      }
    }
  } catch (error) {
    // Stamped as failed and then rethrown, deliberately: the retry is what
    // eventually records the payment, and the row is what tells an operator it
    // has not been recorded yet. Swallowing it would lose both.
    await settleInbound(eventId, {
      ok: false,
      error: error instanceof Error ? error.message : "The payment could not be re-read from Razorpay.",
    });
    throw error;
  }

  await settleInbound(eventId, { ok: true });
  return Response.json({ ok: true });
}

/** The event name, for the inbox. Never throws — an unreadable body is still a delivery. */
function readEventName(raw: string): string {
  try {
    const event = (JSON.parse(raw) as { event?: unknown }).event;
    return typeof event === "string" && event ? event : "unknown";
  } catch {
    return "unparseable";
  }
}
