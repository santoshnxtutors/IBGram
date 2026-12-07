import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Deciding a refund from the approvals queue.
 *
 * The queue is only worth having if the decision can be taken in it, and only
 * safe if the decision cannot be taken carelessly. So the three things
 * asserted here are the three ways this write loses money:
 *
 *   1. **No reason, no decision.** The reason is written onto the audit row in
 *      the same transaction; without it the approval is unauditable.
 *   2. **A refund is decided once.** Two reviewers clicking at once must not
 *      both succeed — one refund decided twice is one refund paid twice.
 *   3. **No ledger entry is written on approval.** The money has not moved;
 *      booking a reversal the gateway later rejects puts cash in the ledger
 *      that never left the account.
 */

const db = vi.hoisted(() => ({
  refund: { findUnique: vi.fn(), updateMany: vi.fn() },
  ledgerEntry: { createMany: vi.fn() },
}));

const h = vi.hoisted(() => ({ mutateAs: vi.fn(), requireConfirmed: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: h.mutateAs,
  AuditRequiredError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "staff-1" })),
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: class AccessDeniedError extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`Access denied: ${capability} (${reason})`);
    }
  },
  isMissingTableError: (error: unknown) => (error as { code?: string })?.code === "P2021",
}));

const { AccessDeniedError } = await import("@/app/admin/_lib/access");
const { decideRefundAction } = await import("../actions");

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

const GOOD_REASON = "Parent cancelled after one session — ticket 412";

beforeEach(() => {
  vi.clearAllMocks();
  h.requireConfirmed.mockImplementation(async (capability: string, reason: string) => {
    if ((reason ?? "").trim().length < 8) throw new AccessDeniedError(capability, "no-reason");
    return { staffId: "staff-1", username: "asha" };
  });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  db.refund.findUnique.mockResolvedValue({
    id: "refund-1",
    status: "requested",
    amount: new Prisma.Decimal("1200.00"),
    currency: "INR",
    paymentId: "pay-1",
  });
  db.refund.updateMany.mockResolvedValue({ count: 1 });
});

describe("decideRefundAction", () => {
  it("refuses a reason that is not a sentence", async () => {
    const result = await decideRefundAction(form({ id: "refund-1", decision: "approved", reason: "yes" }));
    expect(result).toEqual({ ok: false, error: "Write a reason of at least 8 characters before confirming." });
    expect(db.refund.updateMany).not.toHaveBeenCalled();
  });

  it("approves with the reason on the audit row and no ledger entry", async () => {
    const result = await decideRefundAction(
      form({ id: "refund-1", decision: "approved", reason: GOOD_REASON }),
    );

    expect(result).toMatchObject({ ok: true });
    expect((result as { message: string }).message).toContain("₹1,200.00");
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({ action: "refund.approve", reason: GOOD_REASON });
    // Compare-and-set on the status the decision was taken against.
    expect(db.refund.updateMany).toHaveBeenCalledWith({
      where: { id: "refund-1", status: "requested" },
      data: expect.objectContaining({ status: "approved", approvedById: "staff-1" }),
    });
    // The gateway has not been called, so nothing has moved to book.
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses the requester approving their own refund, as the refunds desk does", async () => {
    // Otherwise this queue is the way around that control: refused on
    // /admin/refunds, granted here, by the one account that asked for the money.
    db.refund.findUnique.mockResolvedValue({
      id: "refund-1",
      status: "requested",
      amount: new Prisma.Decimal("1200.00"),
      currency: "INR",
      paymentId: "pay-1",
      requestedById: "staff-1",
    });

    const result = await decideRefundAction(form({ id: "refund-1", decision: "approved", reason: GOOD_REASON }));

    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/somebody else has to approve it/);
    expect(db.refund.updateMany).not.toHaveBeenCalled();

    // Declining your own request stays allowed — it takes nothing out.
    const declined = await decideRefundAction(form({ id: "refund-1", decision: "declined", reason: GOOD_REASON }));
    expect(declined).toMatchObject({ ok: true });
  });

  it("records the reason as the decline reason the requester is shown", async () => {
    await decideRefundAction(form({ id: "refund-1", decision: "declined", reason: GOOD_REASON }));
    expect(db.refund.updateMany).toHaveBeenCalledWith({
      where: { id: "refund-1", status: "requested" },
      data: expect.objectContaining({ status: "declined", declineReason: GOOD_REASON }),
    });
  });

  it("will not decide a refund twice", async () => {
    db.refund.findUnique.mockResolvedValue({
      id: "refund-1",
      status: "settled",
      amount: new Prisma.Decimal("1200.00"),
      currency: "INR",
      paymentId: "pay-1",
    });
    const result = await decideRefundAction(form({ id: "refund-1", decision: "approved", reason: GOOD_REASON }));
    expect(result).toMatchObject({ ok: false });
    expect(db.refund.updateMany).not.toHaveBeenCalled();
  });

  it("rolls back when somebody else decided it a moment ago", async () => {
    db.refund.updateMany.mockResolvedValue({ count: 0 });
    const result = await decideRefundAction(form({ id: "refund-1", decision: "approved", reason: GOOD_REASON }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/a moment ago/);
  });

  it("refuses the cutover sign-in, which has no staff row to attribute it to", async () => {
    h.requireConfirmed.mockResolvedValue({ staffId: "env:owner" });
    const result = await decideRefundAction(form({ id: "refund-1", decision: "approved", reason: GOOD_REASON }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/no staff record/);
  });

  it("takes only the two decisions it knows", async () => {
    const result = await decideRefundAction(form({ id: "refund-1", decision: "settled", reason: GOOD_REASON }));
    expect(result).toMatchObject({ ok: false, error: "A refund is either approved or declined." });
  });

  it("returns an error rather than throwing when the database fails", async () => {
    db.refund.findUnique.mockRejectedValue(new Error("connection terminated"));
    await expect(
      decideRefundAction(form({ id: "refund-1", decision: "approved", reason: GOOD_REASON })),
    ).resolves.toMatchObject({ ok: false, error: "connection terminated" });
  });

  it("explains a missing migration in words an operator can act on", async () => {
    db.refund.findUnique.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const result = await decideRefundAction(form({ id: "refund-1", decision: "approved", reason: GOOD_REASON }));
    expect((result as { error: string }).error).toMatch(/Phase 5 migration/);
  });
});
