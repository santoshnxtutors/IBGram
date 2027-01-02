import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

import { keyLatex } from "./math-preview";
import type { PartReveal } from "./reveal";
import { renderAnswer, renderInline, renderRich } from "./rich";
import {
  toPublicQuestion,
  type Part,
  type PartResult,
  type PublicPart,
  type Question,
  type QuestionMode,
  type QuestionResult,
  type SchemeItem,
} from "./types";

/**
 * Questions, read on the server only. A `Question` holds answers; it leaves
 * this module for a browser only as a `ViewQuestion` (no answers, maths
 * already rendered) or, after marking, as a `ViewResult`.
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
  topic: true,
  skillPath: true,
  mock: true,
  year: true,
  pattern: true,
  paper: true,
  intents: true,
  extended: true,
} as const;

type Row = Prisma.ResQuestionGetPayload<{ select: typeof select }>;

function toQuestion(row: Row): Question {
  return {
    ...row,
    mode: row.mode as QuestionMode,
    parts: Array.isArray(row.parts) ? (row.parts as unknown as Part[]) : [],
    steps: Array.isArray(row.steps) ? (row.steps as string[]) : null,
  };
}

export async function questionsOf(
  productId: string,
  where: {
    mode?: QuestionMode;
    rung?: number;
    section?: string;
    ids?: string[];
    /** Suites: one topic path, one mock paper, the MYP years the student holds. */
    topic?: string;
    mock?: string;
    years?: readonly number[];
    /** false: a Standard holder, so no Extended-only questions. */
    extended?: boolean;
    /** DP: one exam paper ("P3" for the Paper 3 studio). */
    paper?: string;
  } = {},
): Promise<Question[]> {
  const rows = await prisma.resQuestion.findMany({
    where: {
      productId,
      status: "published",
      ...(where.mode && { mode: where.mode }),
      ...(where.rung && { rung: where.rung }),
      ...(where.section && { section: where.section }),
      ...(where.ids && { id: { in: where.ids } }),
      ...(where.topic && { topic: where.topic }),
      ...(where.mock && { mock: where.mock }),
      ...(where.years && { OR: [{ year: null }, { year: { in: [...where.years] } }] }),
      ...(where.extended === false && { extended: false }),
      ...(where.paper && { paper: where.paper }),
    },
    orderBy: [{ position: "asc" }, { code: "asc" }],
    select,
  });
  return rows.map(toQuestion);
}

/** Outline only, for screens that list rungs, areas and counts: no stems. */
export async function outlineOf(productId: string, years?: readonly number[], extended = true) {
  const rows = await courseOutline(productId);
  return rows.filter((q) => (!years || q.year === null || years.includes(q.year)) && (extended || !q.extended));
}

/**
 * The whole published outline of a course is the same for every student and changes only when
 * questions are imported, published or edited. Each course page used to read all of it (about
 * 5,000 rows for a DP course) on every open; now each server keeps one copy per course for up to
 * OUTLINE_TTL_MS. Admin edits clear it at once (refresh in admin/resources/shared.ts); an import
 * from the command line shows within OUTLINE_TTL_MS. Marks, attempts and sittings stay live.
 */
export const OUTLINE_TTL_MS = 10 * 60_000;
type OutlineRow = Awaited<ReturnType<typeof readOutline>>[number];
const outlines = new Map<string, { at: number; rows: Promise<OutlineRow[]> }>();

async function courseOutline(productId: string): Promise<OutlineRow[]> {
  const hit = outlines.get(productId);
  if (hit && Date.now() - hit.at < OUTLINE_TTL_MS) return hit.rows;
  // One read per course however many students open it at once: they share the pending promise.
  const rows = readOutline(productId);
  outlines.set(productId, { at: Date.now(), rows });
  rows.catch(() => {
    if (outlines.get(productId)?.rows === rows) outlines.delete(productId);
  });
  return rows;
}

/** Forget the stored outline of one course, or of every course. */
export function clearOutlineCache(productId?: string) {
  if (productId) {
    outlines.delete(productId);
    bankMarks.delete(productId);
  } else {
    outlines.clear();
    bankMarks.clear();
  }
}

/**
 * Each bank question's marks, by criterion (MYP) or objective (DP), for the practice paper maker.
 * Added up in the database, so no question text is read, and kept like the outline.
 */
type BankMarks = Map<string, { marks: number; by: Record<string, number> }>;
const bankMarks = new Map<string, { at: number; rows: Promise<BankMarks> }>();

