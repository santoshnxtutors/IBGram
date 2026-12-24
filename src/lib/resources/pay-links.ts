import "server-only";

import { randomBytes } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { sharedLimit } from "@/lib/rate-limit-shared";
import { absoluteUrl } from "@/lib/seo/slug-utils";

import { accessTo } from "./access";
import { catalogueItem } from "./catalogue";
import { longDate } from "./licence-mail";
import { PAY_LINK_DAYS, payRequestMessage, type PayRequestInput } from "./pay-link-mail";
import { accessDaysFrom } from "./offer";
import { accessLabel, type ProductDetails } from "./types";
import { saleRefusal } from "./upgrade";

/**
 * "Ask a parent to pay": a student makes a private link for one resource and
 * sends it by email (we send it for them), WhatsApp or any app. Whoever opens
 * it pays without an account, by card from any country or, in India, UPI,
 * netbanking or a wallet; access lands on the STUDENT's account.
 *
 * The link shows the course name, the price and the public summary, never any
 * paid content. One open link per student and resource: asking again
 * refreshes it rather than piling up links. A link pays once, then closes.
 */

export const PAY_TOKEN_RE = /^[A-Za-z0-9_-]{24}$/;

const createLimit = sharedLimit("res-paylink", 10, 24 * 60 * 60_000);
const emailLimit = sharedLimit("res-paylink-mail", 5, 24 * 60 * 60_000);
/** Per link, from the pay page: far above a parent's real retries, well below card testing. */
export const payTryLimit = sharedLimit("res-paylink-try", 12, 60 * 60_000);
const EMAILS_PER_LINK = 3;

const EMAIL_RE = /^[^\s@<>()]{1,64}@[^\s@<>()]{1,190}\.[a-z]{2,24}$/i;
const LINKISH = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|in|io|co|ly|me|xyz|info|link|app)\b)/i;

