import { Prisma, type PrismaClient } from "@prisma/client";

import { findTopic, readSuite } from "./suite-tree";
import type { ProductDetails } from "./types";
import { validateImport, type ImportFile, type Validation } from "./validate";

/**
 * One validated import file into the database, in one transaction: the
 * product by slug, its questions by code.
 *
 * Takes the client as an argument so the CLI (`scripts/resources/import.ts`)
 * and the admin import share it without the CLI importing a server-only
 * module. Question codes are permanent: a code already owned by another
 * product is refused, and a question dropped from the file is retired to
 * draft rather than deleted once any student has a mark on it. New questions
 * arrive as drafts for review in /admin/resources/questions.
 */

export type ImportOutcome = Validation & {
  written: boolean;
  product?: { id: string; slug: string; created: boolean };
  created: number;
  updated: number;
  retired: number;
  deleted: number;
};

/**
 * The selling fields of `details` (upgrades, exam pass date, trial, credits, launch price, Family
 * Pass, course choices, and what a non-bundle includes) belong to /admin/resources like the price:
 * a re-import whose file leaves one out keeps the one already set. So does `reveal` (the "try first,
 * then see" settings), so a re-import never silently drops its `enabled: false` switch.
 */
const SELLING = ["upgradeFrom", "accessUntil", "trial", "creditFrom", "launch", "family", "choice", "includes", "reveal"] as const;
export function keepSelling(stored: unknown, incoming: ProductDetails | undefined): ProductDetails {
  const next: ProductDetails = { ...(incoming ?? {}) };
  const had = (stored && typeof stored === "object" ? stored : {}) as ProductDetails;
  for (const key of SELLING) {
    if (next[key] === undefined && had[key] !== undefined) (next as Record<string, unknown>)[key] = had[key];
  }
  return next;
}

