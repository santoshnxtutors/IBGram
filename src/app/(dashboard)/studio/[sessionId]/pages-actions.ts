"use server";

import { prisma } from "@/lib/db";
import type { BoardElement } from "@/lib/studio/board";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { participantOf } from "@/lib/studio/seat";
import {
  MAX_PAGES,
  MAX_TEMPLATES,
  type Template,
  normaliseTag,
  sortTemplates,
} from "@/lib/studio/pages";

/**
 * The page rail's writes — `page.add`, `page.tag`, `template.save`.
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
 * ## The template caveat, stated where it is caused
 *
 * A `StudioEvent` belongs to a **room**, but `listTemplatesAction` reads the
 * tutor's saves across every room by `actorUserId`, so §T6's *"the tutor's own
 * saved templates one keystroke away"* holds from one lesson to the next. A
 * template is still lost if the room it was saved in is erased or deleted
 * (`StudioEvent` cascades with `StudioRoom`); a tutor-owned table is the
 * long-term fix, and `Template` in `pages.ts` is already its shape.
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
 * Written by whoever added it. An invisible observer cannot: their token
 * forbids publishing so they never produce a page, and this is the check at
 * the entry point a UI bug would bypass.
 *
 * `seq` is recorded as evidence of the order the lesson ran in, not as the
 * authority on it — the rail's order is settled between the two browsers by
 * `reconcilePages`, which is where a concurrent add has to converge. A server
 * round trip in that path would make adding a page feel like a page load.
 */
export async function addPageAction({
  roomId,
  pageId,
  seq,
}: {
  roomId: string;
  pageId: string;
  seq: number;
}): Promise<void> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible) return;

  // Ceilings, because this is a public endpoint and both values reach a column.
  if (typeof pageId !== "string" || !pageId || pageId.length > 64) return;
  if (!Number.isInteger(seq) || seq < 1 || seq > MAX_PAGES) return;

  await prisma.studioEvent.create({
    data: {
      roomId,
      actorUserId: participant.userId,
      kind: "page.add",
      payload: { pageId, seq, role: participant.role },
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
 * Stored as the two strings the tutor typed, trimmed to their ceilings. There
 * is no structured IB syllabus dataset in this repo to validate against — see
 * the note at the top of `src/lib/studio/pages.ts`.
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
  if (!participant || participant.invisible || participant.role === "student") return;

  if (typeof pageId !== "string" || !pageId || pageId.length > 64) return;

  // The same normaliser the data channel uses, so a tag cannot be validated in
  // one place and trusted in the other.
  const tag = normaliseTag({ subject, reference });
  if (!tag.subject && !tag.reference) return;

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
 * Save the open page as a named template.
 *
 * Room-scoped, and that is the known ceiling — see the file header.
 */
export async function saveTemplateAction({
  roomId,
  templateId,
  name,
  subject,
  reference,
  elements,
}: {
  roomId: string;
  templateId: string;
  name: string;
  subject: string;
  reference: string;
  elements: unknown[];
}): Promise<void> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role === "student") return;

  if (typeof templateId !== "string" || !templateId || templateId.length > 64) return;

  const trimmed = typeof name === "string" ? name.trim().slice(0, 60) : "";
  if (!trimmed) return;

  /**
   * A ceiling on the array, because this is a public endpoint taking one.
   *
   * Without it a crafted call writes an arbitrarily large JSON blob on every
   * POST. Two thousand elements is far more than one page of teaching
   * produces and far less than a problem.
   */
  if (!Array.isArray(elements) || elements.length > 2_000) return;

  const tag = normaliseTag({ subject, reference });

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
        elements,
      } as never,
    },
  });
}

/**
 * The templates this tutor saved, in any of their rooms.
 *
 * Only their own: `actorUserId` is the caller's id from the session, so a
 * co-teacher in the same room does not get the other's library. Read across
 * rooms, so a template saved last week is there this week; the seat in THIS
 * room is still required, so it is not a public lookup by user. A refusal
 * returns an empty list rather than an error, for the same reason the writes
 * return `void`.
 */
export async function listTemplatesAction({ roomId }: { roomId: string }): Promise<Template[]> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role === "student") return [];

  const rows = await prisma.studioEvent.findMany({
    where: { kind: "template.save", actorUserId: participant.userId },
    orderBy: { at: "desc" },
    // Headroom over the display cap for re-saves of the same template, which
    // arrive as extra rows and are folded below.
    take: MAX_TEMPLATES * 5,
    select: { payload: true, at: true },
  });

  const templates: Template[] = [];
  for (const row of rows) {
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    const id = typeof payload.templateId === "string" ? payload.templateId : null;
    const name = typeof payload.name === "string" ? payload.name : "";
    if (!id || !name) continue;

    templates.push({
      id,
      name,
      tag: normaliseTag(payload),
      // Rows are read back as untyped JSON, so the element array is validated
      // here rather than assumed — this blob was written by a browser, and an
      // element with a missing `version` would poison `reconcile` on the page
      // it is pasted onto.
      elements: Array.isArray(payload.elements) ? payload.elements.filter(isElement) : [],
      savedAt: row.at.getTime(),
      ownerUserId: participant.userId,
    });
  }

  // A template re-saved arrives twice; rows are newest first, so the first
  // one kept wins. Folded BEFORE the display cap, or duplicates eat slots.
  const seen = new Set<string>();
  return sortTemplates(
    templates.filter((template) => {
      if (seen.has(template.id)) return false;
      seen.add(template.id);
      return true;
    }),
  );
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
