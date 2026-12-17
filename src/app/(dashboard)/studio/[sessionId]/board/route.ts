import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

import type { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { SNAPSHOT_INTERVAL_MS } from "@/lib/studio/board";
import { boardSnapshot } from "@/lib/studio/doubts";
import { FIRST_PAGE_ID, NO_TAG, lessonPagesFromEvents } from "@/lib/studio/pages";
import { participantOf } from "@/lib/studio/seat";
import { doorsCloseAt } from "@/lib/studio/tokens";

/**
 * The saved board of a class under way: POST keeps a page, GET gives it back.
 *
 * A route rather than server actions for the reasons `save-board.ts` gives.
 * The caller is the session's, never a parameter, and one 404 answers no
 * class, no seat and the wrong seat alike, so a guessed id learns nothing.
 */

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ sessionId: string }> };

const unzip = promisify(gunzip);

/**
 * The largest page kept, before and after unzipping: an hour of dense writing
 * on one page is about 1.3 MB. Both, so a small body cannot unzip into a large
 * row.
 */
const MAX_BYTES = 4_000_000;
const MAX_ELEMENTS = 5_000;

/** Rows one class may hold: its fifty pages, and the boards its pinned doubts point at. */
const MAX_STILLS = 200;

const refuse = (status: number) => new Response(null, { status });

/** A child's lesson: no browser, proxy or CDN keeps a copy. */
const answer = (body: object) => Response.json(body, { headers: { "Cache-Control": "private, no-store" } });

/** The page's elements, or the status that says why not. */
async function readElements(request: NextRequest): Promise<unknown[] | number> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += part.byteLength;
    if (size > MAX_BYTES) return 413;
    parts.push(part);
  }
  let body: Buffer = Buffer.concat(parts);
  try {
    // gzip opens with these two bytes, and JSON cannot.
    if (body[0] === 0x1f && body[1] === 0x8b) body = await unzip(body, { maxOutputLength: MAX_BYTES });
    const elements: unknown = JSON.parse(body.toString("utf8"));
    if (!Array.isArray(elements)) return 400;
    return elements.length > MAX_ELEMENTS ? 413 : elements;
  } catch (error) {
    return (error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE" ? 413 : 400;
  }
}

/**
 * The pages so far, or with `?still=` what is on one of them.
 *
 * For a screen with nobody to ask: a tutor back from a crashed tab with no
 * student in the room, or somebody from the team, whose token may not ask.
 * Students get the board from the people in the room, and the saved one from
 * the class record. Page by page, so one is on screen before the rest arrive
 * and a dropped connection costs one page, not all of them.
 */
export async function GET(request: NextRequest, { params }: Params) {
  const { sessionId } = await params;
  const room = await prisma.studioRoom.findUnique({ where: { sessionId }, select: { id: true } });
  const seat = room && (await participantOf(room.id));
  if (!room || !seat || (seat.role !== "tutor" && !seat.invisible)) return refuse(404);

  const still = request.nextUrl.searchParams.get("still");
  if (still) {
    const board = await boardSnapshot(still, sessionId);
    return board ? answer({ elements: board.elements }) : refuse(404);
  }

  const pages = lessonPagesFromEvents(
    await prisma.studioEvent.findMany({
      where: { roomId: room.id, kind: { in: ["page.add", "page.tag", "page.still", "page.paper"] } },
      orderBy: { at: "asc" },
      select: { kind: true, payload: true },
      take: 1_000,
    }),
  );
  if (pages.some((page) => page.still)) return answer({ pages });

  // A class that was under way before stills said which page they were of.
  const latest = await prisma.studioEvent.findFirst({
    where: { roomId: room.id, kind: "board.snapshot" },
    orderBy: { at: "desc" },
    select: { id: true },
  });
  if (!latest) return answer({ pages });
  const [first = { pageId: FIRST_PAGE_ID, tag: NO_TAG }, ...rest] = pages;
  return answer({ pages: [{ ...first, still: latest.id }, ...rest] });
}

