import type { NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  PER_SESSION_NOTE,
  PLAN_NOTE,
  loadCheckoutTutor,
} from "@/lib/booking/checkout-loader";
import { quoteInCurrency } from "@/lib/booking/currency-rates";
import { planById, quotePlan } from "@/lib/booking/plans";
import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { toMinorUnits, toMoney, toStored } from "@/lib/money/decimal";
import { CURRENCIES, DIAL_CODES, ZERO_DECIMAL_CURRENCIES, minorUnitFactor } from "@/lib/payment-options";
import { sharedLimit } from "@/lib/rate-limit-shared";
import { razorpay } from "@/lib/razorpay";
import { razorpayKeys } from "@/lib/integrations/runtime";
import { CheckoutError, razorpayOrderInput } from "@/lib/student/checkout";

export const dynamic = "force-dynamic";

/**
 * Start a Razorpay order for one tutor and one plan.
 *
 * ## What changed, and why the amount is gone
 *
 * This route used to take an `amount` and a `currency` from the browser. That
 * made `/payment` a donation form: a parent had to invent a figure, and
 * `TuitionPackage.sessionsTotal` could not be filled in from a number nobody
 * could explain. The amount is now derived — `quotePlan()` on the tutor's own
 * `hourlyRate` — so the figure the page printed and the figure the gateway is
 * handed come out of one call, and the purchase has a shape the rest of the
 * product can read.
 *
 * Nothing about the price is trusted from the request. The body names a tutor
 * and a plan; the rate comes from the row and the sum comes from `plans.ts`.
 *
 * ## The one exception: bare `/payment/`
 *
 * With no tutor named, the page is the open-amount form (`FreeAmountForm`), for
 * a fee already agreed with a tutor that no plan can express. Its body carries
 * `amount` and no `plan`, and it is taken exactly as before the plans existed —
 * see `openAmount` below. A body with both is refused rather than guessed at.
 */

/** Who is paying. Shared by both lanes, a message on every rule (the bundled zod says "Invalid input" otherwise). */
const payer = {
  name: z
    .string({ message: "Enter your full name" })
    .trim()
    .min(3, "Enter your full name")
    .max(100, "Keep your name under 100 characters"),
  email: z
    .string({ message: "Enter a valid email" })
    .trim()
    .max(100, "Keep the email under 100 characters")
    .regex(/^\S+@\S+\.\S+$/, "Enter a valid email"),
  country: z
    .string({ message: "Choose your country" })
    .refine((c) => /^[A-Z]{2}$/.test(c) && c in DIAL_CODES, "Choose your country"),
  phone: z.string({ message: "Enter your mobile number" }).max(20, "Enter a valid mobile number"),
};

const checkoutSchema = z.object({
  ...payer,
  tutor: z
    .string({ message: "Choose your tutor" })
    .trim()
    .min(1, "Choose your tutor")
    .max(120, "Choose a tutor from the tutors page"),
  plan: z.string({ message: "Choose a plan" }).trim().min(1, "Choose a plan").max(40, "Choose a plan from the page"),
  /** One of the tutor's own subjects, checked against the table below. */
  subject: z
    .string({ message: "Choose a subject this tutor teaches." })
    .trim()
    .max(120, "Choose a subject this tutor teaches.")
    .optional(),
  /** The currency picked under "Pay in". Only the currency: the amount is converted here. */
  currency: z
    .string({ message: "Choose a currency" })
    .refine((c) => CURRENCIES.includes(c), "Choose a currency")
    .optional(),
});

const openAmountSchema = z
  .object({
    ...payer,
    currency: z.string({ message: "Choose a currency" }).refine((c) => CURRENCIES.includes(c), "Choose a currency"),
    amount: z.coerce
      .number({ message: "Enter the amount as a number" })
      .min(1, "Amount must be at least 1")
      .max(10_000_000, "Amount is too large"),
    // A tutor id, or "other" for "not decided yet".
    tutorId: z
      .string({ message: "Select your tutor" })
      .trim()
      .min(1, "Select your tutor")
      .max(40, "Please select a tutor from the list"),
    note: z.string({ message: "The note must be text" }).trim().max(200, "Keep the note under 200 characters").optional(),
  })
  .refine((d) => !ZERO_DECIMAL_CURRENCIES.has(d.currency) || Number.isInteger(d.amount), {
    message: "This currency does not use decimals",
    path: ["amount"],
  });

