/**
 * What the student Home page shows, as pure functions.
 *
 * studentplan.md §4.4 and §S1. Kept out of the page component for three
 * reasons, in order of how much they cost when ignored:
 *
 *   1. **It is testable.** Priority ordering, the cap and "resolved items
 *      disappear" are the three things S1 names a spec for, and none of them
 *      is testable inside a component that also fetches.
 *   2. **The server will need it.** The weekly digest email (§S1) has to
 *      compute the same list from the same rules. A second implementation in a
 *      mailer is how a student gets an email about something they already did.
 *   3. **No clock of its own.** Every function here takes `now`, so a test can
 *      set the time and two callers cannot disagree about it.
 *
 * ## What is deliberately NOT here
 *
 * Attendance and the attainment band. Both are `week.ts`'s, computed from the
 * `Attendance` and `LessonNote` rows the loader reads. Inventing either from
 * demo bookings would put a plausible number on screen that means nothing,
 * and a wrong attendance figure is worse than an absent one — a parent acts
 * on it.
 *
 * `needsYou` does read packages, but only through `week.ts`'s
 * `sessionsRemaining`, and only to answer yes or no: is this student nearly
 * out. No session figure is rendered from here and no money crosses this file
 * at all — `TuitionPackage.ratePerSession` is a `Decimal` and
 * `/student/payments` is the one page that converts it.
 */

import { threadHref } from "@/components/threads/deep-link";
import type { Booking, DemoRequest } from "@/lib/bookings/api";
import type { StudentProfileView } from "@/lib/student/profile";
import { civilDayGap, sessionsRemaining, type PackageLike } from "@/lib/student/week";

const ms = (iso: string): number => {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : NaN;
};

/* ------------------------------------------------------------- next class */

/**
 * The next class, or null.
 *
 * A confirmed class outranks a requested one at the same time, because a
 * requested one cannot be joined — §4.3's card has a different state for it
 * and the hero slot should hold the one the student can actually act on.
 * Within a status, earliest wins.
 *
 * Rows with an unparseable `scheduledAt` are dropped rather than sorted to one
 * end: `NaN` comparisons are false in both directions, so one bad row left in
 * the array makes the whole sort order undefined.
 */
export function nextBooking(bookings: Booking[], now: number): Booking | null {
  const upcoming = bookings
    .filter((booking) => booking.status === "confirmed" || booking.status === "requested")
    .filter((booking) => Number.isFinite(ms(booking.scheduledAt)) && ms(booking.scheduledAt) > now);

  const rank = (booking: Booking) => (booking.status === "confirmed" ? 0 : 1);
  return (
    [...upcoming].sort((a, b) => rank(a) - rank(b) || ms(a.scheduledAt) - ms(b.scheduledAt))[0] ?? null
  );
}

/* ----------------------------------------------------------- metric rail */

type StudentCounts = {
  /** Classes starting in the next seven days. */
  thisWeek: number;
  completed: number;
  /** Distinct tutors this student has booked at least once. */
  tutors: number;
  unread: number;
};

export const WEEK_MS = 7 * 24 * 60 * 60_000;

export function studentCounts(bookings: Booking[], unread: number, now: number): StudentCounts {
  const live = bookings.filter((booking) => booking.status !== "cancelled");

  return {
    thisWeek: live.filter((booking) => {
      const at = ms(booking.scheduledAt);
      return Number.isFinite(at) && at > now && at <= now + WEEK_MS;
    }).length,
    completed: bookings.filter((booking) => booking.status === "completed").length,
    tutors: new Set(live.map((booking) => booking.tutor.id)).size,
    // A negative or non-finite unread count renders as "-3 unread", which has
    // happened before from a failed fetch coerced with `?? 0`.
    unread: Number.isFinite(unread) && unread > 0 ? Math.floor(unread) : 0,
  };
}

/* --------------------------------------------------------- profile strength */

type ProfileField = { label: string; done: boolean; field: string };

/**
 * Which parts of the profile are still blank, so the nudge names one thing
 * rather than saying "complete your profile".
 */
export function profileChecklist(view: StudentProfileView | null): ProfileField[] {
  const profile = view?.profile ?? null;
  return [
    { field: "phone", label: "Contact number", done: Boolean(profile?.phone) },
    {
      field: "curriculum",
      label: "Curriculum and grade",
      done: Boolean(profile?.curriculum && profile?.grade),
    },
    { field: "subjects", label: "Subjects you need help with", done: Boolean(profile?.subjects?.length) },
    {
      field: "city",
      label: "City and learning mode",
      done: Boolean(profile?.city && profile?.learningModes?.length),
    },
    { field: "goals", label: "Your goals", done: Boolean(profile?.goals) },
  ];
}

