import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * §S5: "Parent paying for a student — parent's card, student's package, one
 * receipt." The renewal action is the one place in the dashboard that creates
 * an order, so it is where payer and beneficiary are split — and where getting
 * them backwards does the damage:
 *
 *   1. **The package written to the payer.** `Payment.studentId` is what
 *      fulfilment writes the package against. If it is the parent's id, the
 *      child cannot see their own lessons. It must be the child's, with the
 *      parent in `payerUserId`.
 *   2. **A charge against a child the viewer has no claim on.** The browser
 *      sends a package id and nothing else; whether this viewer may pay for
 *      it is the family rules' answer through `loadPayingFor`, and a "no" must
 *      stop before the gateway has an order.
 *   3. **The consent gate judged on the wrong person.** The booking completes
 *      on the CHILD's account, so it is the child's age and the child's
 *      consent record that decide — an adult parent paying does not make an
 *      under-18 booking consented.
 *   4. **The receipt in the wrong hands.** The customer on the order is the
 *      payer; the phone and the address are theirs.
 */

const db = vi.hoisted(() => ({
  studentProfile: { findUnique: vi.fn() },
  consentRecord: { findMany: vi.fn() },
  payment: { create: vi.fn() },
}));

const h = vi.hoisted(() => ({
  getServerUser: vi.fn(),
  loadStudentPackageTerms: vi.fn(),
  loadPayingFor: vi.fn(),
  razorpay: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/razorpay", () => ({ razorpay: h.razorpay }));
vi.mock("@/lib/student/payments", () => ({
  loadStudentPackageTerms: h.loadStudentPackageTerms,
  loadPayingFor: h.loadPayingFor,
  // Restated rather than imported, because the module it lives in is the one
  // being mocked. Codes only, never a message.
  isMissingSchema: (error: unknown) => (error as { code?: string } | null)?.code === "P2021",
}));

const { startPackageRenewal } = await import("../actions");
const { MINOR_CONSENT_STATEMENT } = await import("@/lib/student/privacy");

const NOW = Date.UTC(2026, 2, 15, 9, 30);
const DAY = 24 * 60 * 60_000;
const ADULT_DOB = new Date(Date.UTC(1985, 0, 1));
const CHILD_DOB = new Date(Date.UTC(2014, 0, 1));

const CHILDS_PACKAGE = {
  id: "pkg_1",
  subject: "IB HL Maths",
  tutorId: "tut_1",
  tutorName: "A Tutor",
  sessionsTotal: 10,
  sessionsUsed: 8,
  ratePerSession: "2000.00",
  currency: "INR",
  status: "active",
  startsAt: new Date(NOW - 30 * DAY),
  paymentId: null,
};

const AARAV = { studentId: "stu_1", name: "Aarav Mehta", email: "aarav@example.com" };

function terms(packages: unknown[]) {
  return { migrated: true, packages, requests: [], refundDeskReady: true, now: NOW };
}

/** Profiles by account: the parent's phone and age, the child's age. */
function profiles(byUser: Record<string, { phone?: string | null; dateOfBirth: Date | null }>) {
  db.studentProfile.findUnique.mockImplementation(async ({ where }: { where: { userId: string } }) =>
    byUser[where.userId] ?? null,
  );
}

type Result = Awaited<ReturnType<typeof startPackageRenewal>>;

function refusal(result: Result) {
  if (result.ok) throw new Error("expected a refusal, got an order");
  return result;
}

function order(result: Result) {
  if (!result.ok) throw new Error(`expected an order, got the refusal: ${result.error}`);
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RAZORPAY_KEY_ID = "rzp_test_key";
  process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret";

  h.getServerUser.mockResolvedValue({
    id: "par_1",
    email: "priya@example.com",
    firstName: "Priya",
    lastName: "Mehta",
    username: "priya",
  });
  // Nothing of the parent's own; the child's package, once the rules say so.
  h.loadStudentPackageTerms.mockImplementation(async (studentId: string) =>
    terms(studentId === "stu_1" ? [CHILDS_PACKAGE] : []),
  );
  h.loadPayingFor.mockResolvedValue(AARAV);
  h.razorpay.mockResolvedValue({ id: "order_9" });
  db.payment.create.mockResolvedValue({});
  db.consentRecord.findMany.mockResolvedValue([]);
  profiles({
    par_1: { phone: "+919800000001", dateOfBirth: ADULT_DOB },
    stu_1: { phone: "+919800000002", dateOfBirth: ADULT_DOB },
  });
});

const paymentRow = () => db.payment.create.mock.calls[0]![0]!.data;
const orderBody = () => h.razorpay.mock.calls[0]![1] as { amount: number; notes: Record<string, string> };

describe("startPackageRenewal — a parent paying for a child", () => {
  it("writes the child as the beneficiary and the parent as the payer", async () => {
    order(await startPackageRenewal("pkg_1"));

    expect(paymentRow()).toMatchObject({
      studentId: "stu_1",
      payerUserId: "par_1",
      customerName: "Priya Mehta",
      customerEmail: "priya@example.com",
      customerPhone: "+919800000001",
      tutorId: "tut_1",
    });
    // The parent's receipt says whose lessons they paid for.
    expect(paymentRow().note).toBe("IB HL Maths — 10 sessions (renewal) for Aarav Mehta");
  });

  it("tells the gateway the same split, and what fulfilment needs to write the new package", async () => {
    order(await startPackageRenewal("pkg_1"));

    expect(orderBody().notes).toMatchObject({
      student_id: "stu_1",
      payer_id: "par_1",
      paid_for: "Aarav Mehta",
      customer_email: "priya@example.com",
      renews: "pkg_1",
      per_session: "2000.00",
    });
    // 10 x 2000.00, in paise: re-derived from the row, never sent by the page.
    expect(orderBody().amount).toBe(2_000_000);
  });

  it("prefills the checkout with the parent's details, because the parent is at the card", async () => {
    const result = order(await startPackageRenewal("pkg_1"));
    expect(result.prefill).toEqual({ name: "Priya Mehta", email: "priya@example.com", contact: "+919800000001" });
  });

  it("refuses a package the viewer holds no money scope on, before the gateway has an order", async () => {
    h.loadPayingFor.mockResolvedValue(null);

    const result = refusal(await startPackageRenewal("pkg_1"));

    // The same sentence as a package that does not exist, so a guessed id
    // cannot be used to learn that one does.
    expect(result.error).toBe("That package is not on your account.");
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(db.payment.create).not.toHaveBeenCalled();
    // And the child's package was never read: the rules said no first.
    expect(h.loadStudentPackageTerms).toHaveBeenCalledTimes(1);
  });

  it("judges the consent gate on the child, not on the adult paying", async () => {
    profiles({
      par_1: { phone: "+919800000001", dateOfBirth: ADULT_DOB },
      stu_1: { dateOfBirth: CHILD_DOB },
    });

    const result = refusal(await startPackageRenewal("pkg_1"));

    expect(result.ask).toBe("parent-consent");
    // Addressed to the child's account, because "your account page" in the
    // gate's sentence is the child's when a parent is the one reading it.
    expect(result.error.startsWith("For Aarav Mehta: ")).toBe(true);
    expect(db.consentRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: "stu_1" }) }),
    );
    expect(h.razorpay).not.toHaveBeenCalled();
  });

  it("lets the child's renewal through once the agreement is on the child's record", async () => {
    profiles({
      par_1: { phone: "+919800000001", dateOfBirth: ADULT_DOB },
      stu_1: { dateOfBirth: CHILD_DOB },
    });
    db.consentRecord.findMany.mockResolvedValue([
      {
        kind: "parent-for-minor",
        granted: true,
        statement: MINOR_CONSENT_STATEMENT,
        createdAt: new Date(NOW - 10 * DAY),
        revokedAt: null,
        grantedByUserId: "parent_1",
      },
    ]);

    expect(order(await startPackageRenewal("pkg_1")).orderId).toBe("order_9");
  });

  it("asks for the parent's own mobile number, because it goes on the parent's receipt", async () => {
    profiles({
      par_1: { phone: null, dateOfBirth: ADULT_DOB },
      stu_1: { phone: "+919800000002", dateOfBirth: ADULT_DOB },
    });

    const result = refusal(await startPackageRenewal("pkg_1"));

    // The child's number is on file and is not borrowed: a receipt with
    // somebody else's phone on it is wrong data on a financial record.
    expect(result.error).toMatch(/mobile number/i);
    expect(h.razorpay).not.toHaveBeenCalled();
  });
});

describe("startPackageRenewal — a student renewing their own", () => {
  it("is a one-party order with no payer, and never asks the family rules", async () => {
    h.getServerUser.mockResolvedValue({ id: "stu_1", email: "aarav@example.com", firstName: "Aarav", lastName: "Mehta" });

    order(await startPackageRenewal("pkg_1"));

    expect(h.loadPayingFor).not.toHaveBeenCalled();
    expect(paymentRow()).toMatchObject({ studentId: "stu_1", payerUserId: null, customerEmail: "aarav@example.com" });
    expect(orderBody().notes.payer_id).toBeUndefined();
    expect(orderBody().notes.renews).toBe("pkg_1");
  });
});