/** Ten order attempts per 10 minutes per address, one budget across every Next.js process. */
const tooManyAttempts = sharedLimit("payment", 10, 10 * 60_000);

function bad(error: string, status = 400) {
  return Response.json({ error }, { status });
}

/** "09876543210" or "+91 98765 43210" as typed into the number box, as digits — or null. */
function mobile(country: string, typed: string): string | null {
  let phone = typed.replace(/\D/g, "").replace(/^0+/, "");
  if (country === "IN" && phone.length === 12 && phone.startsWith("91")) phone = phone.slice(2);
  return (country === "IN" ? phone.length === 10 : phone.length >= 4 && phone.length <= 14) ? phone : null;
}

/**
 * Whose account a public checkout order belongs to. The rule, for both lanes:
 *
 *   - **Signed in** (and not a tutor account): the order is the payer's own,
 *     whatever address they typed for the receipt.
 *   - **Not signed in, returning payer**: the order goes onto the account they
 *     already have — matched by email, else by mobile number. Every payer gets
 *     an account on their first capture and almost none ever sign in, so a
 *     "sign in first" refusal here turned away every repeat payment.
 *   - **Not signed in, new payer**: no account now; `syncPayment` creates one
 *     for that address on capture and mails it the login.
 */
async function payingAccount(
  email: string,
  phone: string,
): Promise<{ ok: true; studentId: string | null } | { ok: false; response: Response }> {
  const viewer = await getServerUser().catch(() => null);
  if (viewer?.accountType === "tutor") {
    return { ok: false, response: bad("You are signed in as a tutor. Sign out, or use a student or parent account, to pay for lessons.", 403) };
  }
  if (viewer) return { ok: true, studentId: viewer.id };

  const byEmail = await prisma.user
    .findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } })
    .catch(() => null);
  return { ok: true, studentId: byEmail?.id ?? (await accountByPhone(phone)) };
}

/**
 * The one student account a mobile number belongs to: its profile number, or
 * the number on its earlier payments. Matched on the national digits at the
 * end, because stored numbers come as "+919876543210", "9876543210" and
 * "+91 9876543210". A number on two accounts (a family sharing one phone) is
 * no match — guessing would put the package on the wrong child.
 */
async function accountByPhone(phone: string): Promise<string | null> {
  if (phone.length < 7) return null;
  const rows = await Promise.all([
    prisma.studentProfile.findMany({ where: { phone: { endsWith: phone } }, select: { userId: true }, take: 3 }),
    prisma.payment.findMany({
      where: { customerPhone: { endsWith: phone }, studentId: { not: null } },
      select: { studentId: true },
      distinct: ["studentId"],
      take: 3,
    }),
  ]).catch(() => null);
  if (!rows) return null;
  const ids = new Set([...rows[0].map((r) => r.userId), ...rows[1].flatMap((r) => r.studentId ?? [])]);
  return ids.size === 1 ? [...ids][0] : null;
}

