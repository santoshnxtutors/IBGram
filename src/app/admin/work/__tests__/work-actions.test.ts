import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * The writes an operator and a lead make all day.
 *
 * The failures worth a test here are the ones that look fine on screen:
 *
 *   1. **Nothing is ever assigned to somebody who is not active.** There are
 *      five ways to give work on these screens; all five go through one guard,
 *      and each is checked, because four careful call sites and one careless
 *      one is the same as none. Assigned work is invisible work.
 *   2. **Undo is bounded, explicit, and its own audit event.** Inside two
 *      minutes it reopens the item; outside it refuses in words. The audit row
 *      is `work.outcome.undo`, not a second `work.outcome` — a reversal folded
 *      into the original write reads as though the outcome never happened.
 *   3. **A bulk outcome reports what the DATABASE changed.** Five ticked rows
 *      of which two were already closed is "3 of 5", not "5 updated".
 *   4. **Cover stamps a return date on BOTH tables.** Leads and work items
 *      move together; half a queue has no owner anybody can name.
 *   5. **Nothing throws.** A thrown server action is an opaque digest in the
 *      browser and the operator cannot tell whether their tap landed.
 */

const db = vi.hoisted(() => ({
  workItem: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
  lead: { updateMany: vi.fn() },
  staffMember: { findUnique: vi.fn(), update: vi.fn() },
}));

const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireCapability: vi.fn(),
  runGiveBack: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../../_lib/audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../../_lib/access", () => ({
  requireCapability: h.requireCapability,
  getStaffContext: vi.fn(),
  AccessDeniedError: class extends Error {},
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));
vi.mock("@/lib/work/giveback", () => ({ runGiveBack: h.runGiveBack }));

const {
  answerProblemAction,
  bulkOutcomeAction,
  createWorkItemAction,
  handOverWorkAction,
  moveAllWorkAction,
  needHelpAction,
  returnDueWorkAction,
  setMyRoutingAction,
  setNotesAction,
  setOutcomeAction,
  undoOutcomeAction,
} = await import("../../_lib/work-actions");

function form(entries: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    for (const one of Array.isArray(value) ? value : [value]) data.append(key, one);
  }
  return data;
}

/** The `data` object passed to the one `workItem.update` a test triggered. */
function updateData(): Record<string, unknown> {
  return db.workItem.update.mock.calls[0]![0].data;
}

function auditCall(index = 0): { action: string; metadata?: Record<string, unknown> } {
  return h.mutateAs.mock.calls[index]![1];
}

const OPEN_ITEM = {
  id: "w-1",
  status: "open",
  outcome: null,
  completedAt: null,
  needsHelp: false,
  notes: null,
  assigneeId: "me",
  handedFromId: null,
  helpAnsweredAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "me", scopes: [] });
  h.mutateAs.mockImplementation(
    async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db),
  );
  h.runGiveBack.mockResolvedValue({ scanned: 2, leadsReturned: 1, workReturned: 1, kept: 0 });
  db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM });
  db.workItem.create.mockResolvedValue({ id: "w-1" });
  db.workItem.update.mockResolvedValue({ id: "w-1" });
  db.workItem.updateMany.mockResolvedValue({ count: 1 });
  db.lead.updateMany.mockResolvedValue({ count: 0 });
  db.staffMember.findUnique.mockResolvedValue({ id: "them", status: "active" });
});

