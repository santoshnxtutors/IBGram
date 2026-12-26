import "server-only";

import { prisma } from "@/lib/db";
import { notifyUsers } from "@/lib/notify/user";

import { openSuite } from "./suite";

/**
 * "Remind me later", run by the tick: when things on a student's list are due, one in-app notice per
 * course per day ("3 things to review"), never one per question, and never an email. Rows are claimed
 * before the notice is written, so overlapping ticks do not send twice. Somebody whose access has
 * ended is not reminded of a course they cannot open.
 */

export const REVIEW_NOTICE = "resources.review.due";
const BATCH = 500;

export async function sweepReviewReminders(now: Date = new Date()): Promise<{ due: number; notices: number }> {
  const rows = await prisma.resSaved.findMany({
    where: { remindAt: { lte: now }, remindedAt: null, doneAt: null },
    orderBy: { remindAt: "asc" },
    take: BATCH,
    select: { id: true, userId: true, productId: true, slug: true },
  });
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.userId}:${row.productId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  let notices = 0;
  for (const group of groups.values()) {
    const { userId, productId, slug } = group[group.length - 1];
    const claimed = await prisma.resSaved.updateMany({ where: { id: { in: group.map((r) => r.id) }, remindedAt: null }, data: { remindedAt: now } });
    if (claimed.count === 0) continue;
    const open = await openSuite(userId, slug).catch(() => null);
    if (!open || open.years.length === 0) continue;
    const n = claimed.count;
    const sent = await notifyUsers(
      {
        kind: REVIEW_NOTICE,
        title: n === 1 ? "Something you saved is ready to review" : `${n} things you saved are ready to review`,
        body: open.product.title,
        href: `/student/resources/${slug}/?tab=list`,
        priority: "normal",
        subjectType: "ResSaved",
        // One a day per course: later items the same day wait on the list, which shows them anyway.
        subjectId: `${productId}@${now.toISOString().slice(0, 10)}`,
      },
      [userId],
    );
    notices += sent.created;
  }
  return { due: rows.length, notices };
}
