import { emitEvent } from "@/lib/automation/emit";
import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import { openConversation, displayName } from "@/lib/chat/service";
import { ensureStudentAccount } from "@/lib/students";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { dispatchEvent } from "@/lib/notifications/event";
import { formatDateTime, formatMoney, formatPaymentMethod } from "@/lib/payment-options";
import { toMoney, toStored } from "@/lib/money/decimal";
import { postPaymentToLedger } from "@/lib/money/post-payment";
import { razorpayKeys } from "@/lib/integrations/runtime";
import { settleInvoicePayment } from "@/lib/student/invoice-payment";

// Server-only Razorpay PG client. Env names match .env and .github/workflows/deploy.yml; the
// integrations hub's `razorpay` row is read ahead of them (src/lib/integrations/runtime.ts).
// Payment.orderId is Razorpay's own order id (order_XXXXXXXXXXXXXX), so status can always be re-read from Razorpay.

type OrderStatus = "created" | "attempted" | "paid";

type RazorpayPayment = {
  id: string;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
  method?: string | null;
  created_at?: number | null;
  acquirer_data?: { rrn?: string | null; bank_transaction_id?: string | null; upi_transaction_id?: string | null } | null;
};

export const ORDER_ID_RE = /^[\w-]{3,45}$/;

export async function razorpay<T>(path: string, body?: unknown): Promise<T> {
  // The integrations hub's pair when it holds one, else .env — both halves from one place.
  const keys = await razorpayKeys();
  if (!keys) throw new Error("Payments are not configured yet.");
  const { keyId, keySecret } = keys;

  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.description || `Razorpay request failed (${res.status})`);
  return json as T;
}

/** Maps a Razorpay order and its payment attempts to our PaymentStatus. */
export function paymentStatus(orderStatus: OrderStatus, payments: Pick<RazorpayPayment, "status">[]) {
  // A refunded payment was captured first, so the order still reads "paid" and the invoice stays valid.
  if (orderStatus === "paid" || payments.some((p) => p.status === "captured")) return "paid" as const;
  // "authorized" means the money is held but not captured yet - turn on auto-capture in the dashboard.
  if (payments.some((p) => p.status === "authorized" || p.status === "created")) return "pending" as const;
  if (orderStatus === "created" && payments.length === 0) return "pending" as const;
  return "failed" as const;
}