describe("createWorkItemAction", () => {
  it("raises work on the person who raised it when nobody is named", async () => {
    await expect(createWorkItemAction(form({ title: "Call Priya", type: "call" }))).resolves.toMatchObject({
      ok: true,
    });
    expect(db.workItem.create.mock.calls[0]![0].data).toMatchObject({
      title: "Call Priya",
      type: "call",
      assigneeId: "them",
      priority: 2,
    });
  });

  it("insists on a title and a real kind of work", async () => {
    await expect(createWorkItemAction(form({ title: "", type: "call" }))).resolves.toMatchObject({ ok: false });
    await expect(
      createWorkItemAction(form({ title: "Something", type: "meeting" })),
    ).resolves.toMatchObject({ ok: false, error: "Choose what kind of work this is." });
    expect(db.workItem.create).not.toHaveBeenCalled();
  });

  it("clamps a priority a form could send to the three real bands", async () => {
    await createWorkItemAction(form({ title: "X", type: "call", priority: "99" }));
    expect(db.workItem.create.mock.calls[0]![0].data.priority).toBe(2);
  });

  it("drops an unparseable due date rather than storing Invalid Date", async () => {
    await createWorkItemAction(form({ title: "X", type: "call", dueAt: "whenever" }));
    expect(db.workItem.create.mock.calls[0]![0].data.dueAt).toBeNull();
  });

  it("refuses to raise work on somebody offboarded", async () => {
    db.staffMember.findUnique.mockResolvedValue({ id: "them", status: "offboarded" });
    const result = await createWorkItemAction(form({ title: "X", type: "call", assigneeId: "them" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/not active/);
    expect(db.workItem.create).not.toHaveBeenCalled();
  });

  it("refuses the cutover sign-in that has no staff row, instead of breaking the foreign key", async () => {
    h.requireCapability.mockResolvedValue({ staffId: "env:owner", scopes: [] });
    const result = await createWorkItemAction(form({ title: "X", type: "call" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/no staff record/);
    expect(db.staffMember.findUnique).not.toHaveBeenCalled();
  });

  it("explains a missing migration in words an operator can act on", async () => {
    db.staffMember.findUnique.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const result = await createWorkItemAction(form({ title: "X", type: "call" }));
    expect((result as { error: string }).error).toMatch(/Phase 4 migration/);
  });
});

describe("setOutcomeAction", () => {
  it("writes the outcome, the status and the completion time in one statement", async () => {
    const result = await setOutcomeAction(form({ id: "w-1", outcome: "no-answer" }));
    expect(result).toMatchObject({ ok: true });
    const data = updateData();
    expect(data.outcome).toBe("no-answer");
    expect(data.status).toBe("done");
    expect(data.completedAt).toBeInstanceOf(Date);
  });

  it("maps 'not needed' to cancelled rather than done", async () => {
    await setOutcomeAction(form({ id: "w-1", outcome: "not-needed" }));
    expect(updateData().status).toBe("cancelled");
  });

  it("leaves a raised hand alone — the Problems queue filters on open, not on the flag", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, needsHelp: true });
    await setOutcomeAction(form({ id: "w-1", outcome: "done" }));
    // Clearing it here was lost on undo: the item came back open, out of the
    // queue, and carrying an `helpAnsweredAt` no lead had earned.
    expect(updateData()).not.toHaveProperty("needsHelp");
    expect(updateData()).not.toHaveProperty("helpAnsweredAt");
  });

  it("refuses an outcome that is not one of ours, prototype keys included", async () => {
    for (const outcome of ["blocked", "__proto__", ""]) {
      vi.clearAllMocks();
      db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM });
      const result = await setOutcomeAction(form({ id: "w-1", outcome }));
      expect(result, outcome).toMatchObject({ ok: false });
      expect(db.workItem.update).not.toHaveBeenCalled();
    }
  });

  it("refuses to re-close something already closed", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, status: "done", outcome: "done" });
    const result = await setOutcomeAction(form({ id: "w-1", outcome: "done" }));
    expect(result).toMatchObject({ ok: false, error: "That item is already closed." });
  });

  it("returns an error rather than throwing when the item has gone", async () => {
    db.workItem.findUnique.mockResolvedValue(null);
    await expect(setOutcomeAction(form({ id: "gone", outcome: "done" }))).resolves.toMatchObject({
      ok: false,
    });
  });

  it("returns an error rather than throwing when the database fails", async () => {
    db.workItem.findUnique.mockRejectedValue(new Error("connection terminated"));
    await expect(setOutcomeAction(form({ id: "w-1", outcome: "done" }))).resolves.toMatchObject({
      ok: false,
      error: "connection terminated",
    });
  });
});

