/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Any tutor account (sign-up is open) could POST here after saving a draft and
 * purge the site's ~9,100 cached pages, on demand and in a loop. Only a profile
 * the public can see has pages to refresh.
 */

const h = vi.hoisted(() => ({ tutor: null as Record<string, unknown> | null, revalidateTutorSelfEdit: vi.fn() }));

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => ({ id: "user-t", accountType: "tutor" }) }));
vi.mock("@/lib/db", () => {
  const prisma = { tutor: { findUnique: async () => h.tutor } };
  return { prisma, default: prisma };
});
vi.mock("@/lib/cache/revalidation", () => ({
  revalidateTutorSelfEdit: h.revalidateTutorSelfEdit,
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const { POST } = await import("../route");

const published = { id: "t-1", slug: "priya", status: "active", approved: true, deletedAt: null };

beforeEach(() => {
  h.revalidateTutorSelfEdit.mockReset();
});

describe("POST /api/tutor/refresh/", () => {
  it.each([
    ["a draft from a fresh sign-up", { ...published, status: "draft", approved: false }],
    ["a profile waiting for approval", { ...published, approved: false }],
    ["a hidden profile", { ...published, status: "paused" }],
    ["a deleted profile", { ...published, deletedAt: new Date() }],
  ])("refreshes nothing for %s", async (_label, tutor) => {
    h.tutor = tutor;
    expect((await POST()).status).toBe(200);
    expect(h.revalidateTutorSelfEdit).not.toHaveBeenCalled();
  });

  it("refreshes a published profile's pages", async () => {
    h.tutor = published;
    expect((await POST()).status).toBe(200);
    expect(h.revalidateTutorSelfEdit).toHaveBeenCalledWith("user-t", expect.objectContaining({ id: "t-1", slug: "priya" }));
  });
});
