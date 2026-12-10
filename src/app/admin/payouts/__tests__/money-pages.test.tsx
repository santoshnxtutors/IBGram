import { Prisma } from "@prisma/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * The three money surfaces, RENDERED.
 *
 * A typecheck proves they compile; it proves nothing about whether they draw.
 * Two pages shipped broken earlier in this rebuild — one throwing on every
 * open, one fetching a backend that no longer existed — and both were found by
 * a human looking at a screen. So these are rendered here and asserted on
 * their markup.
 *
 * Four properties no other test reaches:
 *
 *   1. **Amounts render as money**, formatted once on the server. A page that
 *      prints `[object Object]` for a Decimal is a page nobody can read.
 *   2. **Every Ledger column declares a width.** `data-fixed="1"` appears only
 *      when the surface budgeted all of them; a partial budget crushes columns
 *      to nothing and wraps a button one letter per line. That shipped once.
 *   3. **A statement shows the rule that priced each line**, which is the only
 *      answer to "why is my payout this figure?".
 *   4. **A missing table degrades to a sentence naming the migration**, not a
 *      500 — the Phase 5 migration has not run everywhere.
 */

const db = vi.hoisted(() => ({
  payout: { findMany: vi.fn(), findUnique: vi.fn() },
  refund: { findMany: vi.fn() },
  commissionRule: { findMany: vi.fn() },
  payment: { findMany: vi.fn() },
  tutorLocation: { findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  ledgerEntry: { findMany: vi.fn(), createMany: vi.fn() },
  // The approvals queue's late-start flag (phase14).
  teachingSession: { findMany: vi.fn(async () => []) },
  // The statement's payee panel (payout-payee.ts): where the money goes.
  tutor: { findUnique: vi.fn(async () => null) },
  tutorBankAccount: { findUnique: vi.fn(async () => null) },
  // paidPaymentsIn reads the payout holds on orphaned card payments.
  auditLog: { findMany: vi.fn(async () => []) },
  invoice: { findMany: vi.fn(async () => []) },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "staff-1", username: "asha" })),
  requireConfirmed: vi.fn(async () => ({ staffId: "staff-1", username: "asha" })),
  // The commission page draws its write forms only for money.approve.
  can: vi.fn(async () => true),
  AccessDeniedError: class extends Error {},
  isMissingTableError: (error: unknown) => (error as { code?: string })?.code === "P2021",
}));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: vi.fn(),
  AuditRequiredError: class extends Error {},
}));

/**
 * `renderToString` mounts no app router, so every client component calling
 * `useRouter` throws "invariant expected app router to be mounted" — the run
 * form and both decision controls. Mocked at the router rather than component
 * by component, so stubbing does not also stub the parts under test.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/payouts",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const PayoutsPage = (await import("../page")).default;
const ApprovalsPage = (await import("../../approvals/page")).default;
const CommissionPage = (await import("../../system/commission/page")).default;
const { defaultPeriod } = await import("../period");

const START = new Date("2026-10-01T00:00:00.000Z");
const END = new Date("2026-11-01T00:00:00.000Z");

function payoutRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "payout-1",
    tutorId: "tutor-1",
    periodStart: START,
    periodEnd: END,
    grossAmount: new Prisma.Decimal("3500.00"),
    commission: new Prisma.Decimal("700.00"),
    netAmount: new Prisma.Decimal("2800.00"),
    currency: "INR",
    sessionCount: 2,
    status: "draft",
    method: "bank",
    reference: null,
    approvedAt: null,
    paidAt: null,
    createdAt: new Date("2026-11-01T06:00:00.000Z"),
    updatedAt: new Date("2026-11-01T06:00:00.000Z"),
    tutor: { displayName: "Ajay Vatsyayan" },
    ...overrides,
  };
}

function commissionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "rule-global",
    scope: "global",
    refId: null,
    percentage: new Prisma.Decimal("20"),
    flatFee: null,
    appliesTo: "tuition",
    priority: 100,
    effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
    effectiveTo: null,
    enabled: true,
    note: "House rate agreed at launch",
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

/** React writes `<!-- -->` between adjacent text children. */
async function render(element: Promise<React.ReactElement> | React.ReactElement): Promise<string> {
  return renderToString(await element).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  vi.clearAllMocks();
  db.payout.findMany.mockResolvedValue([payoutRow()]);
  db.payout.findUnique.mockResolvedValue(payoutRow());
  db.refund.findMany.mockResolvedValue([]);
  db.commissionRule.findMany.mockResolvedValue([commissionRow()]);
  db.payment.findMany.mockResolvedValue([
    {
      id: "pay-1",
      tutorId: "tutor-1",
      amount: new Prisma.Decimal("1500.00"),
      currency: "INR",
      paidAt: new Date("2026-10-05T10:00:00.000Z"),
      createdAt: new Date("2026-10-05T10:00:00.000Z"),
    },
    {
      id: "pay-2",
      tutorId: "tutor-1",
      amount: new Prisma.Decimal("2000.00"),
      currency: "INR",
      paidAt: new Date("2026-10-20T10:00:00.000Z"),
      createdAt: new Date("2026-10-20T10:00:00.000Z"),
    },
  ]);
  // Delivered package sessions are a second earnings source for a payout:
  // recordSessionDelivered credits tutor_payable, so the tutor is owed for
  // them even though no Payment row exists in the period. Defaulted to empty
  // so the payment-only specs below read unchanged.
  db.tuitionPackage.findMany.mockResolvedValue([]);
  // Package earnings are now read from the LEDGER, not from TuitionPackage.
  // `recordSessionDelivered` writes one dated group per delivered session, so
  // the deferred-revenue debits are the authoritative record of what was
  // taught and when — `updatedAt` re-dated on any write and `sessionsUsed` is
  // cumulative, which overpaid a tutor every period after the first.
  db.ledgerEntry.findMany.mockResolvedValue([]);
  db.tutorLocation.findMany.mockResolvedValue([]);
});

