import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Territory on a named record: the record API routes and the recovery bin.
 * Holding the capability is not enough to act on an id outside the territory,
 * and the answer is the same 404 as an id that does not exist.
 */

const h = vi.hoisted(() => ({
  scopes: [{ kind: "city", refId: "gurgaon" }] as Array<{ kind: string; refId: string }>,
  count: vi.fn<(args: { where: Record<string, unknown> }) => Promise<number>>(),
  findFirst: vi.fn(),
  findMany: vi.fn<(args: { where: unknown }) => Promise<unknown[]>>(async () => []),
}));

vi.mock("@/lib/db", () => {
  const tutor = { count: h.count, findFirst: h.findFirst, findMany: h.findMany };
  const counted = { count: h.count };
  return { prisma: { tutor, contactLead: counted, demoBooking: counted, lead: counted, workItem: counted } };
});
vi.mock("../access", () => ({
  requireCapability: async () => ({ scopes: h.scopes }),
  requireConfirmed: async () => ({ scopes: h.scopes }),
  isMissingTableError: () => false,
}));

const { inTerritory, refuseOutOfScope } = await import("../record-scope");
const { listRecoverable, pauseAccount, restoreTutor, softDeleteTutor } = await import("../account-control");
const { claimLeadAction } = await import("../lead-actions");
const { cancelDemoAction } = await import("../demo-actions");
const { editInline } = await import("../inline-edit");
const { revealFieldAction } = await import("../reveal-actions");

/** `named` rows answer to the key; `mine` of them are inside the territory. */
const rows = (named: number, mine: number) =>
  h.count.mockImplementation(async ({ where }) => ("AND" in where ? mine : named));

beforeEach(() => {
  vi.clearAllMocks();
  h.scopes = [{ kind: "city", refId: "gurgaon" }];
});

