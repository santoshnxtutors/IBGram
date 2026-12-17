import "server-only";

import { randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";

import type { Answers, Question, Ticks } from "./types";

/**
 * What every Resources action does with student input before marking it,
 * and how a mark is kept. Shared by the single-product actions and the suite
 * actions so both clean and store the same way.
 */

/** Only known questions and parts, only short strings. */
export function cleanAnswers(raw: unknown, questions: Question[]): Answers {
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

export function cleanTicks(raw: unknown, questions: Question[]): Ticks {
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

/** Keep each student's BEST mark per question, in one statement. */
export async function keepBest(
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

/**
 * Question bank: the first Check is the honest one (the solution shows after
 * it), so only the first is kept. Later checks change nothing.
 */
export async function keepFirst(userId: string, row: { questionId: string; got: number; max: number }) {
  const { prisma } = await import("@/lib/db");
  await prisma.$executeRaw`
    INSERT INTO "ResMark" ("id", "userId", "questionId", "best", "max", "tries", "updatedAt")
    VALUES (${randomUUID()}, ${userId}, ${row.questionId}, ${row.got}, ${row.max}, 1, now())
    ON CONFLICT ("userId", "questionId") DO NOTHING`;
}
