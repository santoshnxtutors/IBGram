// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Save as draft" for a batch run's pages: the queue's rows go through the
 * same save as the wizard (`saveGeneratedPageAudited`), and only rows that
 * passed the gate. Prisma is a fake in memory — nothing here touches a database.
 */

type Row = { id: string; jobId: string; level: string; message: string; metadata: Record<string, unknown> };

const h = vi.hoisted(() => ({
  rows: new Map<string, Row>(),
  // What already sits at a path: the database row, and the JSON store's page.
  dbPages: new Map<string, { id: string; status: string }>(),
  stored: new Map<string, { pageId: string; status: string }>(),
  writes: [] as Array<{ pageId: string; status: string; indexFlag: string }>,
  jsonWrites: [] as string[],
  auditFails: false,
  audits: [] as Array<{ action: string; metadata?: Record<string, unknown> }>,
  existing: [] as Array<{ fullPath: string; h1: string; heroSubtitle: string; introSummary: string }>,
  requireCapability: vi.fn(),
}));

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const tx = {
  pageGenerationLog: {
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: { metadata: Record<string, unknown> } }) => {
      const row = h.rows.get(where.id)!;
      row.metadata = clone(data.metadata);
      return row;
    }),
  },
};

vi.mock("@/lib/db", () => ({
  prisma: {
    pageGenerationLog: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = h.rows.get(where.id);
        return row ? clone(row) : null;
      }),
      findMany: vi.fn(async ({ where }: { where: { jobId: string; level: string } }) =>
        [...h.rows.values()].filter((row) => row.jobId === where.jobId && row.level === where.level).map(clone),
      ),
    },
    generatedPage: {
      findUnique: vi.fn(async ({ where }: { where: { fullPath: string } }) => h.dbPages.get(where.fullPath) ?? null),
      findMany: vi.fn(async () => h.existing),
    },
  },
}));
vi.mock("@/lib/page-generator/content-normalizer", () => ({ getVisibleGeneratedContentText: () => "" }));
vi.mock("../access", () => ({
  isUnmigratedSchemaError: () => false,
  requireCapability: h.requireCapability,
  AccessDeniedError: class AccessDeniedError extends Error {},
}));
vi.mock("../audit", () => ({
  AuditRequiredError: class AuditRequiredError extends Error {},
  mutateAs: vi.fn(async (_ctx: unknown, input: { action: string; metadata?: Record<string, unknown>; run: (t: unknown) => Promise<unknown> }) => {
    const result = await input.run(tx);
    // The audit row is the transaction's last statement; failing it rolls the save back.
    if (h.auditFails) throw new Error("audit row could not be written");
    h.audits.push({ action: input.action, metadata: input.metadata });
    return result;
  }),
}));
vi.mock("@/lib/cms/generated-page-writer", () => ({
  writeGeneratedPageToDb: vi.fn(async (page: { pageId: string; status: string; indexFlag: string }) => {
    h.writes.push({ pageId: page.pageId, status: page.status, indexFlag: page.indexFlag });
    return { ok: true, id: `gp-${page.pageId}` };
  }),
}));
vi.mock("@/lib/generated-pages/store", () => ({
  saveGeneratedPage: (page: { pageId: string }) => {
    h.jsonWrites.push(page.pageId);
    return page;
  },
  getGeneratedPageByPath: (path: string) => h.stored.get(path),
}));
vi.mock("@/lib/page-generator/validators", () => ({ validateGeneratedSeoPage: (page: unknown) => page }));
vi.mock("@/lib/cache/revalidation", () => ({ applyRevalidationTargets: () => ({ paths: [], tags: [] }) }));
vi.mock("@/lib/cache/affected-paths", () => ({ getAffectedPathsForPage: () => ({ paths: [], tags: [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { saveGeneratorItem, saveAllGeneratorItems } = await import("../generator-queue");
const actions = await import("../../generator-jobs/actions");

const ctx = { userId: "user-1", capabilities: new Set(["seo.manage"]) } as never;

function page(slug: string, h1: string) {
  return {
    pageId: `IBG_${slug.toUpperCase()}`,
    slug,
    canonicalUrl: `https://www.ibgram.com/ib-tutors/gurugram/${slug}/`,
    status: "review",
    indexFlag: "noindex",
    h1,
    heroSubtitle: `Home and online tutoring around ${h1}`,
    introSummary: `Families near ${h1} ask for tutors who know the assessment model.`,
  };
}

function addRow(id: string, level: string, slug: string | null, message = `${slug} generated.`) {
  h.rows.set(id, {
    id,
    jobId: "job-1",
    level,
    message,
    metadata: slug ? { spec: { cityName: "Gurgaon" }, page: page(slug, `${slug} unique heading words number ${id}`) } : { spec: {} },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.rows.clear();
  h.dbPages.clear();
  h.stored.clear();
  h.writes.length = 0;
  h.jsonWrites.length = 0;
  h.auditFails = false;
  h.audits.length = 0;
  h.existing.length = 0;
  h.requireCapability.mockResolvedValue(ctx);
});

describe("saveGeneratorItem", () => {
  it("saves a passed row as one draft through the shared save, and records it on the row", async () => {
    addRow("log-1", "info", "sector-56");

    const result = await saveGeneratorItem(ctx, "log-1");

    expect(result).toEqual({ ok: true, pageId: "IBG_SECTOR-56", already: false, message: "/ib-tutors/gurugram/sector-56/ saved as a draft." });
    // Forced to draft + noindex: the generator said "review", and nothing goes live from here.
    expect(h.writes).toEqual([{ pageId: "IBG_SECTOR-56", status: "draft", indexFlag: "noindex" }]);
    expect(h.audits).toEqual([
      { action: "generator.page_save", metadata: expect.objectContaining({ jobId: "job-1", logId: "log-1", status: "draft" }) },
    ]);
    expect(h.rows.get("log-1")!.metadata.saved).toMatchObject({ pageId: "IBG_SECTOR-56", dbId: "gp-IBG_SECTOR-56" });
    expect(h.jsonWrites).toEqual(["IBG_SECTOR-56"]);
  });

  it("is a no-op the second time: no second write, no second audit row", async () => {
    addRow("log-1", "info", "sector-56");

    await saveGeneratorItem(ctx, "log-1");
    const again = await saveGeneratorItem(ctx, "log-1");

    expect(again).toMatchObject({ ok: true, already: true, pageId: "IBG_SECTOR-56" });
    expect(h.writes).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
  });

  it("refuses a row the gate held back, with the gate's reason, and writes nothing", async () => {
    addRow("log-2", "warn", "sector-57", "sector-57 is 81% the same as /sector-56/ in this run — rewrite it before publishing.");

    const result = await saveGeneratorItem(ctx, "log-2");

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/held back by the similarity gate.*81% the same as \/sector-56\//);
    expect(h.writes).toEqual([]);
    expect(h.audits).toEqual([]);
  });

  it("refuses failed and not-yet-generated rows", async () => {
    addRow("log-3", "error", null, "OpenAI generation failed");
    addRow("log-4", "queued", null);

    expect(await saveGeneratorItem(ctx, "log-3")).toMatchObject({ ok: false, error: expect.stringMatching(/failed to generate/) });
    expect(await saveGeneratorItem(ctx, "log-4")).toMatchObject({ ok: false, error: expect.stringMatching(/not been generated/) });
    expect(h.writes).toEqual([]);
  });

  it("refuses to save a draft over a page that is already live", async () => {
    addRow("log-1", "info", "sector-56");
    h.dbPages.set("/ib-tutors/gurugram/sector-56/", { id: "gp-other", status: "published" });

    const result = await saveGeneratorItem(ctx, "log-1");

    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/already live/) });
    expect(h.writes).toEqual([]);
  });

  it("refuses a page live only in the JSON store the site renders from", async () => {
    addRow("log-1", "info", "sector-56");
    h.stored.set("/ib-tutors/gurugram/sector-56/", { pageId: "IBG_SECTOR-56", status: "published" });

    const result = await saveGeneratorItem(ctx, "log-1");

    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/\/ib-tutors\/gurugram\/sector-56\/ is already live/) });
    expect(h.writes).toEqual([]);
    expect(h.jsonWrites).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.rows.get("log-1")!.metadata.saved).toBeUndefined();
  });

  it.each([
    ["an editor's draft in the database", () => h.dbPages.set("/ib-tutors/gurugram/sector-56/", { id: "gp-editors-draft", status: "draft" })],
    ["a page in review in the JSON store", () => h.stored.set("/ib-tutors/gurugram/sector-56/", { pageId: "IBG_OTHER", status: "review" })],
  ])("refuses to replace another page at the same path: %s", async (_label, seed) => {
    addRow("log-1", "info", "sector-56");
    seed();

    const result = await saveGeneratorItem(ctx, "log-1");

    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/\/ib-tutors\/gurugram\/sector-56\/ already holds (another page|a page saved earlier)/) });
    expect(h.writes).toEqual([]);
    expect(h.jsonWrites).toEqual([]);
    expect(h.rows.get("log-1")!.metadata.saved).toBeUndefined();
  });

  it("saves the same page again over its own earlier draft", async () => {
    addRow("log-1", "info", "sector-56");
    // What an earlier save of this pageId (another run) left behind.
    h.dbPages.set("/ib-tutors/gurugram/sector-56/", { id: "gp-IBG_SECTOR-56", status: "draft" });
    h.stored.set("/ib-tutors/gurugram/sector-56/", { pageId: "IBG_SECTOR-56", status: "draft" });

    expect(await saveGeneratorItem(ctx, "log-1")).toMatchObject({ ok: true, already: false, pageId: "IBG_SECTOR-56" });
    expect(h.writes).toHaveLength(1);
  });

  it("writes the JSON file only after the transaction commits", async () => {
    addRow("log-1", "info", "sector-56");
    h.auditFails = true;

    const result = await saveGeneratorItem(ctx, "log-1");

    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/audit row could not be written/) });
    expect(h.jsonWrites).toEqual([]);
  });

  it("obeys the save-time similarity check, as the wizard's save does", async () => {
    addRow("log-1", "info", "sector-56");
    const { h1, heroSubtitle, introSummary } = h.rows.get("log-1")!.metadata.page as ReturnType<typeof page>;
    h.existing.push({ fullPath: "/ib-tutors/gurugram/sector-57/", h1, heroSubtitle, introSummary });

    const result = await saveGeneratorItem(ctx, "log-1");

    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/same as \/ib-tutors\/gurugram\/sector-57\//) });
    expect(h.writes).toEqual([]);
    expect(h.rows.get("log-1")!.metadata.saved).toBeUndefined();
  });
});

