import "server-only";

import { formatRelative } from "@/components/marks";
import { prisma } from "@/lib/db";

import { loadVerification } from "./t1-actions";
import { demoQueue, requestFeed, tutorContext } from "./t2-data";
import { isNotMigrated, loadAttendanceQueue, loadNoteDesk, MIGRATION_PENDING, tutorScope } from "./t3-data";
import { needsYou, type NeedsYouItem } from "./t3-rules";

/**
 * The rest of `/tutor` besides the classes (teacherplan.md §4.3, §4.6): the
 * open requests an empty day turns into, and what is waiting on the tutor.
 *
 * Every count is the one its own page shows, read through that page's loader
 * (`loadAttendanceQueue`, `loadNoteDesk`, `demoQueue`, `loadVerification`), so
 * the home page and the page it links to cannot disagree.
 */

export type SupplyItem = { id: string; title: string; detail: string; askedAgo: string };

/** `blocked`: why the feed offers nothing (paused, full, unverified), in the matcher's words. */
export type TodayWork = { supply: SupplyItem[]; blocked: string | null; needsYou: NeedsYouItem[] };

const SUPPLY = 3;

const MODE: Record<string, string> = { online: "Online", home: "At their home", hybrid: "Online or at home" };

/** A count, or null when that page's tables are not migrated here. */
async function soft(read: () => Promise<number>): Promise<number | null> {
  try {
    return await read();
  } catch (caught) {
    if (isNotMigrated(caught)) return null;
    throw caught;
  }
}

export async function loadTodayWork(now: Date = new Date()): Promise<TodayWork> {
  const [ctx, scope] = await Promise.all([tutorContext(), tutorScope()]);
  if (!ctx || !scope) return { supply: [], blocked: null, needsYou: [] };

  const [feed, demos, registers, notes, homework, verification] = await Promise.all([
    requestFeed(ctx),
    demoQueue(ctx),
    loadAttendanceQueue(scope, now),
    loadNoteDesk(scope, now),
    soft(() => prisma.homeworkSubmission.count({ where: { reviewedAt: null, homework: { tutorId: scope.tutorId } } })),
    loadVerification(),
  ]);

  const supply =
    feed.state === "ready" && !feed.verdict.blockedBy
      ? feed.entries
          .filter((entry) => !entry.blockedReason)
          .slice(0, SUPPLY)
          .map(({ request }) => ({
            id: request.id,
            title: `${request.subjectName} · ${request.curriculum} · ${request.grade}`,
            detail: [MODE[request.mode] ?? request.mode, request.areaName].filter(Boolean).join(" · "),
            askedAgo: formatRelative(request.createdAt, now),
          }))
      : [];

  return {
    supply,
    blocked: feed.state === "ready" && feed.verdict.blockedBy ? (feed.verdict.emptyReason ?? null) : null,
    needsYou: needsYou({
      // Both are a family waiting on this tutor, as on /tutor/work's badge.
      demos: demos.waiting.length + demos.unbooked.length,
      registers:
        registers === MIGRATION_PENDING ? null : registers.due.reduce((sum, group) => sum + group.classes.length, 0),
      notes: notes === MIGRATION_PENDING ? null : notes.awaiting.length,
      homework,
      verification: verification.verdict
        ? verification.verdict.requirements.filter((item) => item.state === "needs-attention").length
        : null,
    }),
  };
}
