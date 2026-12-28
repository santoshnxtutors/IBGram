import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[]>,
  told: [] as Array<{ kind: string; subjectType: string; subjectId: string }>,
  raise: vi.fn(),
  holding: {} as Record<string, string[]>,
  prefs: [] as Array<{ userId: string; eventType: string }>,
  send: vi.fn(),
}));

const findMany = vi.hoisted(
  () => (model: string) =>
    vi.fn(async (args: { where?: { status?: string } }) => {
      if (model === "payment") return (h.rows.payment as Array<{ status: string }>).filter((row) => row.status === args.where?.status);
      if (model === "demoBooking" && args.where?.status) return (h.rows.demoBooking as Array<{ status?: string }>).filter((row) => row.status === args.where!.status);
      return h.rows[model];
    }),
);

vi.mock("@/lib/db", () => ({
  prisma: {
    lead: { findMany: findMany("lead") },
    user: { findMany: findMany("user") },
    jobApplication: { findMany: findMany("jobApplication") },
    demoBooking: { findMany: findMany("demoBooking") },
    payment: { findMany: findMany("payment") },
    notificationPreference: { findMany: vi.fn(async () => h.prefs) },
    // Staff "sales" is user "u-sales", and so on.
    staffMember: {
      findMany: vi.fn(async ({ where }: { where: { userId: { in: string[] } } }) =>
        where.userId.in.map((userId) => ({ id: userId.slice(2), userId, user: { email: `${userId.slice(2)}@ibgram.com` } })),
      ),
    },
    notification: {
      findMany: vi.fn(async ({ where }: { where: { kind: string; subjectType: string; subjectId: { in: string[] } } }) =>
        h.told
          .filter((row) => row.kind === where.kind && row.subjectType === where.subjectType && where.subjectId.in.includes(row.subjectId))
          .map((row) => ({ subjectId: row.subjectId })),
      ),
    },
  },
}));

vi.mock("@/app/admin/_lib/role-columns", () => ({
  activeStaffHolding: vi.fn(async (cap: string) => h.holding[cap] ?? []),
}));

vi.mock("../index", () => ({ raiseNotification: h.raise }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.send }));

import { sweepStaffAlerts } from "../staff-alerts";

const now = new Date("2026-12-09T10:00:00Z");

beforeEach(() => {
  h.raise.mockReset().mockResolvedValue({ created: 1, duplicates: 0, error: null });
  h.send.mockReset().mockResolvedValue({ ok: true, messageId: "m1", status: "sent" });
  h.prefs = [];
  h.told = [];
  // owner holds everything; sales handles leads; onboarding handles tutors; finance sees money.
  h.holding = {
    "leads.manage": ["owner", "sales"],
    "leads.view": ["owner", "sales", "onboarding"],
    "people.view": ["owner", "sales", "onboarding"],
    "tutors.verify": ["owner", "onboarding"],
    "money.view": ["owner", "finance"],
  };
  h.rows = {
    lead: [{ id: "lead1", subject: "IB Maths", city: "Gurgaon", source: null, sourceType: "contact_form", ownerId: "owner-of-lead" }],
    user: [
      { id: "stu1", accountType: "student", subjects: [] },
      { id: "tut1", accountType: "tutor", subjects: ["Physics", "Chemistry"] },
    ],
    jobApplication: [{ id: "job1", jobTitleSnapshot: "IB Physics Tutor" }],
    demoBooking: [
      { id: "demo1", subject: "IB Biology", scheduledAt: new Date("2026-12-10T10:30:00Z") },
      { id: "demo2", subject: "IB Maths", scheduledAt: new Date("2026-12-11T14:00:00Z"), status: "confirmed" },
      { id: "demo3", subject: "IB Physics", cancelReason: "Schedule conflict", status: "cancelled" },
    ],
    payment: [
      { id: "pay1", status: "paid", orderId: "ord1", amount: "4000", currency: "INR", tutorName: "Asha" },
      { id: "pay2", status: "failed", orderId: "ord2", amount: "2500", currency: "INR", tutorName: null },
    ],
  };
});

function raised() {
  return Object.fromEntries(
    (h.raise.mock.calls as Array<[{ kind: string; subjectId: string; title: string; href: string }, string[]]>).map(
      ([draft, to]) => [`${draft.kind}:${draft.subjectId}`, { to: [...to].sort(), title: draft.title, href: draft.href }],
    ),
  );
}

