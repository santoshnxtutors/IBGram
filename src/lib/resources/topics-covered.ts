import { paperOfMock } from "./programme";
import { inTier, inYears, mockInTier, readSuite } from "./suite-tree";
import { isDp, type ProductDetails } from "./types";

/**
 * "Topics covered" on a sales page: the syllabus a product opens, by branch,
 * with the count of published practice questions in each topic. Names and
 * numbers only: never a stem, an answer or a solution (resources are paid).
 *
 * Counts follow what the product opens, the way the student hub filters it
 * (suite-dashboard): its years, its tier (Standard hides Extended-only topics,
 * sub-topics and questions; DP SL also hides Paper 3), so a buyer gets what
 * the page says.
 *
 * Pure on purpose: the cached loader (topics-covered-data.ts) feeds it rows
 * from the database, the tests feed it fixtures.
 */

/** One pool's public outline and its published question counts. */
export type TopicSource = {
  branches: {
    title: string;
    topics: { path: string; title: string; year: number | null; extended: boolean; subtopics: { slug?: string; title: string; extended: boolean }[] }[];
  }[];
  /**
   * Published questions in every mode but mock papers, counted per (topic, year, extended, paper, mode, section).
   * `mode` ("bank", "ladder", "mastery", "puzzle") and `section` (a mastery family, "sub" or "sub/ultra")
   * feed the "at a glance" counts; a row without them counts as a bank question.
   */
  practice: { topic: string; year: number | null; extended: boolean; paper: string | null; mode?: string | null; section?: string | null; count: number }[];
  /** Mock papers that have at least one published question. */
  mocks: { key: string; year: number | null; tier: "standard" | "extended" | null }[];
};

/** Topic names, years and flags from a pool's `content`; nothing else of it. */
export function outlineFrom(content: unknown): Omit<TopicSource, "practice"> {
  const suite = readSuite(content);
  return {
    branches: suite.branches.map((branch) => ({
      title: branch.title,
      topics: branch.topics.map((topic) => ({
        path: `${branch.slug}/${topic.slug}`,
        title: topic.title,
        year: topic.year,
        extended: !!topic.extended,
        subtopics: topic.subtopics.map((sub) => ({ slug: sub.slug, title: sub.title, extended: !!sub.extended })),
      })),
    })),
    mocks: suite.mocks.map((mock) => ({ key: mock.key, year: mock.year, tier: mock.tier })),
  };
}

/** What one product opens of its pool. */
export type Scope = {
  /** Years it opens; null: every year of the pool. */
  years: number[] | null;
  /** false: Standard (MYP) or SL (DP). */
  extended: boolean;
  dp: boolean;
  /** The tag on Extended-only / AHL topics and sub-topics ("Extended", "HL only"), only when a Standard/SL sibling exists. */
  tag: string | null;
};

export type ProductLike = { slug: string; kind: string; title: string; programme: string; details: ProductDetails };

export const poolOf = (p: { slug: string; details: ProductDetails }): string => (typeof p.details.pool === "string" && p.details.pool ? p.details.pool : p.slug);
const isStandard = (p: { details: ProductDetails }) => p.details.tier === "standard";
const yearsOf = (p: { details: ProductDetails }): number[] | null => (Array.isArray(p.details.years) && p.details.years.length > 0 ? p.details.years : null);

/** The scope of a suite product; `all` tells whether its pool is also sold as Standard / SL. */
export function scopeOf(product: ProductLike, all: readonly ProductLike[]): Scope {
  const dp = isDp(product.programme);
  const extended = !isStandard(product);
  const pool = poolOf(product);
  const hasStandard = all.some((other) => other.kind === "suite" && isStandard(other) && poolOf(other) === pool);
  return { years: yearsOf(product), extended, dp, tag: extended && hasStandard ? (dp ? "HL only" : "Extended") : null };
}

/** A sub-topic's tag is set only inside an untagged topic (a tagged topic already says it for all of them). */
export type SubtopicLine = { title: string; tag: string | null };
export type TopicLine = {
  title: string;
  year: number | null;
  tag: string | null;
  count: number;
  /** Of `count`, the questions the Standard / SL sibling does not open (all of them in a tagged topic); 0 without a tag. */
  added: number;
  subtopics: SubtopicLine[];
};
export type BranchBlock = { title: string; count: number; topics: TopicLine[] };
export type CourseTopics = {
  slug: string;
  title: string;
  branches: BranchBlock[];
  /** The tag on what only this tier has ("Extended", "HL only"); null without a Standard / SL sibling. */
  tag: string | null;
  /** Topics with at least one question. */
  topics: number;
  questions: number;
  mocks: number;
  /** Topics with a practice ladder. */
  ladders: number;
  /** 360° mastery sets: the sub-topic families with mastery questions. */
  sets: number;
  /** DP HL: Paper 3 questions in the bank; 0 everywhere else. */
  paper3: number;
};

const yearOk = (year: number | null, scope: Scope) => scope.years === null || inYears(year, scope.years);

