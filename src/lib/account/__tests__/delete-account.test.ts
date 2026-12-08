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

  it("writes the console's attributed row inside the deletion's transaction, in place of the built-in one", async () => {
    db.user.findUnique.mockResolvedValue({ accountType: "student", avatarUrl: null, roles: [], staffMember: null });
    const writeAudit = vi.fn(async () => undefined);

    expect(await deleteUserAccount("u-student", { deletedBy: "admin" }, { writeAudit })).toEqual({ ok: true });

    expect(writeAudit).toHaveBeenCalledWith(tx, { accountType: "student", hadTutorProfile: false });
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: "u-student" } });
  });

  // Item 26: a tutor's delete is the 30-day recoverable one on its record, never this.
  it("refuses an account that owns a tutor profile, and deletes nothing", async () => {
    db.user.findUnique.mockResolvedValue({ accountType: "tutor", avatarUrl: null, roles: [{ role: { name: "viewer" } }], staffMember: null });
    db.tutor.findUnique.mockResolvedValue({ id: "t-1", slug: "priya-sharma", avatarUrl: null });

    const result = await deleteUserAccount("u-tutor", { deletedBy: "admin" });

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(tx.tutor.delete).not.toHaveBeenCalled();
    expect(tx.user.delete).not.toHaveBeenCalled();
  });

  it("deletes nothing when the attributed audit row cannot be written", async () => {
    db.user.findUnique.mockResolvedValue({ accountType: "student", avatarUrl: null, roles: [], staffMember: null });
    const writeAudit = vi.fn(async () => {
      throw new Error("audit insert failed");
    });

    await expect(deleteUserAccount("u-student", { deletedBy: "admin" }, { writeAudit })).rejects.toThrow("audit insert failed");
    expect(tx.user.delete).not.toHaveBeenCalled();
  });
});
