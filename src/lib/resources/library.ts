import "server-only";

import { prisma } from "@/lib/db";

import { grantsOf, opens } from "./access";
import { courseCounts, listCatalogue, productsBySlug } from "./catalogue";
import { poolSlugOf, questionsOpenTo, splitRepeats, worthOffering } from "./library-shape";
import { shelfOf } from "./offer";
import type { CatalogueItem } from "./types";

/**
 * One student's library: what they own, how far they are with each, and the
 * rest of the shelf. My Resources and the Home strip both read this, so the
 * two never disagree about what is owned or where the student left off.
 */

/** Where the student stands in one course. Progress lives on the course, so every product that opens it shows the same. */
export type CourseProgress = {
  /** Questions answered at least once. */
  tried: number;
  /** Questions this product opens; 0 for a trial (its limit is per topic) or when the count cannot be read. */
  total: number;
  /** Best marks so far on the questions tried. */
  got: number;
  outOf: number;
  /** Questions answered in the last seven days. */
  week: number;
  /** Questions with marks lost and not yet put right, as My list counts them. */
  mistakes: number;
  /** Items on My list ready to review now. */
  due: number;
  /** A timed paper is still running. */
  examRunning: boolean;
};

export type LibraryEntry = {
  item: CatalogueItem;
  /** End of access; null = no end date. */
  until: Date | null;
  sittings: number;
  /** Latest sitting or save, whichever is newer. */
  last: Date | null;
  lastScore: { score: number; max: number } | null;
  /** Best sitting as a whole percentage. */
  best: number | null;
  /** Whole days of access left, when that is 14 or fewer. */
  endsInDays: number | null;
  /** Courses (suites) only. */
  course: CourseProgress | null;
};

export type Library = {
  /** What to show, most recently used first: each course once. */
  owned: LibraryEntry[];
  /** Also owned, but opening nothing the list above does not: bundles, passes, one-year versions of a course held in full. */
  repeats: LibraryEntry[];
  /** Not owned and on sale, as the shop shows them: each DP course once, MYP both-year courses. */
  more: CatalogueItem[];
  /** Not owned: the single-year MYP options, behind "Other options". */
  moreOther: CatalogueItem[];
  /** The Family Pass, when it is for sale and not yet owned. The retired All-Access Pass is never offered. */
  pass: CatalogueItem | null;
  hasPass: boolean;
  /** Where to pick up: the owned item touched most recently. */
  resume: LibraryEntry | null;
  /** What to start with when nothing is owned: the first mock, else the first item. */
  starter: CatalogueItem | null;
  empty: boolean;
};

const DAY = 86_400_000;

type CourseRow = { productId: string; tried: number; got: number; outOf: number; week: number; mistakes: number; last: Date };

/** The student's marks, course by course, counted in the database: a keen student has thousands. */
function marksByCourse(userId: string): Promise<CourseRow[]> {
  return prisma.$queryRaw<CourseRow[]>`
    SELECT q."productId",
           COUNT(*)::int AS "tried",
           COALESCE(SUM(m."best"), 0)::int AS "got",
           COALESCE(SUM(m."max"), 0)::int AS "outOf",
           (COUNT(*) FILTER (WHERE m."updatedAt" >= (now() AT TIME ZONE 'utc') - interval '7 days'))::int AS "week",
           (COUNT(*) FILTER (WHERE m."best" < m."max" AND done."id" IS NULL))::int AS "mistakes",
           MAX(m."updatedAt") AS "last"
      FROM "ResMark" m
      JOIN "ResQuestion" q ON q."id" = m."questionId" AND q."status" = 'published'
      LEFT JOIN "ResSaved" done
             ON done."userId" = m."userId" AND done."productId" = q."productId" AND done."kind" = 'mistake'
            AND done."ref" = m."questionId" AND done."doneAt" IS NOT NULL
     WHERE m."userId" = ${userId}
     GROUP BY q."productId"`;
}

/** Items on My list ready now. A mistake since put right is no longer waiting. */
function dueByCourse(userId: string): Promise<{ productId: string; due: number }[]> {
  return prisma.$queryRaw<{ productId: string; due: number }[]>`
    SELECT s."productId", COUNT(*)::int AS "due"
      FROM "ResSaved" s
      LEFT JOIN "ResMark" m ON s."kind" = 'mistake' AND m."userId" = s."userId" AND m."questionId" = s."ref"
     WHERE s."userId" = ${userId} AND s."doneAt" IS NULL AND s."remindAt" <= (now() AT TIME ZONE 'utc')
       AND (s."kind" <> 'mistake' OR m."best" < m."max")
     GROUP BY s."productId"`;
}

