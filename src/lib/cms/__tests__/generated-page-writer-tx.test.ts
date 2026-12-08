// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The admin's audited page save hands writeGeneratedPageToDb mutateAs's
 * transaction, so the page, its child rows and the audit row commit or roll
 * back together. Before, every write went through the global client inside a
 * closure that ignored the transaction, so only the audit row was atomic.
 * The database is mocked: .env points at production.
 */

const h = vi.hoisted(() => {
  const client = () => ({
    generatedPage: { upsert: vi.fn(async () => ({ id: "gp-1" })) },
    pageBlock: { deleteMany: vi.fn(), createMany: vi.fn() },
    pageFaq: { deleteMany: vi.fn(), createMany: vi.fn() },
    pageMetadata: { upsert: vi.fn() },
    pageSchema: { deleteMany: vi.fn(), create: vi.fn() },
    pageInternalLink: { deleteMany: vi.fn(), createMany: vi.fn() },
    pagePublishLog: { create: vi.fn() },
  });
  return { global: client(), tx: client(), revalidate: vi.fn() };
});

vi.mock("@/lib/db", () => ({ prisma: h.global, default: h.global }));
vi.mock("@/lib/cache/revalidation", () => ({ applyRevalidationTargets: h.revalidate }));

const { writeGeneratedPageToDb } = await import("../generated-page-writer");

type Page = Parameters<typeof writeGeneratedPageToDb>[0];
type Tx = NonNullable<Parameters<typeof writeGeneratedPageToDb>[1]>;

const PAGE = {
  pageId: "p-1",
  pageType: "city",
  status: "published",
  indexFlag: "index",
  canonicalUrl: "https://ibgram.com/ib-tutors/pune/",
  slug: "pune",
  primaryKeyword: "ib tutor pune",
  secondaryKeywords: [],
  h1: "IB tutors in Pune",
  metaTitle: "IB tutors in Pune",
  metaDescription: "IB tutors in Pune for every subject.",
  heroTitle: "IB tutors in Pune",
  heroSubtitle: "Online and at home",
  introSummary: "Intro",
  ogTitle: "IB tutors in Pune",
  ogDescription: "IB tutors in Pune",
  twitterTitle: "IB tutors in Pune",
  twitterDescription: "IB tutors in Pune",
  quality: { wordCount: 900, seoScore: 80, localDepthScore: 70, readabilityScore: 60, internalLinkScore: 50, duplicateRisk: "low" },
  contentBlocks: [],
  faqs: [{ question: "Do you teach HL?", answer: "Yes." }],
  schema: {},
  internalLinks: [],
} as unknown as Page;

const globalWrites = () =>
  Object.values(h.global).flatMap((model) => Object.values(model as Record<string, ReturnType<typeof vi.fn>>)).filter((fn) => fn.mock.calls.length > 0);

beforeEach(() => {
  vi.clearAllMocks();
  h.tx.generatedPage.upsert.mockResolvedValue({ id: "gp-1" });
  h.global.generatedPage.upsert.mockResolvedValue({ id: "gp-1" });
});

describe("writeGeneratedPageToDb inside the admin's transaction", () => {
  it("writes every row through the caller's transaction, and leaves revalidation until after its commit", async () => {
    const result = await writeGeneratedPageToDb(PAGE, h.tx as unknown as Tx);

    expect(result).toEqual({ ok: true, id: "gp-1" });
    expect(h.tx.generatedPage.upsert).toHaveBeenCalledTimes(1);
    expect(h.tx.pageFaq.createMany).toHaveBeenCalledTimes(1);
    expect(h.tx.pagePublishLog.create).toHaveBeenCalledTimes(1);
    expect(globalWrites()).toEqual([]);
    expect(h.revalidate).not.toHaveBeenCalled();
  });

  it("rethrows a failed write, so the transaction (and its audit row) rolls back", async () => {
    h.tx.pageFaq.createMany.mockRejectedValueOnce(new Error("insert failed"));

    await expect(writeGeneratedPageToDb(PAGE, h.tx as unknown as Tx)).rejects.toThrow("insert failed");
    expect(h.tx.pagePublishLog.create).not.toHaveBeenCalled();
  });

  it("without a transaction still reports a failure instead of throwing, and revalidates", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.global.pageFaq.createMany.mockRejectedValueOnce(new Error("insert failed"));

    expect(await writeGeneratedPageToDb(PAGE)).toEqual({ ok: false, error: "insert failed" });

    h.global.pageFaq.createMany.mockResolvedValueOnce(undefined);
    expect(await writeGeneratedPageToDb(PAGE)).toEqual({ ok: true, id: "gp-1" });
    expect(h.revalidate).toHaveBeenCalledTimes(1);
    quiet.mockRestore();
  });
});
