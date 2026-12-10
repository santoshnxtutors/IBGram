import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CommissionRuleInput } from "@/lib/money/commission";
import { toMoney } from "@/lib/money/decimal";
import { buildPayout, type EarningLine } from "@/lib/money/payout";
import { buildEarningsLedger, reconcileWithPayout } from "@/lib/tutor/earnings-ledger";

/**
 * The commission context the tutor's own earnings page resolves rules against
 * must be the one the admin payout run resolves them against. Field for field.
 *
 * This is not a stylistic preference. `resolveCommission` picks a rule off the
 * context, so a single field that differs between the two surfaces is a
 * different rate on the same money — and the surface that disagrees with the
 * statement is the tutor's, which is the worst one to be wrong on. The rules
 * below therefore include a NARROWER, CHEAPER subject rule than the global one,
 * so any leak of display text into `subject` changes the figure instead of
 * being absorbed.
 *
 * `earningsFor` reaches Prisma, so Prisma is replaced. The assertions are
 * hand-computed rupee strings: recomputing what the implementation computes
 * would agree with the bug as happily as with the fix.
 */
const db = {
  tutor: { findFirst: vi.fn() },
  payout: { findMany: vi.fn() },
  payment: { findMany: vi.fn() },
  ledgerEntry: { findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  teachingSession: { findMany: vi.fn() },
  tutorLocation: { findFirst: vi.fn() },
  user: { findMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  // What the payout run counts each payment at: no taxed invoice, no held capture here.
  invoice: { findMany: vi.fn(async () => []) },
  auditLog: { findMany: vi.fn(async () => []) },
  // Nor a refund on any of them.
  refund: { findMany: vi.fn(async () => []) },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => null) }));

const { earningsFor } = await import("../t4-data");

const TUTOR = "tut_1";
const PERIOD_START = new Date("2026-01-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-02-01T00:00:00.000Z");

function rule(over: Partial<CommissionRuleInput> & { id: string }): CommissionRuleInput {
  return {
    scope: "global",
    refId: null,
    percentage: 20,
    flatFee: null,
    appliesTo: "tuition",
    priority: 10,
    effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
    effectiveTo: null,
    enabled: true,
    ...over,
  };
}

/**
 * Physics is cheaper to run, so a physics rule keeps less. Same priority as
 * the global rule, narrower scope — which is exactly how it wins, and why a
 * stray "physics" in the context is worth 5% of the row.
 */
const RULES: CommissionRuleInput[] = [
  rule({ id: "global-20" }),
  rule({ id: "physics-15", scope: "subject", refId: "physics", percentage: 15 }),
  rule({ id: "global-pkg-20", appliesTo: "package" }),
  rule({ id: "physics-pkg-15", scope: "subject", refId: "physics", percentage: 15, appliesTo: "package" }),
];

beforeEach(() => {
  vi.clearAllMocks();
  db.tutorLocation.findFirst.mockResolvedValue(null);
  db.payment.findMany.mockResolvedValue([]);
  db.ledgerEntry.findMany.mockResolvedValue([]);
  db.tuitionPackage.findMany.mockResolvedValue([]);
  db.teachingSession.findMany.mockResolvedValue([]);
  db.user.findMany.mockResolvedValue([{ id: "stu_1", firstName: "Aarav", lastName: "N", email: "a@x.test" }]);
});

const load = async () => {
  const { earnings, currency } = await earningsFor(TUTOR, PERIOD_START, PERIOD_END, "INR");
  return {
    earnings,
    ledger: buildEarningsLedger({ tutorId: TUTOR, earnings, rules: RULES, currency }),
  };
};

/** The admin run's line shape, written out rather than derived from the loader. */
const asStatement = (lines: readonly EarningLine[]) =>
  buildPayout({
    tutorId: TUTOR,
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    earnings: lines,
    rules: RULES,
  });

describe("a Payment whose note happens to name a subject", () => {
  beforeEach(() => {
    db.payment.findMany.mockResolvedValue([
      {
        id: "pay_1",
        amount: toMoney("2000.00"),
        currency: "INR",
        customerName: "Aarav's mum",
        studentId: "stu_1",
        paidAt: new Date("2026-01-10T06:30:00.000Z"),
        createdAt: new Date("2026-01-10T06:00:00.000Z"),
        // The whole bug in one string: free text a parent typed, which
        // `sameRef` matches against `refId: "physics"` case-insensitively.
        note: "Physics",
      },
    ]);
  });

  it("does not let the note reach the commission context", async () => {
    const { earnings } = await load();
    expect(earnings[0]!.subject).toBeNull();
    expect(earnings[0]!.label).toBe("Physics");
  });

  it("prices it on the global rule — 2000 × 20% = 400, not the physics rule's 300", async () => {
    const row = (await load()).ledger.rows[0]!;

    expect(row.ruleId).toBe("global-20");
    expect(row.commission.toFixed(2)).toBe("400.00");
    expect(row.net.toFixed(2)).toBe("1600.00");
  });

  it("still shows the note in the earnings table", async () => {
    // The note is worth reading — it is often the only thing that says what an
    // online payment was for. It just must not be worth money.
    expect((await load()).ledger.rows[0]!.subject).toBe("Physics");
  });

  it("would have been mispriced had the note landed in `subject`", async () => {
    // The anchor that stops the three assertions above passing vacuously. Feed
    // the ledger the shape this loader used to produce and the cheaper physics
    // rule wins: 300 instead of 400, on a row the statement paid 1600 for. A
    // hundred rupees a payment, in the tutor's favour on screen and nowhere
    // else, and only ever on payments whose note happened to name a subject.
    const { earnings } = await load();
    const old = buildEarningsLedger({
      tutorId: TUTOR,
      rules: RULES,
      earnings: earnings.map((earning) => ({ ...earning, subject: earning.label })),
    });

    expect(old.rows[0]!.ruleId).toBe("physics-15");
    expect(old.rows[0]!.commission.toFixed(2)).toBe("300.00");
  });

  it("agrees to the paisa with the statement the admin run would produce", async () => {
    const { ledger } = await load();

    // `payout-actions.ts` builds exactly this line for this Payment.
    const statement = asStatement([
      {
        id: "pay_1",
        earnedAt: new Date("2026-01-10T06:30:00.000Z"),
        gross: toMoney("2000.00"),
        citySlug: null,
        subject: null,
        appliesTo: "tuition",
      },
    ]);

    expect(reconcileWithPayout(ledger, statement)).toEqual([]);
  });
});

