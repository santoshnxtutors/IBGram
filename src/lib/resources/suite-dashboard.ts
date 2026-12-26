import "server-only";

import { prisma } from "@/lib/db";

import { addTally, estimatedMypGrade, ladderState, levelFor, masteryOf, type RungState } from "./marking";
import { dpCourseOf, labelsFor, paperOfMock, type CourseLabels, type DpCourse } from "./programme";
import { outlineOf } from "./questions";
import type { OpenSuite } from "./suite";
import { inTier, inYears, mockLower, mockOpen, sectionExtended, subtopicsInTier, topicsOf, type SuiteYear } from "./suite-tree";
import { profileFor } from "./subjects";
import { ANGLES, PAPERS, isDp, type PaperKey, type Tally } from "./types";

/**
 * Everything the suite hub shows, in one pass, as plain JSON for the client:
 * the tree trimmed to the student's years, counts, their ladder per topic,
 * mastery per area, criterion levels and the next thing worth doing. No
 * question text and no answers: those load per screen through the actions.
 */

export type AreaView = {
  key: string;
  title: string;
  /** "sub" (a sub-topic, the family) or "ultra". */
  depth: "sub" | "ultra";
  total: number;
  angles: string[];
  tried: number;
  share: number;
  mastered: boolean;
};

export type TopicView = {
  path: string;
  branch: string;
  title: string;
  year: SuiteYear | null;
  extended: boolean;
  keyIdeas: string | null;
  bank: { total: number; done: number };
  /** Extended / HL holders: the bank without its Extended-only / HL-only questions (the "SL topics only" view). */
  lowerBank?: { total: number; done: number };
  ladder: { total: number; rungs: RungState[]; passed: number };
  mastery: { total: number; subtopics: (AreaView & { ultras: AreaView[] })[] };
  /** DP only: Paper 3 questions in this topic's bank (the Paper 3 studio). */
  p3?: number;
  /** DP only: the bank by exam paper, so the paper filter can count each topic. */
  papers?: Partial<Record<PaperKey, { total: number; done: number }>>;
};

export type SkillView = {
  slug: string;
  title: string;
  subs: { slug: string; title: string; leaves: { path: string; title: string; total: number; share: number; tried: number; mastered: boolean }[] }[];
};

export type MockView = {
  key: string;
  title: string;
  minutes: number;
  summary: string;
  year: SuiteYear | null;
  /** The Level up (Elite) section. */
  elite: boolean;
  /** A Standard / SL paper shown to an Extended / HL holder, in its own "extra practice" group. */
  lower: boolean;
  /** DP only: which paper the mock is ("P1", "P2", "P3"). */
  paper?: PaperKey | null;
  questions: number;
  marks: number;
  inProgress: { id: string; endsAt: string } | null;
  attempts: { id: string; at: string; score: number; max: number }[];
};

/** Progress on one part of the course: bank questions tried, ladder rungs passed, mastery sets mastered. */
export type TierProgress = {
  bank: { total: number; done: number };
  ladder: { total: number; passed: number };
  mastery: { total: number; mastered: number };
};

export type CriterionView = { key: string; name: string; got: number; max: number; level: number | null; band: string | null };

export type Dashboard = {
  /** The pool's subject ("Mathematics", "Biology"…): criterion names, tasks and keys follow it. */
  subject: string;
  /** The pool's programme ("MYP", "IB DP"): labelsFor(programme) gives the course's words. */
  programme: string | null;
  /** DP maths: AA or AI (the calculator rule on Paper 1 follows it); null otherwise. */
  course: DpCourse | null;
  years: number[];
  /** false: Standard holder (Extended-only topics, sub-topics, questions and mocks are hidden). */
  extended: boolean;
  family: OpenSuite["family"];
  until: string | null;
  topics: TopicView[];
  skills: SkillView[];
  mocks: MockView[];
  criteria: CriterionView[];
  totals: { bank: number; ladder: number; mastery: number; done: number };
  /**
   * Extended / HL holders: progress on the part of the course the lower tier shares (Standard / SL)
   * and on the rest (Extended / AHL), side by side. Null for Standard / SL holders.
   */
  split: { lower: TierProgress; higher: TierProgress } | null;
  /** MYP only: the estimated grade 1–7 from the four criterion levels (0–32), once each criterion has enough work. */
  grade: { grade: number; total: number; levels: Record<string, number> } | null;
  next: { kind: "rung" | "mastery" | "mock" | "bank"; topic?: string; rung?: number; title: string; why: string } | null;
  /** Whole weeks to the May eAssessment window. */
  weeksToExam: number;
};

/** The May eAssessment window opens about here; editable once exam dates live in admin. */
const MAY_EXAMS = Date.UTC(2027, 4, 10);

