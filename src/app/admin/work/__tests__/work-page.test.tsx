import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The three work screens, RENDERED.
 *
 * A typecheck proves they compile; it proves nothing about whether they draw.
 * Two pages shipped broken earlier in this rebuild and both were found by a
 * human looking at a screen rather than by a test, so these are rendered here
 * and asserted on their markup.
 *
 * Five properties no other test can reach:
 *
 *   1. **Undo is only offered while it would work.** The server decides from
 *      `completedAt`; a row past the window must render no Undo at all, or the
 *      operator clicks a button that is always refused.
 *   2. **The late thing is visibly late.** The whole reason the ordering rule
 *      exists is that the red row is at the top.
 *   3. **Every column is budgeted, so the Ledger uses a fixed layout.** A
 *      partially budgeted table crushes the action column and wraps its
 *      buttons one letter per line. That has shipped here once.
 *   4. **A missing table degrades to a sentence,** not a 500 — the Phase 4
 *      migration has not reached every environment.
 *   5. **A cutover sign-in with no staff row gets an explanation,** not an
 *      empty list that looks like a clear day.
 */

const h = vi.hoisted(() => ({
  workFindMany: vi.fn(),
  workCount: vi.fn(),
  workGroupBy: vi.fn(),
  leadGroupBy: vi.fn(),
  leadCount: vi.fn(),
  staffFindMany: vi.fn(),
  staffFindUnique: vi.fn(),
  requireCapability: vi.fn(),
  showContact: vi.fn(),
  tableReady: vi.fn(),
  commentFindMany: vi.fn(),
  leadFindMany: vi.fn(),
  contactLeadFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    workItem: { findMany: h.workFindMany, count: h.workCount, groupBy: h.workGroupBy },
    lead: { groupBy: h.leadGroupBy, count: h.leadCount, findMany: h.leadFindMany },
    staffMember: { findMany: h.staffFindMany, findUnique: h.staffFindUnique },
    workComment: { findMany: h.commentFindMany },
    contactLead: { findMany: h.contactLeadFindMany },
  },
}));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));

vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: h.tableReady }));

vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: h.requireCapability,
  canSeeContactDetails: h.showContact,
  getStaffContext: vi.fn(),
  AccessDeniedError: class extends Error {},
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

/**
 * `renderToString` mounts no app router, so any client component reaching for
 * `useRouter` throws "invariant expected app router to be mounted". Mocked at
 * the router rather than component by component, for the reason the demand
 * desk's test gives: stubbing each control would also stub the thing under test.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/work",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

// "Today" is the runner's local day, and the rows below sit hours either side of now. Pin the
// clock to midday so a run near midnight (CI runs in UTC) cannot push a row onto another day.
beforeEach(() => {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(noon);
});
afterEach(() => {
  vi.useRealTimers();
});

const WorkPage = (await import("../page")).default;
const ProblemsPage = (await import("../../problems/page")).default;
const CoverPage = (await import("../../cover/page")).default;

/** React writes `<!-- -->` between adjacent text children. */
async function render(Page: () => Promise<React.ReactElement>): Promise<string> {
  return renderToString(await Page()).replace(/<!-- -->/g, "");
}

const ASHA = { id: "me", user: { username: "asha", firstName: "Asha", lastName: "R" } };
const BALA = { id: "bala", user: { username: "bala", firstName: "Bala", lastName: "K" } };

function workRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "w-1",
    type: "call",
    title: "Call Priya about Friday",
    notes: null,
    status: "open",
    outcome: null,
    priority: 2,
    dueAt: null,
    needsHelp: false,
    helpAnsweredAt: null,
    completedAt: null,
    giveBackAt: null,
    createdAt: new Date("2026-11-11T08:00:00"),
    leadId: null,
    subjectType: null,
    subjectId: null,
    assignee: ASHA,
    handedFrom: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "me", scopes: [] });
  h.workFindMany.mockResolvedValue([workRow()]);
  h.workCount.mockResolvedValue(0);
  h.workGroupBy.mockResolvedValue([]);
  h.leadGroupBy.mockResolvedValue([]);
  h.leadCount.mockResolvedValue(0);
  h.staffFindMany.mockResolvedValue([ASHA, BALA]);
  h.staffFindUnique.mockResolvedValue({ id: "me", status: "active", onDutyUntil: null, queuePaused: false });
  h.showContact.mockResolvedValue(false);
  h.tableReady.mockResolvedValue(true);
  h.commentFindMany.mockResolvedValue([]);
  h.leadFindMany.mockResolvedValue([]);
  h.contactLeadFindMany.mockResolvedValue([]);
});

