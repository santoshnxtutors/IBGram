// @vitest-environment node
import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const h = vi.hoisted(() => ({
  db: {
    payment: { findMany: vi.fn() },
    exportLog: { create: vi.fn() },
    siteSetting: { findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  },
  requireCapability: vi.fn(),
  mutateAs: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: h.db }));
vi.mock("../access", () => ({ requireCapability: h.requireCapability }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.send }));

const { sendInvoicesAction, saveMonthlyInvoiceEmailAction } = await import("../invoice-mail-actions");
const { previousMonth, sendMonthlyInvoices } = await import("../invoice-mail");

const paid = (orderId: string, amount: string, currency = "INR") => ({
  orderId,
  amount,
  currency,
  status: "paid",
  paidAt: new Date("2026-11-05T10:00:00Z"),
  createdAt: new Date("2026-11-05T09:00:00Z"),
  // "<>" must be escaped in the mail; the Devanagari must not crash the Latin-only PDF font.
  customerName: "Asha <Rao> आशा",
  customerEmail: "asha@example.com",
  customerPhone: "+91 99999 00000",
  paymentMethod: "upi",
  gatewayPaymentId: "pay_1",
  bankReference: null,
  note: "10 IB Physics HL sessions",
  tutorName: "R. Iyer",
});

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "staff_1" });
  h.mutateAs.mockImplementation((_ctx, input) => input.run(h.db));
  h.send.mockResolvedValue({ ok: true, messageId: "m1", status: "sent" });
  h.db.siteSetting.updateMany.mockResolvedValue({ count: 1 });
});

