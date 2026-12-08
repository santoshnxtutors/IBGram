// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GeneratedSeoPage } from "@/lib/page-generator/types";

/**
 * `existingOpeningVerdict` — the queue gate's check against pages that already
 * exist, now also the whole gate for the wizard's single draft.
 */

const findMany = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { generatedPage: { findMany: (...args: unknown[]) => findMany(...args) } } }));
vi.mock("@/lib/page-generator/content-normalizer", () => ({ getVisibleGeneratedContentText: () => "" }));
vi.mock("../access", () => ({ isUnmigratedSchemaError: () => false }));
vi.mock("../audit", () => ({ mutateAs: vi.fn() }));

const { existingOpeningVerdict } = await import("../generator-queue");

const OPENING = {
  h1: "IB tutors in Sector 56, Gurugram",
  heroSubtitle: "Home and online IB tutoring for DP and MYP students around Golf Course Road",
  introSummary: "Families in Sector 56 ask for tutors who know the IB assessment model and can travel.",
};
// The real shape: the slug is NOT the saved row's key — the canonical path is.
const page = {
  slug: "sector-56",
  canonicalUrl: "https://www.ibgram.com/ib-tutors/gurugram/sectors/sector-56/",
  ...OPENING,
} as unknown as GeneratedSeoPage;

beforeEach(() => {
  findMany.mockReset();
});

describe("existingOpeningVerdict", () => {
  it("holds back an opening that repeats an existing page's", async () => {
    findMany.mockResolvedValue([{ fullPath: "/ib-tutors-sector-57-gurugram/", ...OPENING }]);

    const verdict = await existingOpeningVerdict(page);

    expect(verdict).toMatchObject({ blocked: true, against: "/ib-tutors-sector-57-gurugram/", kind: "existing" });
  });

  it("passes an opening unlike anything that exists", async () => {
    findMany.mockResolvedValue([
      { fullPath: "/uae/", h1: "Online IB tutors across the UAE", heroSubtitle: "Dubai, Abu Dhabi and Sharjah", introSummary: "Evening slots in Gulf time." },
    ]);

    expect((await existingOpeningVerdict(page)).blocked).toBe(false);
  });

  it("never compares the page with its own saved copy, which is keyed by its canonical path", async () => {
    findMany.mockResolvedValue([]);

    await existingOpeningVerdict(page);

    const [{ where }] = findMany.mock.calls[0] as [{ where: { fullPath: { notIn: string[] } } }];
    expect(where.fullPath.notIn).toContain("/ib-tutors/gurugram/sectors/sector-56/");
  });
});
