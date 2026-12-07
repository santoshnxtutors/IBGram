import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import { jsonNoStore, revalidateTutorSelfEdit } from "@/lib/cache/revalidation";

export const dynamic = "force-dynamic";

/**
 * Called by the tutor profile form after a save, so a published tutor's edits
 * (and a changed profile link) show on the public site without waiting for the
 * cache window.
 *
 * Only a public profile (active and approved) is on any page. A draft from
 * a fresh sign-up used to purge the whole site here, on demand, from any
 * tutor account.
 */
export async function POST() {
  const user = await getServerUser();
  if (!user || user.accountType !== "tutor") return jsonNoStore({ error: "Not allowed." }, { status: 403 });

  const tutor = await prisma.tutor.findUnique({
    where: { userId: user.id },
    select: { id: true, slug: true, status: true, approved: true, deletedAt: true },
  });
  if (tutor && tutor.status === "active" && tutor.approved && !tutor.deletedAt) {
    revalidateTutorSelfEdit(user.id, tutor);
  }
  return jsonNoStore({ ok: true });
}
