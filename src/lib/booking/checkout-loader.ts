import "server-only";

import type { Prisma } from "@prisma/client";

import { columnReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { add, toMoney } from "@/lib/money/decimal";
import { ACCOUNTS, buildTransaction, toStoredEntries, type Account } from "@/lib/money/ledger";
import { minorUnitFactor } from "@/lib/payment-options";
import {
  invoiceNumberPrefix,
  invoiceYear,
  withNumber,
} from "@/lib/packages/numbering";
import { razorpay } from "@/lib/razorpay";
import { isMissingSchema } from "@/lib/student/payments";
import { CheckoutError } from "@/lib/student/checkout";
import {
  isMinorAt,
  minorConsentGate,
  minorConsentOutcome,
  type ConsentRecordRow,
  type MinorConsentAsk,
  type MinorConsentOutcome,
} from "@/lib/student/privacy";
import { safeZone } from "@/lib/sessions/timezone";
import type { AvailabilityException } from "@/lib/tutor/availability";
import { boughtPlanById, quotePlan } from "./plans";
import { agreedWeeklySlots, renewalSchedule, type RenewalSchedule } from "./renewal-schedule";

/**
 * The database side of `/payment` — who can be sold, and what a captured
 * payment turns into.
 *
 * `plans.ts` decides WHAT to quote and `checkout.ts` does the arithmetic;
 * neither touches Prisma, so both stay importable from a browser bundle. This
 * module is the other half: it reads the tutor the price comes from, and after
 * the money lands it writes the two rows that make the purchase real — a
 * `TuitionPackage` and its `Invoice`.
 *
 * ## Why the plan travels on the Razorpay order
 *
 * Between pressing Pay and the webhook arriving, the only thing that survives
 * is the gateway's own order. `Payment` has no column for "which plan was
 * this" — and adding one is not this lane's to add — so the plan id and the
 * per-lesson figure the parent was actually shown are written into the order's
 * `notes`, which `razorpayOrderInput` already builds for exactly this purpose,
 * and read back here. Deriving the plan from the amount instead would guess:
 * a renewal of four remaining sessions costs the same as a four-lesson plan,
 * and the guess would silently sell a package nobody bought.
 *
 * A renewal from the dashboard names itself the same way: `renews` carries the
 * package being repeated, so the new one copies terms that exist rather than
 * terms reconstructed from a total.
 *
 * That also makes the absence honest. A payment whose order carries neither
 * note — one of the free-amount payments taken before this flow existed — gets
 * no package rather than a fabricated one.
 */

/* -------------------------------------------------------------------------- */
/* Tutors                                                                     */
/* -------------------------------------------------------------------------- */

export type CheckoutSubject = { name: string; slug: string };

export type CheckoutTutor = {
  id: string;
  slug: string;
  displayName: string;
  /** The `Decimal?` column, `.toString()`d once, here. Null when unset. */
  hourlyRate: string | null;
  currency: string;
  /** From `TutorLocation.isPrimary` — the operator-chosen real city. Null when none. */
  city: string | null;
  subjects: CheckoutSubject[];
};

const TUTOR_IS_LIVE = { deletedAt: null, status: "active", approved: true } as const;

/**
 * One tutor, by slug or by id.
 *
 * Both, because the "Make Payment" button on a tutor profile sends
 * `slug ?? id` and either may arrive. Only a live, approved tutor: an
 * unapproved profile is not something a parent should be able to pay for by
 * guessing a URL.
 */
export async function loadCheckoutTutor(ref: string): Promise<CheckoutTutor | null> {
  const key = ref.trim();
  if (!key || key.length > 120) return null;

  const row = await prisma.tutor
    .findFirst({
      where: { ...TUTOR_IS_LIVE, OR: [{ slug: key }, { id: key }] },
      select: {
        id: true,
        slug: true,
        displayName: true,
        hourlyRate: true,
        currency: true,
        locations: {
          where: { isPrimary: true },
          select: { cityName: true },
          take: 1,
        },
        subjects: {
          orderBy: [{ priority: "asc" }, { subjectName: "asc" }],
          select: { subjectName: true, subjectSlug: true },
          take: 40,
        },
      },
    })
    .catch((error: unknown) => {
      if (isMissingSchema(error)) return null;
      throw error;
    });

  if (!row) return null;

  return {
    id: row.id,
    slug: row.slug,
    displayName: row.displayName,
    // Converted once, at the loader. Nothing downstream re-parses it.
    hourlyRate: row.hourlyRate === null ? null : row.hourlyRate.toString(),
    currency: row.currency,
    city: row.locations[0]?.cityName ?? null,
    subjects: row.subjects.map((subject) => ({
      name: subject.subjectName,
      slug: subject.subjectSlug,
    })),
  };
}

export type BookableTutor = {
  slug: string;
  displayName: string;
  city: string | null;
};

/**
 * The tutors a visitor can actually buy a package from, for the chooser that
 * `/payment` shows when no tutor is named (the footer link lands there).
 *
 * Filtered on a rate that exists, because a tutor with no rate cannot be
 * quoted and listing them would put a dead end behind every name. The page
 * says that is what the list is, and links `/tutors/` for the rest.
 */
export async function loadBookableTutors(limit = 60): Promise<BookableTutor[]> {
  const rows = await prisma.tutor
    .findMany({
      where: { ...TUTOR_IS_LIVE, hourlyRate: { gt: 0 } },
      orderBy: { displayName: "asc" },
      take: limit,
      select: {
        slug: true,
        displayName: true,
        locations: { where: { isPrimary: true }, select: { cityName: true }, take: 1 },
      },
    })
    .catch((error: unknown) => {
      if (isMissingSchema(error)) return [];
      throw error;
    });

  return rows.map((row) => ({
    slug: row.slug,
    displayName: row.displayName,
    city: row.locations[0]?.cityName ?? null,
  }));
}

/* -------------------------------------------------------------------------- */
/* Display                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * An exact amount, as a parent reads it.
 *
 * The last step before display and nothing else: the string handed in is
 * already rounded to the currency's scale by `packageQuote`, so `Number` here
 * is a formatting conversion rather than arithmetic — the same reasoning
 * `checkout.ts` states for its own `formatAmount`. Done on the server so the
 * client component receives finished strings and never does money maths.
 *
 * Intl throws `RangeError` on anything that is not a three-letter ISO code,
 * and one tutor with `currency = "Rs"` must not take the checkout down.
 */
export function formatExact(amount: string, currency: string): string {
  const scale = Math.round(Math.log10(minorUnitFactor(currency)));
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      currencyDisplay: "code",
      minimumFractionDigits: scale,
      maximumFractionDigits: scale,
    }).format(Number(amount));
  } catch {
    return `${currency} ${amount}`;
  }
}

