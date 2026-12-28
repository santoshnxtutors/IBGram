import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * PATCH /admin/api/tutors/[id]:
 *
 *   - Publishing checks the completeness threshold on the server, on the rows
 *     about to commit. It was only ever checked in the tutor's browser.
 *   - A status change writes tutor.pause / tutor.resume / tutor.status under
 *     the tutor's id, which is what stops the tutor lifting a team pause.
 *   - Saving subjects merges: a subject still listed keeps its row and level.
 */

const h = vi.hoisted(() => ({
  existing: { id: "t-1", slug: "asha", status: "draft", approved: false, profile: null } as Record<string, unknown>,
  subjects: [] as Array<{ id: string; subjectName: string; curriculum: string; priority: number }>,
  verdict: { canPublish: true, summary: "Ready." } as { canPublish: boolean; summary: string } | null,
  calls: [] as Array<{ model: string; method: string; args: unknown }>,
  audit: vi.fn(),
  /** The caller's capabilities. Finance only where a test grants it. */
  held: new Set<string>(),
}));

const record = (model: string, method: string, result: unknown = null) => async (args: unknown) => {
  h.calls.push({ model, method, args });
  return typeof result === "function" ? (result as () => unknown)() : result;
};

const tx = {
  tutor: { findFirst: record("tutor", "findFirst", () => h.existing), update: record("tutor", "update") },
  tutorSubject: {
    findMany: record("tutorSubject", "findMany", () => h.subjects),
    deleteMany: record("tutorSubject", "deleteMany"),
    update: record("tutorSubject", "update"),
    createMany: record("tutorSubject", "createMany"),
  },
};

vi.mock("@/app/admin/_lib/admin-auth", () => ({ requireAdminRequest: () => ({ username: "lead" }) }));
vi.mock("@/app/admin/_lib/access", () => ({
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({
    staffId: "staff-1",
    userId: "u-staff",
    level: "lead",
    scopes: [],
    capabilities: h.held,
  }),
}));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (client: unknown) => Promise<unknown> }) => input.run(tx),
  writeAuditRow: h.audit,
}));
vi.mock("@/lib/tutor/publish-gate", () => ({ storedProfileVerdict: async () => h.verdict }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: () => [],
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const { PATCH } = await import("../route");

const patch = (key: string, body: unknown) =>
  PATCH(new Request(`http://localhost/admin/api/tutors/${key}/`, { method: "PATCH", body: JSON.stringify(body) }) as unknown as NextRequest, {
    params: Promise.resolve({ id: key }),
  });

const called = (model: string, method: string) => h.calls.filter((c) => c.model === model && c.method === method);

beforeEach(() => {
  h.existing = { id: "t-1", slug: "asha", status: "draft", approved: false, profile: null };
  h.subjects = [];
  h.verdict = { canPublish: true, summary: "Ready." };
  h.calls.length = 0;
  h.audit.mockReset().mockResolvedValue(undefined);
  h.held = new Set();
});

describe("publishing", () => {
  it("refuses a profile below the threshold, saying what is missing", async () => {
    h.verdict = { canPublish: false, summary: "58% complete. You cannot publish until you add subjects and levels." };

    const response = await patch("asha", { status: "active", approved: true });

    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("You cannot publish until you add subjects and levels");
  });

  it("publishes a complete profile and records it under the tutor's id", async () => {
    const response = await patch("asha", { status: "active", approved: true });

    expect(response.status).toBe(200);
    expect(h.audit).toHaveBeenCalledWith(
      tx,
      expect.anything(),
      expect.objectContaining({ action: "tutor.resume", entityType: "Tutor", entityId: "t-1" }),
    );
  });

  it("does not re-check a tutor who is already live", async () => {
    h.existing = { ...h.existing, status: "active", approved: true };
    h.verdict = { canPublish: false, summary: "below" };

    expect((await patch("asha", { headline: "IB Physics" })).status).toBe(200);
  });
});

describe("unpublishing from the editor", () => {
  it("writes tutor.pause under the tutor's id even when the URL held the slug", async () => {
    h.existing = { ...h.existing, status: "active", approved: true };

    expect((await patch("asha", { status: "paused" })).status).toBe(200);
    expect(h.audit).toHaveBeenCalledWith(
      tx,
      expect.anything(),
      expect.objectContaining({ action: "tutor.pause", entityId: "t-1", before: { status: "active" } }),
    );
  });
});

describe("saving subjects", () => {
  it("keeps the rows (and levels) of subjects still listed, and only adds or drops the rest", async () => {
    h.existing = { ...h.existing, status: "active", approved: true };
    h.subjects = [
      { id: "s-physics", subjectName: "Physics", curriculum: "IB", priority: 0 },
      { id: "s-chem", subjectName: "Chemistry", curriculum: "IB", priority: 1 },
    ];

    expect((await patch("asha", { ibSubjects: ["Biology", "physics"], igcseSubjects: [] })).status).toBe(200);

    expect(called("tutorSubject", "deleteMany").map((c) => c.args)).toEqual([{ where: { id: { in: ["s-chem"] } } }]);
    // Physics moved to second place: its priority changes, its row (and level) stays.
    expect(called("tutorSubject", "update").map((c) => c.args)).toEqual([
      { where: { id: "s-physics" }, data: { priority: 1 } },
    ]);
    const created = (called("tutorSubject", "createMany")[0]!.args as { data: Array<Record<string, unknown>> }).data;
    expect(created).toEqual([
      { subjectName: "Biology", curriculum: "IB", priority: 0, tutorId: "t-1", subjectSlug: "biology", level: null },
    ]);
  });
});

describe("the rate is finance (money.rates)", () => {
  const written = () => (called("tutor", "update")[0]?.args as { data: Record<string, unknown> } | undefined)?.data ?? {};

  beforeEach(() => {
    h.existing = { ...h.existing, status: "active", approved: true };
  });

  it("refuses a rate or a currency from a caller without money.rates, and writes nothing", async () => {
    for (const body of [{ hourlyRate: 1500 }, { currency: "USD" }, { headline: "IB Physics", hourlyRate: "900" }]) {
      h.calls.length = 0;
      const response = await patch("asha", body);

      expect(response.status, JSON.stringify(body)).toBe(403);
      expect((await response.json()).error).toMatch(/finance access/i);
      expect(called("tutor", "update")).toEqual([]);
    }
  });

  it("leaves the stored rate alone when a non-holder's save carries a blank one", async () => {
    // The old editor sent `hourlyRate: null` on every save; that must not clear it.
    const response = await patch("asha", { headline: "IB Physics", hourlyRate: null, currency: "" });

    expect(response.status).toBe(200);
    expect(written()).toMatchObject({ headline: "IB Physics" });
    expect(written()).not.toHaveProperty("hourlyRate");
    expect(written()).not.toHaveProperty("currency");
  });

  it("sets the rate for finance", async () => {
    h.held = new Set(["money.rates"]);

    const response = await patch("asha", { hourlyRate: "1500", currency: "inr" });

    expect(response.status).toBe(200);
    expect(written()).toMatchObject({ currency: "INR" });
    expect(String(written().hourlyRate)).toBe("1500");
  });
});
