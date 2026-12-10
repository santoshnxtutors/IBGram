import "server-only";

import { prisma } from "@/lib/db";
import { getVisibleGeneratedContentText } from "@/lib/page-generator/content-normalizer";
import { getRouteKey } from "@/lib/page-generator/slug";
import type { GeneratedPageType, GeneratedSeoPage } from "@/lib/page-generator/types";

import { isUnmigratedSchemaError, type StaffContext } from "./access";
import { mutateAs } from "./audit";
import {
  OPENING_THRESHOLD,
  SIMILARITY_THRESHOLD,
  shingles,
  similarity,
  worstMatch,
  type SimilarityVerdict,
} from "./generator-similarity";

/**
 * The page generator, wrapped in a queue.
 *
 * The generator itself was a one-shot form: fill in a city, press a button,
 * get one draft back. That is fine for one page and useless for the job it is
 * actually used for — forty area pages for a city in one sitting — because
 * there is no record of what was run, no way to see how far it got, and
 * nothing standing between the operator and forty pages that say the same
 * thing in the same order.
 *
 * So: one `PageGenerationJob` row per run, one `PageGenerationLog` row per
 * page, and a similarity gate between them.
 *
 * ## Why it runs one page per request
 *
 * There is no worker process here, and a server action that loops over forty
 * generations is a single request holding a connection for minutes — which
 * the platform times out, leaving a job that is neither finished nor
 * restartable. Instead each call claims ONE queued item, does it, and
 * returns. The caller loops. Progress is therefore real (it is the count of
 * finished rows, not an animation), a closed tab loses the current item and
 * nothing else, and a resumed job picks up exactly where it stopped.
 *
 * The claim is a compare-and-swap in the WHERE clause — `level: "queued"` →
 * `"running"` — so two tabs driving the same job cannot generate the same page
 * twice.
 *
 * ## What `level` means here
 *
 * `PageGenerationLog.level` carries the per-item state as well as the outcome:
 *
 *   queued → running → info  (generated and passed the gate)
 *                    → warn  (generated, but too close to another page)
 *                    → error (generation failed)
 */

export const GENERATOR_JOB_TYPE = "seo-batch";

/**
 * Items per job.
 *
 * ponytail: the in-job similarity check is an O(n²) scan — item 40 compares
 * itself against the 39 before it — which is why the batch is capped rather
 * than sketched. At 50 items that is about 1,200 string comparisons over a few
 * hundred KB, which is nothing. If batches ever need to be thousands, replace
 * the exact Jaccard with a min-hash sketch stored on each log row.
 */
export const GENERATOR_MAX_ITEMS = 50;

/** Prose compared per page. Template duplication shows in the first paragraph. */
const PROSE_CAP = 4000;

/** Existing pages compared against. The list SAYS when it hits this. */
const CORPUS_CAP = 500;

/**
 * The gate itself lives in `generator-similarity.ts` — pure, no imports — and
 * is re-exported here so callers have one place to look. The split exists
 * because this module imports Prisma, the audit spine and the generator, and
 * a test of the gate should not have to load any of that.
 */
export { OPENING_THRESHOLD, SIMILARITY_THRESHOLD, shingles, similarity, worstMatch };
export type { SimilarityVerdict };

/* -------------------------------------------------------------- the queue */

export type GeneratorSpec = {
  pageType: GeneratedPageType;
  cityName: string;
  localityName?: string;
  primaryKeyword: string;
  serviceFocus: string;
};

export type GeneratorItem = {
  id: string;
  level: string;
  message: string;
  spec: GeneratorSpec | null;
  slug: string | null;
  score: number | null;
  against: string | null;
  /** The page's `pageId` once it was saved as a draft — the page editor's key. */
  savedPageId: string | null;
  createdAt: Date;
};

export type GeneratorJob = {
  id: string;
  status: string;
  createdAt: Date;
  completedAt: Date | null;
  requestedBy: string | null;
  total: number;
  done: number;
  ok: number;
  gated: number;
  failed: number;
  items: GeneratorItem[];
};

function specOf(metadata: unknown): GeneratorSpec | null {
  const spec = (metadata as { spec?: unknown } | null)?.spec;
  if (!spec || typeof spec !== "object") return null;
  return spec as GeneratorSpec;
}

