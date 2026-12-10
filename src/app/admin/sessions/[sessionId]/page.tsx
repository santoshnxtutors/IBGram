import Link from "next/link";
import { cancelledByLabel } from "@/lib/admin/attribution";
import { notFound } from "next/navigation";

import { ATTENDANCE_LABELS, isAttendanceStatus } from "@/lib/sessions/attendance";

import { AdminShell } from "../../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { can, getStaffContext, requireCapability } from "../../_lib/access";
import { SESSION_STATUS_LABELS, loadSession, type SessionRow } from "../../_lib/sessions";
import { loadClassroomRecord, readClassroomWhispers } from "../../_lib/studio";
import { Panel, Section } from "../../_ui/page-shell";
import { Timestamp } from "../../_ui/marks";
import { AttendanceMarker, SessionRowActions } from "../SessionControls";
import { ClassroomRecordPanel } from "./ClassroomRecord";
import { LessonNoteForm } from "./LessonNoteForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Session | IB Gram Admin" };

/**
 * One class: when it is, for whom, who turned up, what was taught, and what it
 * cost to move or cancel.
 *
 * The two clocks are side by side rather than one above the other, because the
 * question an operator opens this page with is usually "did we tell the family
 * the right hour?" — and that is a comparison, not two readings.
 *
 * The reschedule history is shown as a chain, not a gap. A move creates a new
 * row pointing back through `rescheduledFromId`, so a family who was once told
 * a different time can be shown exactly that.
 */

const ROW: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "6px",
  padding: "4px 0",
  fontSize: "var(--ac-text-xs)",
  color: "var(--ac-ink-2)",
};

const KEY: React.CSSProperties = { minWidth: "11rem", color: "var(--ac-ink-3)" };

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={ROW}>
      <span style={KEY}>{label}</span>
      <span style={{ color: "var(--ac-ink)" }}>{children}</span>
    </div>
  );
}

function MovedRow({ row, label }: { row: SessionRow; label: string }) {
  return (
    <div style={ROW}>
      <span style={KEY}>{label}</span>
      <Link href={`/admin/sessions/${row.id}`} style={{ color: "var(--ac-navy-500)" }}>
        {row.tutorLocal.label} {row.tutorZone} ·{" "}
        {SESSION_STATUS_LABELS[row.status as keyof typeof SESSION_STATUS_LABELS] ?? row.status}
      </Link>
    </div>
  );
}

