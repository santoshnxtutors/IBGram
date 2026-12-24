import "server-only";

import { prisma } from "@/lib/db";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { formatDateTime } from "@/lib/payment-options";
import { paymentStatus, razorpay } from "@/lib/razorpay";

import { priceLabel } from "./money";
import { accessEnd } from "./offer";
import { recordSale, type Sale } from "./sale";
import { scopeFor, type ProductDetails } from "./types";
import { licenseFromOrder, renewLicense } from "./licenses";
import { closePaidLink, sendPaidNotice } from "./pay-links";

/**
 * Turning a paid Razorpay order into access. The confirm action (the
 * buyer's browser, the moment Checkout closes) and the webhook (Razorpay,
 * whenever it delivers) both call `fulfilOrder`; whichever lands first
 * grants, the other finds nothing left to do.
 *
 * Nothing about the payment is taken from the caller. The order is re-read
 * from Razorpay: that it is ours (`notes.product`), that it is paid, and that
 * the amount and currency are the ones we created it for.
 */

export type Fulfilment = "granted" | "already" | "not ours" | "not paid" | "mismatch" | "no account";

/**
 * The invoice and the ledger entry, after access. Best-effort here (access
 * must never wait on the books), and self-healing: every later delivery for
 * a paid order calls it again, and `recordSale` writes only what is missing.
 */
async function books(orderId: string): Promise<Sale | null> {
  return recordSale(orderId).catch((error: unknown) => {
    console.error(`[resources] could not record the sale for order ${orderId}:`, error);
    return null;
  });
}

type GatewayOrder = {
  status: "created" | "attempted" | "paid";
  amount?: number;
  currency?: string;
  notes?: Record<string, unknown> | unknown[] | null;
};

export async function fulfilOrder(gatewayOrderId: string): Promise<Fulfilment> {
  // The indexed lookup first: an order we never created costs no API call.
  const row = await prisma.resOrder.findUnique({
    where: { gatewayOrderId },
    select: {
      id: true,
      userId: true,
      status: true,
      currency: true,
      amountMinor: true,
      seats: true,
      plan: true,
      renewsLicenseId: true,
      upgradeUntil: true,
      payLinkId: true,
      productId: true,
      product: { select: { slug: true, kind: true, title: true, accessDays: true, details: true } },
    },
  });
  if (!row) return "not ours";
  const details = (row.product.details ?? {}) as ProductDetails;
  if (row.status === "paid") {
    await books(row.id);
    return "already";
  }

  const [order, list] = await Promise.all([
    razorpay<GatewayOrder>(`/orders/${gatewayOrderId}`),
    razorpay<{ items?: { id: string; status: "created" | "authorized" | "captured" | "refunded" | "failed"; method?: string | null; created_at?: number }[] }>(
      `/orders/${gatewayOrderId}/payments`,
    ),
  ]);
  const notes = (order.notes && !Array.isArray(order.notes) ? order.notes : {}) as Record<string, unknown>;
  if (notes.product !== "resources") return "not ours";

  const payments = list.items ?? [];
  if (paymentStatus(order.status, payments) !== "paid") return "not paid";
  if (order.amount !== row.amountMinor || order.currency !== row.currency) {
    console.error(`[resources] order ${gatewayOrderId} is ${order.amount} ${order.currency}, expected ${row.amountMinor} ${row.currency}`);
    return "mismatch";
  }

  const captured = payments.find((p) => p.status === "captured" || p.status === "refunded");
  const paidAt = captured?.created_at ? new Date(captured.created_at * 1000) : new Date();

  const outcome = await prisma.$transaction(async (tx): Promise<Fulfilment> => {
    // The idempotency key: only the delivery that flips the row grants.
    const { count } = await tx.resOrder.updateMany({
      where: { id: row.id, status: { not: "paid" } },
      data: { status: "paid", paidAt, gatewayPaymentId: captured?.id ?? null },
    });
    if (count === 0) return "already";
    if (!row.userId) return "no account";

    const scope = scopeFor(row.product);
    const now = new Date();
    // The Family plan seats two children; the parent who paid holds no login of their own.
    const familyPlan = row.plan === "family" && !!row.seats;
    if (!familyPlan) {
      const current = await tx.resAccess.findFirst({
        where: { userId: row.userId, scope, revokedAt: null, validUntil: { gt: now } },
        orderBy: { validUntil: "desc" },
        select: { validUntil: true },
      });
      // Buying again before the year is up adds a year; it does not restart one.
      const from = current?.validUntil && current.validUntil > now ? current.validUntil : now;
      // An upgrade (Standard to Extended, SL to HL) runs to the end of the access it was priced against;
      // an exam pass to its fixed date; anything else its own length.
      const upgradedTo = row.upgradeUntil && row.upgradeUntil > now ? row.upgradeUntil : null;
      await tx.resAccess.create({
        data: {
          userId: row.userId,
          scope,
          validUntil: upgradedTo ?? accessEnd({ accessDays: row.product.accessDays, details }, from),
          source: "payment",
          orderId: row.id,
        },
      });
    }
    // Paid by a parent through the student's pay link: that link closes.
    if (row.payLinkId) await closePaidLink(tx, row.payLinkId, paidAt);
    // Several logins: the buyer (tutor, school, group lead) also gets a licence to seat learners on.
    if (row.renewsLicenseId && row.seats) {
      // A renewal extends the licence it names and every seat on it; no new licence.
      await renewLicense(tx, { licenseId: row.renewsLicenseId, ownerId: row.userId, seats: row.seats, accessDays: row.product.accessDays, accessUntil: details.accessUntil });
    } else if (row.seats && row.seats > 1 && row.plan) {
      await licenseFromOrder(tx, {
        id: row.id,
        userId: row.userId,
        seats: row.seats,
        plan: row.plan,
        productId: row.productId,
        validUntil: accessEnd({ accessDays: row.product.accessDays, details }, now),
        title: row.product.title.split(":")[0],
      });
    }
    return "granted";
  });

  const sale = outcome === "granted" || outcome === "already" || outcome === "no account" ? await books(row.id) : null;
  if (outcome === "granted") {
    await sendReceipt(row.id, sale?.number ?? null).catch(() => undefined);
    if (row.payLinkId) await sendPaidNotice(row.id).catch(() => undefined);
  }
  return outcome;
}