describe("sweepStaffAlerts", () => {
  it("tells each team only about its own work, and the owner about all of it", async () => {
    const pass = await sweepStaffAlerts(now);

    expect(pass).toEqual({ raised: 11, skipped: 0, emailed: 0, errors: [] });
    const all = raised();
    expect(all).toMatchObject({
      "lead.created:lead1": {
        to: ["owner", "owner-of-lead", "sales"],
        title: "New enquiry: IB Maths · Gurgaon",
        href: "/admin/demand?focus=lead1",
      },
      "user.signup:stu1": { to: ["owner", "sales"], title: "New student signup", href: "/admin/students/stu1" },
      "user.signup:tut1": { to: ["onboarding", "owner"], title: "New tutor signup", href: "/admin/tutor-signups?signup=tut1" },
      "application.received:job1": { to: ["onboarding", "owner"], title: "Job application: IB Physics Tutor", href: "/admin/job-applications" },
      "demo.booked:demo1": { to: ["owner", "sales"], title: "Demo booked: IB Biology", href: "/admin/demo-bookings" },
      "demo.confirmed:demo2:accepted": { to: ["owner", "sales"], title: "Tutor accepted demo: IB Maths", href: "/admin/demo-bookings" },
      "demo.cancelled:demo3:declined": { to: ["owner", "sales"], title: "Tutor declined demo: IB Physics", href: "/admin/demo-bookings" },
      "payment.succeeded:pay1": { to: ["finance", "owner"], title: "Payment received: ₹4,000.00", href: "/admin/payments/ord1" },
      "payment.failed:pay2": { to: ["finance", "owner"], title: "Payment failed: ₹2,500.00", href: "/admin/payments/ord2" },
    });
  });

  it("does not raise a notice twice when the next tick sees the same rows", async () => {
    h.told = [
      { kind: "lead.created", subjectType: "Lead", subjectId: "lead1" },
      { kind: "payment.succeeded", subjectType: "Payment", subjectId: "pay1" },
    ];

    const pass = await sweepStaffAlerts(now);

    expect(pass.skipped).toBe(2);
    expect(Object.keys(raised())).not.toContain("lead.created:lead1");
    expect(Object.keys(raised())).not.toContain("payment.succeeded:pay1");
    expect(Object.keys(raised())).toContain("payment.failed:pay2");
  });

  it("reports, rather than throws, a notice nobody could receive", async () => {
    h.raise.mockResolvedValue({ created: 0, duplicates: 0, error: "No recipient for demo.booked." });
    const pass = await sweepStaffAlerts(now);
    expect(pass.errors.length).toBeGreaterThan(0);
  });

  it("emails each person who switched an alert on, once per pass, and never someone outside the bell's list", async () => {
    h.prefs = [
      { userId: "u-sales", eventType: "alert-email:lead.created" },
      { userId: "u-sales", eventType: "alert-email:demo.booked" },
      { userId: "u-finance", eventType: "alert-email:payment.succeeded" },
      // Onboarding cannot see payments, so this switch can never send.
      { userId: "u-onboarding", eventType: "alert-email:payment.succeeded" },
    ];

    const pass = await sweepStaffAlerts(now);

    expect(pass.emailed).toBe(2);
    const mails = Object.fromEntries(
      (h.send.mock.calls as Array<[{ to: string; subject: string; text: string; eventType: string }]>).map(([mail]) => [mail.to, mail]),
    );
    expect(Object.keys(mails).sort()).toEqual(["finance@ibgram.com", "sales@ibgram.com"]);
    // Multiple alerts in one pass are one email.
    expect(mails["sales@ibgram.com"].subject).toMatch(/new alerts on IB Gram$/);
    expect(mails["sales@ibgram.com"].text).toContain("New enquiry: IB Maths · Gurgaon");
    expect(mails["sales@ibgram.com"].text).toContain("Demo booked:");
    expect(mails["sales@ibgram.com"].text).toContain("/admin/demand?focus=lead1");
    expect(mails["finance@ibgram.com"].subject).toMatch(/^Payment received: /);
    expect(mails["finance@ibgram.com"].eventType).toBe("staff.alert_email");
  });

  it("does not email an alert whose bell notice failed: the next pass retries both", async () => {
    h.prefs = [{ userId: "u-sales", eventType: "alert-email:lead.created" }];
    h.raise.mockResolvedValue({ created: 0, duplicates: 0, error: "db down" });
    const pass = await sweepStaffAlerts(now);
    expect(pass.emailed).toBe(0);
    expect(h.send).not.toHaveBeenCalled();
  });
});
