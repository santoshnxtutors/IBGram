import "server-only";

import { prisma } from "@/lib/db";

import { isScriptedElement } from "./board";
import { isStudioNotMigrated } from "./provision";

/**
 * Pinned doubts, and the loop from confusion to practice.
 *
 * §5.7.7: *"A doubt pinned in class lands in the student's homework list with
 * the board snapshot attached. The loop from confusion to practice closes
 * inside the product instead of in a WhatsApp message."*
 *
 * ## Why they are gathered rather than written straight through
 *
 * A doubt is pinned mid-lesson, while the thing is still confusing. Writing it
 * into `LessonNote.homework` at that moment would mean the homework field
 * changes under the tutor as they type their write-up, and a student who pins
 * four doubts in a bad week would generate four separate homework entries
 * nobody edited.
 *
 * So the doubts are collected from the event stream and **offered** to the
 * tutor on the lesson-note screen, in the student's own words, with the board
 * at the moment they were pinned. The tutor decides what becomes homework.
 * That is the same shape as `attendance.ts`: a proposal with evidence, never a
 * verdict — because the alternative writes a record on an inference.
 */

export type PinnedDoubt = {
  id: string;
  text: string;
  at: Date;
  /**
   * The board as it was when this was pinned, if there was one.
   *
   * The nearest `board.snapshot` AT OR BEFORE the pin — never a later one. A
   * doubt is about what was on the board when the student got lost; the next
   * snapshot is thirty seconds of the tutor explaining it away, which is the
   * one picture that does not show the confusion.
   */
  boardSnapshotId: string | null;
};

/**
 * Every doubt a student pinned during a class, oldest first.
 *
 * Returns an empty list — never throws — when the Studio tables are not there.
 * This is read from the lesson-note screen, which existed long before the
 * Studio did and must keep working on a database that has not had the Phase 11
 * migration applied.
 *
 * It is the batch reader asked about one class, not a second copy of its query.
 * The copy kept the old read after the batch one was fixed: oldest first, 500 rows
 * shared with the board snapshots, and every snapshot's whole board loaded.
 * Tutor and student each save the board every 30 seconds, so a two-hour lesson
 * spent the cap on snapshots and the doubts pinned near the end never reached
 * the recap or the class record.
 */
export async function doubtsForSession(sessionId: string): Promise<PinnedDoubt[]> {
  return (await doubtsForSessions([sessionId])).get(sessionId) ?? [];
}

