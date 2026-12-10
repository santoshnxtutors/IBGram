import "server-only";

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { getAffectedPathsForTutor } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets } from "@/lib/cache/revalidation";
import { storedProfileVerdict } from "@/lib/tutor/publish-gate";
import { TUTOR_REACH_CACHE_TAG } from "@/lib/cms/tutor-reach";

import { isMissingTableError, requireCapability, requireConfirmed, type StaffContext } from "./access";
import { mutate, mutateAs } from "./audit";
import { outranks } from "./capabilities";
import { inTerritory } from "./record-scope";
import { scopeWhere, withScope } from "./scope";
import { assertMayManage, StaffError } from "./staff";

/**
 * Account control: pause, sign out, delete recoverably, restore, erase.
 *
 * ## Why this file exists
 *
 * `DELETE /admin/api/accounts/[id]` calls `deleteUserAccount()`, which is a
 * **hard** delete: it removes the `User` row and, for a tutor, the `Tutor` row
 * too. Postgres then cascades. What that destroys today, in one request, with
 * no backup:
 *
 *   via `User` (Cascade)  — Session, RefreshToken, PasswordResetToken,
 *     UserRole, StudentProfile, StaffMember, DemoBooking (as student and as
 *     tutor), DemoRequest (as student), Conversation (both sides) and every
 *     Message in them, LoginAttempt, FamilyMember, ConsentRecord.
 *   via `Tutor` (Cascade) — TutorProfile, TutorSubject, TutorCurriculum,
 *     TutorLocation, TutorAvailability, TutorAsset, TutorReview,
 *     TutorReachPage (whole SEO landing pages, bodies and all),
 *     TutorVerification + DocumentView, TutorQuality, DemoRequest (as tutor).
 *   SetNull, so the row survives but stops pointing at a person — AuditLog
 *     .actorId, Asset, CsvImport, GeneratedPage (created/updated/approved/
 *     published by), PageRevision, PagePublishLog, PageGenerationJob,
 *     CanonicalRule, RedirectRule, LoginAttempt.userId.
 *   And `fs.unlink` on the avatar files, off-transaction and unrecoverable.
 *
 * The only thing kept is one AuditLog row holding `{ accountType,
 * hadTutorProfile, deletedBy }` — no name, no slug, no subjects, nothing you
 * could rebuild from. That is why the last accidental deletion had to be
 * reassembled by hand out of `Payment` rows and the git history of the sitemap.
 *
 * Note that `DELETE /admin/api/tutors/[id]` already sets `deletedAt`, so the
 * two admin delete buttons do fundamentally different things. This module is
 * the recoverable path, with the snapshot and the window those routes lack.
 *
 * ## The shape of a soft delete here
 *
 * `deletedAt` alone is what suppresses the record: every public tutor query
 * filters `{ deletedAt: null, status: "active", approved: true }`, and every
 * user lookup filters `{ deletedAt: null }`. So this module deliberately does
 * **not** also rewrite `Tutor.status` / `User.status`. Rewriting them would
 * mean restore had to guess the value to put back, and a restore that guesses
 * is how a paused tutor comes back live. Clearing one timestamp is lossless.
 *
 * The slug is the exception: it is `@unique`, and a soft-deleted row holding
 * `/tutor/priya-sharma/` hostage for thirty days blocks re-onboarding. So the
 * slug is parked under a prefix that frees the original, and restore puts it
 * back — or refuses, out loud, if somebody has taken it meanwhile.
 */

export const RECOVERY_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

/** The action name, shared by the writer and by the erase that redacts it. */
export const SOFT_DELETE_ACTION = "tutor.soft-delete";

/**
 * A refusal an operator is meant to read — "the window lapsed on 9 November",
 * not a stack trace. `account-actions.ts` turns these into `{ error }`;
 * anything else is a genuine fault and keeps throwing.
 */
export class AccountControlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountControlError";
  }
}

/* -------------------------------------------------------------------------- */
/* Pure helpers — no clock of their own, so a caller can be deterministic      */
/* -------------------------------------------------------------------------- */

export function lapsesAt(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + RECOVERY_WINDOW_DAYS * DAY_MS);
}

/** Whole days left, 0 or negative once the window has closed. */
export function daysRemaining(deletedAt: Date, now: Date = new Date()): number {
  return Math.ceil((lapsesAt(deletedAt).getTime() - now.getTime()) / DAY_MS);
}

/**
 * The date named in a refusal. Fixed to IST because the team reads it against
 * their own working day, and "lapsed on 9 November" must not be off by one for
 * a delete made at 23:30 local time.
 */
const LAPSE_DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Asia/Kolkata",
});

export function formatLapseDate(deletedAt: Date): string {
  return LAPSE_DATE.format(lapsesAt(deletedAt));
}

/**
 * `deleted-<epochMs>-<slug>`.
 *
 * The timestamp is in the parked slug rather than only in `deletedAt` so the
 * original is recoverable from the row itself, without reading back an audit
 * row somebody may have pruned.
 *
 * ponytail: parsed back by regex, so a live tutor slug that genuinely began
 * `deleted-<digits>-` would be mis-read on restore. None exists and none would
 * pass review; a dedicated `parkedSlug` column is the upgrade if one appears.
 */