/* -------------------------------------------------------------------------- */
/* Order notes                                                                */
/* -------------------------------------------------------------------------- */

/** The note keys this lane adds on top of the ones `razorpayOrderInput` writes. */
export const PLAN_NOTE = "plan";
export const PER_SESSION_NOTE = "per_session";
/** The package a dashboard renewal repeats. */
export const RENEWS_NOTE = "renews";

/** Decimal string, no sign, no exponent — what `assertRate` will accept. */
const RATE_RE = /^\d{1,13}(\.\d{1,4})?$/;

/* -------------------------------------------------------------------------- */
/* The under-18 gate                                                          */
/* -------------------------------------------------------------------------- */

/**
 * §S6's consent gate, against this student's real date of birth and real
 * consent rows.
 *
 * Both reads degrade to "we do not know" rather than to "adult". A missing
 * table, a student with no profile, a profile with no date of birth: every one
 * of them leaves `isMinor` null, which `minorConsentGate` answers with
 * `age-unknown`. Defaulting to adult is the one failure mode that would make
 * this function worse than not having it.
 */
export async function minorConsentFor(studentId: string, now: Date): Promise<MinorConsentOutcome> {
  const profile = await prisma.studentProfile
    .findUnique({ where: { userId: studentId }, select: { dateOfBirth: true } })
    .catch((error: unknown) => {
      if (isMissingSchema(error)) return null;
      throw error;
    });

  const records: ConsentRecordRow[] = await prisma.consentRecord
    .findMany({
      where: { userId: studentId, kind: "parent-for-minor" },
      // `grantedByUserId`: only a linked parent's (or staff-recorded) grant
      // clears a paid package — `countsAsRecord` in src/lib/student/privacy.ts.
      select: { kind: true, granted: true, statement: true, createdAt: true, revokedAt: true, grantedByUserId: true },
      orderBy: { createdAt: "desc" },
      take: 50,
    })
    .catch((error: unknown) => {
      if (isMissingSchema(error)) return [];
      throw error;
    });

  return minorConsentOutcome(minorConsentGate({ isMinor: isMinorAt(profile?.dateOfBirth, now) }, records, now));
}

