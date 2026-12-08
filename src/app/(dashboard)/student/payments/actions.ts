"use server";

import { randomBytes } from "node:crypto";

import { revalidatePath } from "next/cache";

import { z } from "zod";

import { columnReady } from "@/lib/admin/schema-ready";
import { getServerUser } from "@/lib/auth/server";
import { PER_SESSION_NOTE, RENEWS_NOTE } from "@/lib/booking/checkout-loader";
import { prisma } from "@/lib/db";
import { razorpay } from "@/lib/razorpay";
import { razorpayKeys } from "@/lib/integrations/runtime";
import {
  CheckoutError,
  packageQuote,
  razorpayOrderInput,
  refundEligibility,
} from "@/lib/student/checkout";
import {
  isMissingSchema,
  loadPayingFor,
  loadStudentPackageTerms,
  type MoneyChild,
} from "@/lib/student/payments";
import {
  isMinorAt,
  minorConsentGate,
  minorConsentOutcome,
  type ConsentRecordRow,
  type MinorConsentAsk,
  type MinorConsentOutcome,
} from "@/lib/student/privacy";

import { refundPolicy } from "./policy";

/**
 * The two things a student can DO with money (studentplan.md Phase S5).
 *
 * Both are server actions rather than API routes, and that is the whole
 * reason there is still no student-facing payments API: an action is a POST
 * that already knows who is signed in, so neither of these takes a student id
 * from the browser. Everything is scoped by `getServerUser()` and loaded with
 * `loadStudentPackageTerms(user.id, packageId)` — a WHERE on both ids, so a
 * guessed package id belonging to somebody else returns nothing rather than
 * quoting one student another's package. The one widening is a parent renewing
 * a child's package, and that is decided by `family.ts` through
 * `loadPayingFor`, never by anything the browser sends.
 *
 * ## Nothing here invents a figure
 *
 * `packageQuote` and `refundEligibility` are the only places a number is
 * produced, they are the same functions the page renders from, and they are
 * re-run here from the database row rather than trusted from the request. The
 * browser sends an id and, for a refund, the zone its own clock is in; it
 * never sends an amount.
 *
 * ## Why every export returns a result instead of throwing
 *
 * A thrown server action reaches the client as "an error occurred", which is
 * the one thing a failed payment must not say. These return a sentence the
 * page renders with `InlineError` **on the card that failed** — §S5: "a
 * payment that fails must say so on the thing that failed, never as a toast
 * that disappears".
 *
 * ## And nothing here takes money from an under-18 account unasked
 *
 * `startPackageRenewal` is the one path in the dashboard that creates an
 * order, so §S6's consent gate is consulted here, before a figure is quoted.
 * See `minorConsentForBooking` below.
 */

export type ActionResult<T> =
  | ({ ok: true } & T)
  /**
   * `ask` rides along on the consent gate's refusals because its two outcomes
   * need different things done — a date of birth entered, or a parent asked —
   * and a caller must not have to match on the sentence to tell them apart.
   * The sentence is copy and will be rewritten by somebody who is not
   * thinking about a branch; the code will not be. Absent on every other
   * refusal, which is a refusal the reader can only read.
   */
  | { ok: false; error: string; ask?: MinorConsentAsk };

/** What the browser needs to open Razorpay Checkout, and nothing more. */
export type RenewalOrder = {
  /** Public by design: `key_id` only identifies the account to Checkout. */
  keyId: string;
  /** Razorpay's order id, which is also our `Payment.orderId`. */
  orderId: string;
  /** Minor units, integer — the figure Razorpay will actually charge. */
  amountMinor: number;
  currency: string;
  /** The same amount in major units, exact, for the sentence beside the button. */
  total: string;
  sessions: number;
  /**
   * The viewer's own details, back to the viewer's own browser, so Razorpay's
   * sheet does not ask a signed-in student to retype what we already hold.
   * Nothing here is anybody else's data.
   */
  prefill: { name: string; email: string; contact: string };
};

