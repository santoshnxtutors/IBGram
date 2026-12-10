import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The rail's action counts (gap 20): one indexed count per item the viewer can
 * open, the same predicate as the page, and a failing count costs its badge,
 * never the page.
 */

const db = vi.hoisted(() => ({
  calls: [] as Array<{ model: string; where: unknown }>,
  results: new Map<string, number | Error>(),
}));

function model(name: string) {
  return {
    count: async ({ where }: { where: unknown }) => {
      db.calls.push({ model: name, where });
      const result = db.results.get(name) ?? 0;
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

vi.mock("@/lib/db", () => ({
  prisma: {
    workItem: model("workItem"),
    contactLead: model("contactLead"),
    refund: model("refund"),
    payout: model("payout"),
  },
}));

const { railCounts } = await import("../rail-counts");
type Ctx = Parameters<typeof railCounts>[0];

function ctx(capabilities: string[], overrides: Partial<Ctx> = {}): Ctx {
  return {
    staffId: "staff-1",
    userId: "user-1",
    username: "asha",
    email: null,
    level: "operator",
    capabilities: new Set(capabilities),
    scopes: [],
    impersonating: null,
    ip: null,
    userAgent: null,
    ...overrides,
  } as Ctx;
}

beforeEach(() => {
  db.calls = [];
  db.results = new Map();
});

describe("railCounts", () => {
  it("counts only what the viewer can open", async () => {
    db.results.set("contactLead", 4);
    const counts = await railCounts(ctx(["leads.view"]));

    expect(counts).toEqual({ "/admin/leads": { count: 4, label: "new" } });
    expect(db.calls.map((call) => call.model)).toEqual(["contactLead"]);
    expect(db.calls[0].where).toEqual({ status: "new" });
  });

  it("uses each page's own predicate", async () => {
    db.results.set("workItem", 2);
    db.results.set("refund", 1);
    db.results.set("payout", 3);
    const counts = await railCounts(ctx(["leads.manage", "people.edit", "money.approve"]));

    expect(counts["/admin/approvals"]).toEqual({ count: 4, label: "to decide" });
    expect(db.calls).toEqual(
      expect.arrayContaining([
        { model: "workItem", where: { assigneeId: "staff-1", status: "open" } },
        { model: "workItem", where: { needsHelp: true, status: "open" } },
        { model: "refund", where: { status: "requested" } },
        { model: "payout", where: { status: "draft" } },
      ]),
    );
  });

  it("counts only the raised hands the viewer's reach covers", async () => {
    db.results.set("workItem", 2);
    await railCounts(ctx(["people.edit"], { reach: { mode: "team", staffIds: ["staff-1", "staff-2"], teamIds: [] } }));

    expect(db.calls).toEqual([
      {
        model: "workItem",
        where: { AND: [{ needsHelp: true, status: "open" }, { assigneeId: { in: ["staff-1", "staff-2"] } }] },
      },
    ]);
  });

  it("leaves nothing-waiting items without a badge", async () => {
    expect(await railCounts(ctx(["leads.view", "people.edit"]))).toEqual({});
  });

  it("does not count work for the cutover owner, who has no staff row", async () => {
    db.results.set("workItem", 9);
    const counts = await railCounts(ctx(["leads.manage", "people.edit"], { staffId: "env:owner" }));

    expect(counts["/admin/work"]).toBeUndefined();
    expect(counts["/admin/problems"]).toEqual({ count: 9, label: "waiting" });
  });

  it("drops a failing count's badge and keeps the rest", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    db.results.set("contactLead", 5);
    db.results.set("workItem", new Error("connection reset"));

    const counts = await railCounts(ctx(["leads.view", "people.edit"]));

    expect(counts).toEqual({ "/admin/leads": { count: 5, label: "new" } });
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("stays quiet about a table an environment has not migrated yet", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    db.results.set("refund", Object.assign(new Error("The table `Refund` does not exist"), { code: "P2021" }));

    expect(await railCounts(ctx(["money.approve"]))).toEqual({});
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