describe("my work today renders", () => {
  it("draws the heading, the metrics and the row", async () => {
    const html = await render(WorkPage);
    expect(html).toContain("My work today");
    expect(html).toContain("Overdue");
    expect(html).toContain("Done today");
    expect(html).toContain("Call Priya about Friday");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
  });

  it("says 'No date' rather than a dash for undated work", async () => {
    const html = await render(WorkPage);
    // A dash in a Due column reads as a rendering fault; the words do not.
    expect(html).toContain("No date");
  });

  it("budgets every column, so the Ledger uses a fixed layout", async () => {
    const html = await render(WorkPage);
    // The colgroup is only emitted when EVERY column declares a width. Without
    // it the browser auctions the widths and the action column loses.
    expect(html).toContain("<colgroup>");
  });

  it("paints the spine red on something already late", async () => {
    h.workFindMany.mockResolvedValue([
      workRow({ dueAt: new Date(Date.now() - 3 * 60 * 60_000) }),
    ]);
    const html = await render(WorkPage);
    expect(html).toContain('data-state="danger"');
  });

  it("puts the late row above the merely urgent one", async () => {
    h.workFindMany.mockResolvedValue([
      workRow({ id: "later", title: "Urgent but next week", priority: 1, dueAt: new Date(Date.now() + 2 * 60 * 60_000) }),
      workRow({ id: "late", title: "Late since this morning", priority: 3, dueAt: new Date(Date.now() - 60 * 60_000) }),
    ]);
    const html = await render(WorkPage);
    expect(html.indexOf("Late since this morning")).toBeLessThan(html.indexOf("Urgent but next week"));
  });

  it("offers the one-tap outcomes and the bulk bar", async () => {
    const html = await render(WorkPage);
    expect(html).toContain("No answer");
    expect(html).toContain("Tick rows, then:");
    // The checkbox the bulk form collects. Without the name there is no
    // selection at all, and the bar would silently do nothing.
    expect(html).toContain('name="ids"');
  });

  it("explains an empty day instead of showing a blank table", async () => {
    h.workFindMany.mockResolvedValue([]);
    const html = await render(WorkPage);
    expect(html).toContain("Nothing owed today");
  });

  it("degrades to a message when the migration has not run", async () => {
    h.workFindMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));
    const html = await render(WorkPage);
    expect(html).toContain("not available on this environment");
    expect(html).toContain("Phase 4 migration");
  });

  it("tells a cutover sign-in with no staff row why its list is empty", async () => {
    h.requireCapability.mockResolvedValue({ staffId: "env:owner", scopes: [] });
    const html = await render(WorkPage);
    expect(html).toContain("no staff record yet");
    // And it asked the database nothing, because there is no id to ask about.
    expect(h.workFindMany).not.toHaveBeenCalled();
  });

  it("offers your own duty and pause switches, and says where new leads go", async () => {
    const html = await render(WorkPage);
    expect(html).toContain("No duty window set");
    expect(html).toContain("On duty today");
    expect(html).toContain("Pause my queue");
    expect(html).toContain("new leads can be routed to you.");
    // Read for the signed-in person only.
    expect(h.staffFindUnique.mock.calls[0]![0].where).toEqual({ id: "me" });
  });

  it("shows a paused queue as paused, with the switch to resume it", async () => {
    h.staffFindUnique.mockResolvedValue({
      id: "me",
      status: "active",
      onDutyUntil: new Date(Date.now() + 3 * 60 * 60_000),
      queuePaused: true,
    });
    const html = await render(WorkPage);
    expect(html).toContain("On duty");
    expect(html).toContain("Go off duty");
    expect(html).toContain("Queue paused");
    expect(html).toContain("Resume my queue");
    expect(html).toContain("new leads go to someone else.");
  });

  it("shows no duty switches to a cutover sign-in, which nothing is routed to", async () => {
    h.requireCapability.mockResolvedValue({ staffId: "env:owner", scopes: [] });
    const html = await render(WorkPage);
    expect(html).not.toContain("Pause my queue");
    expect(h.staffFindUnique).not.toHaveBeenCalled();
  });

  it("shows the comment thread with its proof link, and the control to add one", async () => {
    h.commentFindMany.mockResolvedValue([
      {
        id: "c-1",
        workItemId: "w-1",
        authorLabel: "asha",
        body: "Left a voicemail",
        attachmentKey: "work-proof/w-1/1-abc.png",
        attachmentName: "call-log.png",
        createdAt: new Date("2026-11-11T09:00:00"),
      },
    ]);
    const html = await render(WorkPage);
    expect(html).toContain("Comments (1)");
    expect(h.commentFindMany.mock.calls[0]![0].where).toEqual({ workItemId: { in: ["w-1"] } });
  });

  it("offers no comment control before the migration", async () => {
    h.tableReady.mockResolvedValue(false);
    const html = await render(WorkPage);
    expect(html).not.toContain("Comment or proof");
    expect(h.commentFindMany).not.toHaveBeenCalled();
  });

  it("puts a masked, reveal-gated number on an open call, and never the number itself", async () => {
    h.workFindMany.mockResolvedValue([workRow({ leadId: "lead-1" })]);
    h.leadFindMany.mockResolvedValue([{ id: "lead-1", sourceType: "ContactLead", sourceId: "cl-1" }]);
    h.contactLeadFindMany.mockResolvedValue([{ id: "cl-1", phone: "+91 98765 43210" }]);

    const html = await render(WorkPage);
    expect(html).toContain("reveal");
    expect(html).not.toContain("98765 43210");
    expect(html).not.toContain("tel:");
  });

  it("gives someone who may read contact details a straight tel: link", async () => {
    h.showContact.mockResolvedValue(true);
    h.workFindMany.mockResolvedValue([workRow({ leadId: "lead-1" })]);
    h.leadFindMany.mockResolvedValue([{ id: "lead-1", sourceType: "ContactLead", sourceId: "cl-1" }]);
    h.contactLeadFindMany.mockResolvedValue([{ id: "cl-1", phone: "+91 98765 43210" }]);

    const html = await render(WorkPage);
    expect(html).toContain('href="tel:+919876543210"');
    expect(html).toContain("Call +91 98765 43210");
  });

  it("never selects a secret column", async () => {
    await render(WorkPage);
    const select = JSON.stringify(h.workFindMany.mock.calls[0]![0].select);
    expect(select).not.toMatch(/passwordHash|secret|token/i);
  });
});

