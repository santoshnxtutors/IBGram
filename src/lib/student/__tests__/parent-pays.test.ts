import { describe, expect, it, vi } from "vitest";

import type { FamilyMemberRow, FamilyRow } from "@/lib/student/family";

/**
 * §S5: "Parent paying for a student — parent's card, student's package, one
 * receipt, both notified."
 *
 * Two rules decide whether that is safe, and both are here because each has
 * a failure that costs real money or real trust:
 *
 *   1. **Who may pay for whom** (`moneyChildren`). The order a parent creates
 *      carries a child as its beneficiary, so the list of children a viewer
 *      may pay for IS the list of accounts a viewer can put a charge against.
 *      A parent of a different child, a parent who has left the household, or
 *      a student looking at a sibling must each get nothing.
 *   2. **Who the order says paid** (`razorpayOrderInput`). The customer on the
 *      order is who the receipt and the bank statement belong to; the
 *      `student_id` is whose package fulfilment writes. Swapping them is the
 *      exact bug the `payerUserId` column was added to end — the package lands
 *      on the parent and the child cannot see their own lessons.
 */

vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));

const { moneyChildren } = await import("../payments");
const { packageQuote, razorpayOrderInput } = await import("../checkout");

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

describe("moneyChildren — who a viewer may pay for", () => {
  it("lists the child of a parent whose place in the household is current", () => {
    expect(moneyChildren([household()], "par_1", NOW)).toEqual([{ studentId: "stu_1", name: "Aarav Mehta" }]);
  });

  it("treats a guardian exactly like a parent, because the schema's own role list does", () => {
    const families = [household({ parent: { role: "guardian" } })];
    expect(moneyChildren(families, "par_1", NOW).map((c) => c.studentId)).toEqual(["stu_1"]);
  });

  it("gives a student nothing, so a sibling's package cannot be paid for and seen through this door", () => {
    const families: FamilyRow[] = [
      {
        ...household(),
        members: [...household().members, member({ userId: "stu_2", role: "student", displayName: "Riya Mehta" })],
      },
    ];
    expect(moneyChildren(families, "stu_1", NOW)).toEqual([]);
  });

  it("gives a parent who has left the household nothing, from the instant the leaving is recorded", () => {
    const families = [household({ parent: { leftAt: NOW.getTime() } })];
    expect(moneyChildren(families, "par_1", NOW)).toEqual([]);
  });

  it("judges the place that is in force, so a parent who left and rejoined still sees their child", () => {
    // Two rows for one parent, the earlier one ended. Judging the first row
    // found would lock a legitimate parent out of paying for their own child.
    const base = household();
    const families: FamilyRow[] = [
      {
        ...base,
        members: [
          member({ userId: "par_1", role: "parent", joinedAt: NOW.getTime() - 90 * DAY, leftAt: NOW.getTime() - 60 * DAY }),
          ...base.members,
        ],
      },
    ];
    expect(moneyChildren(families, "par_1", NOW).map((c) => c.studentId)).toEqual(["stu_1"]);
  });

  it("does not offer a child who has left the household", () => {
    const families = [household({ child: { leftAt: NOW.getTime() - DAY } })];
    expect(moneyChildren(families, "par_1", NOW)).toEqual([]);
  });

  it("never lists a child from a household the viewer is not a parent in", () => {
    // A parent in one family, and a second family they are not in at all —
    // the loader reads only the viewer's households, but the rule must hold
    // even when handed one it should not have been.
    const families: FamilyRow[] = [
      household(),
      {
        id: "fam_B",
        name: "Someone else",
        members: [
          member({ familyId: "fam_B", userId: "par_9", role: "parent" }),
          member({ familyId: "fam_B", userId: "stu_9", role: "student", displayName: "Not yours" }),
        ],
      },
    ];
    expect(moneyChildren(families, "par_1", NOW).map((c) => c.studentId)).toEqual(["stu_1"]);
  });

  it("lists a child once even when two households share them", () => {
    // Separated parents both in a household with the same child, and this
    // viewer in both. One child, one entry — a duplicate would be two buttons
    // for one account.
    const second: FamilyRow = {
      id: "fam_B",
      name: "Second home",
      members: household().members.map((row) => ({ ...row, familyId: "fam_B" })),
    };
    expect(moneyChildren([household(), second], "par_1", NOW)).toHaveLength(1);
  });

  it("keeps an unnamed child unnamed rather than inventing a label", () => {
    const families = [household({ child: { displayName: null } })];
    expect(moneyChildren(families, "par_1", NOW)).toEqual([{ studentId: "stu_1", name: null }]);
  });
});

describe("razorpayOrderInput — payer and beneficiary", () => {
  const quote = packageQuote({ sessions: 10, ratePerSession: "2000.00", currency: "INR" });
  const student = {
    id: "stu_1",
    name: "Aarav Mehta",
    email: "aarav@example.com",
    receipt: "IBG-PKG-0002",
    subject: "IB HL Mathematics",
  };
  const parent = { id: "par_1", name: "Priya Mehta", email: "priya@example.com", phone: "+919800000001" };

  it("names the parent as the customer and keeps the child as whose lessons these are", () => {
    const order = razorpayOrderInput(quote, student, parent);

    // The receipt and the bank statement are the parent's...
    expect(order.notes.customer_name).toBe("Priya Mehta");
    expect(order.notes.customer_email).toBe("priya@example.com");
    expect(order.notes.customer_phone).toBe("+919800000001");
    // ...and the package is the child's. Fulfilment writes `student_id`.
    expect(order.notes.student_id).toBe("stu_1");
    expect(order.notes.payer_id).toBe("par_1");
    expect(order.notes.paid_for).toBe("Aarav Mehta");
  });

  it("charges the same amount whoever pays, because the payer is not an input to the price", () => {
    expect(razorpayOrderInput(quote, student, parent).amount).toBe(razorpayOrderInput(quote, student).amount);
  });

  it("writes a student paying for themselves as no payer at all", () => {
    // `payerUserId` null is the schema's "the student paid". Naming somebody
    // as their own payer would be a second spelling of that every reader of
    // the order would then have to recognise.
    const self = razorpayOrderInput(quote, student, { ...parent, id: "stu_1" });
    expect(self.notes.payer_id).toBeUndefined();
    expect(self.notes.paid_for).toBeUndefined();
    expect(self.notes.customer_email).toBe("aarav@example.com");
  });

  it("is the old one-party order when no payer is given, so the public checkout is unchanged", () => {
    const order = razorpayOrderInput(quote, student);
    expect(order.notes.payer_id).toBeUndefined();
    expect(order.notes.customer_name).toBe("Aarav Mehta");
  });
});
