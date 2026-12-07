// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Which accounts DELETE /admin/api/accounts/[id] may destroy.
 *
 * The staff test was "holds a role other than viewer". People → Add creates a
 * User and a StaffMember and no role at all, so a lead, a peer or an owner
 * added that way passed it, and any access.manage holder could hard-delete
 * them, cascading their staff record, grants and scopes away for good.
 */

const tx = {
  auditLog: { create: vi.fn() },
  tutor: { delete: vi.fn() },
  thread: { deleteMany: vi.fn() },
  user: { delete: vi.fn() },
};
const db = {
  user: { findUnique: vi.fn() },
  tutor: { findUnique: vi.fn() },
  $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
};

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/cache/affected-paths", () => ({ getAffectedPathsForTutor: vi.fn() }));
vi.mock("@/lib/cache/revalidation", () => ({ applyRevalidationTargets: vi.fn() }));

const { deleteUserAccount } = await import("../delete-account");

beforeEach(() => {
  vi.clearAllMocks();
  db.tutor.findUnique.mockResolvedValue(null);
});

describe("deleteUserAccount", () => {
  it("refuses a staff member who holds no role, and deletes nothing", async () => {
    db.user.findUnique.mockResolvedValue({ accountType: null, avatarUrl: null, roles: [], staffMember: { id: "staff-1" } });

    const result = await deleteUserAccount("u-lead", { deletedBy: "admin", reason: "duplicate account cleanup" });

    expect(result).toEqual({ ok: false, status: 403, error: "Staff accounts cannot be deleted here." });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(tx.user.delete).not.toHaveBeenCalled();
  });

  it("still deletes a student", async () => {
    db.user.findUnique.mockResolvedValue({
      accountType: "student",
      avatarUrl: null,
      roles: [{ role: { name: "viewer" } }],
      staffMember: null,
    });

    expect(await deleteUserAccount("u-student", { deletedBy: "self" })).toEqual({ ok: true });
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: "u-student" } });
  });
});
