"use server";

import { prisma } from "@/lib/db";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { participantOf } from "@/lib/studio/seat";
import {
  MAX_PARAGRAPHS,
  type Checklist,
  type Paragraph,
  criterionSet,
  isCriterionState,
  parseParagraph,
} from "@/lib/studio/iaee";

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
 * ## Why the document is an event and not a column
 *
 * `StudioEvent` is append-only and already migrated, so the workspace needs no
 * schema change and the drafts of an essay are kept rather than overwritten.
 * That second part is the point: an IA goes through a dozen drafts, a student
 * deletes a paragraph they later want back, and "what did it say last Tuesday"
 * is a question families genuinely ask. A single mutable column answers none
 * of them.
 *
 * Saves are throttled by the client, not here — a keystroke-per-row would
 * bury the room's timeline, which is also the attendance evidence.
 */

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
  if (!participant || participant.invisible) return { ok: false };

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
    await prisma.studioEvent.create({
      data: {
        roomId,
        actorUserId: participant.userId,
        kind: "iaee.save",
        payload: {
          setId,
          title: String(title ?? "").slice(0, 200),
          paragraphs: clean,
          checklist: states,
        } as never,
      },
    });
    return { ok: true };
  } catch (caught) {
    // An unmigrated Studio is a classroom that still works, minus the record.
    if (isStudioNotMigrated(caught)) return { ok: false };
    throw caught;
  }
}

/**
 * The document as it was last saved.
 *
 * Returns the newest `iaee.save` for this room. With none, the newest one from
 * any earlier room of the same tutor and student — an essay is written over
 * many lessons, and it opening blank every week made the workspace a scratch
 * pad. The pair is read from this room's class, never from the client, and a
 * group class (no single student) gets no carry-over. Saves still go to the
 * current room, so the drafts stay append-only. Null when there is nothing,
 * which is the ordinary first-open case and not an error.
 */
export async function loadIaEeAction({ roomId }: { roomId: string }): Promise<{
  setId: string;
  title: string;
  paragraphs: Paragraph[];
  checklist: Record<string, string>;
} | null> {
  const participant = await participantOf(roomId);
  if (!participant) return null;

  try {
    let latest = await prisma.studioEvent.findFirst({
      where: { roomId, kind: "iaee.save" },
      orderBy: { at: "desc" },
      select: { payload: true },
    });
    if (!latest) {
      const room = await prisma.studioRoom.findUnique({
        where: { id: roomId },
        select: { session: { select: { tutorId: true, studentId: true } } },
      });
      const pair = room?.session;
      if (pair?.studentId) {
        latest = await prisma.studioEvent.findFirst({
          where: { kind: "iaee.save", room: { session: { tutorId: pair.tutorId, studentId: pair.studentId } } },
          orderBy: { at: "desc" },
          select: { payload: true },
        });
      }
    }
    if (!latest) return null;

    const payload = latest.payload as Record<string, unknown> | null;
    if (!payload || typeof payload !== "object") return null;

    const setId = typeof payload.setId === "string" ? payload.setId : "";
    if (!criterionSet(setId)) return null;

    // Parsed on the way OUT as well as in. A row written before a validation
    // rule existed, or by a direct SQL edit, must not become trusted data
    // because it is in our own database.
    const paragraphs: Paragraph[] = [];
    if (Array.isArray(payload.paragraphs)) {
      for (const raw of payload.paragraphs.slice(0, MAX_PARAGRAPHS)) {
        const paragraph = parseParagraph(raw);
        if (paragraph) paragraphs.push(paragraph);
      }
    }

    const checklist: Record<string, string> = {};
    const stored = payload.checklist;
    if (stored && typeof stored === "object") {
      for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
        if (key.length <= 8 && isCriterionState(value)) checklist[key] = value;
      }
    }

    return {
      setId,
      title: typeof payload.title === "string" ? payload.title : "",
      paragraphs,
      checklist,
    };
  } catch (caught) {
    if (isStudioNotMigrated(caught)) return null;
    throw caught;
  }
}
