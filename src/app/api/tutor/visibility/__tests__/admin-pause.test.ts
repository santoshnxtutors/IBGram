/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The admin "Pause profile" and the tutor's own Visibility toggle write the
 * same `Tutor.status`. A paused tutor could flip it back to "active" at once.
 *
 * The rule now: a tutor may lift only a pause they made themselves (their own
 * `tutor.self_hide`), and only while nothing the team did since has touched
 * the status — a console pause, an editor status change or a bulk change.
 * It used to read "the team's newest pause/resume", which a bulk pause or the
 * editor's Unpublish never wrote, so both were one click from undone.
 */

const h = vi.hoisted(() => ({
  status: "paused",
  /** When the tutor last hid themselves; null means they never did. */
  selfHide: null as Date | null,
  /** A staff status audit row after the self-hide. */
  staffSince: false,
  /** A bulk status row after the self-hide. */
  bulkSince: false,
  canPublish: true,
  staffWhere: null as unknown,
  update: vi.fn(),
  updateMany: vi.fn(),
  auditCreate: vi.fn(),
  revalidateTutorSelfEdit: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => ({ id: "user-t", accountType: "tutor" }) }));
vi.mock("@/lib/db", () => {
  const tx = {
    $queryRaw: async () => [{ status: h.status }],
    tutor: { update: h.update, updateMany: h.updateMany },
    auditLog: {
      findFirst: async ({ where }: { where: { action?: unknown } }) => {
        if (where.action === "tutor.self_hide") return h.selfHide ? { createdAt: h.selfHide } : null;
        h.staffWhere = where;
        return h.staffSince ? { id: "audit-staff" } : null;
      },
      create: h.auditCreate,
    },
    bulkOperationRow: { findFirst: async () => (h.bulkSince ? { id: "bulk-row" } : null) },
  };
  const prisma = {
    tutor: { findFirst: async () => ({ id: "t-1", slug: "priya", status: h.status, approved: true }) },
    $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  };
  return { prisma, default: prisma };
});
vi.mock("@/lib/tutor/publish-gate", () => ({
  storedProfileVerdict: async () => ({
    canPublish: h.canPublish,
    summary: h.canPublish ? "Ready." : "62% complete. You cannot publish until you add introduction.",
  }),
}));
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
  h.selfHide = null;
  h.staffSince = false;
  h.bulkSince = false;
  h.canPublish = true;
  h.staffWhere = null;
  h.update.mockReset().mockResolvedValue({});
  h.updateMany.mockReset().mockImplementation(async () => ({ count: h.status === "active" ? 1 : 0 }));
  h.auditCreate.mockReset().mockResolvedValue({});
  h.revalidateTutorSelfEdit.mockReset();
});

const refusedAsTeamPause = async (response: Response) => {
  expect(response.status).toBe(409);
  expect((await response.json()).error).toContain("paused by the IB Gram team");
  expect(h.update).not.toHaveBeenCalled();
};

describe("POST /api/tutor/visibility/ {hidden:false}", () => {
  it("refuses to undo a pause the team made", async () => {
    // Paused with no self-hide on record: the console, the editor or a bulk
    // action did it, whichever audit row it wrote.
    await refusedAsTeamPause(await unhide());
  });

  it("refuses when the team touched the status after the tutor hid", async () => {
    h.selfHide = new Date("2026-12-01T10:00:00.000Z");
    h.staffSince = true;

    await refusedAsTeamPause(await unhide());
    // The editor audited under its URL key, id or slug, and logged "tutor.update".
    expect(JSON.stringify(h.staffWhere)).toContain('"in":["t-1","priya"]');
    expect(JSON.stringify(h.staffWhere)).toContain('"array_contains":["status"]');
    // The tutors list's in-place status cell is a staff status change too.
    expect(JSON.stringify(h.staffWhere)).toContain('"inline.tutor.status"');
  });

  it("refuses when a bulk status change came after the tutor hid", async () => {
    h.selfHide = new Date("2026-12-01T10:00:00.000Z");
    h.bulkSince = true;

    await refusedAsTeamPause(await unhide());
  });

  it("refuses a draft profile: publishing is the team's", async () => {
    h.status = "draft";

    const response = await unhide();

    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("not published yet");
    expect(h.update).not.toHaveBeenCalled();
  });

  it("still lets a tutor unhide a profile they hid themselves", async () => {
    h.selfHide = new Date("2026-12-01T10:00:00.000Z");

    expect((await unhide()).status).toBe(200);
    expect(h.update).toHaveBeenCalledWith({ where: { id: "t-1" }, data: { status: "active" } });
    expect(h.auditCreate.mock.calls[0]![0].data).toMatchObject({ action: "tutor.self_show", actorId: "user-t" });
    expect(h.revalidateTutorSelfEdit).toHaveBeenCalledWith("user-t", expect.objectContaining({ id: "t-1", slug: "priya" }));
  });

  it("keeps a profile below the publish threshold off the site", async () => {
    h.selfHide = new Date("2026-12-01T10:00:00.000Z");
    h.canPublish = false;

    const response = await unhide();

    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("You cannot publish until you add introduction");
    expect(h.update).not.toHaveBeenCalled();
  });
});

describe("POST /api/tutor/visibility/ {hidden:true}", () => {
  it("records the tutor's own hide, which is what lets them lift it later", async () => {
    h.status = "active";

    expect((await setHidden(true)).status).toBe(200);
    expect(h.updateMany).toHaveBeenCalledWith({ where: { id: "t-1", status: "active" }, data: { status: "paused" } });
    expect(h.auditCreate.mock.calls[0]![0].data).toMatchObject({ action: "tutor.self_hide", entityId: "t-1" });
  });

  it("records nothing over a pause that is already there", async () => {
    // Otherwise a tutor paused by the team could stamp a fresh self-hide over
    // the team's pause and then lift it.
    expect((await setHidden(true)).status).toBe(200);
    expect(h.auditCreate).not.toHaveBeenCalled();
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
