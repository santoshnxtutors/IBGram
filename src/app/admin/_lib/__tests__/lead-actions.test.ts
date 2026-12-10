import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Working a lead.
 *
 * These are the writes an operator makes all day, so the failures that matter
 * are the ones that corrupt the queue quietly:
 *
 *   1. **Nothing may be assigned to somebody who is not active.** An assigned
 *      lead is not "unassigned", so it never shows in the unowned queue — and
 *      the person it went to has stopped opening the console. The lead is lost
 *      while looking perfectly healthy.
 *   2. **Closing a lead must stop its clock in the same write.** Left to a
 *      second action, a lead ends up marked "won" with its SLA still running
 *      and the desk shows a breach on business that is already closed.
 *   3. **First response is stamped once.** It measures time to FIRST reply, so
 *      a second reply must not move it.
 *   4. **No action throws.** A thrown server action reaches the browser as an
 *      opaque digest, leaving the operator unsure whether their click landed.
 */

const db = vi.hoisted(() => ({
  lead: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
  staffMember: { findUnique: vi.fn() },
}));

const h = vi.hoisted(() => ({ mutateAs: vi.fn(), requireCapability: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireCapability: h.requireCapability,
  AccessDeniedError: class extends Error {},
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

const {
  assignLeadAction,
  claimLeadAction,
  closeLeadAction,
  markRespondedAction,
  nextLeadId,
  setLeadValueAction,
  setNextActionAction,
  setStageAction,
} = await import("../lead-actions");
// Its own module now: a `"use server"` file may only export async functions,
// and exporting this array from one failed `next build` at page-data
// collection for /admin/demand.
const { STAGES } = await import("../lead-stages");

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "me", scopes: [] });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(db),
  );
  db.lead.findUnique.mockResolvedValue({
    id: "lead-1",
    ownerId: null,
    stage: "new",
    closedAt: null,
    outcome: null,
    firstResponseAt: null,
  });
  db.lead.update.mockResolvedValue({ id: "lead-1" });
  db.lead.updateMany.mockResolvedValue({ count: 1 });
  db.staffMember.findUnique.mockResolvedValue({ id: "them", status: "active" });
});

