import "server-only";

import type { Capability } from "@/app/admin/_lib/capabilities";
import { activeStaffHolding } from "@/app/admin/_lib/role-columns";
import { prisma } from "@/lib/db";
import { esc } from "@/lib/emails";
import { emailLayout } from "@/lib/mail";
import { formatMoney } from "@/lib/money/decimal";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { formatDateTime } from "@/lib/payment-options";

import { raiseNotification } from "./index";
import { leadRecordHref } from "./notification";
import type { NotificationDraft } from "./notification";

/**
 * The bell's business feed: new enquiries, signups, job applications, demo
 * bookings and payments, from whichever path wrote them (the public site, the
 * backend's signup, a tutor's proposal, an admin). Found by time on each tick
 * rather than raised at each write, so no write path has to remember to call it.
 *
 * Each notice goes to the staff whose access covers acting on it, and who can
 * open the page it links to. L0 holds every capability, so the owner sees all
 * of it. Titles name no person: the link opens the record, where masking
 * applies to whoever is looking.
 *
 * Idempotent: a subject that already has the notice is skipped, so the
 * look-back can overlap ticks. An hour covers eleven missed five-minute ticks.
 */
const LOOK_BACK_MS = 60 * 60 * 1000;
// ponytail: a flood of more than this many of one kind in an hour is announced
// only up to the cap; the rest still show on their own pages.
const CANDIDATES = 300;
const PER_PASS = 50;

/**
 * The alerts a staff member can also have emailed, switched on per person on
 * their People & access page. `to` is who receives the bell notice; email only
 * ever goes to somebody already on that list, so a switch never widens who
 * learns about a record.
 */
export const ALERT_EMAIL_OPTIONS = [
  { key: "lead.created", label: "New enquiry", to: ["leads.manage", "leads.view"] },
  { key: "user.signup.student", label: "New student signup", to: ["leads.manage", "people.view"] },
  { key: "user.signup.tutor", label: "New tutor signup", to: ["tutors.verify", "people.view"] },
  { key: "demo.booked", label: "New demo booking", to: ["leads.manage", "leads.view"] },
  { key: "demo.accepted", label: "Tutor accepted demo", to: ["leads.manage", "leads.view"] },
  { key: "demo.declined", label: "Tutor declined demo", to: ["leads.manage", "leads.view"] },
  { key: "application.received", label: "New job application", to: ["tutors.verify", "people.view"] },
  { key: "payment.succeeded", label: "Payment received", to: ["money.view"] },
  { key: "payment.failed", label: "Payment failed", to: ["money.view"] },
] as const satisfies ReadonlyArray<{ key: string; label: string; to: readonly Capability[] }>;

export type AlertEmailKey = (typeof ALERT_EMAIL_OPTIONS)[number]["key"];
const OPTION = Object.fromEntries(ALERT_EMAIL_OPTIONS.map((option) => [option.key, option])) as Record<
  AlertEmailKey,
  (typeof ALERT_EMAIL_OPTIONS)[number]
>;

/**
 * Stored as NotificationPreference rows under their own event names, so they
 * can never change what a System → Notifications rule sends.
 */
export const ALERT_EMAIL_PREFIX = "alert-email:";

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://www.ibgram.com").replace(/\/$/, "");

type Alert = {
  id: string;
  option: AlertEmailKey;
  draft: Omit<NotificationDraft, "subjectId">;
  to: readonly Capability[];
  extra?: string | null;
};

export type StaffAlertPass = { raised: number; skipped: number; emailed: number; errors: string[] };

const SIGNUP_LINK: Record<string, (id: string) => string> = {
  student: (id) => `/admin/students/${id}`,
  tutor: (id) => `/admin/tutor-signups?signup=${id}`,
};

function words(value: string): string {
  return value.replace(/[_-]+/g, " ").trim();
}