describe("undoOutcomeAction", () => {
  const justNow = () => new Date(Date.now() - 30_000);
  const longAgo = () => new Date(Date.now() - 10 * 60_000);

  it("reopens the item inside the window", async () => {
    db.workItem.findUnique.mockResolvedValue({
      ...OPEN_ITEM,
      status: "done",
      outcome: "done",
      completedAt: justNow(),
    });

    const result = await undoOutcomeAction(form({ id: "w-1" }));

    expect(result).toMatchObject({ ok: true });
    expect(db.workItem.updateMany.mock.calls[0]![0].data).toEqual({
      status: "open",
      outcome: null,
      completedAt: null,
    });
  });

  it("is recorded as its own audit event, naming what it undid", async () => {
    const completedAt = justNow();
    db.workItem.findUnique.mockResolvedValue({
      ...OPEN_ITEM,
      status: "done",
      outcome: "no-answer",
      completedAt,
    });

    await undoOutcomeAction(form({ id: "w-1" }));

    expect(auditCall().action).toBe("work.outcome.undo");
    expect(auditCall().metadata).toMatchObject({ undoneOutcome: "no-answer" });
  });

  it("refuses once the window has closed, and says to raise it again", async () => {
    db.workItem.findUnique.mockResolvedValue({
      ...OPEN_ITEM,
      status: "done",
      outcome: "done",
      completedAt: longAgo(),
    });

    const result = await undoOutcomeAction(form({ id: "w-1" }));

    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Too late to undo/);
    // Nothing written, and no audit row for a refusal.
    expect(db.workItem.updateMany).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("says plainly that there is nothing to undo on an open item", async () => {
    const result = await undoOutcomeAction(form({ id: "w-1" }));
    expect(result).toMatchObject({ ok: true });
    expect((result as { message: string }).message).toMatch(/still open/);
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("guards the write on the exact state it read, so two undos cannot both reopen", async () => {
    const completedAt = justNow();
    db.workItem.findUnique.mockResolvedValue({
      ...OPEN_ITEM,
      status: "done",
      outcome: "done",
      completedAt,
    });
    db.workItem.updateMany.mockResolvedValue({ count: 0 });

    const result = await undoOutcomeAction(form({ id: "w-1" }));

    expect(db.workItem.updateMany.mock.calls[0]![0].where).toEqual({
      id: "w-1",
      status: "done",
      completedAt,
    });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/changed while you were looking/);
  });
});

describe("bulkOutcomeAction", () => {
  it("reports how many rows CHANGED, not how many were ticked", async () => {
    db.workItem.updateMany.mockResolvedValue({ count: 3 });

    const result = await bulkOutcomeAction(form({ outcome: "done", ids: ["a", "b", "c", "d", "e"] }));

    expect(result).toEqual({
      ok: true,
      message: "3 of 5 updated — 2 had already been dealt with.",
    });
  });

  it("says it plainly when everything ticked did change", async () => {
    db.workItem.updateMany.mockResolvedValue({ count: 4 });
    const result = await bulkOutcomeAction(form({ outcome: "done", ids: ["a", "b", "c", "d"] }));
    expect(result).toEqual({ ok: true, message: "4 updated." });
  });

  it("only touches rows that are still open, which is where the honest count comes from", async () => {
    await bulkOutcomeAction(form({ outcome: "done", ids: ["a", "b"] }));
    expect(db.workItem.updateMany.mock.calls[0]![0].where).toEqual({
      id: { in: ["a", "b"] },
      status: "open",
    });
  });

  it("refuses an empty selection and an outcome that is not ours", async () => {
    await expect(bulkOutcomeAction(form({ outcome: "done" }))).resolves.toMatchObject({
      ok: false,
      error: "Tick at least one row first.",
    });
    await expect(
      bulkOutcomeAction(form({ outcome: "__proto__", ids: ["a"] })),
    ).resolves.toMatchObject({ ok: false, error: "That is not an outcome." });
    expect(db.workItem.updateMany).not.toHaveBeenCalled();
  });

  it("keeps the selection on the audit row, so a wrong batch can be identified", async () => {
    db.workItem.updateMany.mockResolvedValue({ count: 2 });
    await bulkOutcomeAction(form({ outcome: "done", ids: ["a", "b"] }));
    expect(auditCall().action).toBe("work.outcome.bulk");
    expect(auditCall().metadata).toMatchObject({ selected: 2, ids: ["a", "b"] });
  });
});

describe("setNotesAction", () => {
  it("saves notes, and stores an emptied field as null rather than an empty string", async () => {
    await expect(setNotesAction(form({ id: "w-1", notes: "" }))).resolves.toMatchObject({ ok: true });
    expect(updateData().notes).toBeNull();
  });
});

describe("handOverWorkAction", () => {
  it("moves the item and records who it came from", async () => {
    const result = await handOverWorkAction(form({ id: "w-1", assigneeId: "them" }));
    expect(result).toMatchObject({ ok: true });
    expect(updateData()).toEqual({ assigneeId: "them", handedFromId: "me" });
  });

  it("stamps no return date, because one hand-over is a transfer and not cover", async () => {
    await handOverWorkAction(form({ id: "w-1", assigneeId: "them" }));
    expect(updateData()).not.toHaveProperty("giveBackAt");
  });

  it("refuses to hand work to somebody who is not active", async () => {
    db.staffMember.findUnique.mockResolvedValue({ id: "them", status: "paused" });
    const result = await handOverWorkAction(form({ id: "w-1", assigneeId: "them" }));
    expect(result).toMatchObject({ ok: false });
    expect(db.workItem.update).not.toHaveBeenCalled();
  });

  it("refuses to hand work to somebody who is not on the staff list", async () => {
    db.staffMember.findUnique.mockResolvedValue(null);
    await expect(handOverWorkAction(form({ id: "w-1", assigneeId: "ghost" }))).resolves.toMatchObject({
      ok: false,
      error: "That person is not on the staff list.",
    });
  });

  it("is a no-op when they already have it", async () => {
    db.staffMember.findUnique.mockResolvedValue({ id: "me", status: "active" });
    await expect(handOverWorkAction(form({ id: "w-1", assigneeId: "me" }))).resolves.toMatchObject({
      ok: true,
      message: "They already have it.",
    });
    expect(db.workItem.update).not.toHaveBeenCalled();
  });

  it("refuses to hand on something already closed", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, status: "done" });
    await expect(handOverWorkAction(form({ id: "w-1", assigneeId: "them" }))).resolves.toMatchObject({
      ok: false,
    });
  });
});

