"use server";

import { z } from "zod";

import { prisma } from "@/lib/db";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { participantOf } from "@/lib/studio/seat";
import {
  MAX_PARAGRAPHS,
  type Checklist,
  type Paragraph,
  criterionSet,
  documentText,
  isCriterionState,
  paragraphsFromText,
  parseParagraph,
} from "@/lib/studio/iaee";
import {
  type IaEePair,
  currentIaEeDocument,
  iaEeRevisions,
  restoreIaEeRevision,
  writeIaEeDocument,
} from "@/lib/studio/iaee-store";

/**
 * The IA / EE workspace's writes.
 *
 * `"use server"` means this file may export **only async functions** — no
 * types, no constants. Everything shared lives in `@/lib/studio/iaee`.
 *
 * ## Every call re-reads who is asking
 *
 * A `"use server"` module is a public POST endpoint. `roomId` is a claim and
 * nothing more, so none of these takes a `userId`: it comes from the session
 * each time, and a caller may only affect a room they are a participant of.
 *
 * ## Where the document lives
 *
 * Two places, each for what it is good at. The text goes to `IaEeDocument`
 * (phase14) with its `IaEeRevision` history, keyed by the tutor-and-student
 * pair, so it can be edited between lessons and any draft restored. The
 * structure only the Studio understands — criterion tags, checklist, which
 * guide — stays in the room's `iaee.save` event. Before phase14 is applied
 * only the event is written, as before.
 *
 * One event per room, rewritten by each save: it is a full copy of the document,
 * up to a megabyte, and only the newest is ever opened. What people restore
 * from is `IaEeRevision`. An older room may hold many, and the newest wins.
 */

/** How many of the pair's classes are searched for an earlier save. A ceiling, not a page. */
const CARRY_OVER_ROOMS = 100;

/**
 * Save the document.
 *
 * Observers cannot: their token forbids publishing and the SFU drops what they
 * send, so this is the same rule restated at the entry point a UI bug would
 * bypass.
 */
export async function saveIaEeAction({
  roomId,
  setId,
  title,
  paragraphs,
  checklist,
}: {
  roomId: string;
  setId: string;
  title: string;
  paragraphs: unknown[];
  checklist: Record<string, string>;
}): Promise<{ ok: boolean }> {
  const participant = await participantOf(roomId);
  // A parent watches the coursework; only the student and the tutor write it.
  if (!participant || participant.invisible || (participant.role !== "tutor" && participant.role !== "student")) {
    return { ok: false };
  }

  // Allow-listed: this reaches a payload that is read back and rendered, and
  // an unknown set id would render a checklist with no criteria in it.
  if (!criterionSet(setId)) return { ok: false };

  if (!Array.isArray(paragraphs) || paragraphs.length > MAX_PARAGRAPHS) return { ok: false };

  /**
   * Re-parsed on the server, not trusted from the client.
   *
   * The same `parseParagraph` the wire uses — a paragraph arriving here has
   * made exactly the same journey as one arriving over the data channel, and
   * trusting it because it came through an action rather than a packet would
   * be trusting the envelope instead of the letter.
   */
  const clean: Paragraph[] = [];
  for (const raw of paragraphs) {
    const paragraph = parseParagraph(raw);
    if (paragraph) clean.push(paragraph);
  }

  const states: Checklist = {};
  for (const [key, value] of Object.entries(checklist ?? {})) {
    if (key.length <= 8 && isCriterionState(value)) states[key] = value;
  }

  try {
    const id = `iaee.save:${roomId}`;
    const saved = {
      actorUserId: participant.userId,
      payload: {
        setId,
        title: String(title ?? "").slice(0, 200),
        paragraphs: clean,
        checklist: states,
      } as never,
    };
    await prisma.studioEvent.upsert({
      where: { id },
      create: { id, roomId, kind: "iaee.save", ...saved },
      update: { ...saved, at: new Date() },
    });
  } catch (caught) {
    // An unmigrated Studio is a classroom that still works, minus the record.
    if (isStudioNotMigrated(caught)) return { ok: false };
    throw caught;
  }

  try {
    const pair = await pairOf(roomId);
    if (pair) {
      await writeIaEeDocument(
        pair,
        { title: String(title ?? "").slice(0, 200), body: documentText(clean) },
        participant.userId,
      );
    }
  } catch (caught) {
    // phase14 not applied yet: the event above is the record until it is.
    if (!isStudioNotMigrated(caught)) throw caught;
  }
  return { ok: true };
}