/* -------------------------------------------------------------------------- */
/* Fulfilment                                                                 */
/* -------------------------------------------------------------------------- */

export type Fulfilment =
  | {
      state: "package";
      /** True when this call created it; false when it was already there. */
      created: boolean;
      sessions: number;
      subject: string | null;
      expiresAt: Date | null;
      invoiceNumber: string | null;
      /**
       * This package's classes on the timetable. Only a renewal creates any,
       * and only in the weekly slots the renewed package was taught in (see
       * `renewal-schedule.ts`). Zero means the times are still to be agreed
       * with the tutor — the truth for every first purchase, since nothing at
       * checkout asks the buyer for a time.
       */
      scheduled: number;
    }
  | {
      state: "none";
      reason: string;
      /**
       * Set only when the §S6 consent gate is what stopped it, and then
       * `reason` is a sentence written FOR the customer rather than the
       * diagnostic the other absences carry.
       *
       * A flag and not a sentence match: the result page branches on this, and
       * branching on copy means the branch breaks the next time somebody
       * rewords the copy. It is what tells that page to print the reason
       * instead of its own "refresh in a minute" — which, over a consent
       * block, would be a trap: nothing is coming until a parent agrees.
       */
      consent?: MinorConsentAsk;
      /**
       * The gateway could not be read, so trying again later can succeed. The
       * webhook answers 500 on this, which is what makes Razorpay retry.
       */
      retry?: true;
      /** The payment bought no plan (an open-amount payment), so no lessons are coming. */
      planless?: true;
    };

/**
 * Turn a captured payment into a package. Safe to call as often as anything
 * likes.
 *
 * Called from both ends of the success path — the webhook and the result page
 * — because either may arrive first and a parent must not read "paid" on a
 * page while the sessions they bought do not exist yet. Doing it twice is the
 * failure that matters: Razorpay retries a webhook for hours, so a second call
 * must find the package and add nothing.
 *
 * Idempotency is the database's job, not a flag's. The transaction takes a
 * transaction-scoped advisory lock on the payment id before it looks, so the
 * webhook and the page landing in the same instant serialise instead of both
 * seeing no package and both writing one. `TuitionPackage` has no unique
 * column to hang this on and adding one is not this lane's to add.
 *
 * Never throws for an ordinary absence — a missing table, an unpaid order, a
 * payment that is not a plan purchase — because this runs during the render of
 * the page that tells somebody their money arrived.
 */
