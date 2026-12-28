"use server";

import { emitLowBalance } from "@/lib/automation/emit";
import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { commissionFor, type CommissionRuleInput } from "@/lib/money/commission";
import { toMoney, toStored, type Money } from "@/lib/money/decimal";
import { recordPackageSale, recordSessionDelivered, toStoredEntries } from "@/lib/money/ledger";
import {
  expiredPackageWhere,
  isExpired,
  isLowBalance,
  lowBalanceNotification,
  packageValue,
  remainingSessions,
  statusAfterDelivery,
} from "@/lib/packages/balance";
import { dispatchEvent } from "@/lib/notifications/event";
import { escalationRecipients, raiseNotification } from "@/lib/notify";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";

/**
 * Tuition packages: create, draw a session, extend, transfer, expire.
 *
 * A package is money taken for teaching that has not happened yet, which makes
 * it the one balance on this platform that two people disagree about: the
 * parent counts sessions they have paid for, we count sessions we have
 * delivered. Everything here exists to keep those two counts equal.
 *
 * Three rules hold across all five actions.
 *
 * **Nothing throws.** A thrown server action reaches the browser as an opaque
 * digest, so an operator who has just recorded a session would not know
 * whether it landed — and would record it again. Every action returns
 * `{ ok: true }` or `{ ok: false, error }`.
 *
 * **Every write is reason-gated.** `requireConfirmed` refuses anything under
 * eight characters and `mutateAs` writes the sentence onto the audit row. This
 * includes drawing a single session, which looks like a harmless click and is
 * in fact the moment deferred revenue becomes our commission and a tutor's
 * payable. The spec is explicit that a money action which can fire from one
 * click is what this phase exists to prevent.
 *
 * **The concurrency guard lives in the `where`.** Not in an `if` above the
 * call: two requests can both pass an `if` before either writes. Postgres
 * evaluates a `where` under the row lock, so exactly one of them matches.
 */

export type PackageActionResult = { ok: true; message: string } | { ok: false; error: string };

const PATH = "/admin/packages";

/**
 * A refusal raised INSIDE a transaction, to roll it back.
 *
 * The guarded update and the ledger entries it justifies are written in one
 * transaction. When the guard matches no row there is nothing to write, and
 * returning normally would leave an audit row claiming a change that did not
 * happen — so the refusal is thrown, the transaction unwinds, and the message
 * is handed back through `describe`.
 */
class PackageRefused extends Error {}