function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringOf(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/**
 * Create the job and one queued row per page, in one transaction with the
 * audit row. A job that exists with no items would be a progress bar that can
 * never finish.
 */
export async function enqueueGeneratorJob(
  ctx: StaffContext,
  specs: GeneratorSpec[],
): Promise<{ ok: true; jobId: string } | { ok: false; error: string }> {
  if (specs.length === 0) return { ok: false, error: "Add at least one page to generate." };
  if (specs.length > GENERATOR_MAX_ITEMS) {
    return {
      ok: false,
      error: `A run is capped at ${GENERATOR_MAX_ITEMS} pages. Split this into smaller batches.`,
    };
  }

  try {
    const job = await mutateAs(ctx, {
      action: "generator.job_enqueue",
      entityType: "PageGenerationJob",
      metadata: { items: specs.length, pageTypes: [...new Set(specs.map((spec) => spec.pageType))] },
      run: async (tx) => {
        const created = await tx.pageGenerationJob.create({
          data: {
            jobType: GENERATOR_JOB_TYPE,
            status: "running",
            requestedById: ctx.userId.startsWith("env:") ? null : ctx.userId,
            payload: { specs } as never,
            startedAt: new Date(),
          },
          select: { id: true },
        });
        await tx.pageGenerationLog.createMany({
          data: specs.map((spec) => ({
            jobId: created.id,
            level: "queued",
            message: `${spec.pageType}: ${spec.localityName || spec.cityName}`,
            metadata: { spec } as never,
          })),
        });
        return created;
      },
    });

    return { ok: true, jobId: job.id };
  } catch (error) {
    return { ok: false, error: describeQueueError(error) };
  }
}

export type RunStep =
  | { status: "generated"; message: string }
  | { status: "gated"; message: string }
  | { status: "failed"; message: string }
  | { status: "finished"; message: string }
  | { status: "error"; message: string };

/**
 * Claim and run the next queued page.
 *
 * Everything that can go wrong with ONE page — a validator refusing the input,
 * the gate refusing the output — is recorded on that page's row and the job
 * carries on. Only a failure to reach the database at all stops the run.
 */
export async function runNextGeneratorItem(ctx: StaffContext, jobId: string): Promise<RunStep> {
  try {
    const next = await prisma.pageGenerationLog.findFirst({
      where: { jobId, level: "queued" },
      // `createMany` stamps every row of a run with the same instant, so
      // `createdAt` alone is not an order. The id breaks the tie, which keeps
      // the run in the order the places were typed.
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, metadata: true },
    });

    if (!next) return finishJob(ctx, jobId);

    // The claim is the WHERE: whoever flips `queued` → `running` owns the item,
    // and a second tab's updateMany matches zero rows and loops round.
    const claimed = await prisma.pageGenerationLog.updateMany({
      where: { id: next.id, level: "queued" },
      data: { level: "running" },
    });
    if (claimed.count === 0) return { status: "generated", message: "Another tab took that page." };

    const spec = specOf(next.metadata);
    if (!spec) {
      await prisma.pageGenerationLog.update({
        where: { id: next.id },
        data: { level: "error", message: "The queued item carried no page specification." },
      });
      return { status: "failed", message: "One item was unreadable and was skipped." };
    }

    let page: GeneratedSeoPage;
    try {
      /**
       * Imported here, not at the top of the file.
       *
       * `admin-data.ts` walks the app directory with `readdirSync` at module
       * load. Listing the runs, reading one, and the similarity functions all
       * need none of that, and pulling it into the module graph made this file
       * too expensive for the test runner to even collect.
       */
      const { generateAdminSeoDraft } = await import("./admin-data");
      const result = await generateAdminSeoDraft({
        pageType: spec.pageType,
        cityName: spec.cityName,
        localityName: spec.localityName,
        primaryKeyword: spec.primaryKeyword,
        serviceFocus: spec.serviceFocus,
      });
      page = result.page;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Generation failed.";
      await prisma.pageGenerationLog.update({
        where: { id: next.id },
        data: { level: "error", message, metadata: { spec } as never },
      });
      return { status: "failed", message: `${spec.localityName || spec.cityName}: ${message}` };
    }

    const verdict = await gate(jobId, next.id, page);
    const label = page.slug || spec.localityName || spec.cityName;

    await prisma.pageGenerationLog.update({
      where: { id: next.id },
      data: {
        level: verdict.blocked ? "warn" : "info",
        message: verdict.blocked
          ? `${label} is ${Math.round(verdict.score * 100)}% the same as ${verdict.against} — rewrite it before publishing.`
          : `${label} generated (${page.quality?.wordCount ?? 0} words).`,
        metadata: {
          spec,
          page,
          similarity: { score: verdict.score, against: verdict.against, kind: verdict.kind },
        } as never,
      },
    });

    return verdict.blocked
      ? { status: "gated", message: `${label} was held back by the similarity gate.` }
      : { status: "generated", message: `${label} generated.` };
  } catch (error) {
    return { status: "error", message: describeQueueError(error) };
  }
}