const GENERIC = "We could not start this payment. Nothing has been charged — please try again.";

/** The receipt reference, in the shape `/api/payment` already uses. Max 40 chars. */
function receipt(): string {
  return `IBG-${Date.now()}-${randomBytes(4).toString("base64url")}`;
}

/**
 * §S6, enforced: "under-18 accounts require a recorded consent before a
 * booking completes."
 *
 * Three functions from `src/lib/student/privacy.ts`, composed and nothing
 * more: `isMinorAt` reads the age off `StudentProfile.dateOfBirth`,
 * `minorConsentGate` decides, and `minorConsentOutcome` turns the verdict into
 * the sentence that asks for the right thing. None of the four refusals is
 * folded into another, because each needs something different done — one wants
 * a date of birth, the other three want a parent — and a student told only
 * "consent required" messages support instead of filling in the one field that
 * would clear it.
 *
 * **An unknown age stops the payment rather than passing it.** That is the
 * decision this gate exists for: under DPDP, assuming an adult is the failure
 * that matters, so there is no `age-unknown` fall-through to the `adult` pass.
 * The refusal names the field that clears it, the student's own profile form
 * already has that field, and pressing Renew again afterwards gets through.
 *
 * The consent rows are read only for an account we KNOW is under 18.
 * `minorConsentGate` does not look at them in either other branch, so an
 * adult's renewal costs no extra query — and an adult is never asked for a
 * parent's agreement.
 *
 * ## Why this is not `minorConsentFor` from `src/lib/booking/checkout-loader.ts`
 *
 * That one composes the same three functions for the `/payment` lane, and it
 * differs in the two ways that decide it here. It rethrows anything that is
 * not a missing table, and every export in this file is contracted never to
 * throw — a throw reaches a student mid-payment as "an error occurred". And it
 * reads the profile a second time, where this folds `dateOfBirth` into the
 * read already being made for the phone number. One shared composition would
 * be better than two; it cannot live in `privacy.ts`, which is Prisma-free so
 * that a client component can import the gate itself.
 *
 * The two answer `age-unknown` differently, and that is deliberate rather than
 * drift. `fulfilPackage` lets it pass, because it runs from a webhook after
 * the money has moved and a webhook cannot ask anybody for a date of birth.
 * This runs in front of the person, before anything is charged, so here it
 * asks — and the profile form it sends them to already has the field.
 */
async function minorConsentForBooking(
  userId: string,
  dateOfBirth: Date | null,
  now: number,
): Promise<MinorConsentOutcome> {
  const isMinor = isMinorAt(dateOfBirth, now);

  let records: ConsentRecordRow[] | null = null;
  if (isMinor === true) {
    records = await prisma.consentRecord
      .findMany({
        where: { userId, kind: "parent-for-minor" },
        select: { kind: true, granted: true, statement: true, createdAt: true, revokedAt: true },
        orderBy: { createdAt: "desc" },
        take: 20,
      })
      .catch((error: unknown) => {
        // Unreadable is not granted. A consent we cannot produce is a consent
        // we cannot demonstrate, so the booking is refused as
        // `consent-missing` rather than let through on a table that is absent
        // or a database that is merely down. `isMissingSchema` is not consulted
        // on purpose: every reason this read can fail has the same answer.
        console.error("[student/payments] could not read the parental consent record:", error);
        return null;
      });
  }

  return minorConsentOutcome(minorConsentGate({ isMinor }, records, now));
}

