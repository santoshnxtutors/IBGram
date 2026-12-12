import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CalendarPlus, FileText, MessageSquare } from "lucide-react";

import {
  EmptyInvite,
  MetricRail,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  SplitColumns,
  StatusDot,
  tutorButton,
  type Metric,
} from "@/components/tutor";
import { threadHref } from "@/components/threads/deep-link";
import { allows } from "@/lib/tutor/roster-scope";

import { MIGRATION_PENDING } from "../../_lib/t3-data";
import { loadStudentResources } from "../../_lib/t3-library-data";
import { loadStudent } from "../../_lib/t5-data";
import { trackRatio } from "../../_lib/t5-view";
import { type Attachment, AttachedResources } from "../../library/AttachedResources";
import { ProgressSharing } from "./ProgressSharing";

export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

const when = (date: Date | null) =>
  date ? date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";

const pct = (ratio: number | null) => (ratio === null ? "—" : `${Math.round(ratio * 100)}%`);

const CHIP = "inline-flex min-h-6 shrink-0 items-center whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold";

/** Rows in a panel: the same padding and hairline everywhere on this page. */
const row = (index: number) => ({
  className: `px-4 py-3.5 md:px-5 ${index > 0 ? "border-t" : ""}`,
  style: index > 0 ? { borderColor: "var(--ac-line)" } : undefined,
});

const ATTENDANCE_TONE: Record<string, "ok" | "warn" | "danger" | "idle"> = {
  present: "ok",
  late: "warn",
  absent: "danger",
  excused: "idle",
};

