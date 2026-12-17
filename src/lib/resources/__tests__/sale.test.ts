import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * recordSale books one paid Resources order: an invoice in the shared
 * INV-YYYY-NNNNNN run and a balanced ledger entry. It is called by the
 * confirm action, the webhook and retries, so the second call must find the
 * first one's invoice and post nothing twice.
 */

const tx = {
  $executeRaw: vi.fn(),
  invoice: { findFirst: vi.fn(), create: vi.fn() },
  ledgerEntry: { count: vi.fn(), createMany: vi.fn() },
};
const db = {
  resOrder: { findUnique: vi.fn() },
  invoice: { count: vi.fn() },
  $transaction: vi.fn(async (run: (t: typeof tx) => unknown) => run(tx)),
};
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { recordSale, saleTxnId } = await import("../sale");

const paidAt = new Date("2026-12-16T10:00:00Z");
const order = {
  id: "ord_1",
  userId: "u_1",
  status: "paid",
  amount: new Prisma.Decimal("600"),
  currency: "USD",
  paidAt,
  createdAt: paidAt,
  product: { title: "IBGram All-Access Pass: every resource", accessDays: 365 },
};

beforeEach(() => {
  vi.clearAllMocks();
  db.resOrder.findUnique.mockResolvedValue(order);
  db.invoice.count.mockResolvedValue(41);
  tx.invoice.findFirst.mockResolvedValue(null);
  tx.invoice.create.mockImplementation(async ({ data }: { data: { number: string } }) => ({ id: "inv_new", number: data.number }));
  tx.ledgerEntry.count.mockResolvedValue(0);
});

describe("recordSale", () => {
  it("issues the next invoice number as a paid resource invoice", async () => {
    const sale = await recordSale("ord_1");
    expect(sale).toEqual({ invoiceId: "inv_new", number: "INV-2026-000042", created: true });
    const data = tx.invoice.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      kind: "resource",
      studentId: "u_1",
      resOrderId: "ord_1",
      amount: "600.00",
      tax: "0",
      currency: "USD",
      status: "paid",
      issuedAt: paidAt,
      paidAt,
    });
    expect(data.notes).toBe("IBGram Resources: IBGram All-Access Pass · 1 year access");
    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it("posts one balanced ledger entry: cash in, all of it revenue", async () => {
    await recordSale("ord_1");
    const rows = tx.ledgerEntry.createMany.mock.calls[0][0].data as { txnId: string; debit: unknown; credit: unknown }[];
    expect(rows.every((r) => r.txnId === saleTxnId("ord_1"))).toBe(true);
    const sum = (key: "debit" | "credit") => rows.reduce((total, r) => total + Number(r[key] ?? 0), 0);
    expect(sum("debit")).toBe(600);
    expect(sum("credit")).toBe(600);
  });

  it("finds the invoice already there and posts nothing twice", async () => {
    tx.invoice.findFirst.mockResolvedValue({ id: "inv_old", number: "INV-2026-000007" });
    tx.ledgerEntry.count.mockResolvedValue(2);
    const sale = await recordSale("ord_1");
    expect(sale).toEqual({ invoiceId: "inv_old", number: "INV-2026-000007", created: false });
    expect(tx.invoice.create).not.toHaveBeenCalled();
    expect(tx.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("takes the next number when one is taken", async () => {
    const taken = new Prisma.PrismaClientKnownRequestError("Unique constraint failed on the fields: (`number`)", {
      code: "P2002",
      clientVersion: "6.19.3",
      meta: { target: ["number"] },
    });
    tx.invoice.create.mockRejectedValueOnce(taken);
    const sale = await recordSale("ord_1");
    expect(sale?.number).toBe("INV-2026-000043");
  });

  it("books nothing for an order that is not paid", async () => {
    db.resOrder.findUnique.mockResolvedValue({ ...order, status: "created" });
    expect(await recordSale("ord_1")).toBeNull();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
