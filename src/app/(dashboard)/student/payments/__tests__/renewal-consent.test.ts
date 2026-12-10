import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConsentRecordRow } from "@/lib/student/privacy";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * §S6's consent gate, on the path that takes the money.
 *
 * `minorConsentGate` was written, documented and unit-tested long before
 * anything called it, which is the failure these cases exist to catch: a gate
 * nobody consults is indistinguishable from no gate at all, and the way that
 * shows up is an under-18 renewal going through with no parental agreement on
 * record. So every assertion below is about the ORDER, not about the verdict —
 * the verdict already has its own tests in
 * `src/lib/student/__tests__/consent.test.ts`.
 *
 * The failures that matter:
 *
 *   1. **A minor paying with no consent on record.** The DPDP exposure §S6
 *      names. The order must not be created and the `Payment` row must not be
 *      written — a refusal after the gateway has an order is a pending charge
 *      the books then have to explain.
 *   2. **An unknown age read as an adult.** The common case, not the edge one:
 *      `StudentProfile.dateOfBirth` is optional and most accounts predate it.
 *      The lazy reading of "we do not know" is "probably 18", and that is
 *      exactly the assumption the gate refuses to make.
 *   3. **Four refusals collapsed into one sentence.** A student told only
 *      "consent required" messages support; a student told which field to fill
 *      in fills it in. So the four are asserted to be four, and the machine
 *      -readable `ask` is asserted beside the prose, because the prose is copy
 *      and will be rewritten by somebody who is not thinking about a branch.
 *   4. **An unreadable consent table passing a minor through.** A consent we
 *      cannot produce is not a consent we hold. Absent table, dead database,
 *      same answer.
 *   5. **The gate swallowing the checks that were already there.** An adult
 *      with no mobile number must still be refused for the mobile number.
 */

const db = vi.hoisted(() => ({
  studentProfile: { findUnique: vi.fn() },
  consentRecord: { findMany: vi.fn() },
  payment: { create: vi.fn() },
}));

