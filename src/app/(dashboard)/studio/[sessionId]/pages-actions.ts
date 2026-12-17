"use server";

import { prisma } from "@/lib/db";
import type { BoardElement } from "@/lib/studio/board";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { liveRoom, participantOf } from "@/lib/studio/seat";
import {
  MAX_PAGES,
  MAX_TEMPLATES,
  type Template,
  isTagged,
  mergeTemplateSources,
  normaliseName,
  normalisePaper,
  normaliseTag,
} from "@/lib/studio/pages";

/**
 * The page rail's writes — `page.add`, `page.tag`, `page.paper`, `template.save`.
 *
 * Same shape and same rules as `actions.ts`: a `"use server"` module is a
 * public POST endpoint, so `roomId` is a claim and nothing more, no function
 * takes a `userId`, and every one of them re-reads the caller from the
 * session. Refusals return `void` or an empty list, silently — a caller
 * probing room ids must learn nothing from the response.
 *
 * ## Why these rows exist
 *
 * §5.7.8 decided the Studio does **not** record, and named this event stream
 * as the substitute evidence. A recap that says "we covered 5.6 Integration"
 * is only trustworthy if something recorded that the page tagged 5.6 existed
 * during the lesson. That is what `page.tag` is for; it is not telemetry.
 *
 * ## Templates are tutor-owned
 *
 * Saved to `StudioTemplate` (phase14), keyed by the tutor's user id, so they
 * survive a room erase. The old room-scoped `template.save` events are still
 * read as a fallback, and written only while the table is not migrated yet.
 */

/** Is this JSON blob, written by somebody's browser, actually an element? */
function isElement(raw: unknown): raw is BoardElement {
  if (!raw || typeof raw !== "object") return false;
  const candidate = raw as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    Number.isFinite(candidate.version) &&
    Number.isFinite(candidate.versionNonce)
  );
}

/**
 * Record that a page was added.
 *
 * The tutor only, while the class is live. Only the tutor adds pages
 * (`canDraw` in Classroom.tsx), and these rows decide which pages the recap
 * and the class record list: anybody else's, or any written after the class,
 * would push the tutor's tagged pages out of both.
 *
 * `seq` is recorded as evidence of the order the lesson ran in, not as the
 * authority on it — the rail's order is settled between the two browsers by
 * `reconcilePages`, which is where a concurrent add has to converge. A server
 * round trip in that path would make adding a page feel like a page load.
 * It is fractional for a page inserted between two (`insertPages`).
 *
 * A page inserted from a template starts with the template's tag
 * (`pageFromTemplate`), so that tag is recorded with it here, normalised as
 * `tagPageAction` normalises one: the recap and the class record print a
 * page's newest `page.tag`, and nothing else writes one for this page. A page
 * made from an imported PDF has a name instead, kept in the same row so a
 * tutor who reloads alone gets it back on the tab.
 */
export async function addPageAction({
  roomId,
  pageId,
  seq,
  subject,
  reference,
  name,
}: {
  roomId: string;
  pageId: string;
  seq: number;
  /** The template's tag, when the page is inserted from one. */
  subject?: string;
  reference?: string;
  /** What the page was made from: "Paper 2 · 3". */
  name?: string;
}): Promise<void> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role !== "tutor") return;

  // Ceilings, because this is a public endpoint and both values reach a column.
  if (typeof pageId !== "string" || !pageId || pageId.length > 64) return;
  if (typeof seq !== "number" || !Number.isFinite(seq) || seq <= 0 || seq > MAX_PAGES) return;

  // The lesson's record ends with the lesson.
  if (!(await liveRoom(roomId))) return;

  const named = normaliseName(name);
  await prisma.studioEvent.create({
    data: {
      roomId,
      actorUserId: participant.userId,
      kind: "page.add",
      payload: { pageId, seq, role: participant.role, ...(named ? { name: named } : {}) },
    },
  });

  const tag = normaliseTag({ subject, reference });
  if (!isTagged(tag)) return;
  await prisma.studioEvent.create({
    data: {
      roomId,
      actorUserId: participant.userId,
      kind: "page.tag",
      payload: { pageId, subject: tag.subject, reference: tag.reference },
    },
  });
}

/**
 * Record a page's syllabus tag.
 *
 * The tutor's job, not the student's: the tag is what the recap and the lesson
 * note read back as "what was taught", and a student-written one would put
 * their words in the tutor's record.
 *
 * Stored as the two strings the tutor typed, trimmed to their ceilings. The
 * reference is usually one of the `SyllabusTopic` suggestions below, but a
 * tutor may type their own, so it is kept as text rather than a foreign key.
 * Empty boxes are stored too: that is the tutor clearing the tag, and the
 * newest tag is the one the recap and the class record print.
 */
