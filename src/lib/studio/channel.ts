/**
 * What travels over the room's data channel, and what is kept afterwards.
 *
 * §5.7.8 made a decision — **no recording** — and was explicit that it is a
 * real trade, not a free saving. It removes dispute evidence, catch-up for an
 * absent student, and any after-the-fact view of teaching quality. The stated
 * mitigation is this: *"plane 5 is the deliberate substitute. Joins, leaves,
 * durations, board snapshots at intervals, the chat transcript, hand raises,
 * poll results and every moderation action — append-only and timestamped."*
 *
 * So the messages below are not chat features bolted onto a video call. They
 * are the evidence that answers "the tutor never showed" and "the student was
 * abusive" when there is no video to look at, and they cost kilobytes per
 * class instead of gigabytes.
 *
 * ## Chat words do not travel here
 *
 * The in-class chat is a Phase 7 thread of kind `classroom` (§5.7.6), stored
 * in `Message` like every other conversation and drawn by the same
 * `ThreadView` — which is where its attachments, replies, unsend and read
 * receipts come from. All the wire carries for chat is a `chat` PING with no
 * text: "the class thread changed, read it again". The receiver then fetches
 * rows the server wrote, under the sender the server knows, so a forged packet
 * can make a browser re-read the thread and can put no words in anybody's
 * mouth.
 *
 * ## Pure on purpose
 *
 * No LiveKit import, no React, no Prisma. The wire format and the rules about
 * it are testable on their own, which matters because this is the layer where
 * a forged or malformed packet arrives from another browser.
 */

export const CHANNEL_TOPIC = "studio";

/**
 * Every kind that may cross the wire.
 *
 * Hands and doubts persist as the `StudioEvent.kind` of the same name. A chat
 * line persists through `classroom-chat.ts`, which writes the `chat` event in
 * the same transaction as the message.
 */
export const MESSAGE_KINDS = ["chat", "hand.raise", "hand.lower", "doubt.pin"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export type ChannelMessage =
  /** The class thread changed — a line was sent, unsent or read. Re-read it. */
  | { kind: "chat"; id: string; at: number }
  | { kind: "hand.raise"; id: string; at: number }
  | { kind: "hand.lower"; id: string; at: number }
  /** A question the student could not resolve, pinned to become homework. */
  | { kind: "doubt.pin"; id: string; at: number; text: string };

/**
 * The longest a pinned doubt may be — the only text left on the wire.
 *
 * Short enough that a pasted essay cannot fragment the reliable data channel
 * that the lesson's own signalling shares, long enough for a real question.
 */
export const MAX_DOUBT_LENGTH = 1_000;

/**
 * Validate and normalise an incoming packet.
 *
 * Returns null for anything that is not a well-formed message. **Everything**
 * about the sender is ignored even if present: `identity` comes from LiveKit's
 * own participant record at the receiving end, never from inside the payload,
 * because a field in the body is a claim and the SFU's identity is a fact.
 * Without that rule, one student could post a line as their tutor.
 */
export function parseMessage(raw: unknown): ChannelMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;

  const kind = candidate.kind;
  if (typeof kind !== "string" || !(MESSAGE_KINDS as readonly string[]).includes(kind)) return null;

  const id = typeof candidate.id === "string" ? candidate.id.slice(0, 64) : null;
  if (!id) return null;

  /**
   * The timestamp is the RECEIVER's clock, not the sender's.
   *
   * A sender's clock can be wrong by hours or deliberately set, and a
   * transcript ordered by it reads as nonsense — or, worse, as a tutor
   * answering before the question was asked. Sender time is discarded.
   */
  const at = Date.now();

  // A `chat` ping that arrives carrying text is a client trying to be the
  // transcript. The text is dropped: the thread row is the only copy anybody
  // renders.
  if (kind === "chat" || kind === "hand.raise" || kind === "hand.lower") return { kind, id, at };

  const text = typeof candidate.text === "string" ? candidate.text.trim() : "";
  if (!text) return null;

  return { kind: "doubt.pin", id, at, text: text.slice(0, MAX_DOUBT_LENGTH) };
}

/**
 * A message on its way out, before the receiver stamps it.
 *
 * Written out rather than `Omit<ChannelMessage, "at">`, because `Omit` over a
 * union does not distribute: it collapses the four members into one object
 * type carrying only the keys they all share, so `text` disappears and the
 * sender cannot type a doubt.
 */
export type OutgoingMessage =
  | { kind: "chat"; id: string }
  | { kind: "hand.raise"; id: string }
  | { kind: "hand.lower"; id: string }
  | { kind: "doubt.pin"; id: string; text: string };

/** Serialise for the wire. Sender time is deliberately omitted — see above. */
export function encodeMessage(message: OutgoingMessage): string {
  return JSON.stringify(message);
}

/**
 * Who is allowed to send what.
 *
 * An invisible observer may send **nothing**. Their token already forbids
 * publishing data, so the SFU drops it — this is the second check, at the
 * place a UI bug would otherwise bypass. A publishing observer would appear in
 * a lesson they are supposed to be watching unseen, and a chat line is just as
 * much of an appearance as a camera.
 */
export function maySend(
  message: Pick<ChannelMessage, "kind">,
  sender: { canPublish: boolean; role: string },
): boolean {
  if (!sender.canPublish) return false;
  if (message.kind === "doubt.pin") return mayPinDoubt(sender.role);
  return true;
}

