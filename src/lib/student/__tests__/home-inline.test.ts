import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@prisma/client";

/**
 * The oldest unpaid invoice Home's "Needs you" row opens, and whether it can
 * be paid online. The row says Pay now only then: a package, taxed or zero
 * invoice's page has no Pay now, only the way to pay it.
 *
 * `payableOnline` is the real one, the rule both invoice pages show Pay now by.
 */
const db = vi.hoisted(() => ({ invoiceFindFirst: vi.fn(), sessionFindMany: vi.fn() }));

vi.mock("@/lib/db", () => {
  const prisma = { invoice: { findFirst: db.invoiceFindFirst }, teachingSession: { findMany: db.sessionFindMany } };
  return { prisma, default: prisma };
});
vi.mock("@/lib/student/proposal-inbox", () => ({
  loadProposalInbox: async () => ({ state: "not-migrated" }),
  liveProposals: () => [],
}));
vi.mock("@/lib/student/payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/student/payments")>()),
  loadStudentPackageTerms: async () => null,
}));

const { loadHomeInline } = await import("../home-inline");

const D = (value: string) => new Prisma.Decimal(value);

/** An issued invoice as the loader selects it: a tax-free block of classes, which the card path takes. */
const invoice = (over: Record<string, unknown> = {}) => ({
  id: "inv_1",
  status: "issued",
  kind: "tuition",
  packageId: null,
  amount: D("1200.00"),
  tax: D("0.00"),
  currency: "INR",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.sessionFindMany.mockResolvedValue([]);
});

describe("Home's oldest unpaid invoice", () => {
  it("says it can be paid online only when its page has Pay now", async () => {
    db.invoiceFindFirst.mockResolvedValue(invoice());
    expect(await loadHomeInline("stu_1")).toMatchObject({ invoiceId: "inv_1", invoicePayable: true });

    for (const over of [{ kind: "package", packageId: "pkg_1" }, { tax: D("216.00") }, { amount: D("0.00") }]) {
      db.invoiceFindFirst.mockResolvedValue(invoice(over));
      expect((await loadHomeInline("stu_1")).invoicePayable).toBe(false);
    }
  });

  it("reads the fields that rule judges, from the oldest issued invoice", async () => {
    db.invoiceFindFirst.mockResolvedValue(invoice());
    await loadHomeInline("stu_1");

    const query = db.invoiceFindFirst.mock.calls[0]![0];
    expect(query.where).toEqual({ studentId: "stu_1", status: "issued" });
    expect(query.select).toMatchObject({ status: true, kind: true, packageId: true, amount: true, tax: true, currency: true });
  });

  it("is not payable when there is no invoice, or it could not be read", async () => {
    db.invoiceFindFirst.mockResolvedValue(null);
    expect(await loadHomeInline("stu_1")).toMatchObject({ invoiceId: null, invoicePayable: false });

    db.invoiceFindFirst.mockRejectedValue(new Error("connection reset"));
    expect(await loadHomeInline("stu_1")).toMatchObject({ invoiceId: null, invoicePayable: false });
  });
});
