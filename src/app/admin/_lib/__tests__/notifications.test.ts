import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * The inbox, read and cleared.
 *
 * The security boundary of this surface is not the capability — every level
 * holds the one it gates on, because everybody gets notified. It is that no
 * caller can name whose inbox to read or clear:
 *
 *   1. **Reads take no staff id.** `myInbox()` resolves the viewer from the
 *      session; there is no parameter a query string could reach.
 *   2. **Writes scope in the WHERE.** `updateMany({ id, staffId })` means
 *      somebody else's escalation matches zero rows rather than being marked
 *      read — which would make a breach vanish from the one place it was going
 *      to be seen.
 *
 * And the ordering, which looks cosmetic and is not: unread rows have a null
 * `readAt`, and Postgres sorts nulls LAST ascending, so the obvious orderBy
 * buries every unread notice under the whole read history.
 */

const db = vi.hoisted(() => ({
  notification: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
}));

const h = vi.hoisted(() => ({
  getStaffContext: vi.fn(),
  requireCapability: vi.fn(),
  mutateAs: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  getStaffContext: h.getStaffContext,
  requireCapability: h.requireCapability,
  AccessDeniedError: class extends Error {},
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

const { INBOX_LIMIT, myInbox, unreadNotificationCount } = await import("../notifications");
const { markAllNotificationsReadAction, markNotificationReadAction } = await import(
  "../notification-actions"
);

function form(entries: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

const ROW = {
  id: "n-1",
  kind: "lead.sla_breached",
  title: "A lead went unanswered past its SLA",
  body: "The reply deadline passed.",
  href: "/admin/demand?focus=lead-1",
  priority: "urgent",
  subjectType: "Lead",
  subjectId: "lead-1",
  readAt: null,
  createdAt: new Date("2026-11-11T15:00:00Z"),
};

const MISSING_TABLE = Object.assign(new Error("relation does not exist"), { code: "P2021" });

beforeEach(() => {
  vi.clearAllMocks();
  // The action now checks the notice is the viewer's own BEFORE opening an
  // audited write, so a no-op no longer leaves an audit row claiming a read
  // that did not happen. Specs that expect a successful mark need this to hit.
  db.notification.findFirst.mockResolvedValue({ id: "n-1" });
  h.getStaffContext.mockResolvedValue({ staffId: "me" });
  h.requireCapability.mockResolvedValue({ staffId: "me", userId: "u-1" });
  h.mutateAs.mockImplementation(
    async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db),
  );
  db.notification.findMany.mockResolvedValue([ROW]);
  db.notification.count.mockResolvedValue(1);
  db.notification.updateMany.mockResolvedValue({ count: 1 });
});

describe("myInbox", () => {
  it("reads only the viewer's own notifications", async () => {
    await expect(myInbox()).resolves.toEqual({ rows: [ROW], unread: 1, error: null });
    expect(db.notification.findMany.mock.calls[0]![0].where).toEqual({ staffId: "me" });
    expect(db.notification.count.mock.calls[0]![0].where).toEqual({ staffId: "me", readAt: null });
  });

  it("puts unread first, newest first, with nulls ordered explicitly", async () => {
    await myInbox();
    expect(db.notification.findMany.mock.calls[0]![0].orderBy).toEqual([
      { readAt: { sort: "asc", nulls: "first" } },
      { createdAt: "desc" },
    ]);
  });

  it("takes one screenful by default and cannot be asked for more", async () => {
    await myInbox();
    expect(db.notification.findMany.mock.calls[0]![0].take).toBe(INBOX_LIMIT);

    await myInbox(10_000);
    expect(db.notification.findMany.mock.calls[1]![0].take).toBe(INBOX_LIMIT);

    await myInbox(0);
    expect(db.notification.findMany.mock.calls[2]![0].take).toBe(1);
  });

  it("asks for nothing when nobody is signed in", async () => {
    h.getStaffContext.mockResolvedValue(null);
    await expect(myInbox()).resolves.toEqual({ rows: [], unread: 0, error: null });
    expect(db.notification.findMany).not.toHaveBeenCalled();
  });

  it("explains a missing migration instead of throwing", async () => {
    db.notification.findMany.mockRejectedValue(MISSING_TABLE);
    const inbox = await myInbox();
    expect(inbox.rows).toEqual([]);
    expect(inbox.error).toMatch(/Phase 4 migration/);
  });

  it("reports any other database failure as a sentence, not a 500", async () => {
    db.notification.count.mockRejectedValue(new Error("connection terminated"));
    await expect(myInbox()).resolves.toEqual({
      rows: [],
      unread: 0,
      error: "connection terminated",
    });
  });

  it("never selects a column it has no business reading", async () => {
    await myInbox();
    const select = JSON.stringify(db.notification.findMany.mock.calls[0]![0].select);
    expect(select).not.toMatch(/passwordHash|secret|token/i);
    expect(select).toContain("readAt");
  });
});

describe("unreadNotificationCount", () => {
  it("counts the viewer's unread notices", async () => {
    db.notification.count.mockResolvedValue(4);
    await expect(unreadNotificationCount()).resolves.toBe(4);
    expect(db.notification.count.mock.calls[0]![0].where).toEqual({ staffId: "me", readAt: null });
  });

  it("is zero, not an error, with nobody signed in", async () => {
    h.getStaffContext.mockResolvedValue(null);
    await expect(unreadNotificationCount()).resolves.toBe(0);
    expect(db.notification.count).not.toHaveBeenCalled();
  });

  it("is zero when the table is not there — a badge must not break a page", async () => {
    db.notification.count.mockRejectedValue(MISSING_TABLE);
    await expect(unreadNotificationCount()).resolves.toBe(0);
  });
});

describe("markNotificationReadAction", () => {
  it("marks one notice read", async () => {
    await expect(markNotificationReadAction(form({ id: "n-1" }))).resolves.toEqual({
      ok: true,
      message: "Marked as read.",
    });
    expect(db.notification.updateMany.mock.calls[0]![0]).toEqual({
      where: { id: "n-1", staffId: "me", readAt: null },
      data: { readAt: expect.any(Date) },
    });
  });

  it("scopes to the viewer even when the form tries to name somebody else", async () => {
    // The boundary. A posted staffId must not be able to reach the query, or
    // any signed-in person could mark another person's breach read and make it
    // disappear from the one place it was going to be seen.
    await markNotificationReadAction(form({ id: "n-1", staffId: "someone-else" }));
    expect(db.notification.updateMany.mock.calls[0]![0].where).toEqual({
      id: "n-1",
      staffId: "me",
      readAt: null,
    });
  });

  it("changes nothing when the id belongs to another inbox", async () => {
    // `updateMany` with both clauses matches zero rows; that IS the refusal.
    db.notification.updateMany.mockResolvedValue({ count: 0 });
    await expect(markNotificationReadAction(form({ id: "theirs" }))).resolves.toEqual({
      ok: true,
      message: "Already read.",
    });
  });

  it("records the read on the audit spine", async () => {
    await markNotificationReadAction(form({ id: "n-1" }));
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "notification.read",
      entityType: "Notification",
      entityId: "n-1",
      metadata: { staffId: "me" },
    });
  });

  it("asks which one rather than clearing the whole inbox", async () => {
    await expect(markNotificationReadAction(form({}))).resolves.toEqual({
      ok: false,
      error: "Which notification?",
    });
    expect(db.notification.updateMany).not.toHaveBeenCalled();
  });

  it("returns the failure rather than throwing a digest at the browser", async () => {
    db.notification.updateMany.mockRejectedValue(new Error("connection terminated"));
    await expect(markNotificationReadAction(form({ id: "n-1" }))).resolves.toEqual({
      ok: false,
      error: "connection terminated",
    });
  });

  it("explains a missing migration in words an operator can act on", async () => {
    db.notification.updateMany.mockRejectedValue(MISSING_TABLE);
    const result = await markNotificationReadAction(form({ id: "n-1" }));
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Phase 4 migration/);
  });
});

