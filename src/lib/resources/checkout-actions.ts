"use server";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { razorpayKeys } from "@/lib/integrations/runtime";
import { checkoutDisplayConfig } from "@/lib/payment-options";
import { ORDER_ID_RE, razorpay } from "@/lib/razorpay";
import { loginPath } from "@/lib/return-to";

import { catalogueItem, productsBySlug } from "./catalogue";
import { quote as licenseQuote, type PlanKey } from "./license-plans";
import { renewalOf } from "./licenses";
import { priceLabel } from "./money";
import { effectivePrice, splitLocal, type Credit } from "./offer";
import { fulfilOrder } from "./orders";
import { planGate } from "./org-rules";
import { buyerOf } from "./orgs";
import { payableCurrencies, priceFor, todaysPriceFor } from "./pricing";
import { alreadyHas, offerFor, saleRefusal } from "./upgrade";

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
 * Every price is today's (`effectivePrice`: a launch price while it runs),
 * less this buyer's credits (`offerFor`: an upgrade, a paid trial), computed
 * here with the server's clock. Licences take no credits.
 *
 * Every answer is `{ ok: true, … }` or `{ ok: false, error }`, never a throw.
 */

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function quoteAction(slug: string, currency: string) {
  if (!SLUG.test(slug) || !/^[A-Z]{3}$/.test(currency)) return null;
  const [product, payable] = await Promise.all([catalogueItem(slug), payableCurrencies().catch(() => ["INR", "USD"])]);
  if (!product || !payable.includes(currency)) return null;
  // A buyer with credits (an SL or Standard held, a paid trial) sees their own price; everyone else today's price.
  const user = await getServerUser().catch(() => null);
  const offer = await offerFor(user?.id ?? null, product).catch(() => null);
  if (offer && offer.credits.length) return priceFor({ priceUsd: offer.payUsd }, currency).catch(() => null);
  return todaysPriceFor(product, currency).catch(() => null);
}

export type OfferView = {
  /** Today's price before credits, with the set price struck through while a launch price runs. */
  base: Awaited<ReturnType<typeof todaysPriceFor>>;
  /** What this buyer pays: the figure on the Buy button. */
  price: Awaited<ReturnType<typeof priceFor>>;
  /** One line per credit, in the same currency; the lines add up to base − price. */
  credits: { label: string; amount: number; text: string }[];
  /** Why this login cannot buy it (a trial already had, an exam pass past its date), or null. */
  refusal: string | null;
  owned: boolean;
  /** An upgrade's end date: the new access ends when the held one would have. */
  upgradeUntil: string | null;
};

/** Credit lines in the buyer's currency: in dollars exactly, else the local difference split over the lines. */
function creditLines(credits: Credit[], base: { amount: number; currency: string }, pay: { amount: number }) {
  const local = base.currency === "USD" ? credits.map((c) => c.usd) : splitLocal(Math.max(0, base.amount - pay.amount), credits);
  return credits.map((c, i) => ({ label: c.label, amount: local[i], text: `−${priceLabel(local[i], base.currency)}` }));
}

/**
 * The signed-in buyer's own offer for one product, for the price box: today's
 * price, each credit as its own line, what they pay, and whether they may buy.
 * Null for a visitor who is not signed in (they see the shelf price).
 */
export async function offerAction(slug: string, currency: string): Promise<OfferView | null> {
  if (!SLUG.test(slug) || !/^[A-Z]{3}$/.test(currency)) return null;
  const user = await getServerUser().catch(() => null);
  if (!user) return null;
  const [product, payable] = await Promise.all([catalogueItem(slug), payableCurrencies().catch(() => ["INR", "USD"])]);
  if (!product || !payable.includes(currency)) return null;
  const [refusal, owned, offer] = await Promise.all([
    saleRefusal(user.id, product).catch(() => null),
    alreadyHas(user.id, product).catch(() => false),
    offerFor(user.id, product).catch(() => null),
  ]);
  if (!offer) return null;
  const [base, price] = await Promise.all([todaysPriceFor(product, currency).catch(() => null), priceFor({ priceUsd: offer.payUsd }, currency).catch(() => null)]);
  if (!base || !price) return null;
  return {
    base,
    price: offer.credits.length ? price : base,
    credits: offer.credits.length ? creditLines(offer.credits, base, price) : [],
    refusal,
    owned,
    upgradeUntil: offer.upgrade?.until?.toISOString() ?? null,
  };
}

