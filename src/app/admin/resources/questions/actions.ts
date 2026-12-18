"use server";

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { CONTENT_FIELDS, parseDraft, type QuestionDraft } from "@/lib/resources/draft";
import { markQuestion } from "@/lib/resources/marking";
import { toView, toViewResult, type ViewQuestion, type ViewResult } from "@/lib/resources/questions";
import { MOVES, asStatus, editRule, moveError, type Move } from "@/lib/resources/review";
import type { Question } from "@/lib/resources/types";
import { questionErrors } from "@/lib/resources/validate";

import { mutateAs } from "../../_lib/audit";
import { failed, refresh, staff, type Result } from "../shared";

/**
 * The question pipeline's writes (RESOURCESADMINPLAN.md §4.2–4.8): edit,
 * create, move through Draft → Checked → Approved → Published, bulk moves,
 * restore an old version from the audit trail, reorder, and resolve mistake
 * reports. Plus two reads the editor needs from the server because they use
 * the student's own code: the preview (`toView`, what a student is sent) and
 * the answer tester (`markQuestion`, what marks a student).
 *
 * Every write goes through `mutateAs`, so the change and its audit row commit
 * together, and the audit row's before/after is what "restore" puts back.
 */

const select = {
  id: true,
  code: true,
  mode: true,
  section: true,
  rung: true,
  angle: true,
  skill: true,
  criteria: true,
  difficulty: true,
  calculator: true,
  stem: true,
  parts: true,
  steps: true,
  position: true,
  status: true,
  productId: true,
  extended: true,
  product: { select: { slug: true, programme: true } },
} as const;

type Row = Prisma.ResQuestionGetPayload<{ select: typeof select }>;

function contentOf(row: Pick<Row, (typeof CONTENT_FIELDS)[number]>) {
  return {
    stem: row.stem,
    parts: row.parts,
    steps: row.steps,
    section: row.section,
    rung: row.rung,
    angle: row.angle,
    skill: row.skill,
    criteria: row.criteria,
    difficulty: row.difficulty,
    calculator: row.calculator,
    position: row.position,
  };
}

function asQuestion(row: Row): Question {
  return {
    ...contentOf(row),
    id: row.id,
    code: row.code,
    mode: row.mode as Question["mode"],
    parts: Array.isArray(row.parts) ? (row.parts as unknown as Question["parts"]) : [],
    steps: Array.isArray(row.steps) ? (row.steps as string[]) : null,
  };
}

/**
 * The computer check, with the product's programme so DP questions get DP rules
 * (levels 1–7, AO1–AO6), and the row's HL flag so level 7 stays on HL.
 */
type CheckRules = { programme: string | null | undefined; extended: boolean | null | undefined };
const computerCheck = (q: Question, rules: CheckRules) => questionErrors({ ...q }, undefined, rules).errors;
const rulesOf = (row: { extended: boolean; product: { programme: string | null } }): CheckRules => ({ programme: row.product.programme, extended: row.extended });

async function rulesOfQuestion(id: string): Promise<CheckRules> {
  const row = await prisma.resQuestion.findUnique({ where: { id }, select: { extended: true, product: { select: { programme: true } } } });
  return row ? rulesOf(row) : { programme: null, extended: null };
}

/** Who last marked this question checked, from its audit trail. */
async function checkedBy(questionId: string): Promise<string | null> {
  const row = await prisma.auditLog.findFirst({
    where: { entityType: "ResQuestion", entityId: questionId, action: "resources.question.check" },
    orderBy: { createdAt: "desc" },
    select: { actorId: true },
  });
  return row?.actorId ?? null;
}

/* ── Reads for the editor ─────────────────────────────────────────── */

export async function previewQuestionAction(
  base: { id: string; code: string; mode: string },
  draft: QuestionDraft,
): Promise<Result<{ view: ViewQuestion; errors: string[] }>> {
  if (!(await staff("content.edit"))) return { ok: false, error: "You do not have access to Resources content." };
  const parsed = parseDraft(base, draft);
  if ("error" in parsed) return { ok: false, error: parsed.error };
  try {
    return { ok: true, view: toView(parsed.question), errors: computerCheck(parsed.question, await rulesOfQuestion(String(base.id))) };
  } catch (error) {
    return failed(error);
  }
}