const h = vi.hoisted(() => ({
  getServerUser: vi.fn(),
  loadStudentPackageTerms: vi.fn(),
  razorpay: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/razorpay", () => ({ razorpay: h.razorpay }));
vi.mock("@/lib/student/payments", () => ({
  loadStudentPackageTerms: h.loadStudentPackageTerms,
  // Restated rather than imported, because the module it lives in is the one
  // being mocked. Codes only, never a message — the same rule the real one
  // follows.
  isMissingSchema: (error: unknown) => (error as { code?: string } | null)?.code === "P2021",
}));

const { startPackageRenewal } = await import("../actions");
const { MINOR_CONSENT_STATEMENT } = await import("@/lib/student/privacy");

const NOW = Date.UTC(2026, 2, 15, 9, 30);
const DAY = 24 * 60 * 60_000;

/** 36 on NOW. */
const ADULT_DOB = new Date(Date.UTC(1990, 0, 1));
/** 12 on NOW. `@db.Date` comes back from Prisma as UTC midnight of the day. */
const CHILD_DOB = new Date(Date.UTC(2014, 0, 1));

const PACKAGE = {
  id: "pkg_1",
  subject: "IB HL Maths",
  tutorId: "tut_1",
  tutorName: "A Tutor",
  sessionsTotal: 10,
  sessionsUsed: 4,
  // A Decimal column, already `.toString()`d by the loader. Never a float.
  ratePerSession: "2000.00",
  currency: "INR",
  status: "active",
  startsAt: new Date(NOW - 30 * DAY),
};

function consentRow(over: Partial<ConsentRecordRow> = {}): ConsentRecordRow {
  return {
    kind: "parent-for-minor",
    granted: true,
    statement: MINOR_CONSENT_STATEMENT,
    createdAt: new Date(NOW - 10 * DAY),
    revokedAt: null,
    grantedByUserId: "parent_1",
    ...over,
  };
}

type Result = Awaited<ReturnType<typeof startPackageRenewal>>;

/** The refusal, or a failure naming what came back instead. */
function refusal(result: Result) {
  if (result.ok) throw new Error("expected a refusal, got an order");
  return result;
}

function order(result: Result) {
  if (!result.ok) throw new Error(`expected an order, got the refusal: ${result.error}`);
  return result;
}

/** Sets the age on file; `null` is "nobody has told us". */
function profile(dateOfBirth: Date | null, phone: string | null = "+919876543210") {
  db.studentProfile.findUnique.mockResolvedValue({ phone, dateOfBirth });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RAZORPAY_KEY_ID = "rzp_test_key";
  process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret";

  h.getServerUser.mockResolvedValue({
    id: "usr_1",
    email: "student@example.com",
    firstName: "Asha",
    lastName: "Rao",
    username: "asha",
  });
  h.loadStudentPackageTerms.mockResolvedValue({
    migrated: true,
    packages: [PACKAGE],
    requests: [],
    refundDeskReady: true,
    now: NOW,
  });
  h.razorpay.mockResolvedValue({ id: "order_1" });
  db.payment.create.mockResolvedValue({});
  db.consentRecord.findMany.mockResolvedValue([]);
  profile(ADULT_DOB);
});

describe("startPackageRenewal — the consent gate", () => {
  it("lets a known adult through without asking anyone's parent", async () => {
    const result = order(await startPackageRenewal("pkg_1"));

    expect(result.orderId).toBe("order_1");
    // 10 sessions x 2000.00 = 20,000.00, so 2,000,000 paise. An integer, and
    // the same figure the page printed.
    expect(result.amountMinor).toBe(2_000_000);
    // Not merely ignored — not even read. The gate returns `adult` before it
    // reaches the records, so an adult's renewal costs no second query.
    expect(db.consentRecord.findMany).not.toHaveBeenCalled();
  });

  it("lets an under-18 account through once a parent's agreement is on record", async () => {
    profile(CHILD_DOB);
    db.consentRecord.findMany.mockResolvedValue([consentRow()]);

    expect(order(await startPackageRenewal("pkg_1")).orderId).toBe("order_1");
    expect(db.consentRecord.findMany).toHaveBeenCalledTimes(1);
  });

  it("refuses an under-18 renewal with nothing on record, before the gateway is touched", async () => {
    profile(CHILD_DOB);
    db.consentRecord.findMany.mockResolvedValue([]);

    const result = refusal(await startPackageRenewal("pkg_1"));

    expect(result.ask).toBe("parent-consent");
    expect(result.error).toBeTruthy();
    // The two writes that must not have happened. An order with no row behind
    // it is money `syncPayment` cannot see, and that is worse than a student
    // who presses the button again.
    expect(h.razorpay).not.toHaveBeenCalled();
    expect(db.payment.create).not.toHaveBeenCalled();
  });

  it("does not read an unknown age as an adult", async () => {
    profile(null);

    const result = refusal(await startPackageRenewal("pkg_1"));

    // The whole point of the branch: ask for the date of birth, do not guess
    // it from the fact that somebody is buying tuition.
    expect(result.ask).toBe("date-of-birth");
    expect(h.razorpay).not.toHaveBeenCalled();
    // Nothing is known about a parent either way, so the records are not read
    // and the student is not told to go and ask one.
    expect(db.consentRecord.findMany).not.toHaveBeenCalled();
  });

  it("keeps the four refusals apart, so each asks for the thing that would clear it", async () => {
    const cases: { rows: ConsentRecordRow[]; dob: Date | null }[] = [
      { dob: null, rows: [] },
      { dob: CHILD_DOB, rows: [] },
      { dob: CHILD_DOB, rows: [consentRow({ revokedAt: new Date(NOW - DAY) })] },
      { dob: CHILD_DOB, rows: [consentRow({ granted: false })] },
    ];

    const results: ReturnType<typeof refusal>[] = [];
    for (const { dob, rows } of cases) {
      vi.clearAllMocks();
      h.getServerUser.mockResolvedValue({ id: "usr_1", email: "student@example.com" });
      h.loadStudentPackageTerms.mockResolvedValue({
        migrated: true,
        packages: [PACKAGE],
        requests: [],
        refundDeskReady: true,
        now: NOW,
      });
      db.consentRecord.findMany.mockResolvedValue(rows);
      profile(dob);
      results.push(refusal(await startPackageRenewal("pkg_1")));
    }

    // Four states, four sentences. Collapsing any two of them is how a
    // withdrawn agreement reads as one that was never given, and the parent
    // re-submits the form that is already on file.
    expect(new Set(results.map((r) => r.error)).size).toBe(4);
    expect(results.map((r) => r.ask)).toEqual([
      "date-of-birth",
      "parent-consent",
      "parent-consent",
      "parent-consent",
    ]);
  });

  it("refuses rather than passes when the consent record cannot be read", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    profile(CHILD_DOB);
    db.consentRecord.findMany.mockRejectedValue(
      Object.assign(new Error('relation "ibgram_app.ConsentRecord" does not exist'), { code: "P2021" }),
    );

    const result = refusal(await startPackageRenewal("pkg_1"));

    expect(result.ask).toBe("parent-consent");
    expect(h.razorpay).not.toHaveBeenCalled();
    quiet.mockRestore();
  });

  it("still refuses an adult with no mobile number, for the mobile number", async () => {
    profile(ADULT_DOB, null);

    const result = refusal(await startPackageRenewal("pkg_1"));

    // The gate is an addition, not a replacement: the check that was already
    // in front of this order is still in front of it, and still says which
    // field to fill in.
    expect(result.ask).toBeUndefined();
    expect(result.error).toMatch(/mobile number/i);
    expect(h.razorpay).not.toHaveBeenCalled();
  });
});

describe("startPackageRenewal — who gave the agreement", () => {
  it("refuses an under-18 renewal on an agreement the student ticked themselves", async () => {
    // The audit's case: the box on the student's own Account page wrote a
    // granted row with nobody but the student behind it.
    profile(CHILD_DOB);
    db.consentRecord.findMany.mockResolvedValue([consentRow({ grantedByUserId: null })]);

    expect(refusal(await startPackageRenewal("pkg_1")).ask).toBe("parent-consent");
    expect(h.razorpay).not.toHaveBeenCalled();
  });
});
