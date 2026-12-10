import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The sweep, run twice.
 *
 * The pure rule is tested in `reminders.test.ts`. What can only be tested here
 * is the thing the endpoint promises: **a second run sends nothing.** A cron
 * gets retried, gets double-fired during a deploy, and gets curled by hand, so
 * this is asserted against a fake that actually applies the guard in the WHERE
 * rather than against a mock that returns whatever it was told to.
 *
 * Also asserted: the audit row is attributed to the sweep (`actorId: null`),
 * and the student and tutor are reminded only once the stamp is won.
 */

type Row = {
  id: string;
  subject: string;
  scheduledAt: Date;
  status: string;
  reminder24SentAt: Date | null;
  reminder1SentAt: Date | null;
  meetLink: string | null;
  student: Person & { studentProfile: { contactTimezone: string | null } | null };
  tutor: Person;
};

type Person = { id: string; email: string; firstName: string | null; lastName: string | null; deletedAt: Date | null };

const store = vi.hoisted(() => ({ rows: [] as unknown[] }));
const h = vi.hoisted(() => ({ notify: vi.fn(), audit: vi.fn(), staff: vi.fn(), remind: vi.fn() }));

vi.mock("@/lib/sessions/reminders", () => ({
  sendReminder: h.remind,
  absoluteLink: (link: string | null) => (link ? `https://site${link}` : null),
}));

/**
 * A fake that behaves like Postgres for the two things this depends on: the
 * `OR` on the stamp columns, and the guard in the `updateMany` WHERE.
 */
vi.mock("@/lib/db", () => ({
  prisma: {
    demoBooking: {
      findMany: vi.fn(async ({ where }: { where: { scheduledAt: { gt: Date; lte: Date } } }) =>
        (store.rows as Row[])
          .filter(
            (row) =>
              ["requested", "confirmed"].includes(row.status) &&
              row.scheduledAt > where.scheduledAt.gt &&
              row.scheduledAt <= where.scheduledAt.lte &&
              (row.reminder24SentAt === null || row.reminder1SentAt === null),
          )
          .map((row) => ({ ...row })),
      ),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, Date> }) => {
        const row = (store.rows as Row[]).find((candidate) => candidate.id === where.id);
        if (!row) return { count: 0 };
        // The guard: the stamp must still be absent.
        for (const [key, value] of Object.entries(where)) {
          if (key === "id") continue;
          if (value === null && row[key as keyof Row] !== null) return { count: 0 };
        }
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
    staffMember: { findMany: h.staff },
    notification: { createMany: h.notify },
    auditLog: { create: h.audit },
  },
}));

const { sweepDemoReminders } = await import("../sweep");

// Tue 11 Nov 2026, 09:00 UTC.
const NOW = new Date("2026-11-11T09:00:00.000Z");

function row(overrides: Partial<Row> & { id: string; scheduledAt: Date }): Row {
  return {
    subject: "IB HL Physics",
    status: "confirmed",
    reminder24SentAt: null,
    reminder1SentAt: null,
    meetLink: "/studio/s-1/",
    student: {
      id: "u-student",
      email: "priya@example.com",
      firstName: "Priya",
      lastName: null,
      deletedAt: null,
      studentProfile: { contactTimezone: "Asia/Dubai" },
    },
    tutor: { id: "u-tutor", email: "rahul@example.com", firstName: "Rahul", lastName: "K", deletedAt: null },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.rows = [];
  // Role-less Executives: their level's standard role holds leads.manage.
  h.staff.mockResolvedValue([
    { id: "staff-1", level: "operator", grants: [] },
    { id: "staff-2", level: "operator", grants: [] },
  ]);
  h.notify.mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
  h.audit.mockResolvedValue({ id: "audit-1" });
  h.remind.mockResolvedValue({ inapp: 1, emailed: true });
});

