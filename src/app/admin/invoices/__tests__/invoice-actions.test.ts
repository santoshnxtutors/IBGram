import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Invoices, as written.
 *
 * The property that matters is the one a unit test can actually reach: **two
 * concurrent creates do not collide, and the retry does not swallow a real
 * failure**. The numbering module tests the loop in isolation; these tests
 * check it is wired to the thing that races — a `create` that Postgres
 * refuses — and that each attempt gets its own transaction.
 *
 * Also asserted, because both have cost money elsewhere:
 *
 *   - **An invoice writes nothing to the ledger.** It is a demand for money,
 *     not a movement of it. The cash was booked when the payment or the
 *     package was recorded, and a receivable here as well double-counts the
 *     same rupees.
 *   - **A paid invoice is never voided.** That is a refund, with its own
 *     approval. Voiding it would be the cheap route round that approval and
 *     would erase the record of money we are holding.
 */

const db = vi.hoisted(() => ({
  invoice: { count: vi.fn(), create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  ledgerEntry: { createMany: vi.fn() },
  user: { findUnique: vi.fn() },
}));

const mail = vi.hoisted(() => ({
  sendGuardedEmail: vi.fn(async () => ({ ok: true, messageId: "m1", status: "sent" })),
  renderTemplate: vi.fn(async () => ({ subject: "Invoice", html: "<p>x</p>", text: "x", source: "built-in" })),
}));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: mail.sendGuardedEmail }));
vi.mock("@/lib/notifications/templates", () => ({ renderTemplate: mail.renderTemplate }));
const events = vi.hoisted(() => ({ dispatchEvent: vi.fn() }));
vi.mock("@/lib/notifications/event", () => ({ dispatchEvent: events.dispatchEvent }));

const h = vi.hoisted(() => ({ mutateAs: vi.fn(), requireConfirmed: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: h.mutateAs,
  AuditRequiredError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: class AccessDeniedError extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`${capability} ${reason}`);
    }
  },
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

const { AccessDeniedError } = await import("@/app/admin/_lib/access");
const { createInvoiceAction, issueInvoiceAction, voidInvoiceAction } = await import(
  "@/app/admin/_lib/invoice-actions"
);

const REASON = "Raised against the November package";

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

/** Prisma's unique violation on `Invoice.number`. */
function taken() {
  return Object.assign(new Error("Unique constraint failed"), {
    code: "P2002",
    meta: { target: ["number"] },
  });
}

const YEAR = new Date().getFullYear();

const GOOD = {
  kind: "package",
  studentId: "student-1",
  amount: "30000.00",
  tax: "0",
  reason: REASON,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.requireConfirmed.mockResolvedValue({ staffId: "me", userId: "user-me" });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  db.invoice.count.mockResolvedValue(122);
  db.invoice.create.mockImplementation(async ({ data }: { data: { number: string } }) => ({
    id: "inv-1",
    number: data.number,
  }));
  db.invoice.findUnique.mockResolvedValue({
    id: "inv-1",
    number: `INV-${YEAR}-000123`,
    status: "draft",
    dueAt: null,
    notes: null,
  });
  db.invoice.updateMany.mockResolvedValue({ count: 1 });
});

