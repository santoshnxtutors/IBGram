import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * `nextLeadId(scope)` — the queue half of work-order mode.
 *
 * The desk hands this the compiled filter it is showing, so "next" means next
 * in THIS queue. Two ways to get that wrong, both invisible until somebody is
 * working a real queue:
 *
 *   1. **Merging instead of AND-ing.** A view that filters on `ownerId` or
 *      `closedAt` would overwrite the clause that keeps "next" to open,
 *      unanswered work — a next item that is already closed.
 *   2. **Wrapping when there is nothing to wrap.** The unfiltered desk must
 *      produce exactly the query it produced before, which is what the
 *      existing `lead-actions` tests assert on; a stray `AND` means the same
 *      rows and a different shape.
 *
 * Lives beside the demand desk's tests because the scope argument exists for
 * the desk; `_lib/__tests__/lead-actions.test.ts` still owns the unscoped
 * ordering rules, and this file deliberately does not restate them.
 */

const db = vi.hoisted(() => ({
  lead: { findFirst: vi.fn() },
}));

const h = vi.hoisted(() => ({ requireCapability: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: vi.fn(),
  AuditRequiredError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: h.requireCapability,
  AccessDeniedError: class extends Error {},
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

const { nextLeadId } = await import("@/app/admin/_lib/lead-actions");

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "me", scopes: [] });
  db.lead.findFirst.mockResolvedValue(null);
});

describe("nextLeadId within a queue", () => {
  it("leaves the unfiltered query exactly as it was", async () => {
    await nextLeadId();
    expect(db.lead.findFirst.mock.calls[0]![0].where).toEqual({
      ownerId: "me",
      closedAt: null,
      firstResponseAt: null,
    });
    expect(db.lead.findFirst.mock.calls[1]![0].where).toEqual({ ownerId: null, closedAt: null });
  });

  it("treats the empty filter the desk compiles as no scope at all", async () => {
    // `toPrismaWhere([])` returns `{}`. Wrapping that would be a different
    // query shape for the same rows, and the desk passes it on every
    // unfiltered page load.
    await nextLeadId({});
    expect(db.lead.findFirst.mock.calls[0]![0].where).toEqual({
      ownerId: "me",
      closedAt: null,
      firstResponseAt: null,
    });
  });

  it("ANDs the queue's filter onto both passes", async () => {
    await nextLeadId({ AND: [{ city: "Gurgaon" }] });

    expect(db.lead.findFirst.mock.calls[0]![0].where).toEqual({
      AND: [{ AND: [{ city: "Gurgaon" }] }, { ownerId: "me", closedAt: null, firstResponseAt: null }],
    });
    expect(db.lead.findFirst.mock.calls[1]![0].where).toEqual({
      AND: [{ AND: [{ city: "Gurgaon" }] }, { ownerId: null, closedAt: null }],
    });
  });

  it("never lets the queue's filter overwrite the open-and-unanswered clause", async () => {
    // A view CAN filter on the same columns. Spreading would drop
    // `closedAt: null` and offer a closed lead as the next thing to do.
    await nextLeadId({ AND: [{ closedAt: { not: null } }] });

    const where = db.lead.findFirst.mock.calls[0]![0].where as { AND: Array<Record<string, unknown>> };
    expect(where.AND[1]).toEqual({ ownerId: "me", closedAt: null, firstResponseAt: null });
  });

  it("still prefers your own work inside the queue before taking something unowned", async () => {
    db.lead.findFirst.mockResolvedValueOnce({ id: "mine-in-queue" });
    await expect(nextLeadId({ AND: [{ city: "Gurgaon" }] })).resolves.toBe("mine-in-queue");
    expect(db.lead.findFirst).toHaveBeenCalledTimes(1);
  });

  it("returns null when the queue is empty, rather than escaping to another one", async () => {
    await expect(nextLeadId({ AND: [{ city: "Gurgaon" }] })).resolves.toBeNull();
    // Both passes stayed inside the scope; neither fell back to the whole desk.
    for (const call of db.lead.findFirst.mock.calls) {
      expect(JSON.stringify(call[0].where)).toContain("Gurgaon");
    }
  });
});

/**
 * Reach is applied by `nextLeadId` itself. It is a server action, so the
 * `scope` it receives can come from a browser and is never trusted to carry it.
 */
describe("nextLeadId within the viewer's reach", () => {
  it("keeps an 'own' viewer to their own leads, whatever filter arrives", async () => {
    h.requireCapability.mockResolvedValue({
      staffId: "me",
      scopes: [],
      reach: { mode: "own", staffIds: ["me"], teamIds: [] },
    });
    await nextLeadId({});
    const own = { ownerId: { in: ["me"] } };
    expect(db.lead.findFirst.mock.calls[0]![0].where).toEqual({
      AND: [own, { ownerId: "me", closedAt: null, firstResponseAt: null }],
    });
    // Unassigned leads are outside an own reach, so this pass cannot match one.
    expect(db.lead.findFirst.mock.calls[1]![0].where).toEqual({ AND: [own, { ownerId: null, closedAt: null }] });
  });

  it("offers a 'team' viewer the unassigned leads routed to their teams, inside the queue", async () => {
    h.requireCapability.mockResolvedValue({
      staffId: "me",
      scopes: [],
      reach: { mode: "team", staffIds: ["me", "mate"], teamIds: ["t-1"] },
    });
    await nextLeadId({ AND: [{ city: "Gurgaon" }] });
    expect(db.lead.findFirst.mock.calls[1]![0].where).toEqual({
      AND: [
        {
          AND: [
            { AND: [{ city: "Gurgaon" }] },
            { OR: [{ ownerId: { in: ["me", "mate"] } }, { teamId: { in: ["t-1"] } }] },
          ],
        },
        { ownerId: null, closedAt: null },
      ],
    });
  });
});
