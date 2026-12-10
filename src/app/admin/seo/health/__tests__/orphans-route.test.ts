import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  requireCapabilityForApi: vi.fn(),
  recordExport: vi.fn(),
  loadOrphans: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ sub: "admin" }) }));
vi.mock("../../../_lib/access", () => ({
  requireCapabilityForApi: h.requireCapabilityForApi,
  isResponse: (value: unknown) => value instanceof Response,
}));
vi.mock("../../../_lib/audit", () => ({ recordExport: h.recordExport }));
vi.mock("../data", () => ({
  loadOrphans: h.loadOrphans,
  internalLinksHref: (path: string) => `/admin/internal-links?q=${encodeURIComponent(path)}`,
}));

import { GET } from "../orphans/route";

const call = (query = "") => GET(new Request(`http://localhost/admin/seo/health/orphans${query}`) as never);

describe("GET /admin/seo/health/orphans", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.requireCapabilityForApi.mockResolvedValue({ staffId: "s1", capabilities: new Set(["seo.manage"]) });
    h.loadOrphans.mockResolvedValue({
      report: { orphans: ["/blog/x/", "/uae/a/", "/uae/b/"], total: 10, bySet: [] },
      age: { builtAt: new Date("2026-12-10T00:00:00Z") },
      detail: "",
    });
  });

  it("is gated on seo.manage, like the board", async () => {
    h.requireCapabilityForApi.mockResolvedValue(new Response("{}", { status: 404 }));
    const res = await call();
    expect(h.requireCapabilityForApi).toHaveBeenCalledWith("seo.manage");
    expect(res.status).toBe(404);
    expect(h.recordExport).not.toHaveBeenCalled();
  });

  it("exports every orphan with its set and edit link, and logs the export", async () => {
    const res = await call();
    const text = await res.text();
    const lines = text.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Path,Content set,Live URL,Internal links admin");
    expect(lines).toHaveLength(4);
    expect(lines[2]).toBe(
      "/uae/a/,uae,https://www.ibgram.com/uae/a/,https://www.ibgram.com/admin/internal-links?q=%2Fuae%2Fa%2F",
    );
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="orphans-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(h.recordExport).toHaveBeenCalledWith(
      expect.objectContaining({ surface: "seo-orphans", rowCount: 3, containsPii: false }),
    );
  });

  it("narrows to one content set", async () => {
    const res = await call("?set=uae");
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(h.recordExport).toHaveBeenCalledWith(expect.objectContaining({ rowCount: 2 }));
  });

  it("says why when no crawl exists", async () => {
    h.loadOrphans.mockResolvedValue({ report: null, age: null, detail: "No artefact at var/seo-graph.json." });
    const res = await call();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "No artefact at var/seo-graph.json." });
  });
});
