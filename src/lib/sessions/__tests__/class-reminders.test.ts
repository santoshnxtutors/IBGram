import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The class reminder sweep: right window, right people, one query for what
 * was already sent, and nothing twice.
 */

const h = vi.hoisted(() => ({ sessions: vi.fn(), done: vi.fn(), remind: vi.fn() }));

vi.mock("@/lib/db", () => ({
  prisma: { teachingSession: { findMany: h.sessions }, notification: { findMany: h.done } },
}));
vi.mock("../reminders", () => ({
  sendReminder: h.remind,
  absoluteLink: (link: string | null) => (link ? (link.startsWith("/") ? `https://site${link}` : link) : null),
}));

const { sweepClassReminders } = await import("../class-reminders");

const NOW = new Date("2026-11-11T09:00:00.000Z");

const person = (id: string) => ({ id, email: `${id}@example.com`, firstName: id, lastName: null, deletedAt: null });

function session(id: string, scheduledAt: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    subject: "IB HL Maths",
    scheduledAt: new Date(scheduledAt),
    mode: "online",
    meetLink: null,
    student: { ...person("stu"), studentProfile: { contactTimezone: null } },
    tutor: { owner: person("tut") },
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.done.mockResolvedValue([]);
  h.remind.mockResolvedValue({ inapp: 1, emailed: true });
});

describe("sweepClassReminders", () => {
  it("queries only live, non-demo classes in the next 24 hours", async () => {
    h.sessions.mockResolvedValue([]);
    await sweepClassReminders(NOW);

    const { where } = h.sessions.mock.calls[0]![0];
    expect(where).toMatchObject({ status: "scheduled", cancelledAt: null, bookingId: null });
    expect(where.scheduledAt).toEqual({ gt: NOW, lte: new Date("2026-11-12T09:00:00.000Z") });
    expect(h.done).not.toHaveBeenCalled();
  });

  it("emits class.reminder to student and tutor with the window in the key", async () => {
    h.sessions.mockResolvedValue([
      session("soon", "2026-11-11T09:40:00.000Z"),
      session("tomorrow", "2026-11-12T08:00:00.000Z"),
    ]);

    const result = await sweepClassReminders(NOW);

    expect(result).toEqual({ scanned: 2, inapp: 4, emails: 4 });
    const calls = h.remind.mock.calls.map(([r, to]) => [r.eventType, r.subjectId, r.priority, to.userId, to.zone]);
    expect(calls).toEqual([
      ["class.reminder", "soon@1h", "urgent", "stu", null],
      ["class.reminder", "soon@1h", "urgent", "tut", null],
      ["class.reminder", "tomorrow@24h", "normal", "stu", null],
      ["class.reminder", "tomorrow@24h", "normal", "tut", null],
    ]);
    // Online with no stored link: the Studio room.
    expect(h.remind.mock.calls[0]![0].joinUrl).toBe("https://site/studio/soon/");
  });

  it("skips anyone already reminded for that window", async () => {
    h.sessions.mockResolvedValue([session("s1", "2026-11-11T09:40:00.000Z")]);
    h.done.mockResolvedValue([{ userId: "stu", subjectId: "s1@1h" }]);

    await sweepClassReminders(NOW);

    expect(h.done.mock.calls[0]![0].where).toMatchObject({
      kind: "class.reminder",
      subjectType: "TeachingSession",
      subjectId: { in: ["s1@1h"] },
    });
    expect(h.remind).toHaveBeenCalledTimes(1);
    expect(h.remind.mock.calls[0]![1].userId).toBe("tut");
  });

  it("uses the student's stored zone, gives in-person classes no link, and skips deleted accounts", async () => {
    h.sessions.mockResolvedValue([
      session("s1", "2026-11-11T20:00:00.000Z", {
        mode: "in-person",
        student: { ...person("stu"), studentProfile: { contactTimezone: "Asia/Dubai" } },
        tutor: { owner: { ...person("tut"), deletedAt: NOW } },
      }),
    ]);

    await sweepClassReminders(NOW);

    expect(h.remind).toHaveBeenCalledTimes(1);
    const [reminder, to] = h.remind.mock.calls[0]!;
    expect(reminder.joinUrl).toBeNull();
    expect(to).toMatchObject({ userId: "stu", zone: "Asia/Dubai", href: "/student/schedule/" });
  });
});
