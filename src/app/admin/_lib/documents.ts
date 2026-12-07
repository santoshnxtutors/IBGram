import "server-only";

import { promises as fs } from "node:fs";
import path from "node:path";

import { prisma } from "@/lib/db";
import { getStaffContext, isMissingTableError } from "./access";

/**
 * Private documents: resumes, ID scans, degree certificates, applicant photos.
 *
 * These used to be written into `public/uploads/...`, which Next serves
 * statically with no session check — anybody holding (or guessing) a URL could
 * read a candidate's passport scan, and nothing recorded that they had. They
 * now live outside `public/` and are reachable only through
 * `/admin/api/documents/<key>`, which holds a capability and logs the view.
 *
 * `storage/private` is repeated verbatim in
 * scripts/documents/migrate-private-uploads.mjs: that script is plain Node and
 * must not import this module, because `server-only` throws outside a request.
 * Change one, change the other.
 */
import { PRIVATE_ROOT } from "@/lib/documents/private-root";
export { PRIVATE_ROOT };

/**
 * The only characters our own upload naming can produce.
 *
 * `src/app/api/jobs/[slug]/applications/route.ts` and
 * `src/app/api/tutor-applications/route.ts` both build a name as
 * `<timestamp>-<uuid>-<filename sanitised to [a-zA-Z0-9._-]>`, so an
 * allow-list is strictly stronger here than enumerating the attacks — and the
 * key arrives from a URL, where a traversal reads any file this process can
 * open.
 */
const SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Longer than any key we generate; stops a pathological input reaching the fs. */
const MAX_KEY_LENGTH = 1024;

/**
 * Turn a storage key into an absolute path under PRIVATE_ROOT, or null.
 *
 * Null for every rejection on purpose: the caller answers 404 either way, so
 * distinguishing "bad key" from "no such file" would only tell a prober which
 * of their guesses was well-formed.
 */
export function resolveStorageKey(key: string): string | null {
  if (typeof key !== "string") return null;
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) return null;

  // A null byte truncates the path inside some native fs calls, so "a.pdf\0.png"
  // can read "a.pdf" past an extension check. Backslashes are a path separator
  // on Windows, where "..\\.." would traverse while passing a "/"-only split.
  // A literal "%" cannot occur in a key we generate, and allowing one invites a
  // second decoding pass somewhere up the stack turning "%2e%2e" back into "..".
  if (key.includes("\0") || key.includes("\\") || key.includes("%")) return null;

  // "/etc/passwd", "C:/Windows/..." — never joined relative to the root.
  if (path.isAbsolute(key)) return null;

  const segments = key.split("/");
  for (const segment of segments) {
    // Empty catches a leading, trailing or doubled slash; "." and ".." are
    // rejected explicitly because both pass the allow-list above.
    if (segment === "" || segment === "." || segment === "..") return null;
    if (!SEGMENT.test(segment)) return null;
  }

  const resolved = path.resolve(PRIVATE_ROOT, ...segments);

  // Belt to the allow-list's braces. Containment of the *resolved* path is the
  // property that actually matters, so it is asserted rather than inferred.
  const relative = path.relative(PRIVATE_ROOT, resolved);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return null;

  return resolved;
}

/**
 * Extension -> content type. The database's stored `mimeType` is deliberately
 * not used for the response header: that value came from the uploader's own
 * browser, and a chosen `text/html` served from our origin is stored XSS.
 * Nothing in this list renders as a document in the browser.
 */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export const FALLBACK_MIME_TYPE = "application/octet-stream";

export function mimeTypeForKey(key: string): string {
  const extension = path.extname(key).toLowerCase();
  // Object.hasOwn, not a plain read: the extension derives from a browser-
  // supplied string, and `record["__proto__"]` hands back Object.prototype.
  return Object.hasOwn(MIME_BY_EXTENSION, extension)
    ? MIME_BY_EXTENSION[extension]!
    : FALLBACK_MIME_TYPE;
}

/**
 * Make a filename safe to interpolate into a Content-Disposition header.
 *
 * The name is whatever the applicant called their file. A `"` closes the
 * header's quoted-string early and a CR/LF starts a header of the attacker's
 * choosing, so everything outside printable ASCII goes, along with the quote
 * and the backslash that could escape one.
 */