describe("a package delivery", () => {
  beforeEach(() => {
    db.ledgerEntry.findMany.mockResolvedValue([
      {
        refId: "pkg_chem",
        debit: toMoney("1000.00"),
        entryDate: new Date("2026-01-12T06:30:00.000Z"),
        txnId: "sess_cls_chem_d_1768200000000",
        currency: "INR",
      },
      {
        refId: "pkg_blank",
        debit: toMoney("1000.00"),
        entryDate: new Date("2026-01-13T06:30:00.000Z"),
        txnId: "sess_cls_blank_d_1768286400000",
        currency: "INR",
      },
    ]);
    db.tuitionPackage.findMany.mockResolvedValue([
      { id: "pkg_chem", subject: "chemistry", studentId: "stu_1", currency: "INR" },
      // A package booked before anyone filled the subject in. The class under
      // it has one, and that is all the row has to show.
      { id: "pkg_blank", subject: null, studentId: "stu_1", currency: "INR" },
    ]);
    db.teachingSession.findMany.mockResolvedValue([
      // Both classes were logged as physics. Only the PACKAGE decides the rate.
      { id: "cls_chem", subject: "physics", durationMinutes: 60, studentId: "stu_1", scheduledAt: new Date("2026-01-12T06:00:00.000Z") },
      { id: "cls_blank", subject: "Biology", durationMinutes: 90, studentId: "stu_1", scheduledAt: new Date("2026-01-13T06:00:00.000Z") },
    ]);
  });

  it("prices on the package's subject, which is the one the statement priced on", async () => {
    const rows = new Map((await load()).ledger.rows.map((row) => [row.id, row]));
    const chem = rows.get("sess_cls_chem_d_1768200000000")!;

    // 1000 × 20%, not the 150 the class's own "physics" would have taken.
    expect(chem.ruleId).toBe("global-pkg-20");
    expect(chem.commission.toFixed(2)).toBe("200.00");
    expect(chem.subject).toBe("chemistry");
  });

  it("falls back to the class's subject for display when the package has none", async () => {
    const rows = new Map((await load()).ledger.rows.map((row) => [row.id, row]));
    const blank = rows.get("sess_cls_blank_d_1768286400000")!;

    expect(blank.subject).toBe("Biology");
    expect(blank.durationMinutes).toBe(90);
    // Display only: the rate is still the package one.
    expect(blank.ruleId).toBe("global-pkg-20");
  });

  it("agrees to the paisa with the statement the admin run would produce", async () => {
    const { ledger } = await load();

    const statement = asStatement([
      {
        id: "sess_cls_chem_d_1768200000000",
        earnedAt: new Date("2026-01-12T06:30:00.000Z"),
        gross: toMoney("1000.00"),
        citySlug: null,
        subject: "chemistry",
        appliesTo: "package",
      },
      {
        id: "sess_cls_blank_d_1768286400000",
        earnedAt: new Date("2026-01-13T06:30:00.000Z"),
        gross: toMoney("1000.00"),
        citySlug: null,
        subject: null,
        appliesTo: "package",
      },
    ]);

    expect(reconcileWithPayout(ledger, statement)).toEqual([]);
    expect(ledger.totals.net.toFixed(2)).toBe("1600.00");
  });
});

describe("the context the ledger hands to the commission engine", () => {
  it("carries no field the payout run does not carry", async () => {
    db.payment.findMany.mockResolvedValue([
      {
        id: "pay_1",
        amount: toMoney("1000.00"),
        currency: "INR",
        customerName: "Aarav's mum",
        studentId: "stu_1",
        paidAt: new Date("2026-01-10T06:30:00.000Z"),
        createdAt: new Date("2026-01-10T06:00:00.000Z"),
        note: "Physics",
      },
    ]);
    db.tutorLocation.findFirst.mockResolvedValue({ citySlug: "gurgaon" });

    const [earning] = (await load()).earnings;

    // The five fields `resolveCommission` reads, and nothing else may be
    // allowed to stand in for one of them. `label` is deliberately not here.
    expect({
      citySlug: earning!.citySlug,
      subject: earning!.subject,
      appliesTo: earning!.appliesTo,
      earnedAt: earning!.earnedAt.toISOString(),
      gross: earning!.gross.toString(),
    }).toEqual({
      citySlug: "gurgaon",
      subject: null,
      appliesTo: "tuition",
      earnedAt: "2026-01-10T06:30:00.000Z",
      gross: "1000",
    });
  });
});
