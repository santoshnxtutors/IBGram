import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * One reminder to one person. What matters: the in-app row is the idempotency
 * stamp, so no email without a fresh row; and the person's own preference for
 * the event decides the email, and only the email.
 */

const h = vi.hoisted(() => ({ notify: vi.fn(), pref: vi.fn(), send: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: { notificationPreference: { findUnique: h.pref } } }));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: h.notify }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.send }));
vi.mock("@/lib/mail", () => ({ emailLayout: (heading: string, body: string) => `<h1>${heading}</h1>${body}` }));

const { sendReminder, reminderTime, absoluteLink } = await import("../reminders");

const AT = new Date("2026-11-11T10:00:00.000Z");
const REMINDER = {
  eventType: "class.reminder",
  subjectType: "TeachingSession",
  subjectId: "s1@24h",
  heading: "Your class is coming up",
  subject: "IB HL Physics",
  at: AT,
  joinUrl: "https://www.ibgram.com/studio/s1/",
  priority: "normal" as const,
};
const TO = { userId: "u1", email: "priya@example.com", name: "Priya S", zone: "Asia/Dubai", href: "/student/schedule/" };

beforeEach(() => {
  vi.clearAllMocks();
  h.notify.mockResolvedValue({ created: 1, duplicates: 0, error: null });
  h.pref.mockResolvedValue(null);
  h.send.mockResolvedValue({ ok: true, messageId: "m1", status: "sent" });
});

describe("reminderTime", () => {
  it("renders in the recipient's zone and names it", () => {
    expect(reminderTime(AT, "Asia/Dubai")).toMatch(/14:00 \(Asia\/Dubai\)$/);
  });

  it("falls back to UTC, labelled, never to IST", () => {
    expect(reminderTime(AT, null)).toMatch(/10:00 UTC$/);
    expect(reminderTime(AT, "Not/AZone")).toMatch(/10:00 UTC$/);
  });
});

describe("absoluteLink", () => {
  it("makes a Studio path absolute and passes a full URL through", () => {
    expect(absoluteLink("/studio/s1/")).toMatch(/^https?:\/\/.+\/studio\/s1\/$/);
    expect(absoluteLink("https://meet.google.com/x")).toBe("https://meet.google.com/x");
    expect(absoluteLink(null)).toBeNull();
  });
});

describe("sendReminder", () => {
  it("raises the in-app notice under the dedup key and emails with the join link", async () => {
    const out = await sendReminder(REMINDER, TO);

    expect(out).toEqual({ inapp: 1, emailed: true });
    const [draft, ids] = h.notify.mock.calls[0]!;
    expect(ids).toEqual(["u1"]);
    expect(draft).toMatchObject({ kind: "class.reminder", subjectType: "TeachingSession", subjectId: "s1@24h" });
    expect(draft.body).toContain("(Asia/Dubai)");
    const mail = h.send.mock.calls[0]![0];
    expect(mail).toMatchObject({ eventType: "class.reminder", to: "priya@example.com" });
    expect(mail.text).toContain("https://www.ibgram.com/studio/s1/");
    expect(mail.text).not.toMatch(/IST|Asia\/Kolkata/);
  });

  it("sends no email when the notice already existed", async () => {
    h.notify.mockResolvedValue({ created: 0, duplicates: 1, error: null });
    expect(await sendReminder(REMINDER, TO)).toEqual({ inapp: 0, emailed: false });
    expect(h.send).not.toHaveBeenCalled();
  });

  it("honours an email opt-out for this event but still raises the in-app notice", async () => {
    h.pref.mockResolvedValue({ channels: ["inapp"] });
    expect(await sendReminder(REMINDER, TO)).toEqual({ inapp: 1, emailed: false });
    expect(h.pref.mock.calls[0]![0].where).toEqual({ userId_eventType: { userId: "u1", eventType: "class.reminder" } });
    expect(h.send).not.toHaveBeenCalled();
  });

  it("treats an empty preference as everything off", async () => {
    h.pref.mockResolvedValue({ channels: [] });
    await sendReminder(REMINDER, TO);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("does not email when the preference cannot be read", async () => {
    h.pref.mockRejectedValue(new Error("db down"));
    expect((await sendReminder(REMINDER, TO)).emailed).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
  });
});
