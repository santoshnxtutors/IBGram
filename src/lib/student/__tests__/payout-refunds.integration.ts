import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Refunds against tutor payouts, on a real Postgres (the test database only:
 * the setup guard, then a `current_database()` check). Every row made here is
 * deleted in `afterAll`.
 *
 *   - Refunding never changes `Payment.status`, so the payout run and the
 *     tutor's earnings count each payment at what is left once its refunds
 *     (settled, or still on their way) are off, less any tax (`payoutAmounts`).
 *   - A package payment's refund comes back only out of the lessons not yet
 *     taught (`untaught` in payment-actions.ts), and takes the lessons it paid
 *     back off the package (`takeLessons`), so none of them can be taught: not
 *     after it, not while it waits on a lock, not while Razorpay sends it.
 */

const box = vi.hoisted(() => ({
  ctx: null as unknown,
  // Razorpay, when a case turns it on: its keys, and the refund call.
  keys: null as { keyId: string; keySecret: string } | null,
  razorpay: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("@/lib/notify", () => ({
  raiseNotification: async () => ({ created: 1, duplicates: 0, error: null }),
  escalationRecipients: async () => [],
}));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: async () => ({ created: 1, duplicates: 0, error: null }) }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: async () => undefined }));
vi.mock("@/lib/integrations/runtime", () => ({ razorpayKeys: async () => box.keys }));
vi.mock("@/lib/razorpay", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  razorpay: (...args: unknown[]) => box.razorpay(...args),
}));
vi.mock("@/lib/automation/emit", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitLowBalance: async () => undefined,
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => null }));
vi.mock("@/app/admin/_lib/access", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireConfirmed: async () => box.ctx,
  requireCapability: async () => box.ctx,
  can: async () => true,
}));

const { prisma } = await import("@/lib/db");
const { recordSessionDelivered, toStoredEntries } = await import("@/lib/money/ledger");
const { toMoney } = await import("@/lib/money/decimal");
const { postPaymentToLedger } = await import("@/lib/money/post-payment");
const { declineRefundAction, requestRefundAction, settleRefundAction } = await import("@/app/admin/_lib/payment-actions");
const { runPayoutsAction } = await import("@/app/admin/_lib/payout-actions");
const { earningsFor } = await import("@/app/(dashboard)/tutor/_lib/t4-data");
const { settleInvoicePayment } = await import("../invoice-payment");
const { consumeSessionAction, transferPackageAction } = await import("@/app/admin/_lib/package-actions");

const RUN = `rfit${Date.now().toString(36)}`;
const REASON = "integration test of refunds against payouts";
const FROM = new Date("2035-01-01T00:00:00.000Z");
const TO = new Date("2035-02-01T00:00:00.000Z");
const PAID = new Date("2035-01-10T10:00:00.000Z");
const ids = {
  users: [] as string[],
  staff: [] as string[],
  tutors: [] as string[],
  rules: [] as string[],
  payments: [] as string[],
  invoices: [] as string[],
  packages: [] as string[],
};
let seq = 0;
let studentId = "";
let staffId = "";
let tutorId = "";

async function payment(amount: string, paidAt = PAID, gatewayPaymentId: string | null = null) {
  seq += 1;
  const row = await prisma.payment.create({
    data: {
      gatewayPaymentId,
      orderId: `manual-${RUN}-${seq}`,
      status: "paid",
      amount,
      currency: "INR",
      customerName: "Refund Test",
      customerEmail: `${RUN}s@example.invalid`,
      customerPhone: "0000000000",
      studentId,
      tutorId,
      paymentMethod: "bank_transfer",
      bankReference: `${RUN}-ref-${seq}`,
      paidAt,
    },
  });
  ids.payments.push(row.id);
  return row;
}

/** A refund approved by somebody else, in `status`; settled through the real action when asked. */
async function refund(paymentId: string, amount: string, status: "approved" | "requested" | "settled") {
  const row = await prisma.refund.create({
    data: {
      paymentId,
      amount,
      currency: "INR",
      reason: "integration refund",
      requestedById: staffId,
      approvedById: status === "requested" ? null : staffId,
      status: status === "requested" ? "requested" : "approved",
    },
  });
  if (status === "settled") {
    expect(await settleRefundAction({ refundId: row.id, reference: `${RUN}-rtn-${row.id.slice(-6)}` })).toMatchObject({ ok: true });
  }
  return row.id;
}

