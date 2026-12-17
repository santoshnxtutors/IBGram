import { promises as fs } from "node:fs";
import path from "node:path";

import type { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { MAX_BOARD_FILE_BYTES } from "@/lib/studio/board-files";
import { participantOf } from "@/lib/studio/seat";
import { getPrivateUploadDir, writeUpload } from "@/lib/uploads";

/**
 * A picture for the class board, a photo or a page of an imported PDF, kept
 * once over HTTP so that the board itself only ever carries its address.
 *
 * Strokes travel in LiveKit data frames of at most 14,000 bytes, and one photo
 * is hundreds of those: sent that way it would hold up every stroke behind it.
 * The image element names the address this answers with (`customData.src`),
 * and every screen fetches it from /api/media, which hands it only to the
 * people in the class.
 *
 * Only the tutor draws, so only the tutor uploads. Everybody else gets the
 * board route's one 404 for no class, no seat and the wrong seat alike.
 */

type Params = { params: Promise<{ sessionId: string }> };

/** A PDF page drawn sharp enough to zoom into is 1-3 MB, a phone photo up to 8. The board's own limit, so both ends agree. */
const MAX_BYTES = MAX_BOARD_FILE_BYTES;
/** What travels with the file: the boundaries, the part headers and the id. */
const ENVELOPE_BYTES = 64 * 1024;
/**
 * The whole request, file and envelope. `proxy.ts` runs on every /studio/
 * path, and behind it Next hands a route only as much of a body as
 * `experimental.proxyClientMaxBodySize` (next.config.ts, 26 MB) and drops the
 * rest without an error, so that must stay above this.
 */
const MAX_REQUEST_BYTES = MAX_BYTES + ENVELOPE_BYTES;
/** Pictures one class may hold: a long PDF and a lesson's worth of photos. */
const MAX_FILES = 300;
/** Excalidraw's id for the file, which the stored name carries. */
const FILE_ID = /^[A-Za-z0-9_-]{8,80}$/;

const refuse = (status: number) => new Response(null, { status });

/**
 * What the file is, from its first bytes. The browser's type is only a guess
 * from the file's name, so it decides nothing; an SVG, which can run script,
 * is refused here whatever it is called.
 */
function imageType(head: Buffer): "jpg" | "png" | "webp" | null {
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (head.toString("latin1", 0, 4) === "\x89PNG") return "png";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

export async function POST(request: NextRequest, { params }: Params) {
  const { sessionId } = await params;
  // It becomes a folder name, so only the characters an id has.
  if (!/^[\w-]{1,64}$/.test(sessionId)) return refuse(404);
  const room = await prisma.studioRoom.findUnique({ where: { sessionId }, select: { id: true, status: true } });
  const seat = room && (await participantOf(room.id));
  if (!room || !seat || seat.invisible || seat.role !== "tutor") return refuse(404);
  // Nobody is left to see it and nothing saves it onto the board: it would be
  // a file kept for nothing, counted against the class's cap. Not refused at
  // the end of the class's window, as board saves are: a class that runs over
  // still shows its pictures live.
  if (room.status === "ended") return refuse(409);

  // `formData()` holds the whole body in memory, so a request that says it is
  // too big is refused unread. One whose header is missing or lies gets past
  // this: cut short by the proxy it does not parse, and whole it is measured
  // again on the file's own size below.
  if (Number(request.headers.get("content-length")) > MAX_REQUEST_BYTES) return refuse(413);

  // ponytail: counted, not locked, so uploads at the same moment can pass the
  // cap by a few. A lock is for when the cap has to be exact.
  const folder = `studio-board/${sessionId}`;
  const held = await fs.readdir(path.join(getPrivateUploadDir(), folder)).catch(() => []);
  if (held.length >= MAX_FILES) return refuse(429);

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const id = form?.get("id") ?? null;
  if (!(file instanceof File) || (id !== null && (typeof id !== "string" || !FILE_ID.test(id)))) return refuse(400);
  if (file.size > MAX_BYTES) return refuse(413);
  const type = imageType(Buffer.from(await file.slice(0, 12).arrayBuffer()));
  if (!type) return refuse(415);

  // Named for what the bytes are, so /api/media serves it as that. The id is
  // cut short because `safeFilename` keeps 80 characters and the extension
  // has to survive it.
  const stored = await writeUpload(file.stream(), folder, `${(id ?? "image").slice(0, 64)}.${type}`, MAX_BYTES);
  return Response.json({ src: stored.url });
}