describe("needHelpAction", () => {
  it("raises the item and clears any previous answer stamp", async () => {
    const result = await needHelpAction(form({ id: "w-1", question: "Parent wants a refund" }));
    expect(result).toMatchObject({ ok: true });
    expect(updateData()).toMatchObject({
      needsHelp: true,
      helpAnsweredAt: null,
      notes: "Asked: Parent wants a refund",
    });
  });

  it("appends to notes rather than replacing them", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, notes: "Called twice" });
    await needHelpAction(form({ id: "w-1", question: "No answer" }));
    expect(updateData().notes).toBe("Called twice\nAsked: No answer");
  });

  it("is a no-op when the hand is already up", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, needsHelp: true });
    await expect(needHelpAction(form({ id: "w-1" }))).resolves.toMatchObject({
      ok: true,
      message: "Already in the Problems queue.",
    });
    expect(db.workItem.update).not.toHaveBeenCalled();
  });
});

describe("answerProblemAction", () => {
  it("answers and lowers the hand", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, needsHelp: true });
    const result = await answerProblemAction(form({ id: "w-1", reply: "Offer a Friday slot" }));
    expect(result).toMatchObject({ ok: true, message: "Answered." });
    expect(updateData()).toMatchObject({ needsHelp: false, notes: "Answered: Offer a Friday slot" });
    expect(updateData().helpAnsweredAt).toBeInstanceOf(Date);
  });

  it("takes the problem onto the lead's own list", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, needsHelp: true, assigneeId: "them" });
    db.staffMember.findUnique.mockResolvedValue({ id: "me", status: "active" });

    const result = await answerProblemAction(form({ id: "w-1", take: "1" }));

    expect(result).toMatchObject({ ok: true, message: "Taken." });
    expect(updateData()).toMatchObject({ assigneeId: "me", handedFromId: "them" });
  });

  it("reassigns to a named person", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, needsHelp: true });
    const result = await answerProblemAction(form({ id: "w-1", assigneeId: "them" }));
    expect(result).toMatchObject({ ok: true, message: "Answered and reassigned." });
    expect(updateData()).toMatchObject({ assigneeId: "them", handedFromId: "me" });
  });

  it("refuses a silent close", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, needsHelp: true });
    const result = await answerProblemAction(form({ id: "w-1" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Closing a problem in silence/);
    expect(db.workItem.update).not.toHaveBeenCalled();
  });

  it("refuses to reassign a problem to somebody offboarded", async () => {
    db.workItem.findUnique.mockResolvedValue({ ...OPEN_ITEM, needsHelp: true });
    db.staffMember.findUnique.mockResolvedValue({ id: "them", status: "offboarded" });
    const result = await answerProblemAction(form({ id: "w-1", reply: "Do this", assigneeId: "them" }));
    expect(result).toMatchObject({ ok: false });
    expect(db.workItem.update).not.toHaveBeenCalled();
  });

  it("is gated on the capability only leads and owners hold", async () => {
    await answerProblemAction(form({ id: "w-1", reply: "Anything" }));
    expect(h.requireCapability).toHaveBeenCalledWith("people.edit");
  });
});