export async function libraryOf(userId: string): Promise<Library> {
  const now = Date.now();
  const [items, grants, attempts, saves, counts, marks, dues, running] = await Promise.all([
    listCatalogue(),
    grantsOf(userId),
    // ponytail: last 500 sittings is plenty for one student; paginate if a power user ever passes it.
    prisma.resAttempt.findMany({
      where: { userId },
      select: { productId: true, score: true, max: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    }),
    prisma.resProgress.findMany({ where: { userId }, select: { productId: true, updatedAt: true } }),
    courseCounts(),
    // Extras: the library still opens when one of these cannot be read.
    marksByCourse(userId).catch((): CourseRow[] => []),
    dueByCourse(userId).catch((): { productId: string; due: number }[] => []),
    prisma.resSitting
      .findMany({ where: { userId, submittedAt: null, endsAt: { gt: new Date(now) } }, select: { productId: true } })
      .catch((): { productId: string }[] => []),
  ]);

  const saved = new Map(saves.map((row) => [row.productId, row.updatedAt]));
  // Holding the retired pass ("all") still opens everything.
  const hasPass = grants.has("all");
  const familyItem = items.find((item) => item.details.family) ?? null;
  const hasFamily = familyItem ? opens(grants, familyItem) !== undefined : false;

  // Bought, then taken off the shelf: still theirs until access ends.
  const listed = new Set(items.map((item) => item.slug));
  const offShelf = [...grants.keys()]
    .filter((scope) => scope.startsWith("product:") && !listed.has(scope.slice(8)))
    .map((scope) => scope.slice(8));
  const extra = offShelf.length ? await productsBySlug(offShelf) : [];

  const owned: LibraryEntry[] = [];
  const unowned: CatalogueItem[] = [];
  const all = [...items, ...extra];
  const idOf = new Map(all.map((item) => [item.slug, item.id]));
  const isOwned = (item: CatalogueItem) => opens(grants, item) !== undefined;
  // A course opened by another owned course that includes it (SL inside HL) is not listed twice.
  const inside = new Set(all.filter((x) => x.kind !== "bundle" && x.kind !== "pass" && isOwned(x)).flatMap((x) => x.details.includes ?? []));
  for (const item of all) {
    if (item.kind === "pass" || item.details.family) continue;
    const until = opens(grants, item);
    if (until === undefined) {
      unowned.push(item);
      continue;
    }
    if (inside.has(item.slug)) continue;
    // Work done in a course is stored on the product that holds its questions, whichever product opened it.
    const home = idOf.get(poolSlugOf(item)) ?? item.id;
    const mark = marks.find((row) => row.productId === home);
    const mine = attempts.filter((a) => a.productId === home);
    const latest = mine[0] ?? null;
    const scored = mine.filter((a) => a.max > 0);
    const save = saved.get(home) ?? saved.get(item.id) ?? null;
    const last = [latest?.createdAt ?? null, save, mark?.last ?? null].reduce<Date | null>(
      (a, b) => (b && (!a || b > a) ? b : a),
      null,
    );
    const left = until ? Math.ceil((until.getTime() - now) / DAY) : null;
    owned.push({
      item,
      until,
      sittings: mine.length,
      last,
      lastScore: latest && latest.max > 0 ? { score: latest.score, max: latest.max } : null,
      best: scored.length ? Math.round(Math.max(...scored.map((a) => a.score / a.max)) * 100) : null,
      endsInDays: left !== null && left <= 14 ? Math.max(left, 0) : null,
      course:
        item.kind === "suite"
          ? {
              tried: mark?.tried ?? 0,
              total: item.details.trial ? 0 : questionsOpenTo(item, home, counts),
              got: mark?.got ?? 0,
              outOf: mark?.outOf ?? 0,
              week: mark?.week ?? 0,
              mistakes: mark?.mistakes ?? 0,
              due: dues.find((row) => row.productId === home)?.due ?? 0,
              examRunning: running.some((row) => row.productId === home),
            }
          : null,
    });
  }

  // Most recently used first; untouched ones keep shelf order behind them.
  owned.sort((a, b) => (b.last?.getTime() ?? 0) - (a.last?.getTime() ?? 0) || a.item.position - b.item.position);

  // Not owned: what the shop shows (a trial already had stays listed; its page says so).
  const shelf = shelfOf(worthOffering(unowned, owned).filter((item) => listed.has(item.slug)));
  const more = shelf.main;
  const { shown, repeats } = splitRepeats(owned);
  return {
    owned: shown,
    repeats,
    more,
    moreOther: shelf.other,
    pass: familyItem && !hasFamily && !hasPass ? familyItem : null,
    hasPass,
    // A timed paper still running comes before whatever was opened last.
    resume: shown.find((entry) => entry.course?.examRunning) ?? shown[0] ?? null,
    starter: more.find((item) => item.kind === "mock") ?? more[0] ?? null,
    empty: items.length === 0,
  };
}
