/**
 * Whisper — the tutor's private line to operations, from inside the class.
 *
 * §T6: *"a private, logged channel to ops without leaving the class. The tutor
 * can ask for help mid-lesson without the family seeing it."* A tutor whose
 * student has the wrong paper, or whose parent has just said something that
 * needs a human, currently leaves the room to send a WhatsApp message. The
 * lesson stops while they do it.
 *
 * ## The one rule, and why it is a transport decision rather than a UI one
 *
 * **A whisper never crosses the LiveKit data channel.** Not "the student's
 * client does not render it" — every browser in the room receives every data
 * packet, because an SFU broadcasts. "We filter it on the way in" is a filter
 * on bytes that have already arrived on the student's machine, where a devtools
 * console reads them. So the privacy here is not a predicate anywhere in a
 * React tree; it is the absence of a send path.
 *
 * Three things make that structural rather than careful:
 *
 *   1. **This module cannot send.** It has no LiveKit import, no `Room`, no
 *      `publishData`. Nothing it exports returns a wire payload.
 *      `whisper.test.ts` reads this file's own source and fails if either word
 *      appears in it.
 *   2. **The wire format cannot express a whisper.** `channel.ts` owns the
 *      room's data channel and its `MESSAGE_KINDS` is a closed tuple;
 *      `parseMessage` returns null for every kind outside it, and
 *      `encodeMessage` takes a union with no whisper member. A forged packet
 *      with `kind: "whisper"` is dropped by every receiver in the room,
 *      including a malicious one that wrote it itself.
 *   3. **The body is not in the field student-visible readers read.** A
 *      whisper's text lives under `payload.body`. Every reader of the event
 *      stream that a student can see — `doubts.ts` — reads `payload.text`. So
 *      even a reader that lost its `kind` filter entirely would find nothing
 *      to show, which is the one failure mode an allow-list cannot survive on
 *      its own.
 *
 * The only transport is a server action, which writes a `StudioEvent` row.
 * That is slower than the data channel by a round trip, and the round trip is
 * the point: the server is the only participant that can be told something the
 * others are not.
 *
 * ## Logged, because a private channel that is not auditable is a backchannel
 *
 * A whisper persists as `StudioEvent` kind `whisper` — append-only and
 * timestamped like the rest of the stream (§5.7.8 chose not to record, and
 * made this stream the substitute evidence). Nothing in this feature updates
 * or deletes one. A staff member *reading* the channel also writes an
 * `AccessLog` row, the same obligation an invisible observer carries in
 * `join.ts`: invisible to the room, never invisible to the audit.
 *
 * Pure: no Prisma, no React, no network. Which is why a client component can
 * import it, and why the rules below are testable without a database.
 */

import { MESSAGE_KINDS } from "./channel";

/** The `StudioEvent.kind` a whisper persists as. */
export const WHISPER_KIND = "whisper";

/**
 * The payload key the body lives under — deliberately NOT `text`.
 *
 * `text` is what `doubts.ts` reads out of the event stream, and the stream is
 * one table. If a whisper's body sat in `text`, then a reader that ever lost
 * its `kind` filter — a refactor, a widened `in` list, a raw query — would
 * print a tutor's private message into the student's homework. Under `body` it
 * reads as an event with no text and is skipped. Exported so the test can
 * assert the two keys have not drifted back together.
 */
export const WHISPER_BODY_KEY = "body";

/**
 * The longest a whisper may be. Matches `MAX_CHAT_LENGTH`.
 *
 * This reaches a database column from a public endpoint, so it is a ceiling,
 * not a hint: a tutor asking for help mid-lesson writes a sentence, and
 * anything longer is a paste or an attack.
 */
export const MAX_WHISPER_LENGTH = 1_000;

/** A ceiling on a read, for the same reason. An hour of class is a handful. */
export const WHISPER_PAGE_LIMIT = 200;

/**
 * Who is on the operations side of this channel.
 *
 * The tutor, who asks, and staff, who answer. **Not the student and not the
 * parent** — the whole feature is "without the family seeing it", so a family
 * member who could read it would be the feature failing rather than a
 * permission being tight.
 *
 * A `parent` role is listed nowhere on purpose: a parent sitting in on a
 * lesson is the exact person this channel exists to be invisible to.
 */
export const WHISPER_ROLES = ["tutor", "staff"] as const;
export type WhisperRole = (typeof WHISPER_ROLES)[number];

export type WhisperLine = {
  id: string;
  body: string;
  at: Date;
  /** The sender's role as recorded at the time, never as claimed by a caller. */
  from: WhisperRole | "unknown";
};

/**
 * May this role write to, and read back, the private channel?
 *
 * One predicate for both directions on purpose. A role that may read but not
 * write is a role watching a conversation it cannot take part in, and a role
 * that may write but not read cannot see the answer it asked for — neither is
 * a channel. The caller reads the role from a `StudioParticipant` row, never
 * from an argument.
 *
 * An **invisible** staff observer may whisper, which is the one place the
 * Studio's "an observer publishes nothing" rule does not apply — and it is not
 * an exception to it. That rule exists so an observer cannot appear in a
 * lesson they are watching unseen; a whisper never reaches the room at all, so
 * answering one is not an appearance. An ops member who could not reply would
 * make this a channel with nobody on the far end.
 */
