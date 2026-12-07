/**
 * Grants Teacher Pro, free, to every tutor who taught enough last month.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/tutors/grant-earned-pro.ts            dry run - lists who would be granted
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/tutors/grant-earned-pro.ts --write    actually grant
 *
 * Run once a month, early in the month. It counts COMPLETED `TeachingSession`
 * rows in the PREVIOUS calendar month (UTC) and grants the CURRENT month.
 * Running it on the 3rd rather than the 1st changes nothing: both the count
 * window and the granted month are derived from today's date, so a late run
 * grants the same month it would have granted on time.
 *
 * ## Why this job is the point of the whole subscription
 *
 * A tutor who taught `EARNED_PRO_MIN_CLASSES` paid classes last month never
 * sees a bill. That aligns the subscription with the thing that actually makes
 * IBGram money: an active tutor pays nothing, and an inactive one either
 * becomes active or churns — and a tutor teaching nobody churning is not a
 * loss. See the header of `src/lib/tutor/subscription.ts`.
 *
 * ## Two safeguards, because `DATABASE_URL` is production
 *
 *   1. DRY RUN IS THE DEFAULT. Nothing is written without `--write`.
 *   2. Idempotent. `earnedForMonth` is stamped on every grant and every write
 *      is guarded on it in the WHERE, so re-running an hour later grants
 *      nobody a second month. See `alreadyGranted` below for the one case
 *      `earnsProFor` does not cover on its own.
 *
 * `import "server-only"` breaks a node script, so nothing here imports an app
 * `_lib` module. Prisma directly, and the pure contract in
 * `src/lib/tutor/subscription.ts`, which imports nothing.
 */
import { PrismaClient } from "@prisma/client";

import {
  EARNED_PRO_MIN_CLASSES,
  earnedPeriodEnd,
  earnsProFor,
  extendByEarnedMonth,
  monthKey,
  previousMonthKey,
  type StoredSubscription,
} from "@/lib/tutor/subscription";

const prisma = new PrismaClient();

const args = process.argv.slice(2);
const WRITE = args.includes("--write");

/** The migration may not have run here. By SQLSTATE, never by message text. */
function isMissingTable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "42P01") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingTable(cause));
}

const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "never");