export default async function AdminSessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ sessionId: string }>;
  /** Only ever `?whispers=1`: somebody pressed "Read the whispers". */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("sessions.manage");
  // The fee is finance: without money.rates the read leaves it null and the
  // page leaves the row out.
  const seesFees = viewer.capabilities.has("money.rates");
  const { sessionId } = await params;

  const [{ detail, error }, mayMarkAttendance, maySeePeople, mayWatch, classroom] = await Promise.all([
    loadSession(sessionId),
    can("attendance.manage"),
    // Linking a name to its 360° record is a people permission, not a teaching
    // one. Without it the names still read, they just do not open.
    can("people.view"),
    // The whispers are the Studio's private channel to the team, so their
    // text is the Studio's permission, not the calendar's.
    can("classroom.watch"),
    loadClassroomRecord(sessionId),
  ]);

  if (error) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Teaching" title="Session" />
        <AdminEmptyState title="Could not open this class" detail={error} />
      </AdminShell>
    );
  }

  // 404 for "no such class" as well as "you may not read it" — the same
  // convention `requireCapability` uses, so nobody learns a row exists.
  if (!detail) notFound();

  const { row, note } = detail;

  const me = mayWatch && (await searchParams).whispers === "1" ? await getStaffContext() : null;
  const whispers =
    me && classroom.state === "ok" && classroom.whisperCount > 0
      ? await readClassroomWhispers(classroom.roomId, me)
      : undefined;
  const tutorMark = row.marks.find((mark) => mark.role === "tutor");
  const studentMark = row.marks.find((mark) => mark.role === "student");

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Teaching"
        title={row.subject}
        description={`${SESSION_STATUS_LABELS[row.status as keyof typeof SESSION_STATUS_LABELS] ?? row.status} · ${row.durationMinutes} minutes · ${row.mode}`}
      />

      <div style={{ marginBottom: "16px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
        <Link href="/admin/sessions" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
          ← Back to sessions
        </Link>
        <SessionRowActions
          sessionId={row.id}
          status={row.status}
          tutorZone={row.tutorZone}
          mayManage
          seesFees={seesFees}
          href={`/admin/sessions/${row.id}`}
        />
      </div>

      <Section label="When">
        <Panel>
          {/* Both renderings come from `inZone`. The stored column is UTC and
              nothing else, and the ISO instant is printed underneath so a
              dispute can be settled against the row rather than against two
              people's memories of a clock. */}
          <Fact label={`${row.tutorName} (tutor)`}>
            {row.tutorLocal.label} · {row.tutorZone}
          </Fact>
          <Fact label={`${row.studentName} (student)`}>
            {row.studentId ? `${row.studentLocal.label} · ${row.studentZone}` : "No student attached"}
          </Fact>
          <Fact label="Stored instant (UTC)">{row.scheduledAt.toISOString()}</Fact>
          {row.startedAt ? (
            <Fact label="Tutor started">
              <Timestamp value={row.startedAt} />
            </Fact>
          ) : null}
          {row.endedAt ? (
            <Fact label="Tutor ended">
              <Timestamp value={row.endedAt} />
            </Fact>
          ) : null}
        </Panel>
      </Section>

      <Section label="Participants">
        <Panel>
          <Fact label="Tutor">
            {maySeePeople ? (
              <Link href={`/admin/tutors/${row.tutorId}`} style={{ color: "var(--ac-navy-500)" }}>
                {row.tutorName}
              </Link>
            ) : (
              row.tutorName
            )}
          </Fact>
          <Fact label="Student">
            {row.studentId && maySeePeople ? (
              <Link href={`/admin/students/${row.studentId}`} style={{ color: "var(--ac-navy-500)" }}>
                {row.studentName}
              </Link>
            ) : (
              row.studentName
            )}
          </Fact>
          <Fact label="Package">
            {row.packageId ? (
              <Link href={`/admin/packages?q=${row.packageId}`} style={{ color: "var(--ac-navy-500)" }}>
                {row.packageId}
              </Link>
            ) : (
              "One-off — not drawn from a package"
            )}
          </Fact>
          <Fact label="Meeting link">
            {row.meetLink ? (
              <a href={row.meetLink} rel="noreferrer noopener" target="_blank" style={{ color: "var(--ac-navy-500)" }}>
                {row.meetLink}
              </a>
            ) : (
              "None"
            )}
          </Fact>
        </Panel>
      </Section>

      <Section label="Attendance">
        <Panel>
          <Fact label="Tutor">
            {tutorMark && isAttendanceStatus(tutorMark.status)
              ? `${ATTENDANCE_LABELS[tutorMark.status]} — marked ${tutorMark.markedAt.toISOString().slice(0, 16).replace("T", " ")} UTC${tutorMark.note ? ` · ${tutorMark.note}` : ""}`
              : "Not marked"}
          </Fact>
          <Fact label="Student">
            {studentMark && isAttendanceStatus(studentMark.status)
              ? `${ATTENDANCE_LABELS[studentMark.status]} — marked ${studentMark.markedAt.toISOString().slice(0, 16).replace("T", " ")} UTC${studentMark.note ? ` · ${studentMark.note}` : ""}`
              : "Not marked"}
          </Fact>
          <div style={{ marginTop: "8px" }}>
            <AttendanceMarker
              sessionId={row.id}
              tutorStatus={tutorMark?.status ?? null}
              studentStatus={studentMark?.status ?? null}
              enabled={mayMarkAttendance && Boolean(row.studentId)}
              corrected={row.marks.length > 0}
            />
          </div>
        </Panel>
      </Section>

      {/* The Studio's own account of the class — the evidence a dispute about
          "was my child taught for the hour" is settled against. */}
      <Section label="Classroom record">
        <Panel>
          <ClassroomRecordPanel record={classroom} zone={row.tutorZone} mayReadWhispers={mayWatch} whispers={whispers} />
        </Panel>
      </Section>

      <Section label="Lesson note">
        <Panel>
          {note ? (
            <>
              <Fact label="Topics covered">{note.topicsCovered}</Fact>
              <Fact label="Homework">{note.homework ?? "None set"}</Fact>
              <Fact label="Tutor's rating of the student">
                {note.studentRating === null ? "Not rated" : `${note.studentRating} / 5`}
              </Fact>
              <Fact label="Shared with the parent">{note.sharedWithParent ? "Yes" : "Not yet"}</Fact>
              {/* The private half is shown to operations and never to a family.
                  It is a separate column rather than a flag beside one body of
                  text precisely so one bad `select` cannot leak a tutor's
                  candid assessment of a child to their parent. */}
              <Fact label="Private note (ops only)">{note.privateNote ?? "None"}</Fact>
            </>
          ) : (
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              The tutor has not written a note for this class yet.
            </p>
          )}
          {/* The write half. A class that never happened has no lesson to write
              up, so the form says so instead of offering a box — the same
              refusal the action makes, shown before the typing rather than
              after it. */}
          <LessonNoteForm
            sessionId={row.id}
            note={note}
            enabled={row.status !== "cancelled" && row.status !== "no_show" && row.status !== "rescheduled"}
          />
        </Panel>
      </Section>

      <Section label="Cancellation and moves">
        <Panel>
          {seesFees ? (
            <Fact label="Fee charged">
              {row.cancellationFee === null ? "None" : `${row.cancellationFee} ${row.currency}`}
            </Fact>
          ) : null}
          <Fact label="Cancelled at">
            {detail.cancelledAt ? <Timestamp value={detail.cancelledAt} /> : "Not cancelled"}
          </Fact>
          <Fact label="Reason on the record">{row.cancellationNote ?? "—"}</Fact>
          <Fact label="Cancelled by">{cancelledByLabel(row.cancelledBy) ?? "—"}</Fact>
          <Fact label="Late start">
            {row.lateStartMinutes ? `Tutor joined ${row.lateStartMinutes} min after the start` : "On time or not recorded"}
          </Fact>
          {detail.movedFrom ? <MovedRow row={detail.movedFrom} label="Moved from" /> : null}
          {detail.movedTo.map((moved) => (
            <MovedRow key={moved.id} row={moved} label="Moved to" />
          ))}
          {!detail.movedFrom && detail.movedTo.length === 0 ? (
            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              This class has never been moved.
            </p>
          ) : null}
        </Panel>
      </Section>
    </AdminShell>
  );
}