describe("moveAllWorkAction", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-11-11T10:00:00.000Z") });
    // Default to a clear queue. Specs that need rows moved queue their own
    // per-pass counts: `mockResolvedValueOnce` takes priority over
    // `mockResolvedValue`, so a chain set here would leak into every spec.
    db.lead.updateMany.mockResolvedValue({ count: 0 });
    db.workItem.updateMany.mockResolvedValue({ count: 0 });
    db.staffMember.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      status: "active",
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Two passes per table, because cover can chain: rows with no stamp record
   * the holder to return to, rows already out on cover keep theirs. The
   * reported total is the sum of both passes, so the counts are split rather
   * than repeated — repeating them would double every figure in the message.
   */
  function queueCoverCounts() {
    db.lead.updateMany.mockReset();
    db.workItem.updateMany.mockReset();
    db.lead.updateMany.mockResolvedValueOnce({ count: 10 }).mockResolvedValueOnce({ count: 2 });
    db.workItem.updateMany.mockResolvedValueOnce({ count: 4 }).mockResolvedValueOnce({ count: 1 });
  }

  it("moves leads AND work items, stamping a seven-day return date on both", async () => {
    queueCoverCounts();
    const result = await moveAllWorkAction(form({ fromStaffId: "asha", toStaffId: "bala" }));

    expect(result).toEqual({
      ok: true,
      message: "Covered 12 leads and 5 work items. Due back in 7 days.",
    });

    const giveBackAt = new Date("2026-11-18T10:00:00.000Z");

    // Two passes per table, because cover can chain. A row with no cover stamp
    // records asha as the holder to return to; a row ALREADY out on cover keeps
    // whoever it belongs to and only has its date extended.
    expect(db.lead.updateMany).toHaveBeenCalledWith({
      where: { ownerId: "asha", closedAt: null, handedFromId: null },
      data: { ownerId: "bala", handedFromId: "asha", giveBackAt },
    });
    expect(db.lead.updateMany).toHaveBeenCalledWith({
      where: { ownerId: "asha", closedAt: null, handedFromId: { not: null } },
      data: { ownerId: "bala", giveBackAt },
    });
    expect(db.workItem.updateMany).toHaveBeenCalledWith({
      where: { assigneeId: "asha", status: "open", handedFromId: null },
      data: { assigneeId: "bala", handedFromId: "asha", giveBackAt },
    });
    expect(db.workItem.updateMany).toHaveBeenCalledWith({
      where: { assigneeId: "asha", status: "open", handedFromId: { not: null } },
      data: { assigneeId: "bala", giveBackAt },
    });
  });

  it("never overwrites the original holder when cover chains", async () => {
    queueCoverCounts();
    await moveAllWorkAction(form({ fromStaffId: "asha", toStaffId: "bala" }));

    // A is on leave and B covers; B then goes on leave and C covers. Writing
    // handedFromId = B on A's rows would hand A's queue back to B, who is also
    // away. Asserted on the WHERE of the chained pass: it carries no
    // handedFromId in its data at all.
    const chainedLead = db.lead.updateMany.mock.calls
      .map((call: [{ where: Record<string, unknown>; data: Record<string, unknown> }]) => call[0])
      .find((call) => call.where.handedFromId && typeof call.where.handedFromId === "object");

    expect(chainedLead).toBeDefined();
    expect(chainedLead!.data).not.toHaveProperty("handedFromId");
  });

  it("refuses a covering colleague who is not active — the bug this guard exists for", async () => {
    db.staffMember.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "bala" ? { id: "bala", status: "offboarded" } : { id: where.id, status: "active" },
    );

    const result = await moveAllWorkAction(form({ fromStaffId: "asha", toStaffId: "bala" }));

    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/not active/);
    // Nothing moved. Twelve leads behind an account nobody signs into would
    // show as owned, so they would never appear in the unassigned queue.
    expect(db.lead.updateMany).not.toHaveBeenCalled();
    expect(db.workItem.updateMany).not.toHaveBeenCalled();
  });

  it("refuses to make somebody cover for themselves", async () => {
    const result = await moveAllWorkAction(form({ fromStaffId: "asha", toStaffId: "asha" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/same person/);
    expect(db.lead.updateMany).not.toHaveBeenCalled();
  });

  it("refuses when nobody is named on either side", async () => {
    await expect(moveAllWorkAction(form({ toStaffId: "bala" }))).resolves.toMatchObject({ ok: false });
    await expect(moveAllWorkAction(form({ fromStaffId: "asha" }))).resolves.toMatchObject({
      ok: false,
      error: "Choose a person.",
    });
  });

  it("says so rather than claiming success on an already-clear queue", async () => {
    db.lead.updateMany.mockResolvedValue({ count: 0 });
    db.workItem.updateMany.mockResolvedValue({ count: 0 });
    const result = await moveAllWorkAction(form({ fromStaffId: "asha", toStaffId: "bala" }));
    expect(result).toMatchObject({ ok: true });
    expect((result as { message: string }).message).toMatch(/already clear/);
  });

  it("records the cover with both ids and the return date", async () => {
    queueCoverCounts();
    await moveAllWorkAction(form({ fromStaffId: "asha", toStaffId: "bala" }));
    expect(auditCall().action).toBe("queue.cover");
    expect(auditCall().metadata).toMatchObject({
      from: "asha",
      to: "bala",
      giveBackAt: "2026-11-18T10:00:00.000Z",
    });
  });
});