/** A failed attempt. The buyer may try again on the same order, so a later success still wins. */
export async function failOrder(gatewayOrderId: string): Promise<string> {
  const { count } = await prisma.resOrder.updateMany({
    where: { gatewayOrderId, status: "created" },
    data: { status: "failed" },
  });
  return count > 0 ? "marked failed" : "nothing to mark";
}

/** The same receipt template a tutor payment sends. Best-effort: access is already granted. */
async function sendReceipt(orderId: string, invoiceNumber: string | null) {
  const order = await prisma.resOrder.findUnique({
    where: { id: orderId },
    select: {
      gatewayOrderId: true,
      gatewayPaymentId: true,
      currency: true,
      amount: true,
      paidAt: true,
      payerEmail: true,
      payerName: true,
      product: { select: { title: true } },
      user: { select: { email: true, firstName: true, lastName: true } },
    },
  });
  // A parent who paid through a pay link gets the receipt; otherwise the account holder.
  const to = order?.payerEmail ?? order?.user?.email;
  if (!order || !to) return;
  const student = [order.user?.firstName, order.user?.lastName].filter(Boolean).join(" ");
  try {
    await sendTemplatedEmail({
      eventType: "payment.succeeded",
      templateKey: "payment.receipt",
      to,
      variables: {
        customerName: (order.payerEmail ? order.payerName : student) || "there",
        orderId: order.gatewayOrderId,
        amount: priceLabel(Number(order.amount), order.currency),
        paidOn: formatDateTime(order.paidAt ?? new Date()),
        tutorName: "",
        description: `IBGram Resources: ${order.product.title}${order.payerEmail && student ? ` for ${student}` : ""}${invoiceNumber ? ` (invoice ${invoiceNumber}${order.payerEmail ? "" : ", in Payments on your dashboard"})` : ""}`,
        method: "",
        transactionId: order.gatewayPaymentId ?? "",
      },
    });
  } catch (error) {
    console.error("[resources] could not email the receipt:", error);
  }
}