/** The answer tester: the student's marker on the draft, part by part. */
export async function testAnswersAction(
  base: { id: string; code: string; mode: string },
  draft: QuestionDraft,
  answers: Record<string, string>,
  ticks: Record<string, number[]> = {},
): Promise<Result<{ result: ViewResult }>> {
  if (!(await staff("content.edit"))) return { ok: false, error: "You do not have access to Resources content." };
  const parsed = parseDraft(base, draft);
  if ("error" in parsed) return { ok: false, error: parsed.error };
  try {
    return { ok: true, result: toViewResult(markQuestion(parsed.question, answers, ticks), parsed.question) };
  } catch (error) {
    return failed(error);
  }
}

/* ── Writes ───────────────────────────────────────────────────────── */

export async function saveQuestionAction(id: string, draft: QuestionDraft): Promise<Result<{ status: string; errors: string[] }>> {
  const ctx = await staff("content.edit");
  if (!ctx) return { ok: false, error: "You do not have access to Resources content." };
  try {
    const row = await prisma.resQuestion.findUnique({ where: { id: String(id) }, select });
    if (!row) return { ok: false, error: "That question no longer exists." };
    const rule = editRule(asStatus(row.status), ctx.capabilities);
    if (rule.error) return { ok: false, error: rule.error };
    const parsed = parseDraft(row, draft);
    if ("error" in parsed) return { ok: false, error: parsed.error };
    const errors = computerCheck(parsed.question, rulesOf(row));
    // A live question is never saved broken; a draft may be, so work is not lost.
    if (row.status === "published" && errors.length > 0) {
      return { ok: false, error: `This question is live, so it must pass the computer check before it is saved:\n${errors.slice(0, 6).join("\n")}` };
    }
    const q = parsed.question;
    const after = {
      ...contentOf({ ...q, parts: q.parts as unknown as Prisma.JsonValue, steps: q.steps as unknown as Prisma.JsonValue }),
      status: rule.after,
    };
    await mutateAs(ctx, {
      action: "resources.question.edit",
      entityType: "ResQuestion",
      entityId: row.id,
      before: { ...contentOf(row), status: row.status },
      after,
      metadata: { code: row.code },
      run: (tx) =>
        tx.resQuestion.update({
          where: { id: row.id },
          data: {
            ...after,
            parts: q.parts as unknown as Prisma.InputJsonValue,
            steps: q.steps ? (q.steps as Prisma.InputJsonValue) : Prisma.DbNull,
          },
          select: { id: true },
        }),
    });
    if (row.status === "published") refresh([row.product.slug], `question ${row.code} corrected`);
    return { ok: true, status: rule.after, errors };
  } catch (error) {
    return failed(error);
  }
}

export async function createQuestionAction(input: { productId: string; code: string; mode: string }): Promise<Result<{ id: string }>> {
  const ctx = await staff("content.edit");
  if (!ctx) return { ok: false, error: "You do not have access to Resources content." };
  const code = String(input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(code)) return { ok: false, error: "A code looks like IB-AA-SL-P1-10: capitals and digits joined by hyphens." };
  if (!["paper", "ladder", "mastery", "puzzle"].includes(input.mode)) return { ok: false, error: "Pick a mode." };
  try {
    const product = await prisma.resProduct.findUnique({ where: { id: String(input.productId) }, select: { id: true, kind: true } });
    if (!product) return { ok: false, error: "Pick a resource." };
    if (!["mock", "practice", "bank"].includes(product.kind)) return { ok: false, error: `A ${product.kind} has no questions.` };
    if (await prisma.resQuestion.findUnique({ where: { code }, select: { id: true } })) {
      return { ok: false, error: `${code} is taken. Codes are permanent and never reused.` };
    }
    const last = await prisma.resQuestion.aggregate({ where: { productId: product.id }, _max: { position: true } });
    const created = await mutateAs(ctx, {
      action: "resources.question.create",
      entityType: "ResQuestion",
      entityId: (result: { id: string }) => result.id,
      metadata: { code },
      run: (tx) =>
        tx.resQuestion.create({
          data: {
            productId: product.id,
            code,
            mode: input.mode,
            stem: "",
            parts: [],
            position: (last._max.position ?? 0) + 1,
            status: "draft",
          },
          select: { id: true },
        }),
    });
    return { ok: true, id: created.id };
  } catch (error) {
    return failed(error);
  }
}