export function profileCompleteness(fields: ProfileField[]): number {
  if (fields.length === 0) return 0;
  return Math.round((fields.filter((field) => field.done).length / fields.length) * 100);
}

/* --------------------------------------------------------------- needs you */

/**
 * One row of the work column, as data.
 *
 * Returned as a descriptor rather than JSX so this module stays testable and
 * server-safe: the digest mailer renders these as lines of an email, the page
 * renders them as rows with a button, and both read the same list.
 */
export type NeedsYouItem = {
  id: string;
  kind: "confirm-demo" | "homework" | "reply" | "rate" | "profile" | "pay";
  title: string;
  detail?: string;
  /** Where the action goes. */
  href: string;
  /** The button's words. An imperative verb, never "View". */
  action: string;
  tone?: "attention" | "danger";
  /** What an inline control acts on: the class id for `rate`, the field for `profile`. */
  ref?: string;
};

/**
 * Priority, highest first. The order is a product decision, not an
 * implementation detail, so it is one list in one place:
 *
 *   1. **Money.** An empty package or an unpaid invoice stops the next class
 *      outright: the student can clear every other row on this list and still
 *      not be able to attend.
 *   2. **A demo with no time.** Somebody is waiting on the student and the
 *      class cannot happen until they answer.
 *   3. **Homework (W1).** It has a date, and a tutor checks it next class.
 *   4. **An unanswered message.** A tutor asked something.
 *   5. **An unrated class.** Perishable — a student will not remember a lesson
 *      from three weeks ago, and the review is a live SEO asset.
 *   6. **A blank profile field.** Improves matching, blocks nothing.
 */
const RANK: Record<NeedsYouItem["kind"], number> = {
  pay: 0,
  "confirm-demo": 1,
  homework: 2,
  reply: 3,
  rate: 4,
  profile: 5,
};

/** Open homework, as the home loader hands it over: due soonest first, at most five. */
export type HomeworkDueLike = {
  id: string;
  subject: string;
  title: string;
  /** ISO 8601, or null for no deadline. */
  dueAt: string | null;
};

/**
 * "Due tomorrow", "Due Friday", "Due 22 Dec", or "Overdue" with the date it
 * was due. Calendar days in the viewer's zone, so 11pm tonight is "today".
 * Overdue is the same rule Classes uses: not done and the deadline has passed.
 */
export function dueWords(dueAt: string | null, now: number, zone: string): { text: string; overdue: boolean } {
  const at = dueAt === null ? NaN : Date.parse(dueAt);
  if (!Number.isFinite(at)) return { text: "No due date", overdue: false };
  const date = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: zone, ...options }).format(at);
  if (at <= now) return { text: `Overdue, was due ${date({ day: "numeric", month: "short" })}`, overdue: true };
  const gap = civilDayGap(at, now, zone);
  if (gap === 0) return { text: "Due today", overdue: false };
  if (gap === 1) return { text: "Due tomorrow", overdue: false };
  if (gap > 1 && gap < 7) return { text: `Due ${date({ weekday: "long" })}`, overdue: false };
  return { text: `Due ${date({ day: "numeric", month: "short" })}`, overdue: false };
}

/**
 * How few sessions left counts as "top up now".
 *
 * Two, not one. A student with one session left finds out on the day of their
 * last class, and a package bought that morning is not necessarily cleared by
 * the afternoon. Two gives a whole class of notice, which is the shortest
 * warning that is still actionable.
 */
export const PAY_NUDGE_SESSIONS = 2;

/** A finished class, and the one fact a rate row needs that a `Booking` does not carry. */
type RateableClass = {
  id: string;
  subject: string;
  /** ISO 8601. */
  scheduledAt: string;
  status: string;
  tutorName: string | null;
  /** Whether this student has already reviewed it. Required: a guess here is the old bug. */
  reviewed: boolean;
};

