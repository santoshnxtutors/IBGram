import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Granting and revoking Teacher Pro.
 *
 * Four failures these assertions exist to stop:
 *
 *   1. **A comped plan with no stated reason.** Indistinguishable from a bug
 *      in the billing code six months later, which is why the reason is a
 *      server-side refusal and not a placeholder in a form.
 *   2. **An unlogged change.** The audit row is written inside the same
 *      transaction as the change, so there is no ordering in which the plan
 *      moves and the trail does not.
 *   3. **A caller without the capability getting through.** The gate throws
 *      before anything is read, so a refusal must leave the database
 *      completely untouched — not merely un-updated.
 *   4. **A plan quietly shortened.** A new end date earlier than the one on
 *      the row is the one mistake here nobody notices: the tutor keeps Pro and
 *      it simply stops working weeks early.
 */

const db = vi.hoisted(() => ({
  tutor: { findUnique: vi.fn() },
  tutorSubscription: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
}));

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
  isMissingTableError: (error: unknown) => (error as { code?: string })?.code === "P2021",
}));

const { AccessDeniedError } = await import("@/app/admin/_lib/access");
const { grantProAction, revokeProAction } = await import("../actions");

const REASON = "Onboarding promise — three months comped, ticket 412";
const STAFF = { staffId: "staff-priya", userId: "user-priya", username: "priya", level: "lead", scopes: [] };

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

/** Every audit row `mutateAs` was asked to write. */
function auditCalls(): Array<{ action: string; entityType: string; entityId?: string; reason?: string }> {
  return h.mutateAs.mock.calls.map((call) => call[1]);
}

/** The `update` payload the most recent upsert would have applied. */
function upsertUpdate(): Record<string, unknown> {
  return db.tutorSubscription.upsert.mock.calls[0]![0].update;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireConfirmed.mockResolvedValue(STAFF);
  // `mutateAs` runs the body against the mock client, exactly as the real one
  // runs it against the transaction.
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  db.tutor.findUnique.mockResolvedValue({ id: "tutor-1", displayName: "Ajay Vatsyayan", deletedAt: null });
  db.tutorSubscription.findUnique.mockResolvedValue(null);
  db.tutorSubscription.upsert.mockResolvedValue({ id: "sub-1" });
  db.tutorSubscription.update.mockResolvedValue({ id: "sub-1" });
});

