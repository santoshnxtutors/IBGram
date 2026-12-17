"use server";

import { randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { accessTo } from "@/lib/resources/access";
import { ladderState, markQuestion, markSet } from "@/lib/resources/marking";
import { questionsOf, toViewResult } from "@/lib/resources/questions";
import type { Answers, Question, Ticks } from "@/lib/resources/types";

/**
 * Everything a student does inside a paid resource. Each action re-checks
 * the session and the access row, re-reads the questions from the database
 * and marks on the server: the browser sends only what was typed and which
 * mark-scheme lines were ticked. Answers and solutions leave the server only
 * in the response to a Check or a Submit.
 *
 * `{ ok: true, … }` or `{ ok: false, error }`, never a throw.
 */

type Gate =
  | { ok: true; userId: string; product: { id: string; slug: string; kind: string } }
  | { ok: false; error: string; locked?: boolean };

async function gate(slug: unknown): Promise<Gate> {
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,120}$/.test(slug)) return { ok: false, error: "That resource does not exist." };
  const user = await getServerUser();
  if (!user) return { ok: false, error: "You were signed out. Sign in again to keep going; nothing you saved is lost." };
  // Any status: a product taken off the shelf stays open to the people who paid for it.
  const product = await prisma.resProduct.findFirst({
    where: { slug },
    select: { id: true, slug: true, kind: true },
  });
  if (!product) return { ok: false, error: "This resource is not available right now." };
  const grant = await accessTo(user.id, product);
  if (!grant) return { ok: false, error: "Your access to this resource has ended.", locked: true };
  return { ok: true, userId: user.id, product };
}

/** Only known questions and parts, only short strings. */
function cleanAnswers(raw: unknown, questions: Question[]): Answers {
  const out: Answers = {};
  const given = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  for (const q of questions) {
    const parts = (given[q.id] && typeof given[q.id] === "object" ? given[q.id] : {}) as Record<string, unknown>;
    out[q.id] = {};
    for (const part of q.parts) {
      const value = parts[part.label];
      if (typeof value === "string" || typeof value === "number") out[q.id][part.label] = String(value).slice(0, 400);
    }
  }
  return out;
}

function cleanTicks(raw: unknown, questions: Question[]): Ticks {
  const out: Ticks = {};
  const given = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  for (const q of questions) {
    const parts = (given[q.id] && typeof given[q.id] === "object" ? given[q.id] : {}) as Record<string, unknown>;
    out[q.id] = {};
    for (const part of q.parts) {
      const value = parts[part.label];
      if (Array.isArray(value)) out[q.id][part.label] = value.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < 20);
    }
  }
  return out;
}

const failed = (error: unknown) => ({
  ok: false as const,
  error: error instanceof Error && /P2021|does not exist/.test(error.message)
    ? "Resources are not switched on in this environment yet."
    : "Something went wrong on our side. Your answers are still on this screen; try again.",
});

/** Keep each student's BEST mark per question, in one statement. */
async function keepBest(
  tx: Prisma.TransactionClient,
  userId: string,
  rows: { questionId: string; got: number; max: number }[],
  countTry: boolean,
) {
  if (rows.length === 0) return;
  const values = rows.map((r) => Prisma.sql`(${randomUUID()}, ${userId}, ${r.questionId}, ${r.got}, ${r.max}, 1, now())`);
  await tx.$executeRaw`
    INSERT INTO "ResMark" ("id", "userId", "questionId", "best", "max", "tries", "updatedAt")
    VALUES ${Prisma.join(values)}
    ON CONFLICT ("userId", "questionId") DO UPDATE SET
      "best" = GREATEST("ResMark"."best", EXCLUDED."best"),
      "max" = EXCLUDED."max",
      "tries" = "ResMark"."tries" + ${countTry ? 1 : 0},
      "updatedAt" = now()`;
}

/** Practice mode: mark one question (with any lines the student ticked) and reveal its solution. Writes nothing. */
export async function checkQuestionAction(
  slug: string,
  questionId: string,
  answers: Record<string, string>,
  ticks?: Record<string, number[]>,
) {
  try {
    const g = await gate(slug);
    if (!g.ok) return g;
    const [q] = await questionsOf(g.product.id, { ids: [String(questionId)] });
    if (!q || q.mode === "puzzle") return { ok: false as const, error: "That question is not in this resource." };
    // A locked rung's solutions stay locked, however the action is called.
    if (q.mode === "ladder") {
      const before = await prisma.resAttempt.findMany({
        where: { userId: g.userId, productId: g.product.id, kind: "rung" },
        select: { rung: true, score: true, max: true },
      });
      if (!ladderState(before).find((r) => r.rung === q.rung)?.open) {
        return { ok: false as const, error: `Rung ${q.rung} opens when you score 80% on rung ${(q.rung ?? 1) - 1}.` };
      }
    }
    const clean = cleanAnswers({ [q.id]: answers }, [q])[q.id];
    const ticked = cleanTicks({ [q.id]: ticks }, [q])[q.id];
    return { ok: true as const, result: toViewResult(markQuestion(q, clean, ticked), q) };
  } catch (error) {
    return failed(error);
  }
}

