import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReportRow } from "../message-reports";

vi.mock("server-only", () => ({}));

/**
 * A report that was filed is a report staff can see. RENDERED, because every
 * failure here looked fine to the type checker:
 *
 *   1. **A message older than the thread.** A tutoring message sent before its
 *      chat was mirrored into a thread has `threadId` null. The conversation
 *      page looked reports up by `threadId` alone, so the report was accepted,
 *      the child was told the team would review it, and no page showed it.
 *   2. **A chat with no thread at all.** It has no conversation page, so the
 *      queue is the only place its report exists for staff, and it must be
 *      closable there.
 *   3. **A report with a page is linked to it,** including a message older
 *      than the thread whose conversation has since been mirrored. A link
 *      that lands on a page not showing the report is a dead end.
 *   4. **A failed read is not an empty queue.** "Nothing waiting" when nobody
 *      could look is the worst sentence a safety queue can print.
 */

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  blocks: vi.fn(),
  canned: vi.fn(),
  loadThread: vi.fn(),
  can: vi.fn(),
  recordAccess: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    messageReport: { findMany: h.findMany, count: h.count },
    userBlock: { findMany: h.blocks },
    cannedReply: { findMany: h.canned },
  },
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({
    staffId: "s-ops",
    userId: "u-ops",
    capabilities: new Set(["convos.view", "convos.send"]),
  })),
  getStaffContext: vi.fn(async () => ({ staffId: "s-ops", userId: "u-ops", username: "ops", capabilities: [] })),
  can: h.can,
  isUnmigratedSchemaError: (e: unknown) => (e as { code?: string })?.code === "P2021",
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
  AccessDeniedError: class extends Error {},
}));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: vi.fn(),
  recordAccess: h.recordAccess,
  AuditRequiredError: class extends Error {},
}));
// The real `personName` and friends; only the loader that opens a thread (and
// writes an access-log row doing it) is replaced.
vi.mock("@/app/admin/_lib/threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/admin/_lib/threads")>()),
  loadThreadForAdmin: h.loadThread,
}));
vi.mock("@/app/admin/_lib/thread-actions", () => ({
  joinThreadAction: vi.fn(),
  observeThreadAction: vi.fn(),
  openSupportThreadAction: vi.fn(),
  replyAsStaffAction: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/conversations",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const ThreadPage = (await import("../[threadId]/page")).default;
const QueuePage = (await import("../reports/page")).default;

/** React writes `<!-- -->` between adjacent text children. */
function clean(html: string): string {
  return html.replace(/<!-- -->/g, "");
}

const ASHA = { firstName: "Asha", lastName: "Rao", username: "asha" };
const RAVI = { firstName: "Ravi", lastName: "Iyer", username: "ravi" };

/** Asha (the student) reporting Ravi (the tutor), on a message with no thread unless told otherwise. */
function report(id: string, message: Partial<ReportRow["message"]> = {}, over: Partial<ReportRow> = {}): ReportRow {
  return {
    id,
    reason: "harassment",
    note: null,
    status: "open",
    createdAt: new Date("2026-11-20T10:00:00Z"),
    resolvedAt: null,
    resolution: null,
    reporterId: "u-asha",
    reporter: ASHA,
    message: {
      id: `m-${id}`,
      body: "Send me your number.",
      kind: "text",
      deletedAt: null,
      threadId: null,
      senderId: "u-ravi",
      sender: RAVI,
      conversation: { thread: null },
      ...message,
    },
    ...over,
  };
}

/** The queue reads open and closed reports in two queries; answer each by its status filter. */
function queue(open: ReportRow[], closed: ReportRow[] = [], openCount = open.length) {
  h.findMany.mockImplementation(async ({ where }: { where: { status: unknown } }) =>
    where.status === "open" ? open : closed,
  );
  h.count.mockResolvedValue(openCount);
}

function person(userId: string, role: string, name: string) {
  return {
    id: `p-${userId}`,
    userId,
    role,
    invisible: false,
    leftAt: null,
    lastReadAt: null,
    acknowledgedAt: null,
    name,
    email: "a***@example.com",
    city: null,
  };
}

const PEOPLE = [person("u-asha", "student", "Asha Rao"), person("u-ravi", "tutor", "Ravi Iyer")];

beforeEach(() => {
  vi.clearAllMocks();
  h.can.mockResolvedValue(true);
  h.blocks.mockResolvedValue([]);
  h.canned.mockResolvedValue([]);
  queue([]);
  h.loadThread.mockResolvedValue({
    error: null,
    detail: {
      thread: {
        id: "t-1",
        kind: "tutoring",
        subject: null,
        status: "active",
        permanent: true,
        lastMessageAt: new Date("2026-11-21T10:00:00Z"),
        firstStaffReplyAt: null,
        createdAt: new Date("2026-11-21T09:00:00Z"),
        messageCount: 1,
        participants: PEOPLE,
        waitingMinutes: null,
        sla: null,
      },
      visible: PEOPLE,
      all: PEOPLE,
      // Only the message sent since the mirror: the reported one predates it.
      messages: [
        {
          id: "m-new",
          kind: "text",
          body: "See you on Thursday.",
          senderId: "u-ravi",
          attachmentName: null,
          senderName: "Ravi Iyer",
          deletedAt: null,
          createdAt: new Date("2026-11-21T10:00:00Z"),
        },
      ],
      privileged: false,
      logged: false,
      mayJoin: false,
      maySend: true,
    },
  });
});

describe("a conversation's page", () => {
  it("finds a report on a message older than the thread, through the conversation the thread mirrors", async () => {
    h.findMany.mockResolvedValue([report("r-old", { conversation: { thread: { id: "t-1" } } })]);

    const html = clean(renderToString(await ThreadPage({ params: Promise.resolve({ threadId: "t-1" }) })));

    expect(h.findMany.mock.calls[0]![0].where.message.OR).toContainEqual({ conversation: { thread: { id: "t-1" } } });
    expect(html).toContain("Safety · 1 open");
    expect(html).toContain('id="report-r-old"');
    expect(html).toContain("Send me your number.");
    // Said, rather than leaving the operator to hunt the transcript for it.
    expect(html).toContain("sent before this chat was copied into the inbox, so it is not in the transcript below");
    expect(html).toContain("Close report");
    expect(html).toContain('href="/admin/conversations/reports"');
  });

  it("draws the transcript with the shared thread UI, naming who said what and marking a reported line", async () => {
    h.findMany.mockResolvedValue([report("r-new", { id: "m-new", threadId: "t-1" })]);

    const html = clean(renderToString(await ThreadPage({ params: Promise.resolve({ threadId: "t-1" }) })));

    expect(html).toContain('id="msg-m-new"');
    expect(html).toContain("See you on Thursday.");
    // Staff read other people's threads, where an unnamed bubble means nobody.
    // The author line inside the bubble, not the participant list above it.
    expect(html).toMatch(/font-semibold text-\[var\(--ac-navy-500\)\]">Ravi Iyer</);
    expect(html).toMatch(/text-\[var\(--ac-danger\)\][^"]*">Reported</);
  });

  it("names a sender with no seat, as a broadcast's author has none, without adding them to the thread", async () => {
    const detail = (await h.loadThread()).detail;
    h.loadThread.mockResolvedValue({
      error: null,
      detail: {
        ...detail,
        thread: { ...detail.thread, kind: "broadcast", subject: "Holiday timetable" },
        messages: [
          { ...detail.messages[0], id: "m-b", senderId: "u-priya", senderName: "Priya Nair", body: "Classes pause on the 25th." },
        ],
      },
    });

    const html = clean(renderToString(await ThreadPage({ params: Promise.resolve({ threadId: "t-1" }) })));

    expect(html).toMatch(/font-semibold text-\[var\(--ac-navy-500\)\]">Priya Nair</);
    // Once: on the bubble, and not in the pane's header or the "who is in it" list.
    expect(html.match(/Priya Nair/g)).toHaveLength(1);
  });

  it("asks operations to join a tutoring thread before replying, instead of offering a box that would be refused", async () => {
    const html = clean(renderToString(await ThreadPage({ params: Promise.resolve({ threadId: "t-1" }) })));

    expect(html).toContain("Join this conversation before replying. Both people in it are told when operations joins.");
    expect(html).not.toContain("Send reply");
    expect(h.canned).not.toHaveBeenCalled();
  });

  it("offers the reply box with the canned replies, filtered by tag, on a support thread", async () => {
    const detail = (await h.loadThread()).detail;
    h.loadThread.mockResolvedValue({
      error: null,
      detail: { ...detail, thread: { ...detail.thread, kind: "support", subject: "Class link broken" } },
    });
    h.canned.mockResolvedValue([
      { id: "cr-1", title: "Link resent", body: "We have sent a fresh class link.", tags: ["classes"] },
      { id: "cr-2", title: "Refund started", body: "Your refund is on its way.", tags: ["money"] },
    ]);

    const html = clean(renderToString(await ThreadPage({ params: Promise.resolve({ threadId: "t-1" }) })));

    expect(html).toContain("Reply as IB Gram operations");
    expect(html).toContain("Send reply");
    expect(html).toContain("Link resent");
    expect(html).toContain("All tags");
    expect(html).toContain(">classes</option>");
    expect(h.canned.mock.calls[0]![0].where).toEqual({ surface: "threads", enabled: true });
  });

  it("says the canned replies are not set up, rather than showing an empty picker", async () => {
    const detail = (await h.loadThread()).detail;
    h.loadThread.mockResolvedValue({ error: null, detail: { ...detail, thread: { ...detail.thread, kind: "support" } } });
    h.canned.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));

    const html = clean(renderToString(await ThreadPage({ params: Promise.resolve({ threadId: "t-1" }) })));

    expect(html).toContain("Canned replies are not set up on this environment yet.");
    expect(html).toContain("Send reply");
  });
});

describe("the safety-report queue", () => {
  it("shows a report whose chat has no conversation page, and offers to close it there", async () => {
    queue([report("r-orphan")]);

    const html = clean(renderToString(await QueuePage()));

    expect(html).toContain("Open · 1");
    expect(html).toContain("Harassment or bullying");
    expect(html).toContain("reported by Asha Rao");
    expect(html).toContain("Send me your number.");
    expect(html).toContain("so this report shows only here");
    expect(html).toContain("Close report");
  });

  it("logs that staff read the reported messages, as opening a conversation does", async () => {
    // The queue prints every reported message's body; without this it was the
    // one place staff could read private messages and leave no trace.
    queue([report("r-1")], [report("r-2", {}, { status: "dismissed" })]);
    h.recordAccess.mockClear();

    await QueuePage();

    expect(h.recordAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "thread.read",
        userId: "u-ops",
        meta: expect.objectContaining({ surface: "safety-reports", staffId: "s-ops", reportIds: ["r-1", "r-2"] }),
      }),
    );
  });

  it("logs nothing when the queue is empty, because nothing private was shown", async () => {
    queue([]);
    h.recordAccess.mockClear();
    await QueuePage();
    expect(h.recordAccess).not.toHaveBeenCalled();
  });

  it("links a report that has a page to the report on that page", async () => {
    queue([
      report("r-threaded", { threadId: "t-1" }),
      // Older than the mirror, in a chat mirrored since: reachable only
      // through the conversation, which is how its page now finds it.
      report("r-premirror", { conversation: { thread: { id: "t-9" } } }),
    ]);

    const html = clean(renderToString(await QueuePage()));

    expect(html).toContain('href="/admin/conversations/t-1#report-r-threaded"');
    expect(html).toContain('href="/admin/conversations/t-9#report-r-premirror"');
    expect(html).not.toContain("shows only here");
  });

  it("shows the block that came with a report, because a chat with no page lists its blocks nowhere else", async () => {
    queue([report("r-orphan")]);
    h.blocks.mockResolvedValue([{ blockerId: "u-asha", blockedId: "u-ravi" }]);

    const html = clean(renderToString(await QueuePage()));

    expect(html).toContain("Asha Rao blocked Ravi Iyer");
  });

  it("keeps a closed report readable, with what was decided", async () => {
    queue(
      [],
      [
        report("r-done", {}, {
          status: "actioned",
          resolvedAt: new Date("2026-11-22T10:00:00Z"),
          resolution: "Warned the tutor and recorded it on his file.",
        }),
      ],
    );

    const html = clean(renderToString(await QueuePage()));

    expect(html).toContain("No report is waiting for a decision.");
    expect(html).toContain("Recently closed");
    expect(html).toContain("Warned the tutor and recorded it on his file.");
    expect(html).not.toContain("Close report");
  });

  it("says when the open reports run past what the page shows", async () => {
    queue([report("r-1")], [], 240);

    const html = clean(renderToString(await QueuePage()));

    expect(html).toContain("Showing the oldest 1 of 240 open reports.");
  });

  it("says the safety migration has not run, instead of an empty queue", async () => {
    h.findMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));

    const html = clean(renderToString(await QueuePage()));

    expect(html).toContain("the safety migration has not run");
    expect(html).not.toContain("No report is waiting");
  });

  it("says the read failed, instead of an empty queue", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    h.findMany.mockRejectedValue(new Error("connection reset"));

    const html = clean(renderToString(await QueuePage()));

    expect(html).toContain('role="alert"');
    expect(html).toContain("That is not the same as there being none");
    expect(html).not.toContain("No report is waiting");
    quiet.mockRestore();
  });
});