describe("sendInvoicesAction", () => {
  it("mails every paid invoice in the IST range as one PDF each, with the operator's note", async () => {
    h.db.payment.findMany.mockResolvedValue([paid("order_A", "1000"), paid("order_B", "250.5"), paid("order_C", "947", "SAR")]);

    const result = await sendInvoicesAction({
      from: "2026-12-01",
      to: "2026-12-10",
      recipients: "Accounts@Example.com, ca@example.com",
      copy: "user",
      message: "Hi,\nDecember pack.",
    });

    expect(result).toEqual({ ok: true, message: expect.stringContaining("Sent 3 user invoices") });
    expect(h.requireCapability).toHaveBeenCalledWith("data.export");

    // 1 Dec 00:00 IST = 30 Nov 18:30 UTC; the To day is inclusive, so < 11 Dec 00:00 IST.
    const where = h.db.payment.findMany.mock.calls[0][0].where;
    expect(where.status).toBe("paid");
    expect(where.OR[0].paidAt).toEqual({ gte: new Date("2026-11-30T18:30:00Z"), lt: new Date("2026-12-10T18:30:00Z") });

    // Logged, against the sender, before the first send.
    expect(h.db.exportLog.create.mock.calls[0][0].data).toMatchObject({ staffId: "staff_1", rowCount: 3, containsPii: true });
    expect(h.db.exportLog.create.mock.invocationCallOrder[0]).toBeLessThan(h.send.mock.invocationCallOrder[0]);

    expect(h.send).toHaveBeenCalledTimes(2);
    const mail = h.send.mock.calls[0][0];
    expect(mail.to).toBe("accounts@example.com");
    expect(mail.html).toContain("Hi,<br>December pack.");
    expect(mail.html).toContain("Asha &lt;Rao&gt;"); // escaped, never raw

    // One real, one-page PDF per invoice, named like the invoice page's download.
    expect(mail.attachments.map((file: { filename: string }) => file.filename)).toEqual([
      "IBGram-User-Invoice-order_A.pdf",
      "IBGram-User-Invoice-order_B.pdf",
      "IBGram-User-Invoice-order_C.pdf",
    ]);
    const pdf = await PDFDocument.load(mail.attachments[1].content);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getTitle()).toBe("IB Gram User Invoice order_B");
    expect(mail.attachments[1].contentType).toBe("application/pdf");
  });

  it("owner copy uses the short internal sheet", async () => {
    h.db.payment.findMany.mockResolvedValue([paid("order_A", "1000")]);
    await sendInvoicesAction({ from: "2026-12-01", to: "2026-12-01", recipients: "a@example.com", copy: "owner" });
    const file = h.send.mock.calls[0][0].attachments[0];
    expect(file.filename).toBe("IBGram-Owner-Invoice-order_A.pdf");
    expect((await PDFDocument.load(file.content)).getTitle()).toBe("IB Gram Owner Invoice order_A");
  });

  it("refuses bad input before reading or sending anything", async () => {
    const cases = [
      { from: "2026-12-10", to: "2026-12-01", recipients: "a@example.com" },
      { from: "2026-12-01", to: "2026-12-10", recipients: "not-an-email" },
      { from: "2026-12-01", to: "2026-12-10", recipients: "" },
      { from: "", to: "2026-12-10", recipients: "a@example.com" },
    ];
    for (const input of cases) expect((await sendInvoicesAction(input)).ok).toBe(false);
    expect(h.db.payment.findMany).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("sends nothing and says so when the range has no paid payments", async () => {
    h.db.payment.findMany.mockResolvedValue([]);
    const result = await sendInvoicesAction({ from: "2026-12-01", to: "2026-12-10", recipients: "a@example.com" });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("No paid payments") });
    expect(h.db.exportLog.create).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe("monthly automatic email", () => {
  const ist = (s: string) => new Date(`${s}+05:30`);

  it("previous month is the IST calendar month before, across a year end", () => {
    expect(previousMonth(ist("2026-12-01T00:05:00"))).toEqual({
      key: "2026-11",
      from: "2026-11-01",
      to: "2026-11-30",
      label: "November 2026",
    });
    // 31 Dec 19:00 UTC is already 1 Jan in India.
    expect(previousMonth(new Date("2026-12-31T19:00:00Z")).key).toBe("2026-12");
    expect(previousMonth(ist("2027-03-01T09:00:00"))).toMatchObject({ key: "2027-02", to: "2027-02-28" });
  });

  it("switching it on marks last month done, so nothing goes until the next 1st", async () => {
    h.db.siteSetting.findUnique.mockResolvedValue(null);
    const result = await saveMonthlyInvoiceEmailAction({ enabled: true, recipients: "ca@example.com", copy: "user" });
    expect(result.ok).toBe(true);
    const saved = h.db.siteSetting.upsert.mock.calls[0][0].create.value;
    expect(saved).toMatchObject({ enabled: true, recipients: ["ca@example.com"], copy: "user", savedBy: "staff_1" });
    expect(saved.lastSentMonth).toBe(previousMonth(new Date()).key);
    expect(h.mutateAs).toHaveBeenCalledTimes(1);
  });

  it("on the 1st it mails last month once, with the generated text, and records the outcome", async () => {
    const setting = { enabled: true, recipients: ["ca@example.com"], copy: "user", savedBy: "staff_1", lastSentMonth: "2026-10" };
    const updatedAt = new Date("2026-11-01T00:00:00Z");
    h.db.siteSetting.findUnique.mockResolvedValue({ value: setting, updatedAt });
    h.db.payment.findMany.mockResolvedValue([paid("order_A", "1000"), paid("order_B", "500")]);

    const result = await sendMonthlyInvoices(ist("2026-12-01T00:05:00"));

    expect(result).toMatchObject({ due: true, month: "2026-11" });
    // Claimed against the row it read.
    expect(h.db.siteSetting.updateMany.mock.calls[0][0].where).toEqual({ key: "billing.monthly-invoice-email", updatedAt });
    const where = h.db.payment.findMany.mock.calls[0][0].where;
    expect(where.OR[0].paidAt).toEqual({ gte: ist("2026-11-01T00:00:00"), lt: ist("2026-12-01T00:00:00") });
    const mail = h.send.mock.calls[0][0];
    expect(mail.subject).toBe("IB Gram user invoices · November 2026 (2)");
    expect(mail.text).toContain("Please find attached all 2 user invoices for November 2026. Total collected:");
    expect(mail.text).toContain("sent automatically on the 1st of every month");
    expect(h.db.exportLog.create.mock.calls[0][0].data).toMatchObject({ staffId: "staff_1" });
    expect(h.db.siteSetting.update.mock.calls[0][0].data.value).toMatchObject({
      lastSentMonth: "2026-11",
      lastResult: expect.stringContaining("Sent 2 user invoices for November 2026"),
    });
  });

  it("does nothing when the month is already sent, it is off, or another tick won the claim", async () => {
    const base = { enabled: true, recipients: ["ca@example.com"], copy: "user", savedBy: "staff_1" };
    const now = ist("2026-12-01T00:10:00");

    h.db.siteSetting.findUnique.mockResolvedValue({ value: { ...base, lastSentMonth: "2026-11" }, updatedAt: new Date() });
    expect(await sendMonthlyInvoices(now)).toEqual({ due: false });

    h.db.siteSetting.findUnique.mockResolvedValue({ value: { ...base, enabled: false, lastSentMonth: "2026-10" }, updatedAt: new Date() });
    expect(await sendMonthlyInvoices(now)).toEqual({ due: false });

    h.db.siteSetting.findUnique.mockResolvedValue({ value: { ...base, lastSentMonth: "2026-10" }, updatedAt: new Date() });
    h.db.siteSetting.updateMany.mockResolvedValue({ count: 0 });
    expect(await sendMonthlyInvoices(now)).toEqual({ due: false });

    expect(h.db.payment.findMany).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });
});
