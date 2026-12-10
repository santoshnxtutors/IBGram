import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  InvoiceRow,
  NotMigrated,
  PackageCard,
  PageTitle,
  Panel,
  Section,
  StatusDot,
  studentButton,
  type InvoiceStatus,
} from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import { loginPath } from "@/lib/return-to";
import { loadParentPortal } from "@/lib/parent/portal";
import { REFUND_WORDS } from "@/lib/student/payments";

import { sitInAsParentAction } from "../studio/parent-actions";
import { WhenLocal } from "../student/tutors/_components/viewer-clock";
import { ParentThreads } from "./_components/ParentThreads";
import { parentDesk } from "./_lib/parent-threads";

/**
 * The parent portal (phase14 item 11): one linked child at a time, read-only.
 *
 * A parent is any account holding an active parent or guardian place in a
 * household (`FamilyMember`), reached by accepting the link a student sends
 * from their Account page (`ParentInvite`). A parent can write to the child's
 * tutors here once the child has shared their messages (`chat`); paying for a
 * child and the full class history stay on the `?child=` student pages, which
 * this page links to.
 */
export const metadata: Metadata = { title: "Parent view", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const INVOICE_STATUS: Record<string, InvoiceStatus> = { paid: "paid", issued: "due", void: "cancelled" };
const PAYMENT_STATUS: Record<string, InvoiceStatus> = {
  paid: "paid",
  success: "paid",
  pending: "due",
  failed: "failed",
  refunded: "refunded",
};

const day = (value: Date | null) =>
  value ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(value) : null;

function NotShared({ what }: { what: string }) {
  return (
    <Panel className="px-4 py-4">
      <p style={{ color: "var(--ac-ink-2)" }}>{what} are not shared with you for this child.</p>
    </Panel>
  );
}

export default async function ParentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await searchParams).child;
  const asked = Array.isArray(raw) ? raw[0] : raw;

  const user = await getServerUser();
  if (!user) redirect(loginPath(asked ? `/parent/?child=${encodeURIComponent(asked)}` : "/parent/"));

  const portal = await loadParentPortal(user.id, asked);

  if (portal.state === "no-children") {
    return (
      <div className="flex min-w-0 flex-col gap-7">
        <PageTitle title="Parent view" lede="Your child's classes, attendance and payments, in one place." />
        <Panel className="px-4 py-4">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            No child is linked to this account yet
          </p>
          <p className="mt-1 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
            Ask your child to send you a parent link from their Account page (Parent and family), or ask the IBGram
            team. Open the link while signed in with the email it was sent to, and your child appears here.
          </p>
          <div className="mt-3.5 flex flex-wrap gap-2">
            <Link href="/student" {...studentButton("ghost")}>
              Back to your dashboard
            </Link>
          </div>
        </Panel>
      </div>
    );
  }

  const switcher = (current: string | null) =>
    portal.children.length > 1 ? (
      <nav aria-label="Switch child" className="flex min-w-0 flex-wrap gap-1.5">
        {portal.children.map((row) => (
          <Link
            key={row.studentId}
            href={`/parent/?child=${encodeURIComponent(row.studentId)}`}
            aria-current={row.studentId === current ? "page" : undefined}
            {...studentButton(row.studentId === current ? "primary" : "ghost", "max-w-[14rem] px-3")}
          >
            <span className="truncate">{row.name ?? "Your child"}</span>
          </Link>
        ))}
      </nav>
    ) : null;

  if (portal.state === "refused") {
    return (
      <div className="flex min-w-0 flex-col gap-7">
        <PageTitle title="Parent view" />
        <Panel className="px-4 py-4">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            That is not one of your children
          </p>
          <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
            Pick one of the children linked to your account.
          </p>
          <div className="mt-3.5">{switcher(null)}</div>
        </Panel>
      </div>
    );
  }

  const { child, now, money } = portal;
  const name = child.name ?? "Your child";
  const childQuery = `?child=${encodeURIComponent(child.studentId)}`;
  const desk = await parentDesk(user.id, child);

  return (
    <div className="flex min-w-0 flex-col gap-7">
      <PageTitle
        title={`Parent view — ${name}`}
        lede="What is coming up, how it went and what has been paid, and a line to the tutors when it is shared with you."
      />
      {switcher(child.studentId)}

      <Section
        label="Upcoming classes"
        action={
          portal.upcoming ? (
            <Link href={`/student/schedule${childQuery}`} {...studentButton("ghost")}>
              Full timetable
            </Link>
          ) : undefined
        }
      >
        {portal.upcoming === null ? (
          <NotShared what="Classes" />
        ) : !portal.classesMigrated ? (
          <NotMigrated what="Classes" />
        ) : portal.upcoming.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>Nothing booked yet.</p>
          </Panel>
        ) : (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {portal.upcoming.map((row) => (
                <li key={row.id} className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {row.subject}
                    </span>
                    <span className="block truncate text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                      with {row.tutorName} · {row.durationMinutes} min
                    </span>
                  </span>
                  <span className="shrink-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                    <WhenLocal at={row.scheduledAt.toISOString()} now={now} />
                  </span>
                  {/* Opt-in: a seat for this parent, then the classroom door,
                      where the tutor lets them in (studio/parent-actions.ts). */}
                  {row.studioSessionId && row.mode !== "in-person" ? (
                    <form action={sitInAsParentAction} className="shrink-0">
                      <input type="hidden" name="sessionId" value={row.studioSessionId} />
                      <button type="submit" aria-label={`Sit in on ${row.subject} — the tutor lets you in`} {...studentButton("ghost")}>
                        Sit in
                      </button>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <Section label="Attendance">
        {portal.upcoming === null ? (
          <NotShared what="Attendance records" />
        ) : portal.attendance ? (
          <Panel className="px-4 py-4">
            <p className="text-[length:var(--ac-text-student-title)] font-semibold" style={{ color: "var(--ac-navy-700)" }}>
              {portal.attendance.rate}%
            </p>
            <p className="mt-1" style={{ color: "var(--ac-ink-2)" }}>
              {portal.attendance.present} present · {portal.attendance.late} late · {portal.attendance.absent} absent
              {portal.attendance.excused ? ` · ${portal.attendance.excused} excused` : ""}, across{" "}
              {portal.attendance.recorded} marked {portal.attendance.recorded === 1 ? "class" : "classes"}.
            </p>
          </Panel>
        ) : (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>No class has been marked yet.</p>
          </Panel>
        )}
      </Section>

      <Section label="Lesson notes shared with you">
        {portal.notes === null ? (
          <NotShared what="Lesson notes" />
        ) : portal.notes.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>No tutor has shared a lesson note yet.</p>
          </Panel>
        ) : (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {portal.notes.map((row) => (
                <li key={row.id} className="min-w-0 py-3">
                  <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                    {row.subject} · <WhenLocal at={row.scheduledAt.toISOString()} now={now} />
                  </p>
                  {row.topicsCovered && (
                    <p className="mt-0.5 min-w-0 break-words" style={{ color: "var(--ac-ink-2)" }}>
                      <strong>Covered:</strong> {row.topicsCovered}
                    </p>
                  )}
                  {row.homework && (
                    <p className="mt-0.5 min-w-0 break-words" style={{ color: "var(--ac-ink-2)" }}>
                      <strong>Homework:</strong> {row.homework}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <Section
        label="Packages and payments"
        action={
          money ? (
            <Link href={`/student/payments${childQuery}`} {...studentButton("ghost")}>
              Pay or renew
            </Link>
          ) : undefined
        }
      >
        {money === null ? (
          <NotShared what="Payments" />
        ) : !money.migrated ? (
          <NotMigrated what="Payments" />
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <p style={{ color: "var(--ac-ink-2)" }}>
              {money.sessionsLeft} {money.sessionsLeft === 1 ? "session" : "sessions"} left across active packages.
            </p>
            {money.packages.length === 0 ? (
              <Panel className="px-4 py-4">
                <p style={{ color: "var(--ac-ink-2)" }}>No package yet.</p>
              </Panel>
            ) : (
              money.packages.map((row) => (
                <PackageCard
                  key={row.id}
                  subject={row.subject}
                  total={row.sessionsTotal}
                  used={row.sessionsUsed}
                  price={row.ratePerSession}
                  currency={row.currency}
                  expires={day(row.expiresAt)}
                />
              ))
            )}

            {money.payments.length > 0 && (
              <Panel className="px-4">
                <p className="ac-section pt-3">PAYMENTS</p>
                <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
                  {money.payments.map((row) => (
                    <li key={row.id}>
                      <InvoiceRow
                        reference={row.orderId}
                        when={day(row.paidAt ?? row.createdAt)}
                        amount={row.amount}
                        currency={row.currency}
                        status={PAYMENT_STATUS[row.status] ?? "due"}
                        detail={
                          [row.bought, row.tutorName, row.refund && (REFUND_WORDS[row.refund.status] ?? null)]
                            .filter(Boolean)
                            .join(" · ") || undefined
                        }
                      />
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
          </div>
        )}
      </Section>

      <Section label="Invoices">
        {money === null ? (
          <NotShared what="Invoices" />
        ) : money.invoices.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>No invoice yet.</p>
          </Panel>
        ) : (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {money.invoices.map((row) => (
                <li key={row.id}>
                  <InvoiceRow
                    reference={row.number}
                    when={day(row.issuedAt)}
                    // With tax: what is owed, as the child's Payments page lists it.
                    amount={row.total}
                    currency={row.currency}
                    status={INVOICE_STATUS[row.status] ?? "due"}
                    detail={row.tutorName ?? undefined}
                  />
                </li>
              ))}
            </ul>
            {money.outstanding > 0 && (
              <p className="py-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                <StatusDot tone="warn" label={`${money.outstanding} unpaid`} /> — pay from{" "}
                <Link href={`/student/payments${childQuery}`} className="font-semibold underline underline-offset-2" style={{ color: "var(--ac-navy-500)" }}>
                  {name}&apos;s payments
                </Link>
                .
              </p>
            )}
          </Panel>
        )}
      </Section>

      <Section label={`Write to ${name}'s tutors`}>
        {desk.state === "not-shared" ? (
          <Panel className="px-4 py-4">
            <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
              Messaging the tutors opens when {name} shares their messages with you: the &ldquo;Also let them read my
              messages with tutors&rdquo; choice on the parent link from their Account page.
            </p>
          </Panel>
        ) : desk.state === "not-migrated" ? (
          <NotMigrated what="Messages with tutors" />
        ) : (
          <ParentThreads
            side="parent"
            lines={desk.lines}
            startable={desk.startable}
            now={desk.now}
            empty={`${name} has no class with a tutor yet. Once one is booked, you can write to the tutor here.`}
          />
        )}
      </Section>

      <Section label="Messages with tutors">
        {portal.threads === null ? (
          <NotShared what="Messages" />
        ) : portal.threads.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>No conversation with a tutor yet.</p>
          </Panel>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            {portal.threads.map((thread) => (
              <Panel key={thread.id} className="px-4 py-3">
                <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                  {thread.title}
                </p>
                {thread.messages.length === 0 ? (
                  <p className="mt-1" style={{ color: "var(--ac-ink-3)" }}>
                    No messages yet.
                  </p>
                ) : (
                  <ul className="mt-2 flex min-w-0 flex-col gap-2">
                    {thread.messages.map((message) => (
                      <li key={message.id} className="min-w-0 text-[length:var(--ac-text-sm)]">
                        <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                          {message.from}
                        </span>{" "}
                        <span style={{ color: "var(--ac-ink-3)" }}>{day(message.at)}</span>
                        <p className="min-w-0 whitespace-pre-wrap break-words" style={{ color: "var(--ac-ink-2)" }}>
                          {message.body || "(attachment)"}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            ))}
            <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              Read-only: the last few messages of each conversation your child has with a tutor.
            </p>
          </div>
        )}
      </Section>

    </div>
  );
}