/**
 * Renew a package: the same number of sessions again, at the rate already
 * agreed on it.
 *
 * Deliberately not a free-text amount box. The student is buying a repeat of
 * something whose price is a stored `Decimal(12,2)`, so the quote has one
 * input and cannot be talked up or down from the browser. A different
 * sessions count is a new package, which is a tutor conversation and not a
 * button.
 *
 * Reuses `src/lib/razorpay.ts` and `Payment` end to end rather than adding a
 * second gateway client: the order is created the same way `/api/payment`
 * creates one, the row is written the same way, and the result page already
 * re-reads the real status from Razorpay, posts the ledger entry and emails the
 * receipt. `fulfilPackage` then reads the `renews` note back and writes the new
 * package, its invoice and — in the weekly slots the old package was taught in
 * — its classes. None of that is rebuilt here; this only gets an order onto the
 * same rails from inside the dashboard ("no bounce to a marketing page").
 *
 * ## A parent paying (§S5: "parent's card, student's package, one receipt")
 *
 * When the package is not the viewer's, `loadPayingFor` asks the family rules
 * whether it belongs to a child they hold the `money` scope on. If so the
 * child stays the beneficiary — `studentId` on the payment, so fulfilment
 * writes the package where the child can see it — and the viewer is the payer:
 * `payerUserId`, and the customer on the order, because the receipt and the
 * bank statement are theirs. The consent gate is judged on the CHILD, because
 * the booking completes on the child's account; the phone is the payer's,
 * because it belongs on the card holder's receipt.
 */