describe("createInvoiceAction", () => {
  it("numbers from the count as a hint", async () => {
    const result = await createInvoiceAction(form(GOOD));
    // 122 invoices this year, so the opening guess is 123.
    expect(result).toMatchObject({ ok: true, number: `INV-${YEAR}-000123` });
    expect(db.invoice.create.mock.calls[0]![0].data.number).toBe(`INV-${YEAR}-000123`);
  });

  it("advances past a number another writer took, in a fresh transaction each time", async () => {
    // The race the whole design exists for: our count said 122, but two other
    // creates landed between the count and the insert.
    db.invoice.create
      .mockRejectedValueOnce(taken())
      .mockRejectedValueOnce(taken())
      .mockImplementation(async ({ data }: { data: { number: string } }) => ({
        id: "inv-9",
        number: data.number,
      }));

    const result = await createInvoiceAction(form(GOOD));
    expect(result).toMatchObject({ ok: true, number: `INV-${YEAR}-000125` });
    expect(db.invoice.create.mock.calls.map((call) => call[0].data.number)).toEqual([
      `INV-${YEAR}-000123`,
      `INV-${YEAR}-000124`,
      `INV-${YEAR}-000125`,
    ]);
    // One `mutateAs` per attempt, so each insert runs in its own transaction.
    // Retrying inside one would meet "current transaction is aborted" on
    // every statement after the first failure.
    expect(h.mutateAs).toHaveBeenCalledTimes(3);
  });

  it("reports a failure that is not a collision, rather than retrying it away", async () => {
    db.invoice.create.mockRejectedValue(
      Object.assign(new Error("Foreign key constraint failed"), { code: "P2003" }),
    );
    const result = await createInvoiceAction(form(GOOD));
    expect(result).toEqual({ ok: false, error: "Foreign key constraint failed" });
    expect(db.invoice.create).toHaveBeenCalledTimes(1);
  });

  it("stores the amount and tax as fixed-scale strings, never floats", async () => {
    await createInvoiceAction(form({ ...GOOD, amount: "2500.10", tax: "450.02" }));
    expect(db.invoice.create.mock.calls[0]![0].data).toMatchObject({
      amount: "2500.10",
      tax: "450.02",
    });
  });

  it("writes nothing to the ledger: an invoice is a demand, not a movement", async () => {
    await createInvoiceAction(form(GOOD));
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("raises a draft, so an invoice cannot reach a customer from one keystroke", async () => {
    await createInvoiceAction(form(GOOD));
    expect(db.invoice.create.mock.calls[0]![0].data.status).toBe("draft");
  });

  it("links no payment, whatever a crafted request sends", async () => {
    // The form has no such field. A payment linked here could already be
    // another invoice's, settled twice.
    await expect(createInvoiceAction(form({ ...GOOD, paymentId: "pay_other" }))).resolves.toMatchObject({ ok: true });
    expect(db.invoice.create.mock.calls[0]![0].data.paymentId).toBeNull();
  });

  it("refuses a reason under eight characters", async () => {
    h.requireConfirmed.mockRejectedValue(new AccessDeniedError("payments.record", "no-reason"));
    await expect(createInvoiceAction(form({ ...GOOD, reason: "x" }))).resolves.toEqual({
      ok: false,
      error: "Write a reason of at least 8 characters before confirming.",
    });
    expect(db.invoice.create).not.toHaveBeenCalled();
  });

  it("refuses an invoice addressed to nobody, a bad kind and a bad amount", async () => {
    await expect(
      createInvoiceAction(form({ ...GOOD, studentId: "", tutorId: "" })),
    ).resolves.toMatchObject({ ok: false });
    await expect(createInvoiceAction(form({ ...GOOD, kind: "guess" }))).resolves.toMatchObject({
      ok: false,
    });
    await expect(createInvoiceAction(form({ ...GOOD, amount: "lots" }))).resolves.toMatchObject({
      ok: false,
    });
    await expect(createInvoiceAction(form({ ...GOOD, amount: "-1" }))).resolves.toMatchObject({
      ok: false,
    });
    // Decimal parses all of these, so the invoice would carry a figure nobody
    // typed: `1e9` is a billion rupees, `0x1f` is 31, `1e-9` is nothing.
    for (const amount of ["1e9", "2500e2", "0x1f", "1e-9"]) {
      await expect(createInvoiceAction(form({ ...GOOD, amount }))).resolves.toMatchObject({ ok: false });
    }
    await expect(createInvoiceAction(form({ ...GOOD, tax: "1e9" }))).resolves.toMatchObject({ ok: false });
    expect(db.invoice.create).not.toHaveBeenCalled();
  });

  it("refuses an invoice for nothing, however the zero is written, tax or no tax", async () => {
    for (const amount of ["0", "0.00", "000", "0.0"]) {
      await expect(createInvoiceAction(form({ ...GOOD, amount }))).resolves.toEqual({
        ok: false,
        error: "Enter an amount above zero. An invoice for nothing has nothing to collect.",
      });
    }
    await expect(createInvoiceAction(form({ ...GOOD, amount: "0", tax: "450.00" }))).resolves.toMatchObject({ ok: false });
    expect(db.invoice.create).not.toHaveBeenCalled();
  });

  it("falls back to sequence 1 when the count cannot be read", async () => {
    db.invoice.count.mockRejectedValue(new Error("timeout"));
    const result = await createInvoiceAction(form(GOOD));
    expect(result).toMatchObject({ ok: true, number: `INV-${YEAR}-000001` });
  });
});

describe("issueInvoiceAction", () => {
  it("issues a draft once, with the guard in the where", async () => {
    const result = await issueInvoiceAction(form({ id: "inv-1", reason: REASON }));
    expect(result).toMatchObject({ ok: true });

    const call = db.invoice.updateMany.mock.calls[0]![0];
    // `status: "draft"` in the where is what makes a double-submit issue it
    // once: the second request matches no row rather than moving `issuedAt`
    // and resetting the clock on a demand already sent.
    expect(call.where).toEqual({ id: "inv-1", status: "draft" });
    expect(call.data.status).toBe("issued");
    expect(call.data.issuedAt).toBeInstanceOf(Date);
  });

  it("sets a due date when one is given, and leaves it alone when not", async () => {
    await issueInvoiceAction(form({ id: "inv-1", dueAt: "2026-12-01", reason: REASON }));
    expect(db.invoice.updateMany.mock.calls[0]![0].data.dueAt).toBeInstanceOf(Date);

    vi.clearAllMocks();
    h.requireConfirmed.mockResolvedValue({ staffId: "me" });
    h.mutateAs.mockImplementation(async (_c: unknown, i: { run: (tx: unknown) => Promise<unknown> }) => i.run(db));
    db.invoice.findUnique.mockResolvedValue({ id: "inv-1", number: "x", status: "draft", dueAt: null });
    db.invoice.updateMany.mockResolvedValue({ count: 1 });
    await issueInvoiceAction(form({ id: "inv-1", reason: REASON }));
    expect(db.invoice.updateMany.mock.calls[0]![0].data).not.toHaveProperty("dueAt");
  });

  it("refuses an invoice that is already out", async () => {
    db.invoice.findUnique.mockResolvedValue({ id: "inv-1", number: "x", status: "issued", dueAt: null });
    await expect(issueInvoiceAction(form({ id: "inv-1", reason: REASON }))).resolves.toEqual({
      ok: false,
      error: "This invoice is already issued.",
    });
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("refuses when the guard matched nothing, rather than reporting success", async () => {
    db.invoice.updateMany.mockResolvedValue({ count: 0 });
    await expect(issueInvoiceAction(form({ id: "inv-1", reason: REASON }))).resolves.toMatchObject({
      ok: false,
    });
  });
});

describe("issueInvoiceAction emails the payer", () => {
  it("sends the issued invoice to the recorded payer, through the guarded (logged) sender", async () => {
    db.invoice.findUnique
      .mockResolvedValueOnce({ id: "inv-1", number: "INV-1", status: "draft", dueAt: null, studentId: "child", payerUserId: "parent" })
      .mockResolvedValueOnce({
        number: "INV-1",
        amount: "1000.00",
        tax: "180.00",
        currency: "INR",
        dueAt: null,
        studentId: "child",
        payerUserId: "parent",
      });
    db.user.findUnique.mockResolvedValue({ email: "Parent@Example.com", firstName: "Asha", lastName: null, deletedAt: null });

    const result = await issueInvoiceAction(form({ id: "inv-1", reason: REASON }));

    expect(result).toMatchObject({ ok: true });
    expect(db.user.findUnique.mock.calls[0]![0].where).toEqual({ id: "parent" });
    expect(mail.renderTemplate).toHaveBeenCalledWith("invoice.issued", expect.objectContaining({ number: "INV-1" }));
    expect(mail.sendGuardedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "invoice.issued", templateKey: "invoice.issued", to: "Parent@Example.com" }),
    );
    // So an email rule on the same event does not send the payer a second copy.
    expect(events.dispatchEvent.mock.calls[0]![0].payload).toMatchObject({ emailedUserIds: ["parent"] });
  });

  it("still issues, and says so, when there is nobody to email", async () => {
    const result = await issueInvoiceAction(form({ id: "inv-1", reason: REASON }));
    expect(result).toMatchObject({ ok: true });
    expect(mail.sendGuardedEmail).not.toHaveBeenCalled();
    // Nobody to name, so no event: a `student` rule would reach every student.
    expect(events.dispatchEvent).not.toHaveBeenCalled();
  });

  it("raises invoice.issued for the payer and the student once it is issued", async () => {
    db.invoice.findUnique.mockResolvedValueOnce({
      id: "inv-1",
      number: "INV-1",
      status: "draft",
      dueAt: null,
      studentId: "child",
      payerUserId: "parent",
    });

    await expect(issueInvoiceAction(form({ id: "inv-1", reason: REASON }))).resolves.toMatchObject({ ok: true });

    expect(events.dispatchEvent).toHaveBeenCalledWith({
      type: "invoice.issued",
      subjectType: "Invoice",
      subjectId: "inv-1",
      payload: { userIds: ["parent", "child"], emailedUserIds: [], number: "INV-1" },
    });
    expect(h.mutateAs.mock.invocationCallOrder[0]).toBeLessThan(events.dispatchEvent.mock.invocationCallOrder[0]);
  });
});

describe("voidInvoiceAction", () => {
  it("voids a draft and keeps the number", async () => {
    const result = await voidInvoiceAction(form({ id: "inv-1", reason: "Duplicate of 000121" }));
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.message).toContain("The number is kept.");
    // Both voidable statuses in the where, so a concurrent "paid" write wins.
    expect(db.invoice.updateMany.mock.calls[0]![0]).toEqual({
      where: { id: "inv-1", status: { in: ["draft", "issued"] } },
      data: { status: "void" },
    });
  });

  it("will not void a paid invoice — that is a refund", async () => {
    db.invoice.findUnique.mockResolvedValue({ id: "inv-1", number: "x", status: "paid", notes: null });
    const result = await voidInvoiceAction(form({ id: "inv-1", reason: "Customer asked" }));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("Refund the payment instead");
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("writes nothing to the ledger", async () => {
    await voidInvoiceAction(form({ id: "inv-1", reason: "Duplicate of 000121" }));
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });
});

describe("nothing throws", () => {
  it("names the Phase 5 migration when the table is missing", async () => {
    db.invoice.findUnique.mockRejectedValue(
      Object.assign(new Error("relation does not exist"), { code: "P2021" }),
    );
    await expect(issueInvoiceAction(form({ id: "inv-1", reason: REASON }))).resolves.toEqual({
      ok: false,
      error:
        "The invoice tables are not available on this environment yet — the Phase 5 migration has not been run.",
    });
  });
});