describe("sweepDemoReminders", () => {
  it("stamps the 24h reminder and notifies the desk", async () => {
    store.rows = [row({ id: "b1", scheduledAt: new Date("2026-11-12T08:30:00.000Z") })];

    const result = await sweepDemoReminders(NOW);
    expect(result.sent).toEqual([{ id: "b1", kind: "24h" }]);
    // Two active staff, one booking.
    expect(result.notified).toBe(2);
    expect((store.rows[0] as Row).reminder24SentAt).toEqual(NOW);
    expect((store.rows[0] as Row).reminder1SentAt).toBeNull();
  });

  it("sends once when run twice", async () => {
    store.rows = [row({ id: "b1", scheduledAt: new Date("2026-11-12T08:30:00.000Z") })];

    const first = await sweepDemoReminders(NOW);
    // A minute later, as an overlapping cron would.
    const second = await sweepDemoReminders(new Date(NOW.getTime() + 60_000));

    expect(first.sent).toEqual([{ id: "b1", kind: "24h" }]);
    expect(second.sent).toEqual([]);
    expect(second.notified).toBe(0);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("closes the 24h column when it sends the 1h reminder", async () => {
    store.rows = [row({ id: "b1", scheduledAt: new Date("2026-11-11T09:30:00.000Z") })];

    const result = await sweepDemoReminders(NOW);
    expect(result.sent).toEqual([{ id: "b1", kind: "1h" }]);
    // Both stamped: "your demo is tomorrow" thirty minutes before the class is
    // the message this prevents.
    expect((store.rows[0] as Row).reminder1SentAt).toEqual(NOW);
    expect((store.rows[0] as Row).reminder24SentAt).toEqual(NOW);
  });

  it("does not re-stamp a 24h column that was written yesterday", async () => {
    // The ordinary path: the day-before reminder went out, and now the class is
    // half an hour away. Closing the 24h column must not move its timestamp —
    // it records when that reminder actually went, and "both at 09:00" is a
    // record of a thing that did not happen.
    const yesterday = new Date("2026-11-10T09:30:00.000Z");
    store.rows = [
      row({ id: "b1", scheduledAt: new Date("2026-11-11T09:30:00.000Z"), reminder24SentAt: yesterday }),
    ];

    const result = await sweepDemoReminders(NOW);
    expect(result.sent).toEqual([{ id: "b1", kind: "1h" }]);
    expect((store.rows[0] as Row).reminder1SentAt).toEqual(NOW);
    expect((store.rows[0] as Row).reminder24SentAt).toEqual(yesterday);
    // The audit row says what this pass wrote, not what the rule nominated.
    expect(h.audit.mock.calls[0]![0].data.metadata.stamped).toEqual(["reminder1SentAt"]);
  });

  it("tells only staff who can work leads, not a content role or a viewer", async () => {
    h.staff.mockResolvedValue([
      { id: "staff-1", level: "operator", grants: [] },
      { id: "staff-seo", level: "manager", grants: [], role: { capabilities: ["content.edit", "media.manage"] } },
      { id: "staff-viewer", level: "viewer", grants: [] },
    ]);
    store.rows = [row({ id: "b1", scheduledAt: new Date("2026-11-12T08:30:00.000Z") })];

    await sweepDemoReminders(NOW);

    const told = h.notify.mock.calls.flatMap(([{ data }]: [{ data: Array<{ staffId: string }> }]) => data.map((n) => n.staffId));
    expect(new Set(told)).toEqual(new Set(["staff-1"]));
  });

  it("still stamps when no staff are listed to notify", async () => {
    h.staff.mockResolvedValue([]);
    store.rows = [row({ id: "b1", scheduledAt: new Date("2026-11-12T08:30:00.000Z") })];

    const result = await sweepDemoReminders(NOW);
    expect(result).toMatchObject({ sent: [{ id: "b1", kind: "24h" }], notified: 0 });
    expect(h.notify).not.toHaveBeenCalled();
    // Dropping the stamp to wait for staffing would re-remind on every pass.
    expect((store.rows[0] as Row).reminder24SentAt).toEqual(NOW);
  });

  it("writes an audit row attributed to the sweep, not to a person", async () => {
    store.rows = [row({ id: "b1", scheduledAt: new Date("2026-11-11T09:30:00.000Z") })];
    await sweepDemoReminders(NOW);

    expect(h.audit.mock.calls[0]![0].data).toMatchObject({
      actorId: null,
      action: "demo.reminder_due",
      entityType: "DemoBooking",
      entityId: "b1",
      metadata: {
        kind: "1h",
        stamped: ["reminder1SentAt", "reminder24SentAt"],
        notifiedStaff: 2,
        remindedPeople: 2,
      },
    });
  });

  it("marks the hour-before reminder urgent and the day-before one normal", async () => {
    store.rows = [
      row({ id: "soon", scheduledAt: new Date("2026-11-11T09:30:00.000Z") }),
      row({ id: "tomorrow", scheduledAt: new Date("2026-11-12T08:30:00.000Z") }),
    ];
    await sweepDemoReminders(NOW);

    const priorities = h.notify.mock.calls.map((call) => call[0].data[0].priority);
    expect(priorities).toEqual(["urgent", "normal"]);
    expect(h.notify.mock.calls[0]![0].data[0]).toMatchObject({
      kind: "demo.reminder_due",
      title: "Demo in about an hour: IB HL Physics",
      href: "/admin/demo-bookings",
      subjectType: "DemoBooking",
      subjectId: "soon",
    });
  });

  it("carries no contact details into a notification", async () => {
    store.rows = [row({ id: "b1", scheduledAt: new Date("2026-11-12T08:30:00.000Z") })];
    await sweepDemoReminders(NOW);

    const notification = h.notify.mock.calls[0]![0].data[0] as { title: string; body: string };
    // Names only. A notification quoting an email address would put contact
    // details in front of every viewer, unmasked and unlogged.
    expect(notification.body).toContain("Priya with Rahul K");
    expect(`${notification.title}${notification.body}`).not.toContain("@");
  });

  it("scans nothing and writes nothing when the diary is empty", async () => {
    const result = await sweepDemoReminders(NOW);
    expect(result).toEqual({ scanned: 0, sent: [], notified: 0, emailed: 0 });
    expect(h.staff).not.toHaveBeenCalled();
  });

  it("ignores a class outside the 24-hour horizon", async () => {
    store.rows = [row({ id: "far", scheduledAt: new Date("2026-11-20T08:30:00.000Z") })];
    const result = await sweepDemoReminders(NOW);
    expect(result).toEqual({ scanned: 0, sent: [], notified: 0, emailed: 0 });
  });

  it("does not let a failed notification lose the stamp", async () => {
    h.notify.mockRejectedValue(new Error("notification table missing"));
    store.rows = [row({ id: "b1", scheduledAt: new Date("2026-11-12T08:30:00.000Z") })];

    const result = await sweepDemoReminders(NOW);
    expect(result.sent).toEqual([{ id: "b1", kind: "24h" }]);
    expect(result.notified).toBe(0);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("reminds the student (in their zone) and the tutor (UTC) with the join link, once", async () => {
    store.rows = [row({ id: "b1", scheduledAt: new Date("2026-11-11T09:30:00.000Z") })];

    const first = await sweepDemoReminders(NOW);
    await sweepDemoReminders(new Date(NOW.getTime() + 60_000));

    expect(first.emailed).toBe(2);
    // The second pass lost the stamp, so nobody is reminded twice.
    expect(h.remind).toHaveBeenCalledTimes(2);
    const [reminder, student] = h.remind.mock.calls[0]!;
    expect(reminder).toMatchObject({
      eventType: "demo.reminder_1h",
      subjectType: "DemoBooking",
      subjectId: "b1@1h",
      joinUrl: "https://site/studio/s-1/",
      priority: "urgent",
    });
    expect(student).toMatchObject({ userId: "u-student", email: "priya@example.com", zone: "Asia/Dubai" });
    expect(h.remind.mock.calls[1]![1]).toMatchObject({ userId: "u-tutor", zone: null, href: "/tutor/schedule/" });
  });

  it("uses the 24h event and key a day out, and skips a deleted account", async () => {
    const base = row({ id: "b2", scheduledAt: new Date("2026-11-12T08:30:00.000Z") });
    store.rows = [{ ...base, tutor: { ...base.tutor, deletedAt: NOW } }];

    await sweepDemoReminders(NOW);

    expect(h.remind).toHaveBeenCalledTimes(1);
    expect(h.remind.mock.calls[0]![0]).toMatchObject({ eventType: "demo.reminder_24h", subjectId: "b2@24h" });
  });
});
