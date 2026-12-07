import "server-only";

import { LOW_BALANCE_SESSIONS } from "@/lib/packages/balance";
import { sessionsRemaining } from "@/lib/sessions/attendance";
import { fireEvent } from "./run";
import type { SubjectType } from "./types";

/**
 * Raise an automation event AFTER the write that caused it has committed.
 *
 * Never throws and never awaited by the caller's transaction: a broken rule
 * must not fail a payment, an attendance mark or a lead. The kill switch,
 * dry-run and ceilings are enforced inside `runRule`.
 */
export async function emitEvent(
  event: string,
  subjectType: SubjectType,
  subjectId: string,
  subject: Record<string, unknown>,
): Promise<void> {
  try {
    await fireEvent(event, subjectType, subjectId, subject);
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

/** `package.low_balance`, once per package: only when this write crossed the line. */
export async function emitLowBalance(
  pkg: { id: string; sessionsTotal: number; status?: string } & Record<string, unknown>,
  usedBefore: number,
  usedAfter: number,
): Promise<void> {
  if (!crossedLowBalance(pkg.sessionsTotal, usedBefore, usedAfter)) return;
  await emitEvent("package.low_balance", "TuitionPackage", pkg.id, {
    ...pkg,
    sessionsUsed: usedAfter,
    sessionsRemaining: sessionsRemaining({ sessionsTotal: pkg.sessionsTotal, sessionsUsed: usedAfter }),
  });
}
