"use server";

import type { Prisma } from "@prisma/client";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { ladderState, markQuestion, markSet } from "@/lib/resources/marking";
import { toViewMap } from "@/lib/resources/concept-map";
import { cleanWriting } from "@/lib/resources/writing";
import { saveWriting } from "@/lib/resources/writing-db";
import { cleanRemark, type RemarkItem } from "@/lib/resources/remarks";
import { saveRemark } from "@/lib/resources/remarks-db";
import { mapOf, roomIndex, roomOf } from "@/lib/resources/rooms";
import { openSections, placesOf, toViewRoom, TRIAL_SECTIONS } from "@/lib/resources/room";
import { buildPractice, practiceOf } from "@/lib/resources/practice-paper";
import { dpCourseOf, paperRules } from "@/lib/resources/programme";
import { bankMarksOf, outlineOf, questionsOf, toView, toViewResult, type ViewResult } from "@/lib/resources/questions";
import { afterReview, planFor, SAVED_KINDS, type RemindChoice, type SavedKind } from "@/lib/resources/review-plan";
import { dropItem, keepItem, SAVED_FULL, savedItem } from "@/lib/resources/saved";
import { mockOf, mockQuestions, openSitting, saveSitting, sittingOf, sittingQuestions, startSitting, submitSitting } from "@/lib/resources/sitting";
import { cleanAnswers, cleanTicks, keepBest, keepFirst } from "@/lib/resources/store";
import { openSuite, type OpenSuite } from "@/lib/resources/suite";
import { findTopic, inTier, inYears, topicsOf } from "@/lib/resources/suite-tree";
import { ANGLES, isDp, PAPERS, type Answers, type Question, type QuestionResult, type Ticks } from "@/lib/resources/types";
import { questionLimit, TOO_FAST } from "@/lib/resources/abuse";
import { onlyOpened, openMock, serveQuestions, solutionsAllowed, trialOf, trialSetLimit, usageOf, withheld, type TrialScope } from "@/lib/resources/trial-gate";
import { REVEAL_COPY } from "@/lib/resources/reveal";
import {
  cleanPaper,
  keepFirstParts,
  markServed,
  openTicks,
  revealCheck,
  revealFull,
  revealGiveUp,
  revealLimit,
  revealOf,
  revealSet,
  revealStateOf,
  revealStuck,
  revealViews,
  type RevealMove,
  type RevealScope,
} from "@/lib/resources/reveal-gate";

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
 * A student practising (bank, Paper 3, rungs, mastery) also gets `reveal`
 * (reveal-gate.ts, "try first, then see"): each part shows only what its stage
 * allows, and the rest never leaves the server. `reveal: null` (tutors,
 * teachers, staff, or `details.reveal.enabled: false`) is today's behaviour.
 *
 * `{ ok: true, … }` or `{ ok: false, error }`, never a throw.
 */

type SuiteGate = { ok: true; userId: string; open: OpenSuite; trial: TrialScope | null; reveal: RevealScope | null } | { ok: false; error: string; locked?: boolean };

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
  const reveal = withTrial ? await revealOf(user, open) : null;
  return { ok: true, userId: user.id, open, trial, reveal };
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

/** Of these mock questions, the ones on a paper this student has handed in (each then has a mark). */
async function handedIn(userId: string, questions: Question[]): Promise<Question[]> {
  const rows = await prisma.resMark.findMany({ where: { userId, questionId: { in: questions.map((q) => q.id) } }, select: { questionId: true } });
  const marked = new Set(rows.map((r) => r.questionId));
  return questions.filter((q) => marked.has(q.id));
}