/** The topics one product opens, grouped by branch, with real counts. Topics with no question are left out. */
export function courseTopics(source: TopicSource, scope: Scope, product: { slug: string; title: string }): CourseTopics {
  type Tally = { count: number; added: number; ladder: number; p3: number; families: Map<string, number> };
  const tallies = new Map<string, Tally>();
  for (const row of source.practice) {
    if (!yearOk(row.year, scope) || !inTier(row.extended, scope.extended)) continue;
    // DP SL: Paper 3 is HL only (the Paper 3 studio refuses SL holders).
    const p3 = row.paper === "P3";
    if (scope.dp && !scope.extended && p3) continue;
    const t = tallies.get(row.topic) ?? { count: 0, added: 0, ladder: 0, p3: 0, families: new Map<string, number>() };
    t.count += row.count;
    // What the lower sibling would not open: an Extended-only / HL-only question, or (DP) a Paper 3 one.
    if (scope.tag && (row.extended || (scope.dp && p3))) t.added += row.count;
    if (row.mode === "ladder") t.ladder += row.count;
    if (scope.dp && scope.extended && p3) t.p3 += row.count;
    if (row.mode === "mastery") {
      const family = (row.section ?? "").split("/")[0];
      t.families.set(family, (t.families.get(family) ?? 0) + row.count);
    }
    tallies.set(row.topic, t);
  }
  const branches: BranchBlock[] = [];
  let ladders = 0;
  let sets = 0;
  let paper3 = 0;
  for (const branch of source.branches) {
    const topics: TopicLine[] = [];
    for (const topic of branch.topics) {
      if (!yearOk(topic.year, scope) || !inTier(topic.extended, scope.extended)) continue;
      const t = tallies.get(topic.path);
      if (!t || t.count === 0) continue;
      const open = topic.subtopics.filter((sub) => inTier(sub.extended, scope.extended));
      const subtopics = open.map((sub) => ({ title: sub.title, tag: sub.extended && !topic.extended ? scope.tag : null }));
      topics.push({ title: topic.title, year: topic.year, tag: topic.extended ? scope.tag : null, count: t.count, added: topic.extended && scope.tag ? t.count : t.added, subtopics });
      if (t.ladder > 0) ladders += 1;
      paper3 += t.p3;
      // A mastery family is a sub-topic this tier opens (a section naming no known sub-topic is the topic's own family).
      for (const [family, n] of t.families) {
        const sub = topic.subtopics.find((s) => s.slug !== undefined && s.slug === family);
        if (n > 0 && (!sub || inTier(sub.extended, scope.extended))) sets += 1;
      }
    }
    if (topics.length) branches.push({ title: branch.title, count: topics.reduce((n, t) => n + t.count, 0), topics });
  }
  const mocks = source.mocks.filter(
    (mock) => yearOk(mock.year, scope) && mockInTier(mock.tier, scope.extended) && !(scope.dp && !scope.extended && paperOfMock(mock.key) === "P3"),
  ).length;
  return {
    slug: product.slug,
    title: product.title,
    branches,
    tag: scope.tag,
    topics: branches.reduce((n, b) => n + b.topics.length, 0),
    questions: branches.reduce((n, b) => n + b.count, 0),
    mocks,
    ladders,
    sets,
    paper3,
  };
}

/** Does `a` open everything `b` opens (same pool, tier at least as high, every year)? */
function covers(a: ProductLike, b: ProductLike): boolean {
  if (poolOf(a) !== poolOf(b)) return false;
  if (isStandard(a) && !isStandard(b)) return false;
  const ya = yearsOf(a);
  const yb = yearsOf(b);
  return ya === null || (yb !== null && yb.every((y) => ya.includes(y)));
}

/**
 * The courses a bundle or pass opens, once each: a DP exam pass lists HL and SL,
 * but HL already holds SL, so only HL is shown; the Family Pass shows Extended,
 * not Standard as well.
 */
export function coursesOf(item: ProductLike, all: readonly ProductLike[]): ProductLike[] {
  const included =
    item.kind === "pass"
      ? all.filter((o) => o.kind === "suite")
      : item.kind === "bundle"
        ? (item.details.includes ?? []).map((slug) => all.find((o) => o.slug === slug)).filter((o): o is ProductLike => !!o && o.kind === "suite")
        : [];
  return included.filter((b, i) => !included.some((a, j) => j !== i && covers(a, b) && (!covers(b, a) || j < i)));
}

export type TopicsCovered =
  | { mode: "course"; course: CourseTopics }
  | { mode: "courses"; courses: CourseTopics[]; compact: boolean }
  | null;

/** What a sales page shows under "Topics covered"; null when there is nothing to show. */
export function topicsCovered(item: ProductLike, all: readonly ProductLike[], sources: Readonly<Record<string, TopicSource>>): TopicsCovered {
  const one = (product: ProductLike): CourseTopics | null => {
    const source = sources[poolOf(product)];
    if (!source) return null;
    const course = courseTopics(source, scopeOf(product, all), product);
    return course.topics > 0 ? course : null;
  };
  if (item.kind === "suite") {
    const course = one(item);
    return course ? { mode: "course", course } : null;
  }
  if (item.kind !== "bundle" && item.kind !== "pass") return null;
  const courses = coursesOf(item, all)
    .map(one)
    .filter((c): c is CourseTopics => !!c);
  if (!courses.length) return null;
  // The Family Pass and the all-access pass open every course: a list, not every topic of every course.
  return { mode: "courses", courses, compact: item.kind === "pass" || !!item.details.family };
}

/** "27 topics · 3,609 practice questions, plus 15 mock papers". */
export function topicsLine(courses: readonly CourseTopics[]): string {
  const n = (x: number) => x.toLocaleString("en-US");
  const topics = courses.reduce((s, c) => s + c.topics, 0);
  const questions = courses.reduce((s, c) => s + c.questions, 0);
  const mocks = courses.reduce((s, c) => s + c.mocks, 0);
  const head = `${n(topics)} topic${topics === 1 ? "" : "s"} · ${n(questions)} practice question${questions === 1 ? "" : "s"}`;
  return mocks > 0 ? `${head}, plus ${n(mocks)} mock paper${mocks === 1 ? "" : "s"}` : head;
}