export async function suiteDashboard(userId: string, open: OpenSuite): Promise<Dashboard> {
  const poolId = open.pool.id;
  const [outline, marks, attempts, sittings] = await Promise.all([
    outlineOf(poolId, open.years, open.extended),
    prisma.resMark.findMany({
      where: { userId, question: { productId: poolId } },
      select: { questionId: true, best: true, max: true },
    }),
    prisma.resAttempt.findMany({
      where: { userId, productId: poolId },
      orderBy: { createdAt: "desc" },
      take: 500,
      select: { id: true, kind: true, rung: true, topic: true, score: true, max: true, byCriterion: true, detail: true, createdAt: true },
    }),
    prisma.resSitting.findMany({
      where: { userId, productId: poolId, submittedAt: null, endsAt: { gt: new Date(Date.now() - 60_000) } },
      select: { id: true, mock: true, endsAt: true },
    }),
  ]);
  const mark = new Map(marks.map((m) => [m.questionId, m]));
  const programme = open.pool.programme ?? null;
  const dp = isDp(programme);
  const labels = labelsFor(programme, { subject: open.pool.subject, hl: open.extended });

  const topics: TopicView[] = [];
  const blank = (): TierProgress => ({ bank: { total: 0, done: 0 }, ladder: { total: 0, passed: 0 }, mastery: { total: 0, mastered: 0 } });
  const split = open.extended ? { lower: blank(), higher: blank() } : null;
  for (const ref of topicsOf(open.suite)) {
    if (!inYears(ref.topic.year, open.years) || !inTier(ref.topic.extended, open.extended)) continue;
    const here = outline.filter((q) => q.topic === ref.path);
    const bank = here.filter((q) => q.mode === "bank");
    const ladderQs = here.filter((q) => q.mode === "ladder");
    const masteryQs = here.filter((q) => q.mode === "mastery");
    const rungs = ladderState(attempts.filter((a) => a.kind === "rung" && a.topic === ref.path));

    const area = (key: string, title: string, depth: "sub" | "ultra", qs: typeof masteryQs): AreaView => {
      const rows = qs.map((q) => mark.get(q.id)).filter((m): m is NonNullable<typeof m> => !!m);
      const m = masteryOf(rows, qs.length);
      return {
        key,
        title,
        depth,
        total: qs.length,
        angles: ANGLES.filter((a) => qs.some((q) => q.angle === a.key)).map((a) => a.key),
        tried: m.tried,
        share: m.share,
        mastered: m.mastered,
      };
    };
    // Standard / SL holders do not see Extended-only / HL-only sub-topics (or ultras) of a shared topic.
    const subtopics = subtopicsInTier(ref.topic.subtopics, open.extended).map((sub) => {
      const inSub = masteryQs.filter((q) => q.section === sub.slug || q.section?.startsWith(`${sub.slug}/`));
      return {
        ...area(sub.slug, sub.title, "sub", inSub),
        ultras: sub.ultras.map((u) => area(`${sub.slug}/${u.slug}`, u.title, "ultra", inSub.filter((q) => q.section === `${sub.slug}/${u.slug}`))),
      };
    });

    // A question is on the higher side when it, its topic or its mock is Extended-only / HL-only (stored on import).
    const lowerBank = bank.filter((q) => !q.extended);
    if (split) {
      for (const q of bank) {
        const side = q.extended ? split.higher : split.lower;
        side.bank.total += 1;
        if (mark.has(q.id)) side.bank.done += 1;
      }
      if (ladderQs.length) {
        const side = ref.topic.extended ? split.higher : split.lower;
        side.ladder.total += rungs.length;
        side.ladder.passed += rungs.filter((r) => r.passed).length;
      }
      for (const sub of subtopics) {
        if (!sub.total) continue;
        const side = ref.topic.extended || sectionExtended(ref.topic, sub.key) ? split.higher : split.lower;
        side.mastery.total += 1;
        if (sub.mastered) side.mastery.mastered += 1;
      }
    }

    topics.push({
      path: ref.path,
      branch: ref.branch.title,
      title: ref.topic.title,
      year: ref.topic.year,
      extended: !!ref.topic.extended,
      keyIdeas: ref.topic.keyIdeas ?? null,
      bank: { total: bank.length, done: bank.filter((q) => mark.has(q.id)).length },
      ...(open.extended && { lowerBank: { total: lowerBank.length, done: lowerBank.filter((q) => mark.has(q.id)).length } }),
      ladder: { total: ladderQs.length, rungs, passed: rungs.filter((r) => r.passed).length },
      mastery: { total: masteryQs.length, subtopics },
      ...(dp && {
        p3: bank.filter((q) => q.paper === "P3").length,
        papers: Object.fromEntries(
          PAPERS.map((p) => {
            const onPaper = bank.filter((q) => q.paper === p);
            return [p, { total: onPaper.length, done: onPaper.filter((q) => mark.has(q.id)).length }];
          }),
        ),
      }),
    });
  }

  const skills: SkillView[] = open.suite.skills.map((skill) => ({
    slug: skill.slug,
    title: skill.title,
    subs: skill.subs.map((sub) => ({
      slug: sub.slug,
      title: sub.title,
      leaves: sub.leaves.map((leaf) => {
        const path = `${skill.slug}/${sub.slug}/${leaf.slug}`;
        const qs = outline.filter((q) => q.mode === "mastery" && q.skillPath === path);
        const rows = qs.map((q) => mark.get(q.id)).filter((m): m is NonNullable<typeof m> => !!m);
        const m = masteryOf(rows, qs.length);
        return { path, title: leaf.title, total: qs.length, share: m.share, tried: m.tried, mastered: m.mastered };
      }),
    })),
  }));

  // A mock with no questions yet (DP mocks are still being written) is not shown.
  // A higher tier includes the lower tier's papers: they show in their own group (lower: true).
  const mocks: MockView[] = open.suite.mocks
    .filter((mock) => inYears(mock.year, open.years) && mockOpen(mock.tier, open.extended))
    .filter((mock) => outline.some((q) => q.mode === "paper" && q.mock === mock.key))
    .map((mock) => {
      const qs = outline.filter((q) => q.mode === "paper" && q.mock === mock.key);
      const sitting = sittings.find((s) => s.mock === mock.key);
      return {
        key: mock.key,
        title: mock.title,
        minutes: mock.minutes,
        summary: mock.summary,
        year: mock.year,
        elite: mock.elite,
        lower: mockLower(mock.tier, open.extended),
        ...(dp && { paper: paperOfMock(mock.key) }),
        questions: qs.length,
        marks: 0,
        inProgress: sitting ? { id: sitting.id, endsAt: sitting.endsAt.toISOString() } : null,
        attempts: attempts
          .filter((a) => a.kind === "paper" && (a.detail as { mock?: string } | null)?.mock === mock.key)
          .slice(0, 10)
          .map((a) => ({ id: a.id, at: a.createdAt.toISOString(), score: a.score, max: a.max })),
      };
    });

  // Criterion levels (DP: assessment objectives) from the last 40 sittings of any kind, so they follow current form.
  const tally: Tally = {};
  for (const a of attempts.slice(0, 40)) addTally(tally, a.byCriterion);
  const criteria: CriterionView[] = labels.objectives.map(({ key, name }) => {
    const row = tally[key] ?? { got: 0, max: 0 };
    // The MYP bands (1–2 … 7–8) belong to MYP criteria; a DP objective shows its share of marks instead.
    const level = dp ? null : levelFor(row.got, row.max);
    return { key, name, got: row.got, max: row.max, level: level?.level ?? null, band: level?.band ?? null };
  });

  const totals = {
    bank: topics.reduce((n, t) => n + t.bank.total, 0),
    ladder: topics.reduce((n, t) => n + t.ladder.total, 0),
    mastery: topics.reduce((n, t) => n + t.mastery.total, 0),
    done: marks.length,
  };

  return {
    subject: profileFor(open.pool.subject).subject,
    programme,
    course: dp ? (dpCourseOf(open.pool) ?? dpCourseOf(open.product)) : null,
    years: open.years,
    extended: open.extended,
    family: open.family,
    until: open.until?.toISOString() ?? null,
    topics,
    skills,
    mocks,
    criteria,
    totals,
    // Both sides need questions: a course with no lower-tier part (or no higher one yet) shows no split.
    split: split && split.lower.bank.total > 0 && split.higher.bank.total > 0 ? split : null,
    // DP grade boundaries change every exam session, so DP shows each objective's share of marks and no grade.
    grade: dp ? null : estimatedMypGrade(criteria),
    next: nextStep(topics, criteria, mocks, labels),
    weeksToExam: Math.max(0, Math.round((MAY_EXAMS - Date.now()) / (7 * 864e5))),
  };
}