/** Razorpay webhook signature: hex(HMAC-SHA256(raw body, webhook secret)). */
export function isValidWebhookSignature(rawBody: string, signature: string, secret: string | undefined) {
  if (!secret || !signature) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"));
  const received = Buffer.from(signature);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

/**
 * Razorpay's own words for why the last attempt on an order did not go through, so a failed payment
 * page tells the customer something they can act on instead of a generic "please try again".
 * Best-effort: never let this break the page.
 */
export async function lastFailureReason(orderId: string) {
  const list = await razorpay<{ items?: { error_description?: string | null }[] }>(`/orders/${orderId}/payments`).catch(() => null);
  return list?.items?.at(-1)?.error_description || null;
}

/**
 * Copies an order's real status from Razorpay into the Payment table. Completed paid rows are final.
 *
 * Every caller (webhook, both result pages, the admin sync, a replay, a void)
 * comes through here, so this is also where a paid order settles the invoice it
 * was opened for, or flags money the invoice can no longer take. Including a
 * row staff marked paid by hand, and a completed row whose settle failed once.
 */
export async function syncPayment(orderId: string) {
  const existing = await prisma.payment.findUnique({ where: { orderId } });
  if (!existing) return existing;
  if (existing.status === "paid" && existing.gatewayPaymentId) {
    await settleInvoice(orderId);
    return existing;
  }

  const [order, list] = await Promise.all([
    razorpay<{ status: OrderStatus; notes?: unknown }>(`/orders/${orderId}`),
    razorpay<{ items?: RazorpayPayment[] }>(`/orders/${orderId}/payments`),
  ]);
  const payments = list.items ?? [];
  const status = paymentStatus(order.status, payments);
  const success = payments.find((p) => p.status === "captured" || p.status === "refunded");
  const acquirer = success?.acquirer_data;

  // Guarded write: a slower, older sync can never turn a paid row back into pending/failed.
  const { count } = await prisma.payment.updateMany({
    where:
      status === "paid"
        ? { orderId, OR: [{ status: { not: "paid" } }, { gatewayPaymentId: null }] }
        : { orderId, status: { not: "paid" } },
    data: {
      status,
      ...(success && {
        gatewayPaymentId: success.id,
        paymentMethod: success.method ?? null,
        bankReference: acquirer?.rrn || acquirer?.bank_transaction_id || acquirer?.upi_transaction_id || null,
        paidAt: new Date(success.created_at ? success.created_at * 1000 : Date.now()),
      }),
    },
  });
  const payment = await prisma.payment.findUnique({ where: { orderId } });

  // Once per transition into failed (count > 0 only on the sync that wrote it),
  // after the write, and never able to fail the sync.
  if (payment?.status === "failed" && existing.status !== "failed" && count > 0) {
    await emitEvent("payment.failed", "Payment", payment.id, { ...payment });
    // The notification matrix's rules; never raised without an account to name.
    const failedFor = paymentRecipients(payment);
    if (failedFor.length > 0) {
      await dispatchEvent({
        type: "payment.failed",
        subjectType: "Payment",
        subjectId: payment.id,
        payload: { userIds: failedFor, orderId: payment.orderId, amount: String(payment.amount), currency: payment.currency },
      });
    }
  }

  // The receipt and the chat unlock fire exactly once: `count` is 1 only on the sync that actually
  // wrote the row (so the webhook and the result page landing together cannot both send), and
  // requiring `success` means gatewayPaymentId is now stored, which makes every later sync of this
  // order return early at the top. Past paid rows already carry that id, so none of them re-send.
  if (payment?.status === "paid" && count > 0 && success) {
    /**
     * The bookkeeping, before the emails.
     *
     * This is the only writer that marks a real gateway payment paid, and
     * until now it wrote the status and nothing else — so every rupee the
     * business had actually taken was absent from the ledger while every
     * balance check passed, because an empty table balances.
     *
     * First, because a failure here is the one worth knowing about; the
     * receipt and the chat unlock are not accounting. It never throws: the
     * payment is already correct and the customer must not see a failure
     * because a ledger row could not be written.
     */
    const posted = await postPaymentToLedger(payment.id);
    if (!posted.posted && posted.reason !== "already posted") {
      console.error(`[money] payment ${payment.orderId} was not posted to the ledger: ${posted.reason}`);
    }

    await sendPaymentReceipt(payment);

    /**
     * The account, then the link, then the chat.
     *
     * The chat unlock used to be the only thing that created a first-time
     * payer's account, and it stops when the tutor has no login. The payment
     * then stayed linked to nobody, `fulfilPackage` refused it, and no package
     * or invoice was ever written, because every later sync returns early.
     */
    const created = await firstTimePayerAccount(payment);
    await linkPaymentStudent(payment);
    // Paying for a tutor permanently opens that student <-> tutor thread.
    await unlockTutorChat(payment, created);

    /**
     * Raise the event, so the §5.3 notification matrix can act on a payment.
     *
     * Last, and deliberately so. It is placed after `linkPaymentStudent`
     * because the payload MUST carry the payer's user id, and that id does not
     * exist until the link runs for a first-time payer.
     *
     * Why that matters more than ordering usually does: `resolveAudience`
     * narrows to named users only when the payload names some
     * (`narrow = named.length > 0`). Dispatch this without an id and a rule
     * for audience `student` resolves to EVERY student on the platform — one
     * payment would email the entire user base, irrevocably.
     *
     * So if no account can be identified, the event is NOT raised. A staff
     * rule losing one notification is a small, recoverable loss; a broadcast
     * to every customer is not, and "notify nobody" is the only safe default
     * when the audience cannot be bounded.
     */
    const payer = await prisma.payment
      .findUnique({ where: { id: payment.id }, select: { studentId: true, payerUserId: true } })
      .catch(() => null);

    if (payer?.studentId) {
      // `dispatchEvent` never throws, and nothing below depends on it, so a
      // broken notification rule cannot disturb a captured payment.
      await dispatchEvent({
        type: "payment.succeeded",
        subjectType: "Payment",
        subjectId: payment.id,
        payload: {
          // Child and paying parent; see paymentRecipients for why it is never empty.
          userIds: paymentRecipients(payer),
          orderId: payment.orderId,
          amount: String(payment.amount),
          currency: payment.currency,
        },
      });
    }
  }

  if (payment?.status === "paid") await settleInvoice(orderId, invoiceIdOf(order.notes));
  return payment;
}

/**
 * The invoice an order was opened for (`startInvoicePayment` puts its id in the
 * order's notes), so a capture is matched even after the invoice moved on.
 * Razorpay sends `[]` when an order has no notes.
 */
function invoiceIdOf(notes: unknown): string | null {
  const id = (notes as { invoice_id?: unknown } | null)?.invoice_id;
  return typeof id === "string" && id ? id : null;
}

/**
 * Best-effort, like the receipt: the payment row is already right. The webhook
 * settles again itself and answers 500 on a failure, and any later sync of
 * this order retries, so a failure here is logged rather than thrown.
 */
async function settleInvoice(orderId: string, invoiceId: string | null = null) {
  await settleInvoicePayment(orderId, { invoiceId }).catch((error: unknown) => {
    console.error(`[payment] the invoice for order ${orderId} was not settled:`, error);
  });
}

/**
 * Attach a paid payment to the student account that paid it.
 *
 * `Payment.studentId` exists, is indexed, and the schema says outright why:
 * answering "what has this student paid?" with a case-insensitive text match
 * on an email column is both slow and wrong. The admin console's manual
 * payment action has always set it. The live checkout never did — so every
 * real payment on the system had `studentId = null`, and the student record
 * fell back to matching on the address, which misses a parent who paid from
 * their own email and breaks entirely for an account with no address.
 *
 * Deliberately does NOT create an account. `ensureStudentAccount` owns that,
 * because creating one sends credentials, and a payment should not quietly
 * issue a login to whatever address was typed into the checkout box. This
 * links to an account that already exists — including the one
 * `firstTimePayerAccount` just created, which is why it runs after it.
 *
 * Guarded on `studentId: null` in the WHERE rather than an `if` around the
 * update, so two syncs landing together cannot fight over it, and never
 * reassigns a link somebody set by hand.
 */
async function linkPaymentStudent(payment: { id: string; studentId?: string | null; customerEmail: string }) {
  try {
    if (payment.studentId) return;
    const email = payment.customerEmail?.trim();
    if (!email) return;

    const account = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    if (!account) return;

    await prisma.payment.updateMany({
      where: { id: payment.id, studentId: null },
      data: { studentId: account.id },
    });
  } catch (error) {
    // Best-effort, like the receipt and the unlock: the payment itself is
    // correct and a customer must never see a failure because an attribution
    // could not be written.
    console.error(`[money] could not link payment ${payment.id} to a student:`, error);
  }
}

/**
 * Emails the customer their invoice the moment the payment is captured. Best-effort: a mail
 * failure must never make Razorpay retry a payment that already went through.
 */
async function sendPaymentReceipt(payment: {
  orderId: string;
  amount: unknown;
  currency: string;
  customerName: string;
  customerEmail: string;
  tutorName: string | null;
  note: string | null;
  paymentMethod: string | null;
  gatewayPaymentId: string | null;
  paidAt: Date | null;
  createdAt: Date;
}) {
  try {
    // `payment.succeeded` is transactional: a receipt must reach the customer
    // even while the kill switch is on, or the next call is a billing dispute.
    await sendTemplatedEmail({
      eventType: "payment.succeeded",
      templateKey: "payment.receipt",
      to: payment.customerEmail,
      variables: {
        customerName: payment.customerName,
        orderId: payment.orderId,
        amount: formatMoney(Number(payment.amount), payment.currency),
        paidOn: formatDateTime(payment.paidAt ?? payment.createdAt),
        tutorName: payment.tutorName ?? "",
        description: payment.note ?? "",
        method: formatPaymentMethod(payment.paymentMethod) ?? "",
        transactionId: payment.gatewayPaymentId ?? "",
      },
    });
  } catch (error) {
    console.error("[payment] could not email the invoice:", error);
  }
}

/**
 * Who is told a payment succeeded: the child whose lessons these are, and the
 * parent who paid when that is somebody else.
 *
 * Never empty when `studentId` is set — and the caller only dispatches when it
 * is, because a `payment.succeeded` event with no ids resolves a `student` rule
 * to EVERY student on the platform. Deduplicated, because a student paying for
 * themselves has both fields pointing at one account.
 */
export function paymentRecipients(ids: { studentId: string | null; payerUserId: string | null }): string[] {
  return [...new Set([ids.studentId, ids.payerUserId].filter((id): id is string => Boolean(id)))];
}

/**
 * Whose tutor chat a payment opens, when it is not the payer's own.
 *
 * Returns the BENEFICIARY's account id when a parent paid for a child, and
 * null when the payer is the student — in which case the caller keeps using
 * the account behind the email that paid. Without this a parent renewing a
 * child's package opened a parent-to-tutor chat, and the child got nothing.
 */
export function chatBeneficiary(ids: { studentId: string | null; payerUserId: string | null } | null): string | null {
  if (!ids?.studentId || !ids.payerUserId) return null;
  return ids.payerUserId !== ids.studentId ? ids.studentId : null;
}

type CreatedAccount = { id: string; credentials: { email: string; password: string } | null };

/**
 * The account for a first-time payer, made before anything needs it.
 *
 * Only when the payment names a tutor and no account at all. Never from the
 * payer's email when `payerUserId` is set: that is a signed-in parent paying
 * for a child whose account already exists. `credentials` is set only for an
 * account created just now. Best-effort, like everything after a capture.
 */
async function firstTimePayerAccount(payment: {
  orderId: string;
  tutorId: string | null;
  studentId: string | null;
  payerUserId: string | null;
  customerEmail: string;
  customerName: string;
}): Promise<CreatedAccount | null> {
  if (!payment.tutorId || payment.studentId || payment.payerUserId) return null;
  try {
    return await ensureStudentAccount(payment.customerEmail, payment.customerName);
  } catch (error) {
    console.error(`[payment] could not create an account for order ${payment.orderId}:`, error);
    return null;
  }
}

/**
 * Opens a permanent conversation between the student a captured payment
 * belongs to and the tutor they paid for, notifying both sides. It creates no
 * account: `syncPayment` has already made and linked one for a first-time
 * payer. Best-effort: a failure here must never make the webhook retry a
 * payment that already succeeded.
 */
async function unlockTutorChat(
  payment: {
    orderId: string;
    tutorId: string | null;
    customerName: string;
    amount: unknown;
    currency: string;
  },
  created: CreatedAccount | null,
) {
  if (!payment.tutorId) return;
  try {
    const tutor = await prisma.tutor.findUnique({ where: { id: payment.tutorId }, select: { userId: true } });
    if (!tutor?.userId) {
      // No thread, so no chat.unlocked email carries a new account's login.
      // Sent on its own as `user.credentials`, which the kill switch does not
      // swallow: without it the payer holds an account they cannot open.
      if (created?.credentials) {
        await sendTemplatedEmail({
          eventType: "user.credentials",
          templateKey: "student.credentials",
          to: created.credentials.email,
          variables: { name: payment.customerName, ...created.credentials },
        });
      }
      return;
    }

    /**
     * Whose chat this opens: the STUDENT's, never the payer's.
     *
     * `customerEmail` is whoever typed their card in. When a parent renews a
     * child's package that is the parent, and using it here opened a
     * parent-to-tutor conversation and emailed both of them "chat unlocked" —
     * the child, whose lessons these are, got nothing. The row's `studentId`
     * is the beneficiary, and for a first-time payer it is the account linked
     * a moment ago (`created` only if that link could not be written).
     */
    const ids = await prisma.payment
      .findFirst({ where: { orderId: payment.orderId }, select: { studentId: true } })
      .catch(() => null);
    const studentId = ids?.studentId ?? created?.id;
    if (!studentId || studentId === tutor.userId) return;

    // Login details only for an account created just now; an existing
    // account's email must not read as a freshly created one.
    const account: CreatedAccount = {
      id: studentId,
      credentials: created?.id === studentId ? created.credentials : null,
    };

    await openConversation(account.id, tutor.userId, true);

    const [student, tutorUser] = await Promise.all([
      prisma.user.findUnique({ where: { id: account.id }, select: { email: true, firstName: true, lastName: true } }),
      prisma.user.findUnique({ where: { id: tutor.userId }, select: { email: true, firstName: true, lastName: true } }),
    ]);
    if (!student || !tutorUser) return;

    // `toStored`, not `Number(...).toFixed(2)`: float toFixed rounds DOWN
    // at a half-paisa boundary ((1.005).toFixed(2) is "1.00"), and an
    // amount in an email to a customer should match the invoice exactly.
    const amount = `${payment.currency} ${toStored(toMoney(payment.amount))}`;
    // `access.granted` is not transactional — the chat-unlocked notice is a
    // nudge, and the receipt above is what the payment actually owes them.
    // A brand-new account's password goes in its own `student.credentials`
    // email as `user.credentials`, because the kill switch swallowing the only
    // copy of somebody's login would lock them out of what they just paid for.
    // Separate, not folded in: the editable `chat.unlocked` template has no
    // login fields.
    await Promise.all([
      account.credentials
        ? sendTemplatedEmail({
            eventType: "user.credentials",
            templateKey: "student.credentials",
            to: student.email,
            variables: { name: displayName(student), ...account.credentials },
          })
        : null,
      sendTemplatedEmail({
        eventType: "access.granted",
        templateKey: "chat.unlocked",
        to: student.email,
        variables: {
          recipientName: displayName(student),
          otherPartyName: displayName(tutorUser),
          viewerRole: "student",
          amount,
        },
      }),
      sendTemplatedEmail({
        eventType: "access.granted",
        templateKey: "chat.unlocked",
        to: tutorUser.email,
        variables: {
          recipientName: displayName(tutorUser),
          otherPartyName: displayName(student),
          viewerRole: "tutor",
          amount,
        },
      }),
    ]);
  } catch (error) {
    console.error("[payment] could not unlock tutor chat:", error);
  }
}
