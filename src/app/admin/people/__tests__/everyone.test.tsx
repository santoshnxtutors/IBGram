import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ findMany: vi.fn(), contact: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { user: { findMany: h.findMany } } }));
vi.mock("@/app/admin/_lib/access", () => ({ canSeeContactDetails: h.contact }));

const { findEveryone } = await import("../everyone");

const asha = {
  id: "u-1",
  email: "asha.rao@example.com",
  firstName: "Asha",
  lastName: "Rao",
  accountType: "student",
  studentProfile: { id: "sp-1" },
  tutorProfile: null,
  familyMemberships: [{ familyId: "fam-1" }],
};

beforeEach(() => {
  h.findMany.mockReset().mockResolvedValue([asha]);
  h.contact.mockReset().mockResolvedValue(false);
});

describe("the everyone search on People & access", () => {
  it("links to the records, masks the address and does not match on it for a masked viewer", async () => {
    const [hit] = await findEveryone({ scopes: [] }, "asha");
    expect(hit!.records).toEqual([
      { label: "Student", href: "/admin/students/u-1" },
      { label: "Parent", href: "/admin/families?family=fam-1" },
    ]);
    expect(JSON.stringify(hit)).not.toContain("asha.rao@");
    expect(JSON.stringify(h.findMany.mock.calls[0]![0].where)).not.toContain("email");
  });

  it("keeps a territory-scoped viewer inside it, with no parents", async () => {
    const [hit] = await findEveryone({ scopes: [{ kind: "city", refId: "gurgaon" }] }, "asha");
    const where = JSON.stringify(h.findMany.mock.calls[0]![0].where);
    expect(where).toContain("gurgaon");
    expect(where).not.toContain("familyMemberships");
    expect(hit!.records.map((record) => record.label)).toEqual(["Student"]);
  });

  it("asks nothing for a one-letter query", async () => {
    await expect(findEveryone({ scopes: [] }, "a")).resolves.toEqual([]);
    expect(h.findMany).not.toHaveBeenCalled();
  });
});
