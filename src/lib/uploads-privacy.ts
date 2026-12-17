/**
 * Which uploaded files are private.
 *
 * Pure — no fs, no Prisma, no request — so the rule that decides whether a
 * stranger may read somebody's identity document is a function with tests
 * rather than a condition buried in a route handler.
 *
 * ## The problem this exists to fix (G11)
 *
 * `UPLOAD_DIR` is `public/uploads`, so every uploaded file is ALSO a static
 * asset that Next serves with no authentication at `/uploads/<key>`. And
 * `/api/media/[...path]` — the handler that exists because Turbopack does not
 * reliably serve files written to `public/` after boot — had a path-traversal
 * guard and **no authentication at all**.
 *
 * So tutor and job application materials were reachable two ways, both
 * unauthenticated. Measured on the live database at the time of writing: 30
 * `JobApplication` rows, 29 with a `resumeUrl`, all 29 pointing at
 * `/uploads/tutor-applications/resumes/...`. Those are real people's CVs, and
 * the same folders hold identity documents.
 *
 * ## The rule, and why it is drawn here
 *
 * **Everything under `tutor-applications/` and `job-applications/` is private.**
 * Not just the `resumes/` subfolder — the whole tree. Three reasons:
 *
 *   1. A loose file sits directly in `job-applications/` today, named
 *      `...-Divij_Sharma_Resume.docx`. A rule scoped to `resumes/` would have
 *      left it served. The folder structure is not a reliable signal, so the
 *      ancestor is.
 *   2. An applicant's photo is not a published profile photo. Somebody who
 *      applied and was turned down should not have their picture served
 *      forever from a URL they cannot revoke.
 *   3. Erring the other way is cheap. A wrongly-private blog image renders a
 *      404 that somebody notices in minutes; a wrongly-public identity
 *      document is unrecoverable the moment it is fetched.
 *
 * A **published** tutor's photo lives in `tutors/` or `tutor-photos/` and stays
 * public, because it is on their public profile on purpose.
 */

/**
 * Path prefixes whose contents are private, matched on the first segment.
 *
 * Deliberately an allow-list of PRIVATE trees rather than of public ones: a
 * new folder added later is public by default, which is the behaviour every
 * existing caller already depends on. The cost is that a future sensitive
 * folder must be added here — which is why the list is exported and tested
 * rather than inlined into the route.
 */
export const PRIVATE_UPLOAD_ROOTS: readonly string[] = ["tutor-applications", "job-applications"];

/**
 * Roots readable by the people a file belongs to, as well as staff: chat
 * attachments (`chat/<conversation or thread id>/`), homework
 * (`homework/set/<class id>/`, `homework/in/<homework id>/<student id>/`) and
 * the pictures and PDF pages on a Studio board (`studio-board/<class id>/`).
 *
 * Those folders are built from database ids when the file is stored, so
 * `/api/media` can tell from the key whose it is. They were served to anyone
 * holding the URL, cached as public for a year, and still served after the
 * message was unsent or the account erased.
 */
export const PARTICIPANT_UPLOAD_ROOTS: readonly string[] = ["chat", "homework", "studio-board"];

/**
 * Normalise an upload key or URL to `folder/sub/file.ext`.
 *
 * Accepts every shape this codebase has stored over time, because the decision
 * must not depend on which era a row was written in:
 *
 *   /uploads/tutor-applications/resumes/x.pdf   (legacy static path)
 *   /api/media/tutor-applications/resumes/x.pdf (current route path)
 *   tutor-applications/resumes/x.pdf            (a bare key)
 *   https://host/uploads/tutor-applications/... (absolute)
 *
 * Returns null for anything that is not an internal upload — a Cloudinary URL,
 * for instance, which this rule does not govern.
 */
