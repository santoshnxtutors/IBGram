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
  /**
   * Only a student pins a doubt.
   *
   * A doubt is "the thing I did not understand", and it becomes the student's
   * homework. A tutor-pinned doubt would be an assignment wearing the
   * student's own words, which is a different thing and belongs in the lesson
   * note where assignments already live.
   */
  if (message.kind === "doubt.pin") return sender.role === "student";
  return true;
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
