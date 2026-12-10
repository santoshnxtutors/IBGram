// @vitest-environment node
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * GET /admin/api/tutors: a tutor's rate is finance (`money.rates`). Without it
 * the column is not read (`omit`) and no record carries an `hourlyRate` or
 * `currency` key, not even a null one. The fake answers like Prisma does: an
 * omitted column is not on the row.
 */

const h = vi.hoisted(() => ({
  held: new Set<string>(),
  findMany: vi.fn(),
}));

const ROW = {
  id: "t-1",
  slug: "asha",
  displayName: "Asha Rao",
  avatarUrl: null,
  headline: "IB Physics",
  bio: "",
  about: "",
  faqs: [],
  status: "active",
  verified: true,
  rating: 4.8,
  reviewCount: 3,
  experienceYears: 9,
  hourlyRate: "4321",
  currency: "INR",
  updatedAt: new Date("2026-11-01T00:00:00Z"),
  profile: null,
  subjects: [],
  curriculums: [],
  locations: [],
};

vi.mock("@/lib/db", () => ({ prisma: { tutor: { findMany: h.findMany } } }));
vi.mock("@/app/admin/_lib/admin-auth", () => ({ requireAdminRequest: () => ({ username: "ops" }) }));
vi.mock("@/app/admin/_lib/access", () => ({
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({ staffId: "s-1", level: "manager", scopes: [], capabilities: h.held }),
}));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: () => [],
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const { GET } = await import("../route");

async function list(): Promise<Array<Record<string, unknown>>> {
  const response = await GET(new Request("http://localhost/admin/api/tutors/") as unknown as NextRequest);
  expect(response.status).toBe(200);
  return ((await response.json()) as { tutors: Array<Record<string, unknown>> }).tutors;
}

beforeEach(() => {
  h.held = new Set(["people.view"]);
  h.findMany.mockReset().mockImplementation(async (args: { omit?: Record<string, boolean> }) => [
    Object.fromEntries(Object.entries(ROW).filter(([key]) => !args.omit?.[key])),
  ]);
});

describe("the tutors API and the rate", () => {
  it("does not read or send the rate without money.rates", async () => {
    const tutors = await list();

    expect(h.findMany.mock.calls[0]![0].omit).toEqual({ hourlyRate: true, currency: true });
    // The database record, not the static fallback.
    expect(tutors.map((tutor) => tutor.id)).toEqual(["t-1"]);
    expect(tutors[0]).not.toHaveProperty("hourlyRate");
    expect(tutors[0]).not.toHaveProperty("currency");
  });

  it("reads and sends it with money.rates", async () => {
    h.held.add("money.rates");

    const tutors = await list();

    expect(h.findMany.mock.calls[0]![0].omit).toEqual({ hourlyRate: false, currency: false });
    expect(tutors[0]).toMatchObject({ id: "t-1", hourlyRate: 4321, currency: "INR" });
  });
});
