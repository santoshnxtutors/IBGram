import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({ notification: { findMany: vi.fn(), createMany: vi.fn() } }));
vi.mock("@/lib/db", () => ({ prisma: db }));

const { notifyUsers } = await import("../user");

const draft = {
  kind: "document.verified",
  title: "Document approved",
  body: null,
  href: "/tutor/verification",
  priority: "normal" as const,
  subjectType: "TutorVerification",
  subjectId: "v1",
};

describe("notifyUsers", () => {
  beforeEach(() => {
    db.notification.findMany.mockReset().mockResolvedValue([]);
    db.notification.createMany.mockReset().mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
  });

  it("writes one row per user, keyed on userId not staffId", async () => {
    const result = await notifyUsers(draft, ["u1", "u1", null]);
    expect(result).toEqual({ created: 1, duplicates: 0, error: null });
    const { data } = db.notification.createMany.mock.calls[0]![0];
    expect(data).toEqual([expect.objectContaining({ userId: "u1", kind: "document.verified" })]);
    expect(data[0]).not.toHaveProperty("staffId");
  });

  it("skips a user who already has this notice", async () => {
    db.notification.findMany.mockResolvedValue([{ userId: "u1" }]);
    expect(await notifyUsers(draft, ["u1"])).toEqual({ created: 0, duplicates: 1, error: null });
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    db.notification.findMany.mockRejectedValue(new Error("down"));
    expect(await notifyUsers(draft, ["u1"])).toEqual({ created: 0, duplicates: 0, error: "down" });
  });
});