export async function fulfilPackage(orderId: string): Promise<Fulfilment> {
  let payment;
  try {
    payment = await prisma.payment.findUnique({
      where: { orderId },
      select: {
        id: true,
        status: true,
        studentId: true,
        payerUserId: true,
        tutorId: true,
        amount: true,
        currency: true,
        paidAt: true,
        note: true,
      },
    });
  } catch (error) {
    if (isMissingSchema(error)) return { state: "none", reason: "not switched on here yet" };
    throw error;
  }

  if (!payment) return { state: "none", reason: "there is no payment on this order" };
  if (payment.status !== "paid") return { state: "none", reason: "the payment has not been captured" };

  const existing = await findPackage(payment.id);
  if (existing === "missing-schema") return { state: "none", reason: "not switched on here yet" };
  if (existing) return asFulfilment(existing, false);

  // The order's own notes, which is where the plan was left. A gateway that
  // cannot be reached is not an error here: the webhook retries, and the
  // result page already falls back to what the table knows.
  const order = await razorpay<{ notes?: Record<string, unknown> }>(`/orders/${orderId}`).catch(
    () => null,
  );
  if (!order) return { state: "none", reason: "the order could not be read back from Razorpay", retry: true };

  const notes = order.notes ?? {};
  const note = (key: string): string => (typeof notes[key] === "string" ? (notes[key] as string) : "");

  const renews = note(RENEWS_NOTE);
  const plan = renews ? null : boughtPlanById(note(PLAN_NOTE));
  if (!renews && (!plan || plan.free)) {
    return { state: "none", reason: "this payment did not buy a plan", planless: true };
  }

  const rate = note(PER_SESSION_NOTE);
  if (!RATE_RE.test(rate)) {
    return { state: "none", reason: "the order does not say what a lesson was charged at" };
  }

  // Both are nullable on the model and every writer requires them. `studentId`
  // is set by `syncPayment` on the way through — it creates the account for a
  // first-time payer and then links it — so a null here means that failed, and
  // a package belonging to nobody is worse than no package.
  if (!payment.studentId) return { state: "none", reason: "the payment is not linked to an account yet" };
  if (!payment.tutorId) return { state: "none", reason: "the payment does not name a tutor" };

  const renewed = renews ? await renewedPackage(renews, payment.studentId, payment.tutorId) : null;
  if (renews && !renewed) {
    return { state: "none", reason: "the order renews a package this student does not hold with this tutor" };
  }

  /**
   * §S6: "under-18 accounts require a recorded consent before a booking
   * completes." This is where a purchase becomes lessons on an account, so
   * this is the completion.
   *
   * Read against the clock now and not against `paidAt`. A webhook retries for
   * hours, and a parent who withdrew their agreement in between has withdrawn
   * it — the question is whether the consent stands at the moment the package
   * would be written.
   *
   * `AGE_UNKNOWN` deliberately does NOT stop this, and the gate's four
   * distinct reasons are what make that a decision rather than a leak.
   * `age-unknown` means "ask for the date of birth", and a webhook cannot ask
   * anybody anything; refusing on it would hold back every package bought by
   * an account that predates `StudentProfile.dateOfBirth`, which is all of
   * them. The three consent reasons mean we KNOW the student is under 18 and
   * the agreement is not there, and those do stop it.
   */
  const consent = await minorConsentFor(payment.studentId, new Date());
  if (!consent.ok && consent.code !== "AGE_UNKNOWN") {
    // The money has already been taken, so the reason has to say so. Nothing
    // is lost and nothing is refunded here: `fulfilPackage` is idempotent and
    // runs again on every visit to the result page, so the package is written
    // the first time it runs after the agreement lands.
    return {
      state: "none",
      reason: `${consent.message} Your payment is recorded and the lessons are added as soon as that agreement is on record.`,
      consent: consent.ask,
    };
  }

  const startsAt = payment.paidAt ?? new Date();

  let bought: Bought;
  if (renewed) {
    bought = {
      sessions: renewed.sessionsTotal,
      subject: renewed.subject,
      curriculum: renewed.curriculum,
      expiresAt: sameValidity(renewed, startsAt),
      label: `Renewal · ${renewed.sessionsTotal} ${renewed.sessionsTotal === 1 ? "lesson" : "lessons"}`,
    };
  } else if (plan) {
    // `quotePlan` for the expiry, so the validity written to the row is the one
    // the plan promised — and it re-validates the stored rate on the way past.
    let expiresAt: Date;
    try {
      expiresAt = quotePlan({ hourlyRate: rate, currency: payment.currency }, plan, startsAt).expiresAt;
    } catch (error) {
      if (error instanceof CheckoutError) {
        return { state: "none", reason: "the charged rate cannot be read back" };
      }
      throw error;
    }
    bought = {
      sessions: plan.sessions,
      subject: note("subject") || null,
      curriculum: null,
      expiresAt,
      label: `${plan.name} · ${plan.sessions} ${plan.sessions === 1 ? "lesson" : "lessons"}, valid ${plan.validDays} days`,
    };
  } else {
    return { state: "none", reason: "this payment did not buy a plan", planless: true };
  }

  try {
    const [parties, schedule] = await Promise.all([
      payment.payerUserId ? partiesOf(payment.studentId, payment.payerUserId) : null,
      renewed ? scheduleFor(renewed, payment.studentId, payment.tutorId) : null,
    ]);

    const made = await createPackage({
      paymentId: payment.id,
      studentId: payment.studentId,
      payerUserId: payment.payerUserId,
      tutorId: payment.tutorId,
      ...bought,
      // One invoice for a family purchase, naming both: whose lessons, and
      // whose card. The student's own invoice list and the parent's receipt
      // then describe the same row in the same words.
      invoiceNote: parties ? `${bought.label} · for ${parties.student}, paid by ${parties.payer}` : bought.label,
      rate,
      currency: payment.currency,
      amount: payment.amount.toString(),
      startsAt,
      paidAt: payment.paidAt,
      classes: schedule?.sessions ?? [],
      mode: schedule?.mode ?? "online",
    });
    if (made.state === "package" && made.created && made.sessions === 1) await linkSingleClass(payment.id);
    return made;
  } catch (error) {
    if (isMissingSchema(error)) return { state: "none", reason: "not switched on here yet" };
    throw error;
  }
}

