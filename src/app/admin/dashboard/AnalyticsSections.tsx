import type { ReactNode } from "react";
import Link from "next/link";
import { AdminCard, AdminDataTable } from "../_components/AdminPrimitives";
import type { AdminAnalytics, Counter, SeriesPoint } from "@/lib/admin/analytics";
import { maskEmail, maskName } from "../_lib/masking";

/**
 * The operations half of the admin dashboard: money, demand, people, the
 * queues that need an admin, the 12-week trend and the raw activity logs.
 * Pure server rendering on top of getAdminAnalytics() — no client JS.
 */

export const money = (value: number, currency = "INR") =>
  new Intl.NumberFormat(currency === "USD" ? "en-US" : "en-IN", {
    style: "currency",
    currency: currency || "INR",
    maximumFractionDigits: 0,
    notation: Math.abs(value) >= 100000 ? "compact" : "standard",
  }).format(value || 0);

const stamp = (value: Date | string) => {
  const date = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? "—" : date.toISOString().slice(0, 16).replace("T", " ");
};

/* ─────────────────────────── shared chrome ─────────────────────────── */

export function SectionHeading({ id, title, hint }: { id?: string; title: string; hint?: string }) {
  return (
    <div id={id} className="mb-2.5 scroll-mt-24">
      <h2 className="ac-section">{title}</h2>
      {hint && <p className="mt-1 text-[length:var(--ac-text-xs)] leading-relaxed text-[var(--ac-ink-3)]">{hint}</p>}
    </div>
  );
}

/**
 * Wraps a group of <Stat> cells so they read as one hairline matrix rather than
 * a grid of floating cards. The gap-px over a --ac-line background is what draws
 * the rules, so the cells themselves carry no border.
 */
export function StatRail({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`grid gap-px overflow-hidden rounded-[var(--ac-radius)] border border-[var(--ac-line)] bg-[var(--ac-line)] ${className ?? ""}`}
    >
      {children}
    </div>
  );
}

export function CardHeading({ title, hint, href }: { title: string; hint?: string; href?: string }) {
  return (
    <div className="mb-3.5 flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="text-base font-black text-[var(--ac-ink)]">{title}</h3>
        {hint && <p className="mt-0.5 text-xs font-medium text-[var(--ac-ink-3)]">{hint}</p>}
      </div>
      {href && (
        <Link href={href} className="shrink-0 text-[10px] font-black uppercase tracking-[0.16em] text-[var(--ac-ok)] hover:text-[var(--ac-ok)]">
          Open
        </Link>
      )}
    </div>
  );
}

