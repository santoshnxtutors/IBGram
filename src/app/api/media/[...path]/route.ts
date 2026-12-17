import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { NextRequest } from "next/server";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { getPrivateUploadDir, getUploadDir } from "@/lib/uploads";
import { PARTICIPANT_UPLOAD_ROOTS, documentHrefOf, isPrivateUpload } from "@/lib/uploads-privacy";

export const dynamic = "force-dynamic";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  // Chat attachments: voice notes, clips and the usual study files.
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".oga": "audio/ogg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".weba": "audio/webm",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".zip": "application/zip",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif"]);

/**
 * Serve uploaded media files from disk.
 *
 * Next.js dev mode + Turbopack sometimes fails to serve files written to
 * /public AFTER the dev server has started (the static manifest is computed
 * once at boot). Routing uploaded assets through this handler bypasses the
 * static manifest entirely — the file is read fresh from disk on every request.
 *
 * Streamed, never read whole: a 25 MB chat video used to be buffered and then
 * copied, 50 MB of one process's memory per download, and with no Range
 * support every seek in a voice note fetched the whole file again.
 *
 * Path safety: the resolved file path is required to live inside the upload
 * directory. Any traversal attempt (../) is rejected with 400.
 */

/**
 * Is this viewer one of the people a chat file, a homework file or a picture
 * on a class board belongs to?
 *
 * The folder was built from database ids when the file was stored, so the key
 * names its owner: `chat/<conversation or class thread>/`,
 * `homework/set/<class>/`, `homework/in/<homework>/<student>/`,
 * `studio-board/<class>/`. Each is checked against the row, never trusted on
 * its own. A failure is "no": a database blip must not open the door.
 *
 * Staff count only where they hold a seat — a support thread they answer, a
 * class they observe (observers have a participant row). Being staff is not
 * enough on its own: this route sees the ordinary site session, which a staff
 * password opens with no emailed code, no capability and no log, and the
 * console's own cookie is scoped to /admin, so it never arrives here.
 */
async function viewerTakesPart(userId: string, [root, a, b, c]: readonly string[]): Promise<boolean> {
  try {
    if (root === "chat" && a) {
      const [convo, seat] = await Promise.all([
        prisma.conversation.findFirst({
          where: { id: a, OR: [{ studentId: userId }, { tutorId: userId }] },
          select: { id: true },
        }),
        prisma.threadParticipant.findFirst({ where: { threadId: a, userId, leftAt: null }, select: { id: true } }),
      ]);
      return Boolean(convo || seat);
    }
    if (root === "homework" && a === "set" && b) {
      const session = await prisma.teachingSession.findFirst({
        where: {
          id: b,
          OR: [{ studentId: userId }, { tutor: { userId } }, { homeworkSet: { some: { studentId: userId } } }],
        },
        select: { id: true },
      });
      return Boolean(session);
    }
    if (root === "homework" && a === "in" && b && c) {
      // The student segment is the uploader's own id: the upload route only writes there for them.
      if (c === userId) return true;
      return Boolean(await prisma.homework.findFirst({ where: { id: b, tutor: { userId } }, select: { id: true } }));
    }
    if (root === "studio-board" && a) {
      // The class's tutor and student, always: the class record shows them its
      // board. Whoever else holds a seat in its room, a parent who sat in or an
      // observer, only until the class ends: nothing of theirs shows the board
      // after it, and a parent's seat outlives their family link. Never a seat
      // ops removed.
      const session = await prisma.teachingSession.findFirst({
        where: {
          id: a,
          OR: [
            { studentId: userId },
            { tutor: { userId } },
            { studioRoom: { status: { not: "ended" }, participants: { some: { userId, removed: false } } } },
          ],
        },
        select: { id: true },
      });
      return Boolean(session);
    }
  } catch {
    // Fall through.
  }
  return false;
}

/**
 * One `bytes=` range, clamped to the file. Null when there is none or it asks
 * for several (the whole file is a valid answer to that); "invalid" when no
 * byte of it exists.
 */
