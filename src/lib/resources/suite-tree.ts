/**
 * A suite is one subject with all four banks (question bank, practice ladder,
 * 360° mastery, mock papers). Its two trees live in the product's `content`:
 *
 *   content tree  branch › topic › sub-topic › ultra-sub-topic
 *   skill tree    skill › sub-skill › super-sub-skill
 *
 * Questions point into them by path: `topic` = "algebra/quadratics",
 * `section` (mastery) = "equations/by-factorising" inside that topic, and
 * `skillPath` = "algebraic-manipulation/factorising/monic-trinomial".
 *
 * Pure on purpose: the server, the importer and the browser all read it.
 */

export type MypYear = 4 | 5;
/** A suite year: MYP 4 or 5, or DP 1 or 2 (first and second year of the Diploma). */
export type SuiteYear = MypYear | 1 | 2;

/**
 * `extended` on a sub-topic or ultra: Extended-only (MYP maths) or HL only (DP),
 * inside a topic open to both tiers. An ultra inside an Extended-only sub-topic
 * is Extended-only too, whatever its own flag says.
 */
export type SuiteUltra = { slug: string; title: string; extended?: boolean };
export type SuiteSubtopic = { slug: string; title: string; extended?: boolean; ultras: SuiteUltra[] };
export type SuiteTopic = {
  slug: string;
  title: string;
  /** 4 or 5; null when the topic belongs to both years. */
  year: SuiteYear | null;
  /** MYP maths: Extended-only topics. */
  extended?: boolean;
  /** One or two lines shown above the topic, public. */
  keyIdeas?: string;
  subtopics: SuiteSubtopic[];
};
export type SuiteBranch = { slug: string; title: string; topics: SuiteTopic[] };

export type SkillLeaf = { slug: string; title: string };
export type SkillSub = { slug: string; title: string; leaves: SkillLeaf[] };
export type Skill = { slug: string; title: string; subs: SkillSub[] };

export type SuiteMock = {
  key: string;
  title: string;
  year: SuiteYear | null;
  minutes: number;
  /** What the paper is for, in a line. */
  summary: string;
  /** MYP maths: a paper for one tier only ("standard" or "extended"); null for both. */
  tier: "standard" | "extended" | null;
  /** The Level up (Elite) section: hard papers above grade 7. */
  elite: boolean;
};

export type SuiteContent = {
  branches: SuiteBranch[];
  skills: Skill[];
  mocks: SuiteMock[];
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const str = (v: unknown, max = 160) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);
const year = (v: unknown): SuiteYear | null => (v === 1 || v === 2 || v === 4 || v === 5 ? v : null);

/** Read a product's `content` as a suite, dropping anything malformed. Never throws. */
export function readSuite(content: unknown): SuiteContent {
  const c = (content && typeof content === "object" ? content : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v : []) as Record<string, unknown>[];
  const ok = (o: Record<string, unknown>) => typeof o?.slug === "string" && SLUG.test(o.slug) && !!str(o.title);

  const branches: SuiteBranch[] = list(c.branches).filter(ok).map((b) => ({
    slug: String(b.slug),
    title: str(b.title)!,
    topics: list(b.topics).filter(ok).map((t) => ({
      slug: String(t.slug),
      title: str(t.title)!,
      year: year(t.year),
      extended: t.extended === true,
      keyIdeas: str(t.keyIdeas, 400) ?? undefined,
      subtopics: list(t.subtopics).filter(ok).map((s) => ({
        slug: String(s.slug),
        title: str(s.title)!,
        extended: s.extended === true,
        ultras: list(s.ultras).filter(ok).map((u) => ({ slug: String(u.slug), title: str(u.title)!, extended: u.extended === true })),
      })),
    })),
  }));
  const skills: Skill[] = list(c.skills).filter(ok).map((k) => ({
    slug: String(k.slug),
    title: str(k.title)!,
    subs: list(k.subs).filter(ok).map((s) => ({
      slug: String(s.slug),
      title: str(s.title)!,
      leaves: list(s.leaves).filter(ok).map((l) => ({ slug: String(l.slug), title: str(l.title)! })),
    })),
  }));
  const mocks: SuiteMock[] = list(c.mocks)
    .filter((m) => typeof m?.key === "string" && SLUG.test(m.key as string) && !!str(m.title))
    .map((m) => ({
      key: String(m.key),
      title: str(m.title)!,
      year: year(m.year),
      minutes: Number.isInteger(m.minutes) && (m.minutes as number) > 0 && (m.minutes as number) <= 240 ? (m.minutes as number) : 120,
      summary: str(m.summary, 400) ?? "",
      tier: m.tier === "standard" || m.tier === "extended" ? m.tier : null,
      elite: m.elite === true,
    }));
  return { branches, skills, mocks };
}