type SetInput = {
  slug: string;
  kind: "paper" | "rung" | "mastery";
  rung?: number;
  area?: string | null;
  answers: Answers;
  ticks?: Ticks;
  startedAt?: number;
};

/** A whole sitting: mark every question, save the attempt and the best marks. */
export async function submitSetAction(input: SetInput) {
  try {
    const g = await gate(input?.slug);
    if (!g.ok) return g;
    const { userId, product } = g;

    let questions: Question[];
    if (input.kind === "paper") {
      questions = await questionsOf(product.id, { mode: "paper" });
    } else if (input.kind === "rung") {
      const rung = Number(input.rung);
      if (!Number.isInteger(rung) || rung < 1 || rung > 5) return { ok: false as const, error: "Choose a rung from 1 to 5." };
      const before = await prisma.resAttempt.findMany({
        where: { userId, productId: product.id, kind: "rung" },
        select: { rung: true, score: true, max: true },
      });
      if (!ladderState(before).find((r) => r.rung === rung)?.open) {
        return { ok: false as const, error: `Rung ${rung} opens when you score 80% on rung ${rung - 1}.` };
      }
      questions = await questionsOf(product.id, { mode: "ladder", rung });
    } else if (input.kind === "mastery") {
      const area = typeof input.area === "string" && input.area ? input.area.slice(0, 80) : undefined;
      questions = await questionsOf(product.id, { mode: "mastery", section: area });
    } else {
      return { ok: false as const, error: "Unknown sitting." };
    }
    if (questions.length === 0) return { ok: false as const, error: "There are no questions here yet." };

    const answers = cleanAnswers(input.answers, questions);
    const ticks = cleanTicks(input.ticks, questions);
    const marked = markSet(questions, answers, ticks);
    const now = Date.now();
    const started =
      typeof input.startedAt === "number" && input.startedAt > now - 6 * 3_600_000 && input.startedAt <= now
        ? new Date(input.startedAt)
        : null;

    const attempt = await prisma.$transaction(async (tx) => {
      const row = await tx.resAttempt.create({
        data: {
          userId,
          productId: product.id,
          kind: input.kind,
          rung: input.kind === "rung" ? Number(input.rung) : null,
          score: marked.score,
          max: marked.max,
          byCriterion: marked.byCriterion,
          detail: { questionIds: questions.map((q) => q.id), answers, ticks, area: input.area ?? null } as Prisma.InputJsonValue,
          startedAt: started,
        },
        select: { id: true },
      });
      await keepBest(
        tx,
        userId,
        marked.results.map((r) => ({ questionId: r.id, got: r.got, max: r.max })),
        true,
      );
      return row;
    });

    const ladder =
      input.kind === "rung"
        ? ladderState(
            await prisma.resAttempt.findMany({
              where: { userId, productId: product.id, kind: "rung" },
              select: { rung: true, score: true, max: true },
            }),
          )
        : null;

    return {
      ok: true as const,
      attemptId: attempt.id,
      score: marked.score,
      max: marked.max,
      byCriterion: marked.byCriterion,
      results: marked.results.map((r, i) => toViewResult(r, questions[i])),
      ladder,
    };
  } catch (error) {
    return failed(error);
  }
}

/** After a sitting: the student ticks the mark-scheme lines they earned. */
export async function saveTicksAction(slug: string, attemptId: string, rawTicks: Ticks) {
  try {
    const g = await gate(slug);
    if (!g.ok) return g;
    const attempt = await prisma.resAttempt.findFirst({
      where: { id: String(attemptId), userId: g.userId, productId: g.product.id },
      select: { id: true, detail: true },
    });
    if (!attempt) return { ok: false as const, error: "That sitting was not found." };
    const detail = (attempt.detail ?? {}) as { questionIds?: string[]; answers?: Answers; area?: string | null };
    const questions = await questionsOf(g.product.id, { ids: detail.questionIds ?? [] });
    const order = new Map((detail.questionIds ?? []).map((id, i) => [id, i]));
    questions.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

    const ticks = cleanTicks(rawTicks, questions);
    const marked = markSet(questions, detail.answers ?? {}, ticks);
    await prisma.$transaction(async (tx) => {
      await tx.resAttempt.update({
        where: { id: attempt.id },
        data: {
          score: marked.score,
          max: marked.max,
          byCriterion: marked.byCriterion,
          detail: { ...detail, ticks } as Prisma.InputJsonValue,
        },
      });
      await keepBest(
        tx,
        g.userId,
        marked.results.map((r) => ({ questionId: r.id, got: r.got, max: r.max })),
        false,
      );
    });
    return {
      ok: true as const,
      score: marked.score,
      max: marked.max,
      byCriterion: marked.byCriterion,
      results: marked.results.map((r, i) => toViewResult(r, questions[i])),
    };
  } catch (error) {
    return failed(error);
  }
}