export async function POST(request: NextRequest) {
  // nginx sets X-Real-IP / appends the real client as the last X-Forwarded-For entry.
  const ip =
    request.headers.get("x-real-ip") ||
    request.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ||
    "unknown";
  if (await tooManyAttempts(ip)) {
    return bad("Too many payment attempts. Please wait a few minutes and try again.", 429);
  }

  const body: unknown = await request.json().catch(() => null);
  if (body && typeof body === "object" && "amount" in body) {
    // A plan prices itself, so an amount beside one is a figure the payer may
    // believe they are paying. Neither is guessed.
    if ("plan" in body) return bad("Pay for a plan or for an agreed amount, not both. Reload the page and try again.");
    return openAmount(body, ip);
  }

  const parsed = checkoutSchema.safeParse(body);
  if (!parsed.success) {
    return bad(parsed.error.issues[0]?.message ?? "Invalid payment details");
  }
  const { name, email, country } = parsed.data;
  const dial = DIAL_CODES[country];
  const phone = mobile(country, parsed.data.phone);
  if (!phone) return bad("Enter a valid mobile number (10 digits for India)");

  const plan = planById(parsed.data.plan);
  if (!plan) return bad("That plan is not one we sell. Choose one from the page and try again.");
  /**
   * A free demo is not a purchase and must never reach a gateway: Razorpay
   * refuses an amount of 0, and an order for nothing would leave a pending
   * Payment row that no webhook will ever resolve.
   */
  if (plan.free) {
    return bad("The free demo is not paid for. Book it from the tutor's profile instead.");
  }

  const tutor = await loadCheckoutTutor(parsed.data.tutor).catch(() => null);
  if (!tutor) return bad("We could not find that tutor. Pick one from the tutors page and try again.");

  /**
   * The subject is checked against the tutor's own `TutorSubject` rows rather
   * than accepted as typed. It is written to `TuitionPackage.subject` and to
   * the order's notes, and a subject this tutor does not teach is a package
   * nobody can deliver.
   */
  let subject: string | null = null;
  if (parsed.data.subject) {
    subject = tutor.subjects.find((s) => s.name === parsed.data.subject)?.name ?? null;
    if (!subject) return bad("Choose a subject this tutor teaches.");
  }

  const owner = await payingAccount(email, phone);
  if (!owner.ok) return owner.response;
  const studentId = owner.studentId;

  // The quote, then the order. `quotePlan` refuses a tutor with no usable
  // rate, which is the same refusal the page already rendered.
  const now = new Date();
  let quote;
  try {
    quote = quotePlan(tutor, plan, now);
  } catch (error) {
    if (error instanceof CheckoutError) return bad(error.message);
    throw error;
  }

  /**
   * Charged in the currency picked under "Pay in" — rupees by default for a
   * tutor priced in USD, because UPI (GPay, PhonePe, Paytm) exists only in INR.
   * Converted here from the tutor's quote at the stored rate, by the same
   * function the page printed it with, so the Pay button and the order agree.
   */
  let charge = { ...quote.quote, perSession: quote.perSession, convertedFrom: null as string | null };
  const wanted = parsed.data.currency;
  if (wanted && wanted !== quote.quote.currency) {
    const converted = await quoteInCurrency(
      { total: quote.quote.total, perSession: quote.perSession, currency: quote.quote.currency },
      wanted,
      now,
    );
    if (!converted) return bad(`We have no exchange rate for ${wanted} today. Choose another currency under "Pay in".`);
    charge = {
      ...quote.quote,
      currency: converted.currency,
      total: converted.amount,
      amountMinor: toMinorUnits(toMoney(converted.amount), minorUnitFactor(converted.currency)),
      perSession: converted.perSession,
      convertedFrom: `${quote.quote.total} ${quote.quote.currency} at ${converted.rateText}, rate of ${converted.asOf.toISOString().slice(0, 10)}`,
    };
  }

  let input;
  try {
    input = razorpayOrderInput(charge, {
      // The order's `student_id` note, read in the Razorpay dashboard: the
      // signed-in payer's account (`payingAccount`), or "guest" until
      // `syncPayment` creates one on capture. Never the tutor's id.
      id: studentId ?? "guest",
      name,
      email,
      phone: `+${dial}${phone}`,
      receipt: `IBG-${Date.now()}-${randomBytes(4).toString("base64url")}`,
      subject,
    });
  } catch (error) {
    // `CheckoutError` messages are written to be read by whoever pressed Pay.
    if (error instanceof CheckoutError) return bad(error.message);
    throw error;
  }

  let orderId: string;
  try {
    const order = await razorpay<{ id: string }>("/orders", {
      ...input,
      notes: {
        ...input.notes,
        customer_name: name,
        customer_email: email,
        customer_phone: `+${dial}${phone}`,
        tutor: tutor.displayName,
        tutor_id: tutor.id,
        /**
         * What the webhook needs to build the package, and the only place it
         * survives: `Payment` has no column for either, and guessing the plan
         * back from the amount would mistake a renewal for a purchase.
         * `per_session` is the discounted per-lesson figure the parent read,
         * so the package stores what was charged rather than a list price.
         */
        [PLAN_NOTE]: plan.id,
        [PER_SESSION_NOTE]: charge.perSession,
        // The tutor's own price and the rate, for whoever reconciles a converted order.
        ...(charge.convertedFrom ? { converted_from: charge.convertedFrom } : {}),
      },
    });
    orderId = order.id;
  } catch (error) {
    return bad(error instanceof Error ? error.message : "Could not start the payment", 502);
  }

  try {
    await prisma.payment.create({
      data: {
        orderId,
        // A string, straight from the quote. `Prisma.Decimal` takes it as
        // given; `Number()` anywhere on this path is how 999.99 becomes
        // 999.9899999999999 in a column somebody reconciles.
        amount: charge.total,
        currency: charge.currency,
        customerName: name,
        customerEmail: email,
        customerPhone: `+${dial} ${phone}`,
        studentId,
        tutorId: tutor.id,
        tutorName: tutor.displayName,
        note: `${subject ? `${subject} — ` : ""}${plan.name} with ${tutor.displayName}`,
        ipAddress: ip,
      },
    });
  } catch {
    return bad("Could not save the payment. Please try again.", 500);
  }

  // key_id is public by design - it only identifies the account to Razorpay Checkout.
  return Response.json({
    keyId: (await razorpayKeys())?.keyId,
    orderId,
    amount: charge.amountMinor,
    currency: charge.currency,
  });
}