export type TopicRef = { path: string; branch: SuiteBranch; topic: SuiteTopic };

/** Every topic with its path, in syllabus order. */
export function topicsOf(suite: SuiteContent): TopicRef[] {
  return suite.branches.flatMap((branch) => branch.topics.map((topic) => ({ path: `${branch.slug}/${topic.slug}`, branch, topic })));
}

export function findTopic(suite: SuiteContent, path: string): TopicRef | null {
  return topicsOf(suite).find((t) => t.path === path) ?? null;
}

/** Every super-sub-skill path, with its titles. */
export function skillLeavesOf(suite: SuiteContent): { path: string; skill: Skill; sub: SkillSub; leaf: SkillLeaf }[] {
  return suite.skills.flatMap((skill) =>
    skill.subs.flatMap((sub) => sub.leaves.map((leaf) => ({ path: `${skill.slug}/${sub.slug}/${leaf.slug}`, skill, sub, leaf }))),
  );
}

/** Is something Extended-only open to this holder? Standard holders see only what is not. */
export function inTier(extendedOnly: boolean | null | undefined, extended: boolean): boolean {
  return extended || !extendedOnly;
}

/**
 * A topic's sub-topics open to this holder, each with the ultras open to them:
 * Standard (MYP) / SL (DP) holders lose the Extended-only / HL-only ones.
 */
export function subtopicsInTier(subtopics: readonly SuiteSubtopic[], extended: boolean): SuiteSubtopic[] {
  return subtopics
    .filter((sub) => inTier(sub.extended, extended))
    .map((sub) => ({ ...sub, ultras: sub.ultras.filter((u) => inTier(u.extended, extended)) }));
}

/** Is a mastery section ("sub" or "sub/ultra") of this topic Extended-only, by its sub-topic or its ultra? */
export function sectionExtended(topic: Pick<SuiteTopic, "subtopics">, section: string | null | undefined): boolean {
  if (!section) return false;
  const [subSlug, ultraSlug] = section.split("/");
  const sub = topic.subtopics.find((s) => s.slug === subSlug);
  if (!sub) return false;
  if (sub.extended) return true;
  return ultraSlug !== undefined && sub.ultras.some((u) => u.slug === ultraSlug && u.extended === true);
}

/** Is a mock paper for this holder's tier? Each tier sees its own papers and the shared ones. */
export function mockInTier(tier: "standard" | "extended" | null, extended: boolean): boolean {
  return tier === null || (tier === "extended") === extended;
}

/**
 * Can this holder sit a mock paper? A higher tier includes the lower one, as the syllabus does:
 * Extended (MYP) / HL (DP) holders sit every paper, Standard / SL holders their own and the shared ones.
 */
export function mockOpen(tier: "standard" | "extended" | null, extended: boolean): boolean {
  return extended || tier !== "extended";
}

/** Is a mock a lower-tier paper (Standard / SL) open to a higher-tier holder as extra practice? */
export function mockLower(tier: "standard" | "extended" | null, extended: boolean): boolean {
  return extended && tier === "standard";
}

/** Is something tagged with `tagged` (null: both years) open to a holder of `years`? */
export function inYears(tagged: number | null | undefined, years: readonly number[]): boolean {
  if (years.length === 0) return false;
  return tagged == null || years.includes(tagged);
}

/** "MYP 4", "MYP 5", "MYP 4–5". */
export function yearsLabel(years: readonly number[]): string {
  const sorted = [...new Set(years)].sort();
  const programme = sorted.length > 0 && sorted.every((y) => y <= 2) ? "DP" : "MYP";
  if (sorted.length === 0) return programme;
  return sorted.length === 1 ? `${programme} ${sorted[0]}` : `${programme} ${sorted[0]}–${sorted[sorted.length - 1]}`;
}

/** "MYP 4", "DP 1": years 1–2 are Diploma years, 4–5 MYP years. */
export function yearLabel(year: number): string {
  return year <= 2 ? `DP ${year}` : `MYP ${year}`;
}