/**
 * Twelve 1,000.00 lessons in March 2036, outside the payout period above,
 * `taught` of them delivered, and a refund of `amount` approved by somebody
 * else. Through Razorpay when it has a gateway payment id.
 */
async function plan12(taught: number, amount: string, gatewayPaymentId: string | null = null) {
  const plan = await payment("12000.00", new Date("2036-03-01T10:00:00.000Z"), gatewayPaymentId);
  const pkg = await prisma.tuitionPackage.create({
    data: { studentId, tutorId, sessionsTotal: 12, sessionsUsed: taught, ratePerSession: "1000.00", currency: "INR", status: "active", paymentId: plan.id },
    select: { id: true },
  });
  ids.packages.push(pkg.id);
  await postPaymentToLedger(plan.id);
  for (let lesson = 1; lesson <= taught; lesson += 1) {
    await prisma.ledgerEntry.createMany({
      data: toStoredEntries(
        recordSessionDelivered({ txnId: `${RUN}-${pkg.id}-s${lesson}`, packageId: pkg.id, rate: "1000.00", commission: "200.00", currency: "INR", entryDate: new Date("2036-03-05T10:00:00.000Z") }),
      ),
    });
  }
  return { plan, pkg: pkg.id, refundId: amount ? await refund(plan.id, amount, "approved") : "" };
}

/** What a payment and its package still hold in deferred revenue. */
async function deferredOf(paymentId: string, packageId: string) {
  const refunds = (await prisma.refund.findMany({ where: { paymentId } })).map((r) => r.id);
  const rows = await prisma.ledgerEntry.findMany({ where: { account: "deferred_revenue", refId: { in: [paymentId, packageId, ...refunds] } } });
  return rows.reduce((sum, row) => sum.plus(toMoney(row.credit)).minus(toMoney(row.debit)), toMoney(0)).toFixed(2);
}

/** A lesson taught on the package, recorded by staff. */
function deliver(packageId: string) {
  const form = new FormData();
  form.append("id", packageId);
  form.append("reason", REASON);
  return consumeSessionAction(form);
}

const lessonsOf = (packageId: string) =>
  prisma.tuitionPackage.findUniqueOrThrow({ where: { id: packageId }, select: { sessionsTotal: true, sessionsUsed: true, status: true } });

/** Hold a row lock from a third connection until `release()`; released in any case once `work` ends. */
async function holding<T>(query: Prisma.Sql, work: (release: () => Promise<void>) => Promise<T>): Promise<T> {
  const release = await hold(query);
  try {
    return await work(release);
  } finally {
    await release();
  }
}

async function hold(query: Prisma.Sql) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const ready = new Promise<void>((resolve) => (locked = resolve));
  const done = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw(query);
      locked();
      await released;
    },
    { timeout: 30_000 },
  );
  await ready;
  return async () => {
    release();
    await done.catch(() => undefined);
  };
}