const PARKED_SLUG = /^deleted-\d+-(.+)$/;

export function parkSlug(slug: string, at: Date): string {
  return `deleted-${at.getTime()}-${slug}`;
}

/** The slug a parked row would be restored to. A live slug passes through. */
export function restorableSlug(slug: string): string {
  return PARKED_SLUG.exec(slug)?.[1] ?? slug;
}

/* -------------------------------------------------------------------------- */
/* Shared pieces                                                              */
/* -------------------------------------------------------------------------- */

/** Prisma's transaction client, as `mutate()` hands it to `run`. */
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * The transaction budget for the two multi-table writes here. The 5s default
 * is enough in practice; 20s matches what `PATCH /admin/api/tutors/[id]`
 * already uses for comparable work, so a slow-but-fine delete under load fails
 * as a slow request rather than as a P2028 the operator cannot interpret.
 */
const LONG_TX = { timeout: 20_000, maxWait: 20_000 } as const;

/**
 * Every live credential for one person.
 *
 * Both tables, deliberately: revoking `Session` alone leaves the refresh token
 * able to mint a new one, which would make "force sign-out" a claim the system
 * does not honour.
 */
async function revokeCredentials(tx: Tx, userId: string, at: Date) {
  const [sessions, refreshTokens] = await Promise.all([
    tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: at } }),
    tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: at } }),
  ]);
  return { sessions: sessions.count, refreshTokens: refreshTokens.count };
}

/** A login that can reach the console must not be closed from the people screens. */
const STAFF_SELECT = {
  id: true,
  email: true,
  username: true,
  status: true,
  deletedAt: true,
  staffMember: { select: { id: true } },
  roles: { select: { role: { select: { name: true } } } },
} as const;

type OwnerRow = {
  staffMember: { id: string } | null;
  roles: Array<{ role: { name: string } }>;
};

/**
 * Public signups carry only the "viewer" role; anything else, or a StaffMember
 * row, means a console account. Same rule `deleteUserAccount` already applies
 * — closing a staff login from here would lock a colleague out of the admin,
 * because the access gate resolves staff with `{ deletedAt: null }`.
 */
function isStaffLogin(owner: OwnerRow): boolean {
  return Boolean(owner.staffMember) || owner.roles.some((entry) => entry.role.name !== "viewer");
}

/**
 * Purge the public pages a tutor appeared on.
 *
 * Swallowed on failure, and run after the transaction commits: a cache purge
 * is not part of the delete. `revalidatePath` also throws outside a request
 * scope, and a delete made from a script or asserted in a unit test must not
 * fail because of it.
 */
function purgeTutorPages(tutor: { id: string; slug: string }, reachPagesChanged = false): void {
  try {
    const targets = getAffectedPathsForTutor(tutor);
    // Reach pages are not in that path list — they are cached under their own
    // tag with a 120s TTL, and the admin's own tutor-reach routes purge it the
    // same way after every edit.
    applyRevalidationTargets(
      reachPagesChanged ? { ...targets, tags: [...targets.tags, TUTOR_REACH_CACHE_TAG] } : targets,
    );
  } catch {
    // Pages expire on their own; the row is already correct.
  }
}

/* -------------------------------------------------------------------------- */
/* The snapshot                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Everything needed to rebuild a tutor by hand.
 *
 * Read before the transaction rather than inside it, because the two Phase 3
 * tables are fetched under `isMissingTableError` and a failed statement poisons
 * an open Postgres transaction — a `try`/`catch` around a query *inside* the
 * transaction would abort the delete, not survive it. Nothing is lost by
 * reading a moment early: the snapshot is insurance against a later cascade,
 * and the transaction re-checks that the row is still undeleted before writing.
 */