describe("record territory", () => {
  it("does not even ask the database about an unscoped person", async () => {
    expect(await inTerritory({ scopes: [] }, "lead", "l-1")).toBe(true);
    expect(h.count).not.toHaveBeenCalled();
  });

  it("answers 404 outside the territory and for a missing id, and passes inside it", async () => {
    rows(1, 0);
    expect((await refuseOutOfScope({ scopes: h.scopes }, "lead", "l-mumbai"))?.status).toBe(404);
    rows(0, 0);
    expect((await refuseOutOfScope({ scopes: h.scopes }, "lead", "nope"))?.status).toBe(404);
    rows(1, 1);
    expect(await refuseOutOfScope({ scopes: h.scopes }, "lead", "l-gurgaon")).toBeNull();
  });

  it("refuses a key that names one tutor inside and another outside", async () => {
    rows(2, 1);
    expect(await inTerritory({ scopes: h.scopes }, "tutor", "t-1")).toBe(false);
  });

  describe("record reach", () => {
    const own = { scopes: [], staffId: "me", reach: { mode: "own" as const, staffIds: ["me"], teamIds: [] } };
    const scopedWhere = () => h.count.mock.calls.map(([args]) => args.where).find((where) => "AND" in where);

    it("holds an own-reach person to their own demand leads and work items, with no territory at all", async () => {
      rows(1, 0);
      expect(await inTerritory(own, "demandLead", "d-1")).toBe(false);
      expect(JSON.stringify(scopedWhere())).toContain('"ownerId":{"in":["me"]}');

      h.count.mockClear();
      rows(1, 1);
      expect(await inTerritory(own, "workItem", "w-1")).toBe(true);
      expect(scopedWhere()).toEqual({ AND: [{ id: "w-1" }, { assigneeId: { in: ["me"] } }] });
      expect((await refuseOutOfScope(own, "workItem", "w-1"))).toBeNull();
    });

    it("still asks nothing for the records reach does not cover, or for an all-reach person", async () => {
      expect(await inTerritory(own, "tutor", "t-1")).toBe(true);
      expect(await inTerritory(own, "lead", "l-1")).toBe(true);
      const all = { ...own, reach: { ...own.reach, mode: "all" as const } };
      expect(await inTerritory(all, "demandLead", "d-1")).toBe(true);
      expect(await inTerritory({ scopes: [] }, "workItem", "w-1")).toBe(true);
      expect(h.count).not.toHaveBeenCalled();
    });

    it("checks a work item by reach alone for someone with a territory: the queue has no place", async () => {
      rows(1, 1);
      expect(await inTerritory({ ...own, scopes: h.scopes }, "workItem", "w-1")).toBe(true);
      expect(scopedWhere()).toEqual({ AND: [{ id: "w-1" }, { assigneeId: { in: ["me"] } }] });
    });
  });

  it("keeps delete and restore off a tutor outside the territory, and narrows the bin", async () => {
    rows(1, 0);
    const input = { tutorId: "t-mumbai", reason: "Closing the profile on request." };
    await expect(softDeleteTutor(input)).rejects.toThrow('No tutor found for "t-mumbai".');
    await expect(restoreTutor(input)).rejects.toThrow('No tutor found for "t-mumbai".');
    expect(h.findFirst).not.toHaveBeenCalled();

    await listRecoverable();
    expect(JSON.stringify(h.findMany.mock.calls[0]![0].where)).toContain("citySlug");
  });

  it.each([
    "accounts/[id]",
    "demo-bookings/[id]",
    "leads/[id]",
    "student-signups/[id]",
    "teacher-reviews/[id]",
    "tutor-applications/[id]",
    "tutor-applications/[id]/login",
    "tutor-reach/[id]",
    "tutors/[id]",
    "tutors/[id]/login",
    "tutors/[id]/primary-location",
    "tutors/[id]/reviews",
    "tutors/[id]/reviews/[reviewId]",
  ])("every handler of %s checks the territory", (route) => {
    const source = readFileSync(path.join(process.cwd(), "src/app/admin/api", route, "route.ts"), "utf8");
    const handlers = source.split(/^export async function /m).slice(1);
    expect(handlers.length).toBeGreaterThan(0);
    for (const handler of handlers) expect(handler).toContain("await refuseOutOfScope(ctx, ");
  });
});

describe("record territory on server actions", () => {
  it("refuses a lead, a booking, a tutor cell and a reveal outside the territory", async () => {
    rows(1, 0);
    const form = (values: Record<string, string>) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(values)) data.set(key, value);
      return data;
    };
    expect(await claimLeadAction(form({ id: "d-1" }))).toEqual({ ok: false, error: "That lead no longer exists." });
    expect(await cancelDemoAction(form({ id: "b-1" }))).toEqual({ ok: false, error: "That demo no longer exists." });
    await expect(editInline({ key: "tutor.status", id: "t-1", value: "paused" })).rejects.toThrow(
      "That record no longer exists.",
    );
    await expect(pauseAccount({ tutorId: "t-1" })).rejects.toThrow('No tutor found for "t-1".');
    expect(await revealFieldAction(form({ subjectType: "lead", subjectId: "cl-1", field: "phone", reason: "calling back" }))).toEqual({
      ok: false,
      error: "That record no longer exists.",
    });
    expect(h.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    "_lib/lead-actions.ts",
    "_lib/demo-actions.ts",
    "_lib/work-actions.ts",
    "_lib/review-actions.ts",
    "_lib/impersonation.ts",
    "subscriptions/actions.ts",
    "students/[id]/actions.ts",
    "accounts/actions.ts",
    "api/accounts/link/route.ts",
    "api/demos/route.ts",
    "api/tutor-reach/route.ts",
    "api/teacher-reviews/route.ts",
  ])("%s asks about the territory", (file) => {
    expect(readFileSync(path.join(process.cwd(), "src/app/admin", file), "utf8")).toMatch(
      /await (inTerritory|refuseOutOfScope)\(ctx, /,
    );
  });
});