describe("returnDueWorkAction", () => {
  it("runs the sweep and reports what came back", async () => {
    const result = await returnDueWorkAction();
    expect(result).toEqual({ ok: true, message: "Returned 2." });
    expect(auditCall().action).toBe("queue.giveback.run");
  });

  it("names the rows that stayed put because their original holder has gone", async () => {
    h.runGiveBack.mockResolvedValue({ scanned: 3, leadsReturned: 1, workReturned: 0, kept: 2 });
    const result = await returnDueWorkAction();
    expect(result).toMatchObject({ ok: true });
    expect((result as { message: string }).message).toBe(
      "Returned 1. 2 stayed put — whoever held them first is no longer active.",
    );
  });

  it("says how many rows it could not move, so nobody assumes the queue came back whole", async () => {
    h.runGiveBack.mockResolvedValue({ scanned: 3, leadsReturned: 2, workReturned: 0, kept: 0, failed: 1 });
    await expect(returnDueWorkAction()).resolves.toEqual({
      ok: true,
      message: "Returned 2. 1 could not be moved; run it again.",
    });
  });

  it("is safe to press twice: a second run finds nothing and says so", async () => {
    h.runGiveBack.mockResolvedValue({ scanned: 0, leadsReturned: 0, workReturned: 0, kept: 0 });
    await expect(returnDueWorkAction()).resolves.toMatchObject({
      ok: true,
      message: "Nothing is due back yet.",
    });
  });

  it("returns an error rather than throwing when the sweep fails", async () => {
    h.runGiveBack.mockRejectedValue(new Error("deadlock detected"));
    await expect(returnDueWorkAction()).resolves.toMatchObject({ ok: false, error: "deadlock detected" });
  });
});

