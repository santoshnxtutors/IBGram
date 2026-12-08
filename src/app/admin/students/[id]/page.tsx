import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "../../_components/AdminShell";
import { DeleteAccountButton } from "../../_components/DeleteAccountButton";
import { ViewAs } from "../../_components/ViewAs";
import {
  AdminDataTable,
  AdminEmptyState,
  AdminPageHeader,
} from "../../_components/AdminPrimitives";
import { prisma } from "@/lib/db";

import { getStaffContext, requireCapability } from "../../_lib/access";
import { accountControlState } from "../../_lib/account-control";
import { recordActivity } from "../../_lib/audit";
import { consentLabel, roleLabel } from "../../_lib/families";
import { scopeWhere, withScope } from "../../_lib/scope";
import {
  type Section,
  type Student360,
  isSectionError,
  loadStudent360,
} from "../../_lib/student-360";
import type { MaskedValue } from "../../_lib/tutor-360";
import { AccountControls } from "../../_ui/AccountControls";
import { MetricRail, Panel, Section as Block } from "../../_ui/page-shell";
import { Money, Ref, StatusDot, Timestamp } from "../../_ui/marks";
import { ReasonActionButton } from "../../_ui/ReasonActionButton";
import { RevealField } from "../../_ui/RevealField";
import { pauseStudentAction, resumeStudentAction, sendStudentPasswordResetAction } from "./actions";
import { EditStudentProfileForm } from "./EditStudentProfileForm";
import { MergeStudentForm } from "./MergeStudentForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Student record | IB Gram Admin" };

/**
 * One student's whole record.
 *
 * Every panel is rendered from its own `Section`, so a section that failed
 * shows an apology in place of a table while the other nine still render. The
 * alternative — one query with ten includes — turns any single failure into a
 * blank 500 page, which is how a record becomes unreachable at the exact moment
 * somebody needs to look at it.
 *
 * A panel says out loud what its rows are and are not: classes come from the
 * register with this student's attendance mark, demo bookings and meet cards
 * are labelled as what was arranged, and reviews are matched on a free-text
 * name because a review stores no account id.
 *
 * Cells are built through the small helpers below rather than written as inline
 * JSX inside the row arrays. `AdminDataTable` renders each entry as a single
 * child of its own cell, so React never needs a key — but `react/jsx-key`
 * cannot see that, and 25 meaningless `key` props would be worse than six
 * helpers that also shorten every table.
 */

const STATUS_TONE: Record<string, "ok" | "warn" | "info" | "danger" | "idle"> = {
  new: "warn",
  contacted: "info",
  matched: "ok",
  closed: "idle",
  active: "ok",
  invited: "warn",
  suspended: "danger",
  paid: "ok",
  pending: "warn",
  failed: "danger",
  completed: "ok",
  confirmed: "info",
  scheduled: "info",
  held: "ok",
  cancelled: "danger",
  requested: "warn",
  published: "ok",
  draft: "idle",
  review: "warn",
  archived: "idle",
  "no-profile": "danger",
};

/** `Object.hasOwn`, because these keys come from database rows, not a literal. */
function tone(value: string): "ok" | "warn" | "info" | "danger" | "idle" {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}

const LINK_STYLE = { color: "var(--ac-navy-500)" } as const;

const ts = (value: Date | string | null | undefined): ReactNode => <Timestamp value={value} />;
const dot = (value: string): ReactNode => <StatusDot tone={tone(value)} label={value} />;
const ref = (value: string): ReactNode => <Ref value={value} />;
const money = (amount: string, currency: string): ReactNode => (
  <Money amount={amount} currency={currency} />
);
const linkTo = (href: string, label: string): ReactNode => (
  <Link href={href} style={LINK_STYLE}>
    {label}
  </Link>
);

function Problem({ error, pending }: { error: string; pending: boolean }) {
  return (
    <Panel>
      <p
        className="text-[length:var(--ac-text-sm)] font-semibold"
        style={{ color: pending ? "var(--ac-warn)" : "var(--ac-danger)" }}
      >
        {pending ? "Not available yet" : "This section could not load"}
      </p>
      <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        {error}
      </p>
    </Panel>
  );
}

