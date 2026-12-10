import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The parent a tutor sees on a student's record is a parent who agreed.
 *
 * A parent's "parent-for-minor" grant is written on the CHILD's account with
 * that parent as `grantedByUserId`. A household can hold two parents, and a
 * student can remove one and link another, so "this child has consent" is not
 * the same as "the parent on screen agreed". The record page says "Shown
 * because this parent agreed", so it must be that parent's own agreement.
 */

const db = {
  tutor: { findFirst: vi.fn() },
  teachingSession: { findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  conversation: { findMany: vi.fn() },
  familyMember: { findMany: vi.fn() },
  consentRecord: { findMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => ({ id: "u-tutor" })) }));

const { loadRoster } = await import("../t5-data");

const person = (id: string, firstName: string) => ({ id, firstName, lastName: "Mehta", email: `${id}@example.com` });

type Member = { familyId: string; userId: string; role: string; leftAt: Date | null; user: ReturnType<typeof person> };
/** When a member left a household. */
const LEFT = new Date("2026-11-07T10:00:00.000Z");
/** A parent's place in a household, with `leftAt` once they have left it. */
const guardian = (id: string, firstName: string, familyId = "fam_1", leftAt: Date | null = null): Member => ({
  familyId,
  userId: id,
  role: "parent",
  leftAt,
  user: person(id, firstName),
});
/** The child's own place in a household. */
const child = (familyId = "fam_1", leftAt: Date | null = null): Member => ({
  familyId,
  userId: "stu_1",
  role: "student",
  leftAt,
  user: person("stu_1", "Aarav"),
});

/** Parent A's agreement, as `recordParentConsent` writes it. */
const GRANT_BY_A = {
  userId: "stu_1",
  familyId: null,
  kind: "parent-for-minor",
  granted: true,
  revokedAt: null,
  grantedByUserId: "par_a",
  createdAt: new Date("2026-11-02T10:00:00.000Z"),
};
const LATER = new Date("2026-11-05T10:00:00.000Z");
/** A "no" as the admin console's `recordConsent` writes it: on the child, staff as grantor. */
const STAFF_REFUSAL = {
  userId: "stu_1",
  familyId: "fam_1",
  kind: "parent-for-minor",
  granted: false,
  revokedAt: null,
  grantedByUserId: "staff_1",
  createdAt: LATER,
};
/** A demo-sheet guardian-email request, as `recordGuardianRequest` writes it: no grantor. */
const REQUEST = {
  userId: "stu_1",
  familyId: null,
  kind: "parent-for-minor",
  granted: true,
  revokedAt: null,
  grantedByUserId: null,
  createdAt: LATER,
};

const WITHHELD = "The parent has not agreed to share their contact details.";

type MemberQuery = {
  where: { userId?: { in: string[] }; familyId?: { in: string[] }; role?: { in: string[] }; leftAt?: null };
};

/**
 * The household's parents, in the order the database returns them, and the
 * child's own places (in fam_1 unless `children` says otherwise). Filtered as
 * Prisma filters them, so `leftAt: null` leaves out a member who has left.
 */
function household(guardians: Member[], consents: unknown[], children: Member[] = [child()]) {
  const rows = [...children, ...guardians];
  db.familyMember.findMany.mockImplementation(async ({ where }: MemberQuery) =>
    rows.filter(
      (row) =>
        (!where.userId || where.userId.in.includes(row.userId)) &&
        (!where.familyId || where.familyId.in.includes(row.familyId)) &&
        (!where.role || where.role.in.includes(row.role)) &&
        (where.leftAt !== null || row.leftAt === null),
    ),
  );
  db.consentRecord.findMany.mockResolvedValue(consents);
}

async function parentOnRecord() {
  const row = (await loadRoster())!.rows.find((entry) => entry.id === "stu_1")!;
  return { contact: row.parentContact, withheld: row.parentContactWithheld };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.tutor.findFirst.mockResolvedValue({ id: "tutor-1", slug: "priya", displayName: "Priya", currency: "INR" });
  db.teachingSession.findMany.mockResolvedValue([]);
  // A live package is enough to put the student on this tutor's roster.
  db.tuitionPackage.findMany.mockResolvedValue([
    {
      studentId: "stu_1",
      sessionsTotal: 10,
      sessionsUsed: 2,
      subject: "Physics HL",
      assignedAt: null,
      startsAt: new Date("2026-11-01T00:00:00.000Z"),
      expiresAt: null,
      student: person("stu_1", "Aarav"),
    },
  ]);
  db.conversation.findMany.mockResolvedValue([]);
});