/** Sliding-steps puzzle: is this the order? Solving it once earns 2 Criterion C marks. */
export async function checkPuzzleAction(slug: string, questionId: string, order: string[]) {
  try {
    const g = await gate(slug);
    if (!g.ok) return g;
    const [q] = await questionsOf(g.product.id, { ids: [String(questionId)], mode: "puzzle" });
    if (!q?.steps) return { ok: false as const, error: "That puzzle is not in this resource." };
    const given = Array.isArray(order) ? order.map(String).slice(0, 12) : [];
    const inPlace = q.steps.filter((step, i) => given[i] === step).length;
    const solved = inPlace === q.steps.length && given.length === q.steps.length;
    if (solved) {
      const first = !(await prisma.resMark.findUnique({ where: { userId_questionId: { userId: g.userId, questionId: q.id } } }));
      if (first) {
        await prisma.$transaction(async (tx) => {
          await tx.resAttempt.create({
            data: {
              userId: g.userId,
              productId: g.product.id,
              kind: "puzzle",
              score: 2,
              max: 2,
              byCriterion: { C: { got: 2, max: 2 } },
              detail: { questionIds: [q.id] },
            },
          });
          await keepBest(tx, g.userId, [{ questionId: q.id, got: 2, max: 2 }], true);
        });
      }
    }
    return { ok: true as const, solved, inPlace, total: q.steps.length };
  } catch (error) {
    return failed(error);
  }
}

/** The planner's inputs and ticks, the toolkit's checklist. */
export async function saveProgressAction(slug: string, state: unknown) {
  try {
    const g = await gate(slug);
    if (!g.ok) return g;
    if (g.product.kind !== "planner" && g.product.kind !== "toolkit") return { ok: false as const, error: "Nothing to save here." };
    const json = JSON.stringify(state ?? {});
    if (json.length > 64_000) return { ok: false as const, error: "That is more than we can save in one go." };
    await prisma.resProgress.upsert({
      where: { userId_productId: { userId: g.userId, productId: g.product.id } },
      create: { userId: g.userId, productId: g.product.id, state: JSON.parse(json) },
      update: { state: JSON.parse(json) },
    });
    return { ok: true as const };
  } catch (error) {
    return failed(error);
  }
}

/**
 * "Report a mistake" from a marked question. Lands in the admin Reports tab
 * and on the question. Ten a day per student; a second report of the same
 * question while the first is open is thanked, not stored twice.
 */
export async function reportMistakeAction(slug: string, input: { questionId: string; part?: string | null; message: string }) {
  try {
    const message = String(input?.message ?? "").trim();
    if (message.length < 10) return { ok: false as const, error: "Say what looks wrong in a few words (10 characters or more)." };
    if (message.length > 1000) return { ok: false as const, error: "Keep it under 1,000 characters." };
    const g = await gate(slug);
    if (!g.ok) return g;
    const question = await prisma.resQuestion.findFirst({
      where: { id: String(input.questionId ?? ""), productId: g.product.id, status: "published" },
      select: { id: true, parts: true },
    });
    if (!question) return { ok: false as const, error: "That question is not in this resource." };
    const labels = Array.isArray(question.parts) ? (question.parts as { label?: string }[]).map((p) => p.label) : [];
    const part = input.part && labels.includes(input.part) ? input.part : null;

    const open = await prisma.resReport.findFirst({ where: { userId: g.userId, questionId: question.id, status: "open" }, select: { id: true } });
    if (open) return { ok: true as const, duplicate: true };
    const today = await prisma.resReport.count({ where: { userId: g.userId, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } } });
    if (today >= 10) return { ok: false as const, error: "That is ten reports today, thank you. Send more tomorrow, or email us." };

    await prisma.resReport.create({ data: { questionId: question.id, userId: g.userId, part, message } });
    return { ok: true as const, duplicate: false };
  } catch (error) {
    return failed(error);
  }
}