/**
 * The gate: this page against the other pages in this run, then against the
 * openings of the pages that already exist.
 *
 * The second check is deliberately narrow — it compares h1, hero subtitle and
 * intro against the same three columns on `GeneratedPage`, which is one query
 * on one table. It will not catch a page whose body duplicates an existing
 * body under a different opening. That is a real limit and the reason the
 * first check exists: a batch run is where that kind of duplication is made.
 */
async function gate(jobId: string, selfId: string, page: GeneratedSeoPage): Promise<SimilarityVerdict> {
  const prose = getVisibleGeneratedContentText(page).slice(0, PROSE_CAP);

  const siblings = await prisma.pageGenerationLog.findMany({
    where: { jobId, level: { in: ["info", "warn"] }, id: { not: selfId } },
    select: { metadata: true },
    take: GENERATOR_MAX_ITEMS,
  });

  const inJob = siblings
    .map((row) => (row.metadata as { page?: GeneratedSeoPage } | null)?.page)
    .filter((other): other is GeneratedSeoPage => Boolean(other))
    .map((other) => ({
      label: `/${other.slug}/ in this run`,
      text: getVisibleGeneratedContentText(other).slice(0, PROSE_CAP),
    }));

  const inJobVerdict = worstMatch(prose, inJob, SIMILARITY_THRESHOLD, "in-job");
  if (inJobVerdict.blocked) return inJobVerdict;

  const existingVerdict = await existingOpeningVerdict(page);
  return existingVerdict.blocked ? existingVerdict : inJobVerdict;
}

/**
 * This page's opening against the openings of the pages that already exist.
 *
 * The second half of the queue's gate, and the whole of it for a single draft
 * from the wizard (`/admin/api/generator`), which has no run to compare against.
 */
export async function existingOpeningVerdict(page: GeneratedSeoPage): Promise<SimilarityVerdict> {
  const opening = [page.h1, page.heroSubtitle, page.introSummary].filter(Boolean).join(" ");
  const existing = await prisma.generatedPage.findMany({
    // Its own saved copy is keyed by the canonical path (generated-page-writer),
    // e.g. /ib-tutors/gurugram/sectors/sector-56/ — never `/${slug}/` — so a
    // regenerated page would otherwise match itself and always be held back.
    where: { fullPath: { notIn: [getRouteKey(page), `/${page.slug}/`] } },
    select: { fullPath: true, h1: true, heroSubtitle: true, introSummary: true },
    orderBy: { updatedAt: "desc" },
    take: CORPUS_CAP,
  });

  return worstMatch(
    opening,
    existing.map((row) => ({
      label: row.fullPath,
      text: [row.h1, row.heroSubtitle, row.introSummary].filter(Boolean).join(" "),
    })),
    OPENING_THRESHOLD,
    "existing",
  );
}

/**
 * Close the job once nothing is queued.
 *
 * Any row still marked `running` here was interrupted — the caller runs items
 * one at a time and awaits each, so a running row at this point means a tab
 * was closed mid-item. It is recorded as an error rather than left pending
 * forever, because a job stuck at 39/40 tells nobody anything.
 */
async function finishJob(ctx: StaffContext, jobId: string): Promise<RunStep> {
  /**
   * Checked before the audited write, not after.
   *
   * The compare-and-swap below already refuses to re-close a finished job —
   * but running `mutateAs` unconditionally would write a "job completed" audit
   * row every time anybody loaded a finished run, matching zero rows. A second
   * visit then reads in the audit trail exactly like the completion did, which
   * is the opposite of what the trail is for.
   */
  const open = await prisma.pageGenerationJob.findFirst({
    where: { id: jobId, status: "running" },
    select: { id: true },
  });
  if (!open) return { status: "finished", message: "This run was already finished." };

  const interrupted = await prisma.pageGenerationLog.updateMany({
    where: { jobId, level: "running" },
    data: { level: "error", message: "Interrupted — the run was stopped before this page finished." },
  });

  const closed = await mutateAs(ctx, {
    action: "generator.job_complete",
    entityType: "PageGenerationJob",
    entityId: jobId,
    metadata: { interrupted: interrupted.count },
    run: (tx) =>
      tx.pageGenerationJob.updateMany({
        // Compare-and-swap: only a running job completes, so a second caller
        // arriving after the last item does not rewrite `completedAt`.
        where: { id: jobId, status: "running" },
        data: { status: "completed", completedAt: new Date() },
      }),
  });

  return {
    status: "finished",
    message:
      closed.count === 0
        ? "This run was already finished."
        : interrupted.count > 0
          ? `Run finished. ${interrupted.count} page${interrupted.count === 1 ? "" : "s"} were interrupted.`
          : "Run finished.",
  };
}

