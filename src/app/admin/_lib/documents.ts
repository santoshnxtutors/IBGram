import "server-only";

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

export {
  FALLBACK_MIME_TYPE,
  mimeTypeForKey,
  readDocument,
  resolveStorageKey,
  sanitiseFilenameForHeader,
  type PrivateDocument,
} from "@/lib/documents/private-documents";
import { resolveStorageKey } from "@/lib/documents/private-documents";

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