/** Who holds every one of `caps`: the people who can both act on a notice and open its link. */
function holdersOf(now: Date) {
  const memo = new Map<Capability, Promise<string[]>>();
  const holding = (cap: Capability) => {
    if (!memo.has(cap)) memo.set(cap, activeStaffHolding(cap, now));
    return memo.get(cap)!;
  };
  return async (caps: readonly Capability[]): Promise<string[]> => {
    const lists = await Promise.all(caps.map(holding));
    return lists.reduce((acc, list) => acc.filter((id) => list.includes(id)));
  };
}

/** Drops the subjects some staff member was already told about under this kind. */
async function unannounced(kind: string, subjectType: string, alerts: Alert[]): Promise<Alert[]> {
  if (alerts.length === 0) return alerts;
  const told = await prisma.notification.findMany({
    where: { kind, subjectType, subjectId: { in: alerts.map((alert) => alert.id) }, staffId: { not: null } },
    select: { subjectId: true },
    distinct: ["subjectId"],
  });
  const seen = new Set(told.map((row) => row.subjectId));
  return alerts.filter((alert) => !seen.has(alert.id)).slice(0, PER_PASS);
}

async function collect(since: Date): Promise<Alert[]> {
  const recent = { gte: since };
  const take = CANDIDATES;
  const [leads, users, applications, demos, demosAccepted, demosDeclined, paid, failed] = await Promise.all([
    prisma.lead.findMany({
      where: { createdAt: recent },
      orderBy: { createdAt: "asc" },
      take,
      select: { id: true, subject: true, city: true, source: true, sourceType: true, sourceId: true, ownerId: true },
    }),
    prisma.user.findMany({
      where: {
        createdAt: recent,
        deletedAt: null,
        accountType: { in: Object.keys(SIGNUP_LINK) },
        staffMember: { is: null },
      },
      orderBy: { createdAt: "asc" },
      take,
      select: { id: true, accountType: true, subjects: true },
    }),
    prisma.jobApplication.findMany({
      where: { createdAt: recent },
      orderBy: { createdAt: "asc" },
      take,
      select: { id: true, jobTitleSnapshot: true },
    }),
    prisma.demoBooking.findMany({
      // A reschedule is a move of an announced demo, not a new booking.
      where: { createdAt: recent, rescheduledFromId: null },
      orderBy: { createdAt: "asc" },
      take,
      select: { id: true, subject: true, scheduledAt: true },
    }),
    prisma.demoBooking.findMany({
      where: { status: "confirmed", updatedAt: recent },
      orderBy: { updatedAt: "asc" },
      take,
      select: { id: true, subject: true, scheduledAt: true },
    }),
    prisma.demoBooking.findMany({
      where: { status: "cancelled", cancelledAt: recent },
      orderBy: { cancelledAt: "asc" },
      take,
      select: { id: true, subject: true, cancelReason: true },
    }),
    prisma.payment.findMany({
      where: { status: "paid", paidAt: recent },
      orderBy: { paidAt: "asc" },
      take,
      select: { id: true, orderId: true, amount: true, currency: true, tutorName: true },
    }),
    prisma.payment.findMany({
      where: { status: "failed", updatedAt: recent },
      orderBy: { updatedAt: "asc" },
      take,
      select: { id: true, orderId: true, amount: true, currency: true, tutorName: true },
    }),
  ]);

  const base = { body: null, priority: "normal" as const };
  const payment = (kind: "payment.succeeded" | "payment.failed", verb: string, row: (typeof paid)[number]): Alert => ({
    id: row.id,
    option: kind,
    to: OPTION[kind].to,
    draft: {
      ...base,
      kind,
      subjectType: "Payment",
      title: `Payment ${verb}: ${formatMoney(row.amount.toString(), row.currency)}`,
      body: row.tutorName ? `For ${row.tutorName}` : null,
      href: `/admin/payments/${row.orderId}`,
    },
  });

  return [
    ...leads.map((lead): Alert => ({
      id: lead.id,
      option: "lead.created",
      to: OPTION["lead.created"].to,
      extra: lead.ownerId,
      draft: {
        ...base,
        kind: "lead.created",
        subjectType: "Lead",
        title: ["New enquiry", [lead.subject, lead.city].filter(Boolean).join(" · ")].filter(Boolean).join(": "),
        body: `From ${words(lead.source ?? lead.sourceType)}`,
        href: leadRecordHref(lead),
      },
    })),
    ...users.map((user): Alert => {
      const type = user.accountType ?? "student";
      const subjects = user.subjects.slice(0, 3).join(", ");
      // Tutors go to whoever onboards tutors; students to admissions.
      const option = type === "tutor" ? "user.signup.tutor" : "user.signup.student";
      return {
        id: user.id,
        option,
        to: OPTION[option].to,
        draft: {
          ...base,
          kind: "user.signup",
          subjectType: "User",
          title: `New ${type} signup`,
          body: type === "tutor" && subjects ? `Teaches ${subjects}` : null,
          href: SIGNUP_LINK[type](user.id),
        },
      };
    }),
    ...applications.map((application): Alert => ({
      id: application.id,
      option: "application.received",
      to: OPTION["application.received"].to,
      draft: {
        ...base,
        kind: "application.received",
        subjectType: "JobApplication",
        title: `Job application: ${application.jobTitleSnapshot}`,
        href: "/admin/job-applications",
      },
    })),
    ...demos.map((demo): Alert => ({
      id: demo.id,
      option: "demo.booked",
      to: OPTION["demo.booked"].to,
      draft: {
        ...base,
        kind: "demo.booked",
        subjectType: "DemoBooking",
        title: `Demo booked: ${demo.subject}`,
        body: `For ${formatDateTime(demo.scheduledAt)}`,
        href: "/admin/demo-bookings",
      },
    })),
    ...demosAccepted.map((demo): Alert => ({
      id: `${demo.id}:accepted`,
      option: "demo.accepted",
      to: OPTION["demo.accepted"].to,
      draft: {
        ...base,
        kind: "demo.confirmed",
        subjectType: "DemoBooking",
        title: `Tutor accepted demo: ${demo.subject}`,
        body: `Scheduled ${formatDateTime(demo.scheduledAt)}`,
        href: "/admin/demo-bookings",
      },
    })),
    ...demosDeclined.map((demo): Alert => ({
      id: `${demo.id}:declined`,
      option: "demo.declined",
      to: OPTION["demo.declined"].to,
      draft: {
        ...base,
        kind: "demo.cancelled",
        subjectType: "DemoBooking",
        title: `Tutor declined demo: ${demo.subject}`,
        body: demo.cancelReason ? `Reason: ${demo.cancelReason}` : null,
        href: "/admin/demo-bookings",
      },
    })),
    ...paid.map((row) => payment("payment.succeeded", "received", row)),
    ...failed.map((row) => payment("payment.failed", "failed", row)),
  ];
}

