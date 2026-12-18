"use server";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { razorpayKeys } from "@/lib/integrations/runtime";
import { checkoutDisplayConfig } from "@/lib/payment-options";
import { ORDER_ID_RE, razorpay } from "@/lib/razorpay";
import { loginPath } from "@/lib/return-to";

import { accessTo } from "./access";
import { catalogueItem, productsBySlug } from "./catalogue";
import { quote as licenseQuote, type PlanKey } from "./license-plans";
import { renewalOf } from "./licenses";
import { fulfilOrder } from "./orders";
import { planGate } from "./org-rules";
import { buyerOf } from "./orgs";
import { payableCurrencies, priceFor } from "./pricing";
import { upgradedPrice, upgradeFor } from "./upgrade";

/**
 * Buying a resource, from the product page or the locked workspace.
 *
 * `quoteAction` prices any payable currency. `startCheckoutAction` creates the
 * Razorpay order at the price the SERVER computes, and refuses when that is
 * not the price the buyer was shown (a rate refresh between page load and
 * click), so the amount in Checkout is always the amount on the button.
 * `confirmPaymentAction` verifies Checkout's signature and grants through
 * `fulfilOrder`, the same path the webhook takes.
 *
 * Every answer is `{ ok: true, … }` or `{ ok: false, error }`, never a throw.
 */

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function quoteAction(slug: string, currency: string) {
  if (!SLUG.test(slug) || !/^[A-Z]{3}$/.test(currency)) return null;
  const [product, payable] = await Promise.all([catalogueItem(slug), payableCurrencies().catch(() => ["INR", "USD"])]);
  if (!product || !payable.includes(currency)) return null;
  // A Standard holder sees the Extended upgrade price; everyone else the shelf price.
  const user = await getServerUser().catch(() => null);
  const upgrade = user ? await upgradeFor(user.id, product).catch(() => null) : null;
  return priceFor(upgradedPrice(product, upgrade), currency).catch(() => null);
}

/** A multi-login licence's price in one currency: the plan's seat price times the seats, converted like any price. */
export async function licenseQuoteAction(slug: string, plan: string, seats: number, currency: string) {
  if (!SLUG.test(slug) || !/^[A-Z]{3}$/.test(currency)) return null;
  const product = await catalogueItem(slug);
  if (!product) return null;
  const q = licenseQuote(Number(product.priceUsd), plan as PlanKey, Number(seats), product.details.licence);
  if (!q) return null;
  const price = await priceFor({ priceUsd: q.totalUsd }, currency).catch(() => null);
  return price ? { ...q, price } : null;
}