/** One honest suggestion: carry on a rung in progress, else the weakest criterion's topic, else a mock. */
export function nextStep(
  topics: TopicView[],
  criteria: CriterionView[],
  mocks: MockView[],
  labels: Pick<CourseLabels, "weakestWhy" | "startWhy"> = labelsFor("MYP"),
): Dashboard["next"] {
  const live = mocks.find((m) => m.inProgress);
  if (live) return { kind: "mock", title: live.title, why: "Your mock is still running. The clock has not stopped." };
  const started = topics.find((t) => t.ladder.total > 0 && t.ladder.passed > 0 && t.ladder.passed < 5);
  if (started) {
    const rung = started.ladder.rungs.find((r) => r.open && !r.passed)?.rung ?? 1;
    return { kind: "rung", topic: started.path, rung, title: `${started.title} · Rung ${rung}`, why: "Pick up where you left off on the ladder." };
  }
  const measured = criteria.filter((c) => c.max > 0).sort((a, b) => a.got / a.max - b.got / b.max)[0];
  const first = topics.find((t) => t.ladder.total > 0);
  if (!first) return null;
  if (measured) {
    return {
      kind: "rung",
      topic: first.path,
      rung: 1,
      title: `${first.title} · Rung 1`,
      why: labels.weakestWhy(measured.key, measured.name),
    };
  }
  return { kind: "rung", topic: first.path, rung: 1, title: `${first.title} · Rung 1`, why: labels.startWhy };
}