/** Until `count` connections of this database wait on a lock. */
async function waiting(count: number) {
  for (let tick = 0; tick < 200; tick += 1) {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${count} connection(s) never waited on a lock`);
}

/** Each of the tutor's earnings in the period, by payment. */
const earned = async () =>
  Object.fromEntries((await earningsFor(tutorId, FROM, TO, "INR")).earnings.map((row) => [row.id, toMoney(row.gross).toFixed(2)]));

beforeAll(async () => {
  const [db] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  if (db?.db !== "ibgram_test") throw new Error(`refusing to run against ${db?.db}`);
  const busy = await prisma.payment.count({ where: { paidAt: { gte: FROM, lt: new Date("2037-01-01") } } });
  expect(busy).toBe(0);

  const user = async (suffix: string) => {
    const row = await prisma.user.create({
      data: { email: `${RUN}${suffix}@example.invalid`, username: `${RUN}${suffix}`, passwordHash: "x" },
      select: { id: true },
    });
    ids.users.push(row.id);
    return row.id;
  };
  studentId = await user("s");
  const staffUser = await user("st");
  const staff = await prisma.staffMember.create({ data: { userId: staffUser }, select: { id: true } });
  staffId = staff.id;
  ids.staff.push(staff.id);
  box.ctx = {
    staffId,
    userId: staffUser,
    username: RUN,
    email: null,
    level: "L4",
    capabilities: new Set(["payments.record", "money.approve", "money.view", "payouts.manage", "leads.refund"]),
    scopes: [],
    roleId: null,
    roleName: null,
    reach: { mode: "all", staffIds: [], teamIds: [] },
    impersonating: null,
    ip: null,
    userAgent: null,
    requestId: null,
  };
  const tutor = await prisma.tutor.create({
    data: { slug: `${RUN}-t`, displayName: "Refund Tutor", userId: await user("t"), payoutMethod: "manual" },
    select: { id: true },
  });
  tutorId = tutor.id;
  ids.tutors.push(tutor.id);
  // 20% for this tutor whatever else the database holds.
  for (const appliesTo of ["tuition", "package"]) {
    const rule = await prisma.commissionRule.create({
      data: {
        scope: "tutor",
        refId: tutorId,
        percentage: "20.00",
        appliesTo,
        priority: -50,
        effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
        enabled: true,
        note: RUN,
      },
      select: { id: true },
    });
    ids.rules.push(rule.id);
  }
});

afterAll(async () => {
  // A transfer's replacement too, made or not as a case expected.
  ids.packages.push(...(await prisma.tuitionPackage.findMany({ where: { paymentId: { in: ids.payments } }, select: { id: true } })).map((row) => row.id));
  const refundIds = (await prisma.refund.findMany({ where: { paymentId: { in: ids.payments } }, select: { id: true } })).map((r) => r.id);
  const payoutIds = (await prisma.payout.findMany({ where: { tutorId: { in: ids.tutors } }, select: { id: true } })).map((r) => r.id);
  const refs = [...ids.payments, ...ids.invoices, ...ids.packages, ...refundIds, ...payoutIds, ...ids.tutors];
  await prisma.ledgerEntry.deleteMany({ where: { refId: { in: refs } } });
  await prisma.auditLog.deleteMany({ where: { entityId: { in: [...refs, ...ids.rules] } } });
  await prisma.auditLog.deleteMany({ where: { actorId: { in: ids.users } } });
  await prisma.auditLog.deleteMany({ where: { metadata: { path: ["actorUsername"], equals: RUN } } });
  await prisma.refund.deleteMany({ where: { id: { in: refundIds } } });
  await prisma.invoice.deleteMany({ where: { id: { in: ids.invoices } } });
  await prisma.payout.deleteMany({ where: { id: { in: payoutIds } } });
  await prisma.tuitionPackage.deleteMany({ where: { id: { in: ids.packages } } });
  await prisma.payment.deleteMany({ where: { id: { in: ids.payments } } });
  await prisma.commissionRule.deleteMany({ where: { id: { in: ids.rules } } });
  await prisma.tutor.deleteMany({ where: { id: { in: ids.tutors } } });
  await prisma.staffMember.deleteMany({ where: { id: { in: ids.staff } } });
  await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
  const left = {
    payments: await prisma.payment.count({ where: { customerEmail: `${RUN}s@example.invalid` } }),
    ledger: await prisma.ledgerEntry.count({ where: { refId: { in: refs } } }),
    ledgerLater: await prisma.ledgerEntry.count({ where: { entryDate: { gte: FROM, lt: new Date("2037-01-01") } } }),
    audit: await prisma.auditLog.count({
      where: { OR: [{ entityId: { in: refs } }, { actorId: { in: ids.users } }, { metadata: { path: ["actorUsername"], equals: RUN } }] },
    }),
    refunds: await prisma.refund.count({ where: { id: { in: refundIds } } }),
    payouts: await prisma.payout.count({ where: { tutorId: { in: ids.tutors } } }),
    rules: await prisma.commissionRule.count({ where: { note: RUN } }),
    users: await prisma.user.count({ where: { username: { startsWith: RUN } } }),
  };
  await prisma.$disconnect();
  expect(left).toEqual({ payments: 0, ledger: 0, ledgerLater: 0, audit: 0, refunds: 0, payouts: 0, rules: 0, users: 0 });
});

describe("the payout run and the tutor's earnings, after refunds", () => {
  it("count each payment at what is left once its refunds are off", async () => {
    const full = await payment("1000.00");
    const part = await payment("2000.00");
    const flight = await payment("1000.00");
    const asked = await payment("1000.00");
    const taxed = await payment("1180.00");
    for (const row of [full, part, flight, asked, taxed]) await postPaymentToLedger(row.id);
    // 1,180.00 paid an invoice of 1,000.00 + 180.00 tax.
    seq += 1;
    const invoice = await prisma.invoice.create({
      data: { number: `${RUN.toUpperCase()}-${seq}`, kind: "tuition", studentId, tutorId, paymentId: taxed.id, amount: "1000.00", tax: "180.00", currency: "INR", status: "issued" },
    });
    ids.invoices.push(invoice.id);
    expect(await settleInvoicePayment(taxed.orderId)).toBe("settled");

    await refund(full.id, "1000.00", "settled");
    await refund(part.id, "500.00", "settled");
    await refund(flight.id, "400.00", "approved");
    const pending = await refund(asked.id, "250.00", "requested");
    await refund(taxed.id, "590.00", "settled");
    // The taxed refund took its share of tax back: 180 x 590 / 1,180.
    const taxBack = await prisma.ledgerEntry.findMany({ where: { refType: "Refund", account: "tax", refId: { in: (await prisma.refund.findMany({ where: { paymentId: taxed.id } })).map((r) => r.id) } } });
    expect(taxBack.map((row) => toMoney(row.debit).toFixed(2))).toEqual(["90.00"]);

    // The payment refunded in full is not there at all.
    expect(await earned()).toEqual({ [part.id]: "1500.00", [flight.id]: "600.00", [asked.id]: "750.00", [taxed.id]: "500.00" });

    // Declined: the money stays, and counts in full again.
    expect(await declineRefundAction({ refundId: pending, reason: REASON })).toMatchObject({ ok: true });
    expect(await earned()).toEqual({ [part.id]: "1500.00", [flight.id]: "600.00", [asked.id]: "1000.00", [taxed.id]: "500.00" });

    const form = new FormData();
    form.append("periodStart", "2035-01-01");
    form.append("periodEnd", "2035-02-01");
    expect(await runPayoutsAction(form)).toMatchObject({ ok: true });
    const statement = await prisma.payout.findFirstOrThrow({ where: { tutorId, periodStart: FROM, periodEnd: TO } });
    // 1,500.00 + 600.00 + 1,000.00 + 500.00 at 20%; the payment refunded in full is not on it.
    expect({
      gross: toMoney(statement.grossAmount).toFixed(2),
      commission: toMoney(statement.commission).toFixed(2),
      net: toMoney(statement.netAmount).toFixed(2),
      sessions: statement.sessionCount,
    }).toEqual({ gross: "3600.00", commission: "720.00", net: "2880.00", sessions: 4 });

    // What the full refund left of that payment in the tutor's payable: nothing.
    const fullRefund = (await prisma.refund.findFirstOrThrow({ where: { paymentId: full.id } })).id;
    const payable = await prisma.ledgerEntry.findMany({ where: { account: "tutor_payable", refId: { in: [full.id, fullRefund] } } });
    expect(payable.reduce((sum, row) => sum.plus(toMoney(row.credit)).minus(toMoney(row.debit)), toMoney(0)).toFixed(2)).toBe("0.00");
  });
});

describe("a package payment's refund", () => {
  it("comes back only out of the lessons not yet taught", async () => {
    // Twelve 1,000.00 lessons, outside the payout period above.
    const plan = await payment("12000.00", new Date("2036-03-01T10:00:00.000Z"));
    const pkg = await prisma.tuitionPackage.create({
      data: { studentId, tutorId, sessionsTotal: 12, sessionsUsed: 3, ratePerSession: "1000.00", currency: "INR", status: "active", paymentId: plan.id },
      select: { id: true },
    });
    ids.packages.push(pkg.id);
    await postPaymentToLedger(plan.id);
    for (const lesson of [1, 2, 3]) {
      await prisma.ledgerEntry.createMany({
        data: toStoredEntries(
          recordSessionDelivered({ txnId: `${RUN}-s${lesson}`, packageId: pkg.id, rate: "1000.00", commission: "200.00", currency: "INR", entryDate: new Date("2036-03-05T10:00:00.000Z") }),
        ),
      });
    }

    const refused = await requestRefundAction({ paymentId: plan.id, amount: "12000.00", reason: REASON });
    expect(refused).toEqual({
      ok: false,
      error: `Only ₹9,000.00 of ${plan.orderId} is still held for lessons not yet taught, so ₹12,000.00 cannot come back: a lesson already taught stays the tutor's. Request no more than ₹9,000.00.`,
    });

    // Approved for all of it anyway (asked before the lessons were taught): settling refuses it.
    const whole = await refund(plan.id, "12000.00", "approved");
    expect(await settleRefundAction({ refundId: whole, reference: `${RUN}-rtn-whole` })).toMatchObject({
      ok: false,
      error: expect.stringContaining("is still held for lessons not yet taught, and this refund would take ₹12,000.00 out of it"),
    });
    expect(await prisma.refund.findUniqueOrThrow({ where: { id: whole } })).toMatchObject({ status: "failed" });

    expect(await requestRefundAction({ paymentId: plan.id, amount: "9000.00", reason: REASON })).toMatchObject({ ok: true });
    const rest = (await prisma.refund.findFirstOrThrow({ where: { paymentId: plan.id, status: "requested" } })).id;
    await prisma.refund.update({ where: { id: rest }, data: { status: "approved", approvedById: staffId } });
    expect(await settleRefundAction({ refundId: rest, reference: `${RUN}-rtn-rest` })).toMatchObject({ ok: true });

    expect(await deferredOf(plan.id, pkg.id)).toBe("0.00");

    // The nine lessons it paid back are gone: none can be taught, and nothing goes below zero.
    expect(await lessonsOf(pkg.id)).toEqual({ sessionsTotal: 3, sessionsUsed: 3, status: "cancelled" });
    expect(await deliver(pkg.id)).toEqual({ ok: false, error: "This package is cancelled, so no session can be drawn from it." });
    expect(await deferredOf(plan.id, pkg.id)).toBe("0.00");
  });

  it("keeps the lessons a partial refund did not pay for, and only those", async () => {
    const { plan, pkg, refundId } = await plan12(3, "4500.00");

    expect(await settleRefundAction({ refundId, reference: `${RUN}-rtn-part` })).toEqual({
      ok: true,
      message: "₹4,500.00 returned — ₹4,500.00 out of the package's lessons not yet taught. 5 lessons came off the package; 4 still to teach.",
    });
    expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 7, sessionsUsed: 3, status: "active" });
    for (const left of [3, 2, 1]) expect(await deliver(pkg)).toEqual({ ok: true, message: `Session ${7 - left} recorded. ${left} left.` });
    expect(await deliver(pkg)).toEqual({ ok: true, message: "Session 7 recorded. The package is now used up." });
    expect(await deliver(pkg)).toMatchObject({ ok: false });
    // Four lessons taught on the 4,500.00 left: 500.00 over, never below zero.
    expect(await deferredOf(plan.id, pkg)).toBe("500.00");
  });
});

