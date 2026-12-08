import { z } from "zod";
import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import { jsonNoStore, revalidateTutorSelfEdit } from "@/lib/cache/revalidation";
import { storedProfileVerdict } from "@/lib/tutor/publish-gate";

export const dynamic = "force-dynamic";

const schema = z.object({ hidden: z.boolean() });

/**
 * Tutor-controlled visibility. Every public surface (the directory, the profile
 * page, booking creation, the sitemap) filters on status "active" + approved, so
 * flipping to "paused" removes the tutor from the site without touching approval.
 */
export async function POST(request: Request) {
  const user = await getServerUser();
  if (!user || user.accountType !== "tutor") return jsonNoStore({ error: "Not allowed." }, { status: 403 });

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: "Send { hidden: true | false }." }, { status: 400 });

  const tutor = await prisma.tutor.findFirst({
    where: { userId: user.id, deletedAt: null },
    select: { id: true, slug: true, status: true, approved: true },
  });
  if (!tutor) return jsonNoStore({ error: "Create your tutor profile first." }, { status: 404 });
  if (!tutor.approved) {
    return jsonNoStore({ error: "Your profile is still waiting for approval, so it is not public yet." }, { status: 409 });
  }
  // An archived (rejected) profile is not the tutor's to unhide.
  if (tutor.status === "archived") {
    return jsonNoStore({ error: "This profile is archived. Contact the IB Gram team." }, { status: 409 });
  }
  // Draft is the team's to publish, never the tutor's to flip to live.
  if (tutor.status === "draft") {
    return jsonNoStore(
      { error: "Your profile is not published yet. The IB Gram team publishes it once it has been reviewed." },
      { status: 409 },
    );
  }

  const outcome = parsed.data.hidden ? await hide(tutor.id, user.id) : await show(tutor, user.id);
  if ("error" in outcome) return jsonNoStore({ error: outcome.error }, { status: 409 });
  // Only a flip changes what the public sees: hiding a live profile, or showing a hidden one.
  if (outcome.changed) revalidateTutorSelfEdit(user.id, tutor);

  return jsonNoStore({ hidden: parsed.data.hidden });
}

/** Written when the tutor hides themselves. The ONLY pause a tutor may lift. */
const SELF_HIDE = "tutor.self_hide";
const SELF_SHOW = "tutor.self_show";

/**
 * Staff actions that set `Tutor.status`. Any of them after the tutor's own
 * hide means the status is now the team's decision. `tutor.update` is the
 * console editor before it wrote `tutor.pause` itself, so it counts only when
 * its `fields` include `status`.
 */
const STAFF_STATUS_ACTIONS = [
  "tutor.pause",
  "tutor.resume",
  "tutor.status",
  "tutor.verify",
  "tutor.reject",
  "tutor.verified",
  // The tutors list's in-place status cell (inline-edit.ts audits `inline.<key>`).
  "inline.tutor.status",
];

type Outcome = { changed: boolean } | { error: string };

const TEAM_PAUSE = "Your profile was paused by the IB Gram team. Message them to resume it.";

/**
 * Active to paused, and nothing else. Hiding a profile that is already paused
 * records nothing: otherwise a tutor paused by the team could stamp a fresh
 * self-hide over the team's pause and then lift it.
 */
async function hide(tutorId: string, userId: string): Promise<Outcome> {
  return prisma.$transaction(async (tx) => {
    const moved = await tx.tutor.updateMany({ where: { id: tutorId, status: "active" }, data: { status: "paused" } });
    if (moved.count === 0) return { changed: false };
    await tx.auditLog.create({
      data: {
        actorId: userId,
        action: SELF_HIDE,
        entityType: "Tutor",
        entityId: tutorId,
        beforeJson: { status: "active" },
        afterJson: { status: "paused" },
      },
    });
    return { changed: true };
  });
}

/**
 * Paused to active — only when the pause is the tutor's own and nothing the
 * team did since has touched the status, and only for a profile complete
 * enough to publish. The row is locked first, so a team pause landing at the
 * same moment either waits for this or is seen by it.
 */
async function show(tutor: { id: string; slug: string }, userId: string): Promise<Outcome> {
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status"::text AS "status" FROM "Tutor" WHERE "id" = ${tutor.id} FOR UPDATE
    `;
    if (!row || row.status === "active") return { changed: false };
    if (row.status !== "paused") return { error: TEAM_PAUSE };

    const own = await tx.auditLog.findFirst({
      where: { entityType: "Tutor", entityId: tutor.id, action: SELF_HIDE },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    if (!own) return { error: TEAM_PAUSE };

    const since = { gte: own.createdAt };
    const staff = await tx.auditLog.findFirst({
      where: {
        entityType: "Tutor",
        // The editor audited under whatever its URL held, id or slug.
        entityId: { in: [tutor.id, tutor.slug] },
        createdAt: since,
        OR: [
          { action: { in: STAFF_STATUS_ACTIONS } },
          { action: "tutor.update", metadata: { path: ["fields"], array_contains: ["status"] } },
        ],
      },
      select: { id: true },
    });
    // A bulk status change writes its per-tutor row in the same transaction as
    // the change; an undone one is marked "restored" and no longer counts.
    const bulk = staff
      ? null
      : await tx.bulkOperationRow.findFirst({
          where: { entityType: "Tutor", entityId: tutor.id, status: "ok", createdAt: since },
          select: { id: true },
        });
    if (staff || bulk) return { error: TEAM_PAUSE };

    const verdict = await storedProfileVerdict(tx, tutor.id);
    if (!verdict?.canPublish) {
      return {
        error: `Your profile needs a little more before it can go live again. ${verdict?.summary ?? ""}`.trim(),
      };
    }

    await tx.tutor.update({ where: { id: tutor.id }, data: { status: "active" } });
    await tx.auditLog.create({
      data: {
        actorId: userId,
        action: SELF_SHOW,
        entityType: "Tutor",
        entityId: tutor.id,
        beforeJson: { status: "paused" },
        afterJson: { status: "active" },
      },
    });
    return { changed: true };
  });
}