/** One practice question the student may check or open: in their course, sent to a trial, on an open rung. */
async function practiceQuestion(g: Extract<SuiteGate, { ok: true }>, questionId: string) {
  const [q] = await questionsOf(g.open.pool.id, { ids: [String(questionId)], years: g.open.years, extended: g.open.extended });
  if (!q || q.mode === "puzzle") return { ok: false as const, error: "That question is not in your course." };
  // A mock's question may be tried again from My list, but only once its paper was handed in: it stays unseen until then.
  if (q.mode === "paper") {
    return (await handedIn(g.userId, [q])).length ? { ok: true as const, q } : { ok: false as const, error: "That question is not in your course." };
  }
  // A trial checks only questions it was sent.
  if (g.trial && (await onlyOpened(g.userId, g.trial, [q])).length === 0) return { ok: false as const, error: g.trial.message, trial: true };
  if (q.mode === "ladder") {
    const ladder = await topicLadder(g.userId, g.open.pool.id, q.topic ?? "");
    if (!ladder.find((r) => r.rung === q.rung)?.open) {
      return { ok: false as const, error: `Rung ${q.rung} opens when you score 80% on rung ${(q.rung ?? 1) - 1}.` };
    }
  }
  return { ok: true as const, q };
}

/** The view of one question after a reveal move, the bank's counted marks kept, and any fair-use words. */
async function afterMove(g: Extract<SuiteGate, { ok: true }> & { reveal: RevealScope }, q: Question, out: RevealMove) {
  if (q.mode === "bank" && out.counted) await keepFirstParts(g.userId, q.id, out.memo, out.result.max);
  const [view] = await revealViews(g.reveal, g.trial, [out.result], [q], { [q.id]: out.memo });
  return { ok: true as const, result: view, notice: out.refused?.message ?? null };
}

/**
 * One question, checked on its own: question bank, an open rung, a mastery question. Under the
 * reveal rule only attempted parts are marked, and `paper` lists self-marked parts done on paper.
 */
export async function checkSuiteQuestionAction(
  slug: string,
  questionId: string,
  answers: Record<string, string>,
  ticks?: Record<string, number[]>,
  paper?: string[],
) {
  try {
    const g = await gate(slug, false, true);
    if (!g.ok) return g;
    const found = await practiceQuestion(g, questionId);
    if (!found.ok) return found;
    const { q } = found;
    const clean = cleanAnswers({ [q.id]: answers }, [q])[q.id];
    const ticked = cleanTicks({ [q.id]: ticks }, [q])[q.id];
    // A mock already handed in: its results page showed every solution, so nothing is held back here.
    if (q.mode === "paper") return { ok: true as const, result: toViewResult(markQuestion(q, clean, ticked), q), notice: null };
    if (g.reveal) {
      const reveal = g.reveal;
      const out = await revealCheck(reveal, q, { answers: clean, ticks: ticked }, cleanPaper(paper, q));
      return await afterMove({ ...g, reveal }, q, out);
    }
    const result = markQuestion(q, clean, ticked);
    if (q.mode === "bank") await keepFirst(g.userId, { questionId: q.id, got: result.got, max: result.max });
    const [view] = await viewResults(g, [result], [q]);
    return { ok: true as const, result: view, notice: null };
  } catch (error) {
    return failed(error);
  }
}

/**
 * "I'm stuck" (the method step), "Show full solution" / "Show worked solution" (the whole part), or
 * "I give up on this question" (mastery: every shut part in full). Students under the reveal rule
 * only; everyone else already sees everything after Check.
 */