/** `payload` is `Json`, so it can be anything. Only a non-empty string counts. */
function textOf(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const text = (payload as { text?: unknown }).text;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

/**
 * The one place the homework line's shape is decided.
 *
 * Both directions of the loop go through it: `homeworkFrom` writes the line,
 * and `doubtsInHomework` recognises it again weeks later. The shape was
 * previously spelled out inline in the writer only, which is why the board
 * snapshot got as far as the tutor's screen and no further — nothing
 * downstream could tell which homework line had been a doubt.
 */
export function doubtLine(doubt: PinnedDoubt): string {
  return `• ${doubt.text}`;
}

/**
 * Turn selected doubts into a homework block the tutor can edit.
 *
 * Kept as plain text rather than a structured list because `LessonNote.homework`
 * is a free-text column that tutors already write prose into, and a format
 * only this function understands would be mangled the first time somebody
 * edited it by hand.
 *
 * Exported separately from the writing so it is testable without a database,
 * and so the tutor sees exactly what will be inserted before it is.
 */
export function homeworkFrom(doubts: readonly PinnedDoubt[]): string {
  if (doubts.length === 0) return "";
  const lines = doubts.map(doubtLine);
  return [
    doubts.length === 1
      ? "From the doubt you pinned in class:"
      : "From the doubts you pinned in class:",
    ...lines,
  ].join("\n");
}

/**
 * Append doubts to a lesson note's homework, without destroying what is there.
 *
 * Appends rather than replaces, and refuses to append the same doubt twice —
 * a tutor who presses the button, keeps typing and presses it again must not
 * end up with the question listed twice in what the family reads.
 */
export function mergeHomework(existing: string | null, addition: string): string {
  const current = (existing ?? "").trim();
  if (!addition.trim()) return current;
  if (!current) return addition;
  // Each doubt is a `• ` line, so containment is an exact-line check rather
  // than a substring one: "• solve for x" must not match "• solve for x and y".
  const have = new Set(current.split("\n").map((line) => line.trim()));
  const missing = addition
    .split("\n")
    .filter((line) => line.startsWith("•"))
    .filter((line) => !have.has(line.trim()));
  if (missing.length === 0) return current;
  return `${current}\n${missing.join("\n")}`;
}

/** A doubt the tutor accepted into homework, and the line it became. */
export type HomeworkDoubt = PinnedDoubt & {
  /**
   * The stored homework line, so a reader can find it without knowing the
   * bullet format. A third copy of `• ${text}` in a renderer is how this
   * link breaks again the next time the wording changes.
   */
  line: string;
};

/**
 * Which stored homework lines came from a pinned doubt — and so which board
 * the student can be shown beside their homework.
 *
 * ## Why this is re-derived rather than recorded at the moment of acceptance
 *
 * Acceptance is already recorded: it is the `• ` line `mergeHomework` put in
 * `LessonNote.homework`, which is the row the family reads. A join table or a
 * second event written beside it would be a duplicate of a fact the column
 * already holds — and it would only hold for notes written after it shipped,
 * leaving every note already in the database with no board behind its
 * homework. Matching the line back to the event stream covers those too.
 *
 * Whole-line equality, the same rule `mergeHomework` dedupes on: "• solve for
 * x" must not match "• solve for x and y". A tutor who rewrote the line gets
 * no snapshot, which is correct — once the words are theirs we no longer know
 * which doubt it came from, and guessing would put the wrong board under a
 * student's homework.
 *
 * Identical texts collapse to one entry, because `mergeHomework` wrote the
 * line once. Listing it twice would show a student the same question twice in
 * the row they revise from.
 */
export function doubtsInHomework(
  homework: string | null,
  doubts: readonly PinnedDoubt[],
): HomeworkDoubt[] {
  const stored = (homework ?? "").trim();
  if (!stored) return [];

  const lines = new Set(stored.split("\n").map((line) => line.trim()));
  const taken = new Set<string>();
  const out: HomeworkDoubt[] = [];

  for (const doubt of doubts) {
    const line = doubtLine(doubt).trim();
    if (!lines.has(line) || taken.has(line)) continue;
    taken.add(line);
    out.push({ ...doubt, line });
  }

  return out;
}

/**
 * The same thing for many classes at once.
 *
 * The lesson-note desk shows a dozen classes, and calling `doubtsForSession`
 * per row is a dozen round trips plus a dozen more for the rooms — the N+1
 * that makes a page feel broken on a laptop over hotel wifi. Two queries,
 * whatever the number of classes.
 */
export async function doubtsForSessions(
  sessionIds: readonly string[],
): Promise<Map<string, PinnedDoubt[]>> {
  const out = new Map<string, PinnedDoubt[]>();
  if (sessionIds.length === 0) return out;

  try {
    const rooms = await prisma.studioRoom.findMany({
      where: { sessionId: { in: [...sessionIds] } },
      select: { id: true, sessionId: true },
    });
    if (rooms.length === 0) return out;

    const sessionByRoom = new Map(rooms.map((room) => [room.id, room.sessionId]));

    /**
     * Two reads, NEWEST first, and snapshots without their payload.
     *
     * This was one read of both kinds, oldest first, capped at 2,000 — and a
     * class writes a board snapshot every 30 seconds, about 120 a lesson. So
     * past roughly sixteen classes the cap was spent on the OLDEST boards and a
     * student silently lost the ones from their latest lessons, which are the
     * ones they open. It also loaded every snapshot's full element list just to
     * learn its id and time.
     *
     * Merged back into time order below, snapshots first, so the stable sort
     * keeps a snapshot ahead of a pin with the same timestamp — the pin then
     * attaches to the board as it was when it was pinned.
     *
     * Each row keeps the kind the DATABASE says it has, and is filtered on it.
     * The query asks for one kind, but a student-visible reader must not trust
     * SQL alone to keep a tutor's whisper off the student's screen: relabelling
     * rows by the kind that was ASKED for would turn a stray whisper into a
     * "doubt" on the student's homework.
     */
    const roomIds = rooms.map((room) => room.id);
    const [pinRows, snapshotRows] = await Promise.all([
      prisma.studioEvent.findMany({
        where: { roomId: { in: roomIds }, kind: "doubt.pin" },
        orderBy: { at: "desc" },
        select: { id: true, roomId: true, kind: true, payload: true, at: true },
        take: 2_000,
      }),
      prisma.studioEvent.findMany({
        where: { roomId: { in: roomIds }, kind: "board.snapshot" },
        orderBy: { at: "desc" },
        select: { id: true, roomId: true, kind: true, at: true },
        take: 2_000,
      }),
    ]);
    const events = [
      ...snapshotRows
        .filter((row) => row.kind === "board.snapshot")
        .map((row) => ({ ...row, payload: null as unknown })),
      ...pinRows.filter((row) => row.kind === "doubt.pin"),
    ].sort((a, b) => a.at.getTime() - b.at.getTime());

    // The "nearest snapshot at or before" rule is per room, so the running
    // pointer has to be per room too — a single variable would attach one
    // class's board to another class's doubt.
    const latestSnapshot = new Map<string, string>();

    for (const event of events) {
      if (event.kind === "board.snapshot") {
        latestSnapshot.set(event.roomId, event.id);
        continue;
      }
      // Only a doubt is a doubt. Not trusted to the query or to the payload's
      // shape: a tutor's whisper carrying a `text` field must still never reach
      // the student's homework.
      if (event.kind !== "doubt.pin") continue;
      const text = textOf(event.payload);
      if (!text) continue;
      const sessionId = sessionByRoom.get(event.roomId);
      if (!sessionId) continue;
      const list = out.get(sessionId) ?? [];
      list.push({
        id: event.id,
        text,
        at: event.at,
        boardSnapshotId: latestSnapshot.get(event.roomId) ?? null,
      });
      out.set(sessionId, list);
    }

    return out;
  } catch (error) {
    if (isStudioNotMigrated(error)) return out;
    throw error;
  }
}

/** One persisted board still, ready for a read-only viewer. */
export type BoardStill = {
  id: string;
  at: Date;
  /** Excalidraw elements exactly as `snapshotBoardAction` persisted them. */
  elements: unknown[];
};

/**
 * The board behind one doubt, for a viewer outside the room.
 *
 * ## Why the session id is a required argument
 *
 * A snapshot id is a cuid that arrives from a page, and a reader scoped by id
 * alone hands any board to anyone who can name one — every lesson of every
 * family, out of a homework row. The class is in the `where`, so the caller
 * has to already know which class the viewer is entitled to, which is a fact
 * their own loader established. There is no unscoped form of this function to
 * reach for by mistake.
 *
 * The `kind` is then checked again in JavaScript, on the row that came back.
 * The query filter is evidence; this is the mechanism — the same discipline
 * the whisper readers in this folder are held to, because a reader that trusts
 * SQL alone leaks the moment a `where` clause is edited.
 */
export async function boardSnapshot(
  snapshotId: string,
  sessionId: string,
): Promise<BoardStill | null> {
  if (!snapshotId || !sessionId) return null;

  try {
    const event = await prisma.studioEvent.findFirst({
      where: { id: snapshotId, kind: "board.snapshot", room: { sessionId } },
      select: { id: true, kind: true, payload: true, at: true },
    });
    if (!event || event.kind !== "board.snapshot") return null;

    const elements = elementsOf(event.payload);
    // No elements is not an empty board: it is a payload this function does
    // not recognise, and an empty canvas would claim the lesson drew nothing.
    return elements ? { id: event.id, at: event.at, elements } : null;
  } catch (error) {
    if (isStudioNotMigrated(error)) return null;
    throw error;
  }
}

/**
 * `payload` is `Json`. Only `{ elements: [...] }` counts.
 *
 * Scripted elements are dropped here, at the one reader of stored boards:
 * `snapshotBoardAction` stores whatever a client sends.
 */
function elementsOf(payload: unknown): unknown[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const elements = (payload as { elements?: unknown }).elements;
  return Array.isArray(elements) ? elements.filter((element) => !isScriptedElement(element)) : null;
}