export async function tagPageAction({
  roomId,
  pageId,
  subject,
  reference,
}: {
  roomId: string;
  pageId: string;
  subject: string;
  reference: string;
}): Promise<void> {
  const participant = await participantOf(roomId);
  // The tutor only — not a parent sitting in, whose words would otherwise be
  // read back as what was taught.
  if (!participant || participant.invisible || participant.role !== "tutor") return;

  if (typeof pageId !== "string" || !pageId || pageId.length > 64) return;

  // The same normaliser the data channel uses, so a tag cannot be validated in
  // one place and trusted in the other.
  const tag = normaliseTag({ subject, reference });

  await prisma.studioEvent.create({
    data: {
      roomId,
      actorUserId: participant.userId,
      kind: "page.tag",
      payload: { pageId, subject: tag.subject, reference: tag.reference },
    },
  });
}

/**
 * Record a page's paper, which the room already has from the rail.
 *
 * Kept for the screens nobody in the room can answer: the class record, where
 * a still of a blackboard page drawn in white ink is blank on white, and a
 * tutor back from a crashed tab with the class gone. The tutor's alone, like
 * the tag; the newest one is the page's.
 */
export async function paperPageAction({
  roomId,
  pageId,
  style,
  colour,
}: {
  roomId: string;
  pageId: string;
  style: string;
  colour: string;
}): Promise<void> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role !== "tutor") return;
  if (typeof pageId !== "string" || !pageId || pageId.length > 64) return;

  await prisma.studioEvent.create({
    data: {
      roomId,
      actorUserId: participant.userId,
      kind: "page.paper",
      payload: { pageId, ...normalisePaper({ style, colour }) },
    },
  });
}

/** Prisma's "unique constraint" — a template id that is already taken. */
function isDuplicate(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "P2002";
}

/** A legacy `template.save` row, validated: it was written by a browser. */
function legacyTemplate(row: { payload: unknown; at: Date }, ownerUserId: string): Template | null {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const id = typeof payload.templateId === "string" ? payload.templateId : null;
  const name = typeof payload.name === "string" ? payload.name : "";
  if (!id || !name) return null;
  return {
    id,
    name,
    tag: normaliseTag(payload),
    ...paperOf(payload),
    // An element with a missing `version` would poison `reconcile` on the
    // page it is pasted onto, so the array is filtered, not assumed.
    elements: Array.isArray(payload.elements) ? payload.elements.filter(isElement) : [],
    savedAt: row.at.getTime(),
    ownerUserId,
  };
}

/** A saved template's paper, when it was saved with one: one from before paper reads as the default. */
function paperOf(saved: Record<string, unknown>): Pick<Template, "paper"> {
  return saved.paper === undefined ? {} : { paper: normalisePaper(saved.paper) };
}

/**
 * Save the open page as a named template, to the tutor's own library.
 *
 * The room is only the proof of seat; the template belongs to the tutor's user
 * id. Before the phase14 migration it falls back to the old room event, so a
 * save is never lost — it just does not survive a room erase until then.
 *
 * Sending the same save again is a yes again, not a second copy. A library
 * holds as many as the list shows: one more would be kept where its owner can
 * neither see it nor delete it, so it is refused until they delete one.
 */
export async function saveTemplateAction({
  roomId,
  templateId,
  name,
  subject,
  reference,
  paper,
  elements,
}: {
  roomId: string;
  templateId: string;
  name: string;
  subject: string;
  reference: string;
  /** The page's paper, when it has one of its own. */
  paper?: unknown;
  elements: unknown[];
}): Promise<{ ok: boolean }> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role !== "tutor") return { ok: false };

  if (typeof templateId !== "string" || !templateId || templateId.length > 64) return { ok: false };

  const trimmed = typeof name === "string" ? name.trim().slice(0, 60) : "";
  if (!trimmed) return { ok: false };

  /**
   * A ceiling on the array, because this is a public endpoint taking one.
   * Two thousand elements is far more than one page of teaching produces and
   * far less than a problem.
   */
  if (!Array.isArray(elements) || elements.length > 2_000) return { ok: false };

  const tag = normaliseTag({ subject, reference });
  const clean = elements.filter(isElement);
  const kept = paperOf({ paper });

  const own = { id: templateId, tutorUserId: participant.userId };
  const data = {
    name: trimmed,
    content: { subject: tag.subject, reference: tag.reference, ...kept, elements: clean } as never,
  };
  // Matched on the owner as well as the id, so somebody else's is never touched.
  const overwrite = async () => (await prisma.studioTemplate.updateMany({ where: own, data })).count > 0;

  try {
    if (await overwrite()) return { ok: true };
    const others = await prisma.studioTemplate.count({
      where: { tutorUserId: own.tutorUserId, id: { not: templateId } },
    });
    if (others >= MAX_TEMPLATES) return { ok: false };
    await prisma.studioTemplate.create({ data: { ...own, ...data } });
    return { ok: true };
  } catch (error) {
    // Taken after all: by this same save arriving twice at once, or by
    // somebody else, which is refused quietly.
    if (isDuplicate(error)) return { ok: await overwrite() };
    if (!isStudioNotMigrated(error)) throw error;
  }

  await prisma.studioEvent.create({
    data: {
      roomId,
      actorUserId: participant.userId,
      kind: "template.save",
      payload: {
        templateId,
        name: trimmed,
        subject: tag.subject,
        reference: tag.reference,
        ...kept,
        elements: clean,
      } as never,
    },
  });
  return { ok: true };
}

