import { questionsOpenTo, poolSlugOf, type CountRow } from "./library-shape";
import type { PriceView } from "./money";
import { accessSpan, onSale } from "./offer";
import { CHOICE_OPTIONS, type CatalogueItem, type ChoiceOption } from "./types";

/**
 * The public Resources page as a buyer decides, as pure rules: a DP course and
 * the ways to take it, and the MYP packs behind two questions (which maths,
 * which years). Everything here is worked out from the products themselves, so
 * a product added, renamed or taken off sale in the admin needs no change.
 */

export type MathsLevel = "extended" | "standard";
/** Both years for two years, the exam pass to the next May, or one year on its own. */
export type MypSpan = "both" | "exam" | "4" | "5";

/** One product, reduced to what the page shows. Plain data: it crosses to the browser. */
export type Offer = {
  slug: string;
  /** Spoken for a link: the product's own title. */
  title: string;
  /** "2 years", "until 31 May 2027". */
  access: string;
  /** Published questions it opens; 0 when not known. */
  questions: number;
};

export type DpOffer = Offer & { option: ChoiceOption };
export type DpCourse = { key: string; code: string | null; name: string; subject: string | null; offers: DpOffer[] };

export type MypOffer = Offer & {
  span: MypSpan;
  /** Null when the product holds no maths: it is the same for both levels. */
  level: MathsLevel | null;
  /** The subjects it opens, maths first. */
  subjects: { slug: string; name: string; subject: string; questions: number }[];
  bundle: boolean;
};

const isMaths = (item: CatalogueItem) => /math/i.test(item.subject ?? item.slug);
const levelOf = (item: CatalogueItem): MathsLevel | null => (isMaths(item) ? (item.details.tier === "standard" ? "standard" : "extended") : null);

function offerOf(item: CatalogueItem, questions: number): Offer {
  return { slug: item.slug, title: item.title, access: accessSpan(item), questions };
}

function counter(items: readonly CatalogueItem[], rows: readonly CountRow[]) {
  const idOf = new Map(items.map((item) => [item.slug, item.id]));
  return (item: CatalogueItem) => (item.kind === "suite" ? questionsOpenTo(item, idOf.get(poolSlugOf(item)) ?? item.id, rows) : 0);
}

/** Each DP course once, with every way to take it that is on sale, the full course first. */
export function dpCourses(items: readonly CatalogueItem[], rows: readonly CountRow[], now: Date = new Date()): DpCourse[] {
  const count = counter(items, rows);
  const bySlug = new Map(items.map((item) => [item.slug, item]));
  const courses = new Map<string, DpCourse>();
  for (const item of items) {
    const choice = item.details.choice;
    if (!choice || !onSale(item, now)) continue;
    const course = courses.get(choice.course) ?? { key: choice.course, code: item.code, name: "", subject: null, offers: [] };
    if (choice.option === "full") Object.assign(course, { name: choice.name?.trim() || item.title, code: item.code, subject: item.subject });
    // A pass opens HL and the SL inside it: the largest course in it is what it opens, never the sum.
    const opened = item.kind === "suite" ? [item] : (item.details.includes ?? []).flatMap((slug) => bySlug.get(slug) ?? []);
    course.offers.push({ ...offerOf(item, Math.max(0, ...opened.map(count))), option: choice.option });
    courses.set(choice.course, course);
  }
  const rank = (offer: DpOffer) => CHOICE_OPTIONS.indexOf(offer.option);
  return [...courses.values()].filter((course) => course.name).map((course) => ({ ...course, offers: course.offers.sort((a, b) => rank(a) - rank(b)) }));
}

const spanOf = (item: CatalogueItem): MypSpan | null => {
  if (item.details.accessUntil) return "exam";
  const years = item.details.years ?? [];
  if (years.length >= 2) return "both";
  return years[0] === 4 ? "4" : years[0] === 5 ? "5" : null;
};

const SUBJECT_ORDER = ["Mathematics", "Biology", "Chemistry", "Physics"];
const place = (subject: string) => (SUBJECT_ORDER.includes(subject) ? SUBJECT_ORDER.indexOf(subject) : SUBJECT_ORDER.length);

/** Every MYP product on sale, tagged by the two questions the page asks. Packs first, the fullest in front. */
export function mypOffers(items: readonly CatalogueItem[], rows: readonly CountRow[], now: Date = new Date()): MypOffer[] {
  const count = counter(items, rows);
  const bySlug = new Map(items.map((item) => [item.slug, item]));
  const out: MypOffer[] = [];
  for (const item of items) {
    if (!/MYP/i.test(item.programme) || item.details.family || item.kind === "pass" || !onSale(item, now)) continue;
    const span = spanOf(item);
    const opened = item.kind === "suite" ? [item] : (item.details.includes ?? []).flatMap((slug) => bySlug.get(slug) ?? []);
    if (!span || opened.length === 0) continue;
    const subjects = opened
      .map((course) => {
        const level = levelOf(course);
        const subject = course.subject ?? course.title;
        return { slug: course.slug, subject, name: level ? `${level === "standard" ? "Standard" : "Extended"} Maths` : subject, questions: count(course) };
      })
      .sort((a, b) => place(a.subject) - place(b.subject));
    const level = opened.map(levelOf).find((x) => x !== null) ?? null;
    out.push({ ...offerOf(item, subjects.reduce((sum, s) => sum + s.questions, 0)), span, level, subjects, bundle: item.kind !== "suite" });
  }
  return out.sort((a, b) => b.subjects.length - a.subjects.length || place(a.subjects[0].subject) - place(b.subjects[0].subject));
}

export type MypAnswer = { span: MypSpan; level: MathsLevel };

/** What the two answers lead to: the fullest pack, then every smaller product for the same years. */
export function mypPick(offers: readonly MypOffer[], { span, level }: MypAnswer): { pack: MypOffer | null; rest: MypOffer[] } {
  const fits = offers.filter((offer) => offer.span === span && (offer.level === null || offer.level === level));
  const pack = fits.find((offer) => offer.bundle) ?? null;
  return { pack, rest: fits.filter((offer) => offer !== pack) };
}

type Prices = Record<string, Record<string, PriceView>>;

/**
 * What a pack saves against buying its own courses one by one, at today's
 * prices, in one currency. Null when a course in it has no price, the access
 * is not the same length (an exam pass), or nothing is saved: the page never
 * claims a saving it cannot show.
 */
export function packSaving(offer: MypOffer, prices: Prices, currency: string): { amount: number; apart: number } | null {
  const price = prices[offer.slug]?.[currency];
  if (!offer.bundle || offer.span === "exam" || !price) return null;
  const parts = offer.subjects.map((s) => prices[s.slug]?.[currency]?.amount ?? 0);
  if (parts.length < 2 || parts.some((amount) => !(amount > 0))) return null;
  const apart = Math.round(parts.reduce((sum, amount) => sum + amount, 0) * 100) / 100;
  const amount = Math.round((apart - price.amount) * 100) / 100;
  return amount > 0 ? { amount, apart } : null;
}

/** How much more the full pack costs than a smaller product, when that is under a fifth of its price; 0 when it costs no more. */
export function stepUp(offer: MypOffer, pack: MypOffer | null, prices: Prices, currency: string): number | null {
  const small = prices[offer.slug]?.[currency]?.amount;
  const full = pack ? prices[pack.slug]?.[currency]?.amount : undefined;
  if (!pack || !small || !full || offer.subjects.length < 2) return null;
  const more = Math.round((full - small) * 100) / 100;
  return more <= 0 ? 0 : more < small / 5 ? more : null;
}