describe("loadRoster: whose contact the tutor sees", () => {
  it("shows the parent who agreed, not a co-parent who comes back first", async () => {
    household([guardian("par_b", "Bina"), guardian("par_a", "Arjun")], [GRANT_BY_A]);

    expect(await parentOnRecord()).toEqual({
      contact: { name: "Arjun Mehta", email: "par_a@example.com", phone: null },
      withheld: null,
    });
  });

  it("shows no one on a grant left behind by a parent who has since been removed", async () => {
    // Parent A left (leftAt set); parent C was linked after.
    household([guardian("par_a", "Arjun", "fam_1", LEFT), guardian("par_c", "Chitra")], [GRANT_BY_A]);

    expect(await parentOnRecord()).toEqual({ contact: null, withheld: WITHHELD });
  });

  it("shows no one on a household row that names nobody", async () => {
    // Staff picked "The family as a whole": nothing says which parent agreed.
    household([guardian("par_b", "Bina")], [{ ...GRANT_BY_A, userId: null, familyId: "fam_1", grantedByUserId: "staff_1" }]);

    expect(await parentOnRecord()).toEqual({ contact: null, withheld: WITHHELD });
  });

  it("hides every parent once staff record a later refusal on the child", async () => {
    // Review: the console records a parent-for-minor "no" only on the child's
    // account, with the staff member as grantor, so it named no parent and hid
    // nobody's contact while the child's own consent read "refused".
    const grantByB = { ...GRANT_BY_A, grantedByUserId: "par_b", createdAt: new Date("2026-11-03T10:00:00.000Z") };
    household([guardian("par_a", "Arjun"), guardian("par_b", "Bina")], [GRANT_BY_A, grantByB, STAFF_REFUSAL]);

    expect(await parentOnRecord()).toEqual({ contact: null, withheld: WITHHELD });
  });

  it("hides the parent once staff withdraw a newer guardian-email request on the child", async () => {
    // The request names no parent: `recordGuardianRequest` writes no grantor.
    household([guardian("par_a", "Arjun")], [GRANT_BY_A, { ...REQUEST, revokedAt: new Date("2026-11-06T10:00:00.000Z") }]);

    expect(await parentOnRecord()).toEqual({ contact: null, withheld: WITHHELD });
  });

  it("only closes: an older refusal, a staff grant or a withdrawal not yet in force shows nobody new and hides nobody", async () => {
    household([guardian("par_a", "Arjun")], [{ ...STAFF_REFUSAL, createdAt: new Date("2026-11-01T10:00:00.000Z") }, GRANT_BY_A]);
    expect((await parentOnRecord()).contact?.email).toBe("par_a@example.com");

    household([guardian("par_a", "Arjun")], [{ ...STAFF_REFUSAL, granted: true }]);
    expect(await parentOnRecord()).toEqual({ contact: null, withheld: WITHHELD });

    household([guardian("par_a", "Arjun")], [GRANT_BY_A, { ...REQUEST, revokedAt: new Date("2099-01-01T00:00:00.000Z") }]);
    expect((await parentOnRecord()).contact?.email).toBe("par_a@example.com");
  });

  it("leaves a parent on show when the no is a co-parent's own, or about a brother or sister", async () => {
    // Staff withdrew Bina's own, newer agreement: that is hers, not Arjun's.
    const withdrawnByB = { ...GRANT_BY_A, grantedByUserId: "par_b", createdAt: LATER, revokedAt: LATER };
    household([guardian("par_b", "Bina"), guardian("par_a", "Arjun")], [GRANT_BY_A, withdrawnByB]);
    expect((await parentOnRecord()).contact?.email).toBe("par_a@example.com");

    household([guardian("par_a", "Arjun")], [GRANT_BY_A, { ...STAFF_REFUSAL, userId: "stu_2" }]);
    expect((await parentOnRecord()).contact?.email).toBe("par_a@example.com");
  });

  it("leaves a parent on show when the no is a parent's in the child's other household", async () => {
    // Review: Aarav is in fam_1 (Arjun agreed on 2 Nov) and fam_2 (Chitra
    // agreed on 3 Nov; staff withdrew hers on 8 Nov). The withdrawal is
    // Chitra's own, yet it hid Arjun's contact as though Arjun had not agreed.
    const withdrawnByC = {
      ...GRANT_BY_A,
      grantedByUserId: "par_c",
      createdAt: new Date("2026-11-03T10:00:00.000Z"),
      revokedAt: new Date("2026-11-08T10:00:00.000Z"),
    };
    const parents = [guardian("par_a", "Arjun"), guardian("par_c", "Chitra", "fam_2")];
    household(parents, [GRANT_BY_A, withdrawnByC], [child("fam_1"), child("fam_2")]);
    expect(await parentOnRecord()).toEqual({
      contact: { name: "Arjun Mehta", email: "par_a@example.com", phone: null },
      withheld: null,
    });

    // Still Chitra's after Aarav has left fam_2.
    household(parents, [GRANT_BY_A, withdrawnByC], [child("fam_1"), child("fam_2", LEFT)]);
    expect((await parentOnRecord()).contact?.email).toBe("par_a@example.com");
  });

  it("leaves a parent on show when the no is a parent's who has left this household", async () => {
    // Dev agreed on 3 Nov, staff withdrew it on 8 Nov, and Dev has since left
    // fam_1: the withdrawal is his, not Arjun's.
    const withdrawnByD = {
      ...GRANT_BY_A,
      grantedByUserId: "par_d",
      createdAt: new Date("2026-11-03T10:00:00.000Z"),
      revokedAt: new Date("2026-11-08T10:00:00.000Z"),
    };
    household([guardian("par_a", "Arjun"), guardian("par_d", "Dev", "fam_1", LEFT)], [GRANT_BY_A, withdrawnByD]);

    expect(await parentOnRecord()).toEqual({
      contact: { name: "Arjun Mehta", email: "par_a@example.com", phone: null },
      withheld: null,
    });
  });

  it.each(["Parent", " parent", "GUARDIAN"])(
    "leaves a parent on show when the no is a co-parent's whose role is stored as %j",
    async (role) => {
      // Review: `role` is free text and an import writes "Parent". Bina agreed
      // on 3 Nov and staff withdrew it on 8 Nov; the loader matched the role
      // exactly, never loaded her, and so read her withdrawal as naming no
      // parent and hid Arjun's contact.
      const withdrawnByB = {
        ...GRANT_BY_A,
        grantedByUserId: "par_b",
        createdAt: new Date("2026-11-03T10:00:00.000Z"),
        revokedAt: new Date("2026-11-08T10:00:00.000Z"),
      };
      household([guardian("par_a", "Arjun"), { ...guardian("par_b", "Bina"), role }], [GRANT_BY_A, withdrawnByB]);

      expect(await parentOnRecord()).toEqual({
        contact: { name: "Arjun Mehta", email: "par_a@example.com", phone: null },
        withheld: null,
      });
    },
  );

  it("shows a parent whose role came in from an import as \"Parent\" once they agree", async () => {
    household([{ ...guardian("par_a", "Arjun"), role: "Parent" }], [GRANT_BY_A]);

    expect(await parentOnRecord()).toEqual({
      contact: { name: "Arjun Mehta", email: "par_a@example.com", phone: null },
      withheld: null,
    });
  });

  it.each([
    { by: "by the env owner", shape: { grantedByUserId: "env:owner" } },
    { by: "with no grantor", shape: { grantedByUserId: null } },
    { by: "by staff on the household", shape: { userId: null } },
  ])("hides the parent after a later refusal $by", async ({ shape }) => {
    household([guardian("par_a", "Arjun")], [GRANT_BY_A, { ...STAFF_REFUSAL, ...shape }]);

    expect(await parentOnRecord()).toEqual({ contact: null, withheld: WITHHELD });
  });

  it("hides the parent when staff withdrew only the newer of their two agreements", async () => {
    // The record page promises the contact disappears once they withdraw.
    household([guardian("par_a", "Arjun")], [GRANT_BY_A, { ...GRANT_BY_A, createdAt: LATER, revokedAt: LATER }]);

    expect(await parentOnRecord()).toEqual({ contact: null, withheld: WITHHELD });
  });

  it("asks for the household's parents in the order they joined", async () => {
    household([guardian("par_a", "Arjun")], [GRANT_BY_A]);
    await parentOnRecord();

    const guardianQuery = db.familyMember.findMany.mock.calls.find(([args]) => !args.where.userId)![0];
    expect(guardianQuery.orderBy).toEqual({ joinedAt: "asc" });
  });
});
