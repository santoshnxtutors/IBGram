import "server-only";

import { prisma } from "@/lib/db";
import { dispatchEvent } from "@/lib/notifications/event";

const HOUR = 60 * 60 * 1000;

/**
 * Dispatch `message.unanswered_24h` and `message.unanswered_48h` for
 * conversations where the last message is from the student and the tutor
 * has not replied within the threshold.
 *
 * Each conversation is dispatched at most once per threshold: the
 * Notification dedup in dispatchEvent (kind + subjectType + subjectId)
 * prevents repeats.
 */
export async function sweepUnansweredMessages(
  now: Date,
): Promise<{ dispatched24: number; dispatched48: number }> {
  const cutoff24 = new Date(now.getTime() - 24 * HOUR);
  const cutoff48 = new Date(now.getTime() - 48 * HOUR);

  const stale = await prisma.conversation.findMany({
    where: {
      status: "active",
      lastMessageAt: { lt: cutoff24 },
    },
    select: {
      id: true,
      studentId: true,
      tutorId: true,
      messages: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { senderId: true, createdAt: true },
      },
    },
    take: 200,
  });

  let dispatched24 = 0;
  let dispatched48 = 0;

  for (const convo of stale) {
    const last = convo.messages[0];
    if (!last) continue;
    // Only escalate when the student is waiting for the tutor.
    if (last.senderId !== convo.studentId) continue;

    const age = now.getTime() - last.createdAt.getTime();
    const userIds = [convo.studentId, convo.tutorId];

    if (age >= 48 * HOUR) {
      await dispatchEvent({
        type: "message.unanswered_48h",
        subjectType: "Conversation",
        subjectId: `${convo.id}@48h`,
        payload: { userIds },
      });
      dispatched48++;
    } else if (age >= 24 * HOUR) {
      await dispatchEvent({
        type: "message.unanswered_24h",
        subjectType: "Conversation",
        subjectId: `${convo.id}@24h`,
        payload: { userIds },
      });
      dispatched24++;
    }
  }

  return { dispatched24, dispatched48 };
}
