"use server";

import type { Prisma } from "@prisma/client";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { ladderState, markQuestion, markSet } from "@/lib/resources/marking";
import { questionsOf, toView, toViewResult, type ViewResult } from "@/lib/resources/questions";
import { mockOf, mockQuestions, saveSitting, sittingOf, startSitting, submitSitting } from "@/lib/resources/sitting";
import { cleanAnswers, cleanTicks, keepBest, keepFirst } from "@/lib/resources/store";
import { openSuite, type OpenSuite } from "@/lib/resources/suite";
import { findTopic, inTier, inYears } from "@/lib/resources/suite-tree";
import { ANGLES, isDp, PAPERS, type Answers, type Question, type QuestionResult, type Ticks } from "@/lib/resources/types";
import { questionLimit, TOO_FAST } from "@/lib/resources/abuse";
import { onlyOpened, openMock, serveQuestions, solutionsAllowed, trialOf, trialSetLimit, usageOf, withheld, type TrialScope } from "@/lib/resources/trial-gate";

/**
 * Everything a student does inside a suite (one subject, four banks). Each
 * action re-checks the session, the years the student holds and that the
 * question sits in those years, re-reads questions from the database and
 * marks on the server. Answers leave the server only after a Check or Submit.
 *
 * A learner whose only access is a paid 7-day trial gets the trial's share
 * (trial.ts): each action below asks `gate` for the trial and lets through
 * only what the trial may open, show or start. Full holders, tutors and staff
 * get `trial: null` and nothing changes for them.
 *
 * `{ ok: true, … }` or `{ ok: false, error }`, never a throw.
 */

type SuiteGate = { ok: true; userId: string; open: OpenSuite; trial: TrialScope | null } | { ok: false; error: string; locked?: boolean };

/**
 * `serves`: the call sends a set of questions to the browser, so it counts against the hourly ceiling that stops the bank being copied out
 * (a trial's own, lower ceiling for a trial). `withTrial`: the action needs the trial's limits (every one that serves, marks or starts).
 */
async function gate(slug: unknown, serves = false, withTrial = serves): Promise<SuiteGate> {
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,120}$/.test(slug)) return { ok: false, error: "That course does not exist." };
  const user = await getServerUser();
  if (!user) return { ok: false, error: "You were signed out. Sign in again to keep going; nothing you saved is lost." };
  const open = await openSuite(user.id, slug);
  if (!open) return { ok: false, error: "This course is not available right now." };
  if (open.years.length === 0) return { ok: false, error: "Your access to this course has ended.", locked: true };
  const trial = withTrial ? await trialOf(user, open) : null;
  if (serves && (await (trial ? trialSetLimit(trial.limits.setsPerHour) : questionLimit)(user.id))) return { ok: false, error: TOO_FAST };
  return { ok: true, userId: user.id, open, trial };
}

/** Marked results for the browser: a trial past its share of solutions gets its marks without them. */
async function viewResults(g: { userId: string; trial: TrialScope | null }, results: QuestionResult[], questions: Question[]): Promise<ViewResult[]> {
  const views = results.map((r, i) => toViewResult(r, questions[i]));
  if (!g.trial) return views;
  const allowed = await solutionsAllowed(g.userId, g.trial, questions);
  const trial = g.trial;
  return views.map((view) => (allowed.has(view.id) ? view : withheld(view, trial)));
}

/** The soft note when a trial held part of a set back. */
const noticeOf = (g: { trial: TrialScope | null }, blocked: boolean) => (blocked && g.trial ? g.trial.message : null);

/** A trial's share of a set: what it may be sent. Nothing at all, when there were questions, is the trial's message. */
async function trialShare(g: { userId: string; trial: TrialScope | null }, questions: Question[], spread = false) {
  if (!g.trial || questions.length === 0) return { ok: true as const, questions, blocked: false };
  const share = await serveQuestions(g.userId, g.trial, questions, { spread });
  if (share.questions.length === 0) return { ok: false as const, error: g.trial.message, trial: true };
  return { ok: true as const, ...share };
}

