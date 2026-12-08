import type { ThreadMessage as PaneMessage } from "@/components/threads/types";
import {
  CAP_SEND,
  SEND_REFUSAL_MESSAGES,
  sendRefusal,
  type ParticipantLike,
  type ThreadLike,
  type Viewer,
} from "@/lib/threads/types";

import type { ThreadMessage as AdminMessage } from "../_lib/threads";

type StaffViewer = Extract<Viewer, { kind: "staff" }>;

const ATTACHMENT_WORD: Record<string, string> = { image: "Photo", file: "File", audio: "Voice note" };

/**
 * One admin transcript row as the shared thread UI draws it.
 *
 * Attachments and class cards become words. `/api/media` serves a chat file
 * only to the people in the thread, so a picture here would be a broken image
 * and a file link a 403, and a class card's details are not loaded at all.
 */
export function toPaneMessage(m: AdminMessage, viewerUserId: string): PaneMessage {
  const word = ATTACHMENT_WORD[m.kind];
  const note =
    m.kind === "meet"
      ? "[Class card]"
      : word
        ? `[${word}: ${m.attachmentName ?? "attachment"}. The file opens only for the people in this conversation.]`
        : null;
  return {
    id: m.id,
    senderId: m.senderId,
    body: m.deletedAt ? "" : [m.body, note].filter(Boolean).join("\n"),
    kind: m.kind === "system" ? "system" : "text",
    attachmentUrl: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    meta: null,
    createdAt: m.createdAt.toISOString(),
    readAt: null,
    deletedAt: m.deletedAt ? m.deletedAt.toISOString() : null,
    replyTo: null,
    mine: m.senderId === viewerUserId,
  };
}

/** Visibly and currently in the thread, as somebody who may speak. */
export function isSeated(participants: readonly ParticipantLike[], userId: string): boolean {
  const mine = participants.find((p) => p.userId === userId);
  return Boolean(mine && !mine.leftAt && !mine.invisible && mine.role !== "observer");
}

/**
 * Why this staff member may not reply in this thread from the inbox, or null
 * when they may.
 *
 * One function for the action that enforces it and the page that explains it,
 * so the composer is never offered where the send would be refused.
 *
 *   - A broadcast is one-way; it has its own page.
 *   - A support thread is addressed to operations, so the reply seats the
 *     sender. Their own row (an observer's, a leaver's) is judged as somebody
 *     stepping in, not as somebody hiding.
 *   - A tutoring thread belongs to a tutor and a family: operations joins it
 *     first, with the visible system line, and only then speaks.
 *   - A team thread belongs to the staff in it.
 */
export function staffReplyRefusal(
  thread: ThreadLike,
  participants: readonly ParticipantLike[],
  viewer: StaffViewer,
): string | null {
  if (!viewer.capabilities.has(CAP_SEND)) return "Your access lets you read conversations, not reply in them.";
  if (thread.kind === "broadcast") return "An announcement is one-way. Send a new broadcast instead of replying to it.";

  const support = thread.kind === "support";
  const refusal = sendRefusal(
    thread,
    support ? participants.filter((p) => p.userId !== viewer.userId) : participants,
    viewer,
  );
  if (refusal) return SEND_REFUSAL_MESSAGES[refusal];
  if (support || isSeated(participants, viewer.userId)) return null;

  if (thread.kind === "tutoring") {
    return "Join this conversation before replying. Both people in it are told when operations joins.";
  }
  // Any other kind (a parent's chat with a tutor, say) belongs to its own people too.
  return thread.kind === "team"
    ? "Only the people in a team conversation can post in it."
    : "Only the people in this conversation can post in it.";
}