/**
 * Who may pin a doubt: the student, or the tutor on the student's behalf.
 *
 * A doubt is "the thing I did not understand", and it becomes the student's
 * homework. A student who says it out loud rather than typing it should not
 * lose it, so the tutor may pin what they heard; the stored row carries the
 * pinner's role, so the record never passes the tutor's words off as the
 * student's. A parent or an observer pins nothing.
 */
export function mayPinDoubt(role: string): boolean {
  return role === "student" || role === "tutor";
}

/* ------------------------------------------------- a student's two signals */

/**
 * "Got it" travels on a topic of its own.
 *
 * Every kind above is kept, and `MESSAGE_KINDS` doubles as the list of what a
 * student may be shown of the record (`isStudentVisibleKind`). "Got it" is not
 * kept: it floats on the tutor's screen for a few seconds and is gone. Its
 * sibling, "I'm lost", is the opposite — a doubt, pinned with the board and
 * offered as homework — so it travels as an ordinary `doubt.pin`, addressed
 * to the tutor's seats alone (`SidePanel`).
 */
export const SIGNAL_TOPIC = "signal";

/**
 * What "I'm lost" pins. It is the student telling their tutor, so only the
 * tutor's seats and the student who said it are shown it: live, and when the
 * record is read back after a reload (`classroomSignalsAction`).
 */
export const LOST_TEXT = "I'm lost here";

/** The whole of a "Got it" frame. Who said it is the SFU's record of the sender. */
export const GOT_IT = JSON.stringify({ kind: "got-it" });

/** One "Got it" per student this often, at both ends, so a drummed button cannot fill the tutor's screen. */
export const GOT_IT_EVERY_MS = 3_000;

export function isGotIt(raw: unknown): boolean {
  return typeof raw === "object" && raw !== null && (raw as { kind?: unknown }).kind === "got-it";
}

/**
 * Did a student send this packet?
 *
 * The role signed into the sender's token, read the way `fromTutor` reads it,
 * never from the body. A parent sitting in is watching their child's lesson,
 * not taking it: their "Got it" is not the class's, and their vote is not an
 * answer.
 */
export function fromStudent(sender?: { attributes?: Readonly<Record<string, string>> } | null): boolean {
  return sender?.attributes?.role === "student";
}

export type HandState = ReadonlyMap<string, number>;

/**
 * Who currently has a hand up, and since when.
 *
 * Kept as a fold over the message stream rather than as a flag per person, so
 * a reconnecting client rebuilds the true state from the transcript instead of
 * inheriting whatever its last render happened to show.
 */
export function applyHand(
  hands: HandState,
  identity: string,
  message: Pick<ChannelMessage, "kind" | "at">,
): HandState {
  const next = new Map(hands);
  if (message.kind === "hand.raise") {
    // Keep the ORIGINAL raise time. Re-raising must not send somebody to the
    // back of a queue ordered by how long they have been waiting.
    if (!next.has(identity)) next.set(identity, message.at);
  } else if (message.kind === "hand.lower") {
    next.delete(identity);
  }
  return next;
}

/** Longest-waiting first — the only fair order for a queue of raised hands. */
export function handQueue(hands: HandState): string[] {
  return [...hands.entries()].sort((a, b) => a[1] - b[1]).map(([identity]) => identity);
}

/* ------------------------------------------------------- after a reload */

/**
 * One kept hand or doubt, as `classroomSignalsAction` reads it back.
 *
 * `actorUserId` is also the room identity (the token's identity is the user
 * id). `target` is whose hand a tutor took down; `clientId` is the id the
 * doubt travelled under, so the copy a live packet drew is not drawn twice.
 */
export type SignalRow = {
  id: string;
  kind: string;
  actorUserId: string | null;
  at: number;
  text?: string;
  target?: string;
  clientId?: string;
  role?: string;
};

export type KeptDoubt = { id: string; text: string; identity: string; at: number; role: string | null };

/**
 * The room's hands and doubts, rebuilt from its record.
 *
 * They lived only in each browser, so a reload emptied them while the row
 * was in `StudioEvent` all along. Folded in time order through `applyHand`,
 * the same rule the live packets go through, so both arrive at one queue.
 */
export function foldSignals(rows: readonly SignalRow[]): { hands: HandState; doubts: KeptDoubt[] } {
  let hands: HandState = new Map();
  const doubts: KeptDoubt[] = [];
  for (const row of [...rows].sort((a, b) => a.at - b.at)) {
    if (!row.actorUserId) continue;
    if (row.kind === "hand.raise" || row.kind === "hand.lower") {
      hands = applyHand(hands, row.actorUserId, { kind: row.kind, at: row.at });
    } else if (row.kind === "hand.clear" && row.target) {
      hands = applyHand(hands, row.target, { kind: "hand.lower", at: row.at });
    } else if (row.kind === "doubt.pin" && row.text) {
      doubts.push({
        id: row.clientId ?? row.id,
        text: row.text,
        identity: row.actorUserId,
        at: row.at,
        role: row.role ?? null,
      });
    }
  }
  return { hands, doubts };
}

/**
 * The record's hands with what arrived live since it was read laid back on
 * top, in order. A hand raised or lowered while the read was in flight is
 * then neither lost nor resurrected.
 */
export function replayHands(
  kept: HandState,
  live: ReadonlyArray<{ identity: string; kind: "hand.raise" | "hand.lower"; at: number }>,
): HandState {
  return live.reduce<HandState>((hands, event) => applyHand(hands, event.identity, event), kept);
}