/* ----------------------------------------------------------------- saving */

type SavedMeta = { pageId: string; dbId: string | null; path: string; at: string };

function savedOf(metadata: unknown): SavedMeta | null {
  const saved = (metadata as { saved?: Partial<SavedMeta> } | null)?.saved;
  return saved && typeof saved.pageId === "string" ? (saved as SavedMeta) : null;
}

export type SaveItemResult =
  | { ok: true; pageId: string; already: boolean; message: string }
  | { ok: false; error: string };

/**
 * Save one generated page as a draft, through the wizard's save path.
 *
 * Only a page that passed the gate (`info`). It is forced to draft + noindex
 * whatever the generator set, so nothing reaches the live site without the
 * page editor's publish step — and it is refused outright where another page
 * already sits at the same address: a live one would go off the site, and a
 * draft or a page in review would lose its editor's work.
 *
 * Idempotent: the saved page is recorded on the log row inside the save's own
 * transaction, and a second call returns it without writing. (The writer
 * upserts by path as well, so even two racing clicks land on one page.)
 */
export async function saveGeneratorItem(ctx: StaffContext, logId: string): Promise<SaveItemResult> {
  try {
    const row = await prisma.pageGenerationLog.findUnique({
      where: { id: logId },
      select: { id: true, jobId: true, level: true, message: true, metadata: true },
    });
    if (!row) return { ok: false, error: "That page is not in any run." };

    const already = savedOf(row.metadata);
    if (already) {
      return { ok: true, pageId: already.pageId, already: true, message: `${already.path} was already saved as a draft.` };
    }

    if (row.level === "warn") return { ok: false, error: `Not saved — held back by the similarity gate. ${row.message}` };
    if (row.level === "error") return { ok: false, error: `Not saved — this page failed to generate. ${row.message}` };
    if (row.level !== "info") return { ok: false, error: "Not saved — this page has not been generated yet." };

    const generated = (row.metadata as { page?: GeneratedSeoPage } | null)?.page;
    if (!generated) return { ok: false, error: "Not saved — this row carries no generated page." };

    const path = getRouteKey(generated);
    const occupied = await occupiedBy(path, generated.pageId);
    if (occupied) return { ok: false, error: `Not saved — ${occupied}` };

    const draft: GeneratedSeoPage = { ...generated, status: "draft", indexFlag: "noindex" };
    const { saveGeneratedPageAudited } = await import("./generated-page-save");
    const result = await saveGeneratedPageAudited(ctx, draft, {
      action: "generator.page_save",
      metadata: { jobId: row.jobId, logId: row.id },
      inTx: (tx, dbId) =>
        tx.pageGenerationLog.update({
          where: { id: row.id },
          data: {
            metadata: {
              ...(row.metadata as Record<string, unknown>),
              saved: { pageId: draft.pageId, dbId: dbId ?? null, path, at: new Date().toISOString() },
            } as never,
          },
        }),
    });
    if (!result.ok) return { ok: false, error: `Not saved — ${result.error}` };

    return { ok: true, pageId: result.page.pageId, already: false, message: `${path} saved as a draft.` };
  } catch (error) {
    return { ok: false, error: describeQueueError(error) };
  }
}

/**
 * Why a draft of `pageId` may not be saved at `path`, or null when it may.
 *
 * Checked in the database and in the JSON store the live site actually renders
 * from. A published page there is never replaced; nor is any other page, since
 * the writer upserts by path and would overwrite an editor's draft or a page in
 * review. The same page saved again is allowed: its id is the database row's
 * (as the CMS adapter reads it) or the stored page's.
 */
