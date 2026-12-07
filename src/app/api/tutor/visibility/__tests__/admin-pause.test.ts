/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The admin "Pause profile" and the tutor's own Visibility toggle write the
 * same `Tutor.status`. A paused tutor could flip it back to "active" at once.
 */

const h = vi.hoisted(() => ({
  lastAction: null as string | null,
  status: "paused",
  update: vi.fn(),
  revalidateTutorSelfEdit: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => ({ id: "user-t", accountType: "tutor" }) }));
vi.mock("@/lib/db", () => {
  const prisma = {
    tutor: {
      findFirst: async () => ({ id: "t-1", slug: "priya", status: h.status, approved: true }),
      update: h.update,
    },
    auditLog: { findFirst: async () => (h.lastAction ? { action: h.lastAction } : null) },
  };
  return { prisma, default: prisma };
});
vi.mock("@/lib/cache/revalidation", () => ({
  revalidateTutorSelfEdit: h.revalidateTutorSelfEdit,
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));

const { POST } = await import("../route");

const setHidden = (hidden: boolean) =>
  POST(new Request("http://localhost/api/tutor/visibility/", { method: "POST", body: JSON.stringify({ hidden }) }));
const unhide = () => setHidden(false);

beforeEach(() => {
  h.status = "paused";
  h.update.mockReset().mockResolvedValue({});
  h.revalidateTutorSelfEdit.mockReset();
});

describe("POST /api/tutor/visibility/ {hidden:false}", () => {
  it("refuses to undo a pause the team made", async () => {
    h.lastAction = "tutor.pause";

    const response = await unhide();

    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("paused by the IB Gram team");
    expect(h.update).not.toHaveBeenCalled();
  });

  it("still lets a tutor unhide a profile they hid themselves", async () => {
    h.lastAction = "tutor.resume";

    expect((await unhide()).status).toBe(200);
    expect(h.update).toHaveBeenCalledWith({ where: { id: "t-1" }, data: { status: "active" } });
    expect(h.revalidateTutorSelfEdit).toHaveBeenCalledWith("user-t", expect.objectContaining({ id: "t-1", slug: "priya" }));
  });
});

describe("refreshing the public pages", () => {
  it("happens only when what the public sees flips", async () => {
    // Hiding a profile that is already hidden changes nothing anyone can see.
    expect((await setHidden(true)).status).toBe(200);
    expect(h.revalidateTutorSelfEdit).not.toHaveBeenCalled();

    h.status = "active";
    expect((await setHidden(true)).status).toBe(200);
    expect(h.revalidateTutorSelfEdit).toHaveBeenCalledTimes(1);
  });
});