export async function startPackageRenewal(packageId: string): Promise<ActionResult<RenewalOrder>> {
  const user = await getServerUser();
  if (!user) return { ok: false, error: "Please sign in again — your session has expired." };
  if (typeof packageId !== "string" || !packageId || packageId.length > 40) {
    return { ok: false, error: GENERIC };
  }

  // The same pair `razorpay()` creates the order with: Checkout refuses a key id from another account.
  const keyId = (await razorpayKeys())?.keyId;
  if (!keyId) return { ok: false, error: "Card payments are not switched on yet. Message the team and they will invoice you." };

  let terms;
  try {
    terms = await loadStudentPackageTerms(user.id, packageId);
  } catch (error) {
    console.error("[student/payments] could not read the package to renew:", error);
    return { ok: false, error: GENERIC };
  }

  if (!terms.migrated) {
    return { ok: false, error: "Packages are not switched on for this account yet." };
  }
  let pkg = terms.packages.at(0);

  let child: MoneyChild | null = null;
  if (!pkg) {
    try {
      child = await loadPayingFor(user.id, packageId);
      pkg = child ? (await loadStudentPackageTerms(child.studentId, packageId)).packages.at(0) : undefined;
    } catch (error) {
      console.error("[student/payments] could not check whose package this is:", error);
      return { ok: false, error: GENERIC };
    }
  }
  // One sentence for "not yours" and "no such package", so a guessed id
  // cannot be used to learn that a package exists.
  if (!pkg) return { ok: false, error: "That package is not on your account." };
  // Only ever read when `child` is set; the fallback is for an account with no
  // name on it, which the family switcher shows as unnamed rather than guessing.
  const childName = child?.name ?? "your child";

  /**
   * `Payment.customerPhone` is NOT NULL and Razorpay wants a contact, so a
   * payer with no number on file is refused with the fix rather than given a
   * placeholder. A made-up phone number on a financial record is exactly the
   * kind of plausible wrong data that costs an hour in a reconciliation six
   * months later.
   */
  const soft = (error: unknown) => {
    if (isMissingSchema(error)) return null;
    throw error;
  };
  const profile = await prisma.studentProfile
    .findUnique({ where: { userId: user.id }, select: { phone: true, dateOfBirth: true } })
    .catch(soft);
  const childProfile = child
    ? await prisma.studentProfile
        .findUnique({ where: { userId: child.studentId }, select: { dateOfBirth: true } })
        .catch(soft)
    : null;

  /**
   * The gate, before a figure is quoted and before an order exists.
   *
   * Judged on `terms.now` — the clock the package row was read at — rather
   * than a second `Date.now()`, so the age that decides this cannot belong to
   * a different instant from the package it is deciding about.
   *
   * It comes before the phone check below because it is the more fundamental
   * refusal: a missing number is a field to fill in, a missing parental
   * agreement is a booking that may not happen at all.
   */
  const consent = await minorConsentForBooking(
    child?.studentId ?? user.id,
    (child ? childProfile?.dateOfBirth : profile?.dateOfBirth) ?? null,
    terms.now,
  );
  if (!consent.ok) {
    // The gate's sentences say "your profile" and "your account page", which
    // are the CHILD's when a parent is the one reading them.
    const message = consent.message ?? GENERIC;
    return { ok: false, error: child ? `For ${childName}: ${message}` : message, ask: consent.ask ?? undefined };
  }

  const phone = profile?.phone?.trim();
  if (!phone) {
    return {
      ok: false,
      error: "Add your mobile number on your Profile page (/student/profile) first — the payment receipt and the bank both need it.",
    };
  }

  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.username || user.email;
  const payer = child ? { id: user.id, name, email: user.email, phone } : null;

  /**
   * The quote, then the order. One call, and the number it returns is both
   * what the page showed and what the gateway is handed — `amountMinor` comes
   * out of the same `packageQuote` the server component rendered `total`
   * from, so there is no second derivation to drift.
   */
  let quote;
  let order;
  try {
    quote = packageQuote({
      sessions: pkg.sessionsTotal,
      ratePerSession: pkg.ratePerSession,
      currency: pkg.currency,
    });

    const input = razorpayOrderInput(
      quote,
      child
        ? { id: child.studentId, name: child.name ?? child.email, email: child.email, receipt: receipt(), subject: pkg.subject }
        : { id: user.id, name, email: user.email, phone, receipt: receipt(), subject: pkg.subject },
      payer,
    );

    order = await razorpay<{ id: string }>("/orders", {
      ...input,
      // What fulfilment reads back to write the new package: which one this
      // repeats, and the per-lesson figure actually charged.
      notes: { ...input.notes, [RENEWS_NOTE]: pkg.id, [PER_SESSION_NOTE]: pkg.ratePerSession },
    });
  } catch (error) {
    // `CheckoutError` messages are written to be read by the person who
    // pressed the button; a gateway message is Razorpay's own words and is
    // usually actionable too ("amount exceeds maximum"), which beats a
    // generic retry.
    if (error instanceof CheckoutError) return { ok: false, error: error.message };
    console.error("[student/payments] could not create the renewal order:", error);
    return { ok: false, error: error instanceof Error ? error.message : GENERIC };
  }

  /**
   * The row, before the client is told the order exists.
   *
   * If this insert fails the order is returned to nobody: `syncPayment` keys
   * on `Payment.orderId`, so an order the table has never heard of is money
   * that could be taken and never reach the ledger. Better a student who
   * presses the button again than a payment the books cannot see.
   */
  try {
    await prisma.payment.create({
      data: {
        orderId: order.id,
        // A string, straight from the quote. `Prisma.Decimal` takes it as
        // given; `Number()` anywhere on this path is how 999.99 becomes
        // 999.9899999999999 in a column somebody reconciles.
        amount: quote.total,
        currency: quote.currency,
        customerName: name,
        customerEmail: user.email,
        customerPhone: phone,
        // The beneficiary, so the package lands where the child can see it;
        // the payer beside it, so the parent has the record. Null payer is
        // the student paying for themselves.
        studentId: child?.studentId ?? user.id,
        payerUserId: payer?.id ?? null,
        tutorId: pkg.tutorId,
        tutorName: pkg.tutorName,
        note: `${pkg.subject} — ${quote.sessions} ${quote.sessions === 1 ? "session" : "sessions"} (renewal)${
          child ? ` for ${childName}` : ""
        }`,
      },
    });
  } catch (error) {
    console.error("[student/payments] the renewal order was created but its row was not:", error);
    return { ok: false, error: GENERIC };
  }

  return {
    ok: true,
    keyId,
    orderId: order.id,
    amountMinor: quote.amountMinor,
    currency: quote.currency,
    total: quote.total,
    sessions: quote.sessions,
    prefill: { name, email: user.email, contact: phone },
  };
}

