"use server";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { razorpayKeys } from "@/lib/integrations/runtime";
import { checkoutDisplayConfig } from "@/lib/payment-options";
import { ORDER_ID_RE, razorpay } from "@/lib/razorpay";

import { fulfilOrder } from "./orders";
import { cancelPayLink, createPayLink, emailPayLink, PAY_TOKEN_RE, payLinkPage, payTryLimit, type PayLinkInput } from "./pay-links";
import { payableCurrencies, todaysPriceFor } from "./pricing";
import { saleRefusal } from "./upgrade";

/**
 * Pay links, both sides.
 *
 * The student (signed in) makes, emails and cancels their link. The parent
 * (no account) sees the price in their own currency (picked from their location,
 * like the tutor payment form; US dollars otherwise), pays through Razorpay Checkout and
 * is confirmed here; the order belongs to the student, so `fulfilOrder`, the
 * same path the webhook takes, grants the student. The confirm needs no
 * session: Checkout's signature and the order's own pay link are the proof.
 *
 * Every answer is `{ ok: true, … }` or `{ ok: false, error }`, never a throw.
 */

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL_RE = /^[^\s@<>()]{1,64}@[^\s@<>()]{1,190}\.[a-z]{2,24}$/i;
const SIGN_IN = "Sign in again to make a pay link.";

export async function createPayLinkAction(slug: string, input: PayLinkInput) {
  if (!SLUG.test(String(slug))) return { ok: false as const, error: "That resource does not exist." };
  const user = await getServerUser();
  if (!user) return { ok: false as const, error: SIGN_IN };
  return createPayLink(user, slug, input ?? {}).catch(() => ({ ok: false as const, error: "We could not make the link. Try again." }));
}

export async function emailPayLinkAction(id: string) {
  const user = await getServerUser();
  if (!user) return { ok: false as const, error: SIGN_IN };
  return emailPayLink(user, String(id)).catch(() => ({ ok: false as const, error: "The email did not go. Copy the link instead." }));
}

export async function cancelPayLinkAction(id: string) {
  const user = await getServerUser();
  if (!user) return { ok: false as const, error: SIGN_IN };
  return cancelPayLink(user.id, String(id)).catch(() => ({ ok: false as const, error: "We could not cancel it. Try again." }));
}

/** The parent's price in any payable currency. */
export async function payLinkQuoteAction(token: string, currency: string) {
  if (!PAY_TOKEN_RE.test(String(token)) || !/^[A-Z]{3}$/.test(String(currency))) return null;
  const [page, payable] = await Promise.all([payLinkPage(token), payableCurrencies().catch(() => ["INR", "USD"])]);
  if (page?.status !== "open" || !page.product || !payable.includes(currency)) return null;
  return todaysPriceFor(page.product, currency).catch(() => null);
}