describe("grantProAction", () => {
  it("refuses a grant with no reason, and writes nothing", async () => {
    h.requireConfirmed.mockRejectedValue(new AccessDeniedError("tutors.plan", "no-reason"));

    const result = await grantProAction(form({ tutorId: "tutor-1", reason: "" }));

    expect(result).toEqual({ ok: false, error: "Write a reason of at least 8 characters before confirming." });
    expect(db.tutorSubscription.upsert).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("refuses a reason too short to mean anything", async () => {
    // The server holds the floor, not the dialog: the action is callable
    // directly and a client-side check protects nothing.
    h.requireConfirmed.mockRejectedValue(new AccessDeniedError("tutors.plan", "no-reason"));

    const result = await grantProAction(form({ tutorId: "tutor-1", reason: "ok" }));

    expect(result.ok).toBe(false);
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("grants Pro and writes one audit row carrying the reason", async () => {
    const result = await grantProAction(form({ tutorId: "tutor-1", reason: REASON }));

    expect(result.ok).toBe(true);
    expect(db.tutorSubscription.upsert).toHaveBeenCalledTimes(1);
    expect(upsertUpdate()).toMatchObject({
      plan: "pro",
      status: "active",
      source: "granted",
      grantedById: "staff-priya",
      grantNote: REASON,
      // A tutor who cancelled and is now being comped must not still read as
      // cancelled on their own plan page.
      cancelAtPeriodEnd: false,
      cancelledAt: null,
    });

    expect(auditCalls()).toHaveLength(1);
    expect(auditCalls()[0]).toMatchObject({
      action: "tutor.plan.grant",
      entityType: "Tutor",
      entityId: "tutor-1",
      reason: REASON,
    });
  });

  it("leaves currentPeriodEnd null when no end date is given", async () => {
    await grantProAction(form({ tutorId: "tutor-1", reason: REASON }));
    expect(upsertUpdate().currentPeriodEnd).toBeNull();
  });

  it("refuses an end date that has already passed", async () => {
    const result = await grantProAction(form({ tutorId: "tutor-1", reason: REASON, endsOn: "2020-01-01" }));

    expect(result.ok).toBe(false);
    expect(db.tutorSubscription.upsert).not.toHaveBeenCalled();
  });

  it("refuses a date that would shorten a plan rather than applying it", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue({
      id: "sub-1",
      plan: "pro",
      status: "active",
      source: "granted",
      currentPeriodEnd: new Date("2099-12-31T00:00:00Z"),
      grantNote: "earlier grant",
      externalRef: null,
    });

    const result = await grantProAction(form({ tutorId: "tutor-1", reason: REASON, endsOn: "2099-06-30" }));

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain("shorten");
    expect(db.tutorSubscription.upsert).not.toHaveBeenCalled();
  });

  it("extends a live paid term without overwriting what makes it a sale", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue({
      id: "sub-1",
      plan: "pro",
      status: "active",
      source: "paid",
      currentPeriodEnd: new Date("2027-01-01T00:00:00Z"),
      grantNote: null,
      externalRef: "sub_razorpay_9",
    });

    const result = await grantProAction(form({ tutorId: "tutor-1", reason: REASON, endsOn: "2027-06-30" }));

    expect(result.ok).toBe(true);
    const update = upsertUpdate();
    // `source` absent means it is not written: the row still records that this
    // tutor pays us, and the gateway can still find it by externalRef.
    expect(update).not.toHaveProperty("source");
    expect(update).not.toHaveProperty("plan");
    expect(auditCalls()[0]!.action).toBe("tutor.plan.extend");
  });

  it("refuses a blank end date on a paid term, which would wipe what they paid for", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue({
      id: "sub-1",
      plan: "pro",
      status: "active",
      source: "paid",
      currentPeriodEnd: new Date("2027-01-01T00:00:00Z"),
      grantNote: null,
      externalRef: "sub_razorpay_9",
    });

    const result = await grantProAction(form({ tutorId: "tutor-1", reason: REASON }));

    expect(result.ok).toBe(false);
    expect(db.tutorSubscription.upsert).not.toHaveBeenCalled();
  });

  it("refuses a tutor who does not exist, rather than violating a foreign key", async () => {
    db.tutor.findUnique.mockResolvedValue(null);

    const result = await grantProAction(form({ tutorId: "ghost", reason: REASON }));

    expect(result).toEqual({ ok: false, error: "That tutor no longer exists." });
    expect(db.tutorSubscription.upsert).not.toHaveBeenCalled();
  });

  it("gives a non-staff caller nothing at all", async () => {
    // `requireCapability` calls notFound(), which throws a digest-carrying
    // Error. The action turns it into a sentence; what matters is that it
    // happens before any read and leaves the database untouched.
    const notFound = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    h.requireConfirmed.mockRejectedValue(notFound);

    const result = await grantProAction(form({ tutorId: "tutor-1", reason: REASON }));

    expect(result).toEqual({ ok: false, error: "You do not have access to change tutor plans." });
    expect(db.tutor.findUnique).not.toHaveBeenCalled();
    expect(db.tutorSubscription.findUnique).not.toHaveBeenCalled();
    expect(db.tutorSubscription.upsert).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("says the migration has not run instead of leaking driver text", async () => {
    db.tutorSubscription.findUnique.mockRejectedValue(Object.assign(new Error("relation missing"), { code: "P2021" }));

    const result = await grantProAction(form({ tutorId: "tutor-1", reason: REASON }));

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain("teacher/005");
  });
});

describe("revokeProAction", () => {
  const LIVE = {
    id: "sub-1",
    plan: "pro",
    status: "active",
    source: "granted",
    currentPeriodEnd: null,
    grantNote: REASON,
    externalRef: null,
    tutor: { displayName: "Ajay Vatsyayan" },
  };

  it("refuses without a reason, and writes nothing", async () => {
    h.requireConfirmed.mockRejectedValue(new AccessDeniedError("tutors.plan", "no-reason"));

    const result = await revokeProAction(form({ tutorId: "tutor-1", reason: "" }));

    expect(result.ok).toBe(false);
    expect(db.tutorSubscription.update).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("fails closed on both columns and records why", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue(LIVE);

    const result = await revokeProAction(form({ tutorId: "tutor-1", reason: "Promise ended, never signed up" }));

    expect(result.ok).toBe(true);
    const data = db.tutorSubscription.update.mock.calls[0]![0].data;
    // Both, on purpose: `entitlementOf` fails closed on either one, and a row
    // reading "free" but "active" looks like a bug to the next reader.
    expect(data).toMatchObject({
      plan: "free",
      status: "expired",
      cancelReason: "Promise ended, never signed up",
      cancelAtPeriodEnd: false,
    });
    // `source` is untouched: it records how they came to have it, which stays
    // true after it ends.
    expect(data).not.toHaveProperty("source");

    expect(auditCalls()[0]).toMatchObject({ action: "tutor.plan.revoke", entityType: "Tutor", entityId: "tutor-1" });
  });

  it("warns when the gateway is still billing them", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue({ ...LIVE, source: "paid", externalRef: "sub_razorpay_9" });

    const result = await revokeProAction(form({ tutorId: "tutor-1", reason: "Chargeback, access pulled" }));

    expect(result.ok).toBe(true);
    expect(result.ok === true && result.message).toContain("gateway");
  });

  it("has nothing to revoke when there is no row", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue(null);

    const result = await revokeProAction(form({ tutorId: "tutor-1", reason: "Tidying up stale grants" }));

    expect(result.ok).toBe(false);
    expect(db.tutorSubscription.update).not.toHaveBeenCalled();
  });

  it("is idempotent on a row already revoked", async () => {
    db.tutorSubscription.findUnique.mockResolvedValue({ ...LIVE, plan: "free", status: "expired" });

    const result = await revokeProAction(form({ tutorId: "tutor-1", reason: "Second click, same intent" }));

    expect(result).toEqual({ ok: true, message: "Already revoked — nothing changed." });
    expect(db.tutorSubscription.update).not.toHaveBeenCalled();
  });

  it("gives a non-staff caller nothing at all", async () => {
    const notFound = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    h.requireConfirmed.mockRejectedValue(notFound);

    const result = await revokeProAction(form({ tutorId: "tutor-1", reason: REASON }));

    expect(result).toEqual({ ok: false, error: "You do not have access to change tutor plans." });
    expect(db.tutorSubscription.findUnique).not.toHaveBeenCalled();
    expect(db.tutorSubscription.update).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });
});