/**
 * Ask for a refund, in writing.
 *
 * Two records, both keyed to the session's own user:
 *
 *   - **A `Refund` row** in `requested`, on the package's payment, with
 *     `source: "student"` and `requestedByUserId` (phase14). That is what lands
 *     in `/admin/refunds` and the approvals queue, beside the ones staff raise.
 *     One open request per payment: a second press finds the open row and
 *     adds to the thread instead of raising another.
 *   - **A support thread** about the package, so the conversation about it has
 *     somewhere to happen and the student can read the answer in Messages.
 *
 * Before phase14 is applied the `Refund` row cannot be written (no
 * `requestedByUserId`, and `requestedById` is still NOT NULL), so the thread
 * alone is the request, exactly as before.
 *
 * Deliberately NOT behind `minorConsentForBooking`: a student whose parental
 * agreement has lapsed can still ask for their own money back.
 */
const refundInput = z.object({
  packageId: z.string({ message: "We could not find that package." }).min(1, { message: "We could not find that package." }).max(40, { message: "We could not find that package." }),
  timeZone: z.string({ message: "Your time zone could not be read." }).max(64, { message: "Your time zone could not be read." }).optional(),
  note: z
    .string({ message: "Tell the team why you are asking for a refund." })
    .trim()
    .min(5, { message: "Tell the team why you are asking for a refund — a sentence is enough." })
    .max(1000, { message: "Keep the reason under 1,000 characters." }),
});