export async function startCheckoutAction(input: {
  slug: string;
  currency: string;
  expectedMinor: number;
  plan?: string;
  seats?: number;
  /** Renew this licence (owner only): same plan, any seat count from the logins in use up. */
  renew?: string;
}) {
  const slug = String(input?.slug ?? "");
  const currency = String(input?.currency ?? "").toUpperCase();
  const licensed = input?.plan !== undefined || input?.renew !== undefined;
  if (!SLUG.test(slug)) return { ok: false as const, error: "That resource does not exist." };

  const user = await getServerUser();
  if (!user) {
    return {
      ok: false as const,
      signIn: loginPath(`/resources/${slug}/`),
      error: "Sign in or create a free account to buy. You come straight back here.",
    };
  }
  if (user.accountType === "tutor" && !licensed) {
    return {
      ok: false as const,
      error: "Resources are bought from a student or parent account. Sign in with that account to buy.",
    };
  }

  const renewal = input?.renew !== undefined ? await renewalOf(user.id, String(input.renew)).catch(() => null) : null;
  if (input?.renew !== undefined) {
    if (!renewal || renewal.slug !== slug) return { ok: false as const, error: "That licence was not found on your account." };
    if (renewal.status !== "active") return { ok: false as const, error: "This licence is paused. Contact us before renewing." };
    if (Number(input.seats) < renewal.inUse) {
      return { ok: false as const, error: `${renewal.inUse} logins are in use. Remove learners first, or renew at least ${renewal.inUse}.` };
    }
  }

  // A renewal still goes through when the resource has since left the shelf.
  const product = (await catalogueItem(slug)) ?? (renewal ? (await productsBySlug([slug]).catch(() => []))[0] : null);
  if (!product) return { ok: false as const, error: "This resource is not on sale right now." };
  if (licensed && (product.kind === "bundle" || product.kind === "pass")) {
    return { ok: false as const, error: "Licences are sold per course. Choose a course to buy logins for a class." };
  }

  // A teacher may own a copy and still buy seats for a class.
  const owned = licensed ? null : await accessTo(user.id, product).catch(() => null);
  if (owned) return { ok: false as const, owned: `/student/resources/${slug}/`, error: "You already have this resource." };

  const payable = await payableCurrencies().catch(() => ["INR", "USD"]);
  if (!payable.includes(currency)) return { ok: false as const, error: `We cannot take payment in ${currency} yet. Choose another currency.` };

  const seatQuote = licensed
    ? licenseQuote(Number(product.priceUsd), (renewal?.plan ?? input.plan) as PlanKey, Number(input.seats), product.details.licence)
    : null;
  if (licensed && !seatQuote) return { ok: false as const, error: "That number of logins is not available on this plan." };
  if (seatQuote) {
    // Tutor needs a tutor account, School an approved organisation; checked here, not only in the card.
    const gate = planGate(await buyerOf(user), seatQuote.plan);
    if (!gate.ok) return { ok: false as const, error: gate.error, ...(gate.apply && { apply: "/licences/apply/" }) };
  }
  // One learner buying Extended while holding Standard pays the difference.
  const upgrade = licensed ? null : await upgradeFor(user.id, product).catch(() => null);
  const price = await priceFor(seatQuote ? { priceUsd: seatQuote.totalUsd } : upgradedPrice(product, upgrade), currency).catch(() => null);
  if (!price) return { ok: false as const, error: `There is no exchange rate for ${currency} today. Choose another currency.` };
  if (Number(input.expectedMinor) !== price.minor) {
    return {
      ok: false as const,
      repriced: price,
      error: upgrade
        ? `You hold ${upgrade.fromTitle}, so your upgrade price in ${currency} is ${price.label}. Check it and press Buy again.`
        : `Today's price in ${currency} is ${price.label}. Check it and press Buy again.`,
    };
  }

  let orderId: string;
  try {
    const order = await razorpay<{ id: string }>("/orders", {
      amount: price.minor,
      currency,
      receipt: `IBGRES-${Date.now()}-${randomBytes(4).toString("base64url")}`,
      // `product` is how both webhooks tell this order from a tutor payment.
      notes: {
        product: "resources",
        slug,
        user_id: user.id,
        ...(seatQuote && { plan: seatQuote.plan, seats: String(seatQuote.seats) }),
        ...(renewal && { renews: renewal.id }),
        ...(upgrade && { upgrade_from: upgrade.fromSlug }),
      },
    });
    orderId = order.id;
    await prisma.resOrder.create({
      data: {
        userId: user.id,
        productId: product.id,
        gatewayOrderId: orderId,
        currency,
        amount: price.amount,
        amountMinor: price.minor,
        seats: seatQuote?.seats ?? null,
        plan: seatQuote?.plan ?? null,
        renewsLicenseId: renewal?.id ?? null,
        upgradeFrom: upgrade?.fromSlug ?? null,
        upgradeUntil: upgrade?.until ?? null,
      },
    });
  } catch (error) {
    // Includes "Payments are not configured yet." An abandoned order costs nothing.
    return { ok: false as const, error: error instanceof Error ? error.message : "We could not start the payment." };
  }

  const name = [user.firstName, user.lastName].filter(Boolean).join(" ");
  return {
    ok: true as const,
    orderId,
    keyId: (await razorpayKeys())?.keyId ?? "",
    amount: price.minor,
    currency,
    title: seatQuote ? `${product.title} · ${seatQuote.seats} logins${renewal ? " · renewal" : ""}` : product.title,
    prefill: { name: name || undefined, email: user.email || undefined },
    config: checkoutDisplayConfig(currency) ?? null,
  };
}

export async function confirmPaymentAction(input: { orderId: string; paymentId: string; signature: string }) {
  const orderId = String(input?.orderId ?? "");
  const paymentId = String(input?.paymentId ?? "");
  const signature = String(input?.signature ?? "");
  if (!ORDER_ID_RE.test(orderId) || !ORDER_ID_RE.test(paymentId) || !/^[a-f0-9]{64}$/.test(signature)) {
    return { ok: false as const, error: "That payment reference is not valid." };
  }

  const user = await getServerUser();
  if (!user) return { ok: false as const, error: "Sign in again to finish. Your payment is safe." };

  const row = await prisma.resOrder.findUnique({
    where: { gatewayOrderId: orderId },
    select: { userId: true, seats: true, renewsLicenseId: true, product: { select: { slug: true } } },
  });
  if (!row || row.userId !== user.id) return { ok: false as const, error: "We could not find that order on your account." };

  // Checkout's own proof: HMAC-SHA256(order_id|payment_id, key secret).
  const keys = await razorpayKeys();
  if (!keys) return { ok: false as const, error: "Payments are not configured yet." };
  const expected = createHmac("sha256", keys.keySecret).update(`${orderId}|${paymentId}`).digest("hex");
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {
    return { ok: false as const, error: "We could not verify that payment. If money left your account, it unlocks automatically within minutes." };
  }

  try {
    const outcome = await fulfilOrder(orderId);
    if (outcome === "granted" || outcome === "already") {
      // Several logins: straight to seating the learners.
      if (row.renewsLicenseId) return { ok: true as const, href: `/licences/${row.renewsLicenseId}/?renewed=1` };
      if (row.seats && row.seats > 1) return { ok: true as const, href: "/licences/?welcome=1" };
      return { ok: true as const, href: `/student/resources/${row.product.slug}/?welcome=1` };
    }
    return {
      ok: false as const,
      error:
        outcome === "not paid"
          ? "Razorpay has not confirmed the payment yet. It unlocks automatically the moment it does."
          : "We could not confirm this payment. Contact us with your payment reference and we will sort it out.",
    };
  } catch {
    return { ok: false as const, error: "We could not reach Razorpay to confirm. It unlocks automatically within minutes." };
  }
}
