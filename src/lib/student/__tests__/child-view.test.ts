import { beforeEach, describe, expect, it, vi } from "vitest";

import { toMoney } from "@/lib/money/decimal";
import type { FamilyMemberRow, FamilyRow } from "@/lib/student/family";

/**
 * Whose record a page shows when it is asked for `?child=`, and what a
 * parent's own Payments page counts as theirs.
 *
 * Each of the three decides what one account sees of another, so each is
 * pinned against the failure it exists to prevent:
 *
 *   - **`childScopes`** — which children a viewer may open, and which parts of
 *     them. `chat` is the one scope a student chooses, so it is the one a
 *     stray `"true"` in a JSON column must not grant.
 *   - **`childView`** — the one rule every `?child=` page asks. A refusal has
 *     to be total, and to read the same for "not yours" and "nobody's".
 *   - **The payer half of `loadStudentMoney`** — a parent who renewed a
 *     child's package from their own login was told "Nothing has been charged
 *     to this account" about money that had left it.
 */

const db = {
  tuitionPackage: { findMany: vi.fn() },
  invoice: { findMany: vi.fn() },
  payment: { findMany: vi.fn() },
  // Resources purchases join the payment history; none in these families.
  resOrder: { findMany: vi.fn().mockResolvedValue([]) },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { childScopes, childView, loadStudentMoney, VIEW_SCOPES } = await import("../payments");

const NOW = new Date(Date.UTC(2026, 2, 15, 9, 30));
const DAY = 24 * 60 * 60_000;

function member(over: Partial<FamilyMemberRow>): FamilyMemberRow {
  return {
    familyId: "fam_A",
    userId: "usr_x",
    role: "student",
    joinedAt: NOW.getTime() - 30 * DAY,
    leftAt: null,
    ...over,
  };
}

/** Priya (parent) with Aarav (student) in one household. */
function household(over: { parent?: Partial<FamilyMemberRow>; child?: Partial<FamilyMemberRow> } = {}): FamilyRow {
  return {
    id: "fam_A",
    name: "The Mehtas",
    members: [
      member({ userId: "par_1", role: "parent", displayName: "Priya Mehta", ...over.parent }),
      member({ userId: "stu_1", role: "student", displayName: "Aarav Mehta", ...over.child }),
    ],
  };
}

describe("childScopes — what a viewer may open about each child", () => {
  it("gives a current parent the always-on scopes, and chat only when the student granted it", () => {
    expect(childScopes([household()], "par_1", NOW)).toEqual([
      { studentId: "stu_1", name: "Aarav Mehta", allowed: ["classes", "attendance", "money"] },
    ]);
    expect(childScopes([household({ parent: { permissions: { chat: true } } })], "par_1", NOW)[0]?.allowed).toContain(
      "chat",
    );
  });

  it("does not read a truthy string as a grant of chat", () => {
    // `"true"` is what a form body sends. Only the boolean is a consent, and
    // a parent reading a child's tutor messages on the strength of a string
    // is the leak this scope exists to prevent.
    const families = [household({ parent: { permissions: { chat: "true" } } })];

    expect(childScopes(families, "par_1", NOW)[0]?.allowed).not.toContain("chat");
  });

  it("joins a child shared by two households into one entry holding what either grants", () => {
    // Separated parents, the viewer in both. Two entries would be two buttons
    // for one account; dropping the second household's grant would withhold
    // something a student did give.
    const second: FamilyRow = {
      id: "fam_B",
      name: "Second home",
      members: household({ parent: { permissions: { chat: true } } }).members.map((row) => ({
        ...row,
        familyId: "fam_B",
      })),
    };

    expect(childScopes([household(), second], "par_1", NOW)).toEqual([
      { studentId: "stu_1", name: "Aarav Mehta", allowed: ["classes", "attendance", "money", "chat"] },
    ]);
  });

  it("leaves a parent who has left the household with no entry at all", () => {
    // Not an entry with an empty grant: a name beside a list of denials has
    // already told the viewer the one thing worth protecting.
    expect(childScopes([household({ parent: { leftAt: NOW.getTime() - DAY } })], "par_1", NOW)).toEqual([]);
  });
});

describe("childView — the one rule every ?child= page asks", () => {
  const AARAV = { studentId: "stu_1", allowed: ["classes", "attendance", "money"] as const };

  it("is the viewer's own page when nothing, or the viewer, is asked for", () => {
    expect(childView("par_1", undefined, [AARAV], VIEW_SCOPES.classes)).toEqual({ child: null, refused: false });
    expect(childView("par_1", "  ", [AARAV], VIEW_SCOPES.classes)).toEqual({ child: null, refused: false });
    // A student following a link with their own id is not refused from
    // their own page.
    expect(childView("stu_1", "stu_1", [], VIEW_SCOPES.money)).toEqual({ child: null, refused: false });
  });

  it("opens a listed child whose grant covers everything the page needs", () => {
    expect(childView("par_1", "stu_1", [AARAV], VIEW_SCOPES.classes)).toEqual({ child: AARAV, refused: false });
  });

  it("refuses an id that is not listed, the same way whether it is someone's or nobody's", () => {
    expect(childView("par_1", "stu_other_family", [AARAV], VIEW_SCOPES.money)).toEqual({
      child: null,
      refused: true,
    });
    expect(childView("par_1", "not-an-id", [AARAV], VIEW_SCOPES.money)).toEqual({ child: null, refused: true });
  });

  it("refuses the whole page when the grant lacks any scope it needs", () => {
    // Classes shows each class's attendance mark, so a grant of classes alone
    // must not open it — the page would otherwise read as "nothing marked".
    const classesOnly = { studentId: "stu_1", allowed: ["classes"] as const };

    expect(childView("par_1", "stu_1", [classesOnly], VIEW_SCOPES.classes)).toEqual({ child: null, refused: true });
  });

  it("takes the first of a repeated ?child=, trimmed, rather than throwing", () => {
    expect(childView("par_1", [" stu_1 ", "stu_9"], [AARAV], VIEW_SCOPES.money).child).toBe(AARAV);
  });
});

describe("loadStudentMoney — what an account paid for someone else", () => {
  function payment(over: Record<string, unknown> = {}) {
    return {
      id: "pay_1",
      orderId: "order_Rn42",
      amount: toMoney("20000.00"),
      currency: "INR",
      status: "paid",
      paymentMethod: "upi",
      note: null,
      tutorName: "Priya R",
      paidAt: new Date("2026-03-10T06:00:00Z"),
      createdAt: new Date("2026-03-10T06:00:00Z"),
      studentId: "par_1",
      student: { firstName: "Priya", lastName: "Mehta" },
      ...over,
    };
  }

  beforeEach(() => {
    for (const table of Object.values(db)) table.findMany.mockReset().mockResolvedValue([]);
  });

  it("reads payments this account made for others, and keeps packages and invoices on the beneficiary", async () => {
    await loadStudentMoney("par_1");

    expect(db.payment.findMany.mock.calls[0]?.[0].where).toEqual({
      OR: [{ studentId: "par_1" }, { payerUserId: "par_1" }],
    });
    // A child's package counted here would put the child's sessions in the
    // parent's "Sessions left".
    expect(db.tuitionPackage.findMany.mock.calls[0]?.[0].where).toEqual({ studentId: "par_1" });
    expect(db.invoice.findMany.mock.calls[0]?.[0].where).toEqual({ studentId: "par_1", status: { not: "draft" } });
  });

  it("names whose lessons a payment bought, and only when they are not this account's", async () => {
    db.payment.findMany.mockResolvedValue([
      payment({ id: "own" }),
      payment({ id: "for_child", studentId: "stu_1", student: { firstName: "Aarav", lastName: "Mehta" } }),
      // The child's account was erased since. The row stays, and must still
      // read as somebody else's lessons rather than the parent's own.
      payment({ id: "for_erased", studentId: null, student: null }),
    ]);

    const { payments } = await loadStudentMoney("par_1");

    expect(payments.map((row) => [row.id, row.paidFor])).toEqual([
      ["own", null],
      ["for_child", "Aarav Mehta"],
      ["for_erased", "another account"],
    ]);
    // The amount leaves as the exact string, never a float.
    expect(payments[1]?.amount).toBe("20000");
  });
});
