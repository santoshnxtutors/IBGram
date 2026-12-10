import "server-only";

import { promises as fs } from "node:fs";
import path from "node:path";

import { PRIVATE_ROOT } from "@/lib/documents/private-root";

/**
 * Reading a file out of `storage/private`: key validation, content type, and
 * the header-safe filename. No session, capability or logging here — every
 * caller authorises the read and records it in its own way (the admin console
 * by capability, a tutor's own documents by ownership). Moved verbatim from
 * src/app/admin/_lib/documents.ts, which re-exports it, so tutor routes no
 * longer reach into the admin console's internals.
 */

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