export async function payLinkCheckoutAction(input: { token: string; currency: string; expectedMinor: number; name?: string; email: string }) {
  const token = String(input?.token ?? "");
  const currency = String(input?.currency ?? "USD").toUpperCase();
  const payerName = String(input?.name ?? "").replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, 80) || null;
  const payerEmail = String(input?.email ?? "").trim().toLowerCase().slice(0, 254);
  if (!EMAIL_RE.test(payerEmail)) return { ok: false as const, error: "Enter your email so the receipt reaches you." };

  const page = await payLinkPage(token).catch(() => null);
  if (!page) return { ok: false as const, error: "This pay link does not work." };
  if (page.status === "paid" || page.status === "covered") return { ok: false as const, done: true, error: `This is already paid for. ${page.student} has it.` };
  if (page.status !== "open" || !page.product) return { ok: false as const, error: "This pay link is closed. Ask for a new one." };
  if (await payTryLimit(page.id)) return { ok: false as const, error: "Too many tries on this link. Wait an hour and try again." };

  // An exam pass past its date, a trial the student already had: refused here as at the student's own checkout.
  const refusal = await saleRefusal(page.studentId, page.product).catch(() => "This resource is not on sale right now.");
  if (refusal) return { ok: false as const, error: refusal };
  const payable = await payableCurrencies().catch(() => ["INR", "USD"]);
  if (!payable.includes(currency)) return { ok: false as const, error: `We cannot take payment in ${currency} yet. Choose another currency.` };
  // Today's price (a launch price while it runs); a parent's payment takes no credits.
  const price = await todaysPriceFor(page.product, currency).catch(() => null);
  if (!price) return { ok: false as const, error: `There is no exchange rate for ${currency} today. Choose US dollars.` };
  if (Number(input.expectedMinor) !== price.minor) {
    return { ok: false as const, repriced: price, error: `Today's price in ${currency} is ${price.label}. Check it and press Pay again.` };
  }

  let orderId: string;
  try {
    const order = await razorpay<{ id: string }>("/orders", {
      amount: price.minor,
      currency,
      receipt: `IBGRES-${Date.now()}-${randomBytes(4).toString("base64url")}`,
      // `product` is how both webhooks tell this order from a tutor payment; the order is the student's.
      notes: { product: "resources", slug: page.product.slug, user_id: page.studentId, pay_link: page.id },
    });
    orderId = order.id;
    await prisma.resOrder.create({
      data: {
        userId: page.studentId,
        productId: page.product.id,
        gatewayOrderId: orderId,
        currency,
        amount: price.amount,
        amountMinor: price.minor,
        payLinkId: page.id,
        payerEmail,
        payerName,
      },
    });
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : "We could not start the payment." };
  }

  return {
    ok: true as const,
    orderId,
    keyId: (await razorpayKeys())?.keyId ?? "",
    amount: price.minor,
    currency,
    title: `${page.product.title.split(":")[0]} for ${page.student}`,
    prefill: { name: payerName ?? undefined, email: payerEmail },
    config: checkoutDisplayConfig(currency) ?? null,
  };
}

export async function confirmPayLinkAction(token: string, input: { orderId: string; paymentId: string; signature: string }) {
  const orderId = String(input?.orderId ?? "");
  const paymentId = String(input?.paymentId ?? "");
  const signature = String(input?.signature ?? "");
  if (!PAY_TOKEN_RE.test(String(token)) || !ORDER_ID_RE.test(orderId) || !ORDER_ID_RE.test(paymentId) || !/^[a-f0-9]{64}$/.test(signature)) {
    return { ok: false as const, error: "That payment reference is not valid." };
  }
  const [link, row] = await Promise.all([
    prisma.resPayLink.findUnique({ where: { token }, select: { id: true } }),
    prisma.resOrder.findUnique({ where: { gatewayOrderId: orderId }, select: { payLinkId: true } }),
  ]);
  if (!link || !row || row.payLinkId !== link.id) return { ok: false as const, error: "We could not find that payment for this link." };

  // Checkout's own proof: HMAC-SHA256(order_id|payment_id, key secret).
  const keys = await razorpayKeys();
  if (!keys) return { ok: false as const, error: "Payments are not configured yet." };
  const expected = createHmac("sha256", keys.keySecret).update(`${orderId}|${paymentId}`).digest("hex");
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {
    return { ok: false as const, error: "We could not verify that payment. If money left your account, it goes through automatically within minutes." };
  }

  try {
    const outcome = await fulfilOrder(orderId);
    if (outcome === "granted" || outcome === "already") return { ok: true as const, href: `/pay/${token}/?paid=1` };
    return {
      ok: false as const,
      error:
        outcome === "not paid"
          ? "Razorpay has not confirmed the payment yet. It goes through automatically the moment it does."
          : "We could not confirm this payment. Contact us with your payment reference and we will sort it out.",
    };
  } catch {
    return { ok: false as const, error: "We could not reach Razorpay to confirm. It goes through automatically within minutes." };
  }
}
