import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The parent portal reads a child only through the family grant, and each
 * section only with its scope: a section the grant lacks is null ("not shared
 * with you"), never an empty list read on the child's behalf.
 */

const h = vi.hoisted(() => ({
  loadChildren: vi.fn(),
  loadStudentMoney: vi.fn(),
  loadStudentClasses: vi.fn(),
  threadFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: { thread: { findMany: h.threadFindMany } } }));
vi.mock("@/lib/student/classes-loader", () => ({ loadStudentClasses: h.loadStudentClasses }));
vi.mock("@/lib/student/payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/student/payments")>()),
  loadChildren: h.loadChildren,
  loadStudentMoney: h.loadStudentMoney,
}));

const { loadParentPortal, splitClasses } = await import("../portal");

const NOW = Date.UTC(2026, 11, 8, 10);
const cls = (id: string, offsetH: number, extra: Record<string, unknown> = {}) =>
  ({ id, subject: "Maths", scheduledAt: new Date(NOW + offsetH * 3_600_000), status: "scheduled", topicsCovered: null, homework: null, ...extra }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  h.loadStudentClasses.mockResolvedValue({ migrated: true, now: NOW, classes: [], attendance: [] });
  h.loadStudentMoney.mockResolvedValue({ migrated: true, packages: [], invoices: [], payments: [], sessionsLeft: 0, outstanding: 0 });
  h.threadFindMany.mockResolvedValue([]);
});

describe("loadParentPortal", () => {
  it("says so when no child is linked", async () => {
    h.loadChildren.mockResolvedValue([]);
    expect(await loadParentPortal("parent", undefined)).toEqual({ state: "no-children" });
  });

  it("refuses a child who is not this parent's, and reads nothing", async () => {
    h.loadChildren.mockResolvedValue([{ studentId: "kid", name: "Asha", email: "", allowed: ["classes", "attendance", "money"] }]);
    const portal = await loadParentPortal("parent", "someone-else");
    expect(portal.state).toBe("refused");
    expect(h.loadStudentClasses).not.toHaveBeenCalled();
    expect(h.loadStudentMoney).not.toHaveBeenCalled();
  });

  it("reads only the sections the grant carries", async () => {
    h.loadChildren.mockResolvedValue([{ studentId: "kid", name: "Asha", email: "", allowed: ["classes", "attendance", "money"] }]);
    const portal = await loadParentPortal("parent", undefined);
    expect(portal.state).toBe("ready");
    if (portal.state !== "ready") return;
    expect(h.loadStudentClasses).toHaveBeenCalledWith("kid");
    expect(h.loadStudentMoney).toHaveBeenCalledWith("kid");
    // No "chat" scope: messages are not read at all.
    expect(portal.threads).toBeNull();
    expect(h.threadFindMany).not.toHaveBeenCalled();
  });
});

describe("splitClasses", () => {
  it("puts live future classes first-soonest, and past classes with a shared note newest-first", () => {
    const { upcoming, notes } = splitClasses(
      [
        cls("later", 48),
        cls("soon", 2),
        cls("gone", 5, { status: "cancelled" }),
        cls("old-note", -48, { topicsCovered: "Vectors" }),
        cls("new-note", -2, { homework: "Ex 4" }),
        cls("no-note", -3),
      ],
      NOW,
    );
    expect(upcoming.map((row: { id: string }) => row.id)).toEqual(["soon", "later"]);
    expect(notes.map((row: { id: string }) => row.id)).toEqual(["new-note", "old-note"]);
  });
});