export async function revealSuitePartAction(
  slug: string,
  questionId: string,
  input: { part?: string; how: "stuck" | "full" | "give-up"; answers?: Record<string, string>; ticks?: Record<string, number[]> },
) {
  try {
    const g = await gate(slug, false, true);
    if (!g.ok) return g;
    if (!g.reveal) return { ok: false as const, error: "Everything is already open to you after Check." };
    if (await revealLimit(g.userId)) return { ok: false as const, error: TOO_FAST };
    const found = await practiceQuestion(g, questionId);
    if (!found.ok) return found;
    const { q } = found;
    if (q.mode === "paper") return { ok: false as const, error: "Everything is already open to you after Check." };
    const reveal = g.reveal;
    const how = input?.how;
    const label = typeof input?.part === "string" ? input.part : "";
    if (how !== "give-up" && !q.parts.some((p) => p.label === label)) return { ok: false as const, error: "That part is not in this question." };
    if (how === "give-up" && q.mode !== "mastery") return { ok: false as const, error: "Use I'm stuck on the part you want to open." };
    if (how !== "stuck" && how !== "full" && how !== "give-up") return { ok: false as const, error: "Choose what to open." };
    const marks = { answers: cleanAnswers({ [q.id]: input.answers }, [q])[q.id], ticks: cleanTicks({ [q.id]: input.ticks }, [q])[q.id] };
    const out = how === "stuck" ? await revealStuck(reveal, q, marks, label) : how === "full" ? await revealFull(reveal, q, marks, label) : await revealGiveUp(reveal, q, marks);
    if (!out.ok) {
      return { ok: false as const, error: how === "stuck" ? `Answer this part and check it first, or use ${REVEAL_COPY.giveUp}.` : "Check this part first." };
    }
    return await afterMove({ ...g, reveal }, q, out);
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
    if (g.reveal) await markServed(g.reveal, share.questions.map((q) => q.id));
    return { ok: true as const, questions: share.questions.map(toView), ladder, notice: noticeOf(g, share.blocked), reveal: !!g.reveal };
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
    if (g.reveal) await markServed(g.reveal, share.questions.map((q) => q.id));
    // Questions the trial could not open are dropped from the set, and the learner is told why.
    return { ok: true as const, questions: share.questions.map(toView), notice: noticeOf(g, share.blocked), reveal: !!g.reveal };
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
  /** Self-marked parts done on paper: question id -> part labels (reveal rule only). */
  paper?: Record<string, string[]>;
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
    let ticks = cleanTicks(input.ticks, questions);
    // Under the reveal rule a line can be ticked only on a part already open: nothing is seen before hand-in.
    if (g.reveal) {
      const state = await revealStateOf(g.reveal);
      ticks = Object.fromEntries(questions.map((q) => [q.id, openTicks(ticks[q.id], state.q[q.id])]));
    }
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

    let results: ViewResult[];
    let notice: string | null = null;
    if (g.reveal) {
      const paper = Object.fromEntries(questions.map((q) => [q.id, cleanPaper(input.paper?.[q.id], q)]));
      const out = await revealSet(g.reveal, questions, marked.results, paper);
      results = await revealViews(g.reveal, g.trial, marked.results, questions, out.memos);
      notice = out.refused?.message ?? null;
    } else {
      results = await viewResults(g, marked.results, questions);
    }
    return {
      ok: true as const,
      attemptId: attempt.id,
      score: marked.score,
      max: marked.max,
      byCriterion: marked.byCriterion,
      results,
      notice,
      ladder: input.kind === "rung" && topic ? await topicLadder(userId, open.pool.id, topic) : null,
    };
  } catch (error) {
    return failed(error);
  }
}

/* ── Mock exam room ─────────────────────────────────────────────────── */

/**
 * The questions of a practice paper (practice-paper.ts), chosen now: bank questions of the years and
 * tier this student holds, new ones first.
 */
async function practiceQuestions(g: Extract<SuiteGate, { ok: true }>, key: string) {
  const choice = practiceOf(key);
  if (!choice) return null;
  const { open } = g;
  const [outline, marks, tried] = await Promise.all([
    outlineOf(open.pool.id, open.years, open.extended),
    bankMarksOf(open.pool.id),
    prisma.resMark.findMany({ where: { userId: g.userId, question: { productId: open.pool.id, mode: "bank" } }, select: { questionId: true } }),
  ]);
  const done = new Set(tried.map((m) => m.questionId));
  const candidates = outline
    .filter((q) => q.mode === "bank")
    .map((q) => ({ id: q.id, topic: q.topic, difficulty: q.difficulty, paper: q.paper, marks: marks.get(q.id)?.marks ?? 0, by: marks.get(q.id)?.by ?? {}, tried: done.has(q.id) }));
  const course = dpCourseOf(open.pool) ?? dpCourseOf(open.product);
  return buildPractice(candidates, choice, { sections: !!choice.paper && paperRules(course, choice.paper).sections });
}