async function moveOne(
  ctx: NonNullable<Awaited<ReturnType<typeof staff>>>,
  id: string,
  move: Move,
  note: string,
): Promise<{ ok: true; slug: string; published: boolean } | { ok: false; error: string }> {
  const row = await prisma.resQuestion.findUnique({ where: { id }, select });
  if (!row) return { ok: false, error: "That question no longer exists." };
  const status = asStatus(row.status);
  const error = moveError(move, {
    status,
    capabilities: ctx.capabilities,
    actorId: ctx.userId,
    checkedBy: move === "approve" ? await checkedBy(row.id) : null,
    computerErrors: move === "check" ? computerCheck(asQuestion(row), rulesOf(row)) : [],
    note,
  });
  if (error) return { ok: false, error: `${row.code}: ${error}` };
  const to = MOVES[move].to;
  await mutateAs(ctx, {
    action: `resources.question.${move}`,
    entityType: "ResQuestion",
    entityId: row.id,
    reason: note.trim() || undefined,
    before: { status },
    after: { status: to },
    metadata: { code: row.code },
    run: (tx) => tx.resQuestion.update({ where: { id: row.id }, data: { status: to }, select: { id: true } }),
  });
  return { ok: true, slug: row.product.slug, published: status === "published" || to === "published" };
}

export async function moveQuestionAction(input: { id: string; move: Move; note?: string }): Promise<Result<{ done: string }>> {
  const ctx = await staff("content.edit");
  if (!ctx) return { ok: false, error: "You do not have access to Resources content." };
  if (!(input.move in MOVES)) return { ok: false, error: "Unknown move." };
  try {
    const moved = await moveOne(ctx, String(input.id), input.move, String(input.note ?? ""));
    if (!moved.ok) return moved;
    if (moved.published) refresh([moved.slug], `question ${input.move}`);
    return { ok: true, done: MOVES[input.move].done };
  } catch (error) {
    return failed(error);
  }
}

/** Many at once. Each question is checked on its own, so one refusal does not stop the rest. */
export async function bulkMoveAction(input: { ids: string[]; move: Move; note?: string }): Promise<Result<{ moved: number; refused: string[] }>> {
  const ctx = await staff("content.edit");
  if (!ctx) return { ok: false, error: "You do not have access to Resources content." };
  if (!(input.move in MOVES)) return { ok: false, error: "Unknown move." };
  const ids = [...new Set((input.ids ?? []).map(String))].slice(0, 200);
  if (ids.length === 0) return { ok: false, error: "Tick at least one question." };
  try {
    const refused: string[] = [];
    const slugs = new Set<string>();
    let moved = 0;
    for (const id of ids) {
      const result = await moveOne(ctx, id, input.move, String(input.note ?? ""));
      if (result.ok) {
        moved += 1;
        if (result.published) slugs.add(result.slug);
      } else refused.push(result.error);
    }
    if (slugs.size) refresh([...slugs], `bulk ${input.move}`);
    return { ok: true, moved, refused };
  } catch (error) {
    return failed(error);
  }
}

/**
 * Put a question back as it was before one change: the audit row's `before`
 * holds exactly the fields that change altered. Content only: a restore never
 * changes status, except the usual "edited after checking goes back to draft".
 */