/**
 * The tutor-and-student pair this room's class belongs to, read from the
 * class on the server. Null for a group class (no single student), which keeps
 * no carried-over document.
 */
async function pairOf(roomId: string): Promise<IaEePair | null> {
  const room = await prisma.studioRoom.findUnique({
    where: { id: roomId },
    select: { session: { select: { tutorId: true, studentId: true } } },
  });
  const session = room?.session;
  return session?.studentId ? { tutorId: session.tutorId, studentId: session.studentId } : null;
}

/**
 * The pair's newest save from any of their other classes — an essay is written
 * over many lessons.
 *
 * Their rooms first, then those rooms' events, which the index answers. Asking
 * the events for the pair names no room, and walks every essay anybody ever
 * saved to open this one.
 */
async function carriedOver(pair: IaEePair) {
  const rooms = await prisma.studioRoom.findMany({
    where: { session: { tutorId: pair.tutorId, studentId: pair.studentId } },
    orderBy: { createdAt: "desc" },
    take: CARRY_OVER_ROOMS,
    select: { id: true },
  });
  return prisma.studioEvent.findFirst({
    where: { roomId: { in: rooms.map((room) => room.id) }, kind: "iaee.save" },
    orderBy: { at: "desc" },
    select: { payload: true },
  });
}

/**
 * The document as it was last saved.
 *
 * The TEXT comes from the pair's `IaEeDocument` when there is one: that row is
 * written on every save and also edited between lessons, so it is never older
 * than the events. The structure — tags, checklist, guide — is in no column of
 * it, so that comes from this room's `iaee.save`, or with none from the pair's
 * last one: without it a new lesson would open on an empty checklist, and the
 * next save would keep it that way. Tags are reattached to the paragraphs that
 * did not change.
 *
 * The pair is read from this room's class, never from the client; a group class
 * gets no carry-over. Null when there is nothing, which is the ordinary
 * first-open case and not an error.
 */
export async function loadIaEeAction({ roomId }: { roomId: string }): Promise<{
  setId: string;
  title: string;
  paragraphs: Paragraph[];
  checklist: Record<string, string>;
} | null> {
  const participant = await participantOf(roomId);
  if (!participant) return null;

  let stored: { setId: string; title: string; paragraphs: Paragraph[]; checklist: Record<string, string> } | null =
    null;
  let pair: IaEePair | null = null;

  try {
    let latest = await prisma.studioEvent.findFirst({
      where: { roomId, kind: "iaee.save" },
      orderBy: { at: "desc" },
      select: { payload: true },
    });
    pair = await pairOf(roomId);
    if (!latest && pair) latest = await carriedOver(pair);
    stored = latest ? fromPayload(latest.payload) : null;
  } catch (caught) {
    if (isStudioNotMigrated(caught)) return null;
    throw caught;
  }

  if (!pair) return stored;

  try {
    const doc = await currentIaEeDocument(pair);
    if (!doc) return stored;
    if (stored && documentText(stored.paragraphs) === doc.body && stored.title === doc.title) return stored;
    return {
      setId: stored?.setId ?? "ee",
      title: doc.title,
      paragraphs: paragraphsFromText(doc.body, stored?.paragraphs ?? []),
      checklist: stored?.checklist ?? {},
    };
  } catch (caught) {
    if (isStudioNotMigrated(caught)) return stored;
    throw caught;
  }
}