describe("saveAllGeneratorItems", () => {
  it("saves only the passed rows not saved yet", async () => {
    addRow("log-1", "info", "sector-56");
    addRow("log-2", "warn", "sector-57");
    addRow("log-3", "error", null);
    addRow("log-4", "info", "sector-58");
    addRow("log-5", "info", "sector-59");
    await saveGeneratorItem(ctx, "log-5");
    h.writes.length = 0;

    const result = await saveAllGeneratorItems(ctx, "job-1");

    expect(result).toEqual({ ok: true, saved: 2, refused: [] });
    expect(h.writes.map((write) => write.pageId)).toEqual(["IBG_SECTOR-56", "IBG_SECTOR-58"]);
  });

  it("lists a row whose path holds another page as refused, and saves the rest", async () => {
    addRow("log-1", "info", "sector-56");
    addRow("log-2", "info", "sector-57");
    addRow("log-3", "info", "sector-58");
    h.stored.set("/ib-tutors/gurugram/sector-57/", { pageId: "IBG_OTHER", status: "draft" });

    const result = await saveAllGeneratorItems(ctx, "job-1");

    expect(result).toEqual({ ok: true, saved: 2, refused: [expect.stringMatching(/^sector-57: Not saved — \/ib-tutors\/gurugram\/sector-57\/ already holds another page/)] });
    expect(h.writes.map((write) => write.pageId)).toEqual(["IBG_SECTOR-56", "IBG_SECTOR-58"]);
  });
});

describe("the save actions", () => {
  it("gate on seo.manage and write nothing when it is missing", async () => {
    addRow("log-1", "info", "sector-56");
    // requireCapability answers a missing capability with notFound(), which throws.
    h.requireCapability.mockRejectedValue(Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }));

    await expect(actions.saveGeneratorItemAction("log-1")).rejects.toThrow(/404/);
    await expect(actions.saveAllGeneratorItemsAction("job-1")).rejects.toThrow(/404/);

    expect(h.requireCapability).toHaveBeenCalledWith("seo.manage");
    expect(h.writes).toEqual([]);
    expect(h.rows.get("log-1")!.metadata.saved).toBeUndefined();
  });

  it("save a passed row for a caller who holds seo.manage", async () => {
    addRow("log-1", "info", "sector-56");

    expect(await actions.saveGeneratorItemAction("log-1")).toMatchObject({ ok: true, already: false });
    expect(h.requireCapability).toHaveBeenCalledWith("seo.manage");
  });
});
