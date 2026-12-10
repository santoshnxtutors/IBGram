// @vitest-environment node
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * S6: the student changes what a linked parent sees, or removes them. Only the
 * student of that household may, only for a parent of it, and every change is
 * audited. The parent's pages re-read `FamilyMember` per request, so the write
 * itself is the "effective on their next request".
 */

type Member = {
  id: string;
  familyId: string;
  userId: string;
  role: string;
  isPrimary: boolean;
  permissions: unknown;
  leftAt: Date | null;
};

type Invite = {
  id: string;
  studentId: string;
  to: string;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  revokedReason?: string;
};

const h = vi.hoisted(() => ({
  members: [] as Member[],
  /** `Family.primaryContactId` by family id. */
  primaryContact: new Map<string, string | null>(),
  invites: [] as Invite[],
  /** `User.email` by user id. */
  emails: new Map<string, string>(),
  getServerUser: vi.fn(),
  audit: vi.fn(),
  notify: vi.fn(),
  /** False on a database that never got `ParentInvite`, a later migration than FamilyMember. */
  inviteTable: true,
  /** Thrown by the invite-table probe when set: a failure that is not a missing table. */
  probeError: null as Error | null,
}));

const db = vi.hoisted(() => {
  const familyMember = {
    // `userId.in` is optional: the lookup may read every active member of the household.
    findMany: vi.fn(async ({ where }: { where: { familyId: string; userId?: { in: string[] } } }) =>
      h.members
        .filter(
          (m) =>
            m.familyId === where.familyId && (!where.userId || where.userId.in.includes(m.userId)) && m.leftAt === null,
        )
        .map((m) => ({ ...m })),
    ),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Member> }) => {
      Object.assign(h.members.find((m) => m.id === where.id)!, data);
    }),
    updateMany: vi.fn(
      async ({ where, data }: { where: { id: string; permissions?: { equals: unknown } }; data: Partial<Member> }) => {
        const row = h.members.find((m) => m.id === where.id && m.leftAt === null);
        if (!row) return { count: 0 };
        // A grant guard, when there is one: the grant as it was read, `AnyNull` for one never set.
        const wanted = where.permissions && (where.permissions.equals === Prisma.AnyNull ? null : where.permissions.equals);
        if (where.permissions && JSON.stringify(row.permissions ?? null) !== JSON.stringify(wanted)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    ),
  };
  const family = {
    updateMany: vi.fn(
      async ({ where, data }: { where: { id: string; primaryContactId: string }; data: { primaryContactId: null } }) => {
        if (h.primaryContact.get(where.id) !== where.primaryContactId) return { count: 0 };
        h.primaryContact.set(where.id, data.primaryContactId);
        return { count: 1 };
      },
    ),
  };
  const user = {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
      h.emails.has(where.id) ? { email: h.emails.get(where.id)! } : null,
    ),
  };
  const missingTable = () => Object.assign(new Error("The table `ParentInvite` does not exist."), { code: "P2021" });
  // Honours only the conditions the action puts in its WHERE, so dropping one shows.
  const parentInvite = {
    updateMany: vi.fn(async ({ where, data }: { where: Partial<Invite>; data: Partial<Invite> }) => {
      if (!h.inviteTable) throw missingTable();
      const hit = h.invites.filter(
        (i) =>
          (!("studentId" in where) || i.studentId === where.studentId) &&
          (!("to" in where) || i.to === where.to) &&
          (!("acceptedAt" in where) || i.acceptedAt === null) &&
          (!("revokedAt" in where) || i.revokedAt === null),
      );
      for (const invite of hit) Object.assign(invite, data);
      return { count: hit.length };
    }),
  };
  // Outside the transaction `parentInvite` is only the migration probe, a read.
  const probe = {
    findFirst: async () => {
      if (h.probeError) throw h.probeError;
      if (!h.inviteTable) throw missingTable();
      return null;
    },
  };
  // `user` and the invite writes exist only inside the transaction, so a write outside it fails.
  // `$executeRaw` is the household's advisory lock, only recorded: these specs run one transaction at a time.
  const tx = { familyMember, family, user, parentInvite, auditLog: { create: h.audit }, $executeRaw: vi.fn(async () => 1) };
  return { familyMember, parentInvite: probe, tx, $transaction: async (run: (client: typeof tx) => unknown) => run(tx) };
});

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn() }));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: h.notify }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/student/payments", () => ({
  isMissingSchema: (error: unknown) => (error as { code?: string } | null)?.code === "P2021",
}));

