import { describe, expect, it } from "vitest";

import {
  NOTIFICATIONS_LIST_HREF,
  groupNotifications,
  kindFamily,
  markReadPatch,
  notificationHref,
  unreadCount,
  type NotificationRow,
} from "@/lib/student/notifications";

const NY = "America/New_York";
const UTC = "UTC";

const row = (over: Partial<NotificationRow> & Pick<NotificationRow, "id">): NotificationRow => ({
  kind: "message.new",
  title: "New message",
  createdAt: "2026-03-04T10:00:00Z",
  ...over,
});

describe("unreadCount", () => {
  it("counts rows with no readAt", () => {
    expect(
      unreadCount([{ readAt: null }, { readAt: undefined }, { readAt: "2026-03-01T00:00:00Z" }]),
    ).toBe(2);
  });

  it("is 0 for an empty inbox", () => {
    expect(unreadCount([])).toBe(0);
  });

  it("treats a present-but-unparseable readAt as read, so the badge can clear", () => {
    expect(unreadCount([{ readAt: "garbage" }])).toBe(0);
  });
});

describe("notificationHref", () => {
  it("prefers the row's own internal path", () => {
    expect(notificationHref({ kind: "message.new", href: "/student/messages?thread=t1" })).toBe(
      "/student/messages?thread=t1",
    );
  });

  it("routes by kind family when the row has no href", () => {
    expect(notificationHref({ kind: "message.new", href: null })).toBe("/student/messages");
    expect(notificationHref({ kind: "message.reply", href: null })).toBe("/student/messages");
    expect(notificationHref({ kind: "payment.failed", href: "" })).toBe("/student/payments");
    expect(notificationHref({ kind: "session.reminder", href: undefined })).toBe("/student/schedule");
    expect(notificationHref({ kind: "demo.scheduled", href: null })).toBe("/student/tutors");
    expect(notificationHref({ kind: "profile.incomplete", href: null })).toBe("/student/account");
  });

  it("degrades an unknown kind to the notifications list, never to an empty href", () => {
    expect(notificationHref({ kind: "quantum.entangled", href: null })).toBe(NOTIFICATIONS_LIST_HREF);
    expect(notificationHref({ kind: "", href: null })).toBe(NOTIFICATIONS_LIST_HREF);
  });

  it("refuses an href that would leave the site", () => {
    // Protocol-relative: looks like a path, resolves to another origin.
    expect(notificationHref({ kind: "message.new", href: "//evil.example/phish" })).toBe(
      "/student/messages",
    );
    expect(notificationHref({ kind: "message.new", href: "/\\evil.example" })).toBe("/student/messages");
    expect(notificationHref({ kind: "message.new", href: "https://evil.example" })).toBe(
      "/student/messages",
    );
    expect(notificationHref({ kind: "message.new", href: "javascript:alert(1)" })).toBe(
      "/student/messages",
    );
    expect(notificationHref({ kind: "message.new", href: "/student/mes sages" })).toBe(
      "/student/messages",
    );
  });
});

describe("kindFamily", () => {
  it("is the part before the first dot, lowercased", () => {
    expect(kindFamily("Message.New")).toBe("message");
    expect(kindFamily("payment")).toBe("payment");
    expect(kindFamily(null)).toBe("");
  });
});