/** Active staff who switched on at least one alert email: staffId → address and choices. */
async function emailSubscribers(): Promise<Map<string, { email: string; options: Set<string> }>> {
  const prefs = await prisma.notificationPreference.findMany({
    where: { eventType: { startsWith: ALERT_EMAIL_PREFIX }, channels: { has: "email" } },
    select: { userId: true, eventType: true },
  });
  if (prefs.length === 0) return new Map();
  const staff = await prisma.staffMember.findMany({
    where: { userId: { in: [...new Set(prefs.map((pref) => pref.userId))] }, status: "active" },
    select: { id: true, userId: true, user: { select: { email: true } } },
  });
  const byUser = new Map(staff.map((member) => [member.userId, member]));
  const out = new Map<string, { email: string; options: Set<string> }>();
  for (const pref of prefs) {
    const member = byUser.get(pref.userId);
    if (!member?.user.email) continue;
    const entry = out.get(member.id) ?? { email: member.user.email, options: new Set<string>() };
    entry.options.add(pref.eventType.slice(ALERT_EMAIL_PREFIX.length));
    out.set(member.id, entry);
  }
  return out;
}

/**
 * One email per person per pass, however many alerts it found: five enquiries
 * in one tick are one email, not five. Sent as `staff.alert_email`, which is
 * transactional — the person asked for these, and the per-recipient ceilings
 * (5 an hour, 15 a day) would otherwise cut a busy day off at lunchtime.
 */