const { removeLinkedParent, updateParentPermissions } = await import("../actions");

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const target = { familyId: "fam_1", parentId: "par_1" };

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({ id: "stu_1", accountType: "student" });
  h.members = [
    { id: "m_stu", familyId: "fam_1", userId: "stu_1", role: "student", isPrimary: true, permissions: null, leftAt: null },
    {
      id: "m_par",
      familyId: "fam_1",
      userId: "par_1",
      role: "parent",
      isPrimary: false,
      permissions: { chat: true },
      leftAt: null,
    },
  ];
  h.primaryContact = new Map<string, string | null>([["fam_1", "stu_1"]]);
  h.invites = [];
  // Stored as typed at sign-up; the invite holds it normalised.
  h.emails = new Map([["par_1", " Dad@Example.com"]]);
  h.notify.mockResolvedValue({ created: 1, duplicates: 0, error: null });
  h.inviteTable = true;
  h.probeError = null;
});

describe("updateParentPermissions", () => {
  it("turns a parent's optional scope off, with the before and after audited", async () => {
    const reply = await updateParentPermissions(null, form(target));

    expect(reply.ok).toBe(true);
    expect(h.members[1]!.permissions).toEqual({});
    expect(h.audit).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: "stu_1",
        action: "family.parent_permissions_changed",
        entityId: "m_par",
        beforeJson: { permissions: { chat: true } },
        afterJson: { permissions: {} },
        // How each member's record in the console finds it (student-360.ts).
        metadata: { familyId: "fam_1" },
      }),
    });
  });

  it("is refused to the parent themselves and to anyone outside the household", async () => {
    h.getServerUser.mockResolvedValue({ id: "par_1", accountType: "parent" });
    expect((await updateParentPermissions(null, form({ familyId: "fam_1", parentId: "stu_1", chat: "on" }))).ok).toBe(false);

    h.getServerUser.mockResolvedValue({ id: "stu_9", accountType: "student" });
    expect((await updateParentPermissions(null, form({ ...target, chat: "on" }))).ok).toBe(false);

    expect(db.familyMember.updateMany).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("writes nothing and files no row for a setting they already have", async () => {
    expect(await updateParentPermissions(null, form({ ...target, chat: "on" }))).toEqual({
      ok: true,
      message: "That is already their setting, so nothing changed.",
    });
    expect(db.familyMember.updateMany).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  /** The household as `rows`, for the next read only: what a submit made a moment earlier read. */
  const readAsBefore = (rows: Member[]) => {
    const copy = rows.map((m) => ({ ...m }));
    db.familyMember.findMany.mockImplementationOnce(async () => copy);
  };

  it("files one change for two submits at the same moment", async () => {
    const before = h.members.map((m) => ({ ...m }));
    expect((await updateParentPermissions(null, form(target))).ok).toBe(true);

    // The second read chat as on, as the first had; the first has switched it off since.
    readAsBefore(before);
    expect(await updateParentPermissions(null, form(target))).toEqual({
      ok: false,
      message: "Their settings changed while you were working on it. Reload and try again.",
    });
    expect(h.members[1]!.permissions).toEqual({});
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("does not open chat over a student who joined a moment before, under the household's lock", async () => {
    h.members[1]!.permissions = null;
    readAsBefore(h.members);
    // The office added a sibling after the student's control read the household.
    h.members.push({ id: "m_sib", familyId: "fam_1", userId: "stu_2", role: "Student", isPrimary: false, permissions: null, leftAt: null });

    expect(await updateParentPermissions(null, form({ ...target, chat: "on" }))).toEqual({
      ok: false,
      message: "The household changed while you were working on it. Reload and try again.",
    });
    expect(h.members[1]!.permissions).toBeNull();
    expect(h.audit).not.toHaveBeenCalled();
    // The lock comes first, on the same key the office takes, and the household is read again after it.
    expect(db.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(db.tx.$executeRaw.mock.calls[0]!.slice(1)).toEqual(["family:fam_1"]);
    const [, reread] = db.familyMember.findMany.mock.invocationCallOrder;
    expect(db.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(reread!);
  });
});

describe("removeLinkedParent", () => {
  it("dates the parent's membership out once, audited; a second press writes nothing", async () => {
    expect((await removeLinkedParent(null, form(target))).ok).toBe(true);
    expect(h.members[1]!.leftAt).toBeInstanceOf(Date);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "family.parent_removed", entityId: "m_par", metadata: { familyId: "fam_1" } }),
    });

    expect((await removeLinkedParent(null, form(target))).ok).toBe(false);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it("tells the removed parent in-app", async () => {
    await removeLinkedParent(null, form(target));

    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "family.parent_removed",
        href: "/parent/",
        subjectType: "FamilyMember",
        subjectId: "m_par",
      }),
      ["par_1"],
    );
  });

  it("still reports a saved removal as done when the notice fails", async () => {
    h.notify.mockRejectedValue(new Error("notifications are down"));

    expect(await removeLinkedParent(null, form(target))).toEqual({
      ok: true,
      message: "Removed. They can no longer see anything on your account.",
    });
    expect(h.members[1]!.leftAt).toBeInstanceOf(Date);
  });

  it("withdraws the open links this student sent to that parent, so one cannot bring them back", async () => {
    h.invites = [
      { id: "inv_dad", studentId: "stu_1", to: "dad@example.com", acceptedAt: null, revokedAt: null },
      { id: "inv_dad_used", studentId: "stu_1", to: "dad@example.com", acceptedAt: new Date("2026-01-01"), revokedAt: null },
      { id: "inv_mum", studentId: "stu_1", to: "mum@example.com", acceptedAt: null, revokedAt: null },
      { id: "inv_other_child", studentId: "stu_9", to: "dad@example.com", acceptedAt: null, revokedAt: null },
    ];

    expect((await removeLinkedParent(null, form(target))).ok).toBe(true);

    const byId = (id: string) => h.invites.find((i) => i.id === id)!;
    expect(byId("inv_dad")).toMatchObject({
      revokedAt: h.members[1]!.leftAt,
      revokedReason: "parent-removed-by-the-student",
    });
    for (const id of ["inv_dad_used", "inv_mum", "inv_other_child"]) expect(byId(id).revokedAt).toBeNull();
  });

  // ParentInvite is a later migration than FamilyMember; the account loader reads them apart too.
  it("removes the parent on a database without the ParentInvite table, with no link to withdraw", async () => {
    h.inviteTable = false;

    expect(await removeLinkedParent(null, form(target))).toEqual({
      ok: true,
      message: "Removed. They can no longer see anything on your account.",
    });
    expect(h.members[1]!.leftAt).toBeInstanceOf(Date);
    expect(db.tx.parentInvite.updateMany).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "family.parent_removed", entityId: "m_par" }) });
  });

  it("removes nothing when the invite check fails for another reason, rather than skip the withdrawal", async () => {
    h.probeError = new Error("connection terminated");
    h.invites = [{ id: "inv_dad", studentId: "stu_1", to: "dad@example.com", acceptedAt: null, revokedAt: null }];

    expect(await removeLinkedParent(null, form(target))).toEqual({
      ok: false,
      message: "We could not remove them. Please try again.",
    });
    expect(h.members[1]!.leftAt).toBeNull();
    expect(h.invites[0]!.revokedAt).toBeNull();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("cannot remove the student, and a tutor account cannot remove anyone", async () => {
    expect((await removeLinkedParent(null, form({ familyId: "fam_1", parentId: "stu_1" }))).ok).toBe(false);
    h.getServerUser.mockResolvedValue({ id: "stu_1", accountType: "tutor" });
    expect((await removeLinkedParent(null, form(target))).ok).toBe(false);
    expect(db.familyMember.updateMany).not.toHaveBeenCalled();
  });

  it("takes the payer flag and the household's pointer with a parent who paid, as the office's removal does", async () => {
    h.members[1]!.isPrimary = true;
    h.primaryContact.set("fam_1", "par_1");

    expect((await removeLinkedParent(null, form(target))).ok).toBe(true);

    expect(h.members[1]).toMatchObject({ isPrimary: false, leftAt: expect.any(Date) });
    expect(h.primaryContact.get("fam_1")).toBeNull();
  });
});

