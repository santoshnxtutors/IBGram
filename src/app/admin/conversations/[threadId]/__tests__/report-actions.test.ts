import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Closing a message report — the operations half of §S4 safety.
 *
 * What this file guards:
 *
 *   1. **A closed report always says what was done.** The database refuses a
 *      closed report without a date and a written resolution. The action must
 *      refuse first, in a sentence, or the operator gets a raw CHECK error.
 *   2. **Closing is once.** Two operators on the same report both pass any
 *      read-then-write check; the second must match nothing rather than
 *      replace the first person's resolution with their own.
 *   3. **A no-op leaves no audit row.** "Closed" in the audit log for a report
 *      that was already closed is a record of something that did not happen.
 *   4. **Reading is not deciding.** Closing needs `convos.send`; the viewer
 *      level, which can read every conversation, cannot.
 *   5. **What the page shows, the page can close.** A message sent before its
 *      chat was mirrored has no `threadId`; the conversation page finds its
 *      report through the conversation, so the guard must too, or the close
 *      button answers "already closed" for a report that is still open.
 */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const db = vi.hoisted(() => ({ messageReport: { updateMany: vi.fn() } }));
const h = vi.hoisted(() => ({ mutateAs: vi.fn(), requireCapability: vi.fn(), audited: [] as unknown[] }));

vi.mock("../../../_lib/audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../../../_lib/access", () => ({
  requireCapability: h.requireCapability,
  AccessDeniedError: class extends Error {},
  isUnmigratedSchemaError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));
vi.mock("../../../_lib/threads", () => ({ isPlaceholderUserId: (id: string) => id.startsWith("env:") }));

const { resolveReportAction } = await import("../report-actions");

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

const VALID = {
  reportId: "r-1",
  threadId: "t-1",
  outcome: "actioned",
  resolution: "  Spoke to the tutor and recorded a warning.  ",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.audited = [];
  h.requireCapability.mockResolvedValue({ userId: "u-ops", username: "ops" });
  // Mirrors the real `mutateAs`: the audit row is written only when `run`
  // returns. A throw inside `run` rolls the whole transaction back.
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => {
    const result = await input.run(db);
    h.audited.push(input);
    return result;
  });
  db.messageReport.updateMany.mockResolvedValue({ count: 1 });
});

describe("resolveReportAction", () => {
  it("needs the capability to act on conversations, not just to read them", async () => {
    await resolveReportAction(form(VALID));
    expect(h.requireCapability).toHaveBeenCalledWith("convos.send");
  });

  it("refuses to close without saying what was done", async () => {
    const result = await resolveReportAction(form({ ...VALID, resolution: "  ok  " }));
    expect(result.ok).toBe(false);
    expect(db.messageReport.updateMany).not.toHaveBeenCalled();
  });

  it("closes only to actioned or dismissed — never back to open, never to a made-up state", async () => {
    for (const outcome of ["open", "deleted", ""]) {
      expect((await resolveReportAction(form({ ...VALID, outcome }))).ok).toBe(false);
    }
    expect(db.messageReport.updateMany).not.toHaveBeenCalled();
  });

  it("stamps the report closed, guarded on it still being open and in this conversation", async () => {
    const result = await resolveReportAction(form(VALID));

    expect(result).toEqual({ ok: true, message: "Closed as actioned." });
    const call = db.messageReport.updateMany.mock.calls[0]![0];
    // Both halves of "in this conversation": the message's own thread, and the
    // conversation that thread mirrors, which is the only link a message older
    // than the mirror has.
    expect(call.where).toEqual({
      id: "r-1",
      status: "open",
      message: { OR: [{ threadId: "t-1" }, { conversation: { thread: { id: "t-1" } } }] },
    });
    expect(call.data).toMatchObject({
      status: "actioned",
      resolution: "Spoke to the tutor and recorded a warning.",
      resolvedById: "u-ops",
    });
    expect(call.data.resolvedAt).toBeInstanceOf(Date);
    expect(h.audited).toHaveLength(1);
  });

  it("closes from the queue, which names no conversation because it shows every report", async () => {
    // A chat that was never mirrored has no conversation page, so the queue is
    // the only place its report can be closed. Requiring a thread here would
    // leave that report open for ever.
    const result = await resolveReportAction(
      form({ reportId: VALID.reportId, outcome: VALID.outcome, resolution: VALID.resolution }),
    );

    expect(result.ok).toBe(true);
    expect(db.messageReport.updateMany.mock.calls[0]![0].where).toEqual({ id: "r-1", status: "open" });
    expect(h.audited).toHaveLength(1);
  });

  it("tells the second operator it was already closed, and leaves no audit row for the no-op", async () => {
    db.messageReport.updateMany.mockResolvedValue({ count: 0 });
    const result = await resolveReportAction(form({ ...VALID, outcome: "dismissed" }));

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/already closed/);
    expect(h.audited).toHaveLength(0);
  });

  it("does not point resolvedById at a sign-in with no user row", async () => {
    h.requireCapability.mockResolvedValue({ userId: "env:owner", username: "owner" });
    await resolveReportAction(form(VALID));
    expect(db.messageReport.updateMany.mock.calls[0]![0].data.resolvedById).toBeNull();
  });

  it("answers in a sentence where the safety tables are missing", async () => {
    db.messageReport.updateMany.mockRejectedValue(Object.assign(new Error("no table"), { code: "P2021" }));
    const result = await resolveReportAction(form(VALID));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/safety migration/);
  });
});