export function sanitiseFilenameForHeader(filename: string, fallback = "document"): string {
  const cleaned = (typeof filename === "string" ? filename : "")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/["\\]/g, "")
    .trim();
  return cleaned || fallback;
}

export type PrivateDocument = {
  body: Buffer;
  mimeType: string;
  filename: string;
  sizeBytes: number;
};

/** Read a private document, or null if the key is bad or the file is not there. */
export async function readDocument(key: string): Promise<PrivateDocument | null> {
  const absolute = resolveStorageKey(key);
  if (!absolute) return null;

  try {
    // realpath on both sides, because the key check above can only police the
    // *name*: a symlink planted anywhere along the path — including a symlinked
    // directory halfway up — resolves outside the root while every segment
    // still looks ordinary. Comparing the resolved-through-links paths is the
    // only check that catches that.
    const [realRoot, realPath] = await Promise.all([fs.realpath(PRIVATE_ROOT), fs.realpath(absolute)]);
    const relative = path.relative(realRoot, realPath);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return null;

    const stat = await fs.lstat(realPath);
    // Not a directory, a fifo or a device — reading one of those either hangs
    // the request or returns something that is not a document.
    if (!stat.isFile()) return null;

    const body = await fs.readFile(realPath);
    return {
      body,
      mimeType: mimeTypeForKey(key),
      filename: sanitiseFilenameForHeader(path.basename(key)),
      // From the bytes actually read, not from stat: a Content-Length that
      // disagrees with the body truncates or hangs the response.
      sizeBytes: body.byteLength,
    };
  } catch {
    // ENOENT, EACCES, ELOOP — all of them mean "no document here".
    return null;
  }
}

/** A document view that could not be recorded. The caller must refuse the read. */
export class DocumentViewNotLoggedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentViewNotLoggedError";
  }
}

/**
 * Which TutorVerification, if any, this key belongs to.
 *
 * Returns null while the Phase 3 tables are still unmigrated, so deploying this
 * route before the migration serves job-application resumes correctly instead
 * of 500ing every request. Narrowed to P2021/42P01 by `isMissingTableError`:
 * any other database failure must propagate, because silently treating it as
 * "not a verification document" would drop the `tutors.verify` requirement.
 */
export async function findVerificationByKey(
  key: string,
): Promise<{ id: string; tutorId: string; status: string } | null> {
  if (!resolveStorageKey(key)) return null;
  try {
    return await prisma.tutorVerification.findFirst({
      where: { storageKey: key },
      select: { id: true, tutorId: true, status: true },
    });
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

/**
 * Record that somebody opened a private document.
 *
 * This throws when the view cannot be written, and the route turns that into a
 * 404. That is the deliberate inversion of how the rest of the logging in this
 * console behaves — `recordActivity` and `recordAccess` swallow their own
 * failures so telemetry can never break a page. A document view is not
 * telemetry: an unlogged look at someone's passport scan is precisely the thing
 * this route was built to make impossible, so failing closed is correct even
 * though it means a database blip hides a resume for a minute.
 */
export async function recordDocumentView(input: {
  /** Null for a document with no TutorVerification row (e.g. a job-application resume). */
  verificationId: string | null;
  key: string;
  reason?: string | null;
}): Promise<void> {
  const ctx = await getStaffContext();
  if (!ctx) {
    throw new DocumentViewNotLoggedError("No staff context; refusing to serve a private document.");
  }

  const reason = input.reason?.trim() || null;

  try {
    if (input.verificationId) {
      await prisma.documentView.create({
        data: {
          verificationId: input.verificationId,
          // DocumentView.staffId carries no foreign key, so the cutover owner's
          // `env:` id is stored as-is rather than dropped — the alternative is
          // the one account holding every capability reading documents
          // untraceably, which is the opposite of the point.
          staffId: ctx.staffId,
          staffLabel: ctx.username,
          reason,
          ipAddress: ctx.ip,
          userAgent: ctx.userAgent,
        },
      });
      return;
    }

    // DocumentView.verificationId is a required foreign key, so a resume that
    // belongs to a JobApplication cannot go in that table. It is recorded on
    // ActivityLog instead — written directly rather than via
    // `audit.recordActivity`, because that helper catches its own errors and
    // this call has to be able to fail.
    await prisma.activityLog.create({
      data: {
        // Stored verbatim, `env:` prefix and all. ActivityLog declares no
        // relation on either column, so there is no foreign key to violate —
        // and `audit.recordActivity` nulls these defensively, which for a
        // document view would mean the one account holding every capability
        // during the cutover reads resumes with no actor on the log line.
        staffId: ctx.staffId,
        userId: ctx.userId,
        path: `/admin/api/documents/${input.key}`,
        entityType: "PrivateDocument",
        entityId: input.key,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
      },
    });
  } catch (error) {
    throw new DocumentViewNotLoggedError(
      `Could not record a view of ${input.key}: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
}