const failed = (error: unknown) => ({
  ok: false as const,
  error:
    error instanceof Error && /P2021|P2022|does not exist/.test(error.message)
      ? "Resources are not switched on in this environment yet."
      : "Something went wrong on our side. Your answers are still on this screen; try again.",
});

async function topicLadder(userId: string, poolId: string, topic: string) {
  const attempts = await prisma.resAttempt.findMany({
    where: { userId, productId: poolId, kind: "rung", topic },
    select: { rung: true, score: true, max: true },
  });
  return ladderState(attempts);
}

const cleanTopic = (open: OpenSuite, topic: unknown) => {
  if (typeof topic !== "string") return null;
  const ref = findTopic(open.suite, topic);
  return ref && inYears(ref.topic.year, open.years) && inTier(ref.topic.extended, open.extended) ? ref.path : null;
};

/** One question, checked on its own: question bank, an open rung, a mastery question. */
export async function checkSuiteQuestionAction(
  slug: string,
  questionId: string,
  answers: Record<string, string>,
  ticks?: Record<string, number[]>,
) {
  try {
    const g = await gate(slug, false, true);
    if (!g.ok) return g;
    const [q] = await questionsOf(g.open.pool.id, { ids: [String(questionId)], years: g.open.years, extended: g.open.extended });
    if (!q || q.mode === "puzzle" || q.mode === "paper") return { ok: false as const, error: "That question is not in your course." };
    // A trial checks only questions it was sent.
    if (g.trial && (await onlyOpened(g.userId, g.trial, [q])).length === 0) return { ok: false as const, error: g.trial.message, trial: true };
    if (q.mode === "ladder") {
      const ladder = await topicLadder(g.userId, g.open.pool.id, q.topic ?? "");
      if (!ladder.find((r) => r.rung === q.rung)?.open) {
        return { ok: false as const, error: `Rung ${q.rung} opens when you score 80% on rung ${(q.rung ?? 1) - 1}.` };
      }
    }
    const clean = cleanAnswers({ [q.id]: answers }, [q])[q.id];
    const ticked = cleanTicks({ [q.id]: ticks }, [q])[q.id];
    const result = markQuestion(q, clean, ticked);
    if (q.mode === "bank") await keepFirst(g.userId, { questionId: q.id, got: result.got, max: result.max });
    const [view] = await viewResults(g, [result], [q]);
    return { ok: true as const, result: view };
  } catch (error) {
    return failed(error);
  }
}

/** A practice rung on one topic: the questions, if the rung is open. */
export async function rungQuestionsAction(slug: string, topic: string, rung: number) {
  try {
    const g = await gate(slug, true);
    if (!g.ok) return g;
    const path = cleanTopic(g.open, topic);
    if (!path) return { ok: false as const, error: "That topic is not in your course." };
    if (!Number.isInteger(rung) || rung < 1 || rung > 5) return { ok: false as const, error: "Choose a rung from 1 to 5." };
    const ladder = await topicLadder(g.userId, g.open.pool.id, path);
    if (!ladder.find((r) => r.rung === rung)?.open) {
      return { ok: false as const, error: `Rung ${rung} opens when you score 80% on rung ${rung - 1}.` };
    }
    const share = await trialShare(g, await questionsOf(g.open.pool.id, { mode: "ladder", topic: path, rung, years: g.open.years, extended: g.open.extended }));
    if (!share.ok) return share;
    return { ok: true as const, questions: share.questions.map(toView), ladder, notice: noticeOf(g, share.blocked) };
  } catch (error) {
    return failed(error);
  }
}

export type MasteryPick = { topic: string; section?: string | null };

/**
 * Build a mastery set: one family (a topic, sub-topic or ultra-sub-topic) or
 * a mix of several, from the content tree; or super-sub-skills from the skill
 * tree. Angles are dealt in turn (know, do, reverse, error, explain, use) so a
 * short set still goes all the way round.
 */
