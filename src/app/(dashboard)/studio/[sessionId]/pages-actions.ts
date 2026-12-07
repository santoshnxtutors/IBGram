"use server";

import { prisma } from "@/lib/db";
import type { BoardElement } from "@/lib/studio/board";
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
 * A `StudioEvent` belongs to a **room**, so a template saved here is gone when
 * the tutor's next lesson starts in a different room. §T6 asks for *"the
 * tutor's own saved templates one keystroke away"*, which is a tutor-owned
 * library and needs its own table. Until that exists, this is a within-lesson
 * clipboard and `listTemplatesAction` can only ever return this room's.
 * `Template` in `pages.ts` is already the shape that table will hold, so the
 * swap replaces this loader and changes nothing in the UI.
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
 * The templates this tutor saved in this room.
 *
 * Only their own: `actorUserId` is the caller's id from the session, so a
 * co-teacher in the same room does not get the other's library. A refusal
 * returns an empty list rather than an error, for the same reason the writes
 * return `void`.
 */
export async function listTemplatesAction({ roomId }: { roomId: string }): Promise<Template[]> {
  const participant = await participantOf(roomId);
  if (!participant || participant.invisible || participant.role === "student") return [];

  const rows = await prisma.studioEvent.findMany({
    where: { roomId, kind: "template.save", actorUserId: participant.userId },
    orderBy: { at: "desc" },
    // One extra row of headroom over the display cap, so a re-saved template
    // does not push an older one out of reach before `sortTemplates` runs.
    take: MAX_TEMPLATES * 2,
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

  // A template re-saved under the same name arrives twice; the newest wins.
  const seen = new Set<string>();
  return sortTemplates(templates).filter((template) => {
    if (seen.has(template.id)) return false;
    seen.add(template.id);
    return true;
  });
}