/**
 * Households hold siblings (the office adds a second student to one), and a
 * parent's grant and place are ONE row for the whole household. A change made
 * by one student would turn chat on or off, or end the parent's access, for the
 * other student too, who was never asked.
 */
describe("a household with a second student", () => {
  beforeEach(() => {
    h.members.push({
      id: "m_sib",
      familyId: "fam_1",
      userId: "stu_2",
      role: "Student",
      isPrimary: false,
      permissions: null,
      leftAt: null,
    });
  });

  it("refuses both controls and writes nothing", async () => {
    const saved = await updateParentPermissions(null, form({ ...target, chat: "on" }));
    const removed = await removeLinkedParent(null, form(target));

    for (const reply of [saved, removed]) {
      expect(reply).toEqual({ ok: false, message: expect.stringContaining("another student in your household") });
    }
    expect(h.members[1]).toMatchObject({ permissions: { chat: true }, leftAt: null });
    expect(db.familyMember.update).not.toHaveBeenCalled();
    expect(db.familyMember.updateMany).not.toHaveBeenCalled();
    expect(db.tx.parentInvite.updateMany).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("gives the controls back once that student has left", async () => {
    h.members[2]!.leftAt = new Date("2026-01-01T00:00:00Z");

    expect((await updateParentPermissions(null, form(target))).ok).toBe(true);
    expect(h.members[1]!.permissions).toEqual({});
  });
});