/**
 * Render a section's data, or its failure. A render prop rather than a
 * component per panel: the failure markup is identical for all ten, and ten
 * copies of it is ten places to forget the `pending` distinction.
 */
function Body<T>({ section, children }: { section: Section<T>; children: (data: T) => ReactNode }) {
  if (isSectionError(section)) return <Problem error={section.error} pending={section.pending} />;
  return <>{children(section.data)}</>;
}

/**
 * A contact value: the real thing for an owner or lead, otherwise the mask plus
 * a reveal control. The unmasked value is never in the page source for anybody
 * who may not read it — the same rule the leads ledger follows.
 */
function contactCell(
  value: MaskedValue,
  label: string,
  subject?: { type: "student" | "user"; id: string | null; field: "phone" | "email" },
): ReactNode {
  if (value.value) return value.value;
  if (value.masked === "—") return "—";
  // No reveal control without a subject the server allow-list knows: a button
  // that always 422s is worse than an honest mask.
  if (!subject?.id) return value.masked;
  return (
    <RevealField
      masked={value.masked}
      subjectType={subject.type}
      subjectId={subject.id}
      field={subject.field}
      label={label}
    />
  );
}

function accountCell(username: string, status: string): ReactNode {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span>@{username}</span>
      <StatusDot tone={tone(status)} label={status} />
    </span>
  );
}

