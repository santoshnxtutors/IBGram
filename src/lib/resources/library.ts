import "server-only";

import { prisma } from "@/lib/db";

import { grantsOf, opens } from "./access";
import { listCatalogue, productsBySlug } from "./catalogue";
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
  /** Not owned, pass excluded. */
  more: CatalogueItem[];
  /** The all-access pass, when it is for sale and not yet owned. */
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
  const passItem = items.find((item) => item.kind === "pass") ?? null;
  const hasPass = passItem ? opens(grants, passItem) !== undefined : false;

  // Bought, then taken off the shelf: still theirs until access ends.
  const listed = new Set(items.map((item) => item.slug));
  const offShelf = [...grants.keys()]
    .filter((scope) => scope.startsWith("product:") && !listed.has(scope.slice(8)))
    .map((scope) => scope.slice(8));
  const extra = offShelf.length ? await productsBySlug(offShelf) : [];

  const owned: LibraryEntry[] = [];
  const more: CatalogueItem[] = [];
  for (const item of [...items, ...extra]) {
    if (item.kind === "pass") continue;
    const until = opens(grants, item);
    if (until === undefined) {
      more.push(item);
      continue;
    }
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

  return {
    owned,
    more,
    pass: passItem && !hasPass ? passItem : null,
    hasPass,
    resume: owned[0] ?? null,
    starter: more.find((item) => item.kind === "mock") ?? more[0] ?? null,
    empty: items.length === 0,
  };
}