export async function restoreVersionAction(auditId: string): Promise<Result> {
  const ctx = await staff("content.edit");
  if (!ctx) return { ok: false, error: "You do not have access to Resources content." };
  try {
    const entry = await prisma.auditLog.findUnique({
      where: { id: String(auditId) },
      select: { id: true, entityType: true, entityId: true, beforeJson: true, createdAt: true },
    });
    if (!entry || entry.entityType !== "ResQuestion" || !entry.entityId) return { ok: false, error: "That history entry is not a question change." };
    const before = (entry.beforeJson ?? {}) as Record<string, unknown>;
    const restore = Object.fromEntries(CONTENT_FIELDS.filter((field) => field in before).map((field) => [field, before[field]]));
    if (Object.keys(restore).length === 0) return { ok: false, error: "That change did not alter the question's content; there is nothing to restore." };

    const row = await prisma.resQuestion.findUnique({ where: { id: entry.entityId }, select });
    if (!row) return { ok: false, error: "That question no longer exists." };
    const rule = editRule(asStatus(row.status), ctx.capabilities);
    if (rule.error) return { ok: false, error: rule.error };

    const data: Prisma.ResQuestionUpdateInput = { ...restore, status: rule.after } as Prisma.ResQuestionUpdateInput;
    if ("steps" in restore && restore.steps === null) data.steps = Prisma.DbNull;
    await mutateAs(ctx, {
      action: "resources.question.restore",
      entityType: "ResQuestion",
      entityId: row.id,
      before: { ...Object.fromEntries(Object.keys(restore).map((field) => [field, contentOf(row)[field as keyof ReturnType<typeof contentOf>]])), status: row.status },
      after: { ...restore, status: rule.after },
      metadata: { code: row.code, restoredFrom: entry.id },
      run: (tx) => tx.resQuestion.update({ where: { id: row.id }, data, select: { id: true } }),
    });
    if (row.status === "published") refresh([row.product.slug], `question ${row.code} restored`);
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

/** Up or down one place within its resource. Order is what students see, so published or not, it is audited. */
export async function reorderQuestionAction(input: { id: string; direction: "up" | "down" }): Promise<Result> {
  const ctx = await staff("content.edit");
  if (!ctx) return { ok: false, error: "You do not have access to Resources content." };
  try {
    const row = await prisma.resQuestion.findUnique({ where: { id: String(input.id) }, select: { id: true, productId: true, position: true, code: true, product: { select: { slug: true } } } });
    if (!row) return { ok: false, error: "That question no longer exists." };
    const neighbour = await prisma.resQuestion.findFirst({
      where: { productId: row.productId, position: input.direction === "up" ? { lt: row.position } : { gt: row.position } },
      orderBy: { position: input.direction === "up" ? "desc" : "asc" },
      select: { id: true, position: true, code: true },
    });
    if (!neighbour) return { ok: true };
    await mutateAs(ctx, {
      action: "resources.question.reorder",
      entityType: "ResQuestion",
      entityId: row.id,
      before: { position: row.position },
      after: { position: neighbour.position },
      metadata: { code: row.code, swappedWith: neighbour.code },
      run: async (tx) => {
        await tx.resQuestion.update({ where: { id: row.id }, data: { position: neighbour.position } });
        await tx.resQuestion.update({ where: { id: neighbour.id }, data: { position: row.position } });
        return { id: row.id };
      },
    });
    refresh([row.product.slug], `question ${row.code} reordered`);
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function resolveReportAction(input: { id: string; status: "fixed" | "dismissed"; resolution: string }): Promise<Result> {
  const ctx = await staff("content.edit");
  if (!ctx) return { ok: false, error: "You do not have access to Resources content." };
  if (input.status !== "fixed" && input.status !== "dismissed") return { ok: false, error: "Fixed or dismissed." };
  const resolution = String(input.resolution ?? "").trim();
  if (resolution.length < 8) return { ok: false, error: "Say what you did in at least 8 characters; the next person reads it." };
  try {
    const report = await prisma.resReport.findUnique({ where: { id: String(input.id) }, select: { id: true, status: true, questionId: true } });
    if (!report) return { ok: false, error: "That report no longer exists." };
    if (report.status !== "open") return { ok: false, error: "That report is already closed." };
    await mutateAs(ctx, {
      action: `resources.report.${input.status}`,
      entityType: "ResReport",
      entityId: report.id,
      reason: resolution,
      before: { status: report.status },
      after: { status: input.status },
      metadata: { questionId: report.questionId },
      run: (tx) =>
        tx.resReport.update({
          where: { id: report.id },
          data: {
            status: input.status,
            resolution: resolution.slice(0, 1000),
            resolvedAt: new Date(),
            resolvedById: ctx.userId.startsWith("env:") ? null : ctx.userId,
          },
          select: { id: true },
        }),
    });
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}