/**
 * Keep one page of the board as it looks now.
 *
 * The board is not recorded — §5.7.8 — so this is a periodic still, at most
 * every thirty seconds and only when the board changed, not a stroke-by-stroke
 * history. It is the evidence that a lesson happened and what was taught, and
 * it is what a tutor whose tab crashed gets their pages back from. Everything
 * that can be refused is refused before the body is read.
 */
export async function POST(request: NextRequest, { params }: Params) {
  const { sessionId } = await params;
  const query = request.nextUrl.searchParams;
  const page = query.get("page");
  if (!page || page.length > 64) return refuse(400);

  const room = await prisma.studioRoom.findUnique({
    where: { sessionId },
    select: { id: true, status: true, session: { select: { scheduledAt: true, durationMinutes: true } } },
  });
  const seat = room && (await participantOf(room.id));
  // Only the visible tutor draws, so only the tutor's still is evidence: a
  // student's crafted one would become the class record and the picture on a
  // doubt.
  if (!room || !seat || seat.invisible || seat.role !== "tutor") return refuse(404);

  // The record is of the lesson, so it ends with the room or with its window.
  const now = new Date();
  if (room.status === "ended" || now > doorsCloseAt(room.session)) return refuse(409);

  // The row this page is already kept in, as the browser was told. Read back
  // under the tutor's own id, because a row id in a query string is a claim.
  const mine = { roomId: room.id, actorUserId: seat.userId, kind: "board.snapshot" };
  const named = query.get("still");
  const still = named
    ? await prisma.studioEvent.findFirst({ where: { ...mine, id: named }, select: { id: true, at: true } })
    : null;
  // An operator erased the board while this was on its way, and writing it
  // again would undo them. The browser drops the id and saves what it has then.
  if (named && !still) return refuse(409);
  const before =
    still ?? (await prisma.studioEvent.findFirst({ where: mine, orderBy: { at: "desc" }, select: { at: true } }));
  // The board's own pace, and a second for a save that cannot wait its turn.
  // A last save that starts a row is not held: End class keeps, together, the
  // pages an import made and had not kept yet. MAX_STILLS bounds those rows.
  const final = query.get("final") === "1";
  const pace = still && !final ? SNAPSHOT_INTERVAL_MS / 2 : 1_000;
  if (before && (still || !final) && now.getTime() - before.at.getTime() < pace) return refuse(429);

  const elements = await readElements(request);
  if (typeof elements === "number") return refuse(elements);
  const payload = { count: elements.length, elements } as never;

  /**
   * One row per page, not one per thirty seconds.
   *
   * Every row is a whole board, so appending one per save made a lesson's
   * storage grow with the square of its length. The page's row is overwritten
   * in place until a doubt is pinned: `doubts.ts` shows a doubt with the still
   * nearest before it, so that one is left as it was and the page goes on in a
   * new row.
   */
  const pinned =
    still &&
    (await prisma.studioEvent.findFirst({
      where: { roomId: room.id, kind: "doubt.pin", at: { gte: still.at } },
      select: { id: true },
    }));
  if (still && !pinned) {
    // `updateMany`, which answers with a count: `update` sends the whole board back.
    const { count } = await prisma.studioEvent.updateMany({ where: { id: still.id }, data: { payload, at: now } });
    return count === 0 ? refuse(409) : Response.json({ still: still.id });
  }

  if ((await prisma.studioEvent.count({ where: mine })) >= MAX_STILLS) return refuse(429);
  const id = randomUUID();
  await prisma.$transaction([
    prisma.studioEvent.create({ data: { ...mine, id, payload, at: now }, select: { id: true } }),
    // Which page it is of, beside it rather than in it (`lessonPagesFromEvents`).
    prisma.studioEvent.create({
      data: { roomId: room.id, actorUserId: seat.userId, kind: "page.still", payload: { pageId: page, stillId: id } },
      select: { id: true },
    }),
  ]);
  return Response.json({ still: id });
}
