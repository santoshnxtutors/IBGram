import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@prisma/client";

import { toMoney } from "@/lib/money/decimal";

/**
 * `loadStudentInvoice` is the loader behind `/student/payments/invoices/[id]/`,
 * which is now the ONLY way a student gets an invoice document —
 * `Invoice.pdfUrl` was retired because nothing in the repo ever wrote it.
 *
 * Prisma is replaced so the three things that matter can be checked without a
 * database: that the query is scoped to the viewer, that a missing table and a
 * missing row are different answers, and that the money never becomes a float
 * on its way to the sheet.
 */
const db = {
  invoice: { findFirst: vi.fn(), findMany: vi.fn() },
  tuitionPackage: { findMany: vi.fn() },
  payment: { findMany: vi.fn() },
  resOrder: { findMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { loadStudentInvoice, loadStudentMoney, onlinePayRefusal, payableOnline } = await import("../payments");

/** What Prisma throws when the Phase 5 migration has not run here. */
function missingTable() {
  return new Prisma.PrismaClientKnownRequestError("The table `Invoice` does not exist", {
    code: "P2021",
    clientVersion: "6.19.3",
  });
}

/** What the driver throws underneath it, on a `$queryRaw` path. */
function missingRelation() {
  return Object.assign(new Error('relation "Invoice" does not exist'), { code: "42P01" });
}

type Row = {
  id: string;
  number: string;
  kind: string;
  packageId: string | null;
  status: string;
  amount: Prisma.Decimal;
  tax: Prisma.Decimal;
  currency: string;
  issuedAt: Date;
  dueAt: Date | null;
  paidAt: Date | null;
  notes: string | null;
  package: { subject: string | null; sessionsTotal: number } | null;
  tutor: { displayName: string } | null;
  payment: { orderId: string } | null;
};

function row(over: Partial<Row> = {}): Row {
  return {
    id: "inv_1",
    number: "INV-2026-0041",
    kind: "package",
    packageId: "pkg_1",
    status: "issued",
    amount: toMoney("1200.00"),
    tax: toMoney("216.00"),
    currency: "INR",
    issuedAt: new Date("2026-03-01T06:00:00Z"),
    dueAt: new Date("2026-03-15T06:00:00Z"),
    paidAt: null,
    notes: null,
    package: { subject: "Mathematics AA HL", sessionsTotal: 8 },
    tutor: { displayName: "Priya R" },
    payment: { orderId: "order_Nq3k9" },
    ...over,
  };
}

/** Narrows the union so a test can read `.invoice` without a cast per line. */
async function found(studentId = "stu_1", invoiceId = "inv_1") {
  const result = await loadStudentInvoice(studentId, invoiceId);
  if (!result.ok) throw new Error(`expected an invoice, got ${result.reason}`);
  return result.invoice;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("loadStudentInvoice — who is allowed to see it", () => {
  it("puts the student id in the WHERE rather than checking it after the read", async () => {
    db.invoice.findFirst.mockResolvedValue(row());

    await found("stu_1", "inv_1");

    // The id is guessable; the scope is what stops a guess resolving. A
    // post-read `if (invoice.studentId !== user.id)` is a line somebody can
    // delete in a refactor without the query failing, which is why this
    // asserts on the query and not on the outcome.
    const where = db.invoice.findFirst.mock.calls[0]![0]!.where;
    expect(where).toMatchObject({ id: "inv_1", studentId: "stu_1" });
  });

  it("excludes drafts, so this route is not the way around the list's rule", async () => {
    db.invoice.findFirst.mockResolvedValue(row());

    await found();

    // The payments list already refuses to show a draft — it is a demand
    // nobody has decided to make yet. A detail route that served one would
    // make the list's discretion cosmetic.
    expect(db.invoice.findFirst.mock.calls[0]![0]!.where.status).toEqual({ not: "draft" });
  });

  it("does not query at all for a blank student or a blank id", async () => {
    // A signed-out render or an empty route segment must not become
    // `findFirst({ where: { studentId: "" } })`, which matches nothing today
    // but is one nullable column away from matching every unattached invoice.
    await expect(loadStudentInvoice("", "inv_1")).resolves.toEqual({ ok: false, reason: "not-found" });
    await expect(loadStudentInvoice("stu_1", "")).resolves.toEqual({ ok: false, reason: "not-found" });
    expect(db.invoice.findFirst).not.toHaveBeenCalled();
  });

  it("reports not-found for another family's invoice, with nothing to distinguish it", async () => {
    // The scope means Prisma returns null for "does not exist" and for "is not
    // yours" alike, and the loader must not tell them apart either — a
    // different answer for the second is an enumeration oracle for invoice ids.
    db.invoice.findFirst.mockResolvedValue(null);

    await expect(loadStudentInvoice("stu_1", "inv_someone_else")).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
  });
});

describe("loadStudentInvoice — degrading honestly", () => {
  it("says not-migrated, not not-found, when the table is absent", async () => {
    db.invoice.findFirst.mockRejectedValue(missingTable());

    // Two different sentences on the page: "not switched on yet" keeps the
    // possibility that the invoice exists, where a 404 tells a parent their
    // receipt is gone because a migration is behind.
    await expect(loadStudentInvoice("stu_1", "inv_1")).resolves.toEqual({
      ok: false,
      reason: "not-migrated",
    });
  });

  it("recognises the raw Postgres code too", async () => {
    db.invoice.findFirst.mockRejectedValue(missingRelation());

    await expect(loadStudentInvoice("stu_1", "inv_1")).resolves.toEqual({
      ok: false,
      reason: "not-migrated",
    });
  });

  it("rethrows anything that is not a missing table", async () => {
    // A connection failure rendered as "not switched on yet" is a lie that
    // sends nobody to look at the database. It has to 500.
    db.invoice.findFirst.mockRejectedValue(new Error("Can't reach database server"));

    await expect(loadStudentInvoice("stu_1", "inv_1")).rejects.toThrow("Can't reach database server");
  });
});

describe("loadStudentInvoice — the figures on the document", () => {
  it("adds net and tax through invoiceTotal, at the column's own scale", async () => {
    db.invoice.findFirst.mockResolvedValue(row());

    const invoice = await found();

    // 1200.00 + 216.00 — the 18% GST shape. Fixed to two places, because a
    // document that says "1416" where the list says "₹1,416.00" is the kind of
    // discrepancy an accounts department queries.
    expect(invoice.total).toBe("1416.00");
  });

  it("keeps a sub-rupee tax exact instead of rounding it into the total", async () => {
    db.invoice.findFirst.mockResolvedValue(row({ amount: toMoney("1199.50"), tax: toMoney("0.49") }));

    const invoice = await found();

    expect(invoice.total).toBe("1199.99");
  });

  it("hands every amount over as a string, never a number", async () => {
    db.invoice.findFirst.mockResolvedValue(row());

    const invoice = await found();

    // The file's standing rule: `Decimal` is converted once, here, and never
    // parsed again. A `number` arriving on the page is how precision is lost
    // between this loader and the figure a parent reconciles against a bank
    // statement.
    expect(typeof invoice.amount).toBe("string");
    expect(typeof invoice.tax).toBe("string");
    expect(typeof invoice.total).toBe("string");
  });

  it("carries the tutor and the gateway reference, and nulls them when absent", async () => {
    db.invoice.findFirst.mockResolvedValue(row());
    expect(await found()).toMatchObject({ tutorName: "Priya R", orderId: "order_Nq3k9" });

    // An adjustment raised by the office has neither. Null is what the page
    // tests to omit the line, rather than printing "Tutor: —" on a document.
    db.invoice.findFirst.mockResolvedValue(row({ tutor: null, payment: null }));
    expect(await found()).toMatchObject({ tutorName: null, orderId: null });
  });
});

describe("loadStudentInvoice — what the line says it is for", () => {
  it("names the package, because that is what the student remembers buying", async () => {
    db.invoice.findFirst.mockResolvedValue(row());

    expect((await found()).lineLabel).toBe("8 sessions · Mathematics AA HL");
  });

  it("says one session, not 1 sessions", async () => {
    db.invoice.findFirst.mockResolvedValue(
      row({ package: { subject: "Physics HL", sessionsTotal: 1 } }),
    );

    expect((await found()).lineLabel).toBe("1 session · Physics HL");
  });

  it("drops the subject rather than printing an empty separator", async () => {
    // `TuitionPackage.subject` is nullable, and "4 sessions · " reads as a
    // truncated document.
    db.invoice.findFirst.mockResolvedValue(row({ package: { subject: null, sessionsTotal: 4 } }));

    expect((await found()).lineLabel).toBe("4 sessions");
  });

  it("falls back to the kind when no package is attached", async () => {
    db.invoice.findFirst.mockResolvedValue(row({ kind: "adjustment", package: null }));

    expect((await found()).lineLabel).toBe("adjustment charge");
  });

  it("appends the operator's note instead of replacing the line with it", async () => {
    // The note explains this invoice; it does not say what was bought. Losing
    // the package to show the note would leave a document that says only
    // "Credit for the cancelled 14 March class".
    db.invoice.findFirst.mockResolvedValue(row({ notes: "Mid-term discount applied" }));

    expect((await found()).lineLabel).toBe("8 sessions · Mathematics AA HL — Mid-term discount applied");
  });
});

describe("onlinePayRefusal — the one rule for Pay now and startInvoicePayment", () => {
  const PAYABLE = { status: "issued", kind: "tuition", packageId: null, amount: "1180.00", tax: "0.00", currency: "INR" };

  it("passes an issued, tax-free invoice for no package, with something to charge", () => {
    expect(onlinePayRefusal(PAYABLE)).toBeNull();
    expect(payableOnline(PAYABLE)).toBe(true);
    // Prisma's Decimals, as the action reads them, answer the same as the loaders' strings.
    expect(payableOnline({ ...PAYABLE, amount: toMoney("1180.00"), tax: toMoney("0") })).toBe(true);
  });

  it("says why for everything else", () => {
    expect(onlinePayRefusal({ ...PAYABLE, status: "void" })).toBe("closed");
    expect(onlinePayRefusal({ ...PAYABLE, status: "paid" })).toBe("closed");
    expect(onlinePayRefusal({ ...PAYABLE, packageId: "pkg_1" })).toBe("package");
    // A package charge raised with "No package": the kind alone refuses it.
    expect(onlinePayRefusal({ ...PAYABLE, kind: "package" })).toBe("package");
    expect(onlinePayRefusal({ ...PAYABLE, amount: "1000.00", tax: "180.00" })).toBe("tax");
    expect(onlinePayRefusal({ ...PAYABLE, amount: "0.00" })).toBe("nothing");
    // Less than one yen rounds to nothing in a currency with no minor unit.
    expect(onlinePayRefusal({ ...PAYABLE, amount: "0.40", currency: "JPY" })).toBe("nothing");
    expect(payableOnline({ ...PAYABLE, kind: "package" })).toBe(false);
  });
});

describe("what the pages need to judge an invoice", () => {
  beforeEach(() => {
    db.tuitionPackage.findMany.mockResolvedValue([]);
    db.payment.findMany.mockResolvedValue([]);
    db.resOrder.findMany.mockResolvedValue([]);
  });

  it("lists each invoice at its total with tax, the figure a family is asked to pay", async () => {
    db.invoice.findMany.mockResolvedValue([
      {
        id: "inv_2",
        number: "INV-2026-0042",
        kind: "tuition",
        packageId: null,
        amount: toMoney("1000.00"),
        tax: toMoney("180.00"),
        currency: "INR",
        status: "issued",
        issuedAt: new Date("2026-03-01T06:00:00Z"),
        dueAt: null,
        paidAt: null,
        tutor: null,
      },
    ]);

    const { invoices } = await loadStudentMoney("stu_1");

    expect(invoices[0]).toMatchObject({ total: "1180.00", kind: "tuition", packageId: null });
    expect(db.invoice.findMany.mock.calls[0]![0]!.select).toMatchObject({ kind: true, packageId: true, tax: true });
  });

  it("lists a Resources purchase in the payment history, linked to its invoice", async () => {
    db.invoice.findMany.mockResolvedValue([]);
    db.payment.findMany.mockResolvedValue([]);
    db.resOrder.findMany.mockResolvedValue([
      {
        id: "ord_1",
        gatewayOrderId: "order_rzp_1",
        amount: toMoney("600.00"),
        currency: "USD",
        paidAt: new Date("2026-12-16T10:00:00Z"),
        createdAt: new Date("2026-12-16T09:58:00Z"),
        product: { title: "IBGram All-Access Pass: every resource" },
        invoices: [{ id: "inv_res" }],
      },
      {
        id: "ord_2",
        gatewayOrderId: "order_rzp_2",
        amount: toMoney("49.00"),
        currency: "USD",
        paidAt: new Date("2026-12-10T10:00:00Z"),
        createdAt: new Date("2026-12-10T10:00:00Z"),
        product: { title: "IB Study Planner" },
        invoices: [],
      },
    ]);

    const { payments } = await loadStudentMoney("stu_1");

    expect(db.resOrder.findMany.mock.calls[0]![0]!.where).toEqual({ userId: "stu_1", status: "paid" });
    expect(payments[0]).toMatchObject({
      id: "res_ord_1",
      amount: "600",
      currency: "USD",
      status: "paid",
      bought: "IBGram Resources: IBGram All-Access Pass",
      href: "/student/payments/invoices/inv_res/",
      actionLabel: "Invoice",
    });
    // Not booked yet (the webhook retries it): the purchase still shows, opening the resources.
    expect(payments[1]).toMatchObject({ href: "/student/resources/", actionLabel: "Open" });
  });

  it("carries the kind and the linked package onto the document", async () => {
    db.invoice.findFirst.mockResolvedValue(row());

    expect(await found()).toMatchObject({ kind: "package", packageId: "pkg_1" });
    expect(db.invoice.findFirst.mock.calls[0]![0]!.select).toMatchObject({ kind: true, packageId: true });
  });
});
