import "server-only";

import { columnReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";

export type AccountExtras = {
  /** False before phase14 is applied: the controls then explain instead of failing. */
  migrated: boolean;
  deletionScheduledFor: Date | null;
  preferredLanguage: string;
};

const NONE: AccountExtras = { migrated: false, deletionScheduledFor: null, preferredLanguage: "en" };

/**
 * The signed-in account's phase14 settings: a pending deletion and the chosen
 * language. Asks whether the columns exist first, because a `select` naming a
 * missing column is a P2022 — and this runs in the layout of every student
 * page, so it must never throw.
 */
export async function loadAccountExtras(userId: string): Promise<AccountExtras> {
  if (!userId) return NONE;
  if (!(await columnReady("User", "deletionScheduledFor")) || !(await columnReady("User", "preferredLanguage"))) {
    return NONE;
  }
  try {
    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { deletionScheduledFor: true, preferredLanguage: true },
    });
    return {
      migrated: true,
      deletionScheduledFor: row?.deletionScheduledFor ?? null,
      preferredLanguage: row?.preferredLanguage ?? "en",
    };
  } catch {
    return NONE;
  }
}

/** "8 January 2027", the one format every deletion surface prints. */
export function deletionDateLabel(at: Date): string {
  return at.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
}

/** Whole days left, rounded up and never below one while the account exists. */
export function deletionDaysLeft(at: Date, now: Date): number {
  return Math.max(1, Math.ceil((at.getTime() - now.getTime()) / 86_400_000));
}

/** The banner's two facts, or null when no deletion is pending. Reads the clock here, not in a component. */
export async function deletionBanner(userId: string): Promise<{ onLabel: string; daysLeft: number } | null> {
  const { deletionScheduledFor: due } = await loadAccountExtras(userId);
  return due ? { onLabel: deletionDateLabel(due), daysLeft: deletionDaysLeft(due, new Date()) } : null;
}