/** Begin (or resume) a mock. The clock starts here, on the server, never on page load. */
export async function startMockAction(slug: string, mockKey: string) {
  try {
    const g = await gate(slug, true);
    if (!g.ok) return g;
    const mock = mockOf(g.open, String(mockKey));
    if (!mock) return { ok: false as const, error: "That mock is not in your course." };
    if (practiceOf(mock.key)) {
      if (g.trial) return { ok: false as const, error: "Practice papers you make yourself come with the full course. Your trial includes the question bank and a mock exam." };
      let sitting = await openSitting(g.userId, g.open.pool.id, mock.key);
      if (!sitting) {
        const paper = await practiceQuestions(g, mock.key);
        if (!paper) return { ok: false as const, error: "There are not enough questions for this paper yet. Choose every topic area, or a shorter paper." };
        sitting = await startSitting(g.userId, g.open.pool.id, mock.key, paper.minutes, paper.ids);
      }
      const chosen = await sittingQuestions(g.open, sitting);
      if (g.reveal) await markServed(g.reveal, chosen.map((q) => q.id));
      return {
        ok: true as const,
        sitting: { id: sitting.id, endsAt: sitting.endsAt.toISOString(), answers: sitting.answers, flags: sitting.flags },
        questions: chosen.map(toView),
        now: new Date().toISOString(),
      };
    }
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
    const questions = await sittingQuestions(g.open, sitting);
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
    const g = await gate(slug, false, true);
    if (!g.ok) return g;
    const sitting = await sittingOf(g.userId, String(sittingId));
    if (!sitting || sitting.productId !== g.open.pool.id) return { ok: false as const, error: "That sitting was not found." };
    const questions = await sittingQuestions(g.open, sitting);
    const done = await submitSitting(g.userId, sitting.id, questions, answers);
    if (!done) return { ok: false as const, error: "That sitting was not found." };
    const attempt = await prisma.resAttempt.findFirst({
      where: { id: done.attemptId, userId: g.userId },
      select: { id: true, score: true, max: true, byCriterion: true, detail: true },
    });
    if (!attempt) return { ok: false as const, error: "Your paper was handed in; open it from Mock exams." };
    const detail = (attempt.detail ?? {}) as { answers?: Answers };
    const marked = markSet(questions, detail.answers ?? {}, {});
    let results: ViewResult[] = marked.results.map((r, i) => toViewResult(r, questions[i]));
    // A practice paper is made of bank questions, so "try first, then see" holds: a blank hand-in opens nothing.
    if (sitting.questionIds && g.reveal) {
      const memos = done.repeated ? (await revealStateOf(g.reveal)).q : (await revealSet(g.reveal, questions, marked.results, {})).memos;
      results = await revealViews(g.reveal, g.trial, marked.results, questions, memos);
    }
    return {
      ok: true as const,
      attemptId: attempt.id,
      score: attempt.score,
      max: attempt.max,
      byCriterion: attempt.byCriterion,
      results,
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
    if (g.reveal) await markServed(g.reveal, questions.map((q) => q.id));
    const marks = await prisma.resMark.findMany({
      where: { userId: g.userId, questionId: { in: questions.map((q) => q.id) } },
      select: { questionId: true, best: true, max: true, updatedAt: true },
    });
    return {
      ok: true as const,
      questions: questions.map(toView),
      marks: Object.fromEntries(marks.map((m) => [m.questionId, { best: m.best, max: m.max, at: m.updatedAt.toISOString() }])),
      // Some of this topic stayed closed: the trial's share of it is used up.
      notice: noticeOf(g, share.blocked),
      reveal: !!g.reveal,
    };
  } catch (error) {
    return failed(error);
  }
}

/* ── My list: keep it, and be reminded ──────────────────────────────── */

const cleanKind = (kind: unknown) => ((SAVED_KINDS as readonly unknown[]).includes(kind) ? (kind as SavedKind) : null);
const NOT_YOURS = { ok: false as const, error: "That is not in your course." };

/** The topic path, or the id of a question this student may open; null when it is neither. */
async function cleanRef(g: Extract<SuiteGate, { ok: true }>, kind: SavedKind, ref: unknown): Promise<string | null> {
  if (typeof ref !== "string" || !ref || ref.length > 200) return null;
  if (kind === "topic") return cleanTopic(g.open, ref);
  const found = await practiceQuestion(g, ref);
  return found.ok ? found.q.id : null;
}

const savedView = (plan: { remindAt: Date | null; smart: boolean; step: number }) => ({ remindAt: plan.remindAt?.toISOString() ?? null, smart: plan.smart, step: plan.step });

/** Keep a question or a topic, with or without a reminder. Saving it again changes the reminder. */
export async function saveItemAction(slug: string, kind: "question" | "topic", ref: string, remind: RemindChoice) {
  try {
    const g = await gate(slug, false, true);
    if (!g.ok) return g;
    if (kind !== "question" && kind !== "topic") return NOT_YOURS;
    const plan = planFor(remind, new Date());
    if (!plan) return { ok: false as const, error: "Choose a day in the next year." };
    const clean = await cleanRef(g, kind, ref);
    if (!clean) return NOT_YOURS;
    const kept = await keepItem({ userId: g.userId, productId: g.open.pool.id, slug, kind, ref: clean }, plan);
    if (!kept) return { ok: false as const, error: SAVED_FULL };
    return { ok: true as const, saved: savedView(plan) };
  } catch (error) {
    return failed(error);
  }
}

export async function removeItemAction(slug: string, kind: "question" | "topic", ref: string) {
  try {
    const g = await gate(slug);
    if (!g.ok) return g;
    if ((kind !== "question" && kind !== "topic") || typeof ref !== "string") return NOT_YOURS;
    await dropItem(g.userId, g.open.pool.id, kind, ref);
    return { ok: true as const };
  } catch (error) {
    return failed(error);
  }
}

/** "Got it" or "Still tricky", after a review: when it comes back (review-plan.ts). A mistake is always spaced by IBGram. */
export async function reviewItemAction(slug: string, kind: SavedKind, ref: string, got: boolean) {
  try {
    const g = await gate(slug, false, true);
    if (!g.ok) return g;
    const cleaned = cleanKind(kind);
    const clean = cleaned ? await cleanRef(g, cleaned, ref) : null;
    if (!cleaned || !clean) return NOT_YOURS;
    const item = await savedItem(g.userId, g.open.pool.id, cleaned, clean);
    if (!item && cleaned !== "mistake") return { ok: false as const, error: "That is no longer on your list." };
    const plan = afterReview({ step: item?.step ?? 0, smart: cleaned === "mistake" || !!item?.smart }, got === true, new Date());
    await keepItem({ userId: g.userId, productId: g.open.pool.id, slug, kind: cleaned, ref: clean }, plan);
    return { ok: true as const, saved: savedView(plan), done: plan.done };
  } catch (error) {
    return failed(error);
  }
}

const MODE_WORDS: Record<string, string> = { bank: "Question bank", ladder: "Practice", mastery: "Mastery", paper: "Mock exam" };

/**
 * A remark on a question: how it felt, why, a note. "Struggling" also puts the question on My list, spaced
 * by IBGram, unless the student already chose when it comes back.
 */
export async function remarkAction(slug: string, ref: string, input: unknown) {
  try {
    const g = await gate(slug, false, true);
    if (!g.ok) return g;
    const remark = cleanRemark(input);
    const found = remark && typeof ref === "string" && ref.length <= 200 ? await practiceQuestion(g, ref) : null;
    if (!remark || !found?.ok) return NOT_YOURS;
    const { q } = found;
    await saveRemark(g.userId, q.id, remark);
    let saved: ReturnType<typeof savedView> | null = null;
    if (remark.feel === "struggling") {
      const at = { userId: g.userId, productId: g.open.pool.id, kind: "question" as const };
      const before = await savedItem(at.userId, at.productId, at.kind, q.id);
      if (!before?.remindAt || before.doneAt) {
        const plan = planFor("smart", new Date())!;
        // A full list never blocks the remark itself.
        if (await keepItem({ ...at, slug, ref: q.id }, plan)) saved = savedView(plan);
      }
    }
    const topic = q.topic ? findTopic(g.open.suite, q.topic) : null;
    const item: RemarkItem = { ref: q.id, topic: topic?.path ?? null, title: topic?.topic.title ?? q.skill ?? "Question", detail: MODE_WORDS[q.mode] ?? "Question", ...remark, at: new Date().toISOString() };
    return { ok: true as const, item, saved };
  } catch (error) {
    return failed(error);
  }
}

/** Up to ten questions from My list (saved ones or mistakes), without answers, to try again. */
export async function listQuestionsAction(slug: string, ids: string[]) {
  try {
    const g = await gate(slug, true);
    if (!g.ok) return g;
    const wanted = (Array.isArray(ids) ? ids : []).filter((id): id is string => typeof id === "string").slice(0, 10);
    const all = (await questionsOf(g.open.pool.id, { ids: wanted, years: g.open.years, extended: g.open.extended })).filter((q) => q.mode !== "puzzle");
    const practice = all.filter((q) => q.mode !== "paper");
    const allowed = new Set([...(g.trial ? await onlyOpened(g.userId, g.trial, practice) : practice), ...(await handedIn(g.userId, all.filter((q) => q.mode === "paper")))].map((q) => q.id));
    const questions = wanted.map((id) => all.find((q) => q.id === id)).filter((q): q is Question => !!q && allowed.has(q.id));
    if (questions.length === 0) return { ok: false as const, error: "Those questions are not in your course any more." };
    if (g.reveal) await markServed(g.reveal, questions.filter((q) => q.mode !== "paper").map((q) => q.id));
    return { ok: true as const, questions: questions.map(toView), reveal: !!g.reveal };
  } catch (error) {
    return failed(error);
  }
}

/** A topic's Concept Room, drawn for this learner: their tier's sections, and only the opening for a trial. */
export async function roomAction(slug: string, topic: string) {
  try {
    // Paid text leaves the server here, so it counts against the same hourly ceiling as a set of questions.
    const g = await gate(slug, true);
    if (!g.ok) return g;
    const path = cleanTopic(g.open, topic);
    const [room, map] = path ? await Promise.all([roomOf(g.open.pool.id, path), mapOf(g.open.pool.id)]) : [null, null];
    if (!room || !path) return { ok: false as const, error: "This topic has no concept room yet." };
    const view = toViewRoom(room, { extended: g.open.extended, trial: !!g.trial, map, topic: path });
    if (view.sections.some((s) => s.type)) {
      const held = await prisma.resQuestion.groupBy({ by: ["pattern"], where: ofType(g.open, path), _count: true });
      const count = new Map(held.map((h) => [h.pattern, h._count]));
      for (const s of room.sections) {
        const shown = s.kind === "type" ? view.sections.find((v) => v.id === s.id)?.type : null;
        if (s.kind === "type" && shown) shown.ours = s.pattern.reduce((n, p) => n + (count.get(p) ?? 0), 0);
      }
    }
    return { ok: true as const, room: view };
  } catch (error) {
    return failed(error);
  }
}

/** A topic's practice questions this learner holds. Ladder rungs open in order and mocks stay unseen, so neither is here. */
const ofType = (open: OpenSuite, topic: string): Prisma.ResQuestionWhereInput => ({
  productId: open.pool.id,
  topic,
  status: "published",
  mode: { in: ["bank", "mastery"] },
  OR: [{ year: null }, { year: { in: open.years } }],
  ...(!open.extended && { extended: false }),
});

const TYPE_SET = 5;

/** Our own questions of the type a room section has just shown how to solve: new ones first, the easier ones before the harder. */
export async function typeQuestionsAction(slug: string, topic: string, section: string) {
  try {
    const g = await gate(slug, true);
    if (!g.ok) return g;
    const path = cleanTopic(g.open, topic);
    const room = path ? await roomOf(g.open.pool.id, path) : null;
    const s = room && openSections(room, { extended: g.open.extended, trial: !!g.trial }).shown.find((x) => x.id === section);
    if (!path || !s || s.kind !== "type") return NOT_YOURS;
    const rows = await prisma.resQuestion.findMany({ where: { ...ofType(g.open, path), pattern: { in: s.pattern } }, select: { id: true, difficulty: true } });
    if (rows.length === 0) return { ok: false as const, error: "There are no questions of this type here yet." };
    const tried = new Set((await prisma.resMark.findMany({ where: { userId: g.userId, questionId: { in: rows.map((r) => r.id) } }, select: { questionId: true } })).map((m) => m.questionId));
    const chosen = rows
      .map((r) => ({ ...r, rank: (tried.has(r.id) ? 100 : 0) + r.difficulty + Math.random() * 0.9 }))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, TYPE_SET);
    const order = new Map(chosen.sort((a, b) => a.difficulty - b.difficulty).map((r, i) => [r.id, i]));
    const questions = await questionsOf(g.open.pool.id, { ids: [...order.keys()], years: g.open.years, extended: g.open.extended });
    const share = await trialShare(g, questions.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)));
    if (!share.ok) return share;
    if (g.reveal) await markServed(g.reveal, share.questions.map((q) => q.id));
    return { ok: true as const, questions: share.questions.map(toView), notice: noticeOf(g, share.blocked), reveal: !!g.reveal };
  } catch (error) {
    return failed(error);
  }
}