async function emailAlerts(email: string, alerts: Alert[]): Promise<string | null> {
  const items = alerts.map(({ draft }) => ({ title: draft.title, body: draft.body ?? null, link: `${SITE}${draft.href}` }));
  const subject = items.length === 1 ? items[0].title : `${items.length} new alerts on IB Gram`;
  const html = emailLayout(
    esc(subject),
    items
      .map(
        (item) =>
          `<div style="margin:0 0 14px;padding:12px 14px;border:1px solid #e5e7eb;border-radius:8px;">
             <p style="margin:0;font-size:15px;font-weight:700;color:#111827;">${esc(item.title)}</p>
             ${item.body ? `<p style="margin:4px 0 0;font-size:13px;color:#4b5563;">${esc(item.body)}</p>` : ""}
             <p style="margin:8px 0 0;font-size:13px;"><a href="${esc(item.link)}" style="color:#0f766e;font-weight:600;">Open in the admin console</a></p>
           </div>`,
      )
      .join("") +
      `<p style="margin:16px 0 0;font-size:12px;color:#6b7280;">You get these because email is switched on for them on your People &amp; access page in the IB Gram console. Switch any of them off there.</p>`,
  );
  const text = [
    ...items.flatMap((item) => [item.title, ...(item.body ? [item.body] : []), item.link, ""]),
    "You get these because email is switched on for them on your People & access page in the IB Gram console.",
  ].join("\n");
  const sent = await sendGuardedEmail({ eventType: "staff.alert_email", templateKey: "staff.alert_email", to: email, subject, html, text });
  return sent.ok ? null : sent.detail;
}

export async function sweepStaffAlerts(now: Date = new Date()): Promise<StaffAlertPass> {
  const alerts = await collect(new Date(now.getTime() - LOOK_BACK_MS));
  const recipients = holdersOf(now);
  const pass: StaffAlertPass = { raised: 0, skipped: 0, emailed: 0, errors: [] };
  // A failed read loses this pass's emails, never the bell notices.
  const subscribers = alerts.length
    ? await emailSubscribers().catch((error: unknown) => {
        pass.errors.push(`alert emails: ${error instanceof Error ? error.message : String(error)}`);
        return new Map<string, { email: string; options: Set<string> }>();
      })
    : new Map<string, { email: string; options: Set<string> }>();
  const outbox = new Map<string, Alert[]>();

  const groups = new Map<string, Alert[]>();
  for (const alert of alerts) {
    const key = `${alert.draft.kind}|${alert.draft.subjectType}`;
    groups.set(key, [...(groups.get(key) ?? []), alert]);
  }

  for (const [key, group] of groups) {
    const [kind, subjectType] = key.split("|");
    const todo = await unannounced(kind, subjectType, group);
    pass.skipped += group.length - todo.length;
    for (const alert of todo) {
      const to = await recipients(alert.to);
      const everyone = alert.extra ? [...to, alert.extra] : to;
      const result = await raiseNotification({ ...alert.draft, subjectId: alert.id }, everyone);
      pass.raised += result.created;
      if (result.error) {
        // Not announced, so the next pass retries it, and emails it then.
        pass.errors.push(`${kind} ${alert.id}: ${result.error}`);
        continue;
      }
      for (const staffId of new Set(everyone)) {
        if (subscribers.get(staffId)?.options.has(alert.option)) outbox.set(staffId, [...(outbox.get(staffId) ?? []), alert]);
      }
    }
  }

  for (const [staffId, queued] of outbox) {
    const failure = await emailAlerts(subscribers.get(staffId)!.email, queued).catch((error: unknown) =>
      error instanceof Error ? error.message : String(error),
    );
    if (failure) pass.errors.push(`alert email to ${staffId}: ${failure}`);
    else pass.emailed += 1;
  }
  return pass;
}
