import "server-only";

import type { Capability } from "@/app/admin/_lib/capabilities";
import { activeStaffHolding } from "@/app/admin/_lib/role-columns";
import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/money/decimal";
import { formatDateTime } from "@/lib/payment-options";

import { raiseNotification } from "./index";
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

type Alert = { id: string; draft: Omit<NotificationDraft, "subjectId">; to: Capability[]; extra?: string | null };

export type StaffAlertPass = { raised: number; skipped: number; errors: string[] };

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
  const [leads, users, applications, demos, paid, failed] = await Promise.all([
    prisma.lead.findMany({
      where: { createdAt: recent },
      orderBy: { createdAt: "asc" },
      take,
      select: { id: true, subject: true, city: true, source: true, sourceType: true, ownerId: true },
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
  const payment = (kind: string, verb: string, row: (typeof paid)[number]): Alert => ({
    id: row.id,
    to: ["money.view"],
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
      to: ["leads.manage", "leads.view"],
      extra: lead.ownerId,
      draft: {
        ...base,
        kind: "lead.created",
        subjectType: "Lead",
        title: ["New enquiry", [lead.subject, lead.city].filter(Boolean).join(" · ")].filter(Boolean).join(": "),
        body: `From ${words(lead.source ?? lead.sourceType)}`,
        href: `/admin/demand?focus=${lead.id}`,
      },
    })),
    ...users.map((user): Alert => {
      const type = user.accountType ?? "student";
      const subjects = user.subjects.slice(0, 3).join(", ");
      return {
        id: user.id,
        // Tutors go to whoever onboards tutors; students to admissions.
        to: type === "tutor" ? ["tutors.verify", "people.view"] : ["leads.manage", "people.view"],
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
      to: ["tutors.verify", "people.view"],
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
      to: ["leads.manage", "leads.view"],
      draft: {
        ...base,
        kind: "demo.booked",
        subjectType: "DemoBooking",
        title: `Demo booked: ${demo.subject}`,
        body: `For ${formatDateTime(demo.scheduledAt)}`,
        href: "/admin/demo-bookings",
      },
    })),
    ...paid.map((row) => payment("payment.succeeded", "received", row)),
    ...failed.map((row) => payment("payment.failed", "failed", row)),
  ];
}

export async function sweepStaffAlerts(now: Date = new Date()): Promise<StaffAlertPass> {
  const alerts = await collect(new Date(now.getTime() - LOOK_BACK_MS));
  const recipients = holdersOf(now);
  const pass: StaffAlertPass = { raised: 0, skipped: 0, errors: [] };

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
      const result = await raiseNotification(
        { ...alert.draft, subjectId: alert.id },
        alert.extra ? [...to, alert.extra] : to,
      );
      pass.raised += result.created;
      if (result.error) pass.errors.push(`${kind} ${alert.id}: ${result.error}`);
    }
  }
  return pass;
}