describe("a lesson taught while a package refund is settling", () => {
  it("cannot be taught on the refunded money when the settle waits on the package row", async () => {
    const { plan, pkg, refundId } = await plan12(3, "9000.00");
    const [settled, lesson] = await holding(Prisma.sql`SELECT id FROM "TuitionPackage" WHERE id = ${pkg} FOR UPDATE`, async (release) => {
      const settling = settleRefundAction({ refundId, reference: `${RUN}-rtn-row` });
      await waiting(1);
      const teaching = deliver(pkg);
      await waiting(2);
      await release();
      return Promise.all([settling, teaching]);
    });

    // Whichever had the row first, the other found it changed: never both, never below zero.
    expect([settled.ok, lesson.ok].filter(Boolean)).toHaveLength(1);
    if (settled.ok) {
      expect(lesson).toMatchObject({ ok: false });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 3, sessionsUsed: 3, status: "cancelled" });
      expect(await deferredOf(plan.id, pkg)).toBe("0.00");
    } else {
      expect(settled).toMatchObject({ ok: false, error: expect.stringContaining("this refund would take ₹9,000.00 out of it") });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 12, sessionsUsed: 4, status: "active" });
      expect(await deferredOf(plan.id, pkg)).toBe("8000.00");
    }
  });

  it("cannot be taught on the refunded money when the settle waits on the refund row", async () => {
    const { plan, pkg, refundId } = await plan12(3, "9000.00");
    // The lock the settle used to read past: its lessons are held by then, so the lesson waits and finds them gone.
    const [settled, lesson] = await holding(Prisma.sql`SELECT id FROM "Refund" WHERE id = ${refundId} FOR UPDATE`, async (release) => {
      const settling = settleRefundAction({ refundId, reference: `${RUN}-rtn-ref` });
      await waiting(1);
      const teaching = deliver(pkg);
      await waiting(2);
      await release();
      return Promise.all([settling, teaching]);
    });

    expect(settled).toMatchObject({ ok: true });
    expect(lesson).toEqual({
      ok: false,
      error: "This package changed while you were looking at it — somebody else recorded a session, or it ran out. Reload and check before recording again.",
    });
    expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 3, sessionsUsed: 3, status: "cancelled" });
    expect(await deferredOf(plan.id, pkg)).toBe("0.00");
  });

  it("cannot be taught while Razorpay is sending it, and gets its lessons back if Razorpay refuses", async () => {
    box.keys = { keyId: "rzp_test_x", keySecret: "x" };
    try {
      const { plan, pkg, refundId } = await plan12(3, "9000.00", `pay_${RUN}_send`);
      let send!: (answer: { id: string }) => void;
      box.razorpay.mockImplementationOnce(() => new Promise((resolve) => (send = resolve)));
      const settling = settleRefundAction({ refundId });
      for (let tick = 0; tick < 200 && box.razorpay.mock.calls.length === 0; tick += 1) await new Promise((r) => setTimeout(r, 25));

      // Mid-call: claimed, and its lessons already off the package.
      expect(await prisma.refund.findUniqueOrThrow({ where: { id: refundId } })).toMatchObject({ status: "processing" });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 3, sessionsUsed: 3, status: "cancelled" });
      expect(await deliver(pkg)).toEqual({ ok: false, error: "This package is cancelled, so no session can be drawn from it." });
      // And a second settle cannot send it too.
      expect(await settleRefundAction({ refundId })).toEqual({
        ok: false,
        error: "This refund is being sent to Razorpay right now. Reload in a few minutes to see how it went.",
      });

      send({ id: `rfnd_${RUN}_send` });
      expect(await settling).toMatchObject({ ok: true });
      expect(await prisma.refund.findUniqueOrThrow({ where: { id: refundId } })).toMatchObject({ status: "settled", gatewayRefundId: `rfnd_${RUN}_send` });
      expect(await deferredOf(plan.id, pkg)).toBe("0.00");

      // Refused by Razorpay: marked failed, and the lessons it held go back to be taught.
      const refused = await plan12(3, "9000.00", `pay_${RUN}_refused`);
      box.razorpay.mockRejectedValueOnce(new Error("The amount exceeds the refundable balance"));
      expect(await settleRefundAction({ refundId: refused.refundId })).toEqual({
        ok: false,
        error: "Razorpay refused the refund: The amount exceeds the refundable balance",
      });
      expect(await prisma.refund.findUniqueOrThrow({ where: { id: refused.refundId } })).toMatchObject({ status: "failed" });
      expect(await lessonsOf(refused.pkg)).toEqual({ sessionsTotal: 12, sessionsUsed: 3, status: "active" });
      expect(await deliver(refused.pkg)).toEqual({ ok: true, message: "Session 4 recorded. 8 left." });
      expect(await deferredOf(refused.plan.id, refused.pkg)).toBe("8000.00");
    } finally {
      box.keys = null;
    }
  });
});