/** A multi-login licence's price in one currency: the plan's seat price (a share of today's price) times the seats, converted like any price. */
export async function licenseQuoteAction(slug: string, plan: string, seats: number, currency: string) {
  if (!SLUG.test(slug) || !/^[A-Z]{3}$/.test(currency)) return null;
  const product = await catalogueItem(slug);
  if (!product) return null;
  const q = licenseQuote(effectivePrice(product).priceUsd, plan as PlanKey, Number(seats), product.details.licence, { family: !!product.details.family });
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
  const family = !!product.details.family;
  if (licensed && !family && (product.kind === "bundle" || product.kind === "pass")) {
    return { ok: false as const, error: "Licences are sold per course. Choose a course to buy logins for a class." };
  }
  if (licensed && family && (renewal?.plan ?? input.plan) !== "family") {
    return { ok: false as const, error: "The Family Pass is sold as the Family plan only: two children, one payment." };
  }
  if (!renewal) {
    // Off sale (an exam pass past its date, the retired pass), a trial already had, the Family Pass bought as one login.
    const refusal = await saleRefusal(licensed ? null : user.id, product, { asLicence: licensed }).catch(() => "This resource is not on sale right now.");
    if (refusal) return { ok: false as const, error: refusal };
  }

  // A teacher may own a copy and still buy seats for a class.
  const owned = licensed ? false : await alreadyHas(user.id, product).catch(() => false);
  if (owned) return { ok: false as const, owned: `/student/resources/${slug}/`, error: "You already have this resource." };

  const payable = await payableCurrencies().catch(() => ["INR", "USD"]);
  if (!payable.includes(currency)) return { ok: false as const, error: `We cannot take payment in ${currency} yet. Choose another currency.` };

  const seatQuote = licensed
    ? licenseQuote(effectivePrice(product).priceUsd, (renewal?.plan ?? input.plan) as PlanKey, Number(input.seats), product.details.licence, { family })
    : null;
  if (licensed && !seatQuote) return { ok: false as const, error: "That number of logins is not available on this plan." };
  if (seatQuote) {
    // Tutor needs a tutor account, School an approved organisation; checked here, not only in the card.
    const gate = planGate(await buyerOf(user), seatQuote.plan);
    if (!gate.ok) return { ok: false as const, error: gate.error, ...(gate.apply && { apply: "/licences/apply/" }) };
  }
  // One learner: today's price less their credits (SL or Standard held, a paid trial). Licences take none.
  const offer = licensed ? null : await offerFor(user.id, product).catch(() => null);
  if (!licensed && !offer) return { ok: false as const, error: "We could not price this right now. Try again in a moment." };
  const price = await priceFor({ priceUsd: seatQuote ? seatQuote.totalUsd : offer!.payUsd }, currency).catch(() => null);
  if (!price) return { ok: false as const, error: `There is no exchange rate for ${currency} today. Choose another currency.` };
  const credited = offer?.credits ?? [];
  if (Number(input.expectedMinor) !== price.minor) {
    return {
      ok: false as const,
      repriced: price,
      error: credited.length
        ? `With ${credited.map((c) => `${c.label.replace(/^Your /, "your ")} (−${priceLabel(c.usd, "USD")})`).join(" and ")} taken off, your price in ${currency} is ${price.label}. Check it and press Buy again.`
        : `Today's price in ${currency} is ${price.label}. Check it and press Buy again.`,
    };
  }
  const upgrade = offer?.upgrade ?? null;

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
        ...(credited.length > 0 && { credits: credited.map((c) => `${c.slug} ${c.usd.toFixed(2)} USD`).join("; ") }),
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
        // Every credit this order uses (comma-separated slugs), so none is used twice.
        upgradeFrom: offer?.spent ?? null,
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
    title: seatQuote
      ? `${product.title} · ${family ? "Family, 2 children" : `${seatQuote.seats} logins`}${renewal ? " · renewal" : ""}`
      : [product.title, ...credited.map((c) => `${c.label} −${priceLabel(c.usd, "USD")}`)].join(" · "),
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
