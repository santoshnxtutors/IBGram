import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The people panel (`?inspect=` on /admin/people) shows a person the way their
 * record does: the level by name, their role and record reach, blocks apart
 * from extras, and finance grants only to someone who may see money.
 */

const h = vi.hoisted(() => ({ held: new Set<string>(), staffFindUnique: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: { staffMember: { findUnique: h.staffFindUnique } } }));
vi.mock("../access", () => ({
  can: vi.fn(async (capability: string) => h.held.has(capability)),
  getStaffContext: vi.fn(async () => ({ staffId: "staff-1", scopes: [] })),
  isMissingTableError: () => false,
}));

const { loadInspectorRecord } = await import("../inspector");

const ROW = {
  id: "staff-2",
  level: "lead",
  jobTitle: "Head of support",
  status: "active",
  dataReach: "team",
  role: null,
  onDutyUntil: null,
  queuePaused: false,
  lastSeenAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  offboardedAt: null,
  user: { id: "u-2", username: "meera", email: "meera@ibgram.com" },
  reportsTo: null,
  grants: [
    { id: "g1", capability: "leads.manage", effect: "allow", reason: "Covering admissions", expiresAt: null },
    { id: "g2", capability: "convos.send", effect: "deny", reason: "Complaint under review", expiresAt: null },
    { id: "g3", capability: "money.view", effect: "allow", reason: "Month-end close", expiresAt: null },
  ],
  scopes: [],
  memberships: [],
};

async function inspect() {
  const record = await loadInspectorRecord({ surface: "people", id: "staff-2" });
  if (!record) throw new Error("no record");
  return {
    record,
    field: (label: string) => record.fields.find((f) => f.label === label)?.value,
    titles: (prefix: string) => record.related.find((g) => g.label.startsWith(prefix))?.items.map((i) => i.title),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.held = new Set(["people.view"]);
  h.staffFindUnique.mockResolvedValue(ROW);
});

describe("the people inspector", () => {
  it("names the level, role and reach, and lists a block as a block, never as an extra", async () => {
    const { record, field, titles } = await inspect();

    expect(record.subtitle).toBe("L1 · Senior Admin · Head of support");
    expect(field("Level")).toBe("L1 · Senior Admin");
    expect(field("Role")).toBe("Built-in standard for L1");
    expect(field("Record reach")).toBe("Their team's records");
    expect(titles("Extra permissions")).toEqual(["Work leads"]);
    expect(titles("Blocks")).toEqual(["Send messages"]);
  });

  it("leaves finance grants out for someone who may not see money, and shows them to someone who may", async () => {
    const without = JSON.stringify((await inspect()).record);
    expect(without).not.toContain("See money");
    expect(without).not.toContain("Month-end close");

    h.held = new Set(["people.view", "money.view"]);
    h.staffFindUnique.mockResolvedValue({ ...ROW, role: { name: "Senior Admin" } });
    const { field, titles } = await inspect();
    expect(titles("Extra permissions")).toEqual(["Work leads", "See money"]);
    expect(field("Role")).toBe("Senior Admin");
  });
});