/**
 * Phase 14: a payment that bought exactly one class, with that class already
 * on the timetable, points at it (`Payment.sessionId`). The package link is
 * `TuitionPackage.paymentId` and needs nothing here. After the transaction and
 * best-effort: the lessons are what was paid for, the pointer is a convenience.
 */
async function linkSingleClass(paymentId: string): Promise<void> {
  try {
    if (!(await columnReady("Payment", "sessionId"))) return;
    const classes = await prisma.teachingSession.findMany({
      where: { package: { paymentId } },
      select: { id: true },
      take: 2,
    });
    if (classes.length !== 1) return;
    await prisma.payment.updateMany({ where: { id: paymentId, sessionId: null }, data: { sessionId: classes[0].id } });
  } catch (error) {
    console.error("[checkout] could not link the payment to its class:", error);
  }
}

/** What the payment bought, whichever lane it came down. */
type Bought = {
  sessions: number;
  subject: string | null;
  curriculum: string | null;
  expiresAt: Date | null;
  /** The invoice line. Says what it is in words a parent recognises. */
  label: string;
};

/**
 * The renewed package's own validity, carried over from the new start.
 *
 * A renewal is the same package again, so its terms are the ones the family
 * accepted when they first bought it — not a new expiry nobody was shown.
 * No expiry stays no expiry; a span that is not positive is a data error and
 * is not repeated.
 */
function sameValidity(pkg: { startsAt: Date; expiresAt: Date | null }, from: Date): Date | null {
  if (!pkg.expiresAt) return null;
  const span = pkg.expiresAt.getTime() - pkg.startsAt.getTime();
  return span > 0 ? new Date(from.getTime() + span) : null;
}

/**
 * The package a renewal repeats — this student's, with this tutor, or nothing.
 *
 * Scoped in the WHERE because the id comes back off the gateway's notes: a
 * note naming somebody else's package must find nothing, never copy another
 * family's terms onto this one.
 */
async function renewedPackage(id: string, studentId: string, tutorId: string) {
  return prisma.tuitionPackage
    .findFirst({
      where: { id, studentId, tutorId },
      select: {
        id: true,
        subject: true,
        curriculum: true,
        sessionsTotal: true,
        startsAt: true,
        expiresAt: true,
      },
    })
    .catch((error: unknown) => {
      if (isMissingSchema(error)) return null;
      throw error;
    });
}

/** Both names, for an invoice a parent paid. An account with no name is its address. */
async function partiesOf(studentId: string, payerUserId: string): Promise<{ student: string; payer: string }> {
  const rows = await prisma.user.findMany({
    where: { id: { in: [studentId, payerUserId] } },
    select: { id: true, firstName: true, lastName: true, email: true },
  });
  const nameOf = (id: string): string => {
    const row = rows.find((user) => user.id === id);
    const name = [row?.firstName, row?.lastName].filter(Boolean).join(" ").trim();
    return name || row?.email || "the account holder";
  };
  return { student: nameOf(studentId), payer: nameOf(payerUserId) };
}

/**
 * Where a renewal's classes go: the slots the renewed package was taught in,
 * checked against the tutor's availability today and everything already on
 * either calendar.
 *
 * Read before the transaction, not inside it. A missing table inside an open
 * Postgres transaction aborts the transaction, and the package is worth more
 * than its timetable — so a table that is not there leaves the classes to be
 * arranged by hand rather than holding back sessions somebody has paid for.
 */
