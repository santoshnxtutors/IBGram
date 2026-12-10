import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The parent-or-guardian agreement: who may give it, and onto whose record.
 *
 * The audit's defect: a student ticked the box on their own Account page and
 * a `parent-for-minor` grant was written on their own account — which the
 * paid-package gate trusted and which released held packages. A parent viewing
 * a child (`?child=`) wrote it onto the PARENT's account. Now only a linked
 * parent can give it, onto the child's record, as `grantedByUserId`.
 */

const h = vi.hoisted(() => ({
  getServerUser: vi.fn(),
  revalidatePath: vi.fn(),
  loadChildren: vi.fn(),
  notifyUsers: vi.fn(),
  fulfil: vi.fn(async () => ({ state: "package" })),
}));
const db = vi.hoisted(() => {
  const tx = {
    consentRecord: { create: vi.fn(async () => ({ id: "consent_1" })) },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  return {
    tx,
    consentRecord: tx.consentRecord,
    auditLog: tx.auditLog,
    payment: { findMany: vi.fn(async () => [] as { orderId: string }[]) },
    familyMember: { findMany: vi.fn() },
    $transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  };
});

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "9.9.9.9", "user-agent": "Safari" }),
}));
vi.mock("@/lib/student/payments", () => ({ loadChildren: h.loadChildren }));
vi.mock("@/lib/booking/checkout-loader", () => ({ fulfilPackage: h.fulfil }));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: h.notifyUsers }));

const { askParentForConsent, recordParentConsent } = await import("../consent-actions");
const { MINOR_CONSENT_STATEMENT } = await import("../privacy");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({ id: "par_1", email: "parent@example.com" });
  h.loadChildren.mockResolvedValue([{ studentId: "stu_1", name: "Asha", allowed: ["classes"], email: "a@x.com" }]);
  db.payment.findMany.mockResolvedValue([]);
});

describe("recordParentConsent", () => {
  it("refuses the student agreeing on their own account, and writes nothing", async () => {
    h.getServerUser.mockResolvedValue({ id: "stu_1" });
    h.loadChildren.mockResolvedValue([]);

    await expect(recordParentConsent(form({ agreed: "yes" }))).rejects.toThrow(/linked to the student/);
    await expect(recordParentConsent(form({ agreed: "yes", child: "stu_1" }))).rejects.toThrow(/linked/);
    expect(db.consentRecord.create).not.toHaveBeenCalled();
  });

  it("refuses a child id that is not one of this parent's", async () => {
    await expect(recordParentConsent(form({ agreed: "yes", child: "stu_other" }))).rejects.toThrow(/linked/);
    expect(db.consentRecord.create).not.toHaveBeenCalled();
  });

  it("refuses a tutor account outright", async () => {
    h.getServerUser.mockResolvedValue({ id: "par_1", accountType: "tutor" });
    await expect(recordParentConsent(form({ agreed: "yes", child: "stu_1" }))).rejects.toThrow(/Sign in again/);
  });

  it("writes on the CHILD's record with the parent as grantor, audits it, then re-renders", async () => {
    await recordParentConsent(form({ agreed: "yes", child: "stu_1" }));

    expect(db.consentRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "stu_1",
          grantedByUserId: "par_1",
          kind: "parent-for-minor",
          granted: true,
          statement: MINOR_CONSENT_STATEMENT,
          ipAddress: "9.9.9.9",
        }),
      }),
    );
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: "par_1", action: "consent.parent_granted", entityId: "consent_1" }),
    });
    expect(h.revalidatePath).toHaveBeenCalledWith("/student/account");
    expect(h.revalidatePath.mock.invocationCallOrder[0]).toBeGreaterThan(
      db.consentRecord.create.mock.invocationCallOrder[0]!,
    );
  });

  it("releases the packages a consent hold kept back on the child's account", async () => {
    db.payment.findMany.mockResolvedValue([{ orderId: "order_held" }]);
    await recordParentConsent(form({ agreed: "yes", child: "stu_1" }));

    expect(db.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { studentId: "stu_1", status: "paid", packages: { none: {} } } }),
    );
    expect(h.fulfil).toHaveBeenCalledWith("order_held");
  });

  it("re-renders nothing when the write fails, so the failure stays loud", async () => {
    db.consentRecord.create.mockRejectedValueOnce(new Error("connection lost"));
    await expect(recordParentConsent(form({ agreed: "yes", child: "stu_1" }))).rejects.toThrow("connection lost");
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("askParentForConsent", () => {
  beforeEach(() => h.getServerUser.mockResolvedValue({ id: "stu_1", firstName: "Asha", lastName: "Rao" }));

  it("notifies the student's active parents and grants nothing", async () => {
    db.familyMember.findMany.mockResolvedValue([
      {
        role: "student",
        family: { members: [{ userId: "stu_1", role: "student" }, { userId: "par_1", role: "Parent" }, { userId: "x", role: "tutor" }] },
      },
    ]);
    h.notifyUsers.mockResolvedValue({ created: 1, duplicates: 0, error: null });

    const reply = await askParentForConsent(null, new FormData());

    expect(reply.ok).toBe(true);
    expect(h.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "consent.requested", href: "/student/account/?child=stu_1" }),
      ["par_1"],
    );
    expect(db.consentRecord.create).not.toHaveBeenCalled();
  });

  it("asks for an invite when no parent is linked", async () => {
    db.familyMember.findMany.mockResolvedValue([]);
    expect(await askParentForConsent(null, new FormData())).toMatchObject({ ok: false });
    expect(h.notifyUsers).not.toHaveBeenCalled();
  });
});
