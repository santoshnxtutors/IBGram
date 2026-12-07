import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";

import { phase14Ready } from "./phase14";

/**
 * When the signed-in tutor's account is due to be erased, or null.
 *
 * `migrated: false` before phase 14 — the settings panel then says the window
 * is not switched on rather than offering a button that cannot work. Never
 * throws: the banner sits on every tutor page and must not take one down.
 */
export async function loadDeletionState(): Promise<{ migrated: boolean; scheduledFor: Date | null }> {
  const user = await getServerUser().catch(() => null);
  if (!user || user.accountType !== "tutor") return { migrated: true, scheduledFor: null };
  if (!(await phase14Ready())) return { migrated: false, scheduledFor: null };
  try {
    const row = await prisma.user.findUnique({ where: { id: user.id }, select: { deletionScheduledFor: true } });
    return { migrated: true, scheduledFor: row?.deletionScheduledFor ?? null };
  } catch {
    return { migrated: false, scheduledFor: null };
  }
}