export async function requestPackageRefund(input: {
  packageId: string;
  /** The zone the student's own browser is in. The deadline is judged in it. */
  timeZone: string;
  /** The student's own words: why they are asking. Required. */
  note: string;
}): Promise<ActionResult<{ alreadyOpen: boolean }>> {
  const user = await getServerUser();
  if (!user) return { ok: false, error: "Please sign in again — your session has expired." };

  const parsed = refundInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { packageId, note } = parsed.data;
  // `inZone` falls back to UTC for anything it cannot resolve.
  const timeZone = parsed.data.timeZone || undefined;

  let terms;
  try {
    terms = await loadStudentPackageTerms(user.id, packageId);
  } catch (error) {
    console.error("[student/payments] could not read the package to refund:", error);
    return { ok: false, error: "We could not read that package just now. Please try again." };
  }

  if (!terms.migrated) return { ok: false, error: "Packages are not switched on for this account yet." };
  const pkg = terms.packages[0];
  if (!pkg) return { ok: false, error: "That package is not on your account." };

  const { policy, configured } = refundPolicy();

  let quote;
  try {
    quote = refundEligibility({
      package: pkg,
      now: new Date(),
      policy: { ...policy, timeZone },
    });
  } catch (error) {
    if (error instanceof CheckoutError) return { ok: false, error: error.message };
    throw error;
  }

  // The refusal the student reads is the refusal the function produced. No
  // second sentence written here, because then there would be two.
  if (!quote.eligible) return { ok: false, error: quote.reason };

  const body = [
    `Refund request — ${pkg.subject}`,
    `Package ${pkg.id}, bought ${pkg.startsAt.toISOString().slice(0, 10)}.`,
    quote.reason,
    configured
      ? `Terms applied: ${policy.windowDays === null ? "no deadline" : `${policy.windowDays}-day window`}, ${policy.retainedPercent}% administration charge, ${policy.nonRefundableSessions} session(s) held back.`
      : "No refund terms are configured, so this is the plain value of the unused sessions and the final figure is whatever the team confirms against the package terms.",
    `From the student: ${note}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    // A refund already approved or paid out on this payment closes the door:
    // nothing reduces the package's unused count when one settles, so a second
    // request would quote the same sessions again.
    if (pkg.paymentId) {
      const decided = await prisma.refund
        .findFirst({
          where: { paymentId: pkg.paymentId, status: { in: ["approved", "processing", "settled"] } },
          select: { id: true },
        })
        .catch(() => null);
      if (decided) {
        return {
          ok: false,
          error: "A refund on this package has already been approved. Message the IBGram team if something is still owed.",
        };
      }
    }

    const existing = await prisma.thread.findFirst({
      where: {
        kind: "support",
        contextType: "TuitionPackage",
        contextId: pkg.id,
        status: "active",
        participants: { some: { userId: user.id, leftAt: null } },
      },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });

    const threadId =
      existing?.id ??
      (
        await prisma.thread.create({
          data: {
            kind: "support",
            subject: `Refund request — ${pkg.subject}`,
            status: "active",
            contextType: "TuitionPackage",
            contextId: pkg.id,
            // Operations are NOT seated here, for the reason
            // `supportThreadDraft` gives: a support thread with no staff seat
            // is what the inbox's "nobody has replied" query finds, and
            // pre-seating whoever is on shift marks it answered before anyone
            // has read it.
            participants: { create: { userId: user.id, role: "student" } },
          },
          select: { id: true },
        })
      ).id;

    await prisma.$transaction([
      prisma.message.create({ data: { threadId, senderId: user.id, body, kind: "text" } }),
      // The inbox sorts on this, so a request that does not set it is a
      // request that sorts to the bottom of the queue for ever.
      prisma.thread.update({ where: { id: threadId }, data: { lastMessageAt: new Date() } }),
    ]);

    const raised = await raiseStudentRefund({
      paymentId: pkg.paymentId,
      userId: user.id,
      amount: quote.amount,
      currency: quote.currency,
      reason: note,
    }).catch((error: unknown) => {
      // The thread above already holds the request in writing; the team can
      // raise the row from it. Logged, not shown as a failure.
      console.error("[student/payments] could not raise the Refund row:", error);
      return "failed" as const;
    });

    revalidatePath("/student/payments");
    return { ok: true, alreadyOpen: Boolean(existing) || raised === "already-open" };
  } catch (error) {
    if (isMissingSchema(error)) {
      return {
        ok: false,
        error: "The refund desk is not switched on yet. Message the IBGram team and they will raise it for you.",
      };
    }
    console.error("[student/payments] could not record the refund request:", error);
    return { ok: false, error: "We could not record that request. Please try again — nothing has been sent yet." };
  }
}

/**
 * The `Refund` row a student's request becomes, or why there is none.
 *
 * Not exported: every export of a "use server" module is a callable endpoint.
 */
async function raiseStudentRefund(input: {
  paymentId: string | null;
  userId: string;
  amount: string;
  currency: string;
  reason: string;
}): Promise<"raised" | "already-open" | "no-payment" | "not-migrated"> {
  if (!input.paymentId) return "no-payment";
  if (!(await columnReady("Refund", "requestedByUserId"))) return "not-migrated";

  const open = await prisma.refund.findFirst({
    where: { paymentId: input.paymentId, status: { in: ["requested", "approved", "processing", "settled"] } },
    select: { id: true },
  });
  if (open) return "already-open";

  const refund = await prisma.refund.create({
    data: {
      paymentId: input.paymentId,
      amount: input.amount,
      currency: input.currency,
      reason: input.reason,
      status: "requested",
      source: "student",
      requestedByUserId: input.userId,
    },
    select: { id: true },
  });
  await prisma.auditLog
    .create({
      data: {
        actorId: input.userId,
        action: "refund.requested_by_student",
        entityType: "Refund",
        entityId: refund.id,
        afterJson: { paymentId: input.paymentId, amount: input.amount, currency: input.currency, status: "requested" },
      },
    })
    .catch((error: unknown) => console.error("[student/payments] refund audit failed:", error));
  return "raised";
}