describe("undo is offered only while it would work", () => {
  const closed = (secondsAgo: number) =>
    workRow({
      status: "done",
      outcome: "done",
      completedAt: new Date(Date.now() - secondsAgo * 1000),
    });

  it("renders Undo on something finished seconds ago", async () => {
    h.workFindMany.mockResolvedValue([closed(20)]);
    const html = await render(WorkPage);
    expect(html).toContain(">Undo<");
  });

  it("renders no Undo once the two minutes have passed", async () => {
    h.workFindMany.mockResolvedValue([closed(600)]);
    const html = await render(WorkPage);
    // A control the server would always refuse is worse than no control.
    expect(html).not.toContain(">Undo<");
    // The row is still there, showing what happened to it.
    expect(html).toContain("Call Priya about Friday");
  });

  it("offers no outcome buttons on a row that is already closed", async () => {
    h.workFindMany.mockResolvedValue([closed(20)]);
    const html = await render(WorkPage);
    // Scoped to the row's own action cell: the same four labels are also the
    // bulk bar's buttons above the table, so asserting over the whole page
    // would pass or fail for a reason that has nothing to do with this row.
    const rowActions = html.slice(html.lastIndexOf('data-label="Came from"'));
    expect(rowActions).toContain(">Undo<");
    expect(rowActions).not.toContain(">Rescheduled<");
    expect(rowActions).not.toContain(">Need help<");
  });
});

describe("cover shows who holds what", () => {
  it("names the person it came from and when it goes back", async () => {
    h.workFindMany.mockResolvedValue([
      workRow({ handedFrom: BALA, giveBackAt: new Date("2026-11-18T10:00:00") }),
    ]);
    const html = await render(WorkPage);
    expect(html).toContain("Bala K");
    expect(html).toContain("back");
  });
});

describe("the problems queue renders", () => {
  beforeEach(() => {
    h.workFindMany.mockResolvedValue([
      workRow({ needsHelp: true, notes: "Called twice\nAsked: Parent wants a refund", assignee: BALA }),
    ]);
  });

  it("draws the queue with the question that was asked", async () => {
    const html = await render(ProblemsPage);
    expect(html).toContain("Problems");
    expect(html).toContain("Bala K");
    expect(html).toContain("Asked: Parent wants a refund");
    // Only the LAST note line: a day of appended notes in one cell pushes the
    // answer controls off the screen.
    expect(html).not.toContain("Called twice");
    expect(html).not.toContain("undefined");
  });

  it("offers reply, take and assign in the row", async () => {
    const html = await render(ProblemsPage);
    expect(html).toContain(">Reply<");
    expect(html).toContain(">Take<");
    expect(html).toContain("Assign to…");
  });

  it("asks only for open items, which is what keeps a finished one out of the queue", async () => {
    await render(ProblemsPage);
    // The read is the filter. An outcome that cleared `needsHelp` instead was
    // lost the moment somebody undid it.
    expect(h.workFindMany.mock.calls[0]![0].where).toEqual({ needsHelp: true, status: "open" });
  });

  it("is gated on the capability only leads and owners hold", async () => {
    await render(ProblemsPage);
    expect(h.requireCapability).toHaveBeenCalledWith("people.edit");
  });

  it("treats nobody being stuck as a success state, not a blank table", async () => {
    h.workFindMany.mockResolvedValue([]);
    const html = await render(ProblemsPage);
    expect(html).toContain("Nobody is stuck");
  });

  it("degrades to a message when the migration has not run", async () => {
    h.workFindMany.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const html = await render(ProblemsPage);
    expect(html).toContain("Phase 4 migration");
  });
});