/** What a student wrote at one place of a room they may read. Empty writing is taken away. */
export async function saveWritingAction(slug: string, topic: string, section: string, place: string, input: unknown) {
  try {
    const g = await gate(slug, false, true);
    if (!g.ok) return g;
    const writing = cleanWriting(input);
    const path = cleanTopic(g.open, topic);
    const room = writing && path ? await roomOf(g.open.pool.id, path) : null;
    if (!writing || !path || !room) return NOT_YOURS;
    const s = openSections(room, { extended: g.open.extended, trial: !!g.trial }).shown.find((x) => x.id === section);
    const places = s ? placesOf(s) : {};
    if (!s || typeof place !== "string" || !Object.hasOwn(places, place)) return NOT_YOURS;
    await saveWriting({ userId: g.userId, productId: g.open.pool.id, topic: path, section: s.id, place }, { part: s.title, ask: places[place] }, writing);
    return { ok: true as const };
  } catch (error) {
    return failed(error);
  }
}

/** The course's concept map for this learner: every idea by name, with the way to the notes and questions they hold. */
export async function conceptMapAction(slug: string) {
  try {
    const g = await gate(slug, false, true);
    if (!g.ok) return g;
    const [map, rooms] = await Promise.all([mapOf(g.open.pool.id), roomIndex(g.open.pool.id)]);
    if (!map) return { ok: true as const, concepts: [] };
    const topics = new Map(topicsOf(g.open.suite).map((t) => [t.path, !!t.topic.extended]));
    return { ok: true as const, concepts: toViewMap(map, { suite: g.open.pool.slug, extended: g.open.extended, trial: !!g.trial, topics, rooms, trialSections: TRIAL_SECTIONS }) };
  } catch (error) {
    return failed(error);
  }
}
