import "server-only";

import { prisma } from "@/lib/db";

/**
 * A tutor's whisper, when nobody from the team is in the room to read it.
 *
 * A whisper is only a row: before this, a tutor asking for help mid-lesson
 * with nobody watching was writing to a table nobody looked at, while the
 * panel told them it had been "sent to the team". Now it raises a `problem`
 * work item on the class, which is where the operations queue looks.
 *
 * One open item per class: a second whisper before somebody picks the first
 * up adds nothing here — the Studio wall's unread count says how many are
 * waiting. The whisper's words are not copied into the item; they stay in
 * the channel, where a staff read is access-logged.
 */

/** Every whisper help request starts with this, which is also how a second whisper finds the first. */
export const WHISPER_ALERT_TITLE = "Tutor asked for help in class";

export async function routeWhisper(roomId: string, now = new Date()): Promise<"in-room" | "queued" | "sent"> {
  // In the room: joined, not left, not removed — and VISIBLE. An invisible
  // observer reads whispers live too, but counting them here would let the
  // tutor learn they are being watched from the answer to any whisper. With
  // only an invisible observer present the tutor gets exactly the answer an
  // empty room gives, and the queued item costs nothing.
  const watching = await prisma.studioParticipant.count({
    where: { roomId, role: "staff", invisible: false, removed: false, joinedAt: { not: null }, leftAt: null },
  });
  if (watching > 0) return "in-room";

  const room = await prisma.studioRoom.findUnique({
    where: { id: roomId },
    select: { sessionId: true, session: { select: { subject: true } } },
  });
  // The seat says the room exists; if it somehow does not, nothing is claimed.
  if (!room) return "sent";

  const open = await prisma.workItem.findFirst({
    where: {
      type: "problem",
      subjectType: "TeachingSession",
      subjectId: room.sessionId,
      status: "open",
      title: { startsWith: WHISPER_ALERT_TITLE },
    },
    select: { id: true },
  });
  if (open) return "queued";

  await prisma.workItem.create({
    data: {
      type: "problem",
      title: `${WHISPER_ALERT_TITLE} — ${room.session.subject}`.slice(0, 200),
      notes:
        `The tutor sent a private whisper from the classroom at ${now.toISOString()} (UTC) and nobody from the team was in the room. ` +
        "Open Teaching › Studio, use Watch invisibly on this class, and answer in the private channel. Reading it there is logged.",
      subjectType: "TeachingSession",
      subjectId: room.sessionId,
      priority: 1,
      status: "open",
    },
  });
  return "queued";
}