export async function bankMarksOf(productId: string): Promise<BankMarks> {
  const hit = bankMarks.get(productId);
  if (hit && Date.now() - hit.at < OUTLINE_TTL_MS) return hit.rows;
  const rows = readBankMarks(productId);
  bankMarks.set(productId, { at: Date.now(), rows });
  rows.catch(() => {
    if (bankMarks.get(productId)?.rows === rows) bankMarks.delete(productId);
  });
  return rows;
}

async function readBankMarks(productId: string): Promise<BankMarks> {
  const rows = await prisma.$queryRaw<{ id: string; criterion: string | null; marks: number }[]>`
    SELECT q."id", p->>'criterion' AS "criterion", SUM((p->>'marks')::int)::int AS "marks"
    FROM "ResQuestion" q, jsonb_array_elements(q."parts") p
    WHERE q."productId" = ${productId} AND q."status" = 'published' AND q."mode" = 'bank' AND jsonb_typeof(q."parts") = 'array'
    GROUP BY 1, 2`;
  const out: BankMarks = new Map();
  for (const row of rows) {
    const q = out.get(row.id) ?? { marks: 0, by: {} };
    q.marks += row.marks;
    if (row.criterion) q.by[row.criterion] = row.marks;
    out.set(row.id, q);
  }
  return out;
}

function readOutline(productId: string) {
  return prisma.resQuestion.findMany({
    where: { productId, status: "published" },
    orderBy: [{ position: "asc" }],
    select: {
      id: true,
      code: true,
      mode: true,
      section: true,
      rung: true,
      angle: true,
      skill: true,
      topic: true,
      skillPath: true,
      mock: true,
      year: true,
      criteria: true,
      difficulty: true,
      paper: true,
      extended: true,
    },
  });
}

/* ── Views ─────────────────────────────────────────────────────────── */

export type ViewPart = PublicPart & { html: string; optionsHtml: string[] | null };
export type ViewQuestion = Omit<Question, "parts" | "steps"> & {
  stemHtml: string;
  parts: ViewPart[];
  tiles: { id: string; text: string; html: string }[] | null;
  marks: number;
};

function shuffled<T>(items: T[]): T[] {
  if (items.length < 2) return items;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    // A puzzle that arrives solved is not a puzzle.
    if (out.some((item, i) => item !== items[i])) return out;
  }
  return [...items].reverse();
}

export function toView(q: Question): ViewQuestion {
  const pub = toPublicQuestion(q, (i) => String(i), shuffled);
  return {
    ...pub,
    stemHtml: renderRich(pub.stem),
    parts: pub.parts.map((part) => ({
      ...part,
      html: renderRich(part.text),
      optionsHtml: part.options ? part.options.map(renderInline) : null,
    })),
    tiles: pub.tiles ? pub.tiles.map((tile, i) => ({ id: `${i}`, text: tile.text, html: renderInline(tile.text) })) : null,
    marks: q.parts.reduce((sum, part) => sum + part.marks, 0),
  };
}

export type ViewPartResult = Omit<PartResult, "solution" | "scheme" | "expected"> & {
  solutionHtml: string;
  expectedHtml: string | null;
  /** `index`: the line's place in the full scheme, when only some lines are sent (reveal.ts). */
  scheme: (SchemeItem & { html: string; index?: number })[];
  /** Practice under "try first, then see" (reveal.ts): what this part shows now. Absent: everything, as always. */
  reveal?: PartReveal;
};
/** `giveUp`: a mastery question with a part still shut offers "I give up on this question". */
export type ViewResult = Omit<QuestionResult, "parts"> & { parts: ViewPartResult[]; giveUp?: boolean };

export function toViewResult(result: QuestionResult, question: Question): ViewResult {
  return {
    ...result,
    parts: result.parts.map((part) => {
      const source = question.parts.find((p) => p.label === part.label);
      const key = part.expected !== null && source?.kind === "expr" && !source.display ? keyLatex(part.expected) : null;
      const expected =
        part.expected === null
          ? null
          : key
            ? renderInline(`$${key}$`)
            : source?.kind === "expr" && !source.display
              ? `<code>${part.expected.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? c)}</code>`
              : renderAnswer(part.expected);
      const { solution, scheme, expected: _drop, ...rest } = part;
      void _drop;
      return {
        ...rest,
        solutionHtml: renderRich(solution),
        expectedHtml: expected,
        scheme: scheme.map((item) => ({ ...item, html: renderInline(item.text) })),
      };
    }),
  };
}
