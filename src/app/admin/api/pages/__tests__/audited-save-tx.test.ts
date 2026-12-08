// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /admin/api/pages, PATCH /admin/api/pages/[id] and POST
 * /admin/api/internal-links write the page through mutateAs's transaction.
 * Before, each ran inside a mutateAs closure that ignored `tx`, so the audit
 * row was transactional and the page was not.
 */

const h = vi.hoisted(() => ({
  tx: { transactionClient: true },
  order: [] as string[],
  getPageById: vi.fn(),
  updatePage: vi.fn(),
  writeGeneratedPageToDb: vi.fn(),
  saveGeneratedPage: vi.fn(),
  existingOpeningVerdict: vi.fn(),
}));

vi.mock("../../../_lib/generator-queue", () => ({ existingOpeningVerdict: h.existingOpeningVerdict }));

vi.mock("../../../_lib/admin-data", () => ({
  getPageById: h.getPageById,
  updatePage: h.updatePage,
  getPages: vi.fn(async () => []),
  getInternalLinks: vi.fn(async () => []),
}));
vi.mock("../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ ok: true }) }));
vi.mock("../../../_lib/access", () => ({
  requireCapabilityForApi: async () => ({ staffId: "staff-1", userId: "user-1", capabilities: new Set(["content.publish", "seo.manage"]) }),
  isResponse: (value: unknown) => value instanceof Response,
}));
// The real mutateAs hands `run` the transaction client; so does this one.
vi.mock("../../../_lib/audit", () => ({
  mutateAs: vi.fn(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(h.tx)),
}));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: vi.fn(() => ({ paths: [], tags: [] })),
  jsonNoStore: (body: unknown, init?: ResponseInit) => Response.json(body, init),
}));
vi.mock("@/lib/cache/affected-paths", () => ({
  getAffectedPathsForPage: vi.fn(() => ({ paths: [], tags: [] })),
  getAffectedPathsForInternalLink: vi.fn(() => ({ paths: [], tags: [] })),
  mergeRevalidationTargets: vi.fn(() => ({ paths: [], tags: [] })),
}));
vi.mock("@/lib/generated-pages/store", () => ({ saveGeneratedPage: h.saveGeneratedPage }));
vi.mock("@/lib/cms/generated-page-writer", () => ({ writeGeneratedPageToDb: h.writeGeneratedPageToDb }));
vi.mock("@/lib/page-generator/validators", () => ({ validateGeneratedSeoPage: (page: unknown) => page }));

const pages = await import("../route");
const pageById = await import("../[id]/route");
const internalLinks = await import("../../internal-links/route");

const SAVED = { page: { id: "p-1", url: "/ib-tutors/pune/" }, persisted: true, message: "Saved" };

beforeEach(() => {
  vi.clearAllMocks();
  h.order.length = 0;
  h.getPageById.mockResolvedValue({ id: "p-1", url: "/ib-tutors/pune/", internalLinks: [] });
  h.updatePage.mockResolvedValue(SAVED);
  h.existingOpeningVerdict.mockResolvedValue({ blocked: false, score: 0, against: null, kind: "none" });
  h.writeGeneratedPageToDb.mockImplementation(async () => {
    h.order.push("database");
    return { ok: true, id: "gp-1" };
  });
  h.saveGeneratedPage.mockImplementation((page: unknown) => {
    h.order.push("json file");
    return page;
  });
});

const json = (url: string, method: string, body: unknown) =>
  new Request(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never;

describe("audited page saves run on the audit transaction", () => {
  it("POST /admin/api/pages writes the database through tx, and the JSON file only after it", async () => {
    const page = { pageId: "p-1", canonicalUrl: "https://ibgram.com/ib-tutors/pune/", pageType: "city", status: "draft", indexFlag: "index", slug: "pune" };
    const res = await pages.POST(json("http://localhost/admin/api/pages", "POST", { page }));

    expect(res.status).toBe(200);
    expect(h.writeGeneratedPageToDb).toHaveBeenCalledWith(page, h.tx);
    expect(h.order).toEqual(["database", "json file"]);
  });

  it("POST /admin/api/pages leaves the JSON file alone when the database write fails", async () => {
    h.writeGeneratedPageToDb.mockRejectedValue(new Error("insert failed"));
    const res = await pages.POST(json("http://localhost/admin/api/pages", "POST", { page: { pageId: "p-1" } }));

    expect(res.status).toBe(400);
    expect(h.saveGeneratedPage).not.toHaveBeenCalled();
  });

  it("POST /admin/api/pages refuses a draft the similarity gate holds back, and writes nothing", async () => {
    h.existingOpeningVerdict.mockResolvedValue({ blocked: true, score: 0.8, against: "/ib-tutors/mumbai/", kind: "existing" });
    const res = await pages.POST(json("http://localhost/admin/api/pages", "POST", { page: { pageId: "p-1" } }));

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/80% the same as \/ib-tutors\/mumbai\//);
    expect(h.writeGeneratedPageToDb).not.toHaveBeenCalled();
    expect(h.saveGeneratedPage).not.toHaveBeenCalled();
  });

  it("PATCH /admin/api/pages/[id] passes tx to updatePage", async () => {
    const body = {
      title: "IB tutors in Pune",
      slug: "pune",
      url: "/ib-tutors/pune/",
      pageType: "city",
      curriculum: "IB",
      metaTitle: "IB tutors in Pune | IB Gram",
      metaDescription: "Find IB tutors in Pune for every subject, online or at home.",
      h1: "IB tutors in Pune",
      canonicalUrl: "https://ibgram.com/ib-tutors/pune/",
      status: "draft",
      indexFlag: "index",
    };
    const res = await pageById.PATCH(json("http://localhost/admin/api/pages/p-1", "PATCH", body), {
      params: Promise.resolve({ id: "p-1" }),
    });

    expect(res.status).toBe(200);
    expect(h.updatePage).toHaveBeenCalledWith("p-1", body, h.tx);
  });

  it("POST /admin/api/internal-links passes tx to updatePage", async () => {
    const res = await internalLinks.POST(
      json("http://localhost/admin/api/internal-links", "POST", {
        sourcePageId: "p-1",
        targetPageId: "p-2",
        targetUrl: "/ib-tutors/mumbai/",
        anchorText: "IB tutors in Mumbai",
        linkType: "related",
        priority: "medium",
        followStatus: "follow",
      }),
    );

    expect(res.status).toBe(200);
    expect(h.updatePage).toHaveBeenCalledWith("p-1", expect.objectContaining({ internalLinks: expect.any(Array) }), h.tx);
  });
});