export async function importResources(
  db: PrismaClient,
  input: unknown,
  options: { write: boolean },
): Promise<ImportOutcome> {
  // A partial suite file (one topic or one mock) is checked against the tree
  // already stored on its product.
  const raw = input as Partial<ImportFile> | null;
  const partial = !!raw && typeof raw === "object" && raw.only !== undefined;
  const stored = partial && typeof raw?.product?.slug === "string"
    ? await db.resProduct.findUnique({ where: { slug: raw.product.slug }, select: { id: true, kind: true, content: true, programme: true } })
    : null;
  const validation = validateImport(input, {
    suite: stored?.kind === "suite" && stored.content ? readSuite(stored.content) : undefined,
    programme: stored?.programme,
  });
  const empty = { ...validation, written: false, created: 0, updated: 0, retired: 0, deleted: 0 };
  if (validation.errors.length > 0) return empty;

  const file = input as ImportFile;
  const p = file.product;
  const questions = file.questions ?? [];

  const taken = questions.length
    ? await db.resQuestion.findMany({
        where: { code: { in: questions.map((q) => q.code) }, product: { slug: { not: p.slug } } },
        select: { code: true, product: { select: { slug: true } } },
      })
    : [];
  if (taken.length) {
    return {
      ...empty,
      errors: taken.map((t) => `${t.code} already belongs to ${t.product.slug}; codes are never reused`),
    };
  }
  if (!options.write) return empty;

  const data = {
    kind: p.kind,
    programme: p.programme,
    subject: p.subject ?? null,
    level: p.level ?? null,
    code: p.code ?? null,
    title: p.title,
    summary: p.summary,
    description: p.description,
    details: p.details as Prisma.InputJsonValue,
    content: p.content === undefined || p.content === null ? Prisma.DbNull : (p.content as Prisma.InputJsonValue),
    seoTitle: p.seoTitle ?? null,
    metaDescription: p.metaDescription ?? null,
  };
  // Price, access length, status and shelf position come from the file only on
  // the first import. After that they belong to /admin/resources, so fixing a
  // typo in the file never undoes a price change or unpublishes a product.
  // A partial suite file (one topic or mock) carries no product fields and never touches the product row.
  const commercial = partial ? null : {
    priceInr: p.priceInr,
    priceUsd: new Prisma.Decimal(p.priceUsd),
    accessDays: p.accessDays ?? 365,
    status: p.status ?? "draft",
    position: p.position ?? 0,
  };

  // Suites: a question with no year of its own takes its topic's year (or its
  // mock's), so a year product never shows another year's questions.
  const tree = p.kind === "suite" ? readSuite(partial ? stored?.content : p.content) : null;
  const yearOf = (q: (typeof questions)[number]): number | null => {
    if (q.year === 1 || q.year === 2 || q.year === 4 || q.year === 5) return q.year;
    if (!tree) return null;
    if (q.mode === "paper") return tree.mocks.find((m) => m.key === q.mock)?.year ?? null;
    return q.topic ? (findTopic(tree, q.topic)?.topic.year ?? null) : null;
  };
  // MYP maths: Extended-only when the question says so, or its topic or mock is Extended.
  const extendedOf = (q: (typeof questions)[number]): boolean => {
    if (q.extended === true) return true;
    if (!tree) return false;
    if (q.mode === "paper") return tree.mocks.find((m) => m.key === q.mock)?.tier === "extended";
    return q.topic ? findTopic(tree, q.topic)?.topic.extended === true : false;
  };

  // What this file replaces: the whole product, or one topic's / one mock's slice of a suite.
  const slice: Prisma.ResQuestionWhereInput = file.only?.topic
    ? { topic: file.only.topic, mode: { not: "paper" } }
    : file.only?.mock
      ? { mock: file.only.mock }
      : {};

  return db.$transaction(
    async (tx) => {
      const before = await tx.resProduct.findUnique({ where: { slug: p.slug }, select: { id: true, details: true } });
      const product = partial
        ? { id: stored!.id, slug: p.slug }
        : await tx.resProduct.upsert({
            where: { slug: p.slug },
            create: { slug: p.slug, ...data, ...commercial! },
            update: { ...data, details: keepSelling(before?.details, p.details) as Prisma.InputJsonValue },
            select: { id: true, slug: true },
          });

      const existing = await tx.resQuestion.findMany({
        where: { productId: product.id, ...slice },
        select: { id: true, code: true, _count: { select: { marks: true } } },
      });
      const known = new Set(existing.map((q) => q.code));
      let created = 0;
      let updated = 0;

      for (const [i, q] of questions.entries()) {
        const row = {
          mode: q.mode,
          section: q.section ?? null,
          rung: q.rung ?? null,
          angle: q.angle ?? null,
          skill: q.skill ?? null,
          criteria: q.criteria ?? [...new Set(q.parts.map((part) => part.criterion).filter((c): c is string => !!c))],
          difficulty: q.difficulty ?? 2,
          calculator: q.calculator ?? false,
          stem: q.stem,
          parts: q.parts as unknown as Prisma.InputJsonValue,
          steps: q.steps ? (q.steps as Prisma.InputJsonValue) : Prisma.DbNull,
          position: q.position ?? i + 1,
          topic: q.topic ?? null,
          skillPath: q.skillPath ?? null,
          mock: q.mock ?? null,
          year: yearOf(q),
          extended: extendedOf(q),
          pattern: q.pattern ?? null,
          intents: q.intents ?? [],
          paper: q.paper ?? null,
        };
        // New questions enter the review pipeline as drafts (RESOURCESADMINPLAN.md
        // §4.4: an import cannot publish). An existing question keeps its status,
        // so re-importing a fix never pulls a live question or skips a review.
        await tx.resQuestion.upsert({
          where: { code: q.code },
          create: { code: q.code, productId: product.id, ...row, status: "draft" },
          update: row,
        });
        if (known.has(q.code)) updated += 1;
        else created += 1;
      }

      const inFile = new Set(questions.map((q) => q.code));
      // A suite's full file with no questions is its tree and price only: its questions live in
      // the per-topic and per-mock files, so it must not retire them (that unpublished the bank).
      const treeOnly = !partial && p.kind === "suite" && questions.length === 0;
      const dropped = treeOnly ? [] : existing.filter((q) => !inFile.has(q.code));
      const retire = dropped.filter((q) => q._count.marks > 0).map((q) => q.id);
      const remove = dropped.filter((q) => q._count.marks === 0).map((q) => q.id);
      if (retire.length) await tx.resQuestion.updateMany({ where: { id: { in: retire } }, data: { status: "draft" } });
      if (remove.length) await tx.resQuestion.deleteMany({ where: { id: { in: remove } } });

      return {
        ...validation,
        written: true,
        product: { ...product, created: !before },
        created,
        updated,
        retired: retire.length,
        deleted: remove.length,
      };
    },
    { timeout: 120_000, maxWait: 20_000 },
  );
}
