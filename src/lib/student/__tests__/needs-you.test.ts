/**
 * Home's "Needs you" list (studentplan.md S1): the four rules the plan names a
 * spec for — priority order, the cap of five with an overflow count, resolved
 * items disappearing, and an empty state that can actually be reached.
 *
 * The cap lives in `WorkColumn`, not `needsYou` (see the note at the end of
 * `needsYou`), so it is checked against the same `WORK_CAP` the column slices by.
 */

import { describe, expect, it } from "vitest";

import { WORK_CAP } from "@/components/student/work-column";
import type { DemoRequest } from "@/lib/bookings/api";
import { dueWords, needsYou } from "@/lib/student/home";
import type { StudentProfileView } from "@/lib/student/profile";

const NOW = Date.parse("2026-03-04T10:00:00Z");

const PROFILE = {
  status: "active",
  phone: "+91 90000 00000",
  parentName: "",
  curriculum: "IB",
  grade: "11",
  dateOfBirth: "",
  school: "",
  subjects: ["Physics HL"],
  city: "Gurgaon",
  learningModes: ["online"],
  goals: "A 7 in physics",
} satisfies NonNullable<StudentProfileView["profile"]>;
const FULL: StudentProfileView = { profile: PROFILE };

const demo = (id: string, over: Partial<DemoRequest> = {}): DemoRequest => ({
  id,
  subject: "Maths AA HL",
  preferredAt: "2026-03-06T10:00:00Z",
  notes: null,
  status: "new",
  createdAt: "2026-03-01T10:00:00Z",
  demoBookingId: null,
  demoBookingStatus: null,
  meetLink: null,
  tutor: {
    id: `t-${id}`,
    slug: `tutor-${id}`,
    displayName: `Tutor ${id}`,
    headline: null,
    avatarUrl: null,
  },
  ...over,
});

const done = (id: string, reviewed = false) => ({
  id,
  subject: "Physics HL",
  scheduledAt: "2026-03-01T10:00:00Z",
  status: "completed",
  tutorName: "Priya",
  reviewed,
});

/** One of every kind, deliberately listed in the wrong order. */
const EVERYTHING = {
  profile: { profile: { ...PROFILE, goals: "" } },
  classes: [done("c1")],
  unread: 2,
  requests: [demo("d1"), demo("d2")],
  outstandingInvoices: 1,
  packages: [{ sessionsTotal: 10, sessionsUsed: 9, status: "active" }],
  now: NOW,
};

describe("needsYou", () => {
  it("orders money, then demos, then messages, then ratings, then profile", () => {
    expect(needsYou(EVERYTHING).map((item) => item.kind)).toEqual([
      "pay",
      "pay",
      "confirm-demo",
      "confirm-demo",
      "reply",
      "rate",
      "profile",
    ]);
  });

  it("returns everything so the column can cap at five and count the rest", () => {
    const items = needsYou(EVERYTHING);
    expect(items.length).toBeGreaterThan(WORK_CAP);
    const shown = items.slice(0, WORK_CAP);
    expect(shown).toHaveLength(5);
    expect(items.length - shown.length).toBe(2);
    // What the cap cuts is the least urgent, never a payment.
    expect(shown.every((item) => item.kind !== "profile")).toBe(true);
  });

  it("drops each row once its cause is resolved", () => {
    const resolved = needsYou({
      ...EVERYTHING,
      profile: FULL,
      classes: [done("c1", true)],
      unread: 0,
      requests: [
        demo("d1", { demoBookingId: "b1" }),
        demo("d2", { status: "cancelled" }),
      ],
      outstandingInvoices: 0,
      packages: [{ sessionsTotal: 10, sessionsUsed: 2, status: "active" }],
    });
    expect(resolved).toEqual([]);
  });

  it("reaches the empty state for a new student with a full profile", () => {
    expect(
      needsYou({ requests: [], profile: FULL, unread: 0, now: NOW }),
    ).toEqual([]);
  });

  it("deep-links the reply, invoice and profile rows to the exact item", () => {
    const items = needsYou({
      ...EVERYTHING,
      unreadThreadId: "th 1",
      invoiceId: "inv1",
    });
    expect(items.find((item) => item.kind === "reply")?.href).toBe(
      "/student/messages?thread=th%201",
    );
    expect(items.find((item) => item.id === "pay-invoice")?.href).toBe(
      "/student/payments/invoices/inv1/",
    );
    expect(items.find((item) => item.kind === "profile")).toMatchObject({
      href: "/student/profile#goals",
      ref: "goals",
    });
    expect(items.find((item) => item.kind === "rate")?.ref).toBe("c1");
  });
});

describe("homework in Needs you (W1)", () => {
  const IST = "Asia/Kolkata";
  const base = { requests: [], profile: FULL, unread: 0, now: NOW, zone: IST };

  it("ranks after money and demo times, before messages, and keeps the loader's due order", () => {
    const items = needsYou({
      ...base,
      unread: 1,
      requests: [demo("r-1")],
      outstandingInvoices: 1,
      homework: [
        { id: "h-1", subject: "Physics HL", title: "Worksheet 3", dueAt: "2026-03-05T10:00:00Z" },
        { id: "h-2", subject: "Chemistry SL", title: "Lab write-up", dueAt: null },
      ],
    });
    expect(items.map((item) => item.kind)).toEqual(["pay", "confirm-demo", "homework", "homework", "reply"]);
    expect(items[2]).toMatchObject({
      id: "homework-h-1",
      title: "Physics HL: Worksheet 3",
      detail: "Due tomorrow",
      href: "/student/schedule/#homework",
      action: "Hand in",
    });
    expect(items[3]!.detail).toBe("No due date");
  });

  it("says Overdue, with the date it was due, once the deadline has passed", () => {
    expect(dueWords("2026-03-02T10:00:00Z", NOW, IST)).toEqual({ text: "Overdue, was due 2 Mar", overdue: true });
  });

  it("words the deadline in the student's own days", () => {
    // NOW is 15:30 on Wednesday 4 March in India.
    expect(dueWords("2026-03-04T17:00:00Z", NOW, IST).text).toBe("Due today"); // 22:30
    expect(dueWords("2026-03-06T10:00:00Z", NOW, IST).text).toBe("Due Friday");
    expect(dueWords("2026-03-20T10:00:00Z", NOW, IST).text).toBe("Due 20 Mar");
  });

  it("adds no homework rows for a caller that did not read any, like the digest", () => {
    expect(needsYou({ ...base }).some((item) => item.kind === "homework")).toBe(false);
  });
});