describe("groupNotifications", () => {
  const now = Date.parse("2026-03-04T12:00:00Z");

  it("collapses three messages from one tutor into one row", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", actor: "Priya", createdAt: "2026-03-04T09:00:00Z" }),
        row({ id: "b", actor: "Priya", createdAt: "2026-03-04T10:00:00Z" }),
        row({ id: "c", actor: "Priya", createdAt: "2026-03-04T11:00:00Z" }),
      ],
      now,
      UTC,
    );

    expect(groups).toHaveLength(1);
    expect(groups[0]!.title).toBe("3 messages from Priya");
    expect(groups[0]!.count).toBe(3);
    // Newest first, because that is the one the student has not read.
    expect(groups[0]!.ids).toEqual(["c", "b", "a"]);
    expect(groups[0]!.at).toBe(Date.parse("2026-03-04T11:00:00Z"));
  });

  it("keeps two tutors apart even on the same day and kind", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", actor: "Priya" }),
        row({ id: "b", actor: "Priya" }),
        row({ id: "c", actor: "Rahul" }),
      ],
      now,
      UTC,
    );
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.title).sort()).toEqual(["2 messages from Priya", "New message"]);
  });

  it("keeps two senders apart by subject id when no name was resolved", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", subjectType: "Thread", subjectId: "t1" }),
        row({ id: "b", subjectType: "Thread", subjectId: "t1" }),
        row({ id: "c", subjectType: "Thread", subjectId: "t2" }),
      ],
      now,
      UTC,
    );
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.count === 2)!.title).toBe("2 messages");
  });

  it("borrows the name from a sibling row when the newest one has none", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", actor: "Priya", subjectId: "t1", createdAt: "2026-03-04T09:00:00Z" }),
        row({ id: "b", actor: "Priya", subjectId: "t1", createdAt: "2026-03-04T10:00:00Z" }),
      ],
      now,
      UTC,
    );
    expect(groups[0]!.title).toBe("2 messages from Priya");
    expect(groups[0]!.actor).toBe("Priya");
  });

  it("splits one sender's rows across days", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", actor: "Priya", createdAt: "2026-03-04T09:00:00Z" }),
        row({ id: "b", actor: "Priya", createdAt: "2026-03-03T09:00:00Z" }),
        row({ id: "c", actor: "Priya", createdAt: "2026-03-03T10:00:00Z" }),
      ],
      now,
      UTC,
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]!.dayLabel).toBe("Today");
    expect(groups[1]!.dayLabel).toBe("Yesterday");
    expect(groups[1]!.count).toBe(2);
  });

  it("splits by kind, so a reminder never hides inside a message count", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", actor: "Priya", kind: "message.new" }),
        row({ id: "b", actor: "Priya", kind: "session.reminder", title: "Class at 16:30" }),
      ],
      now,
      UTC,
    );
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.href).sort()).toEqual(["/student/messages", "/student/schedule"]);
  });

  it("leaves a single row's own words and body alone", () => {
    const groups = groupNotifications(
      [row({ id: "a", title: "Priya replied about Tuesday", body: "  Can we move to 17:00?  " })],
      now,
      UTC,
    );
    expect(groups[0]!.title).toBe("Priya replied about Tuesday");
    expect(groups[0]!.body).toBe("Can we move to 17:00?");
  });

  it("drops the body once a group stands for more than one row", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", actor: "Priya", body: "first" }),
        row({ id: "b", actor: "Priya", body: "second" }),
      ],
      now,
      UTC,
    );
    expect(groups[0]!.body).toBeNull();
  });

  it("takes the href and title from the newest row in the group", () => {
    const groups = groupNotifications(
      [
        row({ id: "old", createdAt: "2026-03-04T09:00:00Z", href: "/student/messages?thread=old" }),
        row({ id: "new", createdAt: "2026-03-04T11:00:00Z", href: "/student/messages?thread=new" }),
      ],
      now,
      UTC,
    );
    // Same kind, same day, no sender: one group, pointing at the newest.
    expect(groups[0]!.href).toBe("/student/messages?thread=new");
  });

  it("counts unread within a group without hiding the read rows", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", actor: "Priya", readAt: "2026-03-04T09:30:00Z" }),
        row({ id: "b", actor: "Priya" }),
        row({ id: "c", actor: "Priya" }),
      ],
      now,
      UTC,
    );
    expect(groups[0]!.count).toBe(3);
    expect(groups[0]!.unread).toBe(2);
    expect(groups[0]!.ids).toHaveLength(3);
  });

  it("flags a group urgent when any row in it is", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", actor: "Priya", priority: "normal" }),
        row({ id: "b", actor: "Priya", priority: "URGENT" }),
      ],
      now,
      UTC,
    );
    expect(groups[0]!.urgent).toBe(true);
  });

  it("orders groups newest first", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", actor: "Priya", createdAt: "2026-03-02T09:00:00Z" }),
        row({ id: "b", actor: "Rahul", createdAt: "2026-03-04T09:00:00Z" }),
        row({ id: "c", actor: "Sara", createdAt: "2026-03-03T09:00:00Z" }),
      ],
      now,
      UTC,
    );
    expect(groups.map((g) => g.ids[0])).toEqual(["b", "c", "a"]);
  });

  it("names an unknown kind family generically rather than wrongly", () => {
    const groups = groupNotifications(
      [
        row({ id: "a", kind: "quantum.entangled", actor: "Priya" }),
        row({ id: "b", kind: "quantum.entangled", actor: "Priya" }),
      ],
      now,
      UTC,
    );
    expect(groups[0]!.title).toBe("2 updates from Priya");
    expect(groups[0]!.href).toBe(NOTIFICATIONS_LIST_HREF);
  });

  it("drops a row whose createdAt will not parse instead of taking the bell down", () => {
    const groups = groupNotifications(
      [row({ id: "junk", createdAt: "soon" }), row({ id: "ok" })],
      now,
      UTC,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.ids).toEqual(["ok"]);
  });

  it("buckets a row by the viewer's day, not by UTC", () => {
    // 02:00 UTC on 5 March is still 21:00 on 4 March in New York.
    const rows = [row({ id: "a", createdAt: "2026-03-05T02:00:00Z" })];
    expect(groupNotifications(rows, Date.parse("2026-03-05T12:00:00Z"), NY)[0]!.date).toBe(
      "2026-03-04",
    );
    expect(groupNotifications(rows, Date.parse("2026-03-05T12:00:00Z"), UTC)[0]!.date).toBe(
      "2026-03-05",
    );
  });

  it("still says Yesterday on the 25-hour day the clocks go back", () => {
    // 23:30 EST on 1 November 2026. `now - 24h` is 00:30 EDT the SAME day, so
    // subtracting milliseconds makes yesterday equal today and this row falls
    // through to a bare date.
    const groups = groupNotifications(
      [
        row({ id: "today", createdAt: "2026-11-02T04:00:00Z" }),
        row({ id: "yday", kind: "session.reminder", createdAt: "2026-10-31T22:00:00Z" }),
      ],
      Date.parse("2026-11-02T04:30:00Z"),
      NY,
    );
    const labels = new Map(groups.map((g) => [g.ids[0], g.dayLabel]));
    expect(labels.get("today")).toBe("Today");
    expect(labels.get("yday")).toBe("Yesterday");
  });

  it("shows the year only when it is not the current one", () => {
    const groups = groupNotifications(
      [
        row({ id: "old", createdAt: "2025-12-20T09:00:00Z" }),
        row({ id: "recent", kind: "session.reminder", createdAt: "2026-02-20T09:00:00Z" }),
      ],
      now,
      UTC,
    );
    const labels = new Map(groups.map((g) => [g.ids[0], g.dayLabel]));
    expect(labels.get("old")).toContain("20 Dec");
    expect(labels.get("old")).toContain("2025");
    expect(labels.get("recent")).toContain("20 Feb");
    expect(labels.get("recent")).not.toContain("2026");
  });

  it("is empty for an empty inbox", () => {
    expect(groupNotifications([], now, UTC)).toEqual([]);
  });

  it("refuses a non-finite now rather than labelling everything from 1970", () => {
    expect(() => groupNotifications([], Number.NaN, UTC)).toThrow(RangeError);
  });
});

describe("markReadPatch", () => {
  const now = Date.parse("2026-03-04T12:00:00Z");

  it("returns the ids and one timestamp", () => {
    expect(markReadPatch(["a", "b"], now)).toEqual({
      ids: ["a", "b"],
      readAt: "2026-03-04T12:00:00.000Z",
    });
  });

  it("deduplicates and keeps first-seen order", () => {
    // "Mark all read" and a group's own ids overlap by design.
    expect(markReadPatch(["b", "a", "b", "c", "a"], now).ids).toEqual(["b", "a", "c"]);
  });

  it("drops blanks and trims, so no UPDATE matches nothing", () => {
    expect(markReadPatch([" a ", "", "   ", "a"], now).ids).toEqual(["a"]);
  });

  it("is empty for no ids, which the caller can skip entirely", () => {
    expect(markReadPatch([], now).ids).toEqual([]);
  });

  it("accepts a Date as well as ms", () => {
    expect(markReadPatch(["a"], new Date(now)).readAt).toBe("2026-03-04T12:00:00.000Z");
  });

  it("refuses a non-finite now rather than writing an invalid timestamp", () => {
    expect(() => markReadPatch(["a"], Number.NaN)).toThrow(RangeError);
  });
});
