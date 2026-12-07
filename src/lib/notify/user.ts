import "server-only";

import { prisma } from "@/lib/db";

import type { NotificationDraft } from "./notification";
import type { RaiseResult } from "./index";

/**
 * The account-side twin of `raiseNotification`: one in-app notice per USER
 * (tutor, student, parent) rather than per staff member.
 *
 * Same two rules: nothing here throws, so a notice can never fail the write
 * that caused it; and the natural key (kind, subjectType, subjectId) makes a
 * repeat call a no-op per recipient. In-app only — it sends no email.
 */
export async function notifyUsers(draft: NotificationDraft, userIds: readonly (string | null | undefined)[]): Promise<RaiseResult> {
  const to = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (to.length === 0) return { created: 0, duplicates: 0, error: `No recipient for ${draft.kind}.` };

  try {
    const existing = await prisma.notification.findMany({
      where: { userId: { in: to }, kind: draft.kind, subjectType: draft.subjectType, subjectId: draft.subjectId },
      select: { userId: true },
    });
    const seen = new Set(existing.map((row) => row.userId));
    const fresh = to.filter((id) => !seen.has(id));
    if (fresh.length === 0) return { created: 0, duplicates: to.length, error: null };

    const written = await prisma.notification.createMany({
      data: fresh.map((userId) => ({
        userId,
        kind: draft.kind,
        title: draft.title,
        body: draft.body,
        href: draft.href,
        priority: draft.priority,
        subjectType: draft.subjectType,
        subjectId: draft.subjectId,
      })),
    });
    return { created: written.count, duplicates: to.length - fresh.length, error: null };
  } catch (caught) {
    return { created: 0, duplicates: 0, error: caught instanceof Error ? caught.message : "Could not raise the notification." };
  }
}