export async function masterySetAction(slug: string, input: { picks?: MasteryPick[]; skills?: string[]; size?: number }) {
  try {
    const g = await gate(slug, true);
    if (!g.ok) return g;
    const size = Math.min(30, Math.max(6, Number.isInteger(input?.size) ? Number(input.size) : 12));
    const picks = (Array.isArray(input?.picks) ? input.picks : []).slice(0, 40);
    const skills = (Array.isArray(input?.skills) ? input.skills : []).filter((s) => typeof s === "string").slice(0, 40);
    if (picks.length === 0 && skills.length === 0) return { ok: false as const, error: "Choose at least one family or skill." };

    const or: Prisma.ResQuestionWhereInput[] = [];
    for (const pick of picks) {
      const path = cleanTopic(g.open, pick?.topic);
      if (!path) continue;
      const section = typeof pick.section === "string" && pick.section ? pick.section.slice(0, 120) : null;
      or.push(section ? { topic: path, OR: [{ section }, { section: { startsWith: `${section}/` } }] } : { topic: path });
    }
    for (const skill of skills) or.push({ skillPath: { startsWith: skill.slice(0, 160) } });
    if (or.length === 0) return { ok: false as const, error: "Those families are not in your course." };

    const rows = await prisma.resQuestion.findMany({
      where: {
        productId: g.open.pool.id,
        status: "published",
        mode: "mastery",
        AND: [{ OR: or }, { OR: [{ year: null }, { year: { in: g.open.years } }] }],
        ...(!g.open.extended && { extended: false }),
      },
      select: { id: true, angle: true },
    });
    // Unseen questions first, then the ones with the lowest best mark.
    const marks = await prisma.resMark.findMany({
      where: { userId: g.userId, questionId: { in: rows.map((r) => r.id) } },
      select: { questionId: true, best: true, max: true },
    });
    const score = new Map(marks.map((m) => [m.questionId, m.max > 0 ? m.best / m.max : 0]));
    // A trial builds from what it has already opened first, so its share of a topic is reused, not used up.
    const opened = g.trial ? new Set(Object.keys((await usageOf(g.userId, g.trial.productId)).q)) : null;
    const byAngle = new Map<string, { id: string; rank: number }[]>();
    for (const row of rows) {
      const list = byAngle.get(row.angle ?? "") ?? [];
      list.push({ id: row.id, rank: (opened?.has(row.id) ? -10 : 0) + (score.has(row.id) ? 1 + (score.get(row.id) ?? 0) : 0) + Math.random() * 0.5 });
      byAngle.set(row.angle ?? "", list);
    }
    for (const list of byAngle.values()) list.sort((a, b) => a.rank - b.rank);
    const chosen: string[] = [];
    while (chosen.length < size && [...byAngle.values()].some((l) => l.length)) {
      for (const angle of ANGLES) {
        const next = byAngle.get(angle.key)?.shift();
        if (next && chosen.length < size) chosen.push(next.id);
      }
    }
    if (chosen.length === 0) return { ok: false as const, error: "There are no mastery questions here yet." };
    const questions = await questionsOf(g.open.pool.id, { ids: chosen, years: g.open.years, extended: g.open.extended });
    const order = new Map(chosen.map((id, i) => [id, i]));
    questions.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const share = await trialShare(g, questions);
    if (!share.ok) return share;
    // Questions the trial could not open are dropped from the set, and the learner is told why.
    return { ok: true as const, questions: share.questions.map(toView), notice: noticeOf(g, share.blocked) };
  } catch (error) {
    return failed(error);
  }
}

type SetInput = {
  slug: string;
  kind: "rung" | "mastery";
  topic?: string;
  rung?: number;
  /** Mastery: the questions the set was built with. */
  ids?: string[];
  answers: Answers;
  ticks?: Ticks;
  startedAt?: number;
};