export function uploadKeyOf(input: string | null | undefined): string | null {
  if (!input || typeof input !== "string") return null;

  let value = input.trim();
  if (!value) return null;

  /**
   * Decode FIRST, and fail closed if it cannot be decoded.
   *
   * This function shipped without this and it was an unauthenticated
   * disclosure bug, not a theoretical one. `request.nextUrl.pathname` is not
   * percent-decoded — WHATWG `URL` preserves `%XX` — so
   * `/uploads/tutor%2Dapplications/resumes/cv.pdf` has a first segment of
   * `tutor%2Dapplications`, which matched no private root. The guard ran,
   * said "public", and Next's static file check then matched the DECODED
   * path and served the CV with no session.
   *
   * Worse, that only happens in production: the decoded-variant lookup in
   * Next's filesystem checker is gated on `!dev`, so `next dev` 404s the
   * encoded URL and the bug is invisible locally.
   *
   * `%2F`, `%5C`, `%2e%2e` and mixed-case `%2d` are all the same attack.
   * Decoding once here means every caller gets the same answer, and a
   * malformed escape throws rather than silently passing through.
   */
  try {
    value = decodeURIComponent(value);
  } catch {
    return null;
  }

  // Windows treats `\` as a path separator and `split("/")` does not, so a
  // backslashed key slipped past the root check and still resolved to the
  // private file. Normalise before anything looks at segments.
  value = value.split("\\").join("/");

  // Strip an origin if present. Only the path matters.
  const absolute = /^https?:\/\/[^/]+(\/.*)?$/i.exec(value);
  if (absolute) value = absolute[1] ?? "/";

  value = value.split("#")[0]!.split("?")[0]!;

  for (const prefix of ["/api/media/", "/uploads/", "api/media/", "uploads/"]) {
    if (value.startsWith(prefix)) {
      value = value.slice(prefix.length);
      break;
    }
  }

  value = value.replace(/^\/+/, "");
  if (!value) return null;

  /**
   * Refuse traversal outright rather than normalising it away.
   *
   * A key containing `..` has no legitimate shape, and "clean it up and carry
   * on" is how a traversal guard becomes a traversal bug. The caller treats
   * null as "not a key I will serve".
   */
  if (value.split("/").some((segment) => segment === ".." || segment === ".")) return null;

  return value;
}

/**
 * Does reading this file require an authenticated, authorised viewer?
 *
 * Takes the raw stored value, not a pre-parsed key, so every caller goes
 * through the same normalisation. A caller that parsed the path itself is a
 * caller that can parse it differently.
 */
export function isPrivateUpload(
  input: string | null | undefined,
  roots: readonly string[] = PRIVATE_UPLOAD_ROOTS,
): boolean {
  const key = uploadKeyOf(input);

  /**
   * An unreadable key is treated as private.
   *
   * Failing closed, which is the opposite of the choice made elsewhere in this
   * codebase for availability-shaped questions. The cost of a false positive
   * here is one file that does not render; the cost of a false negative is
   * somebody's passport. Those are not comparable, so the default is not
   * symmetrical either.
   */
  if (key === null) return true;

  const root = key.split("/")[0] ?? "";
  return roots.some((candidate) => root === candidate);
}

/** The console's document route: signed admin cookie, a capability, and a logged view before any byte. */
const DOCUMENT_ROUTE = "/admin/api/documents/";

/**
 * Where the console links a stored application document.
 *
 * Rows written before the document route existed still hold `/uploads/<key>`
 * or `/api/media/<key>`, and neither serves a private file any more — staff
 * read them only through `/admin/api/documents/<key>`. This rewrites those two
 * shapes, passes everything else through (a current link, a Cloudinary URL, a
 * public file), and returns null for a value it cannot read, so the console
 * shows no link rather than a guessed one.
 */
export function documentHrefOf(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (stored.startsWith(DOCUMENT_ROUTE)) return stored;
  const key = uploadKeyOf(stored);
  if (key === null) return null;
  if (!isPrivateUpload(key)) return stored;
  // Segment by segment: the route is a catch-all, and an encoded "/" would arrive as one segment.
  return `${DOCUMENT_ROUTE}${key.split("/").map(encodeURIComponent).join("/")}`;
}
