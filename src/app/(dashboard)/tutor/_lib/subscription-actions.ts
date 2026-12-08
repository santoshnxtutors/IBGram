"use server";

import { revalidatePath } from "next/cache";
import { randomBytes } from "node:crypto";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { minorUnitFactor } from "@/lib/payment-options";
import { razorpay } from "@/lib/razorpay";
import { razorpayKeys } from "@/lib/integrations/runtime";
import { isBillingInterval, PRICE } from "@/lib/tutor/subscription";

import { isNotMigrated, tutorScope } from "./t3-data";

/**
 * Everything a tutor can DO about their own subscription: buy a term, stop it
 * renewing, change their mind.
 *
 * ## There is no Razorpay Subscriptions product here, on purpose
 *
 * Teacher Pro is three PREPAID TERMS (6 months, 1 year, 3 years — see `PRICE`),
 * not a recurring monthly charge. A prepaid term is a one-time order, which is
 * exactly what `/api/payment/route.ts` has been taking student payments
 * through since launch. So this reuses `razorpay()` and the existing
 * `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET`
 * credentials rather than standing up a second integration against Razorpay's
 * Subscriptions API — which would need plan ids that do not exist in any
 * environment, and a mandate for a charge that is never going to recur.
 *
 * If those three keys are absent, `razorpay()` throws
 * "Payments are not configured yet." and `startCheckoutAction` returns that as
 * a refusal. It never reports a success it did not get.
 *
 * ## What is written, and when
 *
 * Starting a checkout grants NOTHING. It records the pending order id in
 * `externalRef` and stops. The plan, the period, the interval and the price
 * are written by the webhook
 * (`src/app/api/webhooks/razorpay-subscription/route.ts`) after it has
 * verified the signature AND re-read the order from Razorpay. A row that
 * granted Pro at checkout time would hand out a licensed past-paper library to
 * anybody who opened the payment sheet and closed it.
 *
 * That pending pointer is also the webhook's idempotency key: the webhook's
 * guarded `updateMany` matches on `externalRef = <order id>` and overwrites it
 * with the captured payment id in the same statement, so the second delivery
 * of a retried renewal matches nothing and extends nobody's term twice.
 *
 * ## The shape of every answer
 *
 * `{ ok: true, … }` or `{ ok: false, error }`, never a throw. A thrown server
 * action reaches the browser as an opaque digest, and a tutor who cannot tell
 * whether their cancellation landed will cancel again.
 *
 * `"use server"` means this file may export async functions and nothing else —
 * no type, no constant, no schema. The zod schema below is a module local for
 * that reason.
 */

const MIGRATION_PENDING =
  "Teacher Pro is not switched on in this environment yet — the subscription migration has not run.";

/** Every rule gets its own sentence: the bundled zod says "Invalid input" otherwise. */
const reasonSchema = z
  .string({ message: "Tell us in a sentence why you are stopping, or leave it blank." })
  .trim()
  .max(300, "Please keep the reason under 300 characters.")
  .optional();