/**
 * A saved payload, parsed on the way OUT as well as in. A row written before a
 * validation rule existed, or by a direct SQL edit, must not become trusted
 * data because it is in our own database.
 */
function fromPayload(raw: unknown): {
  setId: string;
  title: string;
  paragraphs: Paragraph[];
  checklist: Record<string, string>;
} | null {
  const payload = raw as Record<string, unknown> | null;
  if (!payload || typeof payload !== "object") return null;

  const setId = typeof payload.setId === "string" ? payload.setId : "";
  if (!criterionSet(setId)) return null;

  const paragraphs: Paragraph[] = [];
  if (Array.isArray(payload.paragraphs)) {
    for (const item of payload.paragraphs.slice(0, MAX_PARAGRAPHS)) {
      const paragraph = parseParagraph(item);
      if (paragraph) paragraphs.push(paragraph);
    }
  }

  const checklist: Record<string, string> = {};
  const states = payload.checklist;
  if (states && typeof states === "object") {
    for (const [key, value] of Object.entries(states as Record<string, unknown>)) {
      if (key.length <= 8 && isCriterionState(value)) checklist[key] = value;
    }
  }

  return { setId, title: typeof payload.title === "string" ? payload.title : "", paragraphs, checklist };
}

/**
 * The draft history for this room's pair, newest first.
 *
 * Any seated participant may read it — the student wrote half of it. Empty
 * for a group class, a refusal, or before phase14 is applied.
 */
export async function listIaEeRevisionsAction({ roomId }: { roomId: string }): Promise<
  { id: string; at: string; author: string; words: number; preview: string }[]
> {
  const participant = await participantOf(roomId);
  if (!participant) return [];

  try {
    const pair = await pairOf(roomId);
    if (!pair) return [];
    const rows = await iaEeRevisions(pair);
    return rows.map((row) => ({
      id: row.id,
      at: row.createdAt.toISOString(),
      author: [row.author?.firstName, row.author?.lastName].filter(Boolean).join(" ") || "Former user",
      words: row.body.trim() ? row.body.trim().split(/\s+/).length : 0,
      preview: row.body.slice(0, 160),
    }));
  } catch (caught) {
    if (isStudioNotMigrated(caught)) return [];
    throw caught;
  }
}

const restoreInput = z.object({
  roomId: z.string({ message: "Room id is required." }).min(1, { message: "Room id is required." }).max(64, { message: "Room id is too long." }),
  revisionId: z
    .string({ message: "Choose a draft to restore." })
    .min(1, { message: "Choose a draft to restore." })
    .max(64, { message: "That draft id is too long." }),
});

/**
 * Put an earlier draft back. The tutor's call — a restore replaces what both
 * people see — so a student or an observer is refused. The current text is
 * kept as a revision first (it already is: every save writes one), and the
 * restore itself is a new entry, so a restore can be undone by restoring.
 *
 * Returns the restored text; the browser turns it into paragraph edits
 * (`paragraphsFromText` + `restoreOnto`) so the other person receives it.
 */
export async function restoreIaEeRevisionAction(
  input: { roomId: string; revisionId: string },
): Promise<{ ok: true; title: string; body: string } | { ok: false; error: string }> {
  const parsed = restoreInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid request." };
  const { roomId, revisionId } = parsed.data;

  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role !== "tutor") {
    return { ok: false, error: "Only the tutor can restore an earlier draft." };
  }

  try {
    const pair = await pairOf(roomId);
    if (!pair) return { ok: false, error: "This class has no single student, so it keeps no draft history." };
    const restored = await restoreIaEeRevision(pair, revisionId, participant.userId);
    if (!restored) return { ok: false, error: "That draft is not part of this document." };
    return { ok: true, ...restored };
  } catch (caught) {
    if (isStudioNotMigrated(caught)) return { ok: false, error: "Draft history is not switched on yet." };
    throw caught;
  }
}
