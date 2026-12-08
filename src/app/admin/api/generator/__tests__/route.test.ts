// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /admin/api/generator — the one-off draft from the wizard.
 *
 * The queue (`generator-queue.ts`) held back any page whose opening matched an
 * existing page's, and the wizard went round it: same generator, no gate. These
 * pin that the wizard's draft now passes through the same check, says why it
 * was held, and tells the wizard not to save it.
 */

const h = vi.hoisted(() => ({
  generateAdminSeoDraft: vi.fn(),
  existingOpeningVerdict: vi.fn(),
}));

vi.mock("../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ userId: "staff-user" }) }));
vi.mock("../../../_lib/access", () => ({
  requireCapabilityForApi: async () => ({ userId: "staff-user", staffId: "staff-1" }),
  isResponse: (value: unknown) => value instanceof Response,
}));
vi.mock("../../../_lib/admin-data", () => ({ generateAdminSeoDraft: h.generateAdminSeoDraft }));
vi.mock("../../../_lib/generator-queue", () => ({ existingOpeningVerdict: h.existingOpeningVerdict }));
vi.mock("@/lib/cache/revalidation", () => ({
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const { POST } = await import("../route");

const INPUT = {
  pageType: "sector",
  cityName: "Gurugram",
  localityName: "Sector 56",
  serviceFocus: "IB tutors",
  primaryKeyword: "IB tutors in Sector 56 Gurugram",
};

function generate(body: unknown) {
  return POST(
    new Request("http://localhost/admin/api/generator/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }) as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.generateAdminSeoDraft.mockResolvedValue({
    page: { slug: "ib-tutors-sector-56-gurugram", h1: "IB tutors in Sector 56", quality: { warnings: ["Add a local proof point."] } },
  });
});

describe("POST /admin/api/generator", () => {
  it("holds back a draft whose opening matches an existing page, and says which", async () => {
    h.existingOpeningVerdict.mockResolvedValue({ blocked: true, score: 0.72, against: "/ib-tutors-sector-57-gurugram/", kind: "existing" });

    const response = await generate(INPUT);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.similarity).toMatchObject({ blocked: true, against: "/ib-tutors-sector-57-gurugram/" });
    // First, so it is the first thing the Warnings panel shows.
    expect(body.page.quality.warnings[0]).toContain("72% the same as /ib-tutors-sector-57-gurugram/");
    expect(body.page.quality.warnings).toContain("Add a local proof point.");
  });

  it("passes a distinct draft through untouched", async () => {
    h.existingOpeningVerdict.mockResolvedValue({ blocked: false, score: 0.12, against: "/somewhere/", kind: "existing" });

    const body = await (await generate(INPUT)).json();

    expect(body.similarity.blocked).toBe(false);
    expect(body.page.quality.warnings).toEqual(["Add a local proof point."]);
  });

  it("checks the page it generated, not the request", async () => {
    h.existingOpeningVerdict.mockResolvedValue({ blocked: false, score: 0, against: null, kind: "none" });

    await generate(INPUT);

    expect(h.existingOpeningVerdict).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "ib-tutors-sector-56-gurugram", h1: "IB tutors in Sector 56" }),
    );
  });

  it("refuses bad input with a message that names the field, and generates nothing", async () => {
    const response = await generate({ ...INPUT, pageType: "planet" });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.issues.pageType[0]).toContain("Choose a page type");
    expect(h.generateAdminSeoDraft).not.toHaveBeenCalled();
    expect(h.existingOpeningVerdict).not.toHaveBeenCalled();
  });
});