/** A whole practice rung or mastery set: mark, save the attempt and the best marks. */
export async function submitSuiteSetAction(input: SetInput) {
  try {
    const g = await gate(input?.slug, false, true);
    if (!g.ok) return g;
    const { userId, open } = g;

    let questions: Question[];
    let topic: string | null = null;
    if (input.kind === "rung") {
      topic = cleanTopic(open, input.topic);
      const rung = Number(input.rung);
      if (!topic) return { ok: false as const, error: "That topic is not in your course." };
      if (!Number.isInteger(rung) || rung < 1 || rung > 5) return { ok: false as const, error: "Choose a rung from 1 to 5." };
      const ladder = await topicLadder(userId, open.pool.id, topic);
      if (!ladder.find((r) => r.rung === rung)?.open) {
        return { ok: false as const, error: `Rung ${rung} opens when you score 80% on rung ${rung - 1}.` };
      }
      questions = await questionsOf(open.pool.id, { mode: "ladder", topic, rung, years: open.years, extended: open.extended });
    } else if (input.kind === "mastery") {
      const ids = (Array.isArray(input.ids) ? input.ids : []).map(String).slice(0, 30);
      questions = (await questionsOf(open.pool.id, { ids, mode: "mastery", years: open.years, extended: open.extended })).filter((q) => ids.includes(q.id));
      const topics = new Set(questions.map((q) => q.topic));
      topic = topics.size === 1 ? ([...topics][0] ?? null) : null;
    } else {
      return { ok: false as const, error: "Unknown sitting." };
    }
    // A trial hands in only the questions it was sent: the rest of a rung or set are not marked, and their solutions stay closed.
    if (g.trial && questions.length > 0) {
      questions = await onlyOpened(userId, g.trial, questions);
      if (questions.length === 0) return { ok: false as const, error: g.trial.message, trial: true };
    }
    if (questions.length === 0) return { ok: false as const, error: "There are no questions here yet." };

    const answers = cleanAnswers(input.answers, questions);
    const ticks = cleanTicks(input.ticks, questions);
    const marked = markSet(questions, answers, ticks);
    const now = Date.now();
    const started =
      typeof input.startedAt === "number" && input.startedAt > now - 6 * 3_600_000 && input.startedAt <= now ? new Date(input.startedAt) : null;

    const attempt = await prisma.$transaction(async (tx) => {
      const row = await tx.resAttempt.create({
        data: {
          userId,
          productId: open.pool.id,
          kind: input.kind,
          rung: input.kind === "rung" ? Number(input.rung) : null,
          topic,
          score: marked.score,
          max: marked.max,
          byCriterion: marked.byCriterion,
          detail: { questionIds: questions.map((q) => q.id), answers, ticks } as Prisma.InputJsonValue,
          startedAt: started,
        },
        select: { id: true },
      });
      await keepBest(tx, userId, marked.results.map((r) => ({ questionId: r.id, got: r.got, max: r.max })), true);
      return row;
    });

    return {
      ok: true as const,
      attemptId: attempt.id,
      score: marked.score,
      max: marked.max,
      byCriterion: marked.byCriterion,
      results: await viewResults(g, marked.results, questions),
      ladder: input.kind === "rung" && topic ? await topicLadder(userId, open.pool.id, topic) : null,
    };
  } catch (error) {
    return failed(error);
  }
}

/* ── Mock exam room ─────────────────────────────────────────────────── */

/** Begin (or resume) a mock. The clock starts here, on the server, never on page load. */
export async function startMockAction(slug: string, mockKey: string) {
  try {
    const g = await gate(slug, true);
    if (!g.ok) return g;
    const mock = mockOf(g.open, String(mockKey));
    if (!mock) return { ok: false as const, error: "That mock is not in your course." };
    const questions = await mockQuestions(g.open, mock.key);
    if (questions.length === 0) return { ok: false as const, error: "This mock is being prepared. Check back shortly." };
    // A trial opens its own number of mock papers (one, by default), whichever the learner picks first; that one stays open.
    if (g.trial && !(await openMock(g.userId, g.trial, mock))) return { ok: false as const, error: g.trial.message, trial: true };
    const sitting = await startSitting(g.userId, g.open.pool.id, mock.key, mock.minutes);
    return {
      ok: true as const,
      sitting: { id: sitting.id, endsAt: sitting.endsAt.toISOString(), answers: sitting.answers, flags: sitting.flags },
      questions: questions.map(toView),
      now: new Date().toISOString(),
    };
  } catch (error) {
    return failed(error);
  }
}