function Facts({ rows }: { rows: Array<{ label: string; value: ReactNode }> }) {
  return (
    <Panel padded={false}>
      <dl className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
        {rows.map((row) => (
          <div key={row.label} className="flex flex-wrap gap-2 px-4 py-2.5">
            <dt
              className="w-44 shrink-0 text-[length:var(--ac-text-xs)] font-semibold"
              style={{ color: "var(--ac-ink-3)" }}
            >
              {row.label}
            </dt>
            <dd className="min-w-0 flex-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

/** A one-line note under a section heading, for a caveat the data cannot carry. */
function Caveat({ children }: { children: ReactNode }) {
  return (
    <p className="mb-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
      {children}
    </p>
  );
}

function list(values: readonly string[]): string {
  return values.length > 0 ? values.join(", ") : "—";
}

export default async function AdminStudentRecordPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const staff = await requireCapability("people.view");
  const { id } = await params;
  // A scoped operator's lists, search and inspector hold only their territory;
  // a student id typed in for another city is "not found" here too.
  const territory = scopeWhere(staff, "students");
  if (
    territory &&
    (await prisma.studentProfile.count({ where: withScope({ OR: [{ id }, { userId: id }] }, territory) })) === 0
  ) {
    notFound();
  }
  // "Who opened this record" for the activity log; never blocks the render.
  void recordActivity({ path: `/admin/students/${id}`, entityType: "User", entityId: id });

  let student: Student360 | null = null;
  let loadError: string | null = null;
  try {
    student = await loadStudent360(id);
  } catch (error) {
    // A thrown `digest` is Next's own control flow — `notFound()` throws
    // `NEXT_HTTP_ERROR_FALLBACK;404`. It has to keep travelling: swallowing it
    // would render this record to somebody a gate had just refused. Nothing in
    // `loadStudent360` gates today, which is exactly why this is here before
    // one is added.
    if (typeof error === "object" && error !== null && typeof (error as { digest?: unknown }).digest === "string") {
      throw error;
    }
    // Otherwise only the identity read can land here; every section catches its own.
    loadError = error instanceof Error ? error.message : "Could not load this student.";
  }

  if (loadError) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Student record" title="Could not load this student" />
        <AdminEmptyState title="Database not reachable" detail={loadError} />
      </AdminShell>
    );
  }
  if (!student) notFound();

  const profile = student.profile.ok ? student.profile.data : null;
  const record = student;
  const ctx = await getStaffContext();
  const mayMerge = Boolean(ctx && ctx.capabilities.has("students.edit") && (ctx.level === "owner" || ctx.level === "lead"));
  const mayEdit = Boolean(ctx?.capabilities.has("students.edit"));
  const mayManageAccess = Boolean(ctx?.capabilities.has("access.manage"));
  // Sign-out and erase, the same strip the tutor record carries. A failed read
  // drops the strip, never the record (the tutor page does the same).
  const control = await accountControlState({ userId: record.userId }).catch(() => null);
  const live = !record.deletedAt;
  const scheduled = record.deletionScheduledFor;
  // Merge history; empty until the phase14 table exists.
  const merges = mayMerge
    ? await prisma.studentMerge
        .findMany({
          where: { survivorId: record.userId },
          orderBy: { createdAt: "desc" },
          take: 10,
          select: { id: true, mergedId: true, reason: true, createdAt: true },
        })
        .catch(() => [])
    : [];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Student record"
        title={record.name}
        description={
          [profile?.curriculum, profile?.grade, profile?.city].filter(Boolean).join(" · ") ||
          `@${record.username}`
        }
        actions={
          record.deletedAt ? undefined : (
            <ViewAs ctx={ctx} userId={record.userId} label={record.name} returnTo={`/admin/students/${id}/`} />
          )
        }
      />

      {record.deletedAt && (
        <div
          className="mb-5 rounded-[var(--ac-radius)] border px-4 py-3"
          role="alert"
          style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)" }}
        >
          <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-danger)" }}>
            This account was deleted {ts(record.deletedAt)}.
          </p>
          <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            It is shown here so somebody can still read what is about to be lost. Nothing on this page
            is visible to the student.
          </p>
        </div>
      )}

      <MetricRail
        metrics={[
          { label: "Demos", value: record.demos.ok ? record.demos.data.total : "—" },
          { label: "Classes held", value: record.sessions.ok ? record.sessions.data.delivered : "—" },
          {
            label: "Paid",
            // An em-dash, not a zero, when the viewer holds no `money.view`:
            // "0" reads as "this student has never paid", which is a different
            // and wrong statement.
            value:
              record.payments.ok && record.payments.data.visible
                ? Number(record.payments.data.paidTotal).toLocaleString("en-IN", {
                    maximumFractionDigits: 0,
                  })
                : "—",
          },
          { label: "Open threads", value: record.threads.ok ? record.threads.data.active : "—" },
          { label: "Changes logged", value: record.audit.ok ? record.audit.data.total : "—" },
        ]}
      />

      {/* ------------------------------------------------------------------ */}
      <Block label="Profile">
        <Body section={record.profile}>
          {(data) =>
            data.present ? (
              <Facts
                rows={[
                  { label: "Account", value: accountCell(record.username, record.accountStatus) },
                  {
                    label: "Email",
                    value: contactCell(record.email, `${record.name}'s email`, {
                      type: "user",
                      id: record.userId,
                      field: "email",
                    }),
                  },
                  {
                    label: "Phone",
                    value: contactCell(data.phone, `${record.name}'s phone number`, {
                      type: "student",
                      id: record.profileId,
                      field: "phone",
                    }),
                  },
                  // No reveal control: `parentName` is not in the server's
                  // reveal allow-list, and the authoritative parent is the
                  // family record below rather than this free-text field.
                  {
                    label: "Parent (as typed at signup)",
                    value: contactCell(data.parentName, "Parent's name"),
                  },
                  { label: "Curriculum", value: data.curriculum ?? "—" },
                  { label: "Grade", value: data.grade ?? "—" },
                  { label: "School", value: data.school ?? "—" },
                  { label: "Subjects", value: list(data.subjects) },
                  { label: "City", value: data.city ?? "—" },
                  { label: "Learning modes", value: list(data.learningModes) },
                  { label: "Goals", value: data.goals ?? "—" },
                  { label: "Pipeline status", value: dot(data.status) },
                  { label: "Signed up", value: ts(record.createdAt) },
                  { label: "Last signed in", value: ts(record.lastLoginAt) },
                  { label: "Profile updated", value: ts(data.updatedAt) },
                ]}
              />
            ) : (
              <Panel>
                <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-warn)" }}>
                  This account has no student profile
                </p>
                <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                  The login exists (@{record.username}) but nobody completed the signup form, so there is
                  no curriculum, grade or city on record. Everything below is still this account&apos;s.
                </p>
              </Panel>
            )
          }
        </Body>
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Account">
        {scheduled && (
          <Caveat>
            Scheduled for deletion: erased {ts(scheduled)} unless it is cancelled on{" "}
            <Link href="/admin/system/deletions" style={LINK_STYLE}>
              Pending deletions
            </Link>
            .
          </Caveat>
        )}
        {live && (mayEdit || mayManageAccess) && (
          <Panel className="mb-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {mayEdit && record.accountStatus === "active" && (
                <ReasonActionButton
                  label="Pause account…"
                  title={`Pause ${record.name}`}
                  detail="They are signed out everywhere and cannot sign in until you resume the account. Nothing on the record changes."
                  confirmLabel="Pause"
                  fields={{ userId: record.userId }}
                  action={pauseStudentAction}
                />
              )}
              {mayEdit && record.accountStatus === "suspended" && !scheduled && (
                <ReasonActionButton
                  label="Resume account…"
                  title={`Resume ${record.name}`}
                  detail="They can sign in again with their password."
                  confirmLabel="Resume"
                  fields={{ userId: record.userId }}
                  action={resumeStudentAction}
                />
              )}
              {mayEdit && record.accountStatus === "active" && (
                <ReasonActionButton
                  label="Send password reset…"
                  title={`Email ${record.name} a password reset link`}
                  detail="The sign-in service emails a link to the address on the account. It works once, for 60 minutes, and replaces any earlier link. You never see the link."
                  confirmLabel="Send the link"
                  fields={{ userId: record.userId }}
                  action={sendStudentPasswordResetAction}
                />
              )}
              {mayManageAccess && !scheduled && <DeleteAccountButton userId={record.userId} name={record.name} isTutor={false} />}
            </div>
            {mayEdit && (
              <EditStudentProfileForm
                student={{
                  userId: record.userId,
                  firstName: record.firstName ?? "",
                  lastName: record.lastName ?? "",
                  profile:
                    profile?.present
                      ? {
                          phone: profile.phone.value,
                          phoneMasked: profile.phone.masked,
                          curriculum: profile.curriculum ?? "IB",
                          grade: profile.grade ?? "",
                          school: profile.school ?? "",
                          city: profile.city ?? "",
                          goals: profile.goals ?? "",
                        }
                      : null,
                }}
              />
            )}
          </Panel>
        )}
        {/* canEdit only gates the tutor-profile buttons, which need a tutorId; here it decides the "read-only" note. */}
        {control && <AccountControls {...control} personLabel={record.name} canEdit={mayEdit} />}
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Family and parents">
        <Body section={record.families}>
          {(data) =>
            data.families.length === 0 ? (
              <Panel>
                <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                  Not in a family yet. Create one on{" "}
                  <Link href="/admin/families" style={LINK_STYLE}>
                    Families
                  </Link>{" "}
                  to let a parent see and pay for this student.
                </p>
              </Panel>
            ) : (
              <>
                {data.payer && (
                  <Caveat>
                    {data.payer.label} pays for {data.payer.familyName}.
                  </Caveat>
                )}
                <AdminDataTable
                  columns={["Family", "Member", "Role", "Pays", "Joined", "Left"]}
                  rows={data.families.flatMap((family) =>
                    family.members.map((member) => [
                      linkTo(`/admin/families?q=${encodeURIComponent(family.name)}`, family.name),
                      member.userId === record.userId ? `${member.label} (this student)` : member.label,
                      roleLabel(member.role),
                      member.isPrimary ? "Yes" : "—",
                      ts(member.joinedAt),
                      member.leftAt ? ts(member.leftAt) : "—",
                    ]),
                  )}
                  empty="This family has no members on record."
                />
              </>
            )
          }
        </Body>
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Demos">
        <Body section={record.demos}>
          {(data) => (
            <>
              {data.nextAt && <Caveat>Next demo {ts(data.nextAt)}.</Caveat>}
              <AdminDataTable
                columns={["When", "Tutor", "Subject", "Status", "Record", "Notes"]}
                rows={data.rows.map((row) => [
                  ts(row.at),
                  row.tutorHref ? linkTo(row.tutorHref, row.tutor) : row.tutor,
                  row.subject,
                  dot(row.status),
                  row.source === "request" ? "Request" : "Booking",
                  row.notes ?? "—",
                ])}
                empty="This student has never asked for a demo."
              />
            </>
          )}
        </Body>
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Classes">
        <Body section={record.sessions}>
          {(data) => (
            <>
              <Caveat>
                {data.ledgerTracked
                  ? "Classes come from the class register, with this student's own attendance mark. Demo bookings and meet cards a tutor sent in the thread are listed too, as what was arranged."
                  : "The class register is not migrated on this database yet, so these rows are demo bookings and meet cards only: what was arranged, not a register of what was taught."}
              </Caveat>
              <AdminDataTable
                columns={["Starts", "Tutor", "Subject", "Minutes", "Status", "Attendance", "From", "Link"]}
                rows={data.rows.map((row) => [
                  ts(row.startsAt),
                  row.tutorHref ? linkTo(row.tutorHref, row.tutor) : row.tutor,
                  row.subject ?? "—",
                  row.minutes ?? "—",
                  dot(row.status),
                  row.attendance ?? "—",
                  row.source === "class" ? "Class" : row.source === "demo" ? "Demo booking" : "Meet card",
                  row.hasLink ? "Yes" : "—",
                ])}
                empty="Nothing has been scheduled with this student."
              />
            </>
          )}
        </Body>
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Payments">
        <Body section={record.payments}>
          {(data) =>
            !data.visible ? (
              // Said plainly rather than rendered as an empty ledger: a blank
              // table reads as "this student never paid", and an operator
              // acting on that is worse off than one told they cannot see it.
              <Caveat>
                Payment history needs the money capability. Ask an owner if you need it.
              </Caveat>
            ) : (
            <>
              <Caveat>
                Matched on the account link, falling back to the email address (
                {data.matchedEmail.value ?? data.matchedEmail.masked}) for payments taken before the
                checkout recorded one. A parent who paid from their own address still will not appear
                unless the payment carries the link.
                {data.unlinkedCount > 0 && (
                  <>
                    {" "}
                    {data.unlinkedCount} of these {data.unlinkedCount === 1 ? "rows is" : "rows are"}{" "}
                    matched on the address alone.
                  </>
                )}
              </Caveat>
              {data.rows.length > 0 && (
                <Caveat>
                  {money(data.paidTotal, data.currency)} paid
                  {data.hasPending && <> · {money(data.pendingTotal, data.currency)} pending</>}
                  {data.lastPaidAt && <> · last paid {ts(data.lastPaidAt)}</>}
                </Caveat>
              )}
              <AdminDataTable
                columns={["Order", "Amount", "Status", "For", "Note", "Paid"]}
                rows={data.rows.map((row) => [
                  ref(row.orderId),
                  money(row.amount, row.currency),
                  dot(row.status),
                  row.tutorName ?? "—",
                  row.note ?? "—",
                  ts(row.paidAt ?? row.createdAt),
                ])}
                empty="No payment is recorded against this email address."
              />
              {data.otherCurrencies.length > 0 && (
                // The totals above sum one currency only, so a record holding
                // more than one must say which were left out rather than let a
                // partial figure read as the whole history.
                <Caveat>
                  Totals cover {data.currency} only. This student also has orders in{" "}
                  {data.otherCurrencies.join(", ")}.
                </Caveat>
              )}
            </>
            )
          }
        </Body>
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Packages">
        <Body section={record.packages}>
          {(data) =>
            !data.visible ? (
              <Caveat>Packages need the money capability. Ask an owner if you need it.</Caveat>
            ) : (
              <>
                {data.rows.length > 0 && (
                  <Caveat>
                    {data.sessionsRemaining} session{data.sessionsRemaining === 1 ? "" : "s"} still
                    owed, worth {money(data.liability, data.currency)}. Counted from active packages
                    only — a cancelled or transferred one owes nothing, and its obligation moved to
                    the package that replaced it.
                  </Caveat>
                )}
                <AdminDataTable
                  columns={["Subject", "Tutor", "Sessions", "Rate", "Still owed", "Status", "Bought"]}
                  rows={data.rows.map((row) => [
                    [row.subject, row.curriculum].filter(Boolean).join(" · ") || "—",
                    row.tutorName ?? "—",
                    `${row.sessionsUsed} of ${row.sessionsTotal} used`,
                    money(row.ratePerSession, row.currency),
                    money(row.remainingValue, row.currency),
                    dot(row.transferredToId ? `${row.status} · transferred` : row.status),
                    ts(row.startsAt),
                  ])}
                  empty="This student has not bought a package."
                />
                {data.otherCurrencies.length > 0 && (
                  <Caveat>
                    The figure above covers {data.currency} only. This student also has packages in{" "}
                    {data.otherCurrencies.join(", ")}.
                  </Caveat>
                )}
              </>
            )
          }
        </Body>
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Conversations">
        <Body section={record.threads}>
          {(data) => (
            <AdminDataTable
              columns={["Tutor", "Status", "Messages", "Unread from tutor", "Last message", "Opened"]}
              rows={data.rows.map((row) => [
                row.tutor,
                dot(row.permanent ? `${row.status} · permanent` : row.status),
                row.messageCount,
                row.unreadFromTutor > 0 ? row.unreadFromTutor : "—",
                ts(row.lastMessageAt),
                ts(row.createdAt),
              ])}
              empty="This student has never opened a thread with a tutor."
            />
          )}
        </Body>
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Reviews">
        <Body section={record.reviews}>
          {(data) => (
            <>
              <Caveat>
                A review stores a free-text author name and no account id, so these are matched on
                &ldquo;{data.searchedFor}&rdquo;. A namesake can appear here, and a review left under a
                different spelling will not.
              </Caveat>
              <AdminDataTable
                columns={["Tutor", "Rating", "Review", "Status", "Left"]}
                rows={data.rows.map((row) => [
                  row.tutorId ? linkTo(`/admin/tutors/${row.tutorId}`, row.tutorName) : row.tutorName,
                  `${row.rating}/5`,
                  row.quote,
                  dot(row.status),
                  ts(row.createdAt),
                ])}
                empty="No review is recorded under this name."
              />
            </>
          )}
        </Body>
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Consent">
        <Body section={record.consents}>
          {(rows) => (
            <AdminDataTable
              columns={["Consent", "Given", "Wording agreed to", "Recorded", "Withdrawn"]}
              rows={rows.map((row) => [
                consentLabel(row.kind),
                row.granted ? "Yes" : "Refused",
                row.statement,
                ts(row.createdAt),
                row.revokedAt ? ts(row.revokedAt) : "—",
              ])}
              empty="No consent has been recorded for this student. Record one from their family."
            />
          )}
        </Body>
      </Block>

      {/* ------------------------------------------------------------------ */}
      <Block label="Who looked at this record">
        <Body section={record.activity}>
          {(rows) => (
            <AdminDataTable
              columns={["When", "Who", "Page"]}
              rows={rows.map((row) => [ts(row.createdAt), row.viewer, row.path])}
              empty="No console page view is logged against this student yet."
            />
          )}
        </Body>
      </Block>

      {mayMerge && !record.deletedAt ? (
        <Block label="Merge a duplicate account">
          <Panel>
            <p className="mb-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              Use when the same student signed up twice. Everything on the duplicate moves here and the duplicate is
              closed. Owners and leads only.
            </p>
            <MergeStudentForm survivorId={record.userId} survivorName={record.name} />
            {merges.length > 0 ? (
              <ul className="mt-3 space-y-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                {merges.map((merge) => (
                  <li key={merge.id}>
                    {ts(merge.createdAt)} · merged <Ref value={merge.mergedId} /> · {merge.reason}
                  </li>
                ))}
              </ul>
            ) : null}
          </Panel>
        </Block>
      ) : null}

      {/* ------------------------------------------------------------------ */}
      <Block label="Every change ever made">
        <Body section={record.audit}>
          {(data) => (
            <AdminDataTable
              columns={["When", "Action", "By", "Fields changed", "Reason"]}
              rows={data.rows.map((row) => [
                ts(row.createdAt),
                ref(row.action),
                row.actor,
                row.changedFields.length > 0 ? row.changedFields.join(", ") : "—",
                row.reason ?? "—",
              ])}
              empty="Nothing has been changed on this record since the audit trail began."
            />
          )}
        </Body>
      </Block>
    </AdminShell>
  );
}