describe("claimLeadAction", () => {
  it("takes an unowned lead", async () => {
    await expect(claimLeadAction(form({ id: "lead-1" }))).resolves.toMatchObject({ ok: true });
    expect(db.lead.update).toHaveBeenCalledWith({ where: { id: "lead-1" }, data: { ownerId: "me" } });
  });

  it("records who it was taken from", async () => {
    db.lead.findUnique.mockResolvedValue({ id: "lead-1", ownerId: "someone-else", stage: "new" });
    const result = await claimLeadAction(form({ id: "lead-1" }));
    expect(result).toMatchObject({ ok: true, message: "Taken over." });
    expect(h.mutateAs.mock.calls[0]![1].metadata).toEqual({ from: "someone-else", to: "me" });
  });

  it("is a no-op when it is already yours", async () => {
    db.lead.findUnique.mockResolvedValue({ id: "lead-1", ownerId: "me", stage: "new" });
    await expect(claimLeadAction(form({ id: "lead-1" }))).resolves.toMatchObject({ ok: true });
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("returns an error rather than throwing on a lead that has gone", async () => {
    db.lead.findUnique.mockResolvedValue(null);
    await expect(claimLeadAction(form({ id: "gone" }))).resolves.toMatchObject({ ok: false });
  });

  it("returns an error rather than throwing when the database fails", async () => {
    db.lead.findUnique.mockRejectedValue(new Error("connection terminated"));
    const result = await claimLeadAction(form({ id: "lead-1" }));
    expect(result).toMatchObject({ ok: false, error: "connection terminated" });
  });

  it("explains a missing migration in words an operator can act on", async () => {
    db.lead.findUnique.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const result = await claimLeadAction(form({ id: "lead-1" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Phase 4 migration/);
  });
});

describe("assignLeadAction", () => {
  it("hands a lead to an active person", async () => {
    await expect(assignLeadAction(form({ id: "lead-1", ownerId: "them" }))).resolves.toMatchObject({ ok: true });
    expect(db.lead.update).toHaveBeenCalledWith({ where: { id: "lead-1" }, data: { ownerId: "them" } });
  });

  it("refuses to assign to somebody offboarded", async () => {
    // The whole point: assigned work is invisible work when its owner is gone.
    db.staffMember.findUnique.mockResolvedValue({ id: "them", status: "offboarded" });
    const result = await assignLeadAction(form({ id: "lead-1", ownerId: "them" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/not active/);
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("refuses to assign to somebody who is not on the staff list", async () => {
    db.staffMember.findUnique.mockResolvedValue(null);
    const result = await assignLeadAction(form({ id: "lead-1", ownerId: "ghost" }));
    expect(result).toMatchObject({ ok: false });
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("returns a lead to the unassigned queue with an empty owner", async () => {
    await expect(assignLeadAction(form({ id: "lead-1", ownerId: "" }))).resolves.toMatchObject({ ok: true });
    expect(db.lead.update).toHaveBeenCalledWith({ where: { id: "lead-1" }, data: { ownerId: null } });
    expect(h.mutateAs.mock.calls[0]![1].action).toBe("lead.unassign");
  });
});

describe("setStageAction", () => {
  it("moves a lead along the pipeline", async () => {
    await expect(setStageAction(form({ id: "lead-1", stage: "qualified" }))).resolves.toMatchObject({ ok: true });
    expect(db.lead.update.mock.calls[0]![0].data).toMatchObject({ stage: "qualified", closedAt: null });
  });

  it("refuses a stage that is not in the pipeline", async () => {
    const result = await setStageAction(form({ id: "lead-1", stage: "passwordHash" }));
    expect(result).toMatchObject({ ok: false, error: "That is not a stage." });
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("closes and stamps an outcome in the same write when reaching a closing stage", async () => {
    await setStageAction(form({ id: "lead-1", stage: "won" }));
    const data = db.lead.update.mock.calls[0]![0].data;
    expect(data.stage).toBe("won");
    expect(data.outcome).toBe("won");
    expect(data.closedAt).toBeInstanceOf(Date);
  });

  it("treats moving off 'new' as a first response", async () => {
    // Somebody who qualifies a lead has plainly engaged with it; leaving the
    // clock running would breach a lead that is being actively worked.
    await setStageAction(form({ id: "lead-1", stage: "contacted" }));
    expect(db.lead.update.mock.calls[0]![0].data.firstResponseAt).toBeInstanceOf(Date);
  });

  it("does not move an existing first response", async () => {
    const already = new Date("2026-11-01T10:00:00");
    db.lead.findUnique.mockResolvedValue({
      id: "lead-1",
      stage: "new",
      closedAt: null,
      outcome: null,
      firstResponseAt: already,
    });
    await setStageAction(form({ id: "lead-1", stage: "qualified" }));
    expect(db.lead.update.mock.calls[0]![0].data.firstResponseAt).toBe(already);
  });

  it("keeps the original close time when a closed lead is closed again", async () => {
    const originally = new Date("2026-11-01T10:00:00");
    db.lead.findUnique.mockResolvedValue({
      id: "lead-1",
      stage: "won",
      closedAt: originally,
      outcome: "won",
      firstResponseAt: originally,
    });
    await setStageAction(form({ id: "lead-1", stage: "lost" }));
    expect(db.lead.update.mock.calls[0]![0].data.closedAt).toBe(originally);
  });

  it("is a no-op when the stage is unchanged", async () => {
    await expect(setStageAction(form({ id: "lead-1", stage: "new" }))).resolves.toMatchObject({ ok: true });
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("offers only stages the surface registry also publishes", () => {
    expect(STAGES.map((s) => s.value)).toEqual(["new", "contacted", "qualified", "demo", "won", "lost"]);
  });
});

describe("markRespondedAction", () => {
  it("stops the clock, guarded so it can only happen once", async () => {
    await expect(markRespondedAction(form({ id: "lead-1" }))).resolves.toMatchObject({ ok: true });
    expect(db.lead.updateMany.mock.calls[0]![0].where).toEqual({ id: "lead-1", firstResponseAt: null });
  });

  it("says so plainly when the clock was already stopped", async () => {
    db.lead.updateMany.mockResolvedValue({ count: 0 });
    const result = await markRespondedAction(form({ id: "lead-1" }));
    expect(result).toMatchObject({ ok: true });
    expect((result as { message: string }).message).toMatch(/already answered/i);
    // And no audit row for a change that did not happen.
    expect(h.mutateAs).not.toHaveBeenCalled();
  });
});

describe("closeLeadAction", () => {
  it("closes with an outcome that is not a stage, keeping the stage", async () => {
    db.lead.findUnique.mockResolvedValue({ id: "lead-1", stage: "qualified", closedAt: null, outcome: null });
    await closeLeadAction(form({ id: "lead-1", outcome: "spam" }));
    const data = db.lead.update.mock.calls[0]![0].data;
    expect(data.outcome).toBe("spam");
    expect(data.stage).toBe("qualified");
    expect(data.closedAt).toBeInstanceOf(Date);
  });

  it("moves the stage when the outcome is also a stage", async () => {
    db.lead.findUnique.mockResolvedValue({ id: "lead-1", stage: "qualified", closedAt: null, outcome: null });
    await closeLeadAction(form({ id: "lead-1", outcome: "won" }));
    expect(db.lead.update.mock.calls[0]![0].data.stage).toBe("won");
  });

  it("refuses an outcome that is not on the list", async () => {
    const result = await closeLeadAction(form({ id: "lead-1", outcome: "whatever" }));
    expect(result).toMatchObject({ ok: false });
    expect(db.lead.update).not.toHaveBeenCalled();
  });
});

describe("nextLeadId", () => {
  it("prefers your own unanswered work, breached first", async () => {
    db.lead.findFirst.mockResolvedValueOnce({ id: "mine" });
    await expect(nextLeadId()).resolves.toBe("mine");

    const where = db.lead.findFirst.mock.calls[0]![0].where;
    expect(where).toMatchObject({ ownerId: "me", closedAt: null, firstResponseAt: null });
    // Already-late work comes first; that is the whole ordering decision.
    expect(db.lead.findFirst.mock.calls[0]![0].orderBy[0]).toEqual({ slaBreachedAt: "asc" });
  });

  it("falls back to the unowned queue when you are clear", async () => {
    db.lead.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "unowned" });
    await expect(nextLeadId()).resolves.toBe("unowned");
    expect(db.lead.findFirst.mock.calls[1]![0].where).toMatchObject({ ownerId: null, closedAt: null });
  });

  it("returns null when there is nothing to do", async () => {
    db.lead.findFirst.mockResolvedValue(null);
    await expect(nextLeadId()).resolves.toBeNull();
  });
});

describe("setLeadValueAction", () => {
  beforeEach(() => {
    h.requireCapability.mockResolvedValue({
      staffId: "me",
      scopes: [],
      capabilities: new Set(["leads.manage", "money.view"]),
    });
    db.lead.findFirst.mockResolvedValue({ id: "lead-1", value: null, currency: "INR", nextActionAt: null });
  });

  it("refuses without money.view, before reading the lead, so a guess is never confirmed", async () => {
    h.requireCapability.mockResolvedValue({ staffId: "me", scopes: [], capabilities: new Set(["leads.manage"]) });
    await expect(setLeadValueAction(form({ id: "lead-1", value: "1200" }))).resolves.toEqual({
      ok: false,
      error: "You do not have access to do that.",
    });
    expect(db.lead.findFirst).not.toHaveBeenCalled();
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("saves the estimate, as typed with thousands separators, and audits the change", async () => {
    await expect(setLeadValueAction(form({ id: "lead-1", value: "45,000.50" }))).resolves.toEqual({
      ok: true,
      message: "Value saved.",
    });
    expect(db.lead.update).toHaveBeenCalledWith({ where: { id: "lead-1" }, data: { value: "45000.50" } });
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "lead.value",
      before: { value: null, currency: "INR" },
      after: { value: "45000.50", currency: "INR" },
    });
  });

  it("clears the value with a blank, so unknown stays null rather than zero", async () => {
    db.lead.findFirst.mockResolvedValue({ id: "lead-1", value: { toString: () => "1200" }, currency: "INR" });
    await expect(setLeadValueAction(form({ id: "lead-1", value: "" }))).resolves.toMatchObject({ ok: true });
    expect(db.lead.update).toHaveBeenCalledWith({ where: { id: "lead-1" }, data: { value: null } });
  });

  it("refuses what is not an amount, without writing", async () => {
    for (const value of ["-5", "12.345", "abc", "1".repeat(11)]) {
      await expect(setLeadValueAction(form({ id: "lead-1", value }))).resolves.toMatchObject({ ok: false });
    }
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("does not write or audit when the value has not changed", async () => {
    db.lead.findFirst.mockResolvedValue({ id: "lead-1", value: { toString: () => "1200" }, currency: "INR" });
    await expect(setLeadValueAction(form({ id: "lead-1", value: "1200.00" }))).resolves.toEqual({
      ok: true,
      message: "Value unchanged.",
    });
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("reads the lead through the operator's territory, so an id outside it is not found", async () => {
    h.requireCapability.mockResolvedValue({
      staffId: "me",
      scopes: [{ kind: "city", refId: "gurgaon", startedAt: null, endedAt: null }],
      capabilities: new Set(["leads.manage", "money.view"]),
    });
    db.lead.findFirst.mockResolvedValue(null);

    await expect(setLeadValueAction(form({ id: "mumbai-lead", value: "100" }))).resolves.toEqual({
      ok: false,
      error: "That lead no longer exists.",
    });
    const where = db.lead.findFirst.mock.calls[0]![0].where;
    expect(where.AND[0]).toEqual({ id: "mumbai-lead" });
    expect(where.AND).toHaveLength(2);
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("needs leads.manage", async () => {
    await setLeadValueAction(form({ id: "lead-1", value: "1" }));
    expect(h.requireCapability).toHaveBeenCalledWith("leads.manage");
  });
});

describe("setNextActionAction", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T10:00:00.000Z"));
    h.requireCapability.mockResolvedValue({ staffId: "me", scopes: [] });
    db.lead.findFirst.mockResolvedValue({ id: "lead-1", value: null, currency: "INR", nextActionAt: null });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores the instant the browser sent, and audits before and after", async () => {
    await expect(setNextActionAction(form({ id: "lead-1", at: "2026-12-09T04:30:00.000Z" }))).resolves.toEqual({
      ok: true,
      message: "Next action set.",
    });
    expect(db.lead.update).toHaveBeenCalledWith({
      where: { id: "lead-1" },
      data: { nextActionAt: new Date("2026-12-09T04:30:00.000Z") },
    });
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "lead.next_action",
      before: { nextActionAt: null },
      after: { nextActionAt: "2026-12-09T04:30:00.000Z" },
    });
  });

  it("clears it with a blank", async () => {
    db.lead.findFirst.mockResolvedValue({ id: "lead-1", nextActionAt: new Date("2026-12-09T04:30:00.000Z") });
    await expect(setNextActionAction(form({ id: "lead-1", at: "" }))).resolves.toMatchObject({
      ok: true,
      message: "Next action cleared.",
    });
    expect(db.lead.update).toHaveBeenCalledWith({ where: { id: "lead-1" }, data: { nextActionAt: null } });
  });

  it("refuses a garbled date, a date long past and one more than a year out", async () => {
    for (const at of ["tomorrow-ish", "2026-12-01T10:00:00.000Z", "2028-01-01T00:00:00.000Z"]) {
      await expect(setNextActionAction(form({ id: "lead-1", at }))).resolves.toMatchObject({ ok: false });
    }
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("refuses a lead outside the operator's territory", async () => {
    db.lead.findFirst.mockResolvedValue(null);
    await expect(setNextActionAction(form({ id: "elsewhere", at: "2026-12-09T04:30:00.000Z" }))).resolves.toEqual({
      ok: false,
      error: "That lead no longer exists.",
    });
    expect(db.lead.update).not.toHaveBeenCalled();
  });
});

describe("record reach", () => {
  it("refuses to hand on a lead outside an 'own' reach, exactly as if it did not exist", async () => {
    h.requireCapability.mockResolvedValue({
      staffId: "me",
      scopes: [],
      reach: { mode: "own", staffIds: ["me"], teamIds: [] },
    });
    // The lead exists, but not inside the reach.
    db.lead.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    await expect(assignLeadAction(form({ id: "lead-1", ownerId: "them" }))).resolves.toEqual({
      ok: false,
      error: "That lead no longer exists.",
    });
    expect(db.lead.count.mock.calls[1]![0].where).toEqual({ AND: [{ id: "lead-1" }, { ownerId: { in: ["me"] } }] });
    expect(db.lead.update).not.toHaveBeenCalled();
  });
});