/**
 * The open-amount lane: the figure the payer typed, in their currency, to a
 * tutor they name or to nobody yet — taken exactly as this route took every
 * payment before plans existed. The order carries no `plan` or `per_session`
 * note, so `fulfilPackage` reads it as a payment that bought no plan.
 */
async function openAmount(body: unknown, ip: string): Promise<Response> {
  const parsed = openAmountSchema.safeParse(body);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Invalid payment details");
  const { name, email, country, currency, note, tutorId } = parsed.data;
  const dial = DIAL_CODES[country];
  const phone = mobile(country, parsed.data.phone);
  if (!phone) return bad("Enter a valid mobile number (10 digits for India)");
  // Decimal from the typed figure, never float arithmetic: the gateway gets
  // exact minor units, and the row stores exactly what the gateway charged.
  const factor = minorUnitFactor(currency);
  const minorAmount = toMinorUnits(toMoney(parsed.data.amount), factor);

  const owner = await payingAccount(email, phone);
  if (!owner.ok) return owner.response;

  // Only live, approved tutors; the name on the invoice comes from the row, never from the browser.
  let tutorName: string | null = null;
  if (tutorId !== "other") {
    const tutor = await prisma.tutor
      .findFirst({
        where: { id: tutorId, deletedAt: null, status: "active", approved: true },
        select: { displayName: true },
      })
      .catch(() => null);
    if (!tutor) return bad("Please select a tutor from the list");
    tutorName = tutor.displayName;
  }

  let orderId: string;
  try {
    const order = await razorpay<{ id: string }>("/orders", {
      amount: minorAmount,
      currency,
      receipt: `IBG-${Date.now()}-${randomBytes(4).toString("base64url")}`,
      notes: {
        customer_name: name,
        customer_email: email,
        customer_phone: `+${dial}${phone}`,
        ...(tutorName ? { tutor: tutorName } : {}),
        ...(note ? { note } : {}),
      },
    });
    orderId = order.id;
  } catch (error) {
    return bad(error instanceof Error ? error.message : "Could not start the payment", 502);
  }

  try {
    await prisma.payment.create({
      data: {
        orderId,
        amount: toStored(toMoney(minorAmount).dividedBy(factor)),
        currency,
        customerName: name,
        customerEmail: email,
        customerPhone: `+${dial} ${phone}`,
        tutorId: tutorName ? tutorId : null,
        tutorName,
        studentId: owner.studentId,
        note: note || null,
        ipAddress: ip,
      },
    });
  } catch {
    return bad("Could not save the payment. Please try again.", 500);
  }

  return Response.json({ keyId: (await razorpayKeys())?.keyId, orderId, amount: minorAmount, currency });
}