/**
 * Delete one of the caller's own templates.
 *
 * Scoped by `tutorUserId` in the `where`, so another tutor's id deletes
 * nothing. A legacy event template cannot be removed from the append-only
 * timeline, so a `template.delete` tombstone hides it instead.
 */
export async function deleteTemplateAction({
  roomId,
  templateId,
}: {
  roomId: string;
  templateId: string;
}): Promise<{ ok: boolean }> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role === "student") return { ok: false };
  if (typeof templateId !== "string" || !templateId || templateId.length > 64) return { ok: false };

  try {
    await prisma.studioTemplate.deleteMany({ where: { id: templateId, tutorUserId: participant.userId } });
  } catch (error) {
    if (!isStudioNotMigrated(error)) throw error;
  }
  await prisma.studioEvent.create({
    data: { roomId, actorUserId: participant.userId, kind: "template.delete", payload: { templateId } },
  });
  return { ok: true };
}

/**
 * The templates this tutor saved — their own library plus any older
 * room-event saves, folded by `mergeTemplateSources`.
 *
 * Only their own: both reads key on the caller's id from the session. The seat
 * in THIS room is still required, so it is not a public lookup by user. A
 * refusal returns an empty list rather than an error.
 */
export async function listTemplatesAction({ roomId }: { roomId: string }): Promise<Template[]> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role === "student") return [];

  let owned: Template[] = [];
  try {
    const rows = await prisma.studioTemplate.findMany({
      where: { tutorUserId: participant.userId },
      orderBy: { updatedAt: "desc" },
      take: MAX_TEMPLATES,
      select: { id: true, name: true, content: true, updatedAt: true },
    });
    owned = rows.map((row) => {
      const content = (row.content ?? {}) as Record<string, unknown>;
      return {
        id: row.id,
        name: row.name,
        tag: normaliseTag(content),
        ...paperOf(content),
        elements: Array.isArray(content.elements) ? content.elements.filter(isElement) : [],
        savedAt: row.updatedAt.getTime(),
        ownerUserId: participant.userId,
      };
    });
  } catch (error) {
    if (!isStudioNotMigrated(error)) throw error;
  }

  const events = await prisma.studioEvent.findMany({
    where: { kind: { in: ["template.save", "template.delete"] }, actorUserId: participant.userId },
    orderBy: { at: "desc" },
    // Headroom over the display cap for re-saves, folded below.
    take: MAX_TEMPLATES * 5,
    select: { kind: true, payload: true, at: true },
  });

  const deleted = new Set<string>();
  const legacy: Template[] = [];
  for (const row of events) {
    if (row.kind === "template.delete") {
      const id = (row.payload as Record<string, unknown> | null)?.templateId;
      if (typeof id === "string") deleted.add(id);
      continue;
    }
    const template = legacyTemplate(row, participant.userId);
    if (template) legacy.push(template);
  }

  return mergeTemplateSources(owned, legacy, deleted);
}

/**
 * Syllabus topics for this class's subject, as suggestions on the page tag.
 *
 * The subject is read from the room's class on the server and normalised the
 * way `SyllabusTopic.subjectSlug` is written (`slugifySubject` in
 * `scripts/seed-syllabus/topics.ts`, `normaliseSubject` in `home-loader.ts` —
 * the three must agree). Nothing is invented: no rows, or no table, is an
 * empty list and the tag stays free text.
 */
export async function syllabusSuggestionsAction({
  roomId,
}: {
  roomId: string;
}): Promise<{ topic: string; unit: string | null }[]> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role === "student") return [];

  try {
    const room = await prisma.studioRoom.findUnique({
      where: { id: roomId },
      select: { session: { select: { subject: true } } },
    });
    const slug = (room?.session.subject ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (!slug) return [];

    return await prisma.syllabusTopic.findMany({
      where: { subjectSlug: slug, active: true },
      orderBy: { position: "asc" },
      take: 200,
      select: { topic: true, unit: true },
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return [];
    throw error;
  }
}