/** Autosave, every few seconds and on every flag. */
export async function saveMockAction(slug: string, sittingId: string, answers: Answers, flags: string[]) {
  try {
    const g = await gate(slug);
    if (!g.ok) return g;
    const sitting = await sittingOf(g.userId, String(sittingId));
    if (!sitting || sitting.productId !== g.open.pool.id) return { ok: false as const, error: "That sitting was not found." };
    const questions = await mockQuestions(g.open, sitting.mock);
    const outcome = await saveSitting(g.userId, sitting.id, questions, answers, flags);
    if (outcome === "closed") return { ok: false as const, error: "Time is up. Your saved answers will be marked.", closed: true };
    return { ok: true as const, savedAt: new Date().toISOString() };
  } catch (error) {
    return failed(error);
  }
}

/** Hand in: mark what was saved (or what is on screen, while the clock allows) and show results by criterion. */
export async function submitMockAction(slug: string, sittingId: string, answers?: Answers) {
  try {
    const g = await gate(slug);
    if (!g.ok) return g;
    const sitting = await sittingOf(g.userId, String(sittingId));
    if (!sitting || sitting.productId !== g.open.pool.id) return { ok: false as const, error: "That sitting was not found." };
    const questions = await mockQuestions(g.open, sitting.mock);
    const done = await submitSitting(g.userId, sitting.id, questions, answers);
    if (!done) return { ok: false as const, error: "That sitting was not found." };
    const attempt = await prisma.resAttempt.findFirst({
      where: { id: done.attemptId, userId: g.userId },
      select: { id: true, score: true, max: true, byCriterion: true, detail: true },
    });
    if (!attempt) return { ok: false as const, error: "Your paper was handed in; open it from Mock exams." };
    const detail = (attempt.detail ?? {}) as { answers?: Answers };
    const marked = markSet(questions, detail.answers ?? {}, {});
    return {
      ok: true as const,
      attemptId: attempt.id,
      score: attempt.score,
      max: attempt.max,
      byCriterion: attempt.byCriterion,
      results: marked.results.map((r, i) => toViewResult(r, questions[i])),
    };
  } catch (error) {
    return failed(error);
  }
}

/**
 * Question bank: one topic's questions, without answers, with the student's
 * first-check marks. `paper` (DP only): one exam paper's questions, as the
 * Paper 3 studio asks for "P3"; Paper 3 is for HL (extended) holders only.
 */
export async function bankQuestionsAction(slug: string, topic: string, paper?: string) {
  try {
    const g = await gate(slug, true);
    if (!g.ok) return g;
    const path = cleanTopic(g.open, topic);
    if (!path) return { ok: false as const, error: "That topic is not in your course." };
    let onePaper: string | undefined;
    if (paper !== undefined && paper !== null) {
      if (typeof paper !== "string" || !isDp(g.open.pool.programme) || !(PAPERS as readonly string[]).includes(paper)) return { ok: false as const, error: "That paper is not in your course." };
      if (paper === "P3" && !g.open.extended) return { ok: false as const, error: "Paper 3 is for HL only." };
      onePaper = paper;
    }
    let questions = await questionsOf(g.open.pool.id, { mode: "bank", topic: path, years: g.open.years, extended: g.open.extended, paper: onePaper });
    // A trial meets Paper 3 investigations in the Paper 3 studio only, so a topic's bank never spends them unasked.
    if (g.trial && !onePaper) questions = questions.filter((q) => q.paper !== "P3");
    const share = await trialShare(g, questions, true);
    if (!share.ok) return share;
    questions = share.questions;
    const marks = await prisma.resMark.findMany({
      where: { userId: g.userId, questionId: { in: questions.map((q) => q.id) } },
      select: { questionId: true, best: true, max: true },
    });
    return {
      ok: true as const,
      questions: questions.map(toView),
      marks: Object.fromEntries(marks.map((m) => [m.questionId, { best: m.best, max: m.max }])),
      // Some of this topic stayed closed: the trial's share of it is used up.
      notice: noticeOf(g, share.blocked),
    };
  } catch (error) {
    return failed(error);
  }
}
