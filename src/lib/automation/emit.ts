import "server-only";

import { prisma } from "@/lib/db";
import { dispatchEvent } from "@/lib/notifications/event";
import { LOW_BALANCE_SESSIONS } from "@/lib/packages/balance";
import { sessionsRemaining } from "@/lib/sessions/attendance";
import { PARENT_ROLES, normaliseRole } from "@/lib/student/family";
import { fireEvent } from "./run";
import type { SubjectType } from "./types";

/**
 * Raise an automation event AFTER the write that caused it has committed.
 *
 * Never throws and never awaited by the caller's transaction: a broken rule
 * must not fail a payment, an attendance mark or a lead. The kill switch,
 * dry-run and ceilings are enforced inside `runRule`.
 *
 * `parentRunId` is the automation run that caused this event, when one did (a
 * webhook back into this app forwards it as `X-Automation-Parent`). It is how
 * the hop guard sees a rule re-triggering itself.
 */
export async function emitEvent(
  event: string,
  subjectType: SubjectType,
  subjectId: string,
  subject: Record<string, unknown>,
  parentRunId: string | null = null,
): Promise<void> {
  try {
    await fireEvent(event, subjectType, subjectId, subject, parentRunId);
  } catch (error) {
    console.error(`[automation] ${event} for ${subjectType} ${subjectId} failed`, error);
  }
}

/** True only on the delivery that takes a package from above the threshold to at-or-below it. */
export function crossedLowBalance(sessionsTotal: number, usedBefore: number, usedAfter: number): boolean {
  const before = sessionsRemaining({ sessionsTotal, sessionsUsed: usedBefore });
  const after = sessionsRemaining({ sessionsTotal, sessionsUsed: usedAfter });
  return before > LOW_BALANCE_SESSIONS && after <= LOW_BALANCE_SESSIONS && after > 0;
}

/**
 * `package.low_balance` for automation rules and `package.low` for the
 * notification matrix, once per package: only when this write crossed the line.
 *
 * The notification event names the package's student, payer and tutor, and is
 * not raised when it can name nobody: a `student` rule with no ids resolves to
 * every student on the platform.
 */
export async function emitLowBalance(
  pkg: { id: string; sessionsTotal: number; status?: string } & Record<string, unknown>,
  usedBefore: number,
  usedAfter: number,
): Promise<void> {
  if (!crossedLowBalance(pkg.sessionsTotal, usedBefore, usedAfter)) return;
  const remaining = sessionsRemaining({ sessionsTotal: pkg.sessionsTotal, sessionsUsed: usedAfter });
  await emitEvent("package.low_balance", "TuitionPackage", pkg.id, {
    ...pkg,
    sessionsUsed: usedAfter,
    sessionsRemaining: remaining,
  });

  const people = await prisma.tuitionPackage
    .findUnique({
      where: { id: pkg.id },
      select: { studentId: true, payerUserId: true, tutor: { select: { userId: true } } },
    })
    .catch(() => null);
  const userIds = [...new Set([people?.studentId, people?.payerUserId, people?.tutor?.userId])].filter(
    (id): id is string => Boolean(id),
  );
  if (userIds.length === 0) return;
  await dispatchEvent({
    type: "package.low",
    subjectType: "TuitionPackage",
    subjectId: pkg.id,
    payload: { userIds, sessionsRemaining: remaining, sessionsTotal: pkg.sessionsTotal },
  });
}

/**
 * Who a class event names: the student, the student's parents and guardians,
 * and the tutor's own login. The ids are what bound a `student`, `parent` or
 * `tutor` rule to this class; `dispatchEvent` with none reaches everybody, so
 * the caller raises nothing when this is empty.
 *
 * Never throws: it runs after the class write has committed, and a failed
 * lookup falls back to the student alone rather than failing that write.
 */
export async function classAudience(session: { studentId: string | null; tutorId: string }): Promise<string[]> {
  const ids: Array<string | null | undefined> = [session.studentId];
  try {
    const [tutor, members] = await Promise.all([
      prisma.tutor.findUnique({ where: { id: session.tutorId }, select: { userId: true } }),
      session.studentId
        ? prisma.familyMember.findMany({
            where: {
              leftAt: null,
              family: { members: { some: { userId: session.studentId, leftAt: null } } },
            },
            select: { userId: true, role: true },
          })
        : Promise.resolve([]),
    ]);
    // `role` is free text and an import writes "Parent": read it as family.ts does.
    const parents = members.filter((member) => PARENT_ROLES.includes(normaliseRole(member.role)));
    ids.push(tutor?.userId, ...parents.map((parent) => parent.userId));
  } catch (error) {
    console.error("[notifications] class audience lookup failed; naming the student only", error);
  }
  return [...new Set(ids)].filter((id): id is string => Boolean(id));
}
