import "server-only";

import { prisma } from "@/lib/db";

import { grantsOf, opens } from "./access";
import { listCatalogue, productsBySlug } from "./catalogue";
import { shelfOf } from "./offer";
import type { CatalogueItem } from "./types";

/**
 * One student's library: what they own, how far they are with each, and the
 * rest of the shelf. My Resources and the Home strip both read this, so the
 * two never disagree about what is owned or where the student left off.
 */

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
};

export type Library = {
  owned: LibraryEntry[];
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

export async function libraryOf(userId: string): Promise<Library> {
  const now = Date.now();
  const [items, grants, attempts, saves] = await Promise.all([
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
    const mine = attempts.filter((a) => a.productId === item.id);
    const latest = mine[0] ?? null;
    const scored = mine.filter((a) => a.max > 0);
    const save = saved.get(item.id) ?? null;
    const last = [latest?.createdAt ?? null, save].reduce<Date | null>(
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
    });
  }

  // Most recently used first; untouched ones keep shelf order behind them.
  owned.sort((a, b) => (b.last?.getTime() ?? 0) - (a.last?.getTime() ?? 0) || a.item.position - b.item.position);

  // Not owned: what the shop shows (a trial already had stays listed; its page says so).
  const shelf = shelfOf(unowned.filter((item) => listed.has(item.slug)));
  const more = shelf.main;
  return {
    owned,
    more,
    moreOther: shelf.other,
    pass: familyItem && !hasFamily && !hasPass ? familyItem : null,
    hasPass,
    resume: owned[0] ?? null,
    starter: more.find((item) => item.kind === "mock") ?? more[0] ?? null,
    empty: items.length === 0,
  };
}