describe("markAllNotificationsReadAction", () => {
  it("clears the viewer's unread notices in one statement", async () => {
    db.notification.updateMany.mockResolvedValue({ count: 3 });
    await expect(markAllNotificationsReadAction()).resolves.toEqual({
      ok: true,
      message: "Marked 3 as read.",
    });
    expect(db.notification.updateMany.mock.calls[0]![0].where).toEqual({
      staffId: "me",
      readAt: null,
    });
  });

  it("says so plainly when there was nothing unread", async () => {
    db.notification.updateMany.mockResolvedValue({ count: 0 });
    await expect(markAllNotificationsReadAction()).resolves.toEqual({
      ok: true,
      message: "Nothing unread.",
    });
  });

  it("records the bulk read on the audit spine", async () => {
    await markAllNotificationsReadAction();
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({
      action: "notification.read_all",
      entityType: "Notification",
    });
  });

  it("returns the failure rather than throwing", async () => {
    db.notification.updateMany.mockRejectedValue(new Error("connection terminated"));
    await expect(markAllNotificationsReadAction()).resolves.toMatchObject({ ok: false });
  });
});

describe("the capability both actions gate on", () => {
  // A level grants nothing now; effectiveCapabilities(level) is the role the
  // phase17 migration gives that level, which is what every existing person holds.
  it("is in the role every level starts with, so nobody is locked out of their own inbox", async () => {
    const { effectiveCapabilities, STAFF_LEVELS } = await import("../capabilities");

    await markNotificationReadAction(form({ id: "n-1" }));
    const gated = h.requireCapability.mock.calls[0]![0] as string;

    for (const level of STAFF_LEVELS) {
      expect(effectiveCapabilities(level).has(gated as never), `${level} cannot reach their inbox`).toBe(
        true,
      );
    }
  });
});
