import { recordInbound, settleInbound } from "@/lib/integrations/inbox";
import { secretOr } from "@/lib/integrations/runtime";
import { prisma } from "@/lib/db";
import { toMoney, toStored } from "@/lib/money/decimal";
import { minorUnitFactor } from "@/lib/payment-options";
import { ORDER_ID_RE, isValidWebhookSignature, razorpay } from "@/lib/razorpay";
import { isBillingInterval, paidPeriodEnd, type BillingInterval } from "@/lib/tutor/subscription";

export const dynamic = "force-dynamic";

/**
 * Razorpay -> IBGram Teacher Pro. The only thing that ever grants a paid term.
 *
 * Separate from `/api/payment/webhook`, which owns STUDENT payments, their
 * receipts, the chat unlock and the money ledger. One endpoint doing both
 * would mean a tutor's subscription appearing in the student payments desk and
 * a licence fee posting to the student revenue ledger. Both endpoints hang off
 * the same Razorpay account, so each has to ignore what is not its own — see
 * `teacherProOrder` below.
 *
 * ## Three properties, in this order
 *
 * **Nothing in the body is trusted before the signature.** The HMAC is
 * verified over the RAW bytes first. Parsing the JSON to decide what to do and
 * verifying afterwards means an attacker chooses the code path.
 *
 * **Nothing in the body is trusted after it, either.** The body says only
 * which order changed. Whether it was paid, which term was bought and what was
 * actually charged are re-read from Razorpay — the same discipline
 * `syncPayment` uses, and the reason a forged-but-correctly-signed replay
 * cannot invent a term.
 *
 * **It is idempotent, at the database.** Gateways retry; Razorpay retries a
 * non-2xx for hours. `startCheckoutAction` writes the pending order id into
 * `TutorSubscription.externalRef`, and the grant below is a single guarded
 * `updateMany` that matches `externalRef = <order id>` and overwrites it with
 * the captured payment id in the same statement. The first delivery matches
 * one row; every later delivery of that order matches none and extends
 * nobody's term a second time. No read-then-write, so two deliveries landing
 * together cannot both win.
 */
export async function POST(request: Request) {
  const raw = await request.text();

  /**
   * Razorpay sets a secret per webhook endpoint in its dashboard, so this one
   * may legitimately differ from the student endpoint's. It falls back to the
   * shared secret, which is what a single-endpoint setup uses. Each is the
   * integrations hub's value when it holds one, else its `.env` variable.
   */
  const secret =
    (await secretOr("razorpay", "subscriptionWebhookSecret", "RAZORPAY_SUBSCRIPTION_WEBHOOK_SECRET")) ??
    (await secretOr("razorpay", "webhookSecret", "RAZORPAY_WEBHOOK_SECRET"));
  const valid = isValidWebhookSignature(raw, request.headers.get("x-razorpay-signature") ?? "", secret ?? undefined);

  /**
   * Recorded before the verdict is acted on, and recorded even when it fails —
   * the same reasoning as the student webhook. A 401 with no record is
   * indistinguishable from Razorpay never calling, and the two have completely
   * different fixes (a rotated secret versus a wrong URL). `recordInbound`
   * never throws.
   */
  const eventId = await recordInbound({
    source: "razorpay",
    request,
    rawBody: raw,
    signatureOk: valid,
    kind: readEventName(raw),
  });

  if (!valid) return Response.json({ error: "Invalid signature" }, { status: 401 });

  let event = "";
  let orderId: unknown;
  try {
    const body = JSON.parse(raw) as { event?: unknown; payload?: Record<string, { entity?: Record<string, unknown> }> };
    event = typeof body.event === "string" ? body.event : "";
    const entities = body.payload ?? {};
    // payment.* events carry the order id on the payment; order.paid carries the order itself.
    orderId = entities.payment?.entity?.order_id ?? entities.order?.entity?.id;
  } catch {
    await settleInbound(eventId, { ok: false, error: "The body was not valid JSON." });
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }

  if (typeof orderId !== "string" || !ORDER_ID_RE.test(orderId)) {
    // Nothing actionable, but a real delivery. 200, or Razorpay retries it for hours.
    await settleInbound(eventId, { ok: true, kind: event || undefined });
    return Response.json({ ok: true, ignored: "no order id" });
  }

  try {
    const outcome = await apply(event, orderId);
    await settleInbound(eventId, { ok: true, kind: event || undefined });
    return Response.json({ ok: true, ...outcome });
  } catch (error) {
    /**
     * Stamped as failed and then rethrown, deliberately: the 500 is what makes
     * Razorpay retry, the retry is what eventually records the term, and the
     * failed row is what tells an operator it has not been recorded yet.
     * Swallowing it would lose the term and the evidence.
     */
    await settleInbound(eventId, {
      ok: false,
      error: error instanceof Error ? error.message : "The order could not be re-read from Razorpay.",
    });
    throw error;
  }
}

/** What this delivery means for the tutor's row. */
async function apply(event: string, orderId: string): Promise<{ applied: string }> {
  if (event === "payment.failed") return { applied: await markPastDue(orderId) };
  if (event === "order.paid" || event === "payment.captured") return { applied: await grantTerm(orderId) };
  return { applied: "ignored" };
}

