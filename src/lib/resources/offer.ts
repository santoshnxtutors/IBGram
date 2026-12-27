/**
 * The selling rules, in one pure place: what a product costs today (a launch
 * price, while it runs), how long a purchase lasts (days, or to a fixed date
 * for an exam pass), whether it is still on sale, how credits add up, and how
 * the choices of one course and the years of an MYP course are ordered.
 *
 * Pure (no database, no "server-only"): the server computes every charged
 * figure from these, and the pages read the same functions for the figures
 * they show, so the two cannot disagree. Nothing here trusts the browser.
 */

import { revealSettingErrors } from "./reveal";
import { trialLimitErrors } from "./trial";
import { CHOICE_OPTIONS, accessLabel, type ChoiceOption, type ProductDetails } from "./types";

type Money = number | string | { toString(): string };
type Priceable = { priceUsd: Money; details?: ProductDetails | null };

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * The end of a "YYYY-MM-DD" day in India time (UTC+05:30), where IBGram is
 * run and the owner sets the dates: "2027-01-31" ends at 18:29:59.999 UTC on
 * 31 Jan. Null for anything that is not a real calendar day.
 */
export function endOfDay(ymd: string | null | undefined): Date | null {
  const m = YMD.exec(ymd ?? "");
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return new Date(Date.UTC(y, mo - 1, d, 23, 59, 59, 999) - 330 * 60_000);
}