export default async function TutorStudentRecordPage({ params }: { params: Promise<{ studentId: string }> }) {
  const { studentId } = await params;
  const record = await loadStudent(studentId);

  /**
   * A student who is not yours and a student who does not exist get the same
   * answer. `studentFor()` already made them indistinguishable; rendering
   * anything else here would confirm the existence of a record the signed-in
   * tutor has no business knowing about.
   */
  if (!record) notFound();

  const { entry, sessions, progress, reviews, payments } = record;
  const writable = allows(entry, "add-note");
  // By the id that survived the scoping above, never the one from the URL.
  const resources = await loadStudentResources(record.viewer, entry.id);

  const metrics: Metric[] = [
    { id: "classes", label: "Classes", value: entry.classesTaught, hint: "completed with you" },
    {
      id: "attendance",
      label: "Attendance",
      value: pct(trackRatio(entry.attendance)),
      hint: entry.attendance.of ? `${entry.attendance.n} of ${entry.attendance.of} marked` : "no registers yet",
      tone: (trackRatio(entry.attendance) ?? 1) < 0.8 ? "attention" : "default",
    },
    { id: "mark", label: "Your mark", value: entry.mark ? `${entry.mark.value}/5` : "—", hint: entry.mark ? `${entry.mark.count} notes` : "write a lesson note" },
    {
      id: "left",
      label: "Package",
      // Used of total, not just what is left: "8 left" is the same number on a
      // half-taught 20 and an untouched 8, and only one of those needs chasing.
      value: entry.pack ? `${entry.pack.used}/${entry.pack.total}` : "—",
      hint: entry.pack
        ? `${entry.pack.left} left${entry.pack.count > 1 ? ` across ${entry.pack.count} packages` : ""}`
        : "no live package",
    },
    { id: "next", label: "Next class", value: when(entry.nextSessionAt) },
  ];

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title={entry.displayName}
        lede={
          writable
            ? `${entry.subject ?? "Tuition"} · everything you have recorded for this student.`
            : `${entry.subject ?? "Tuition"} · this student has finished with you, so the record is read-only.`
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/tutor/students" {...tutorButton("ghost")}>
              <ArrowLeft aria-hidden className="size-4" /> Roster
            </Link>
            {/* The IA / EE drafts the Studio opens in class, editable between lessons. */}
            <Link href={`/tutor/students/${entry.id}/documents`} {...tutorButton("ghost")}>
              <FileText className="size-4" aria-hidden /> IA / EE documents
            </Link>
            {writable && (
              <Link
                href={`/tutor/schedule?book=${encodeURIComponent(entry.id)}#schedule-class`}
                {...tutorButton(entry.nextSessionAt ? "ghost" : "primary")}
              >
                <CalendarPlus aria-hidden className="size-4" /> Schedule a class
              </Link>
            )}
            {/* Straight into the thread with this student, as on the roster.
                The bare inbox opens whichever thread is newest, which can be
                another family's, so no thread means no button. */}
            {entry.conversationId && (
              <Link
                href={threadHref("/tutor/messages", entry.conversationId)}
                {...tutorButton(writable ? "primary" : "ghost")}
              >
                <MessageSquare aria-hidden className="size-4" /> Message
              </Link>
            )}
          </div>
        }
      >
        <div className="-mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          <span
            className={CHIP}
            style={
              entry.status === "active"
                ? { background: "var(--tu-money-soft)", color: "var(--tu-money)" }
                : { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }
            }
          >
            {entry.status === "active" ? "Active student" : "Past student"}
          </span>
          <span>
            Last class <span className="tu-fig">{when(entry.lastSessionAt)}</span>
          </span>
          {/* The fact and the date only. `TuitionPackage.assignmentNote` is
              the operator's own reasoning and is not shown to the tutor. */}
          {entry.assignedAt && (
            <span>
              Assigned to you by IB Gram on <span className="tu-fig">{when(entry.assignedAt)}</span>
            </span>
          )}
          {/* The period the package runs for, from the package row. Stated in
              full so an assignment that has not started yet reads as one. */}
          {entry.pack && (
            <span>
              {entry.pack.expiresAt ? (
                <>
                  Package runs <span className="tu-fig">{when(entry.pack.startsAt)}</span> to{" "}
                  <span className="tu-fig">{when(entry.pack.expiresAt)}</span>
                </>
              ) : (
                <>
                  Package started <span className="tu-fig">{when(entry.pack.startsAt)}</span>, no end date set
                </>
              )}
            </span>
          )}
        </div>
      </PageTitle>

      {record.missing && <NotMigrated what="the teaching, register and lesson-note tables" />}

      <MetricRail metrics={metrics} />

      <SplitColumns
        work={
          <>
            <Section label={`Classes · ${sessions.length}`}>
              {sessions.length === 0 ? (
                <EmptyInvite title="No classes recorded">
                  Nothing has been scheduled with this student yet. Classes, registers and lesson notes all appear here
                  once the first one is booked.
                </EmptyInvite>
              ) : (
                <Panel>
                  <ul>
                    {sessions.map((session, index) => (
                      <li key={session.id} {...row(index)}>
                        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                          <span className="tu-fig font-semibold" style={{ color: "var(--ac-navy-900)" }}>
                            {when(session.scheduledAt)}
                          </span>
                          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                            <span style={{ color: "var(--ac-ink-3)" }}>{session.subject}</span>
                            {session.attendance ? (
                              <StatusDot tone={ATTENDANCE_TONE[session.attendance] ?? "idle"} label={session.attendance} />
                            ) : session.status === "completed" ? (
                              <StatusDot tone="warn" label="register not marked" />
                            ) : (
                              <StatusDot tone="idle" label={session.status} />
                            )}
                            {session.sharedWithParent && <StatusDot tone="info" label="shared with parent" />}
                          </span>
                        </div>

                        {session.topics && (
                          <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
                            {session.topics}
                          </p>
                        )}
                        {session.homework && (
                          <p className="mt-1 text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
                            <span className="font-semibold">Homework:</span> {session.homework}
                          </p>
                        )}
                        {session.privateNote && (
                          <p
                            className="mt-2 border-l-2 pl-2.5 text-[13px]"
                            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-3)" }}
                          >
                            Private — the family never sees this: {session.privateNote}
                          </p>
                        )}
                        {!session.topics && session.status === "completed" && (
                          <p className="mt-1.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                            No lesson note. One written in the last two minutes of class is worth ten written that
                            evening.
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                </Panel>
              )}
            </Section>

            <ProgressSharing studentId={entry.id} progress={progress} writable={writable} />
          </>
        }
        status={
          <>
            <Section label="Parent">
              <Panel>
                <div className="px-4 py-4 md:px-5">
                  {entry.parentContact ? (
                    <>
                      <p className="font-semibold" style={{ color: "var(--ac-navy-900)" }}>
                        {entry.parentContact.name ?? "Parent"}
                      </p>
                      {entry.parentContact.email && (
                        <a
                          href={`mailto:${entry.parentContact.email}`}
                          className="mt-1 block break-all text-[14px] font-medium underline-offset-2 hover:underline"
                          style={{ color: "var(--ac-navy-700)" }}
                        >
                          {entry.parentContact.email}
                        </a>
                      )}
                      {entry.parentContact.phone ? (
                        <a
                          href={`tel:${entry.parentContact.phone}`}
                          className="tu-fig mt-0.5 block text-[14px] font-medium underline-offset-2 hover:underline"
                          style={{ color: "var(--ac-navy-700)" }}
                        >
                          {entry.parentContact.phone}
                        </a>
                      ) : (
                        <p className="mt-1 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                          No phone number is held for this parent.
                        </p>
                      )}
                      <p className="mt-3 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                        Shown because this parent agreed to be contacted by their tutor. They can withdraw that at any
                        time and it disappears from here.
                      </p>
                    </>
                  ) : (
                    <p style={{ color: "var(--ac-ink-2)" }}>
                      {entry.parentContactWithheld ?? "No parent contact is available."}
                    </p>
                  )}
                </div>
              </Panel>
            </Section>

            <Section
              label={
                resources === MIGRATION_PENDING
                  ? "Resources you have given them"
                  : `Resources you have given them · ${resources.length}`
              }
            >
              {resources === MIGRATION_PENDING ? (
                <NotMigrated what="Your library" />
              ) : resources.length === 0 ? (
                <EmptyInvite
                  title="Nothing attached yet"
                  action={
                    writable ? (
                      <Link href="/tutor/library" {...tutorButton("ghost")}>
                        Open your library
                      </Link>
                    ) : undefined
                  }
                >
                  {writable
                    ? "Attach a worksheet or a link from your library, to them or to one of their classes, and it appears with their classes."
                    : "Nothing from your library was attached for this student."}
                </EmptyInvite>
              ) : (
                <Panel>
                  <div className="px-4 md:px-5">
                    <AttachedResources
                      items={resources.map(
                        ({ resource, session }): Attachment => ({
                          resource,
                          target: session
                            ? { kind: "session", sessionId: session.id }
                            : { kind: "student", studentId: entry.id },
                          on: session ? `${session.subject} class, ${when(session.scheduledAt)}` : "Given to them directly",
                        }),
                      )}
                    />
                  </div>
                </Panel>
              )}
            </Section>

            <Section label={`Reviews from this family · ${reviews.length}`}>
              {reviews.length === 0 ? (
                <EmptyInvite title="Nothing written yet">
                  You can ask for a review of any completed class from the reviews page.
                </EmptyInvite>
              ) : (
                <Panel>
                  <ul>
                    {reviews.map((review, index) => (
                      <li key={review.id} {...row(index)}>
                        <div className="flex items-center justify-between gap-3">
                          <span className="tu-fig font-semibold" style={{ color: "var(--ac-navy-900)" }}>
                            {review.rating}/5
                          </span>
                          <span
                            className={CHIP}
                            style={
                              review.status === "published"
                                ? { background: "var(--tu-money-soft)", color: "var(--tu-money)" }
                                : { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }
                            }
                          >
                            {review.status}
                          </span>
                        </div>
                        <p className="mt-1 text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
                          {review.quote}
                        </p>
                      </li>
                    ))}
                  </ul>
                </Panel>
              )}
            </Section>

            <Section label={`What they have paid · ${payments.length}`}>
              {payments.length === 0 ? (
                <EmptyInvite title="No payments on this record">
                  Payments appear here once one is matched to this student. What you are owed for your classes is on
                  your earnings page.
                </EmptyInvite>
              ) : (
                <Panel>
                  <ul>
                    {payments.map((payment, index) => {
                      const line = row(index);
                      return (
                        <li
                          key={payment.id}
                          className={`flex items-baseline justify-between gap-3 ${line.className}`}
                          style={line.style}
                        >
                          <span className="tu-fig min-w-0 truncate font-semibold" style={{ color: "var(--ac-navy-900)" }} data-money="">
                            {payment.amountDisplay}
                          </span>
                          <span className="tu-fig shrink-0 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                            {when(payment.paidAt)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </Panel>
              )}
            </Section>
          </>
        }
      />
    </div>
  );
}
