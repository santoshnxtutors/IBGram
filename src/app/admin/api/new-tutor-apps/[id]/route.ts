import { promises as fs } from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { resolveStorageKey } from "../../../_lib/documents";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { TUTOR_APPLICATION_TITLE } from "@/lib/tutor-applications";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

/**
 * Deletes one tutor application and its uploaded files.
 *
 * The where-clause pins jobId null + the tutor title so this endpoint can never
 * be used to delete an application to a real job posting, whatever id is passed.
 */
const DOCUMENT_ROUTE_PREFIX = "/admin/api/documents/";

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("tutors.edit");
  if (isResponse(ctx)) return ctx;
  // Asked before any file is unlinked: the CV and photo go first.
  const reason = await requireReason(request);
  if (isResponse(reason)) return reason;

  const { id } = await params;
  const application = await prisma.jobApplication.findFirst({
    where: { id, jobId: null, jobTitleSnapshot: TUTOR_APPLICATION_TITLE },
    select: { id: true, resumeUrl: true, photoUrl: true },
  });
  if (!application) return jsonNoStore({ error: "Not found" }, { status: 404 });

  // Two storage layouts exist, so deleting an application must handle both:
  //
  //   /admin/api/documents/<key>  — the current, private one under storage/
  //   /uploads/<path>             — the old public one, for rows written
  //                                 before the documents route existed
  //
  // Handling only the old shape left the private file behind as an orphan:
  // the row went, the scan of somebody's ID did not. A private orphan is worse
  // than a public one, because nothing is listing it any more.
  for (const url of [application.resumeUrl, application.photoUrl]) {
    if (!url) continue;

    if (url.startsWith(DOCUMENT_ROUTE_PREFIX)) {
      // resolveStorageKey re-validates the key, so a malformed stored value
      // cannot make this unlink a path outside the private root.
      const absolute = resolveStorageKey(url.slice(DOCUMENT_ROUTE_PREFIX.length));
      if (absolute) {
        await fs.unlink(absolute).catch(() => {
          // ignore — the file may already be gone
        });
      }
      continue;
    }

    if (url.startsWith("/uploads/")) {
      await fs.unlink(path.join(process.cwd(), "public", url.replace(/^\//, ""))).catch(() => {
        // ignore — the file may already be gone
      });
    }
  }

  await mutateAs(ctx, {
    action: "tutorApplication.delete",
    entityType: "JobApplication",
    entityId: application.id,
    reason,
    destructive: true,
    before: application,
    run: (tx) => tx.jobApplication.delete({ where: { id: application.id } }),
  });
  return jsonNoStore({ ok: true });
}