/**
 * Grant or extend the prepaid term this order paid for.
 *
 * Every fact comes from Razorpay, not from the webhook body: that the order is
 * paid, which term was bought (`notes.interval`, written by
 * `startCheckoutAction`) and what was actually charged (`amount_paid`, so a
 * later price change never re-prices a tutor who already subscribed).
 */
async function grantTerm(orderId: string): Promise<string> {
  /**
   * The indexed lookup first, before any call to Razorpay.
   *
   * Student payments arrive on the same account, and if both webhook URLs are
   * pointed here, every one of them would otherwise cost two API round-trips
   * to establish that it is none of our business. No row holding this order id
   * means either a replay we have already consumed or an order we never
   * created — both are a 200 no-op.
   *
   * The decision is NOT made from this read; the guarded write below is. So a
   * stale read can at worst compute a period from a `currentPeriodEnd` that
   * has since moved, and only the delivery that still matches the pending
   * order id writes anything at all.
   */
  const existing = await prisma.tutorSubscription.findFirst({
    where: { externalRef: orderId },
    select: { tutorId: true, currentPeriodEnd: true },
  });
  if (!existing) return "already applied";

  const order = await teacherProOrder(orderId);
  if (!order) return "not a paid Teacher Pro order";

  const now = new Date();

  /**
   * A tutor who buys a second term before the first ends gets the new one
   * ADDED, not started from today. Charging for six months and delivering
   * four because they renewed early is the kind of billing arithmetic that
   * ends in a chargeback.
   */
  const from =
    existing.currentPeriodEnd && existing.currentPeriodEnd.getTime() > now.getTime()
      ? existing.currentPeriodEnd
      : now;

  const { count } = await prisma.tutorSubscription.updateMany({
    // `externalRef` is the idempotency key and it is consumed in the same
    // statement. A replay finds no row here.
    where: { externalRef: orderId },
    data: {
      plan: "pro",
      status: "active",
      source: "paid",
      currentPeriodStart: now,
      currentPeriodEnd: paidPeriodEnd(from, order.interval),
      interval: order.interval,
      priceAmount: toStored(toMoney(order.amount)),
      currency: order.currency,
      externalRef: order.paymentId,
      // A tutor who cancelled and then paid again has un-cancelled.
      cancelAtPeriodEnd: false,
      cancelledAt: null,
      cancelReason: null,
    },
  });

  return count > 0 ? "granted" : "already applied";
}

/**
 * A failed charge on a tutor who currently holds a live term.
 *
 * `past_due`, never a revoke: `entitlementOf` keeps returning Pro until
 * `currentPeriodEnd` actually passes, because a renewal that failed on an
 * expired card must not take a tutor's past papers away in the middle of a
 * lesson. A few days of unpaid Pro is cheaper than that support conversation.
 *
 * A first purchase that failed is NOT past_due — the `plan: "pro"` guard
 * excludes it. They simply never got Pro, and telling them their account is in
 * arrears over a declined first card is nonsense.
 *
 * Idempotent by nature: writing the same status twice is the same row.
 */
async function markPastDue(orderId: string): Promise<string> {
  const now = new Date();
  const { count } = await prisma.tutorSubscription.updateMany({
    where: {
      externalRef: orderId,
      plan: "pro",
      status: "active",
      currentPeriodEnd: { gt: now },
    },
    data: { status: "past_due" },
  });
  return count > 0 ? "marked past_due" : "no live term for this order";
}

/**
 * The order, re-read from Razorpay, if and only if it is a PAID Teacher Pro
 * order for one of our terms.
 *
 * Three filters, all of which must hold:
 *   - `notes.product === "teacher-pro"` — student payments arrive on the same
 *     account and must not reach this table.
 *   - `notes.interval` is one of `PRICE`'s terms — an unknown term has no
 *     length, and guessing one grants a period nobody bought.
 *   - the order is actually paid at the gateway.
 *
 * `null` for anything else, which the caller turns into a 200 no-op. A
 * retrying gateway is not fixed by refusing it.
 */
async function teacherProOrder(
  orderId: string,
): Promise<{ interval: BillingInterval; amount: number; currency: string; paymentId: string | null } | null> {
  const order = await razorpay<{
    status?: string;
    amount?: number;
    amount_paid?: number;
    currency?: string;
    notes?: Record<string, unknown> | null;
  }>(`/orders/${orderId}`);

  const notes = order.notes ?? {};
  if (notes.product !== "teacher-pro") return null;
  if (!isBillingInterval(notes.interval)) return null;
  if (order.status !== "paid") return null;

  const currency = typeof order.currency === "string" && order.currency ? order.currency : "INR";
  const minor = order.amount_paid ?? order.amount ?? 0;

  /**
   * The captured payment id, which becomes the row's gateway reference once
   * the pending order id is consumed. Best-effort: if the list cannot be read,
   * the term is still granted and the reference is simply absent. A missing
   * reconciliation reference is a worse outcome than a tutor not getting what
   * they paid for only if you have never had to explain the second one.
   */
  const payments = await razorpay<{ items?: { id?: string; status?: string }[] }>(
    `/orders/${orderId}/payments`,
  ).catch(() => null);
  const captured = payments?.items?.find((p) => p.status === "captured" || p.status === "refunded");

  return {
    interval: notes.interval,
    amount: minor / minorUnitFactor(currency),
    currency,
    paymentId: captured?.id ?? null,
  };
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
