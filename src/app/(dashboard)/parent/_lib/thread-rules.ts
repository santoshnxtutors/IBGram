/**
 * Parent-tutor threads: the parts that are pure, so vitest and the client
 * composer can load them.
 *
 * A thread is one parent, one tutor and one child: `Thread.kind = "family"`
 * with a `parent` and a `tutor` participant and no `Conversation` behind it.
 * Not `tutoring`: that kind mirrors `Conversation` one-to-one, and the thread
 * verifier (`src/lib/threads/verify.ts`) counts a tutoring thread without one
 * as a fault. The child is the subject, not a participant, so the child's own
 * chat with the tutor stays the child's.
 */

export const PARENT_THREAD_KIND = "family";

/** `Thread.contextType` for a conversation between a parent and their child's tutor. */
export const PARENT_TUTOR_CONTEXT = "ParentTutor";

export const PARENT_MESSAGE_MAX = 4000;

export type Side = "parent" | "tutor";

export type ParentThreadKey = { parentId: string; tutorUserId: string; childId: string };

/**
 * The three people behind a message, from the sender's side. Null unless they
 * are three different people: a tutor cannot be their own pupil's parent here.
 */
export function threadKey(side: Side, senderId: string, otherId: string, childId: string): ParentThreadKey | null {
  const key =
    side === "parent"
      ? { parentId: senderId, tutorUserId: otherId, childId }
      : { parentId: otherId, tutorUserId: senderId, childId };
  const ids = [key.parentId, key.tutorUserId, key.childId];
  return ids.every(Boolean) && new Set(ids).size === 3 ? key : null;
}

/** `Thread.contextId`: the child first, so one child's threads share a prefix. */
export function parentThreadContextId(key: ParentThreadKey): string {
  return `${key.childId}:${key.tutorUserId}:${key.parentId}`;
}

export function parseParentThreadContext(contextId: string | null | undefined): ParentThreadKey | null {
  const parts = (contextId ?? "").split(":");
  if (parts.length !== 3 || parts.some((part) => !part)) return null;
  const [childId, tutorUserId, parentId] = parts as [string, string, string];
  return { childId, tutorUserId, parentId };
}

export type LineMessage = { id: string; mine: boolean; body: string; at: string };

/** One conversation, as either side sees it. */
export type ParentLine = {
  threadId: string;
  childId: string;
  childName: string;
  otherId: string;
  otherName: string;
  /** Oldest first. */
  messages: LineMessage[];
  /** The other side wrote last. */
  awaitingYou: boolean;
  /** Null when the viewer may reply; otherwise why not, in words. */
  closedReason: string | null;
};

/** Somebody the viewer may write to who has no thread with them yet. */
export type Startable = { otherId: string; otherName: string; childId: string; childName: string };

/** Who the viewer may write to right now: consent current and the tutor teaches the child. */
export type Pair = { key: ParentThreadKey; otherName: string; childName: string };

export type RawThread = {
  id: string;
  status: string;
  contextId: string | null;
  /** Newest first, as the query reads them. */
  messages: ReadonlyArray<{ id: string; senderId: string; body: string; createdAt: Date }>;
};

export const LAPSED =
  "Messaging is no longer open between you for this child, so you can read what was said but not reply.";
export const CLOSED = "IB Gram closed this conversation, so it takes no new messages.";

/**
 * Lay out the viewer's threads beside the people they may write to.
 *
 * A thread whose pair is still allowed takes replies; one whose consent has
 * lapsed (the student withdrew it, the parent left the household) stays
 * readable — both people wrote it — but closed. An allowed pair with no
 * thread yet is somebody to start a conversation with.
 */
export function arrange(
  viewerId: string,
  side: Side,
  pairs: readonly Pair[],
  threads: readonly RawThread[],
  names: ReadonlyMap<string, string>,
): { lines: ParentLine[]; startable: Startable[] } {
  const other = (key: ParentThreadKey) => (side === "parent" ? key.tutorUserId : key.parentId);
  const allowed = new Map(pairs.map((pair) => [parentThreadContextId(pair.key), pair]));
  const used = new Set<string>();
  const lines: ParentLine[] = [];

  for (const thread of threads) {
    const key = parseParentThreadContext(thread.contextId);
    if (!key || (side === "parent" ? key.parentId : key.tutorUserId) !== viewerId) continue;
    const context = parentThreadContextId(key);
    if (used.has(context)) continue;
    used.add(context);

    const pair = allowed.get(context);
    const otherId = other(key);
    const messages = [...thread.messages].reverse();
    const last = messages.at(-1);
    lines.push({
      threadId: thread.id,
      childId: key.childId,
      childName: pair?.childName ?? names.get(key.childId) ?? (side === "parent" ? "your child" : "a student"),
      otherId,
      otherName: pair?.otherName ?? names.get(otherId) ?? (side === "parent" ? "A tutor" : "A parent"),
      messages: messages.map((message) => ({
        id: message.id,
        mine: message.senderId === viewerId,
        body: message.body,
        at: message.createdAt.toISOString(),
      })),
      awaitingYou: Boolean(last && last.senderId !== viewerId),
      closedReason: !pair ? LAPSED : thread.status === "closed" ? CLOSED : null,
    });
  }

  const startable = pairs
    .filter((pair) => !used.has(parentThreadContextId(pair.key)))
    .map((pair) => ({ otherId: other(pair.key), otherName: pair.otherName, childId: pair.key.childId, childName: pair.childName }));

  const lastAt = (line: ParentLine) => line.messages.at(-1)?.at ?? "";
  lines.sort((a, b) => lastAt(b).localeCompare(lastAt(a)));
  return { lines, startable };
}