function describe(caught: unknown): string {
  if (isNotMigrated(caught)) return MIGRATION_PENDING;
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/**
 * Create the gateway order for one prepaid term and hand the client what
 * Razorpay Checkout needs to open.
 *
 * The interval is validated against `PRICE` rather than trusted, and the
 * amount is computed from `PRICE` server-side — a price that arrived from the
 * browser is a price a tutor can edit.
 */
export async function startCheckoutAction(interval: string) {
  const scope = await tutorScope();
  if (!scope) return { ok: false as const, error: "Sign in as a tutor to subscribe." };

  if (!isBillingInterval(interval)) {
    return { ok: false as const, error: "Choose the 6-month, 1-year or 3-year term." };
  }

  const term = PRICE[interval];
  const currency = term.currency;
  const minorAmount = Math.round(term.amount * minorUnitFactor(currency));

  let orderId: string;
  try {
    /**
     * `notes.interval` is what the webhook reads back to know which term was
     * bought, so the term lives on the order at the gateway rather than on our
     * row before it is paid for. `notes.product` is what tells this endpoint's
     * events apart from student payments, which arrive from the same Razorpay
     * account.
     */
    const order = await razorpay<{ id: string }>("/orders", {
      amount: minorAmount,
      currency,
      receipt: `IBGPRO-${Date.now()}-${randomBytes(4).toString("base64url")}`,
      notes: {
        product: "teacher-pro",
        interval,
        tutor_id: scope.tutorId,
        tutor: scope.displayName,
      },
    });
    orderId = order.id;
  } catch (caught) {
    // Includes "Payments are not configured yet." when the keys are absent.
    return { ok: false as const, error: describe(caught) };
  }

  try {
    /**
     * The pending pointer, and nothing else.
     *
     * The update deliberately touches only `externalRef`: a tutor who already
     * holds a live term and is buying another must not have their plan,
     * period, interval or price rewritten by an order they have not paid yet.
     *
     * It does overwrite the previous term's payment id. This table is one row
     * of current state, not a payment history — the gateway holds that.
     */
    await prisma.tutorSubscription.upsert({
      where: { tutorId: scope.tutorId },
      create: { tutorId: scope.tutorId, plan: "free", currency, interval, externalRef: orderId },
      update: { externalRef: orderId },
    });
  } catch (caught) {
    // The order exists at Razorpay but the client never receives its id, so it
    // is never paid. An abandoned order costs nothing.
    return { ok: false as const, error: describe(caught) };
  }

  return {
    ok: true as const,
    orderId,
    // Public by design — it only identifies the account to Razorpay Checkout.
    keyId: (await razorpayKeys())?.keyId ?? "",
    /** Minor units, which is what Checkout expects. */
    amount: minorAmount,
    currency,
    interval,
    label: term.label,
    tutorName: scope.displayName,
  };
}

/**
 * Stop the term renewing, and keep every day of it.
 *
 * `cancelAtPeriodEnd`, never an immediate revoke. They paid for the time;
 * taking the past papers away at the moment of cancellation is charging for
 * time not served, and `entitlementOf` keeps returning Pro until
 * `currentPeriodEnd` actually passes.
 *
 * `status` is left alone for the same reason — it stays `active`, so
 * `resumeSubscriptionAction` is one field flip and the row still reads as the
 * live paid period it is.
 */
export async function cancelSubscriptionAction(reason?: string) {
  const scope = await tutorScope();
  if (!scope) return { ok: false as const, error: "Sign in as a tutor to change your plan." };

  const parsed = reasonSchema.safeParse(reason ?? undefined);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Check the reason." };
  }

  try {
    // Guarded in the WHERE rather than by an `if`, so a double tap on a slow
    // phone cannot overwrite the first cancellation's timestamp and reason.
    const { count } = await prisma.tutorSubscription.updateMany({
      where: { tutorId: scope.tutorId, plan: "pro", cancelAtPeriodEnd: false },
      data: {
        cancelAtPeriodEnd: true,
        cancelledAt: new Date(),
        cancelReason: parsed.data || null,
      },
    });

    if (count === 0) {
      return {
        ok: false as const,
        error: "There is no renewing Teacher Pro term on this account to stop.",
      };
    }

    // `/tutor/plan` as well as `/tutor`: the controls live on the plan page,
    // and revalidating only the parent leaves the tutor looking at the Cancel
    // form they have just submitted.
    revalidatePath("/tutor");
    revalidatePath("/tutor/plan");
    return {
      ok: true as const,
      message: "Teacher Pro will not renew. You keep everything until the term ends.",
    };
  } catch (caught) {
    return { ok: false as const, error: describe(caught) };
  }
}

/** Put a cancelled-but-still-running term back on renewal. */
export async function resumeSubscriptionAction() {
  const scope = await tutorScope();
  if (!scope) return { ok: false as const, error: "Sign in as a tutor to change your plan." };

  try {
    const now = new Date();
    const { count } = await prisma.tutorSubscription.updateMany({
      where: {
        tutorId: scope.tutorId,
        plan: "pro",
        cancelAtPeriodEnd: true,
        // Only a term with time left can be resumed. A lapsed one is a new
        // purchase, not a resume, and `null` is an operations grant with no end.
        OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
      },
      data: {
        cancelAtPeriodEnd: false,
        cancelledAt: null,
        cancelReason: null,
        // Back to `active` if the expiry sweep had already written `cancelled`.
        status: "active",
      },
    });

    if (count === 0) {
      return {
        ok: false as const,
        error: "There is no cancelled term left to resume — start a new one instead.",
      };
    }

    revalidatePath("/tutor");
    revalidatePath("/tutor/plan");
    return { ok: true as const, message: "Teacher Pro will renew as normal." };
  } catch (caught) {
    return { ok: false as const, error: describe(caught) };
  }
}