describe("setMyRoutingAction", () => {
  const NOW = new Date("2026-12-08T10:00:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    db.staffMember.findUnique.mockResolvedValue({ id: "me", status: "active", onDutyUntil: null, queuePaused: false });
    db.staffMember.update.mockResolvedValue({ id: "me" });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("puts you on duty until the time your browser sent, and only you", async () => {
    const result = await setMyRoutingAction(
      form({ mode: "on-today", until: "2026-12-08T18:29:00.000Z", staffId: "someone-else" }),
    );
    expect(result).toMatchObject({ ok: true });
    expect(db.staffMember.findUnique.mock.calls[0]![0].where).toEqual({ id: "me" });
    expect(db.staffMember.update).toHaveBeenCalledWith({
      where: { id: "me" },
      data: { onDutyUntil: new Date("2026-12-08T18:29:00.000Z") },
      select: { id: true },
    });
    expect(auditCall()).toMatchObject({ action: "staff.duty", entityType: "StaffMember", entityId: "me" });
  });

  it("goes off duty by ending the window now, which the router reads as unavailable", async () => {
    await expect(setMyRoutingAction(form({ mode: "off" }))).resolves.toMatchObject({ ok: true });
    expect(db.staffMember.update.mock.calls[0]![0].data).toEqual({ onDutyUntil: NOW });
  });

  it("returns to always available by clearing the window", async () => {
    await expect(setMyRoutingAction(form({ mode: "always" }))).resolves.toMatchObject({ ok: true });
    expect(db.staffMember.update.mock.calls[0]![0].data).toEqual({ onDutyUntil: null });
  });

  it("pauses and resumes the queue, each its own audit event", async () => {
    await setMyRoutingAction(form({ mode: "pause" }));
    await setMyRoutingAction(form({ mode: "resume" }));
    expect(db.staffMember.update.mock.calls[0]![0].data).toEqual({ queuePaused: true });
    expect(db.staffMember.update.mock.calls[1]![0].data).toEqual({ queuePaused: false });
    expect(auditCall(0).action).toBe("staff.queue.pause");
    expect(auditCall(1).action).toBe("staff.queue.resume");
  });

  it("refuses a duty end in the past, a garbled one, or one days away", async () => {
    for (const until of ["2026-12-08T09:00:00.000Z", "tonight", "2026-12-11T10:00:00.000Z", ""]) {
      await expect(setMyRoutingAction(form({ mode: "on-today", until }))).resolves.toMatchObject({ ok: false });
    }
    expect(db.staffMember.update).not.toHaveBeenCalled();
  });

  it("refuses a mode it does not know", async () => {
    await expect(setMyRoutingAction(form({ mode: "holiday" }))).resolves.toMatchObject({ ok: false });
    expect(db.staffMember.findUnique).not.toHaveBeenCalled();
  });

  it("refuses a cutover sign-in and an inactive account in words", async () => {
    h.requireCapability.mockResolvedValueOnce({ staffId: "env:owner" });
    await expect(setMyRoutingAction(form({ mode: "pause" }))).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("no staff record"),
    });

    db.staffMember.findUnique.mockResolvedValue({ id: "me", status: "paused", onDutyUntil: null, queuePaused: false });
    await expect(setMyRoutingAction(form({ mode: "pause" }))).resolves.toMatchObject({ ok: false });
    expect(db.staffMember.update).not.toHaveBeenCalled();
  });
});

