import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The number behind an open call, resolved to a record the reveal allow-list
 * accepts — the wrong pairing would render a reveal the server always refuses.
 */

const db = vi.hoisted(() => ({
  lead: { findMany: vi.fn() },
  contactLead: { findMany: vi.fn() },
  tutor: { findMany: vi.fn() },
  jobApplication: { findMany: vi.fn() },
  demoRequest: { findMany: vi.fn() },
  workComment: { findMany: vi.fn() },
}));
const h = vi.hoisted(() => ({ tableReady: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: h.tableReady }));

const { dialable, loadCallTargets, loadComments } = await import("../row-extras");

/** Sees every record: reach "all", no territory. */
const ALL = { staffId: "me", scopes: [], reach: { mode: "all" as const, staffIds: [], teamIds: [] } };

function call(overrides: Record<string, unknown> = {}) {
  return { id: "w-1", type: "call", status: "open", leadId: null, subjectType: null, subjectId: null, ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const table of Object.values(db)) table.findMany.mockResolvedValue([]);
  h.tableReady.mockResolvedValue(true);
});

describe("loadCallTargets", () => {
  it("reaches a demo request's student through their profile, the record the reveal reads", async () => {
    db.lead.findMany.mockResolvedValue([{ id: "lead-1", sourceType: "DemoRequest", sourceId: "req-1" }]);
    db.demoRequest.findMany.mockResolvedValue([
      { id: "req-1", student: { studentProfile: { id: "sp-1", phone: " +91 99999 00000 " } } },
    ]);

    const targets = await loadCallTargets([call({ leadId: "lead-1" })], ALL);
    expect(targets.get("w-1")).toEqual({ subjectType: "student", subjectId: "sp-1", phone: "+91 99999 00000" });
  });

  it("rings a tutor named directly as the subject", async () => {
    db.tutor.findMany.mockResolvedValue([{ id: "t-1", phone: "9876543210" }]);
    const targets = await loadCallTargets([call({ subjectType: "Tutor", subjectId: "t-1" })], ALL);
    expect(targets.get("w-1")).toMatchObject({ subjectType: "tutor", subjectId: "t-1" });
  });

  it("offers nothing for a person with no number, a closed call, or work that is not a call", async () => {
    db.lead.findMany.mockResolvedValue([{ id: "lead-1", sourceType: "ContactLead", sourceId: "cl-1" }]);
    db.contactLead.findMany.mockResolvedValue([{ id: "cl-1", phone: null }]);

    const targets = await loadCallTargets(
      [
        call({ leadId: "lead-1" }),
        call({ id: "w-2", status: "done", leadId: "lead-1" }),
        call({ id: "w-3", type: "document", leadId: "lead-1" }),
      ],
      ALL,
    );
    expect(targets.size).toBe(0);
    // Only the open call was looked up at all.
    expect(db.lead.findMany.mock.calls[0]![0].where).toEqual({ id: { in: ["lead-1"] } });
  });

  it("reads leads only inside the viewer's reach, so a lead they cannot see gives no number", async () => {
    const own = { staffId: "me", scopes: [], reach: { mode: "own" as const, staffIds: ["me"], teamIds: [] } };
    await loadCallTargets([call({ leadId: "lead-1" })], own);
    expect(db.lead.findMany.mock.calls[0]![0].where).toEqual({
      AND: [{ id: { in: ["lead-1"] } }, { ownerId: { in: ["me"] } }],
    });
  });

  it("asks the database nothing when there are no calls", async () => {
    await loadCallTargets([call({ type: "followup" })], ALL);
    expect(db.lead.findMany).not.toHaveBeenCalled();
  });
});

describe("loadComments", () => {
  it("is null before the migration, so the page offers no control that always fails", async () => {
    h.tableReady.mockResolvedValue(false);
    await expect(loadComments(["w-1"])).resolves.toBeNull();
    expect(db.workComment.findMany).not.toHaveBeenCalled();
  });

  it("groups the newest comments per item, oldest first within each", async () => {
    db.workComment.findMany.mockResolvedValue([
      { id: "c-2", workItemId: "w-1", createdAt: new Date("2026-12-08T10:00:00Z") },
      { id: "c-1", workItemId: "w-1", createdAt: new Date("2026-12-08T09:00:00Z") },
    ]);
    const byItem = await loadComments(["w-1"]);
    expect(byItem?.get("w-1")?.map((c) => c.id)).toEqual(["c-1", "c-2"]);
    expect(db.workComment.findMany.mock.calls[0]![0]).toMatchObject({ orderBy: { createdAt: "desc" }, take: 200 });
  });
});

describe("dialable", () => {
  it("keeps the digits and a leading plus", () => {
    expect(dialable(" +91 (98765) 43-210 ")).toBe("+919876543210");
    expect(dialable("098765 43210")).toBe("09876543210");
  });
});
