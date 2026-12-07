import "server-only";

import { prisma } from "@/lib/db";
import {
  entitlementOf,
  freeEntitlement,
  type Entitlement,
  type StoredSubscription,
} from "@/lib/tutor/subscription";

import { isNotMigrated, type TutorScope } from "./t3-data";

/**
 * The one DB read behind IBGram Teacher Pro.
 *
 * `src/lib/tutor/subscription.ts` decides what a plan includes and who has it;
 * this file is the only thing that touches the `TutorSubscription` table. Every
 * gate on every tutor surface goes through `loadEntitlement`, so there is one
 * place where "what may this tutor do" is answered and one place where that
 * answer can fail.
 *
 * ## Nothing here throws, and nothing here returns Pro by accident
 *
 * `TutorSubscription` is not in production yet (migration
 * `database/migrations/teacher/005-tutor-subscription.sql` is written and not
 * applied), so the commonest outcome today is a missing relation. That is
 * caught BY CODE — Prisma `P2021`, SQLSTATE `42P01`, via the shared
 * `isNotMigrated` — never by matching message text, because message text is
 * localised, versioned and not an API.
 *
 * Every other failure lands in the same place: a missing row, a row with a
 * plan string nobody recognises, a connection that dropped mid-query — all
 * free. A gate that throws takes down every page that renders it, and a gate
 * that fails open gives away content IBGram pays a per-seat licence for. The
 * only safe direction is down.
 *
 * The one thing that is NOT swallowed quietly is a real database error: it is
 * logged, because "every tutor is suddenly on the free plan" and "the database
 * is unreachable" look identical from the UI and have completely different
 * fixes.
 */

/** Log a real fault; stay silent about a migration that has not run yet. */
function noteFailure(what: string, caught: unknown): void {
  if (isNotMigrated(caught)) return;
  console.error(`[tutor-subscription] could not ${what}:`, caught);
}

/**
 * The tutor's stored subscription row, or `null` when they have never had one.
 *
 * `null` is the commonest correct answer, not an error: a tutor with no row is
 * on the free plan, which is why 005 does not backfill a row per tutor. A
 * backfill that misses somebody would lock a tutor out of their own dashboard.
 */
export async function loadSubscriptionRow(scope: TutorScope): Promise<StoredSubscription> {
  try {
    return await prisma.tutorSubscription.findUnique({
      where: { tutorId: scope.tutorId },
      select: {
        plan: true,
        status: true,
        source: true,
        currentPeriodEnd: true,
        cancelAtPeriodEnd: true,
        earnedForMonth: true,
      },
    });
  } catch (caught) {
    noteFailure("read the subscription row", caught);
    return null;
  }
}

/**
 * What this tutor may do, right now.
 *
 * The `now` passed to `entitlementOf` is read once here rather than inside it,
 * so a page that renders several gates cannot have one of them decide the
 * period ended halfway down the render.
 */
export async function loadEntitlement(scope: TutorScope): Promise<Entitlement> {
  try {
    return entitlementOf(await loadSubscriptionRow(scope), new Date());
  } catch (caught) {
    // `loadSubscriptionRow` already fails closed and `entitlementOf` is pure,
    // so reaching here means something unforeseen. It still resolves to free.
    noteFailure("resolve the entitlement", caught);
    return freeEntitlement();
  }
}

/**
 * How many lesson plans this tutor has, for `withinLimit(…, "templates", …)`.
 *
 * Active rows only, matching the picker: a plan is retired rather than deleted
 * (`isActive = false`), and counting retired plans towards the free plan's
 * three would mean a tutor who tidied up is still refused.
 *
 * Zero on any failure. That direction is the opposite of the entitlement's and
 * it is deliberate: a transient DB fault must not refuse a tutor the lesson
 * plan they are trying to save thirty seconds before a class. A template limit
 * is a nudge towards Pro, not licensed content — and the write that follows
 * would fail on its own if the database really were down.
 */
export async function countTemplates(scope: TutorScope): Promise<number> {
  try {
    return await prisma.lessonTemplate.count({
      where: { tutorId: scope.tutorId, isActive: true },
    });
  } catch (caught) {
    noteFailure("count lesson plans", caught);
    return 0;
  }
}

/** How many resources this tutor has, for `withinLimit(…, "resources", …)`. */
export async function countResources(scope: TutorScope): Promise<number> {
  try {
    return await prisma.tutorResource.count({
      where: { tutorId: scope.tutorId, isActive: true },
    });
  } catch (caught) {
    noteFailure("count resources", caught);
    return 0;
  }
}