/**
 * Record reach: an "own" or "team" person acts only on work they can see. Out
 * of reach reads exactly like an item that does not exist.
 */
describe("record reach", () => {
  const OWN = { mode: "own", staffIds: ["me"], teamIds: [] };
  const TEAM = { mode: "team", staffIds: ["me", "mate"], teamIds: ["t-1"] };

  beforeEach(() => {
    db.workItem.count.mockReset();
    h.requireCapability.mockResolvedValue({ staffId: "me", scopes: [], reach: OWN });
  });

  it("refuses every single-item write on work outside the reach, before reading it", async () => {
    const writes = [
      () => setOutcomeAction(form({ id: "w-9", outcome: "done" })),
      () => undoOutcomeAction(form({ id: "w-9" })),
      () => setNotesAction(form({ id: "w-9", notes: "x" })),
      () => handOverWorkAction(form({ id: "w-9", assigneeId: "them" })),
      () => needHelpAction(form({ id: "w-9" })),
      () => answerProblemAction(form({ id: "w-9", reply: "Do this" })),
    ];
    for (const write of writes) {
      // The item exists, but not inside the reach.
      db.workItem.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
      await expect(write()).resolves.toEqual({ ok: false, error: "That item no longer exists." });
    }
    expect(db.workItem.count.mock.calls[1]![0].where).toEqual({ AND: [{ id: "w-9" }, { assigneeId: { in: ["me"] } }] });
    expect(db.workItem.findUnique).not.toHaveBeenCalled();
    expect(db.workItem.update).not.toHaveBeenCalled();
    expect(db.workItem.updateMany).not.toHaveBeenCalled();
  });

  it("still acts on work inside the reach", async () => {
    db.workItem.count.mockResolvedValue(1);
    await expect(setOutcomeAction(form({ id: "w-1", outcome: "done" }))).resolves.toMatchObject({ ok: true });
  });

  it("closes in bulk only the ticked rows the reach covers", async () => {
    await bulkOutcomeAction(form({ outcome: "done", ids: ["a", "b"] }));
    expect(db.workItem.updateMany.mock.calls[0]![0].where).toEqual({
      AND: [{ id: { in: ["a", "b"] }, status: "open" }, { assigneeId: { in: ["me"] } }],
    });
  });

  it("covers only the leads and work a 'team' reach can see", async () => {
    h.requireCapability.mockResolvedValue({ staffId: "me", scopes: [], reach: TEAM });
    db.staffMember.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      status: "active",
    }));

    await moveAllWorkAction(form({ fromStaffId: "mate", toStaffId: "me" }));

    for (const [args] of db.lead.updateMany.mock.calls) {
      expect(args.where.AND[1]).toEqual({ OR: [{ ownerId: { in: ["me", "mate"] } }, { teamId: { in: ["t-1"] } }] });
    }
    for (const [args] of db.workItem.updateMany.mock.calls) {
      expect(args.where.AND[1]).toEqual({ assigneeId: { in: ["me", "mate"] } });
    }
    expect(db.lead.updateMany).toHaveBeenCalledTimes(2);
    expect(db.workItem.updateMany).toHaveBeenCalledTimes(2);
  });

  it("leaves the every-queue early return to someone who sees all records", async () => {
    const result = await returnDueWorkAction();
    expect(result).toMatchObject({ ok: false });
    expect(h.runGiveBack).not.toHaveBeenCalled();
    expect(h.mutateAs).not.toHaveBeenCalled();
  });
});