describe("the payouts page renders", () => {
  it("draws the statements with money formatted once, on the server", async () => {
    const html = await render(PayoutsPage({ searchParams: Promise.resolve({}) }));

    expect(html).toContain("Payouts");
    expect(html).toContain("Ajay Vatsyayan");
    expect(html).toContain("₹2,800.00");
    expect(html).toContain("Awaiting payment");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("[object Object]");
  });

  it("budgets every column, so the table lays out fixed", async () => {
    const html = await render(PayoutsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('data-fixed="1"');
  });

  it("offers approval behind a dialog, never as a bare click", async () => {
    const html = await render(PayoutsPage({ searchParams: Promise.resolve({}) }));
    // The ellipsis is the convention for "this opens something".
    expect(html).toContain("Approve…");
  });

  it("shows the statement's lines and the rule that priced each one", async () => {
    const html = await render(PayoutsPage({ searchParams: Promise.resolve({ statement: "payout-1" }) }));

    expect(html).toContain("Priced by");
    expect(html).toContain("global rule");
    expect(html).toContain("20.00%");
    expect(html).toContain("₹1,200.00");
    expect(html).toContain("₹1,600.00");
  });

  it("degrades to a message when the migration has not run", async () => {
    db.payout.findMany.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const html = await render(PayoutsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Phase 5 migration");
    expect(html).not.toContain("NaN");
  });

  it("explains itself when there are no statements", async () => {
    db.payout.findMany.mockResolvedValue([]);
    const html = await render(PayoutsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("No statements yet");
  });

  it("defaults the run period to last calendar month, end exclusive", () => {
    // 11 Nov 2026 -> 1 Oct to 1 Nov. The exclusive end is what stops two
    // periods both claiming a session on the boundary.
    expect(defaultPeriod(new Date("2026-11-11T00:00:00.000Z"))).toEqual({
      start: "2026-10-01",
      end: "2026-11-01",
    });
    // Across a year boundary, where an off-by-one month is easiest to write.
    expect(defaultPeriod(new Date("2026-01-09T00:00:00.000Z"))).toEqual({
      start: "2025-12-01",
      end: "2026-01-01",
    });
  });
});

describe("the approvals queue renders", () => {
  it("lists a pending refund and a draft payout in one queue", async () => {
    db.refund.findMany.mockResolvedValue([
      {
        id: "refund-1",
        amount: new Prisma.Decimal("1200.00"),
        currency: "INR",
        reason: "Student moved city after two sessions",
        createdAt: new Date("2026-10-30T06:00:00.000Z"),
        payment: { customerName: "Priya Menon", orderId: "order_123" },
        requestedBy: { user: { username: "asha" } },
      },
    ]);

    const html = await render(ApprovalsPage());

    expect(html).toContain("Approvals");
    expect(html).toContain("Priya Menon");
    expect(html).toContain("₹1,200.00");
    expect(html).toContain("Ajay Vatsyayan");
    expect(html).toContain("₹2,800.00");
    // Both decisions must be reachable from here, or the queue is decoration.
    expect(html).toContain("Approve…");
    expect(html).toContain("Decline…");
    // 1,200.00 + 2,800.00 = 4,000.00 held up.
    expect(html).toContain("₹4,000.00");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("[object Object]");
  });

  it("reads as a success state when nothing is waiting", async () => {
    db.payout.findMany.mockResolvedValue([]);
    const html = await render(ApprovalsPage());
    expect(html).toContain("Nothing waiting");
  });

  it("degrades to a message when the migration has not run", async () => {
    db.refund.findMany.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const html = await render(ApprovalsPage());
    expect(html).toContain("Phase 5 migration");
  });
});

describe("the commission console renders", () => {
  it("draws the ladder with each rate as a Decimal string", async () => {
    const html = await render(CommissionPage());

    expect(html).toContain("Commission rules");
    expect(html).toContain("20.00%");
    expect(html).toContain("House rate agreed at launch");
    expect(html).toContain("Everyone");
    expect(html).toContain("What rate would this earn?");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("[object Object]");
  });

  it("shouts when no open-ended global rule is live", async () => {
    // The fallback is then a constant in the code that nobody on this screen
    // can see or change, which is the one state worth a red banner.
    db.commissionRule.findMany.mockResolvedValue([
      commissionRow({ id: "rule-city", scope: "city", refId: "gurgaon" }),
    ]);
    const html = await render(CommissionPage());
    expect(html).toContain("MISSING");
    expect(html).toContain("house default");
  });

  it("degrades to a message when the migration has not run", async () => {
    db.commissionRule.findMany.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const html = await render(CommissionPage());
    expect(html).toContain("Phase 5 migration");
  });
});