function byteRange(header: string | null, size: number): { start: number; end: number } | null | "invalid" {
  const match = header?.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return null;
  const [start, end] = match[1]
    ? [Number(match[1]), match[2] ? Math.min(Number(match[2]), size - 1) : size - 1]
    : [Math.max(0, size - Number(match[2])), size - 1];
  return start > end || start >= size ? "invalid" : { start, end };
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path: segments } = await params;
  // Stored names only hold [A-Za-z0-9._-]. Next decodes each segment once, so an encoded
  // "/", "?" or "#" arrives inside ONE segment and would make the access check read a
  // different key than the filesystem resolves.
  if (!segments || segments.length === 0 || segments.some((s) => !s || s === "." || s === ".." || /[/\\?#\0]/.test(s))) {
    return new Response("Not found", { status: 404 });
  }
  const key = segments.join("/");

  /**
   * G11: application materials are never served here.
   *
   * Staff read CVs and identity documents only through the console's
   * `/admin/api/documents/<key>`, which needs the signed admin cookie and a
   * capability and logs the view before a byte leaves. This route used to let
   * any active staff member's ordinary site session through as well — a staff
   * password alone, with no emailed code, no capability and no log.
   *
   * Stored links still point here (`/uploads/...` is rewritten to this route by
   * the proxy), so they are sent on to that route rather than broken. The
   * redirect is the same for every caller and every key, so it says nothing
   * about whether a file exists.
   */
  if (isPrivateUpload(key)) {
    const href = documentHrefOf(key);
    return href
      ? new Response(null, { status: 307, headers: { Location: href, "Cache-Control": "no-store" } })
      : new Response("Not found", { status: 404 });
  }

  /**
   * Chat files, homework and board pictures: the people in that chat or class,
   * and nobody else.
   *
   * **404, not 403.** A 403 confirms the file exists, which tells somebody
   * probing that they have found a real one. The same answer is given whether
   * the file is missing, theirs to see or not, or the viewer is anonymous.
   */
  const participantKey = isPrivateUpload(key, PARTICIPANT_UPLOAD_ROOTS);
  if (participantKey) {
    const viewer = await getServerUser().catch(() => null);
    if (!viewer || !(await viewerTakesPart(viewer.id, segments))) return new Response("Not found", { status: 404 });
  }

  /**
   * A participant key is looked for in the private directory first, then in
   * the public one, where files stored before the move still are. The
   * traversal guard below is re-anchored to whichever root is actually used.
   */
  let uploadDir = participantKey ? getPrivateUploadDir() : getUploadDir();
  if (participantKey) {
    try {
      await fs.access(path.resolve(path.join(uploadDir, ...segments)));
    } catch {
      // Not moved. The proxy and the check above have already closed the public copy to strangers.
      uploadDir = getUploadDir();
    }
  }
  const requestedPath = path.join(/* turbopackIgnore: true */ uploadDir, ...segments);
  const normalisedUploadDir = path.resolve(/* turbopackIgnore: true */ uploadDir);
  const normalisedRequested = path.resolve(/* turbopackIgnore: true */ requestedPath);

  // Path-traversal guard
  if (!normalisedRequested.startsWith(normalisedUploadDir + path.sep) && normalisedRequested !== normalisedUploadDir) {
    return new Response("Invalid path", { status: 400 });
  }

  const ext = path.extname(normalisedRequested).toLowerCase();
  const stat = await fs.stat(normalisedRequested).catch(() => null);
  if (!stat?.isFile()) {
    /**
     * Uploads live on the production server's disk, so in local dev the file
     * is simply not here. Fetch the live copy and STREAM IT, rather than
     * redirecting to it.
     *
     * The redirect this replaces looked right and broke every tutor photo in
     * local dev. `next/image` does not follow a redirect from the URL it was
     * given — its optimizer fetches the source, sees a 302 instead of image
     * bytes, and answers "The requested resource isn't a valid image". The
     * component's `onError` then falls back to the initials circle, so the
     * grid showed a wall of letters and the cause was invisible.
     *
     * Dev only — in production the file is on disk and this branch never runs.
     */
    if (process.env.NODE_ENV !== "production" && IMAGE_EXTENSIONS.has(ext)) {
      const upstream = `https://www.ibgram.com/api/media/${segments.map(encodeURIComponent).join("/")}`;
      try {
        const live = await fetch(upstream, { redirect: "follow", cache: "no-store" });
        if (live.ok && live.body) {
          return new Response(live.body, {
            status: 200,
            headers: {
              "Content-Type": live.headers.get("content-type") ?? "application/octet-stream",
              // Cached for the dev session: the same avatars are requested on
              // every grid render and each one is a round trip to production.
              "Cache-Control": "public, max-age=3600",
            },
          });
        }
      } catch {
        // Offline, or production is down. Fall through to the placeholder
        // below rather than failing the whole page for a missing picture.
      }
    }
    if (IMAGE_EXTENSIONS.has(ext)) {
      return new Response(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"><rect width="1" height="1" fill="transparent"/></svg>',
        {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml",
            "Cache-Control": "no-store",
          },
        },
      );
    }
    return new Response("Not found", { status: 404 });
  }

  const headers: Record<string, string> = {
    "Content-Type": MIME_BY_EXT[ext] ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    /**
     * An SVG is a page that can run script, served from our own origin.
     * Opened directly it downloads, and a browser that renders it anyway
     * gets a sandbox: an opaque origin with scripts off. `<img>` ignores
     * both headers, so embedding still works. Uploads refuse SVG now; this
     * covers the ones stored before that.
     */
    ...(ext === ".svg" ? { "Content-Disposition": "attachment", "Content-Security-Policy": "sandbox" } : {}),
    /**
     * A private file must never land in a shared cache: a CDN that saw one
     * authorised request would hand the copy to the next anonymous visitor
     * with the check never running again.
     *
     * A board picture may stay in the viewer's own browser for a day. Every
     * upload gets a new name, so a kept copy is never out of date, and without
     * one every screen would fetch a fifty-page PDF again whenever the board
     * is sent to it: on joining, on a reload, on every rejoin.
     */
    "Cache-Control": !participantKey
      ? "public, max-age=31536000, immutable"
      : segments[0] === "studio-board"
        ? "private, max-age=86400, immutable"
        : "private, no-store, max-age=0, must-revalidate",
  };

  const range = byteRange(request.headers.get("range"), stat.size);
  if (range === "invalid") {
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${stat.size}` } });
  }
  const { start, end } = range ?? { start: 0, end: stat.size - 1 };
  const body =
    stat.size === 0
      ? null
      : (Readable.toWeb(createReadStream(normalisedRequested, { start, end })) as unknown as ReadableStream<Uint8Array>);

  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...headers,
      "Content-Length": String(stat.size === 0 ? 0 : end - start + 1),
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${stat.size}` } : {}),
    },
  });
}