describe("the cover desk renders", () => {
  beforeEach(() => {
    h.staffFindMany.mockResolvedValue([
      { id: "me", status: "active", user: ASHA.user },
      { id: "bala", status: "active", user: BALA.user },
    ]);
    h.leadGroupBy.mockResolvedValue([{ ownerId: "me", _count: { _all: 12 } }]);
    h.workGroupBy.mockResolvedValue([{ assigneeId: "me", _count: { _all: 5 } }]);
    h.leadCount.mockResolvedValue(0);
    h.workCount.mockResolvedValue(0);
  });

  it("states the seven days on the control, so cover is not mistaken for a transfer", async () => {
    const html = await render(CoverPage);
    expect(html).toContain("Cover for 7 days");
    expect(html).toContain("Move everything from");
  });

  it("shows each person's open counts so the covering colleague is a choice, not a guess", async () => {
    const html = await render(CoverPage);
    expect(html).toContain("Asha R");
    expect(html).toContain("12");
    expect(html).toContain("Bala K");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
  });

  it("offers the reverse, and says when nothing is waiting for it", async () => {
    const html = await render(CoverPage);
    expect(html).toContain("Return everything past its date");
    expect(html).toContain("Nothing is overdue for return");
  });

  it("warns in the rail when rows are past their return date", async () => {
    h.leadCount.mockResolvedValue(3);
    h.workCount.mockResolvedValue(1);
    const html = await render(CoverPage);
    expect(html).toContain("4 past their return date");
  });

  it("is gated on the capability only leads and owners hold", async () => {
    await render(CoverPage);
    expect(h.requireCapability).toHaveBeenCalledWith("people.edit");
  });

  it("degrades to a message when the migration has not run", async () => {
    h.leadGroupBy.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    const html = await render(CoverPage);
    expect(html).toContain("Phase 4 migration");
  });
});

/** Record reach: the shared screens show and count only the work a person can see. */
describe("record reach on the work screens", () => {
  const OWN = { staffId: "me", scopes: [], reach: { mode: "own", staffIds: ["me"], teamIds: [] } };
  const TEAM = { staffId: "me", scopes: [], reach: { mode: "team", staffIds: ["me", "bala"], teamIds: ["t-1"] } };

  it("shows an 'own' viewer only their own raised hands, and counts only those", async () => {
    h.requireCapability.mockResolvedValue(OWN);
    await render(ProblemsPage);
    expect(h.workFindMany.mock.calls[0]![0].where).toEqual({
      AND: [{ needsHelp: true, status: "open" }, { assigneeId: { in: ["me"] } }],
    });
    expect(JSON.stringify(h.workCount.mock.calls[0]![0].where)).toContain('"assigneeId":{"in":["me"]}');
  });

  it("shows an 'all' viewer every raised hand", async () => {
    h.requireCapability.mockResolvedValue({ staffId: "me", scopes: [], reach: { mode: "all", staffIds: [], teamIds: [] } });
    await render(ProblemsPage);
    expect(h.workFindMany.mock.calls[0]![0].where).toEqual({ needsHelp: true, status: "open" });
  });

  it("counts a 'team' viewer's cover desk inside their team, and offers no every-queue return", async () => {
    h.requireCapability.mockResolvedValue(TEAM);
    const html = await render(CoverPage);
    expect(h.leadGroupBy.mock.calls[0]![0].where).toEqual({
      AND: [{ closedAt: null }, { OR: [{ ownerId: { in: ["me", "bala"] } }, { teamId: { in: ["t-1"] } }] }],
    });
    for (const [args] of h.workGroupBy.mock.calls) {
      expect(args.where.AND[1]).toEqual({ assigneeId: { in: ["me", "bala"] } });
    }
    expect(html).not.toContain("Return everything past its date");
    expect(html).toContain("returned on schedule");
  });

  it("gives no number for a call about a lead outside the viewer's reach", async () => {
    h.requireCapability.mockResolvedValue(OWN);
    h.workFindMany.mockResolvedValue([workRow({ leadId: "lead-1" })]);
    await render(WorkPage);
    expect(h.leadFindMany.mock.calls[0]![0].where).toEqual({
      AND: [{ id: { in: ["lead-1"] } }, { ownerId: { in: ["me"] } }],
    });
  });
});