async function occupiedBy(path: string, pageId: string): Promise<string | null> {
  const row = await prisma.generatedPage.findUnique({ where: { fullPath: path }, select: { id: true, status: true } });
  // Imported here for the reason admin-data is: the store loads the page corpus.
  const { getGeneratedPageByPath } = await import("@/lib/generated-pages/store");
  const stored = getGeneratedPageByPath(path);

  if (row?.status === "published" || stored?.status === "published") {
    return `${path} is already live, and a draft saved over it would take it off the site. Edit that page in the page editor instead.`;
  }
  if ((row || stored) && pageId !== row?.id && pageId !== stored?.pageId) {
    const status = String(row?.status ?? stored?.status).replace(/_/g, " ");
    // A database row has no generator pageId to compare, and with no stored twin
    // the page editor cannot open it, so do not send anyone there.
    return stored
      ? `${path} already holds another page (${status}), and this draft would replace it. Edit that page in the page editor, or change this page's slug.`
      : `${path} already holds a page saved earlier (${status}), and this draft would replace it. Change this page's slug to save it alongside.`;
  }
  return null;
}

/**
 * Save every page in the run that passed the gate and is not saved yet, in run
 * order. One at a time on purpose: each save re-runs the opening check, and the
 * second of two near-identical siblings must see the first one already saved.
 */
export async function saveAllGeneratorItems(
  ctx: StaffContext,
  jobId: string,
): Promise<{ ok: true; saved: number; refused: string[] } | { ok: false; error: string }> {
  try {
    const rows = await prisma.pageGenerationLog.findMany({
      where: { jobId, level: "info" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, metadata: true },
    });

    let saved = 0;
    const refused: string[] = [];
    for (const row of rows.filter((candidate) => !savedOf(candidate.metadata))) {
      const result = await saveGeneratorItem(ctx, row.id);
      if (result.ok) saved += 1;
      else refused.push(`${stringOf((row.metadata as { page?: { slug?: unknown } } | null)?.page?.slug) ?? row.id}: ${result.error}`);
    }
    return { ok: true, saved, refused };
  } catch (error) {
    return { ok: false, error: describeQueueError(error) };
  }
}

/* ---------------------------------------------------------------- reading */

export async function listGeneratorJobs(limit = 20): Promise<{ jobs: GeneratorJob[]; error: string | null }> {
  try {
    const rows = await prisma.pageGenerationJob.findMany({
      where: { jobType: GENERATOR_JOB_TYPE },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        status: true,
        createdAt: true,
        completedAt: true,
        requestedBy: { select: { username: true } },
        logs: { select: { level: true } },
      },
    });

    return {
      jobs: rows.map((row) => {
        const counts = tally(row.logs.map((log) => log.level));
        return {
          id: row.id,
          status: row.status,
          createdAt: row.createdAt,
          completedAt: row.completedAt,
          requestedBy: row.requestedBy?.username ?? null,
          ...counts,
          items: [],
        };
      }),
      error: null,
    };
  } catch (error) {
    return { jobs: [], error: describeQueueError(error) };
  }
}

export async function getGeneratorJob(id: string): Promise<{ job: GeneratorJob | null; error: string | null }> {
  try {
    const row = await prisma.pageGenerationJob.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        createdAt: true,
        completedAt: true,
        requestedBy: { select: { username: true } },
        logs: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, level: true, message: true, metadata: true, createdAt: true },
        },
      },
    });
    if (!row) return { job: null, error: null };

    const counts = tally(row.logs.map((log) => log.level));
    return {
      job: {
        id: row.id,
        status: row.status,
        createdAt: row.createdAt,
        completedAt: row.completedAt,
        requestedBy: row.requestedBy?.username ?? null,
        ...counts,
        items: row.logs.map((log) => {
          const similarityMeta = (log.metadata as { similarity?: Record<string, unknown> } | null)?.similarity;
          const pageMeta = (log.metadata as { page?: { slug?: unknown } } | null)?.page;
          return {
            id: log.id,
            level: log.level,
            message: log.message,
            spec: specOf(log.metadata),
            slug: stringOf(pageMeta?.slug),
            score: numberOf(similarityMeta?.score),
            against: stringOf(similarityMeta?.against),
            savedPageId: savedOf(log.metadata)?.pageId ?? null,
            createdAt: log.createdAt,
          };
        }),
      },
      error: null,
    };
  } catch (error) {
    return { job: null, error: describeQueueError(error) };
  }
}

function tally(levels: string[]): { total: number; done: number; ok: number; gated: number; failed: number } {
  const ok = levels.filter((level) => level === "info").length;
  const gated = levels.filter((level) => level === "warn").length;
  const failed = levels.filter((level) => level === "error").length;
  return { total: levels.length, done: ok + gated + failed, ok, gated, failed };
}

export function describeQueueError(error: unknown): string {
  if (isUnmigratedSchemaError(error)) {
    return "The generator queue tables are not on this environment yet — the migration has not run.";
  }
  return error instanceof Error ? error.message : "The generator queue could not be read.";
}