async function main() {
  const now = new Date();
  const month = monthKey(now);
  const countedMonth = previousMonthKey(now);
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const windowEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  console.log(`counting   : completed classes in ${countedMonth} (${fmt(windowStart)} .. ${fmt(windowEnd)}, UTC)`);
  console.log(`granting   : ${month}, to anyone who taught ${EARNED_PRO_MIN_CLASSES}+`);
  console.log(`mode       : ${WRITE ? "WRITE" : "dry run"}\n`);

  /**
   * `scheduledAt` is the class's own date, which is what "taught in October"
   * means. `endedAt` would be when the tutor happened to close the Studio, and
   * is null on every class marked complete from the timetable rather than live.
   */
  const taught = await prisma.teachingSession.groupBy({
    by: ["tutorId"],
    where: { status: "completed", scheduledAt: { gte: windowStart, lt: windowEnd } },
    _count: { _all: true },
  });

  const qualified = taught
    .map((row) => ({ tutorId: row.tutorId, classes: row._count._all }))
    .filter((row) => row.classes >= EARNED_PRO_MIN_CLASSES)
    .sort((a, b) => b.classes - a.classes);

  console.log(`tutors who taught at all : ${taught.length}`);
  console.log(`tutors at the bar        : ${qualified.length}\n`);

  if (qualified.length === 0) {
    console.log("Nobody earned a month.");
    return;
  }

  let existingRows: {
    tutorId: string;
    plan: string;
    status: string;
    source: string;
    currentPeriodEnd: Date | null;
    cancelAtPeriodEnd: boolean;
    earnedForMonth: string | null;
  }[];
  try {
    existingRows = await prisma.tutorSubscription.findMany({
      where: { tutorId: { in: qualified.map((row) => row.tutorId) } },
      select: {
        tutorId: true,
        plan: true,
        status: true,
        source: true,
        currentPeriodEnd: true,
        cancelAtPeriodEnd: true,
        earnedForMonth: true,
      },
    });
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    console.log("TutorSubscription does not exist in this database yet.");
    console.log("Apply database/migrations/teacher/005-tutor-subscription.sql first; nothing was written.");
    process.exitCode = 1;
    return;
  }

  const rows = new Map(existingRows.map((row) => [row.tutorId, row]));
  const names = new Map(
    (
      await prisma.tutor.findMany({
        where: { id: { in: qualified.map((row) => row.tutorId) } },
        select: { id: true, displayName: true },
      })
    ).map((t) => [t.id, t.displayName]),
  );

  let granted = 0;
  let extended = 0;
  let skipped = 0;
  let failed = 0;

  for (const { tutorId, classes } of qualified) {
    const row = rows.get(tutorId) ?? null;
    const existing: StoredSubscription = row
      ? {
          plan: row.plan,
          status: row.status,
          source: row.source,
          currentPeriodEnd: row.currentPeriodEnd,
          cancelAtPeriodEnd: row.cancelAtPeriodEnd,
          earnedForMonth: row.earnedForMonth,
        }
      : null;

    const who = `${(names.get(tutorId) ?? tutorId).padEnd(26)} ${String(classes).padStart(3)} classes`;

    /**
     * The stamp is the idempotency key, whatever the source says.
     *
     * `earnsProFor` only refuses a repeat when `source = "earned"`, because its
     * own paid-extension branch leaves the source as `paid`. So a tutor who
     * paid AND earned would be extended again on every re-run if this job
     * relied on that guard alone. Checking the stamp directly covers both
     * branches, and the writes below repeat it in the WHERE.
     */
    if (existing?.earnedForMonth === month) {
      skipped += 1;
      console.log(`  skip     ${who}  already granted ${month}`);
      continue;
    }

    const verdict = earnsProFor({ classesTaughtLastMonth: classes, existing, now });
    if (!verdict.earns) {
      skipped += 1;
      console.log(`  skip     ${who}  ${verdict.reason}`);
      continue;
    }

    /**
     * Never touch a live operations grant.
     *
     * `earnsProFor` has no opinion about `granted`, and the naive write would
     * replace a comped plan that has NO end date with an earned month that
     * ends on the 1st — downgrading the exact tutor somebody deliberately gave
     * Pro to. Leaving it alone costs nothing: they already have everything the
     * earned month would give them.
     */
    const liveGrant =
      existing?.source === "granted" &&
      existing.status !== "expired" &&
      (existing.currentPeriodEnd === null || existing.currentPeriodEnd.getTime() > now.getTime());
    if (liveGrant) {
      skipped += 1;
      console.log(`  skip     ${who}  on an operations grant already`);
      continue;
    }

    /**
     * Extend only a term that is actually a live PAID Pro period.
     *
     * Stricter than `earnsProFor`'s `extendsPaid`, which looks at `source` and
     * `status` but not `plan` — and `source` defaults to `paid` on the
     * pending-checkout row that `startCheckoutAction` creates with
     * `plan = "free"`. Extending that row's period would leave the tutor on
     * the free plan having been told they earned a month.
     */
    const livePaid =
      existing?.source === "paid" &&
      existing.plan === "pro" &&
      existing.status !== "expired" &&
      existing.currentPeriodEnd !== null &&
      existing.currentPeriodEnd.getTime() > now.getTime();

    const periodEnd =
      livePaid && existing ? extendByEarnedMonth(existing.currentPeriodEnd, now) : earnedPeriodEnd(now);

    const what = livePaid
      ? `extend paid term to ${fmt(periodEnd)}`
      : `grant ${month} free, to ${fmt(periodEnd)}`;

    if (!WRITE) {
      if (livePaid) extended += 1;
      else granted += 1;
      console.log(`  would    ${who}  ${what}`);
      continue;
    }

    try {
      // Guarded on the stamp in the WHERE, not by the `if` above, so a second
      // copy of this job cannot grant the same month twice.
      const guard = { OR: [{ earnedForMonth: null }, { earnedForMonth: { not: month } }] };

      if (existing) {
        const { count } = await prisma.tutorSubscription.updateMany({
          where: { tutorId, ...guard },
          data: livePaid
            ? // The paid term is NOT overwritten: source stays `paid`, the
              // gateway is untouched, the period simply moves out by a month.
              { currentPeriodEnd: periodEnd, earnedForMonth: month }
            : {
                plan: "pro",
                status: "active",
                source: "earned",
                currentPeriodStart: now,
                currentPeriodEnd: periodEnd,
                earnedForMonth: month,
                cancelAtPeriodEnd: false,
                cancelledAt: null,
                cancelReason: null,
              },
        });
        if (count === 0) {
          skipped += 1;
          console.log(`  skip     ${who}  granted by another run`);
          continue;
        }
      } else {
        await prisma.tutorSubscription.create({
          data: {
            tutorId,
            plan: "pro",
            status: "active",
            source: "earned",
            currentPeriodStart: now,
            currentPeriodEnd: periodEnd,
            earnedForMonth: month,
          },
        });
      }

      // The audit trail the migration points at. A free month appearing on an
      // account with nothing recorded is indistinguishable from a billing bug.
      await prisma.auditLog.create({
        data: {
          action: "tutor_earned_pro_granted",
          entityType: "Tutor",
          entityId: tutorId,
          metadata: {
            month,
            countedMonth,
            classes,
            mode: livePaid ? "extended-paid-term" : "earned-month",
            periodEnd: periodEnd.toISOString(),
          },
        },
      });

      if (livePaid) extended += 1;
      else granted += 1;
      console.log(`  ok       ${who}  ${what}`);
    } catch (error) {
      failed += 1;
      console.log(`  FAILED   ${who}  ${(error as Error).message.slice(0, 160)}`);
    }
  }

  console.log(
    `\n${WRITE ? "granted" : "would grant"} ${granted}, ${WRITE ? "extended" : "would extend"} ${extended}, skipped ${skipped}, failed ${failed}`,
  );
  if (!WRITE) console.log("DRY RUN - nothing was written. Re-run with --write to act.");
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