describe("a package refund racing another refund or a transfer", () => {
  it("gives back only the lessons still paid for when Razorpay refuses a refund another one settled behind", async () => {
    box.keys = { keyId: "rzp_test_x", keySecret: "x" };
    try {
      // Two 4,500.00 refunds of a twelve-lesson plan with three taught.
      const { plan, pkg, refundId: first } = await plan12(3, "4500.00", `pay_${RUN}_two`);
      const second = await refund(plan.id, "4500.00", "approved");
      let refuse!: (error: Error) => void;
      box.razorpay.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
      const calls = box.razorpay.mock.calls.length;
      const sending = settleRefundAction({ refundId: first });
      for (let tick = 0; tick < 200 && box.razorpay.mock.calls.length === calls; tick += 1) await new Promise((r) => setTimeout(r, 25));
      // The first holds five lessons (4.5, rounded up) while Razorpay has it.
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 7, sessionsUsed: 3, status: "active" });

      // The second, counting the first ahead of it, takes the last four and settles.
      box.razorpay.mockResolvedValueOnce({ id: `rfnd_${RUN}_two` });
      expect(await settleRefundAction({ refundId: second })).toMatchObject({ ok: true });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 3, sessionsUsed: 3, status: "cancelled" });

      // Razorpay refuses the first: 4,500.00 is still held, which pays for four lessons, not five.
      refuse(new Error("The amount exceeds the refundable balance"));
      expect(await sending).toEqual({ ok: false, error: "Razorpay refused the refund: The amount exceeds the refundable balance" });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 7, sessionsUsed: 3, status: "active" });
      for (let lesson = 0; lesson < 4; lesson += 1) expect(await deliver(pkg)).toMatchObject({ ok: true });
      expect(await deliver(pkg)).toMatchObject({ ok: false });
      expect(await deferredOf(plan.id, pkg)).toBe("500.00");
    } finally {
      box.keys = null;
    }
  });

  /** Start a Razorpay send of `refundId` that hangs until the returned `refuse` or `send` is called. */
  async function sendHanging(refundId: string) {
    let refuse!: (error: Error) => void;
    let send!: (answer: { id: string }) => void;
    box.razorpay.mockImplementationOnce(() => new Promise((resolve, reject) => ((refuse = reject), (send = resolve))));
    const calls = box.razorpay.mock.calls.length;
    const sending = settleRefundAction({ refundId });
    for (let tick = 0; tick < 200 && box.razorpay.mock.calls.length === calls; tick += 1) await new Promise((r) => setTimeout(r, 25));
    return {
      sending,
      refuse: () => refuse(new Error("The amount exceeds the refundable balance")),
      send: (id: string) => send({ id }),
    };
  }

  it("reopens a package used up while Razorpay had the refund, when Razorpay refuses it", async () => {
    box.keys = { keyId: "rzp_test_x", keySecret: "x" };
    try {
      const { plan, pkg, refundId } = await plan12(3, "4500.00", `pay_${RUN}_used`);
      const { sending, refuse } = await sendHanging(refundId);
      for (let lesson = 0; lesson < 4; lesson += 1) expect(await deliver(pkg)).toMatchObject({ ok: true });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 7, sessionsUsed: 7, status: "exhausted" });

      refuse();
      expect(await sending).toMatchObject({ ok: false });
      // 5,000.00 still held pays for five more lessons.
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 12, sessionsUsed: 7, status: "active" });
      expect(await deliver(pkg)).toMatchObject({ ok: true });
      expect(await deferredOf(plan.id, pkg)).toBe("4000.00");
    } finally {
      box.keys = null;
    }
  });

  it("gives nothing back once a student's own refund gave the package up", async () => {
    box.keys = { keyId: "rzp_test_x", keySecret: "x" };
    try {
      const { plan, pkg, refundId: staff } = await plan12(2, "1000.00", `pay_${RUN}_gaveup`);
      const { sending, refuse } = await sendHanging(staff);
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 11, sessionsUsed: 2, status: "active" });

      const own = await prisma.refund.create({
        data: { paymentId: plan.id, amount: "9000.00", currency: "INR", reason: "the student's own request", source: "student", requestedById: staffId, approvedById: staffId, status: "approved" },
        select: { id: true },
      });
      box.razorpay.mockResolvedValueOnce({ id: `rfnd_${RUN}_gaveup` });
      expect(await settleRefundAction({ refundId: own.id })).toMatchObject({ ok: true });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 2, sessionsUsed: 2, status: "cancelled" });

      refuse();
      expect(await sending).toMatchObject({ ok: false });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 2, sessionsUsed: 2, status: "cancelled" });
      expect(await deferredOf(plan.id, pkg)).toBe("1000.00");
      // Sent again, it pays the 1,000.00 back, and nothing is left held.
      box.razorpay.mockResolvedValueOnce({ id: `rfnd_${RUN}_gaveup2` });
      expect(await settleRefundAction({ refundId: staff })).toMatchObject({ ok: true });
      expect(await deferredOf(plan.id, pkg)).toBe("0.00");
    } finally {
      box.keys = null;
    }
  });

  it("gives nothing back while a student's own refund that took every lesson is still on its way", async () => {
    box.keys = { keyId: "rzp_test_x", keySecret: "x" };
    try {
      const { plan, pkg, refundId: staff } = await plan12(2, "1000.00", `pay_${RUN}_ownout`);
      const first = await sendHanging(staff);
      const own = await prisma.refund.create({
        data: { paymentId: plan.id, amount: "9000.00", currency: "INR", reason: "the student's own request", source: "student", requestedById: staffId, approvedById: staffId, status: "approved" },
        select: { id: true },
      });
      const second = await sendHanging(own.id);
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 2, sessionsUsed: 2, status: "cancelled" });

      // The staff refund is refused while the student's is still out: the package stays given up.
      first.refuse();
      expect(await first.sending).toMatchObject({ ok: false });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 2, sessionsUsed: 2, status: "cancelled" });
      second.send(`rfnd_${RUN}_ownout`);
      expect(await second.sending).toMatchObject({ ok: true });
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 2, sessionsUsed: 2, status: "cancelled" });
      expect(await deferredOf(plan.id, pkg)).toBe("1000.00");
    } finally {
      box.keys = null;
    }
  });

  it("refuses a transfer while a refund of the payment is being sent", async () => {
    box.keys = { keyId: "rzp_test_x", keySecret: "x" };
    try {
      const { plan, pkg, refundId } = await plan12(3, "4500.00", `pay_${RUN}_movesend`);
      const { sending, refuse } = await sendHanging(refundId);
      const other = await prisma.user.create({
        data: { email: `${RUN}s3@example.invalid`, username: `${RUN}s3`, passwordHash: "x" },
        select: { id: true },
      });
      ids.users.push(other.id);
      const form = new FormData();
      form.append("id", pkg);
      form.append("toStudentId", other.id);
      form.append("reason", REASON);

      expect(await transferPackageAction(form)).toEqual({
        ok: false,
        error: "A refund of this package's payment is being sent to Razorpay. Transfer it once that refund has settled or failed. If it has shown as being sent for more than 15 minutes, press Retry settlement on it first.",
      });
      refuse();
      await sending;
      expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 12, sessionsUsed: 3, status: "active" });
      expect(await prisma.tuitionPackage.count({ where: { paymentId: plan.id } })).toBe(1);
      expect(await deferredOf(plan.id, pkg)).toBe("9000.00");
    } finally {
      box.keys = null;
    }
  });

  it("refuses a lesson whose package total moved while it waited, rather than write a status worked out from the old one", async () => {
    const { pkg } = await plan12(6, "");
    await prisma.tuitionPackage.update({ where: { id: pkg }, data: { sessionsTotal: 7 } });
    // Another writer raises the total (a refund given back, a top-up) while the lesson that read 7/6 waits.
    const lesson = await holding(Prisma.sql`UPDATE "TuitionPackage" SET "sessionsTotal" = 12 WHERE id = ${pkg} RETURNING id`, async (release) => {
      const teaching = deliver(pkg);
      await waiting(1);
      await release();
      return teaching;
    });

    expect(lesson).toEqual({
      ok: false,
      error: "This package changed while you were looking at it — somebody else recorded a session, or it ran out. Reload and check before recording again.",
    });
    expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 12, sessionsUsed: 6, status: "active" });
    expect(await deliver(pkg)).toEqual({ ok: true, message: "Session 7 recorded. 5 left." });
  });

  it("refuses a transfer that read the package before a refund took lessons off it", async () => {
    const { plan, pkg, refundId } = await plan12(3, "4500.00");
    const other = await prisma.user.create({
      data: { email: `${RUN}s2@example.invalid`, username: `${RUN}s2`, passwordHash: "x" },
      select: { id: true },
    });
    ids.users.push(other.id);
    const form = new FormData();
    form.append("id", pkg);
    form.append("toStudentId", other.id);
    form.append("reason", REASON);

    // The settle holds the package row and waits on the refund row; the transfer reads 12/3 and waits on the package.
    const [settled, moved] = await holding(Prisma.sql`SELECT id FROM "Refund" WHERE id = ${refundId} FOR UPDATE`, async (release) => {
      const settling = settleRefundAction({ refundId, reference: `${RUN}-rtn-move` });
      await waiting(1);
      const moving = transferPackageAction(form);
      await waiting(2);
      await release();
      return Promise.all([settling, moving]);
    });
    ids.packages.push(
      ...(await prisma.tuitionPackage.findMany({ where: { paymentId: plan.id, id: { not: pkg } }, select: { id: true } })).map((row) => row.id),
    );

    expect(settled).toMatchObject({ ok: true });
    expect(moved).toEqual({
      ok: false,
      error: "This package changed while you were looking at it — it may already have been transferred. Reload and check.",
    });
    expect(await lessonsOf(pkg)).toEqual({ sessionsTotal: 7, sessionsUsed: 3, status: "active" });
    expect(await prisma.tuitionPackage.count({ where: { paymentId: plan.id } })).toBe(1);
  });
});
