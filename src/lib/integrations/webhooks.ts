/**
 * The webhook inbox rules: deduplication, and when a replay is allowed to run.
 *
 * Pure — no Prisma, no network, no `server-only`. Everything here is a decision
 * about a stored delivery, taken from the row itself, so each rule can be
 * tested without a database.
 *
 * ## Why an inbox exists at all
 *
 * A dropped Razorpay webhook is a payment that silently never recorded. Today
 * the Razorpay route answers 401 to a bad signature and keeps no record, so a
 * webhook secret rotated on one side and not the other is indistinguishable
 * from Razorpay never calling — and you find out from the customer. The inbox
 * stores every delivery with the verdict beside it, because "we received it and
 * rejected it" is a different fact from "we never received it".
 */
import { sha256 } from "./crypto";

export type InboundSource = "razorpay" | "ses";

/** How many times one delivery may be replayed before a human must explain. */
export const MAX_REPLAYS = 10;

type HeaderBag = Headers | Record<string, string | null | undefined>;

function header(headers: HeaderBag, name: string): string | null {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name);
  }
  const bag = headers as Record<string, string | null | undefined>;
  return bag[name] ?? bag[name.toLowerCase()] ?? null;
}

/**
 * The provider's own id for this delivery, or a fingerprint of the body.
 *
 * Razorpay sends `x-razorpay-event-id` and SNS puts `MessageId` in the
 * envelope; both are stable across the provider's own retries, which is what
 * makes them the right dedupe key. The SHA-256 fallback is deliberately a hash
 * of the RAW body rather than of a parsed-and-re-serialised one — re-serialising
 * changes key order, so two identical deliveries would hash differently and
 * both land in the inbox.
 *
 * Prefixed with the source so a Razorpay id and an SNS id can never collide,
 * and so the key reads as something in the log rather than as 64 hex
 * characters.
 */
export function dedupeKeyFor(source: InboundSource, headers: HeaderBag, rawBody: string): string {
  if (source === "razorpay") {
    const eventId = header(headers, "x-razorpay-event-id")?.trim();
    if (eventId) return `razorpay:${eventId}`;
  }
  if (source === "ses") {
    try {
      const messageId = (JSON.parse(rawBody) as { MessageId?: unknown }).MessageId;
      if (typeof messageId === "string" && messageId.trim()) return `ses:${messageId.trim()}`;
    } catch {
      // Falls through to the body hash: an unparseable body is still a delivery
      // worth keeping, and hashing it dedupes SNS's own redeliveries of it.
    }
  }
  return `${source}:sha256:${sha256(rawBody)}`;
}

/** What the inbox calls a delivery, in the `status` column. */
export type InboundStatus =
  /** Signature verified and the handler finished. */
  | "received"
  /** Signature did not verify. Nothing was acted on. */
  | "rejected"
  /** Signature verified, the handler threw. This is the failure queue. */
  | "failed";

export type StoredDelivery = {
  source: string;
  direction: string;
  status: string;
  signatureOk: boolean | null;
  rawBody: string | null;
  replayCount: number;
};

/**
 * Why this delivery may NOT be replayed, or null if it may.
 *
 * The first rule is the one that matters: **a delivery whose signature failed
 * is never replayed.** Storing a rejected payload is how an operator diagnoses
 * a rotated secret; replaying one would act on a body nobody can prove came
 * from the provider, which turns the audit trail into a remote-execution
 * primitive. Anyone can POST a fabricated `payment.captured` at the endpoint
 * and have it sit in the inbox waiting for a tired operator to press Replay.
 */
export function replayRefusal(delivery: StoredDelivery): string | null {
  if (delivery.direction !== "in") {
    return "Only an inbound delivery can be replayed. This row is a call this system made outwards.";
  }
  if (delivery.signatureOk !== true) {
    return `This delivery failed signature verification, so nothing was ever acted on. Replaying it would run a payload that cannot be proved to have come from ${delivery.source}. Fix the shared secret and ask ${delivery.source} to resend.`;
  }
  if (!delivery.rawBody) {
    return "The raw body of this delivery was not stored, so there is nothing to replay.";
  }
  if (delivery.replayCount >= MAX_REPLAYS) {
    return `This delivery has already been replayed ${MAX_REPLAYS} times and still has not settled. Replaying it again will not change the outcome — the problem is downstream.`;
  }
  return null;
}

/** The order id a Razorpay webhook body is about, or null. */
export function razorpayOrderId(rawBody: string): string | null {
  try {
    const entities = (JSON.parse(rawBody) as { payload?: Record<string, { entity?: { order_id?: unknown; id?: unknown } }> })
      .payload ?? {};
    // payment.* events carry the order id on the payment; order.paid carries
    // the order itself. Mirrors src/app/api/payment/webhook/route.ts exactly.
    const id = entities.payment?.entity?.order_id ?? entities.order?.entity?.id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

export type PaymentFacts = {
  status: string;
  gatewayPaymentId: string | null;
} | null;

export type ReplayPlan =
  | { act: true; orderId: string; note: string }
  | { act: false; reason: string };

/**
 * Would replaying this Razorpay delivery do anything — and can it double-record?
 *
 * It cannot, and this function is where that is stated rather than hoped.
 * `syncPayment` already guards the write as a compare-and-swap: it returns
 * early when the row is `paid` AND carries a `gatewayPaymentId`, and its
 * `updateMany` only matches a row that is not yet paid, so the receipt, the
 * chat unlock and the ledger posting are all gated on `count > 0`. A second
 * run therefore writes nothing and posts nothing.
 *
 * This reports that state to the operator BEFORE they press the button, which
 * is the part that was missing. "Replay did nothing" and "replay failed" look
 * identical from the outside, and an operator who cannot tell them apart
 * presses the button again.
 */
export function razorpayReplayPlan(rawBody: string, payment: PaymentFacts): ReplayPlan {
  const orderId = razorpayOrderId(rawBody);
  if (!orderId) {
    return {
      act: false,
      reason:
        "This delivery names no order, so there is nothing to re-read from Razorpay. It was almost certainly an event type this system ignores.",
    };
  }
  if (!payment) {
    return {
      act: false,
      reason: `No payment with order ${orderId} exists in this database, so a replay would have nothing to update. The checkout that created it may have been on another environment.`,
    };
  }
  if (payment.status === "paid" && payment.gatewayPaymentId) {
    return {
      act: false,
      reason: `Order ${orderId} is already recorded as paid against gateway payment ${payment.gatewayPaymentId}. Replaying is safe but would change nothing — the receipt and the ledger entry were written when it first settled.`,
    };
  }
  return {
    act: true,
    orderId,
    note: `Re-reads order ${orderId} from Razorpay and writes its real status. The write is guarded, so a payment already marked paid cannot be recorded twice.`,
  };
}