async function scheduleFor(
  renewed: { id: string; sessionsTotal: number },
  studentId: string,
  tutorId: string,
): Promise<(RenewalSchedule & { mode: string }) | null> {
  const now = new Date();
  const horizon = new Date(now.getTime() + 27 * 7 * 86_400_000);

  try {
    const [taught, grid, exceptions, existing] = await Promise.all([
      prisma.teachingSession.findMany({
        where: { packageId: renewed.id },
        orderBy: { scheduledAt: "desc" },
        take: 100,
        select: { scheduledAt: true, durationMinutes: true, status: true, mode: true },
      }),
      prisma.tutorAvailability.findMany({
        where: { tutorId, isActive: true },
        select: {
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          timezone: true,
          isActive: true,
          effectiveFrom: true,
          effectiveTo: true,
        },
      }),
      prisma.tutorAvailabilityException.findMany({
        where: { tutorId, date: { gte: new Date(now.getTime() - 86_400_000), lte: horizon } },
        select: { id: true, date: true, kind: true, startTime: true, endTime: true, timezone: true, note: true },
        take: 400,
      }),
      prisma.teachingSession.findMany({
        where: {
          scheduledAt: { gte: new Date(now.getTime() - 86_400_000), lte: horizon },
          OR: [{ tutorId }, { studentId }],
        },
        select: { id: true, scheduledAt: true, durationMinutes: true, status: true, tutorId: true, studentId: true },
        take: 2000,
      }),
    ]);

    const zone = safeZone(grid[0]?.timezone);
    const plan = renewalSchedule({
      count: renewed.sessionsTotal,
      tutorId,
      studentId,
      agreed: agreedWeeklySlots(taught, zone, now),
      grid,
      exceptions: exceptions.flatMap((row): AvailabilityException[] =>
        row.kind === "open" || row.kind === "closed"
          ? [{ ...row, kind: row.kind, date: row.date.toISOString().slice(0, 10) }]
          : [],
      ),
      existing,
      from: now,
      zone,
    });

    // The way the family has been taught. In-person stays in-person.
    const held = taught.find((row) => row.status !== "cancelled" && row.status !== "rescheduled");
    return { ...plan, mode: held?.mode ?? "online" };
  } catch (error) {
    if (isMissingSchema(error)) return null;
    throw error;
  }
}

type ExistingPackage = {
  sessionsTotal: number;
  subject: string | null;
  expiresAt: Date | null;
  invoices: { number: string }[];
  _count: { teachingSessions: number };
};

const EXISTING_SELECT = {
  sessionsTotal: true,
  subject: true,
  expiresAt: true,
  invoices: { select: { number: true }, orderBy: { issuedAt: "asc" }, take: 1 },
  // The two statuses `holdsItsSlot` says give the time back are not on
  // anybody's timetable, so they are not counted as if they were.
  _count: { select: { teachingSessions: { where: { status: { notIn: ["cancelled", "rescheduled"] } } } } },
} satisfies Prisma.TuitionPackageSelect;

function asFulfilment(row: ExistingPackage, created: boolean): Fulfilment {
  return {
    state: "package",
    created,
    sessions: row.sessionsTotal,
    subject: row.subject,
    expiresAt: row.expiresAt,
    invoiceNumber: row.invoices[0]?.number ?? null,
    scheduled: row._count.teachingSessions,
  };
}

async function findPackage(paymentId: string): Promise<ExistingPackage | null | "missing-schema"> {
  try {
    return await prisma.tuitionPackage.findFirst({
      where: { paymentId },
      orderBy: { createdAt: "asc" },
      select: EXISTING_SELECT,
    });
  } catch (error) {
    if (isMissingSchema(error)) return "missing-schema";
    throw error;
  }
}

/**
 * The package, its invoice, and the lock that makes one of each.
 *
 * `withNumber` wraps the transaction rather than living inside it: a duplicate
 * `Invoice.number` aborts the whole Postgres transaction, so the retry has to
 * re-run it from the top — which rolls the package back with it and leaves
 * nothing half-written. The classes are inside the same transaction for the
 * same reason: a package whose timetable half-landed cannot be told apart from
 * one whose timetable is still to be arranged.
 */