const clean = (s: unknown, max: number) =>
  String(s ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

export const firstName = (u: { firstName?: string | null; email?: string | null }) =>
  clean(u.firstName, 40) || "Your child";

type Student = { id: string; firstName?: string | null; email: string; accountType?: string | null };

export type PayLinkInput = { parentEmail?: string; parentName?: string; message?: string };

/** What the student's section needs about one link. */
export type PayLinkView = {
  id: string;
  url: string;
  status: "open" | "paid" | "cancelled" | "expired";
  until: string;
  parentEmail: string | null;
  parentName: string | null;
  message: string | null;
  emailsSent: number;
  canEmail: boolean;
  /** The ready-made message for WhatsApp or any app. */
  share: string;
};

function viewOf(
  link: { id: string; token: string; status: string; expiresAt: Date; parentEmail: string | null; parentName: string | null; message: string | null; emailsSent: number },
  ctx: { student: string; course: string; accessDays: number },
  now = new Date(),
): PayLinkView {
  const status = link.status === "open" && link.expiresAt <= now ? "expired" : (link.status as PayLinkView["status"]);
  const url = absoluteUrl(`/pay/${link.token}/`);
  return {
    id: link.id,
    url,
    status,
    until: longDate(link.expiresAt),
    parentEmail: link.parentEmail,
    parentName: link.parentName,
    message: link.message,
    emailsSent: link.emailsSent,
    canEmail: status === "open" && !!link.parentEmail && link.emailsSent < EMAILS_PER_LINK,
    share: payRequestMessage(requestInput(link, ctx, url)),
  };
}

function requestInput(
  link: { parentName: string | null; message: string | null; expiresAt: Date },
  ctx: { student: string; course: string; accessDays: number },
  url: string,
): PayRequestInput {
  return {
    student: ctx.student,
    parent: link.parentName,
    course: ctx.course,
    access: accessLabel(ctx.accessDays),
    message: link.message,
    until: longDate(link.expiresAt),
    link: url,
  };
}

/** Make (or refresh) the student's pay link for one resource. */
export async function createPayLink(student: Student, slug: string, input: PayLinkInput) {
  if (student.accountType === "tutor") {
    return { ok: false as const, error: "Pay links are for students. Buy from your own account, or use a Tutor licence." };
  }
  const product = await catalogueItem(slug);
  if (!product) return { ok: false as const, error: "This resource is not on sale right now." };
  const refusal = await saleRefusal(student.id, product).catch(() => "This resource is not on sale right now.");
  if (refusal) return { ok: false as const, error: refusal };
  if (await accessTo(student.id, product).catch(() => null)) {
    return { ok: false as const, error: "You already have this resource, so there is nothing to pay." };
  }

  const parentEmail = clean(input?.parentEmail, 254).toLowerCase() || null;
  const parentName = clean(input?.parentName, 60) || null;
  const message = clean(input?.message, 280) || null;
  if (parentEmail && !EMAIL_RE.test(parentEmail)) return { ok: false as const, error: "That email address does not look right." };
  if (parentEmail && parentEmail === student.email.trim().toLowerCase()) {
    return { ok: false as const, error: "That is your own email. Enter your parent's email, or leave it empty and share the link yourself." };
  }
  if (message && LINKISH.test(message)) return { ok: false as const, error: "Leave web links out of your note; the pay link is added for you." };

  const now = new Date();
  const expiresAt = new Date(now.getTime() + PAY_LINK_DAYS * 86_400_000);
  const existing = await prisma.resPayLink.findFirst({
    where: { studentId: student.id, productId: product.id, status: "open" },
    orderBy: { createdAt: "desc" },
  });
  // A fresh link counts against the day's ten; refreshing the one open link does not.
  if (!existing && (await createLimit(student.id))) {
    return { ok: false as const, error: "You have made a lot of pay links today. Use one you already have, or try tomorrow." };
  }
  const changedEmail = existing && existing.parentEmail !== parentEmail;
  const link = existing
    ? await prisma.resPayLink.update({
        where: { id: existing.id },
        data: { parentEmail, parentName, message, expiresAt, ...(changedEmail && { emailsSent: 0 }) },
      })
    : await prisma.resPayLink.create({
        data: { token: randomBytes(18).toString("base64url"), studentId: student.id, productId: product.id, parentEmail, parentName, message, expiresAt },
      });
  return { ok: true as const, link: viewOf(link, { student: firstName(student), course: product.title.split(":")[0], accessDays: accessDaysFrom(product) }, now) };
}

/** Send the link to the parent's email, for the student. */
export async function emailPayLink(student: Student, id: string) {
  const link = await prisma.resPayLink.findFirst({
    where: { id: String(id), studentId: student.id },
    include: { product: { select: { title: true, accessDays: true, details: true } } },
  });
  if (!link) return { ok: false as const, error: "That pay link was not found." };
  if (link.status !== "open" || link.expiresAt <= new Date()) return { ok: false as const, error: "This link is closed. Make a new one." };
  if (!link.parentEmail) return { ok: false as const, error: "Add your parent's email first." };
  if (link.emailsSent >= EMAILS_PER_LINK) {
    return { ok: false as const, error: `Already emailed ${EMAILS_PER_LINK} times. Ask them to check spam, or send it on WhatsApp.` };
  }
  if (await emailLimit(student.id)) return { ok: false as const, error: "You have sent a lot of emails today. Send it on WhatsApp, or try tomorrow." };

  const ctx = {
    student: firstName(student),
    course: link.product.title.split(":")[0],
    // An exam pass: the days left to its fixed date, so the message says "5 months", not the row's accessDays.
    accessDays: accessDaysFrom({ accessDays: link.product.accessDays, details: link.product.details as ProductDetails }),
  };
  const url = absoluteUrl(`/pay/${link.token}/`);
  const v = requestInput(link, ctx, url);
  try {
    await sendTemplatedEmail({
      eventType: "resources.pay.request",
      templateKey: "resources.pay.request",
      to: link.parentEmail,
      variables: { student: v.student, parent: v.parent ?? "", course: v.course, access: v.access, message: v.message ?? "", until: v.until, ctaHref: url },
      mustShow: url,
    });
  } catch (error) {
    console.error("[resources] pay link email failed:", error);
    return { ok: false as const, error: "The email did not go. Copy the link or send it on WhatsApp instead." };
  }
  const updated = await prisma.resPayLink.update({ where: { id: link.id }, data: { emailsSent: { increment: 1 } } });
  return { ok: true as const, link: viewOf(updated, ctx) };
}

export async function cancelPayLink(studentId: string, id: string) {
  const { count } = await prisma.resPayLink.updateMany({ where: { id: String(id), studentId, status: "open" }, data: { status: "cancelled" } });
  return count > 0 ? { ok: true as const } : { ok: false as const, error: "That link is already closed." };
}

/** The student's links for one resource, newest first: the open one, and any paid or closed in the last 30 days. */
export async function payLinksFor(student: Student, slug: string): Promise<PayLinkView[]> {
  const product = await catalogueItem(slug);
  if (!product) return [];
  const since = new Date(Date.now() - 30 * 86_400_000);
  const rows = await prisma.resPayLink.findMany({
    where: { studentId: student.id, productId: product.id, OR: [{ status: "open" }, { createdAt: { gte: since } }] },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  const ctx = { student: firstName(student), course: product.title.split(":")[0], accessDays: accessDaysFrom(product) };
  return rows.map((row) => viewOf(row, ctx));
}

/** What the public pay page may show. Nothing of the paid content: title, summary, outline headings. */
export async function payLinkPage(token: string) {
  if (!PAY_TOKEN_RE.test(token)) return null;
  const link = await prisma.resPayLink.findUnique({
    where: { token },
    include: {
      student: { select: { id: true, firstName: true } },
      product: { select: { slug: true } },
    },
  });
  if (!link) return null;
  const product = await catalogueItem(link.product.slug);
  const covered = link.status === "open" && product ? !!(await accessTo(link.student.id, product).catch(() => null)) : false;
  const status =
    link.status === "paid"
      ? "paid"
      : link.status === "cancelled"
        ? "cancelled"
        : link.expiresAt <= new Date()
          ? "expired"
          : !product
            ? "unavailable"
            : covered
              ? "covered"
              : "open";
  return {
    id: link.id,
    status: status as "open" | "paid" | "cancelled" | "expired" | "unavailable" | "covered",
    student: firstName(link.student),
    studentId: link.student.id,
    parentName: link.parentName,
    message: link.message,
    until: longDate(link.expiresAt),
    product,
  };
}

/** Inside fulfilOrder's transaction: the link that paid closes. */
export async function closePaidLink(tx: Prisma.TransactionClient, payLinkId: string, paidAt: Date) {
  await tx.resPayLink.updateMany({ where: { id: payLinkId, status: { not: "paid" } }, data: { status: "paid", paidAt } });
}

/** To the student, once a pay link is paid: it is open. Best-effort. */
export async function sendPaidNotice(orderId: string) {
  const order = await prisma.resOrder.findUnique({
    where: { id: orderId },
    select: {
      payerName: true,
      user: { select: { email: true, firstName: true } },
      product: { select: { slug: true, title: true } },
    },
  });
  if (!order?.user?.email) return;
  const link = absoluteUrl(`/student/resources/${order.product.slug}/`);
  try {
    await sendTemplatedEmail({
      eventType: "resources.pay.paid",
      templateKey: "resources.pay.paid",
      to: order.user.email,
      variables: { name: clean(order.user.firstName, 40) || "there", payer: order.payerName ?? "", course: order.product.title.split(":")[0], ctaHref: link },
    });
  } catch (error) {
    console.error("[resources] could not tell the student their pay link was paid:", error);
  }
}
