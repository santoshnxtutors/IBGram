import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

import { markSet } from "./marking";
import { questionsOf } from "./questions";
import { cleanAnswers, keepBest } from "./store";
import type { OpenSuite } from "./suite";
import { mockInTier } from "./suite-tree";
import type { Answers, Question } from "./types";

/**
 * A mock exam sitting, timed by the server. Starting fixes `endsAt`; the exam
 * room counts down to it, autosaves into the row, and resumes from it after
 * a refresh or a dropped connection. Whatever is saved at the bell is what is
 * marked: a late submit cannot add time.
 */

/** Network grace after the bell for the last autosave to land. */
export const GRACE_MS = 20_000;

export type SittingState = {
  id: string;
  mock: string;
  endsAt: Date;
  submitted: boolean;
  attemptId: string | null;
  answers: Answers;
  flags: string[];
};

export async function mockQuestions(open: OpenSuite, mock: string): Promise<Question[]> {
  return questionsOf(open.pool.id, { mode: "paper", mock, years: open.years, extended: open.extended });
}

export function mockOf(open: OpenSuite, key: string) {
  const mock = open.suite.mocks.find((m) => m.key === key);
  if (!mock) return null;
  if (mock.year !== null && !open.years.includes(mock.year)) return null;
  if (!mockInTier(mock.tier, open.extended)) return null;
  return mock;
}

function toState(row: {
  id: string;
  mock: string;
  endsAt: Date;
  submittedAt: Date | null;
  attemptId: string | null;
  answers: Prisma.JsonValue;
  flags: Prisma.JsonValue;
}): SittingState {
  return {
    id: row.id,
    mock: row.mock,
    endsAt: row.endsAt,
    submitted: !!row.submittedAt,
    attemptId: row.attemptId,
    answers: (row.answers && typeof row.answers === "object" ? row.answers : {}) as Answers,
    flags: Array.isArray(row.flags) ? row.flags.filter((f): f is string => typeof f === "string") : [],
  };
}

const pick = { id: true, mock: true, endsAt: true, submittedAt: true, attemptId: true, answers: true, flags: true } as const;

/** The server's clock, sent with the paper so the room can correct for a wrong device clock. */
export function serverNow(): string {
  return new Date().toISOString();
}

/** Still running, or within the grace after the bell. */
export function isLive(sitting: { endsAt: Date }): boolean {
  return sitting.endsAt.getTime() > Date.now() - GRACE_MS;
}

/** The open sitting for this mock, if any: unsubmitted and not past the bell by more than the grace. */
export async function openSitting(userId: string, poolId: string, mock: string): Promise<SittingState | null> {
  const row = await prisma.resSitting.findFirst({
    where: { userId, productId: poolId, mock, submittedAt: null },
    orderBy: { startedAt: "desc" },
    select: pick,
  });
  return row ? toState(row) : null;
}

export async function startSitting(userId: string, poolId: string, mock: string, minutes: number): Promise<SittingState> {
  const existing = await openSitting(userId, poolId, mock);
  if (existing) return existing;
  const row = await prisma.resSitting.create({
    data: { userId, productId: poolId, mock, endsAt: new Date(Date.now() + minutes * 60_000), answers: {}, flags: [] },
    select: pick,
  });
  return toState(row);
}

export async function sittingOf(userId: string, id: string): Promise<(SittingState & { productId: string }) | null> {
  const row = await prisma.resSitting.findFirst({ where: { id, userId }, select: { ...pick, productId: true } });
  return row ? { ...toState(row), productId: row.productId } : null;
}

/** Autosave. Refused once submitted or past the bell (plus grace). */
export async function saveSitting(
  userId: string,
  id: string,
  questions: Question[],
  answers: unknown,
  flags: unknown,
): Promise<"saved" | "closed" | "missing"> {
  const sitting = await sittingOf(userId, id);
  if (!sitting) return "missing";
  if (sitting.submitted || Date.now() > sitting.endsAt.getTime() + GRACE_MS) return "closed";
  const ids = new Set(questions.map((q) => q.id));
  const cleanFlags = Array.isArray(flags) ? flags.map(String).filter((f) => ids.has(f)).slice(0, 200) : [];
  await prisma.resSitting.update({
    where: { id },
    data: { answers: cleanAnswers(answers, questions) as Prisma.InputJsonValue, flags: cleanFlags },
  });
  return "saved";
}

/**
 * Mark and close. `finalAnswers` counts only while the clock allows; after
 * that the last autosave stands. Safe to call twice: the second call returns
 * the first attempt.
 */
export async function submitSitting(userId: string, id: string, questions: Question[], finalAnswers?: unknown) {
  return prisma.$transaction(async (tx) => {
    // Claim the sitting first: a second submit (double click, two tabs) waits
    // here for the first to commit, then finds it taken.
    const claimed = await tx.resSitting.updateMany({ where: { id, userId, submittedAt: null }, data: { submittedAt: new Date() } });
    const row = await tx.resSitting.findFirst({ where: { id, userId }, select: { ...pick, productId: true, startedAt: true } });
    if (!row) return null;
    if (claimed.count === 0) return row.attemptId ? { attemptId: row.attemptId, repeated: true as const } : null;

    const onTime = Date.now() <= row.endsAt.getTime() + GRACE_MS;
    const answers = onTime && finalAnswers ? cleanAnswers(finalAnswers, questions) : cleanAnswers(row.answers, questions);
    const marked = markSet(questions, answers, {});
    const attempt = await tx.resAttempt.create({
      data: {
        userId,
        productId: row.productId,
        kind: "paper",
        score: marked.score,
        max: marked.max,
        byCriterion: marked.byCriterion,
        detail: { questionIds: questions.map((q) => q.id), answers, ticks: {}, mock: row.mock, sittingId: row.id, late: !onTime } as Prisma.InputJsonValue,
        startedAt: row.startedAt,
      },
      select: { id: true },
    });
    await tx.resSitting.update({
      where: { id: row.id },
      data: { attemptId: attempt.id, answers: answers as Prisma.InputJsonValue },
    });
    await keepBest(tx, userId, marked.results.map((r) => ({ questionId: r.id, got: r.got, max: r.max })), true);
    return { attemptId: attempt.id, repeated: false as const };
  });
}