export function needsYou(input: {
  requests: DemoRequest[];
  profile: StudentProfileView | null;
  unread: number;
  /**
   * The student's `TuitionPackage` rows: `null` when that table is not
   * migrated on this environment, `[]` when it is and they have none.
   *
   * Those two states must not collapse. "We cannot see your packages" is not
   * "you have run out", and only one of them is worth asking for money over —
   * so a missing table produces no row here rather than a top-up nudge aimed
   * at a student who may have twelve sessions in hand.
   *
   * Typed as `week.ts`'s `PackageLike` rather than the loader's `HomePackage`
   * for the reason `week.ts` gives for its own inputs: `home-loader.ts` starts
   * with `import "server-only"`, this module is imported by a client
   * component, and a structural shape keeps the two apart. `HomePackage`
   * satisfies it.
   */
  packages?: readonly PackageLike[] | null;
  /**
   * Invoices issued and not yet paid — `loadStudentMoney().outstanding`.
   *
   * Optional and `null`-tolerant for the same reason as `packages`: a caller
   * that has not read the `Invoice` table says so by omitting this, and gets
   * no row, rather than passing a `?? 0` that means "nothing outstanding".
   */
  outstandingInvoices?: number | null;
  /**
   * The classes a rate row may be raised for, each knowing whether it has
   * been reviewed.
   *
   * Optional for the reason `outstandingInvoices` is: a caller that has not
   * read the reviews says so by omitting this, and gets no rate row. The rows
   * used to be built from the demo bookings, which carry no review at all, so
   * a student who left the review still had the row — the "resolved items
   * disappear" rule below, broken by the one row that could never resolve.
   */
  classes?: readonly RateableClass[] | null;
  /** The thread holding the unread message, so the reply row opens it rather than the newest. */
  unreadThreadId?: string | null;
  /** The oldest issued invoice, so the invoice row opens it rather than the payments list. */
  invoiceId?: string | null;
  /** Whether that invoice has Pay now on its page (`payableOnline`). Unknown reads as no. */
  invoicePayable?: boolean | null;
  /**
   * Open homework (W1). Optional like `classes`: a caller that has not read
   * it (the digest counts homework its own way) gets no homework rows.
   */
  homework?: readonly HomeworkDueLike[] | null;
  /** The viewer's zone, for "Due tomorrow". UTC until the page knows it. */
  zone?: string | null;
  now: number;
}): NeedsYouItem[] {
  const items: NeedsYouItem[] = [];

  /**
   * Sessions left, as a yes/no.
   *
   * `sessionsRemaining` owns the arithmetic — the per-package clamp that stops
   * one over-consumed package from eating another's genuine remainder is a
   * rule with a test behind it, and a second count here would drift from it.
   *
   * The `exhausted` fallback is not a recount, it is a status read, and it
   * covers the one case that matters most: `statusAfterDelivery` in
   * `lib/packages/balance.ts` flips a package to `exhausted` the instant its
   * last session is delivered, so a student with nothing left and nothing
   * active has no live package at all and `sessionsRemaining` reports `null`.
   * Without this they would be the only student on the platform who needs to
   * pay and is never asked.
   *
   * `expired`, `cancelled` and `transferred` deliberately do NOT trigger it. A
   * cancelled package was refunded and a transferred one was replaced; an
   * expired one with sessions on it is a conversation with support, not a
   * top-up, and `week.ts` is explicit that it entitles nobody to a class.
   */
  const live = input.packages ? sessionsRemaining(input.packages) : null;
  const remaining = live
    ? live.remaining
    : (input.packages ?? []).some((pkg) => pkg.status?.trim().toLowerCase() === "exhausted")
      ? 0
      : null;

  if (remaining !== null && remaining <= PAY_NUDGE_SESSIONS) {
    items.push({
      id: "pay-sessions",
      kind: "pay",
      title:
        remaining === 0
          ? "You have no sessions left"
          : `Only ${remaining} session${remaining === 1 ? "" : "s"} left`,
      detail: "Top up so your next class can go ahead",
      href: "/student/payments",
      action: "Top up",
    });
  }

  /**
   * An unpaid invoice, as its own row rather than merged with the one above.
   *
   * They are two different asks — a thin package is "buy more before the next
   * class", an issued invoice is "a class you already had is unpaid" — and a
   * student who sees one sentence clears one thing and believes they are done.
   * Both can be true at once, and when they are, both rank first and the cap
   * of five still leaves room for three.
   *
   * Floored and lower-bounded for the reason `studentCounts` does the same to
   * `unread`: a failed fetch coerced to a negative has rendered as "-2
   * invoices" on this page before.
   */
  const invoices = input.outstandingInvoices;
  const outstanding =
    typeof invoices === "number" && Number.isFinite(invoices) ? Math.floor(invoices) : 0;

  if (outstanding > 0) {
    items.push({
      id: "pay-invoice",
      kind: "pay",
      title:
        outstanding === 1
          ? "An invoice is waiting to be paid"
          : `${outstanding} invoices are waiting to be paid`,
      detail: "An unpaid invoice holds up your next class",
      href: input.invoiceId
        ? `/student/payments/invoices/${encodeURIComponent(input.invoiceId)}/`
        : "/student/payments",
      // Pay now only where the page it opens has the button; a package, taxed
      // or zero invoice's page says how to pay it instead.
      action: input.invoiceId && input.invoicePayable ? "Pay now" : "See how to pay",
    });
  }

  /**
   * A demo request the team has not turned into a booking yet.
   *
   * `cancelled` and `completed` are excluded, and so is anything already
   * carrying a `demoBookingId` — that is the "resolved items disappear" rule
   * S1 names a spec for, and it is the one that decides whether this list is
   * trustworthy. A row that stays after the student has dealt with it teaches
   * them to ignore the whole column.
   */
  for (const request of input.requests) {
    if (request.demoBookingId) continue;
    if (request.status === "cancelled" || request.status === "completed") continue;
    items.push({
      id: `demo-${request.id}`,
      kind: "confirm-demo",
      title: `Confirm your demo time with ${request.tutor.displayName}`,
      detail: request.subject,
      href: "/student/schedule",
      action: "Choose a slot",
    });
  }

  /**
   * Homework not handed in and not marked done, due soonest first — the
   * loader has already applied Classes' rules, so this only words it. Each
   * row opens Classes' homework list, where it is handed in.
   */
  for (const row of input.homework ?? []) {
    const due = dueWords(row.dueAt, input.now, input.zone ?? "UTC");
    items.push({
      id: `homework-${row.id}`,
      kind: "homework",
      title: `${row.subject}: ${row.title}`,
      detail: due.text,
      href: "/student/schedule/#homework",
      action: "Hand in",
    });
  }

  if (input.unread > 0) {
    items.push({
      id: "unread",
      kind: "reply",
      title:
        input.unread === 1
          ? "You have an unanswered message"
          : `You have ${input.unread} unanswered messages`,
      detail: "Your tutor is waiting on a reply",
      href: threadHref("/student/messages", input.unreadThreadId),
      action: "Reply",
    });
  }

  /**
   * A finished class with no review.
   *
   * Capped at two: a student returning after a month has eleven of these and a
   * work column that is nothing but rating prompts, which buries the demo that
   * actually needs confirming. Oldest first, because they are the ones about
   * to become too old to remember.
   */
  const unrated = (input.classes ?? [])
    .filter((row) => row.status === "completed" && !row.reviewed)
    .filter((row) => Number.isFinite(ms(row.scheduledAt)))
    .sort((a, b) => ms(a.scheduledAt) - ms(b.scheduledAt))
    .slice(0, 2);

  for (const row of unrated) {
    items.push({
      id: `rate-${row.id}`,
      kind: "rate",
      title: `Rate your class with ${row.tutorName ?? "your tutor"}`,
      detail: row.subject,
      href: `/student/schedule?rate=${encodeURIComponent(row.id)}`,
      action: "Rate",
      ref: row.id,
    });
  }

  /**
   * One profile field, not five.
   *
   * Five blank fields is five rows, which fills the cap on its own and pushes
   * everything real off the list. The first missing field is the ask; the
   * progress meter further down the page is where the whole picture lives.
   */
  const blank = profileChecklist(input.profile).find((field) => !field.done);
  if (blank) {
    items.push({
      id: `profile-${blank.field}`,
      kind: "profile",
      title: `Add your ${blank.label.toLowerCase()}`,
      detail: "A complete profile gets you matched faster",
      // The form lives on /student/profile, and every field there has this id.
      href: `/student/profile#${blank.field}`,
      action: "Add it",
      ref: blank.field,
    });
  }

  /**
   * Sorted but NOT capped here.
   *
   * The cap belongs to `WorkColumn`, which is the thing that can also say "2
   * more items need you" — and being told is the whole difference between a
   * short list and a silently truncated one. Capping twice would mean the
   * component never sees the overflow and the student never learns it exists.
   */
  return items.sort((a, b) => RANK[a.kind] - RANK[b.kind]);
}