async function createPackage(
  input: Omit<Bought, "label"> & {
    paymentId: string;
    /** The beneficiary — whose lessons these are. */
    studentId: string;
    /** Who paid, when it was not the student. Null is "the student paid". */
    payerUserId: string | null;
    tutorId: string;
    invoiceNote: string;
    rate: string;
    currency: string;
    amount: string;
    startsAt: Date;
    paidAt: Date | null;
    classes: readonly { scheduledAt: Date; durationMinutes: number }[];
    mode: string;
  },
): Promise<Fulfilment> {
  const year = invoiceYear(input.startsAt);
  const issued = await prisma.invoice
    .count({ where: { number: { startsWith: invoiceNumberPrefix(year) } } })
    .catch((error: unknown) => {
      if (isMissingSchema(error)) throw error;
      // A failed count is only a hint; the unique index settles the number.
      return 0;
    });

  return withNumber({ year, startSequence: issued + 1 }, async (number) =>
    prisma.$transaction(async (tx) => {
      // Transaction-scoped, released on commit or rollback. Two callers landing
      // together take it in turn, so the second one sees the first one's row.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.paymentId}))`;

      const already = await tx.tuitionPackage.findFirst({
        where: { paymentId: input.paymentId },
        orderBy: { createdAt: "asc" },
        select: EXISTING_SELECT,
      });
      if (already) return asFulfilment(already, false);

      const pkg = await tx.tuitionPackage.create({
        data: {
          studentId: input.studentId,
          payerUserId: input.payerUserId,
          tutorId: input.tutorId,
          subject: input.subject,
          curriculum: input.curriculum,
          sessionsTotal: input.sessions,
          /**
           * The per-lesson figure the parent was shown, not the tutor's list
           * rate. On a discounted plan those differ, and this column is what
           * `refundEligibility` multiplies by the unused sessions — a list
           * rate here would refund more per lesson than was ever charged.
           */
          ratePerSession: input.rate,
          currency: input.currency,
          status: "active",
          startsAt: input.startsAt,
          expiresAt: input.expiresAt,
          paymentId: input.paymentId,
          // `assignedById` stays null: the family bought this themselves.
        },
        select: { id: true, sessionsTotal: true, subject: true, expiresAt: true },
      });

      /**
       * Lessons are earned as they are taught: `recordSessionDelivered` debits
       * deferred revenue and credits the tutor once per lesson. But the payment's
       * own group (`pay_<id>`) already credited the tutor and commission for the
       * whole plan the day it landed, so every lesson was paid twice. That split
       * moves into deferred revenue here. If it is not posted yet,
       * `postPaymentToLedger` finds this package and books the payment as
       * deferred revenue itself; both hold this payment's lock, so one of the two
       * orders always happens.
       */
      const split = await tx.ledgerEntry.findMany({
        where: {
          refType: "Payment",
          refId: input.paymentId,
          account: { in: [ACCOUNTS.commission, ACCOUNTS.tutorPayable] },
          credit: { gt: 0 },
        },
        select: { account: true, credit: true },
      });
      if (split.length > 0) {
        const held = add(...split.map((row) => toMoney(row.credit)));
        await tx.ledgerEntry.createMany({
          data: toStoredEntries(
            buildTransaction({
              txnId: `pkgsale_${input.paymentId}`,
              refType: "TuitionPackage",
              refId: pkg.id,
              currency: input.currency,
              // Dated with the payment, so the reversal lands in the same period.
              entryDate: input.paidAt ?? input.startsAt,
              note: `${input.sessions} lessons bought at checkout, held until taught`,
              lines: [
                ...split.map((row) => ({ account: row.account as Account, debit: toMoney(row.credit) })),
                { account: ACCOUNTS.deferredRevenue, credit: held },
              ],
            }),
          ),
        });
      }

      await tx.invoice.create({
        data: {
          number,
          kind: "package",
          studentId: input.studentId,
          payerUserId: input.payerUserId,
          tutorId: input.tutorId,
          packageId: pkg.id,
          paymentId: input.paymentId,
          // What was actually taken, as a string. Nothing recomputes it: the
          // discount is already in it, and `tax` stays 0 because nothing on
          // this path has been told a tax rate.
          amount: input.amount,
          currency: input.currency,
          status: "paid",
          issuedAt: input.paidAt ?? input.startsAt,
          paidAt: input.paidAt ?? input.startsAt,
          notes: input.invoiceNote,
        },
        select: { number: true },
      });

      // The row shape the admin bulk scheduler writes, so a class booked by a
      // renewal and one booked by an operator are the same kind of row.
      if (input.classes.length > 0) {
        await tx.teachingSession.createMany({
          data: input.classes.map((session) => ({
            tutorId: input.tutorId,
            studentId: input.studentId,
            packageId: pkg.id,
            subject: input.subject ?? "Tuition",
            scheduledAt: session.scheduledAt,
            durationMinutes: session.durationMinutes,
            mode: input.mode,
            status: "scheduled",
          })),
        });
      }

      return {
        state: "package" as const,
        created: true,
        sessions: pkg.sessionsTotal,
        subject: pkg.subject,
        expiresAt: pkg.expiresAt,
        invoiceNumber: number,
        scheduled: input.classes.length,
      };
    }),
  );
}
