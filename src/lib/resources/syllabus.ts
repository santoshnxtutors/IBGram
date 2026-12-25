import { yearLabel } from "./suite-tree";
import type { CourseTopics, TopicLine } from "./topics-covered";

/**
 * The course page's "At a glance" tiles and syllabus explorer, shaped from
 * "Topics covered" data: numbering, year groups, the tiles' counts and what
 * the higher tier adds. Names and counts only, like the data it reads.
 *
 * Pure on purpose: the server component renders it, the tests feed it fixtures.
 */

const n = (x: number) => x.toLocaleString("en-US");

/* ── At a glance ───────────────────────────────────────────────────── */

export type GlanceTile = { key: "topics" | "questions" | "ladders" | "sets" | "mocks" | "paper3"; label: string; value: number };

/** The count tiles for one or more courses (a bundle sums its courses); a tile whose count is 0 is left out. */
export function glanceTiles(courses: readonly CourseTopics[]): GlanceTile[] {
  const sum = (pick: (c: CourseTopics) => number) => courses.reduce((s, c) => s + pick(c), 0);
  const tiles: GlanceTile[] = [
    { key: "topics", label: "Topics", value: sum((c) => c.topics) },
    { key: "questions", label: "Practice questions", value: sum((c) => c.questions) },
    { key: "ladders", label: "Ladders", value: sum((c) => c.ladders) },
    { key: "sets", label: "360° mastery sets", value: sum((c) => c.sets) },
    { key: "mocks", label: "Mock papers", value: sum((c) => c.mocks) },
    { key: "paper3", label: "Paper 3 questions", value: sum((c) => c.paper3) },
  ];
  return tiles.filter((t) => t.value > 0);
}

/* ── Numbering ─────────────────────────────────────────────────────── */

const NUMBERED = /^(\d+(?:\.\d+)+)\s+(\S.*)$/;

/** "5.12 First principles" → { number: "5.12", name: "First principles" }; a title without a syllabus number keeps it whole. */
export function splitNumber(title: string): { number: string | null; name: string } {
  const m = NUMBERED.exec(title.trim());
  return m ? { number: m[1], name: m[2] } : { number: null, name: title };
}

/* ── Explorer ──────────────────────────────────────────────────────── */

/** "all": the whole topic is only in this tier; "some": some of its sub-topics are; null: nothing. */
export type Adds = "all" | "some" | null;
export type AddsCount = { topics: number; subtopics: number };

export type ExplorerTopic = TopicLine & { number: string; name: string; adds: Adds };
export type ExplorerBranch = { number: string; title: string; count: number; topics: ExplorerTopic[]; adds: AddsCount };
export type ExplorerGroup = {
  /** "MYP 4", "MYP 5", "Both years"; null when the course is not split by year (DP, a single year). */
  label: string | null;
  topics: number;
  count: number;
  branches: ExplorerBranch[];
  adds: AddsCount;
};

export type AddsSummary = {
  /** "Extended" | "HL". */
  tier: string;
  /** "Standard" | "SL". */
  lower: string;
  topics: number;
  subtopics: number;
  /** Questions the lower tier does not open. */
  questions: number;
};

export type Explorer = { groups: ExplorerGroup[]; adds: AddsSummary | null };

const addsOf = (t: TopicLine): Adds => (t.tag ? "all" : t.subtopics.some((s) => s.tag) ? "some" : null);
const countAdds = (topics: readonly ExplorerTopic[]): AddsCount => ({
  topics: topics.filter((t) => t.adds === "all").length,
  subtopics: topics.reduce((s, t) => s + t.subtopics.filter((sub) => sub.tag).length, 0),
});

/**
 * The numbered tree for one course: MYP courses over two years split into year
 * groups (MYP 4, then MYP 5); DP keeps its syllabus numbers ("5.12"). Branches
 * are numbered by their place in the course, topics within a branch in order,
 * and the numbering runs on across year groups, so every number is unique.
 */
export function explorerOf(course: CourseTopics): Explorer {
  const all = course.branches.flatMap((b) => b.topics);
  // Syllabus numbers from the titles only when every topic has one (DP); otherwise count.
  const titled = all.length > 0 && all.every((t) => splitNumber(t.title).number !== null);
  const years = [...new Set(all.map((t) => t.year))];
  const split = years.length > 1;
  const order = split ? years.sort((a, b) => (a === null ? 1 : b === null ? -1 : a - b)) : [null];

  const next = new Map<number, number>();
  const groups: ExplorerGroup[] = order.map((year) => {
    const branches: ExplorerBranch[] = [];
    course.branches.forEach((branch, b) => {
      const lines = branch.topics.filter((t) => !split || t.year === year);
      if (!lines.length) return;
      const firsts = new Set(lines.map((t) => splitNumber(t.title).number?.split(".")[0]));
      const number = titled && firsts.size === 1 ? [...firsts][0]! : String(b + 1);
      const topics: ExplorerTopic[] = lines.map((t) => {
        const own = splitNumber(t.title);
        const i = (next.get(b) ?? 0) + 1;
        next.set(b, i);
        return { ...t, number: titled ? own.number! : `${number}.${i}`, name: titled ? own.name : t.title, adds: course.tag ? addsOf(t) : null };
      });
      branches.push({ number, title: branch.title, count: topics.reduce((s, t) => s + t.count, 0), topics, adds: countAdds(topics) });
    });
    const topics = branches.flatMap((b) => b.topics);
    return {
      label: split ? (year === null ? "Both years" : yearLabel(year)) : null,
      topics: topics.length,
      count: topics.reduce((s, t) => s + t.count, 0),
      branches,
      adds: countAdds(topics),
    };
  });

  const total = countAdds(groups.flatMap((g) => g.branches.flatMap((b) => b.topics)));
  const hl = course.tag === "HL only";
  const adds =
    course.tag && total.topics + total.subtopics > 0
      ? { tier: hl ? "HL" : course.tag, lower: hl ? "SL" : "Standard", ...total, questions: all.reduce((s, t) => s + t.added, 0) }
      : null;
  return { groups, adds };
}

/** "6 topics and 9 sub-topics" | "4 sub-topics": what the toggle's "adds" view shows. */
export function addsLine(adds: AddsCount): string {
  const parts = [
    adds.topics > 0 && `${n(adds.topics)} topic${adds.topics === 1 ? "" : "s"}`,
    adds.subtopics > 0 && `${n(adds.subtopics)} sub-topic${adds.subtopics === 1 ? "" : "s"}`,
  ].filter((p): p is string => !!p);
  return parts.join(" and ");
}
