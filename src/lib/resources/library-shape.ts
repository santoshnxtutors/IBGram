import { isDp, type CatalogueItem } from "./types";

/**
 * How a library is laid out, as pure rules: which owned products are the same
 * course again, and which courses still on sale would add nothing.
 *
 * One course is sold in many ways (both years, one year, Standard, an exam
 * pass, a trial, a bundle) and they all open the same question bank. A student
 * holding several of them should see the course once.
 */

type Held = { item: CatalogueItem; until: Date | null };

/** The product that holds this course's questions and the student's progress: itself, unless `details.pool` names another. */
export const poolSlugOf = (item: Pick<CatalogueItem, "slug" | "details">): string => item.details.pool || item.slug;

const yearsOf = (item: CatalogueItem): readonly number[] => item.details.years ?? [];
const higherTier = (item: CatalogueItem) => item.details.tier !== "standard";
const end = (until: Date | null) => until?.getTime() ?? Infinity;

/** Does course `a` open everything course `b` does? Says nothing about how long each one lasts. */
export function opensAllOf(a: CatalogueItem, b: CatalogueItem): boolean {
  if (a.kind !== "suite" || b.kind !== "suite" || poolSlugOf(a) !== poolSlugOf(b)) return false;
  // A trial is limited, so it never stands in for the course.
  if (a.details.trial && !b.details.trial) return false;
  return (higherTier(a) || !higherTier(b)) && yearsOf(b).every((y) => yearsOf(a).includes(y));
}

/** Everything held, with the courses that come inside another (SL inside HL), which the library does not list on their own. */
const slugsHeld = (owned: readonly Held[]) => new Set(owned.flatMap(({ item }) => (item.kind === "bundle" ? [item.slug] : [item.slug, ...(item.details.includes ?? [])])));

/** The fullest way into a course first, so the ones after it can be measured against it. */
function fullestFirst(a: Held, b: Held): number {
  const flag = (x: boolean) => (x ? 1 : 0);
  return (
    flag(!!a.item.details.trial) - flag(!!b.item.details.trial) ||
    yearsOf(b.item).length - yearsOf(a.item).length ||
    flag(higherTier(b.item)) - flag(higherTier(a.item)) ||
    (end(a.until) === end(b.until) ? 0 : end(b.until) - end(a.until)) ||
    flag(!!a.item.details.accessUntil) - flag(!!b.item.details.accessUntil) ||
    flag(!!a.item.details.pool) - flag(!!b.item.details.pool) ||
    a.item.position - b.item.position
  );
}

/**
 * Owned products split into the ones to show and the ones that open nothing
 * extra today. One that lasts longer than the course takes its place on the
 * day the course ends, because only live access is ever counted. A bundle
 * repeats its own courses.
 */
export function splitRepeats<T extends Held>(owned: T[]): { shown: T[]; repeats: T[] } {
  const kept: T[] = [];
  for (const entry of owned.filter((x) => x.item.kind !== "bundle").sort(fullestFirst)) {
    if (!kept.some((k) => opensAllOf(k.item, entry.item))) kept.push(entry);
  }
  const held = slugsHeld(owned);
  const repeats = (entry: T) => {
    if (entry.item.kind !== "bundle") return !kept.includes(entry);
    const includes = entry.item.details.includes ?? [];
    return includes.length > 0 && includes.every((slug) => held.has(slug));
  };
  return { shown: owned.filter((x) => !repeats(x)), repeats: owned.filter(repeats) };
}

/**
 * Products still worth offering: not a smaller version of a course held in
 * full (Standard to an Extended holder), nor a bundle of only such courses.
 * An exam pass or a trial hides nothing: the full course lasts longer.
 */
export function worthOffering(unowned: CatalogueItem[], owned: Held[]): CatalogueItem[] {
  const full = owned.map((x) => x.item).filter((x) => x.kind === "suite" && !x.details.accessUntil && !x.details.trial);
  const adds = (item: CatalogueItem) => !full.some((x) => opensAllOf(x, item));
  const nothingNew = new Set([...slugsHeld(owned), ...unowned.filter((x) => !adds(x)).map((x) => x.slug)]);
  return unowned.filter((item) => {
    if (item.kind !== "bundle" || item.details.family) return adds(item);
    const includes = item.details.includes ?? [];
    return includes.length === 0 || includes.some((slug) => !nothingNew.has(slug));
  });
}

/** How many published questions one course product opens, by the same year and tier rules as the course itself. */
export type CountRow = { productId: string; year: number | null; extended: boolean; count: number };
export function questionsOpenTo(item: CatalogueItem, poolId: string, rows: readonly CountRow[]): number {
  return rows
    .filter((row) => row.productId === poolId && (row.year === null || yearsOf(item).includes(row.year)) && (higherTier(item) || !row.extended))
    .reduce((sum, row) => sum + row.count, 0);
}

type Studied = { item: CatalogueItem; course: { tried: number; got: number; outOf: number; week: number; mistakes: number; due: number } | null };

/** The course with the most of something waiting, and how much of it is there. */
type Most = { item: CatalogueItem; count: number };

/** The student's figures over all their courses, and which course has the most waiting. */
export type StudyTotals = {
  tried: number;
  got: number;
  outOf: number;
  week: number;
  mistakes: number;
  due: number;
  mistakesIn: Most | null;
  dueIn: Most | null;
};

/** Null until there is something to show. Two products of one course share its progress, so it counts once. */
export function studyTotals(owned: Studied[]): StudyTotals | null {
  const totals: StudyTotals = { tried: 0, got: 0, outOf: 0, week: 0, mistakes: 0, due: 0, mistakesIn: null, dueIn: null };
  const seen = new Set<string>();
  for (const { item, course } of owned) {
    if (!course || seen.has(poolSlugOf(item))) continue;
    seen.add(poolSlugOf(item));
    for (const key of ["tried", "got", "outOf", "week", "mistakes", "due"] as const) totals[key] += course[key];
    if (course.mistakes > (totals.mistakesIn?.count ?? 0)) totals.mistakesIn = { item, count: course.mistakes };
    if (course.due > (totals.dueIn?.count ?? 0)) totals.dueIn = { item, count: course.due };
  }
  return totals.tried > 0 || totals.due > 0 ? totals : null;
}

/** "IB Diploma" for any DP programme, "MYP", else as written. */
export const programmeName = (programme: string): string => (isDp(programme) ? "IB Diploma" : /MYP/i.test(programme) ? "MYP" : programme);

/** Entries by programme, in the order the first of each appears. */
export function byProgramme<T extends { item: CatalogueItem }>(entries: T[]): { name: string; entries: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const name = programmeName(entry.item.programme);
    groups.set(name, [...(groups.get(name) ?? []), entry]);
  }
  return [...groups].map(([name, list]) => ({ name, entries: list }));
}