/** Compact KPI tile — denser than AdminMetricCard, for grouped grids. */
export function Stat({
  label,
  value,
  detail,
  tone = "slate",
  href,
  big,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  tone?: "emerald" | "amber" | "sky" | "rose" | "violet" | "slate";
  href?: string;
  big?: boolean;
}) {
  const accents = {
    emerald: "text-[var(--ac-ok)]",
    amber: "text-[var(--ac-warn)]",
    sky: "text-[var(--ac-azure-600)]",
    rose: "text-[var(--ac-danger)]",
    violet: "text-[var(--ac-navy-500)]",
    slate: "text-[var(--ac-ink)]",
  } as const;

  const body = (
    <>
      <p className="ac-section truncate">{label}</p>
      <p
        className={`ac-num mt-1 font-semibold leading-tight ${big ? "text-[length:var(--ac-text-metric)]" : "text-[length:var(--ac-text-lg)]"} ${accents[tone]}`}
      >
        {value}
      </p>
      {detail && <p className="mt-1 text-[length:var(--ac-text-xs)] leading-snug text-[var(--ac-ink-3)]">{detail}</p>}
    </>
  );

  // No border and no radius: StatRail's hairline grid draws the rules.
  const className = `bg-[var(--ac-surface)] px-4 py-3 transition-colors ${
    href ? "hover:bg-[var(--ac-azure-50)]" : ""
  }`;

  return href ? (
    <Link href={href} className={className}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

/** Horizontal distribution bars for a groupBy result. */
export function Distribution({ rows, tone = "bg-[var(--ac-navy-500)]", empty }: { rows: Counter[]; tone?: string; empty?: string }) {
  if (!rows.length) return <p className="py-2 text-xs font-semibold text-[var(--ac-ink-3)]">{empty ?? "Nothing recorded yet."}</p>;
  const max = Math.max(...rows.map((r) => r.count), 1);
  return (
    <ul className="space-y-2.5">
      {rows.map((row) => (
        <li key={row.key}>
          <div className="flex items-center justify-between text-[11px] font-black uppercase tracking-[0.12em]">
            <span className="text-[var(--ac-ink-2)]">{row.key.replace(/_/g, " ")}</span>
            <span className="text-[var(--ac-ink)]">{row.count}</span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--ac-surface)]">
            <div className={`${tone} h-full rounded-full`} style={{ width: `${Math.round((row.count / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 12-week column chart, CSS only. */
function WeeklyChart({
  series,
  valueOf,
  tone,
  format,
}: {
  series: SeriesPoint[];
  valueOf: (p: SeriesPoint) => number;
  tone: string;
  format?: (value: number) => string;
}) {
  const values = series.map(valueOf);
  const max = Math.max(...values, 1);
  const sum = values.reduce((a, b) => a + b, 0);
  return (
    <div>
      <p className="text-2xl font-black leading-none text-[var(--ac-ink)]">{format ? format(sum) : sum}</p>
      <div className="mt-3 flex h-20 items-end gap-[3px]">
        {series.map((point) => {
          const value = valueOf(point);
          return (
            <div
              key={point.bucket}
              className={`${tone} flex-1 rounded-sm ${value === 0 ? "opacity-20" : ""}`}
              style={{ height: `${Math.max(3, Math.round((value / max) * 100))}%` }}
              title={`${point.label}: ${format ? format(value) : value}`}
            />
          );
        })}
      </div>
      <div className="mt-2 flex justify-between text-[9px] font-bold uppercase tracking-wider text-[var(--ac-ink-3)]">
        <span>{series[0]?.label}</span>
        <span>{series[series.length - 1]?.label}</span>
      </div>
    </div>
  );
}

/* ─────────────────────────── sections ─────────────────────────── */

export function AnalyticsUnavailable({ analytics }: { analytics: AdminAnalytics }) {
  return (
    <AdminCard className="border-[var(--ac-orange-500)]">
      <h3 className="text-base font-black text-[var(--ac-ink)]">Operations analytics unavailable</h3>
      <p className="mt-2 text-sm font-semibold text-[var(--ac-warn)]">
        The content metrics loaded, but the business analytics query failed. The rest of the dashboard is unaffected.
      </p>
      {analytics.error && <p className="mt-3 rounded-md bg-[var(--ac-surface-2)] p-3 font-mono text-xs leading-6 text-[var(--ac-warn)]">{analytics.error}</p>}
    </AdminCard>
  );
}

/** One line listing anything that could not be read, so zeros are never mistaken for facts. */
export function DegradedNotice({ degraded }: { degraded: string[] }) {
  if (!degraded.length) return null;
  return (
    <div className="mb-5 rounded-xl border border-[var(--ac-orange-500)] bg-[var(--ac-warn-50)] px-4 py-3">
      <p className="text-xs font-black uppercase tracking-[0.16em] text-[var(--ac-warn)]">Partial data</p>
      <p className="mt-1.5 text-xs font-semibold leading-relaxed text-[var(--ac-warn)]">
        These sections could not be read from the database, so they show as unavailable rather than zero:{" "}
        <span className="font-black text-[var(--ac-warn)]">{degraded.join(", ")}</span>. Usually it means the table is not deployed yet —
        run the pending Prisma migration on this database.
      </p>
    </div>
  );
}

export function BusinessPulse({ analytics, showMoney }: { analytics: AdminAnalytics; showMoney: boolean }) {
  const { revenue, demand, people, engagement } = analytics;
  const momDelta = revenue.lastMonth > 0 ? Math.round(((revenue.thisMonth - revenue.lastMonth) / revenue.lastMonth) * 100) : null;

  return (
    /*
     * Without the money this rail holds five tiles, and five is prime: a 2- or
     * 4-column rail would leave trailing empty cells, which StatRail paints as
     * solid --ac-line blocks (its background is what draws the hairlines). One
     * row of five at xl; below that the odd tile spans the pair.
     */
    <StatRail
      className={
        showMoney
          ? "sm:grid-cols-2 xl:grid-cols-4"
          : "sm:grid-cols-2 xl:grid-cols-5 [&>*:last-child]:sm:col-span-2 [&>*:last-child]:xl:col-span-1"
      }
    >
      {showMoney && (
        <>
          <Stat
            big
            label="Revenue this month"
            value={money(revenue.thisMonth, revenue.currency)}
            tone={momDelta !== null && momDelta < 0 ? "amber" : "emerald"}
            href="/admin/payments"
            detail={
              momDelta === null
                ? `${money(revenue.lastMonth, revenue.currency)} last month`
                : `${momDelta >= 0 ? "+" : ""}${momDelta}% vs ${money(revenue.lastMonth, revenue.currency)} last month`
            }
          />
          <Stat
            big
            label="Revenue all time"
            value={money(revenue.paidTotal, revenue.currency)}
            href="/admin/payments"
            detail={`${revenue.paidCount} paid orders · avg ${money(revenue.averageOrder, revenue.currency)}`}
          />
        </>
      )}
      <Stat
        big
        label="Demo bookings"
        value={demand.bookingsTotal}
        tone="violet"
        href="/admin/demo-bookings"
        detail={`${demand.bookingsNext7Days} scheduled in the next 7 days`}
      />
      <Stat
        big
        label="Students & tutors"
        value={`${people.students} / ${people.tutors}`}
        tone="sky"
        href="/admin/students"
        detail={`${people.newLast7Days} new in 7 days · ${people.newLast30Days} in 30`}
      />
      {showMoney && (
        <Stat
          label="Payments pending"
          value={revenue.pendingCount}
          tone={revenue.pendingCount > 0 ? "amber" : "slate"}
          href="/admin/payments"
          detail={`${money(revenue.pendingValue, revenue.currency)} unpaid · ${revenue.failedCount} failed`}
        />
      )}
      <Stat
        label="Enquiries"
        value={demand.leadsTotal}
        href="/admin/leads"
        detail={`${demand.leads.find((l) => l.key === "new")?.count ?? 0} still new`}
      />
      <Stat
        label="Unread messages"
        value={engagement.unreadMessages}
        tone={engagement.unreadMessages > 0 ? "amber" : "slate"}
        detail={`${engagement.conversations} threads · ${engagement.messages} messages`}
      />
      <Stat
        label="Tutors awaiting approval"
        value={people.tutorsAwaitingApproval}
        tone={people.tutorsAwaitingApproval > 0 ? "amber" : "emerald"}
        href="/admin/tutor-signups"
        detail={`${people.activeSessions} active sessions right now`}
      />
    </StatRail>
  );
}

/**
 * The work column. One vertical list, work first, one action per row — not a
 * 3x3 grid of cards where eight of the nine say zero. Queues with work sit at
 * the top carrying an orange spine; everything settled collapses into a single
 * quiet line underneath.
 */
export function NeedsAttention({ analytics, showMoney }: { analytics: AdminAnalytics; showMoney: boolean }) {
  // "Payments pending" counts orders and sends you to /admin/payments, which
  // answers 404 without money.view — so for a viewer the row leaks order volume
  // AND dead-ends. Matched on the href so a queue added later is covered too;
  // the row counts below ("N of M queues") read off this filtered list, or they
  // would still announce a queue the person cannot see.
  const queues = showMoney ? analytics.queues : analytics.queues.filter((q) => !q.href.startsWith("/admin/payments"));
  const open = queues.filter((q) => q.urgent && !q.unavailable);
  const clear = queues.filter((q) => !q.urgent && !q.unavailable);
  const missing = queues.filter((q) => q.unavailable);

  return (
    <section className="mb-7">
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <h2 className="ac-section">Needs you</h2>
        <p className="text-[length:var(--ac-text-xs)] text-[var(--ac-ink-3)]">
          {open.length
            ? `${open.length} of ${queues.length - missing.length} queues have work waiting`
            : `All ${clear.length} queues clear`}
        </p>
      </div>

      {open.length === 0 ? (
        <div className="rounded-[var(--ac-radius)] border border-[var(--ac-line)] bg-[var(--ac-surface)] px-4 py-5 text-center">
          <p className="text-[length:var(--ac-text-base)] font-medium text-[var(--ac-ink)]">Nothing is waiting on you.</p>
          <p className="mt-1 text-[length:var(--ac-text-sm)] text-[var(--ac-ink-2)]">
            Every queue is empty. New work will appear here the moment it arrives.
          </p>
        </div>
      ) : (
        <ul className="overflow-hidden rounded-[var(--ac-radius)] border border-[var(--ac-line)] bg-[var(--ac-surface)]">
          {open.map((q) => (
            <li key={q.label} className="border-t border-[var(--ac-line)] first:border-t-0">
              <Link
                href={q.href}
                className="ac-spine flex items-center gap-3 py-2.5 pl-3 pr-3 transition-colors hover:bg-[var(--ac-azure-50)]"
                data-state="attention"
              >
                <span className="ac-num w-10 shrink-0 text-right text-[length:var(--ac-text-lg)] font-semibold text-[var(--ac-warn)]">
                  {q.count}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[length:var(--ac-text-base)] font-medium text-[var(--ac-ink)]">{q.label}</span>
                  <span className="block truncate text-[length:var(--ac-text-xs)] text-[var(--ac-ink-3)]">{q.detail}</span>
                </span>
                <span className="ac-section shrink-0 text-[var(--ac-navy-500)]">Open</span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {(clear.length > 0 || missing.length > 0) && open.length > 0 && (
        <p className="mt-2 text-[length:var(--ac-text-xs)] text-[var(--ac-ink-3)]">
          Clear: {clear.map((q) => q.label).join(" · ") || "none"}
          {missing.length > 0 && ` · Not on this database: ${missing.map((q) => q.label).join(" · ")}`}
        </p>
      )}
    </section>
  );
}

export function TrendCharts({ analytics, showMoney }: { analytics: AdminAnalytics; showMoney: boolean }) {
  const { series, revenue } = analytics;
  return (
    <AdminCard>
      <CardHeading
        title="Last 12 weeks"
        // Naming Payment rows to someone who is not shown any would describe a
        // chart that is not on their screen.
        hint={`Weekly buckets from Monday, straight from User, DemoBooking${showMoney ? " and Payment" : ""} rows.`}
      />
      {/* Three charts, not four: a 4-column grid would leave a quarter-width hole on the right. */}
      <div className={`grid gap-4 ${showMoney ? "sm:grid-cols-2 xl:grid-cols-4" : "md:grid-cols-3"}`}>
        {[
          { label: "Student signups", valueOf: (p: SeriesPoint) => p.students, tone: "bg-[var(--ac-navy-500)]" },
          { label: "Tutor signups", valueOf: (p: SeriesPoint) => p.tutors, tone: "bg-[var(--ac-azure-500)]" },
          { label: "Demo bookings", valueOf: (p: SeriesPoint) => p.bookings, tone: "bg-violet-300" },
        ].map((chart) => (
          <div key={chart.label} className="rounded-xl border border-[var(--ac-line)] bg-[var(--ac-surface-2)] p-4">
            <p className="mb-2 text-[10px] font-black uppercase tracking-[0.18em] text-[var(--ac-ink-3)]">{chart.label}</p>
            <WeeklyChart series={series} valueOf={chart.valueOf} tone={chart.tone} />
          </div>
        ))}
        {showMoney && (
          <div className="rounded-xl border border-[var(--ac-line)] bg-[var(--ac-surface-2)] p-4">
            <p className="mb-2 text-[10px] font-black uppercase tracking-[0.18em] text-[var(--ac-ink-3)]">Paid revenue</p>
            <WeeklyChart series={series} valueOf={(p) => p.revenue} tone="bg-[var(--ac-orange-500)]" format={(v) => money(v, revenue.currency)} />
          </div>
        )}
      </div>
    </AdminCard>
  );
}

export function Breakdowns({ analytics }: { analytics: AdminAnalytics }) {
  const { demand, people, engagement, content, logs } = analytics;
  return (
    <>
      <div className="grid gap-4 xl:grid-cols-4">
        <AdminCard>
          <CardHeading title="Demo bookings" href="/admin/demo-bookings" />
          <Distribution rows={demand.bookings} />
        </AdminCard>
        <AdminCard>
          <CardHeading title="Enquiries" href="/admin/leads" />
          <Distribution rows={demand.leads} tone="bg-[var(--ac-azure-500)]" />
        </AdminCard>
        <AdminCard>
          <CardHeading title="Student signups" href="/admin/student-signups" />
          <Distribution rows={people.studentProfiles} tone="bg-violet-300" empty="Not deployed on this database yet." />
        </AdminCard>
        <AdminCard>
          <CardHeading title="Tutor reviews" href="/admin/teacher-reviews" />
          <Distribution rows={engagement.reviews} tone="bg-[var(--ac-orange-500)]" />
        </AdminCard>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-4">
        <AdminCard>
          <CardHeading title="Blog posts" href="/admin/blog" />
          <Distribution rows={content.blogPosts} />
        </AdminCard>
        <AdminCard>
          <CardHeading title="Job applications" href="/admin/job-applications" hint={`${content.jobs} job posts live`} />
          <Distribution rows={content.jobApplications} tone="bg-[var(--ac-azure-500)]" />
        </AdminCard>
        <AdminCard>
          <CardHeading title="CSV imports" href="/admin/imports" />
          <Distribution rows={content.imports} tone="bg-violet-300" />
        </AdminCard>
        <AdminCard>
          <CardHeading title="System health" />
          <ul className="space-y-2.5 text-sm font-bold">
            {[
              ["Analytics query", `${analytics.dbLatencyMs} ms`, analytics.dbLatencyMs > 2500 ? "text-[var(--ac-warn)]" : "text-[var(--ac-ok)]"],
              ["Active sessions", String(people.activeSessions), "text-[var(--ac-ink)]"],
              ["Failed logins (24h)", String(logs.failedLogins24h), logs.failedLogins24h > 10 ? "text-[var(--ac-danger)]" : "text-[var(--ac-ink)]"],
              ["Generation jobs", String(content.generationJobs.reduce((a, c) => a + c.count, 0)), "text-[var(--ac-ink)]"],
              ["Snapshot", stamp(analytics.generatedAt), "text-[var(--ac-ink-2)]"],
            ].map(([label, value, tone]) => (
              <li key={label} className="flex items-center justify-between gap-3 text-[var(--ac-ink-2)]">
                <span>{label}</span>
                <span className={tone}>{value}</span>
              </li>
            ))}
          </ul>
        </AdminCard>
      </div>
    </>
  );
}

/**
 * Who may read which activity log, resolved once in page.tsx. The dashboard is
 * ungated, so each log is gated on the capability its own page needs, and
 * contact details are masked here — on the server — for anyone below lead.
 */
export type DashboardAccess = {
  signIns: boolean;
  leads: boolean;
  people: boolean;
  seeContacts: boolean;
};

export function ActivityLogs({
  analytics,
  showMoney,
  access,
}: {
  analytics: AdminAnalytics;
  showMoney: boolean;
  access: DashboardAccess;
}) {
  const { logs } = analytics;
  const email = (value: string | null | undefined) => (access.seeContacts ? value ?? "—" : maskEmail(value));
  const person = (value: string | null | undefined) => (access.seeContacts ? value ?? "—" : maskName(value));
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {access.signIns && (
      <AdminCard>
        <CardHeading title="Sign-in log" hint="Every login attempt, successful or not." href="/admin/logs/sign-ins" />
        <AdminDataTable
          columns={["Time", "Email", "Result", "IP"]}
          empty="No login attempts recorded yet."
          rows={logs.logins.map((l) => [
            stamp(l.createdAt),
            <span key={`e-${l.id}`} className="font-mono text-xs text-[var(--ac-ink-2)]">{email(l.email)}</span>,
            <span key={`r-${l.id}`} className={l.success ? "font-black text-[var(--ac-ok)]" : "font-black text-[var(--ac-danger)]"}>
              {l.success ? "success" : l.reason || "failed"}
            </span>,
            <span key={`i-${l.id}`} className="font-mono text-xs text-[var(--ac-ink-3)]">{l.ipAddress ?? "—"}</span>,
          ])}
        />
      </AdminCard>
      )}

      {access.people && (
      <AdminCard>
        <CardHeading title="New accounts" hint="Student and tutor signups as they arrive." href="/admin/student-signups" />
        <AdminDataTable
          columns={["Time", "Email", "Type", "Status"]}
          empty="No accounts yet."
          rows={logs.signups.map((u) => [
            stamp(u.createdAt),
            <span key={`e-${u.id}`} className="font-mono text-xs text-[var(--ac-ink-2)]">{email(u.email)}</span>,
            <span key={`t-${u.id}`} className="font-black uppercase tracking-wider text-[var(--ac-ok)]">{u.accountType ?? "staff"}</span>,
            u.status,
          ])}
        />
      </AdminCard>
      )}

      {/*
       * The whole card goes, not just the Amount column: the customer name next
       * to an order is money data too, and this table is the leak that made
       * /admin/payments' money.view gate decorative.
       */}
      {showMoney && (
        <AdminCard>
          <CardHeading title="Payment log" hint="Every order, paid or not." href="/admin/payments" />
          <AdminDataTable
            columns={["Time", "Customer", "Tutor", "Amount", "Status"]}
            empty="No payments recorded yet."
            rows={logs.payments.map((p) => [
              stamp(p.createdAt),
              person(p.customerName),
              p.tutorName ?? "—",
              <span key={`a-${p.id}`} className="font-black text-[var(--ac-ink)]">{money(p.amount, p.currency)}</span>,
              <span
                key={`s-${p.id}`}
                className={`font-black uppercase tracking-wider ${
                  p.status === "paid" ? "text-[var(--ac-ok)]" : p.status === "failed" ? "text-[var(--ac-danger)]" : "text-[var(--ac-warn)]"
                }`}
              >
                {p.status}
              </span>,
            ])}
          />
        </AdminCard>
      )}

      {access.people && (
      <AdminCard>
        <CardHeading title="Demo booking log" hint="Who booked whom, and where it got to." href="/admin/demo-bookings" />
        <AdminDataTable
          columns={["Booked", "Student", "Tutor", "Subject", "Status"]}
          empty="No demo bookings yet."
          rows={logs.bookings.map((b) => [
            stamp(b.createdAt),
            person(b.studentName),
            b.tutorName,
            b.subject,
            <span
              key={`s-${b.id}`}
              className={`font-black uppercase tracking-wider ${
                b.status === "completed" || b.status === "confirmed"
                  ? "text-[var(--ac-ok)]"
                  : b.status === "cancelled"
                    ? "text-[var(--ac-danger)]"
                    : "text-[var(--ac-warn)]"
              }`}
            >
              {b.status}
            </span>,
          ])}
        />
      </AdminCard>
      )}

      {access.leads && (
      <AdminCard>
        <CardHeading title="Enquiry log" hint="Contact form submissions and the page they came from." href="/admin/leads" />
        <AdminDataTable
          columns={["Time", "Name", "Email", "Source", "Status"]}
          empty="No enquiries yet."
          rows={logs.leads.map((l) => [
            stamp(l.createdAt),
            person(l.name),
            <span key={`e-${l.id}`} className="font-mono text-xs text-[var(--ac-ink-2)]">{email(l.email)}</span>,
            <span key={`s-${l.id}`} className="font-mono text-xs text-[var(--ac-ink-3)]">{l.sourcePage ?? l.inquiryType ?? "—"}</span>,
            <span key={`st-${l.id}`} className={l.status === "new" ? "font-black text-[var(--ac-warn)]" : "font-semibold text-[var(--ac-ink-2)]"}>
              {l.status}
            </span>,
          ])}
        />
      </AdminCard>
      )}

      <AdminCard>
        <CardHeading title="Review submissions" hint="Reviews students send from a tutor's share link or QR." href="/admin/teacher-reviews" />
        <AdminDataTable
          columns={["Time", "Author", "Tutor", "Rating", "Status"]}
          empty="No tutor reviews submitted yet."
          rows={logs.reviews.map((r) => [
            stamp(r.createdAt),
            person(r.authorName),
            r.tutorName,
            <span key={`r-${r.id}`} className="font-black text-[var(--ac-warn)]">{"★".repeat(Math.max(1, Math.min(5, r.rating)))}</span>,
            <span key={`s-${r.id}`} className={r.status === "published" ? "font-black text-[var(--ac-ok)]" : "font-black text-[var(--ac-warn)]"}>
              {r.status === "review" ? "pending" : r.status}
            </span>,
          ])}
        />
      </AdminCard>
    </div>
  );
}
