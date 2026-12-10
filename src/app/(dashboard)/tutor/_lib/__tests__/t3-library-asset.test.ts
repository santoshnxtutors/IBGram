import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A library file must be the tutor's own.
 *
 * The form asked the tutor to paste an asset id, and the action stored whatever
 * came: any file on the platform — another tutor's worksheet, an applicant's
 * upload — could be put in front of a student under this tutor's name.
 */

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  owned: null as { id: string } | null,
  assetWhere: null as unknown,
  creates: [] as unknown[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    asset: {
      findFirst: vi.fn(async ({ where }: { where: unknown }) => {
        h.assetWhere = where;
        return h.owned;
      }),
    },
    tutorResource: {
      create: vi.fn(async ({ data }: { data: unknown }) => {
        h.creates.push(data);
        return { id: "r-1" };
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  },
}));
vi.mock("../t3-data", () => ({
  MIGRATION_PENDING: "pending",
  isNotMigrated: () => false,
  tutorScope: async () => ({ tutorId: "t-1", userId: "u-1", displayName: "V", timezone: "Asia/Kolkata", currency: "INR", hourlyRate: null }),
}));
vi.mock("../subscription-data", () => ({
  countResources: async () => 0,
  countTemplates: async () => 0,
  loadEntitlement: async () => null,
}));
vi.mock("@/lib/tutor/subscription", () => ({ withinLimit: () => ({ allowed: true }) }));

const { saveResourceAction } = await import("../t3-library-actions");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};

beforeEach(() => {
  h.owned = null;
  h.assetWhere = null;
  h.creates = [];
});

describe("saveResourceAction, a file", () => {
  it("refuses an asset id the tutor did not upload, and stores nothing", async () => {
    const result = await saveResourceAction(form({ kind: "file", title: "Worksheet", assetId: "someone-elses" }));

    expect(result).toEqual({ ok: false, error: expect.stringContaining("not one of yours") });
    expect(h.creates).toEqual([]);
    // Owned means uploaded by this login, or attached to this tutor by staff.
    expect(h.assetWhere).toEqual({
      id: "someone-elses",
      OR: [{ createdById: "u-1" }, { tutorAssets: { some: { tutorId: "t-1" } } }],
    });
  });

  it("files the tutor's own upload", async () => {
    h.owned = { id: "a-1" };

    const result = await saveResourceAction(form({ kind: "file", title: "Worksheet", assetId: "a-1" }));

    expect(result.ok).toBe(true);
    expect(h.creates).toEqual([expect.objectContaining({ assetId: "a-1", tutorId: "t-1" })]);
  });
});