function describe(caught: unknown): string {
  if (caught instanceof PackageRefused) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  if (isMissingTableError(caught)) {
    return "The package tables are not available on this environment yet — the Phase 5 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/** A whole, positive count from a form field. Counts are integers, never money. */
function countFrom(form: FormData, key: string): number | null {
  const raw = String(form.get(key) ?? "").trim();
  if (!raw) return null;
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value >= 0 && String(value) === raw ? value : null;
}

/**
 * A plain rupee figure from a form field, or null.
 *
 * Validated as TEXT before it becomes a Decimal, because `toMoney` accepts
 * anything Decimal.js parses: `1e9` is a billion rupees, `2500e2` is two and a
 * half lakh, `0x1f` is 31, and `1e-9` rounds to zero. Three keystrokes in a
 * rate field would otherwise book a billion rupees of deferred revenue, and
 * the amount would be perfectly well-formed by the time anything could object.
 * `payment-actions.ts` guards its own amount fields the same way.
 */
function amountFrom(form: FormData, key: string): Money | null {
  const raw = String(form.get(key) ?? "")
    .trim()
    .replace(/,/g, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(raw)) return null;
  return toMoney(raw);
}

/** A date from a form field, or null. An unparseable date is `undefined`. */
function dateFrom(form: FormData, key: string): Date | null | undefined {
  const raw = String(form.get(key) ?? "").trim();
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * The commission rules in force, for `commissionFor` to resolve.
 *
 * Every enabled rule is read and the ladder is resolved in memory, rather than
 * filtering by scope in SQL. The ladder's tie-breaks are the feature — lowest
 * priority, then narrowest scope, then most recent — and a `where` that
 * pre-selects "the tutor rule if there is one" would be a second, divergent
 * implementation of it. There are tens of rules, not thousands.
 */
async function commissionRules(): Promise<CommissionRuleInput[]> {
  const rows = await prisma.commissionRule.findMany({
    where: { enabled: true },
    select: {
      id: true,
      scope: true,
      refId: true,
      percentage: true,
      flatFee: true,
      appliesTo: true,
      priority: true,
      effectiveFrom: true,
      effectiveTo: true,
      enabled: true,
    },
  });
  return rows as CommissionRuleInput[];
}

/** Named columns only: a `select` on User would carry `passwordHash`. */
const STUDENT_SELECT = {
  select: { id: true, firstName: true, lastName: true, username: true },
} as const;

function personName(person: { firstName: string | null; lastName: string | null; username: string } | null): string | null {
  if (!person) return null;
  return [person.firstName, person.lastName].filter(Boolean).join(" ").trim() || person.username;
}

/**
 * Sell a package.
 *
 * Books the whole value as DEFERRED REVENUE, not as earnings: a package is a
 * promise of teaching, and recognising it on the day it is sold overstates a
 * good month and leaves nothing to book when the teaching actually happens.
 * The conversion is `consumeSessionAction`, one session at a time.
 */
export async function createPackageAction(form: FormData): Promise<PackageActionResult> {
  try {
    const reason = String(form.get("reason") ?? "");
    const ctx = await requireConfirmed("payments.record", reason);
    // Selling a package sets its rate, and a rate is money.rates (the page hides
    // the form without it; this holds for a hand-made request too).
    if (!ctx.capabilities.has("money.rates")) {
      return { ok: false, error: "Only staff with finance access can set a package's rate." };
    }

    const studentId = String(form.get("studentId") ?? "").trim();
    const tutorId = String(form.get("tutorId") ?? "").trim() || null;
    const subject = String(form.get("subject") ?? "").trim() || null;
    const curriculum = String(form.get("curriculum") ?? "").trim() || null;
    const currency = String(form.get("currency") ?? "").trim() || "INR";

    if (!studentId) return { ok: false, error: "Which student is this package for?" };
    // This records a direct sale and books its own cash. A gateway payment's
    // `pay_` group already booked that cash, so linking one here booked it
    // twice; checkout creates those packages and moves the split instead.
    if (String(form.get("paymentId") ?? "").trim()) {
      return {
        ok: false,
        error: "A package paid online is created at checkout. This form records a sale paid outside the website.",
      };
    }

    const sessions = countFrom(form, "sessionsTotal");
    if (sessions === null || sessions < 1) {
      return { ok: false, error: "A package needs at least one session." };
    }

    const expiresAt = dateFrom(form, "expiresAt");
    if (expiresAt === undefined) return { ok: false, error: "That expiry date could not be read." };

    // A plain figure only. Exponent and hex notation parse as perfectly good
    // Decimals, which is how a typo becomes a ledger entry nobody can explain.
    const rate = amountFrom(form, "ratePerSession");
    if (rate === null) {
      return { ok: false, error: "Enter the rate per session as a plain figure in rupees, e.g. 2500.00." };
    }
    if (rate.isZero()) {
      return { ok: false, error: "A session rate has to be more than zero." };
    }

    const student = await prisma.user.findUnique({ where: { id: studentId }, ...STUDENT_SELECT });
    if (!student) return { ok: false, error: "That student account does not exist." };

    const value = packageValue(rate, sessions);
    const now = new Date();

    await mutateAs(ctx, {
      action: "package.create",
      entityType: "TuitionPackage",
      reason,
      metadata: {
        studentId,
        tutorId,
        sessions,
        ratePerSession: toStored(rate),
        value: toStored(value),
        currency,
      },
      run: async (tx) => {
        const pkg = await tx.tuitionPackage.create({
          data: {
            studentId,
            tutorId,
            subject,
            curriculum,
            sessionsTotal: sessions,
            ratePerSession: toStored(rate),
            currency,
            status: "active",
            startsAt: now,
            expiresAt,
          },
          select: { id: true, sessionsTotal: true },
        });

        // Written in the SAME transaction as the package. A package row with
        // no ledger group is money we took and cannot account for, and it is
        // invisible until a reconciliation months later.
        await tx.ledgerEntry.createMany({
          data: toStoredEntries(
            recordPackageSale({
              txnId: `pkg_${pkg.id}_sale`,
              packageId: pkg.id,
              amount: value,
              currency,
              entryDate: now,
              note: `${sessions} sessions at ${toStored(rate)} — sold, not yet taught`,
            }),
          ),
        });

        return pkg;
      },
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: `Package created for ${personName(student)}: ${sessions} sessions held as deferred revenue (${currency} ${toStored(value)}).`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Record one delivered session.
 *
 * This is where the promise becomes earnings: deferred revenue is debited, our
 * commission and the tutor's payable are credited, and `sessionsUsed` goes up
 * by one. Commission is resolved with `appliesTo: "package"`, so a rule
 * written for package teaching governs it rather than the tuition default.
 *
 * The `where` carries four conditions and no `if` does any of this work:
 *
 *   - `status: "active"` — an expired, cancelled or transferred package has
 *     nothing to draw.
 *   - `sessionsTotal: { gt: before.sessionsUsed }` — the hard rule. Checked
 *     against the LIVE row, so a concurrent `extend` that shortened the
 *     package refuses this session rather than overdrawing it.
 *   - `sessionsUsed: before.sessionsUsed` — the row must still be where we
 *     read it. This is what makes the status we computed correct: without it,
 *     two callers who both read 8-of-10 would both increment, the second
 *     writing `active` from its stale view and leaving a full package
 *     bookable. With it, the second matches nothing and is told to reload.
 *
 * The ledger group id is derived from the session number, so the one caller
 * that wins also owns a transaction id nothing else can produce.
 */
export async function consumeSessionAction(form: FormData): Promise<PackageActionResult> {
  try {
    const reason = String(form.get("reason") ?? "");
    const ctx = await requireConfirmed("payments.record", reason);

    const id = String(form.get("id") ?? "").trim();
    if (!id) return { ok: false, error: "Which package?" };

    const before = await prisma.tuitionPackage.findUnique({
      where: { id },
      select: {
        id: true,
        studentId: true,
        tutorId: true,
        subject: true,
        sessionsTotal: true,
        sessionsUsed: true,
        ratePerSession: true,
        currency: true,
        status: true,
        expiresAt: true,
        student: STUDENT_SELECT,
      },
    });
    if (!before) return { ok: false, error: "That package no longer exists." };
    if (before.status !== "active") {
      return {
        ok: false,
        error: `This package is ${before.status}, so no session can be drawn from it.`,
      };
    }

    /**
     * A session-managed package is delivered by marking attendance, not here.
     *
     * This path and `markAttendanceAction` both burn a session AND credit
     * `tutor_payable`, under txnIds in different namespaces
     * (`pkg_<id>_s<n>` versus `sess_<id>_d_<ms>`), and neither checked for the
     * other. So one class taught could be recorded on both screens — by two
     * operators, or by one on two different days — burning two sessions and
     * paying the tutor twice for a single hour. Both groups balanced, so no
     * ledger audit caught it, and `/admin/payouts` paid it.
     *
     * There is no `TeachingSession`-to-delivery link to reconcile against, so
     * the fix is to make the two mechanisms mutually exclusive per package:
     * once a package has real classes on the calendar, attendance is the
     * system of record and this manual control stands down.
     *
     * A package with no `TeachingSession` rows at all — the Phase 5 legacy
     * shape — still works exactly as before. That matters: for those, this is
     * the only mechanism there is.
     */
    const scheduledClasses = await prisma.teachingSession
      .count({ where: { packageId: id, status: { notIn: ["cancelled", "rescheduled"] } } })
      .catch(() => 0);

    if (scheduledClasses > 0) {
      return {
        ok: false,
        error:
          `This package has ${scheduledClasses} class(es) on the calendar, so sessions are drawn from it by ` +
          `marking attendance — recording one here as well would consume two sessions and pay the tutor twice ` +
          `for the same hour. Mark the class in /admin/attendance instead.`,
      };
    }

    const now = new Date();
    if (isExpired(before, now)) {
      return {
        ok: false,
        error: "This package passed its expiry date. Extend it before recording more sessions.",
      };
    }
    if (remainingSessions(before) === 0) {
      return { ok: false, error: "Every session on this package has already been delivered." };
    }

    /**
     * No tutor, no delivered session.
     *
     * `recordSessionDelivered` credits `tutor_payable`, and on a package with
     * no tutor it credits it to NOBODY: the liability is real in the ledger,
     * the money is held against it, and there is no statement it can ever
     * appear on. Refused rather than booked, with the remedy named — a
     * transfer is what puts a tutor on a package.
     */
    if (!before.tutorId) {
      return {
        ok: false,
        error:
          "This package has no tutor, so a delivered session would credit a payable to nobody. Transfer it to a tutor first, then record the session.",
      };
    }

    const rate = toMoney(before.ratePerSession);
    const split = commissionFor(rate, await commissionRules(), {
      tutorId: before.tutorId,
      subject: before.subject,
      // The whole point of the package ladder. Omitting it would resolve the
      // tuition rules instead and take the wrong cut on every session.
      appliesTo: "package",
      // The moment the teaching happened, not "now at render time" — a rule
      // that took effect this morning must not reprice yesterday's session.
      on: now,
      // No citySlug: a package has no city column. A city-scoped commission
      // rule therefore does not reach package sessions, which is stated here
      // rather than guessed at from the tutor's first location.
    });

    const sessionNumber = before.sessionsUsed + 1;
    const nextStatus = statusAfterDelivery(before);

    await mutateAs(ctx, {
      action: "package.session_delivered",
      entityType: "TuitionPackage",
      entityId: id,
      reason,
      before: { sessionsUsed: before.sessionsUsed, status: before.status },
      after: { sessionsUsed: sessionNumber, status: nextStatus },
      metadata: {
        sessionNumber,
        rate: toStored(rate),
        commission: toStored(split.commission),
        tutorPayable: toStored(split.net),
        commissionRuleId: split.ruleId,
        commissionSource: split.source,
      },
      run: async (tx) => {
        const applied = await tx.tuitionPackage.updateMany({
          where: {
            id,
            status: "active",
            sessionsUsed: before.sessionsUsed,
            // The total as read, too: `nextStatus` was worked out from it, and a refund moves it.
            sessionsTotal: { equals: before.sessionsTotal, gt: before.sessionsUsed },
          },
          data: { sessionsUsed: { increment: 1 }, status: nextStatus },
        });
        if (applied.count === 0) {
          throw new PackageRefused(
            "This package changed while you were looking at it — somebody else recorded a session, or it ran out. Reload and check before recording again.",
          );
        }

        await tx.ledgerEntry.createMany({
          data: toStoredEntries(
            recordSessionDelivered({
              txnId: `pkg_${id}_s${sessionNumber}`,
              packageId: id,
              rate,
              commission: split.commission,
              currency: before.currency,
              entryDate: now,
              note: `Session ${sessionNumber} of ${before.sessionsTotal} — ${split.source}`,
            }),
          ),
        });

        return { sessionsUsed: sessionNumber, status: nextStatus };
      },
    });

    const left = before.sessionsTotal - sessionNumber;
    // After the commit, and never able to fail the recorded session.
    await emitLowBalance(
      { id, sessionsTotal: before.sessionsTotal, status: nextStatus, subject: before.subject, tutorId: before.tutorId },
      before.sessionsUsed,
      sessionNumber,
    );

    /**
     * The low-balance alert, raised AFTER the money write and never allowed to
     * fail it. The ledger group is already committed at this point, so an
     * unreachable notification table must not turn a recorded session into an
     * error message the operator will act on by recording it twice.
     */
    if (isLowBalance({ sessionsTotal: before.sessionsTotal, sessionsUsed: sessionNumber, status: nextStatus })) {
      try {
        await raiseNotification(
          lowBalanceNotification({
            id,
            sessionsTotal: before.sessionsTotal,
            sessionsUsed: sessionNumber,
            studentName: personName(before.student),
            subject: before.subject,
          }),
          await escalationRecipients(null),
        );
      } catch {
        // Reported on screen instead, by the badge on the row.
      }
    }

    revalidatePath(PATH);
    return {
      ok: true,
      message:
        nextStatus === "exhausted"
          ? `Session ${sessionNumber} recorded. The package is now used up.`
          : `Session ${sessionNumber} recorded. ${left} left.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Add sessions, push the expiry date, or both.
 *
 * Added sessions are a TOP-UP and book their own package sale, because
 * delivering a session debits deferred revenue: sessions added without a
 * matching credit drive that account negative, which is the ledger telling you
 * it was handed teaching nobody bought. A goodwill grant with no money behind
 * it is therefore not this action — it is an adjustment, and the typed reason
 * is where the operator says which this was.
 *
 * Re-activates an exhausted package, because sessions added to a package
 * nobody can draw from are sessions the parent paid for and cannot use.
 */
export async function extendPackageAction(form: FormData): Promise<PackageActionResult> {
  try {
    const reason = String(form.get("reason") ?? "");
    const ctx = await requireConfirmed("payments.record", reason);

    const id = String(form.get("id") ?? "").trim();
    if (!id) return { ok: false, error: "Which package?" };

    const addSessions = countFrom(form, "addSessions") ?? 0;
    const expiresAt = dateFrom(form, "expiresAt");
    if (expiresAt === undefined) return { ok: false, error: "That expiry date could not be read." };
    if (addSessions === 0 && expiresAt === null) {
      return { ok: false, error: "Add some sessions, or give a new expiry date." };
    }

    const before = await prisma.tuitionPackage.findUnique({
      where: { id },
      select: {
        id: true,
        sessionsTotal: true,
        sessionsUsed: true,
        ratePerSession: true,
        currency: true,
        status: true,
        expiresAt: true,
      },
    });
    if (!before) return { ok: false, error: "That package no longer exists." };
    if (before.status !== "active" && before.status !== "exhausted") {
      return {
        ok: false,
        error: `A ${before.status} package cannot be extended. Sell a new one instead.`,
      };
    }

    const rate = toMoney(before.ratePerSession);
    const topUp = packageValue(rate, addSessions);
    const newTotal = before.sessionsTotal + addSessions;
    /**
     * Only re-activate if there is now something to draw.
     *
     * A date-only extend on an exhausted package adds no sessions, so writing
     * `active` unconditionally leaves a row that reads Active with nothing
     * left: it counts in the active metric, it is scanned for low balance, and
     * every booking screen reads it as bookable until somebody tries.
     *
     * ponytail: computed from the `sessionsUsed` we read, not from the live
     * row — a session recorded between the read and this write can still leave
     * a stale `active` on a full package. The never-exceed guard in
     * `consumeSessionAction`'s own `where` is what stops that becoming an
     * overdraw; pin `sessionsUsed` here too if the wrong badge ever matters
     * more than refusing an operator's extend.
     */
    const nextStatus = newTotal > before.sessionsUsed ? "active" : "exhausted";
    const now = new Date();

    await mutateAs(ctx, {
      action: "package.extend",
      entityType: "TuitionPackage",
      entityId: id,
      reason,
      before: { sessionsTotal: before.sessionsTotal, expiresAt: before.expiresAt, status: before.status },
      after: { sessionsTotal: newTotal, expiresAt: expiresAt ?? before.expiresAt, status: nextStatus },
      metadata: { addSessions, topUpValue: toStored(topUp), currency: before.currency },
      run: async (tx) => {
        const applied = await tx.tuitionPackage.updateMany({
          // `sessionsTotal` must still be what we priced the top-up against:
          // two operators each adding 4 sessions would otherwise both book
          // 4 sessions' worth of deferred revenue against one increment.
          where: { id, sessionsTotal: before.sessionsTotal, status: { in: ["active", "exhausted"] } },
          data: {
            sessionsTotal: newTotal,
            ...(expiresAt ? { expiresAt } : {}),
            status: nextStatus,
          },
        });
        if (applied.count === 0) {
          throw new PackageRefused(
            "This package changed while you were looking at it. Reload and extend again.",
          );
        }

        if (addSessions > 0) {
          await tx.ledgerEntry.createMany({
            data: toStoredEntries(
              recordPackageSale({
                // Keyed on the new total, so the group id of each top-up is
                // distinct and a double-submit cannot write two of them.
                txnId: `pkg_${id}_top${newTotal}`,
                packageId: id,
                amount: topUp,
                currency: before.currency,
                entryDate: now,
                note: `Top-up: ${addSessions} more sessions at ${toStored(rate)}`,
              }),
            ),
          });
        }

        return { sessionsTotal: newTotal };
      },
    });

    const pkg = await prisma.tuitionPackage.findUnique({
      where: { id },
      select: { studentId: true, tutor: { select: { userId: true } } },
    });
    const renewedFor = [pkg?.studentId, pkg?.tutor?.userId].filter(Boolean) as string[];
    if (renewedFor.length > 0) {
      await dispatchEvent({
        type: "package.renewed",
        subjectType: "TuitionPackage",
        subjectId: id,
        payload: { userIds: renewedFor, addSessions },
      });
    }

    revalidatePath(PATH);
    const parts = [
      addSessions > 0 ? `${addSessions} session${addSessions === 1 ? "" : "s"} added` : null,
      expiresAt ? `expiry moved to ${expiresAt.toISOString().slice(0, 10)}` : null,
    ].filter(Boolean);
    return { ok: true, message: `${parts.join(", ")}.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Move the remaining sessions to another student or another tutor.
 *
 * A CHAIN, never an edit in place and never a deleted row: the old package is
 * marked `transferred` and points at its replacement through
 * `transferredToId`. Rewriting `studentId` on the original would be smaller
 * and would also erase the fact that the first student ever had it — along
 * with the ledger group that still names it, which is the only record of the
 * money.
 *
 * No ledger entries. The deferred revenue and the obligation to teach are
 * unchanged by a transfer; only who draws on them changes. Booking a sale on
 * the new package would double the liability, and refunding the old one would
 * claim cash left the account.
 */
export async function transferPackageAction(form: FormData): Promise<PackageActionResult> {
  try {
    const reason = String(form.get("reason") ?? "");
    const ctx = await requireConfirmed("payments.record", reason);

    const id = String(form.get("id") ?? "").trim();
    if (!id) return { ok: false, error: "Which package?" };

    const toStudentId = String(form.get("toStudentId") ?? "").trim() || null;
    const toTutorId = String(form.get("toTutorId") ?? "").trim() || null;
    if (!toStudentId && !toTutorId) {
      return { ok: false, error: "Name the student or the tutor it is moving to." };
    }

    const before = await prisma.tuitionPackage.findUnique({
      where: { id },
      select: {
        id: true,
        studentId: true,
        tutorId: true,
        subject: true,
        curriculum: true,
        sessionsTotal: true,
        sessionsUsed: true,
        ratePerSession: true,
        currency: true,
        status: true,
        expiresAt: true,
        paymentId: true,
        transferredToId: true,
      },
    });
    if (!before) return { ok: false, error: "That package no longer exists." };
    if (before.status !== "active") {
      return { ok: false, error: `A ${before.status} package cannot be transferred.` };
    }

    const remaining = remainingSessions(before);
    if (remaining === 0) {
      return { ok: false, error: "There are no sessions left to transfer." };
    }

    const nextStudentId = toStudentId ?? before.studentId;
    const nextTutorId = toTutorId ?? before.tutorId;
    if (nextStudentId === before.studentId && nextTutorId === before.tutorId) {
      return { ok: false, error: "That is the same student and the same tutor — nothing to move." };
    }

    if (toStudentId) {
      const student = await prisma.user.findUnique({ where: { id: toStudentId }, ...STUDENT_SELECT });
      if (!student) return { ok: false, error: "That student account does not exist." };
    }
    if (toTutorId) {
      const tutor = await prisma.tutor.findUnique({ where: { id: toTutorId }, select: { id: true } });
      if (!tutor) return { ok: false, error: "That tutor does not exist." };
    }

    const now = new Date();

    await mutateAs(ctx, {
      action: "package.transfer",
      entityType: "TuitionPackage",
      entityId: id,
      reason,
      before: { studentId: before.studentId, tutorId: before.tutorId, status: before.status },
      metadata: { remaining, toStudentId, toTutorId },
      run: async (tx) => {
        const replacement = await tx.tuitionPackage.create({
          data: {
            studentId: nextStudentId,
            tutorId: nextTutorId,
            subject: before.subject,
            curriculum: before.curriculum,
            // Only what is LEFT moves. Carrying the original total with a zero
            // `sessionsUsed` would hand over sessions already taught and paid
            // out on, and the ledger would be asked to deliver them twice.
            sessionsTotal: remaining,
            sessionsUsed: 0,
            ratePerSession: toStored(toMoney(before.ratePerSession)),
            currency: before.currency,
            status: "active",
            startsAt: now,
            expiresAt: before.expiresAt,
            paymentId: before.paymentId,
          },
          select: { id: true },
        });

        const applied = await tx.tuitionPackage.updateMany({
          // `transferredToId: null` is the idempotence guard and
          // `sessionsUsed`/`sessionsTotal` the optimistic ones: a double-submit,
          // a session recorded or a refund's lessons taken while this form was
          // open match nothing here, and the replacement rolls back with the
          // transaction.
          where: {
            id,
            status: "active",
            transferredToId: null,
            sessionsUsed: before.sessionsUsed,
            sessionsTotal: before.sessionsTotal,
          },
          data: { status: "transferred", transferredToId: replacement.id },
        });
        if (applied.count === 0) {
          throw new PackageRefused(
            "This package changed while you were looking at it — it may already have been transferred. Reload and check.",
          );
        }
        // Read after the update, which waits on any refund claim holding this row. A refund
        // still being sent holds lessons that, if Razorpay refuses it, go back to this package.
        if (before.paymentId && (await tx.refund.count({ where: { paymentId: before.paymentId, status: "processing" } })) > 0) {
          throw new PackageRefused(
            "A refund of this package's payment is being sent to Razorpay. Transfer it once that refund has settled or failed. If it has shown as being sent for more than 15 minutes, press Retry settlement on it first.",
          );
        }

        return replacement;
      },
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: `${remaining} session${remaining === 1 ? "" : "s"} moved to a new package. The old one is kept, marked transferred, and points at its replacement.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Expire every package past its date.
 *
 * One guarded `updateMany`, which is what makes it idempotent: `status:
 * "active"` is in the `where`, so a second run in the same second — a
 * double-click, two operators, a retried request — matches nothing rather than
 * stamping the rows again.
 *
 * Deliberately writes NO ledger entries. Unused sessions on an expired package
 * are breakage, and whether breakage becomes revenue is a policy decision
 * nobody has made here; recognising it would also credit a tutor payable for
 * teaching that never happened. So the value stays in deferred revenue, where
 * it is visible and reversible, until somebody decides.
 */
export async function expirePackagesAction(form: FormData): Promise<PackageActionResult> {
  try {
    const reason = String(form.get("reason") ?? "");
    const ctx = await requireConfirmed("payments.record", reason);

    const now = new Date();
    const applied = await mutateAs(ctx, {
      action: "package.expire_sweep",
      entityType: "TuitionPackage",
      reason,
      metadata: { sweptAt: now.toISOString() },
      run: (tx) => tx.tuitionPackage.updateMany({ where: expiredPackageWhere(now), data: { status: "expired" } }),
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message:
        applied.count === 0
          ? "Nothing was past its expiry date."
          : `${applied.count} package${applied.count === 1 ? "" : "s"} marked expired. The unused value stays in deferred revenue.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