async function readTutorSnapshot(tutorId: string) {
  const tutor = await prisma.tutor.findFirst({
    where: { OR: [{ id: tutorId }, { slug: tutorId }] },
    include: {
      profile: true,
      subjects: true,
      curriculums: true,
      locations: true,
      availability: true,
      assets: true,
      reviews: true,
      reachPages: true,
      demoRequests: true,
      owner: { select: STAFF_SELECT },
    },
  });
  if (!tutor) return null;

  // TutorVerification and TutorQuality land with the Phase 3 migration. Read
  // separately so a console running ahead of its database still deletes
  // recoverably instead of 500ing — the lesson from the gate that read an
  // unmigrated table and took every admin page down with it.
  let verifications: unknown[] = [];
  let quality: unknown = null;
  try {
    [verifications, quality] = await Promise.all([
      prisma.tutorVerification.findMany({ where: { tutorId: tutor.id } }),
      prisma.tutorQuality.findUnique({ where: { tutorId: tutor.id } }),
    ]);
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }

  const { owner, ...tutorRow } = tutor;
  return {
    tutor: tutorRow,
    owner,
    verifications,
    quality,
    /** Enough to tell a thin snapshot from a complete one at a glance. */
    counts: {
      subjects: tutor.subjects.length,
      curriculums: tutor.curriculums.length,
      locations: tutor.locations.length,
      availability: tutor.availability.length,
      assets: tutor.assets.length,
      reviews: tutor.reviews.length,
      reachPages: tutor.reachPages.length,
      demoRequests: tutor.demoRequests.length,
      verifications: verifications.length,
      profile: tutor.profile ? 1 : 0,
      quality: quality ? 1 : 0,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Soft delete                                                                */
/* -------------------------------------------------------------------------- */

export type SoftDeleteResult = {
  tutorId: string;
  /** The slug restore will put back. */
  slug: string;
  parkedSlug: string;
  userId: string | null;
  deletedAt: Date;
  lapsesAt: Date;
  revoked: { sessions: number; refreshTokens: number };
  /** Reach pages taken down, which restore will put back. */
  unpublishedPages: number;
};

/**
 * Delete a tutor recoverably: `deletedAt` on the tutor and on its linked login,
 * the slug parked, every credential revoked, and a full snapshot of the tutor
 * and its nine related tables on the audit row — so a restore is possible even
 * if something later cascades the children away.
 */
export async function softDeleteTutor(input: {
  tutorId: string;
  reason: string;
}): Promise<SoftDeleteResult> {
  const ctx = await requireConfirmed("tutors.edit", input.reason);

  // Outside the territory reads exactly like a tutor who does not exist.
  const snapshot = (await inTerritory(ctx, "tutor", input.tutorId)) ? await readTutorSnapshot(input.tutorId) : null;
  if (!snapshot) throw new AccountControlError(`No tutor found for "${input.tutorId}".`);
  if (snapshot.tutor.deletedAt) {
    throw new AccountControlError(
      `${snapshot.tutor.displayName} is already deleted, and is restorable until ${formatLapseDate(
        snapshot.tutor.deletedAt,
      )}.`,
    );
  }
  if (snapshot.owner && isStaffLogin(snapshot.owner)) {
    throw new AccountControlError(
      `${snapshot.tutor.displayName}'s login is a staff account. Remove their staff access first, on the access screen — closing it from here would lock them out of the console.`,
    );
  }

  const tutorId = snapshot.tutor.id;
  const slug = snapshot.tutor.slug;
  const userId = snapshot.owner?.id ?? null;
  const now = new Date();
  const parkedSlug = parkSlug(slug, now);

  /**
   * The tutor's own SEO landing pages have to come down too.
   *
   * `getTutorReachPageBySlug` in src/lib/cms/tutor-reach.ts serves a page on
   * `TutorReachPage.status === "published"` alone — it never looks at
   * `tutor.deletedAt`. The hard delete got away with that because the cascade
   * removed the rows; a soft delete would leave "IB DP Maths Home Tutor —
   * Priya Sharma" live on a deleted tutor. So the published ones are drafted,
   * and the exact set is recorded so restore republishes those and nothing
   * else: a page an editor had deliberately unpublished before the delete must
   * not come back published.
   */
  const publishedReachPageIds = snapshot.tutor.reachPages
    .filter((page) => page.status === "published")
    .map((page) => page.id);

  const result = await mutate({
    action: SOFT_DELETE_ACTION,
    entityType: "Tutor",
    entityId: tutorId,
    reason: input.reason,
    before: snapshot,
    after: {
      tutor: { id: tutorId, slug: parkedSlug, deletedAt: now },
      owner: userId ? { id: userId, deletedAt: now } : null,
    },
    metadata: {
      recoverableUntil: lapsesAt(now).toISOString(),
      recoveryWindowDays: RECOVERY_WINDOW_DAYS,
      originalSlug: slug,
      snapshotCounts: snapshot.counts,
      unpublishedReachPageIds: publishedReachPageIds,
    },
    transaction: LONG_TX,
    run: async (tx) => {
      // Scoped to `deletedAt: null` so a concurrent delete loses the race here
      // rather than writing a second audit row for a delete that already
      // happened; count 0 rolls the whole transaction back.
      const claimed = await tx.tutor.updateMany({
        where: { id: tutorId, deletedAt: null },
        data: { deletedAt: now, slug: parkedSlug },
      });
      if (claimed.count === 0) {
        throw new AccountControlError(
          `${snapshot.tutor.displayName} was deleted by someone else a moment ago. Reload the record.`,
        );
      }

      if (publishedReachPageIds.length > 0) {
        await tx.tutorReachPage.updateMany({
          where: { tutorId, id: { in: publishedReachPageIds } },
          data: { status: "draft" },
        });
      }

      if (!userId) return { revoked: { sessions: 0, refreshTokens: 0 } };

      await tx.user.update({ where: { id: userId }, data: { deletedAt: now } });
      // A deleted tutor holding a live session would keep reaching their own
      // dashboard, so the credentials go in the same transaction as the delete.
      return { revoked: await revokeCredentials(tx, userId, now) };
    },
  });

  purgeTutorPages({ id: tutorId, slug }, publishedReachPageIds.length > 0);

  return {
    tutorId,
    slug,
    parkedSlug,
    userId,
    deletedAt: now,
    lapsesAt: lapsesAt(now),
    revoked: result.revoked,
    unpublishedPages: publishedReachPageIds.length,
  };
}

/* -------------------------------------------------------------------------- */
/* Restore                                                                    */
/* -------------------------------------------------------------------------- */

export type RestoreResult = {
  tutorId: string;
  slug: string;
  userId: string | null;
  republishedPages: number;
  /** True when the delete's record is gone, so pages stayed drafted. */
  pagesUnknown: boolean;
};

/**
 * The reach pages the matching soft delete took down.
 *
 * Read from that delete's own audit metadata, which is the only place the
 * exact set is recorded — `TutorReachPage` has no column that distinguishes
 * "drafted by the delete" from "drafted by an editor last week". Validated as
 * a list of strings and then scoped to this tutor in the `updateMany`, so even
 * a hand-edited audit row cannot republish somebody else's page.
 */
async function pagesToRepublish(tutorId: string): Promise<string[] | null> {
  const record = await prisma.auditLog.findFirst({
    where: { action: SOFT_DELETE_ACTION, entityType: "Tutor", entityId: tutorId },
    orderBy: { createdAt: "desc" },
    select: { metadata: true },
  });
  const metadata = record?.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  // `Object.hasOwn`, not a plain read: this is a JSON blob, and `["__proto__"]`
  // on one answers with Object.prototype rather than undefined.
  if (!Object.hasOwn(metadata, "unpublishedReachPageIds")) return null;
  const ids = (metadata as Record<string, unknown>).unpublishedReachPageIds;
  if (!Array.isArray(ids)) return null;
  return ids.filter((id): id is string => typeof id === "string" && id.length > 0);
}

/**
 * Put a soft-deleted tutor back, inside the window.
 *
 * Refuses rather than renames when the slug has been taken since: coming back
 * on a different URL silently breaks every link and every sitemap entry that
 * pointed at the old one, and the operator is the only one who can decide
 * which tutor should own it.
 */
export async function restoreTutor(input: {
  tutorId: string;
  reason: string;
  now?: Date;
}): Promise<RestoreResult> {
  const ctx = await requireConfirmed("tutors.edit", input.reason);
  const now = input.now ?? new Date();

  const tutor = (await inTerritory(ctx, "tutor", input.tutorId))
    ? await prisma.tutor.findFirst({
        where: { OR: [{ id: input.tutorId }, { slug: input.tutorId }] },
        select: { id: true, slug: true, displayName: true, deletedAt: true, userId: true },
      })
    : null;
  if (!tutor) throw new AccountControlError(`No tutor found for "${input.tutorId}".`);
  if (!tutor.deletedAt) {
    throw new AccountControlError(`${tutor.displayName} is not deleted, so there is nothing to restore.`);
  }
  // The name eraseAccountAs writes. An erase restamps deletedAt, so without
  // this the redacted shell would look restorable for another 30 days.
  if (tutor.displayName === "Erased account") {
    throw new AccountControlError("This tutor was erased under DPDP. There is nothing left to restore.");
  }

  if (daysRemaining(tutor.deletedAt, now) <= 0) {
    throw new AccountControlError(
      `The ${RECOVERY_WINDOW_DAYS}-day recovery window for ${tutor.displayName} lapsed on ${formatLapseDate(
        tutor.deletedAt,
      )}. The snapshot is still on the audit row for ${SOFT_DELETE_ACTION} — an owner can rebuild the record from it, but restore will not put it back automatically after this long.`,
    );
  }

  const slug = restorableSlug(tutor.slug);
  const reachPageIds = await pagesToRepublish(tutor.id);

  const result = await mutate({
    action: "tutor.restore",
    entityType: "Tutor",
    entityId: tutor.id,
    reason: input.reason,
    before: { tutor: { id: tutor.id, slug: tutor.slug, deletedAt: tutor.deletedAt } },
    after: { tutor: { id: tutor.id, slug, deletedAt: null } },
    metadata: {
      daysRemaining: daysRemaining(tutor.deletedAt, now),
      parkedSlug: tutor.slug,
      republishedReachPageIds: reachPageIds ?? [],
      ...(reachPageIds === null ? { reachPages: "no delete record found" } : {}),
    },
    run: async (tx) => {
      const taken = await tx.tutor.findFirst({
        where: { slug, id: { not: tutor.id } },
        select: { id: true, displayName: true },
      });
      if (taken) {
        throw new AccountControlError(
          `The slug "${slug}" now belongs to ${taken.displayName}. Rename that tutor first, or restore this one under a new slug from the tutor editor — this will not rename anybody silently.`,
        );
      }

      await tx.tutor.update({ where: { id: tutor.id }, data: { deletedAt: null, slug } });
      // `status` was never touched by the delete, so the tutor comes back
      // exactly as public or as paused as it was.
      if (tutor.userId) await tx.user.update({ where: { id: tutor.userId }, data: { deletedAt: null } });

      const republishedPages =
        reachPageIds && reachPageIds.length > 0
          ? (
              await tx.tutorReachPage.updateMany({
                where: { tutorId: tutor.id, id: { in: reachPageIds }, status: "draft" },
                data: { status: "published" },
              })
            ).count
          : 0;

      return {
        tutorId: tutor.id,
        slug,
        userId: tutor.userId,
        republishedPages,
        pagesUnknown: reachPageIds === null,
      };
    },
  });

  purgeTutorPages({ id: tutor.id, slug }, result.republishedPages > 0);
  return result;
}

/* -------------------------------------------------------------------------- */
/* The recovery bin                                                           */
/* -------------------------------------------------------------------------- */

export type RecoverableTutor = {
  tutorId: string;
  /** The slug it would come back on. */
  slug: string;
  parkedSlug: string;
  displayName: string;
  userId: string | null;
  deletedAt: Date;
  lapsesAt: Date;
  daysRemaining: number;
};

/**
 * Soft-deleted tutors still inside the window, soonest to lapse first.
 *
 * `now` is a parameter so a server component can pass one clock to this and to
 * everything it renders, instead of each row reading its own and disagreeing
 * about what "2 days left" means mid-render.
 */
export async function listRecoverable(input: { now?: Date } = {}): Promise<RecoverableTutor[]> {
  const ctx = await requireCapability("tutors.edit");
  const now = input.now ?? new Date();

  const rows = await prisma.tutor.findMany({
    // An erased tutor is not recoverable, however recent its restamped deletedAt.
    where: withScope(
      { deletedAt: { gte: new Date(now.getTime() - RECOVERY_WINDOW_DAYS * DAY_MS) }, displayName: { not: "Erased account" } },
      scopeWhere(ctx, "tutors"),
    ),
    select: { id: true, slug: true, displayName: true, userId: true, deletedAt: true },
    orderBy: { deletedAt: "asc" },
    // Rendered on /admin/system/deletions: bounded like the pending list beside it.
    take: 300,
  });

  return rows.flatMap((row) => {
    // The `gte` filter cannot express "not null" on its own in a way Prisma
    // narrows, so the type still admits null here.
    if (!row.deletedAt) return [];
    return [
      {
        tutorId: row.id,
        slug: restorableSlug(row.slug),
        parkedSlug: row.slug,
        displayName: row.displayName,
        userId: row.userId,
        deletedAt: row.deletedAt,
        lapsesAt: lapsesAt(row.deletedAt),
        daysRemaining: daysRemaining(row.deletedAt, now),
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* Pause / resume                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The team's newest pause or resume decides, as in /api/tutor/visibility. A
 * later self-hide means the team's pause is spent: the tutor could only hide a
 * live profile, so something (bulk, in-place edit) had reactivated them since.
 */
async function pausedByTeam(tutorId: string): Promise<boolean> {
  const last = await prisma.auditLog.findFirst({
    where: { entityType: "Tutor", entityId: tutorId, action: { in: ["tutor.pause", "tutor.resume", "tutor.self_hide"] } },
    orderBy: { createdAt: "desc" },
    select: { action: true },
  });
  return last?.action === "tutor.pause";
}

/**
 * "Hide this profile" is already `Tutor.status = "paused"` in this codebase —
 * the public queries all require `status: "active"` — so this reuses that
 * rather than adding a second, disagreeing flag.
 *
 * Reversible in one click and visible on the record, so it takes the capability
 * but not a written reason; the reason gate is for the actions you cannot undo.
 */
async function setTutorStatus(
  input: { tutorId: string; reason?: string },
  status: "paused" | "active",
  action: string,
): Promise<{ tutorId: string; status: "paused" | "active" }> {
  const ctx = await requireCapability("tutors.edit");

  const tutor = (await inTerritory(ctx, "tutor", input.tutorId))
    ? await prisma.tutor.findFirst({
        where: { OR: [{ id: input.tutorId }, { slug: input.tutorId }] },
        select: { id: true, slug: true, status: true, displayName: true, deletedAt: true },
      })
    : null;
  if (!tutor) throw new AccountControlError(`No tutor found for "${input.tutorId}".`);
  if (tutor.deletedAt) {
    throw new AccountControlError(
      `${tutor.displayName} is deleted. Restore the record before changing whether it is visible.`,
    );
  }
  // A tutor who hid their own profile is "paused" with no pause on record, so
  // /api/tutor/visibility lets them unhide it. Recording the team's pause is
  // what holds it, so that one case goes ahead.
  if (tutor.status === status && (status === "active" || (await pausedByTeam(tutor.id)))) {
    throw new AccountControlError(`${tutor.displayName} is already ${status}.`);
  }

  const result = await mutate({
    action,
    entityType: "Tutor",
    entityId: tutor.id,
    reason: input.reason,
    before: { status: tutor.status },
    after: { status },
    run: async (tx) => {
      // Resuming is publishing: the same completeness bar as every other path.
      if (status === "active") {
        const verdict = await storedProfileVerdict(tx, tutor.id);
        if (!verdict?.canPublish) {
          throw new AccountControlError(
            `${tutor.displayName} cannot be published yet: ${verdict?.summary ?? "the profile could not be read."}`,
          );
        }
      }
      await tx.tutor.update({ where: { id: tutor.id }, data: { status } });
      return { tutorId: tutor.id, status };
    },
  });

  purgeTutorPages({ id: tutor.id, slug: restorableSlug(tutor.slug) });
  return result;
}

export async function pauseAccount(input: { tutorId: string; reason?: string }) {
  return setTutorStatus(input, "paused", "tutor.pause");
}

export async function resumeAccount(input: { tutorId: string; reason?: string }) {
  return setTutorStatus(input, "active", "tutor.resume");
}

/* -------------------------------------------------------------------------- */
/* Force sign-out                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Revoke every live credential for one login.
 *
 * `access.manage`, which is reason-gated: signing somebody out of their own
 * account mid-session is an access change, and the usual cause — a shared
 * password, a lost laptop — is exactly what the audit row needs to say.
 */
export async function forceSignOut(input: {
  userId: string;
  reason: string;
}): Promise<{ userId: string; sessions: number; refreshTokens: number }> {
  const ctx = await requireConfirmed("access.manage", input.reason);

  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: {
      id: true,
      username: true,
      staffMember: { select: { id: true, status: true } },
      roles: { select: { role: { select: { name: true } } } },
    },
  });
  if (!user) throw new AccountControlError(`No account found for "${input.userId}".`);

  // Console sign-ins are Session rows too, so this also signs staff out of the
  // admin. Same check as every other access change (staff.ts), including an
  // L2's "own team only". A super_admin with no StaffMember row signs in as owner.
  // A leaver has no console access left to protect: they fall through to the
  // territory check like any tutor, so a password reset still signs them out.
  const staff = user.staffMember?.status === "offboarded" ? null : user.staffMember;
  if (staff) {
    try {
      await assertMayManage(ctx, staff.id);
    } catch (caught) {
      if (caught instanceof StaffError) throw new AccountControlError(caught.message);
      throw caught;
    }
  } else if (user.roles.some((entry) => entry.role.name === "super_admin")) {
    if (!outranks(ctx.level, "owner")) {
      throw new AccountControlError("You cannot sign out someone at or above your own level.");
    }
  } else if (!(await inTerritory(ctx, "account", user.id))) {
    // Staff logins sit in no territory; the hierarchy rule above is theirs.
    throw new AccountControlError(`No account found for "${input.userId}".`);
  }

  return mutate({
    action: "account.force-signout",
    entityType: "User",
    entityId: user.id,
    reason: input.reason,
    run: async (tx) => {
      const now = new Date();
      const revoked = await revokeCredentials(tx, user.id, now);
      return { userId: user.id, ...revoked };
    },
  });
}

/* -------------------------------------------------------------------------- */
/* DPDP erase                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * A redacted required string. Readable in a UI, obviously not a real value,
 * and not an empty string that a renderer would treat as missing data.
 */
const ERASED = "[erased]";

export type EraseResult = {
  userId: string;
  tutorId: string | null;
  redacted: Record<string, number>;
};

/**
 * DPDP erase. **Irreversible** — there is no restore for this one.
 *
 * Redacts in place instead of deleting rows, because the rows are load-bearing
 * for other people's records: a hard delete sets `AuditLog.actorId` to null
 * (losing who did what), and takes the whole conversation history of whoever
 * this person was talking to with it.
 *
 * ### What it redacts
 *   User            — email and username to unique `erased-…` placeholders,
 *                     first/last name, avatar, headline, bio, taught subjects,
 *                     `passwordHash` to "" (both password verifiers in this
 *                     repo return false on an empty hash before touching any
 *                     crypto), `status: deleted`, `deletedAt` set.
 *   Session,
 *   RefreshToken    — every live one revoked.
 *   StudentProfile  — phone, parent name, school, goals. Curriculum, grade,
 *                     subjects and city stay: they are not identifying on
 *                     their own and the intake reports are built on them.
 *   Tutor           — display name, email, phone, headline, bio, about,
 *                     avatar; slug parked; `deletedAt` set.
 *   TutorProfile    — education (names their university) and the free-form
 *                     `metadata` blob.
 *   TutorLocation   — `notes`, which is where a house or society name ends up.
 *                     The city/area columns stay: they describe a service area.
 *   TutorReachPage  — every published one is drafted, so none is served. The
 *                     stored title, h1, slug and body still name the person;
 *                     they are no longer public, and deleting live URLs is a
 *                     content decision this project makes by hand.
 *   TutorVerification — `storageKey` to "" and `filename`, so the authenticated
 *                     document route can never resolve a scan of their ID
 *                     again. The rows and their `DocumentView` trail stay, so
 *                     who looked at what is still answerable.
 *   Message         — anything they sent becomes a `system` note and loses its
 *                     attachment pointers. Their own words are the single
 *                     largest store of their personal data.
 *   ConsentRecord   — `ipAddress` / `userAgent`.
 *   AuditLog        — the `before` / `after` payloads of this person's own
 *                     `tutor.soft-delete` rows, which hold the full recovery
 *                     snapshot. Erasing the record while leaving a complete
 *                     copy of it on an audit row would not be an erase. Only
 *                     the payloads go; who, when, and why survive.
 *
 * ### What it deliberately keeps
 *   Payment         — untouched, including its denormalised customer name,
 *                     email and phone. These are statutory financial records
 *                     and an invoice whose customer reads "[erased]" is not a
 *                     valid invoice. Retention law outranks erasure here.
 *   AuditLog,
 *   AccessLog,
 *   RevealLog,
 *   ExportLog,
 *   DocumentView    — the trail itself. `actorId` keeps pointing at the (now
 *                     redacted) row, which is the whole reason for redacting
 *                     rather than deleting.
 *   LoginAttempt    — a security log. Holds the email typed and the IP; kept
 *                     under the security-records exception.
 *   FamilyMember,
 *   ConsentRecord   — the rows, dated. Membership is what makes a past payment
 *                     explainable, and consent you cannot demonstrate is worse
 *                     than consent you recorded.
 *   TutorReview     — `authorName` is the *reviewer*, not this person.
 *
 * ### What it cannot reach
 *   The uploaded files themselves — avatars, document scans, chat attachments.
 *   Their database pointers are cleared so nothing can serve them, but the
 *   blobs need the storage layer, which is not this module's.
 *
 *   The bodies of their reach pages, which are unpublished but still hold the
 *   name in prose. A request that covers published SEO copy needs those rows
 *   removed deliberately.
 */
export async function eraseAccount(input: {
  userId: string;
  reason: string;
}): Promise<EraseResult> {
  const ctx = await requireConfirmed("access.manage", input.reason);
  if (!(await inTerritory(ctx, "account", input.userId))) {
    throw new AccountControlError(`No account found for "${input.userId}".`);
  }
  return eraseAccountAs(ctx, input);
}

/**
 * The erase itself, with the actor already resolved. `eraseAccount` is the
 * staff path; the account-deletion sweep calls this with its own scheduler
 * actor, because a cron has no session. Not exported to the browser: this
 * module is server-only and has no "use server".
 */
export async function eraseAccountAs(
  ctx: StaffContext,
  input: {
    userId: string;
    reason: string;
    metadata?: Record<string, unknown>;
    /**
     * Scheduled-deletion sweep only: erase only if the account is STILL due by
     * this time, re-checked under a row lock inside the transaction, so a
     * cancel that lands after the sweep read its list wins.
     */
    onlyIfDueBy?: Date;
  },
): Promise<EraseResult> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { ...STAFF_SELECT, tutorProfile: { select: { id: true, slug: true } } },
  });
  if (!user) throw new AccountControlError(`No account found for "${input.userId}".`);
  if (isStaffLogin(user)) {
    throw new AccountControlError(
      `${user.username} is a staff account. Remove their staff access on the access screen first — erasing a console login would orphan every action they have ever taken.`,
    );
  }

  const tutorId = user.tutorProfile?.id ?? null;
  const tutorSlug = user.tutorProfile?.slug ?? null;
  const now = new Date();

  // Probed before the transaction opens, not guarded inside it: a statement
  // against a table that does not exist poisons the whole Postgres
  // transaction, so a `try`/`catch` around that one redaction would abort the
  // entire erase rather than skip a step. Phase 3's tables may not be migrated
  // yet on a console deployed ahead of its database.
  let verificationsReady = true;
  if (tutorId) {
    try {
      await prisma.tutorVerification.count({ where: { tutorId } });
    } catch (error) {
      if (!isMissingTableError(error)) throw error;
      verificationsReady = false;
    }
  }

  const redacted = await mutateAs(ctx, {
    action: "account.erase",
    entityType: "User",
    entityId: user.id,
    reason: input.reason,
    // No `before` snapshot, on purpose. An erase whose audit row carries the
    // personal data it just removed has not removed it.
    metadata: {
      erasedAt: now.toISOString(),
      hadTutorProfile: Boolean(tutorId),
      irreversible: true,
      ...(input.metadata ?? {}),
      ...(tutorId && !verificationsReady ? { verificationsSkipped: "table not migrated" } : {}),
    },
    transaction: LONG_TX,
    run: async (tx) => {
      const counts: Record<string, number> = {};

      if (input.onlyIfDueBy) {
        const still = await tx.user.updateMany({
          where: { id: user.id, deletedAt: null, deletionScheduledFor: { lte: input.onlyIfDueBy } },
          data: { deletionScheduledFor: null },
        });
        if (still.count === 0) throw new AccountControlError("The deletion was cancelled or is no longer due. Nothing was erased.");
      }

      await tx.user.update({
        where: { id: user.id },
        data: {
          email: `erased-${user.id}@erased.invalid`,
          username: `erased-${user.id}`,
          passwordHash: "",
          firstName: null,
          lastName: null,
          avatarUrl: null,
          headline: null,
          bio: null,
          subjects: [],
          status: "deleted",
          deletedAt: now,
        },
        // Named, so the write does not RETURN columns a newer schema added.
        select: { id: true },
      });
      counts.user = 1;

      const revoked = await revokeCredentials(tx, user.id, now);
      counts.sessions = revoked.sessions;
      counts.refreshTokens = revoked.refreshTokens;

      counts.studentProfile = (
        await tx.studentProfile.updateMany({
          where: { userId: user.id },
          data: { phone: ERASED, parentName: null, school: null, goals: null },
        })
      ).count;

      counts.messages = (
        await tx.message.updateMany({
          where: { senderId: user.id },
          data: {
            // Exactly the shape `unsendMessage` in src/lib/chat/service.ts
            // writes, so the thread renders an erased message the same way it
            // already renders an unsent one — no new empty-bubble case.
            deletedAt: now,
            body: "",
            attachmentUrl: null,
            attachmentName: null,
            attachmentMime: null,
            attachmentSize: null,
            meta: Prisma.DbNull,
          },
        })
      ).count;

      counts.consentRecords = (
        await tx.consentRecord.updateMany({
          where: { userId: user.id },
          data: { ipAddress: null, userAgent: null },
        })
      ).count;

      if (tutorId && tutorSlug) {
        await tx.tutor.update({
          where: { id: tutorId },
          data: {
            displayName: "Erased account",
            email: null,
            phone: null,
            headline: null,
            bio: null,
            about: null,
            avatarUrl: null,
            deletedAt: now,
            slug: restorableSlug(tutorSlug) === tutorSlug ? parkSlug(tutorSlug, now) : tutorSlug,
          },
        });
        counts.tutor = 1;

        counts.tutorProfile = (
          await tx.tutorProfile.updateMany({
            where: { tutorId },
            data: { education: null, metadata: Prisma.DbNull },
          })
        ).count;

        counts.tutorLocations = (
          await tx.tutorLocation.updateMany({ where: { tutorId }, data: { notes: null } })
        ).count;

        // Their SEO landing pages carry their name in the title, the h1 and
        // the slug, and are served on page status alone. Unpublished, not
        // deleted: removing live URLs outright is a decision this project
        // makes by hand, never automatically.
        counts.reachPages = (
          await tx.tutorReachPage.updateMany({
            where: { tutorId, status: "published" },
            data: { status: "draft" },
          })
        ).count;

        counts.verifications = verificationsReady
          ? (
              await tx.tutorVerification.updateMany({
                where: { tutorId },
                data: { storageKey: "", filename: ERASED },
              })
            ).count
          : 0;

        // The recovery snapshot this module itself may have written. Left
        // alone, it is a complete copy of the record being erased.
        counts.auditSnapshots = (
          await tx.auditLog.updateMany({
            where: { action: SOFT_DELETE_ACTION, entityType: "Tutor", entityId: tutorId },
            data: { beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull },
          })
        ).count;
      }

      return counts;
    },
  });

  if (tutorId && tutorSlug) {
    purgeTutorPages({ id: tutorId, slug: restorableSlug(tutorSlug) }, (redacted.reachPages ?? 0) > 0);
  }

  return { userId: user.id, tutorId, redacted };
}

/* -------------------------------------------------------------------------- */
/* What the control strip needs to render                                     */
/* -------------------------------------------------------------------------- */

export type AccountControlState = {
  tutorId: string | null;
  userId: string | null;
  personLabel: string;
  status: "draft" | "active" | "paused" | "archived" | null;
  /** ISO, so a client component never has to build a Date during render. */
  deletedAt: string | null;
  daysRemaining: number | null;
  lapsedOn: string | null;
  activeSessions: number;
  canEdit: boolean;
  canManageAccess: boolean;
};

/**
 * Resolve one person's control state, server-side.
 *
 * Everything time-dependent is computed here against a single `now`, and dates
 * leave as strings: `AccountControls` is a client component, and a day counter
 * it worked out for itself would be the hydration mismatch this codebase has
 * already been bitten by twice.
 */
export async function accountControlState(input: {
  tutorId?: string | null;
  userId?: string | null;
  now?: Date;
}): Promise<AccountControlState> {
  const ctx = await requireCapability("people.view");
  const now = input.now ?? new Date();

  const tutor = input.tutorId
    ? await prisma.tutor.findFirst({
        where: { OR: [{ id: input.tutorId }, { slug: input.tutorId }] },
        select: {
          id: true,
          slug: true,
          displayName: true,
          status: true,
          deletedAt: true,
          userId: true,
          owner: { select: { username: true } },
        },
      })
    : null;

  const userId = tutor?.userId ?? input.userId ?? null;
  const activeSessions = userId
    ? await prisma.session.count({
        where: { userId, revokedAt: null, expiresAt: { gt: now } },
      })
    : 0;

  const deletedAt = tutor?.deletedAt ?? null;

  return {
    tutorId: tutor?.id ?? null,
    userId,
    personLabel: tutor?.displayName ?? tutor?.owner?.username ?? "this account",
    status: tutor?.status ?? null,
    deletedAt: deletedAt?.toISOString() ?? null,
    daysRemaining: deletedAt ? daysRemaining(deletedAt, now) : null,
    lapsedOn: deletedAt ? formatLapseDate(deletedAt) : null,
    activeSessions,
    canEdit: ctx.capabilities.has("tutors.edit"),
    canManageAccess: ctx.capabilities.has("access.manage"),
  };
}