/**
 * `unknown`, not `string | null | undefined`.
 *
 * Every real caller is at a trust boundary — a role read out of a `Json`
 * payload column, or off a server action's arguments — where the value is
 * genuinely unknown. A narrower parameter forces each of those to cast first,
 * and a cast at a trust boundary is the assertion this guard exists to replace.
 * The `typeof` check below already does the narrowing honestly.
 */
export function mayWhisper(role: unknown): role is WhisperRole {
  return typeof role === "string" && (WHISPER_ROLES as readonly string[]).includes(role);
}

/**
 * Validate and normalise an incoming body.
 *
 * Returns null for anything that is not usable text, so the caller's refusal
 * is a single `if`. Trimmed and capped before it reaches a column — this
 * arrives from a public endpoint and `typeof text === "string"` is the only
 * thing known about it.
 */
export function normaliseWhisper(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const body = raw.trim();
  if (!body) return null;
  return body.slice(0, MAX_WHISPER_LENGTH);
}

/**
 * The `StudioEvent.payload` for a whisper.
 *
 * The sender's role is stamped in at write time rather than resolved at read
 * time: a tutor whose row is later changed, or a staff member who leaves, must
 * not rewrite who said what in the record that settles a dispute.
 */
export function whisperPayload(body: string, from: string): { body: string; from: string } {
  return { body, from };
}

/**
 * Read one stored row back, or null if it is not a whisper we can render.
 *
 * `payload` is a `Json` column, so it can be anything — including rows written
 * by an older shape of this feature. A row that does not parse is skipped
 * rather than thrown on: one malformed record must not blank the panel a tutor
 * is mid-conversation in.
 */
export function whisperLineFrom(event: {
  id: string;
  kind: string;
  payload: unknown;
  at: Date;
}): WhisperLine | null {
  if (!isWhisperKind(event.kind)) return null;
  const payload = event.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const body = record[WHISPER_BODY_KEY];
  if (typeof body !== "string" || !body.trim()) return null;
  const from = record.from;
  return {
    id: event.id,
    body: body.slice(0, MAX_WHISPER_LENGTH),
    at: event.at,
    from: mayWhisper(from) ? from : "unknown",
  };
}

export function isWhisperKind(kind: string): boolean {
  return kind === WHISPER_KIND;
}

/**
 * What became of a whisper, for the sentence the panel says after Send.
 *
 *   - `in-room`: somebody from the team is in the class and can read it now;
 *   - `queued`: nobody was, so it is a help request in the operations queue;
 *   - `sent`: kept, with nothing further to say (the team's own reply);
 *   - `not-sent`: nothing was written.
 */
export type WhisperOutcome = "in-room" | "queued" | "sent" | "not-sent";

/**
 * The tutor's whispers nobody from the team has read yet, per room.
 *
 * Read means a staff read of the channel (its `AccessLog` row) or a staff
 * reply, whichever is later: either way somebody from the team has seen
 * everything sent before it. Only tutor lines count — the team's own replies
 * are not waiting for the team.
 */
export function unreadWhisperCounts(
  whispers: ReadonlyArray<{ roomId: string; at: Date; from: string }>,
  reads: ReadonlyArray<{ roomId: string; at: Date }>,
): Map<string, number> {
  const lastRead = new Map<string, number>();
  const saw = (roomId: string, at: Date) =>
    lastRead.set(roomId, Math.max(lastRead.get(roomId) ?? 0, at.getTime()));
  for (const read of reads) saw(read.roomId, read.at);
  for (const line of whispers) if (line.from === "staff") saw(line.roomId, line.at);

  const counts = new Map<string, number>();
  for (const line of whispers) {
    if (line.from !== "tutor" || line.at.getTime() <= (lastRead.get(line.roomId) ?? 0)) continue;
    counts.set(line.roomId, (counts.get(line.roomId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Is this event kind one a student may be shown?
 *
 * Delegated to `channel.ts`'s own closed list rather than restated here, so
 * the answer cannot drift: the kinds a student sees are exactly the kinds the
 * room's data channel carries, and `whisper` is not one of them because it
 * never travels on that channel.
 */
export function isStudentVisibleKind(kind: string): boolean {
  return (MESSAGE_KINDS as readonly string[]).includes(kind);
}

/**
 * Strip whispers out of any event list on its way to a student-visible surface.
 *
 * The readers that exist today filter by `kind` in their SQL `where`, which is
 * cheaper and happens before the rows leave the database. This is for the
 * reader that does not: a recap, a transcript export, an admin timeline
 * rendered to a parent. One call, and the leak is impossible in that reader
 * regardless of what its query asked for.
 */
export function withoutWhispers<T extends { kind: string }>(events: readonly T[]): T[] {
  return events.filter((event) => !isWhisperKind(event.kind));
}