/** The first moment of a "YYYY-MM-DD" day in India time. Null for anything that is not a real calendar day. */
export function startOfDay(ymd: string | null | undefined): Date | null {
  const end = endOfDay(ymd);
  return end && new Date(end.getTime() - 86_400_000 + 1);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2027-05-31" -> "31 May 2027". */
export function dayLabel(ymd: string): string {
  const m = YMD.exec(ymd);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : ymd;
}

/** "2027-05-31" -> "May 2027". */
export function monthLabel(ymd: string): string {
  const m = YMD.exec(ymd);
  return m ? `${MONTHS_LONG[Number(m[2]) - 1]} ${m[1]}` : ymd;
}

export type EffectivePrice = {
  /** What it costs today: the launch price while it runs, else the set price. */
  priceUsd: number;
  /** The set price, struck through beside a launch price. */
  listUsd: number;
  /** "New Year discount until 5 Jan 2027" (its `label`), while a launch price runs. */
  launch: { until: string; label: string } | null;
};

/**
 * THE price rule. Every price shown, every Razorpay amount, every seat quote
 * and every credit reads the product's price through this, with the server's
 * clock. A launch price counts only while it is lower than the set price, and
 * only from the start of `from` when it has one: a `from` that is not a real
 * day keeps the set price, so a slip can never start an offer early.
 */
export function effectivePrice(product: Priceable, now: Date = new Date()): EffectivePrice {
  const listUsd = cents(Number(product.priceUsd));
  const launch = product.details?.launch;
  const ends = launch ? endOfDay(launch.until) : null;
  const starts = launch?.from === undefined ? null : startOfDay(launch.from);
  const begun = launch?.from === undefined || (starts !== null && now >= starts);
  const price = Number(launch?.priceUsd);
  if (launch && ends && begun && now <= ends && Number.isFinite(price) && price > 0 && price < listUsd) {
    return { priceUsd: cents(price), listUsd, launch: { until: launch.until, label: launch.label?.trim() || `Offer until ${dayLabel(launch.until)}` } };
  }
  return { priceUsd: listUsd, listUsd, launch: null };
}

/** The same product with today's price in `priceUsd`, for code that prices `{ priceUsd }`. */
export function atTodaysPrice<T extends Priceable>(product: T, now: Date = new Date()): T & { priceUsd: number } {
  return { ...product, priceUsd: effectivePrice(product, now).priceUsd };
}

/** An exam pass is off sale once its fixed end date has passed; everything else is on sale. */
export function onSale(product: { details?: ProductDetails | null }, now: Date = new Date()): boolean {
  const until = product.details?.accessUntil;
  if (!until) return true;
  const ends = endOfDay(until);
  return !!ends && now <= ends;
}

/** When a purchase made now ends: the fixed date if there is one, else `accessDays` after `from`. */
export function accessEnd(product: { accessDays: number; details?: ProductDetails | null }, from: Date): Date {
  const fixed = endOfDay(product.details?.accessUntil);
  return fixed ?? new Date(from.getTime() + product.accessDays * 86_400_000);
}

/** Whole days a purchase made now lasts: `accessDays`, or the days left to a fixed end date. */
export function accessDaysFrom(product: { accessDays: number; details?: ProductDetails | null }, now: Date = new Date()): number {
  const fixed = endOfDay(product.details?.accessUntil);
  return fixed ? Math.max(1, Math.ceil((fixed.getTime() - now.getTime()) / 86_400_000)) : product.accessDays;
}

/** "until 31 May 2027" | "2 years": how long, for "2 years access" or "Access until 31 May 2027". */
export function accessSpan(product: { accessDays: number; details?: ProductDetails | null }): string {
  const until = product.details?.accessUntil;
  return until && endOfDay(until) ? `until ${dayLabel(until)}` : accessLabel(product.accessDays);
}

/** "Access until 31 May 2027" | "2 years access". */
export function accessLine(product: { accessDays: number; details?: ProductDetails | null }): string {
  const span = accessSpan(product);
  return span.startsWith("until ") ? `Access ${span}` : `${span} access`;
}

/* ── Credits ───────────────────────────────────────────────────────── */

export type Credit = {
  /** "upgrade": a product held now (SL, Standard); "trial": a paid trial within its window. */
  kind: "upgrade" | "trial";
  /** The product the credit is for. */
  slug: string;
  /** "Your SL course", "Your 7-day trial": the line on the price box and checkout. */
  label: string;
  usd: number;
};

export type Credited = { credits: Credit[]; creditUsd: number; payUsd: number };

/**
 * Every credit, summed, and capped so the buyer always pays at least one
 * dollar: the total never passes `priceUsd − 1`. When the cap bites, the last
 * lines shrink (and drop at zero), so the lines shown always add up.
 */
export function applyCredits(priceUsd: number, credits: Credit[]): Credited {
  const price = cents(priceUsd);
  let room = Math.max(0, cents(price - 1));
  const kept: Credit[] = [];
  for (const credit of credits) {
    const usd = Math.min(cents(credit.usd), room);
    if (!(usd > 0)) continue;
    kept.push({ ...credit, usd });
    room = cents(room - usd);
  }
  const creditUsd = cents(kept.reduce((sum, c) => sum + c.usd, 0));
  return { credits: kept, creditUsd, payUsd: cents(price - creditUsd) };
}

/** A paid order counts for a credit while it is at most `withinDays` old. */
export function withinWindow(paidAt: Date, withinDays: number, now: Date = new Date()): boolean {
  return Number.isFinite(withinDays) && withinDays > 0 && paidAt <= now && now.getTime() - paidAt.getTime() <= withinDays * 86_400_000;
}

/**
 * Split `total` (a local-currency credit) over the lines in proportion to
 * their dollar amounts, rounded to the currency's cents, the last line taking
 * the remainder, so the local lines add up to exactly the local difference.
 */
export function splitLocal(total: number, credits: Credit[]): number[] {
  const usd = credits.reduce((sum, c) => sum + c.usd, 0);
  if (!(usd > 0)) return credits.map(() => 0);
  let left = cents(total);
  return credits.map((c, i) => {
    if (i === credits.length - 1) return left;
    const share = cents((total * c.usd) / usd);
    left = cents(left - share);
    return share;
  });
}

/* ── Choices of one course, years of an MYP course ─────────────────── */

type Listed = { slug: string; kind: string; title: string; programme: string; subject: string | null; position: number; details: ProductDetails };

/** The other ways to take this product's course, this one included, in `CHOICE_OPTIONS` order, off-sale ones dropped. */
export function choicesOf<T extends Listed>(item: T, shelf: T[], now: Date = new Date()): T[] {
  const course = item.details.choice?.course;
  if (!course) return [];
  const rank = (o: ChoiceOption | undefined) => (o ? CHOICE_OPTIONS.indexOf(o) : 99);
  return shelf
    .filter((other) => other.details.choice?.course === course && onSale(other, now))
    .sort((a, b) => rank(a.details.choice?.option) - rank(b.details.choice?.option) || a.position - b.position);
}

/** What a choice is called on a course page: "Full course SL + HL", "Exam pass to May 2027 · SL only". */
export function choiceName(item: { details: ProductDetails }): string {
  const option = item.details.choice?.option;
  const until = item.details.accessUntil;
  const pass = until ? `Exam pass to ${monthLabel(until)}` : "Exam pass";
  switch (option) {
    case "full":
      return "Full course SL + HL";
    case "sl":
      return "SL only";
    case "exam":
      return `${pass} · HL + SL`;
    case "exam-sl":
      return `${pass} · SL only`;
    case "trial":
      return "7-day trial";
    default:
      return "";
  }
}

/** What a product is called on the shelf: the course's name on its full choice, else its title. */
export function shelfTitle(item: { title: string; details: ProductDetails }): string {
  const choice = item.details.choice;
  return choice?.option === "full" && choice.name?.trim() ? choice.name.trim() : item.title;
}

const isMyp = (programme: string) => /MYP/i.test(programme);
const YEAR_SUFFIX = /-(?:4-5|4|5)$/;

/** MYP products that differ only in their years: a suite by pool and tier, a bundle by its slug without the years. */
export function yearFamilyKey(item: Listed): string | null {
  if (!isMyp(item.programme) || !item.details.years?.length) return null;
  if (item.kind === "suite") return `suite:${item.details.pool ?? item.slug}:${item.details.tier ?? "extended"}`;
  if (item.kind === "bundle" && YEAR_SUFFIX.test(item.slug)) return `bundle:${item.slug.replace(YEAR_SUFFIX, "")}`;
  return null;
}

const bothYears = (item: Listed) => (item.details.years ?? []).length >= 2;

/** The year options of an MYP course: both years first, then single years in order. Empty when there is only one. */
export function yearOptionsOf<T extends Listed>(item: T, shelf: T[]): { both: T | null; others: T[] } {
  const key = yearFamilyKey(item);
  if (!key) return { both: null, others: [] };
  const family = shelf.filter((other) => yearFamilyKey(other) === key);
  if (family.length < 2) return { both: null, others: [] };
  const firstYear = (x: Listed) => Math.min(...(x.details.years ?? [9]));
  return {
    both: family.find(bothYears) ?? null,
    others: family.filter((x) => !bothYears(x)).sort((a, b) => firstYear(a) - firstYear(b)),
  };
}

/**
 * The shelf as a buyer reads it: each DP course once (its full choice), MYP
 * courses for both years in front and their single-year options behind
 * "Other options"; the retired pass, the Family Pass (its own card) and
 * anything off sale left out.
 */
export function shelfOf<T extends Listed>(items: T[], now: Date = new Date()): { main: T[]; other: T[] } {
  const main: T[] = [];
  const other: T[] = [];
  for (const item of items) {
    // The retired pass never; the Family Pass has its own card; an exam pass past its date is off sale.
    if (item.kind === "pass" || item.details.family || !onSale(item, now)) continue;
    const option = item.details.choice?.option;
    if (option && option !== "full") continue;
    const key = yearFamilyKey(item);
    if (key && !bothYears(item) && items.some((x) => x !== item && yearFamilyKey(x) === key && bothYears(x))) other.push(item);
    else main.push(item);
  }
  return { main, other };
}

/** Errors in the selling fields of `details`, for the importer and the admin editor. */
export function offerDetailErrors(slug: string, details: ProductDetails | null | undefined): string[] {
  const d = details ?? {};
  const errors: string[] = [];
  const slugs = (list: unknown) => Array.isArray(list) && list.every((s) => typeof s === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s !== slug);
  if (d.includes !== undefined && (!slugs(d.includes) || new Set(d.includes).size !== d.includes.length)) errors.push("details.includes lists slugs of other products, each once");
  if (d.upgradeFrom !== undefined && (!slugs(d.upgradeFrom) || d.upgradeFrom.length === 0)) errors.push("details.upgradeFrom lists slugs of other products");
  if (d.accessUntil !== undefined && !endOfDay(d.accessUntil)) errors.push('details.accessUntil is a date, "YYYY-MM-DD"');
  if (d.trial !== undefined && !(typeof d.trial?.course === "string" && d.trial.course.trim())) errors.push("details.trial names its course: { course, limits? }");
  if (d.trial && typeof d.trial === "object") errors.push(...trialLimitErrors(d.trial.limits));
  errors.push(...revealSettingErrors(d.reveal));
  if (d.creditFrom !== undefined) {
    const ok = Array.isArray(d.creditFrom) && d.creditFrom.every((c) => slugs([c?.slug]) && Number.isInteger(c?.withinDays) && c.withinDays > 0 && c.withinDays <= 365);
    if (!ok) errors.push("details.creditFrom lists { slug, withinDays } (1–365 days)");
  }
  if (d.launch !== undefined) {
    const price = Number(d.launch?.priceUsd);
    if (!(Number.isFinite(price) && price > 0 && Math.abs(price * 100 - Math.round(price * 100)) < 1e-6) || !endOfDay(d.launch?.until)) {
      errors.push('details.launch is { priceUsd (above 0, 2 decimals), until: "YYYY-MM-DD", label?, from? }');
    } else if (d.launch.from !== undefined && !(startOfDay(d.launch.from) && d.launch.from <= d.launch.until)) {
      errors.push('details.launch.from is a date, "YYYY-MM-DD", on or before until');
    }
  }
  if (d.choice !== undefined && !(typeof d.choice?.course === "string" && d.choice.course.trim() && (CHOICE_OPTIONS as readonly string[]).includes(d.choice.option))) {
    errors.push(`details.choice is { course, option: ${CHOICE_OPTIONS.join(" | ")}, name? }`);
  }
  if (d.family !== undefined && typeof d.family !== "boolean") errors.push("details.family is true or left out");
  return errors;
}
