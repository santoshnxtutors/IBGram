"use client";

import { useEffect, useMemo, useState } from "react";

import {
  ClassRow,
  MetricRail,
  NotMigrated,
  Panel,
  Section,
  Skeleton,
  StatusDot,
  TrackMeter,
  type Metric,
} from "@/components/student";
import {
  attendanceBySubject,
  attendanceSummary,
  type AttendanceRecord,
  type AttendanceStatus,
} from "@/lib/student/attendance";
import type { StudentClass } from "@/lib/student/classes-loader";
import { formatClassTime, viewerTimeZone } from "@/lib/student/timezone";

import { endOf, statusOf } from "./row-state";

/**
 * A parent's view of a child's classes (`/student/schedule?child=`): the
 * timetable, what was covered, and whether they turned up — and nothing to
 * press.
 *
 * Not `ClassesBoard` with the buttons hidden. Every control on that board —
 * Join, Reschedule, Can't make it, Tell IBGram, Mark done, Rate — acts as the
 * signed-in account, and each action behind them is keyed to the viewer's own
 * classes, so on a parent's screen every one could only fail. A button that
 * can only fail is worse than none: the parent presses it, reads an error, and
 * phones the office.
 *
 * Times wait for the browser's zone, as the board's do: the server does not
 * know whose 4:30 it is, and a confident wrong time is worse than a moment of
 * skeleton.
 */

const ATTENDANCE_WORD: Record<AttendanceStatus, string> = {
  present: "Attended",
  late: "Attended, arrived late",
  absent: "Marked absent",
  excused: "Excused — not counted towards attendance",
};

const finished = (row: StudentClass, now: number) =>
  row.status === "completed" || row.status === "cancelled" || row.status === "no_show" || endOf(row) <= now;

export function ChildClasses({
  childName,
  classes,
  attendance,
  migrated,
  serverNow,
}: {
  childName: string;
  classes: StudentClass[];
  attendance: AttendanceRecord[];
  migrated: boolean;
  /** The instant the rows were read; the only clock this view uses. */
  serverNow: number;
}) {
  const [zone, setZone] = useState<string | null>(null);

  // A `.then()` continuation with a `live` guard: the shape the
  // flow-insensitive `react-hooks/set-state-in-effect` rule accepts.
  useEffect(() => {
    let live = true;
    Promise.resolve(viewerTimeZone()).then((resolved) => {
      if (live) setZone(resolved);
    });
    return () => {
      live = false;
    };
  }, []);

  // ponytail: no ticking clock, because nothing here counts down or opens a
  // join window; a class that ends while the page is open moves to Past on
  // the next load. Tick it like the board does if a Join ever appears here.
  const now = serverNow;

  const { upcoming, past } = useMemo(() => {
    const live = classes.filter((row) => row.status !== "rescheduled");
    return {
      upcoming: live
        .filter((row) => !finished(row, now))
        .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime()),
      past: live
        .filter((row) => finished(row, now))
        .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime()),
    };
  }, [classes, now]);

  const subjects = useMemo(() => attendanceBySubject(attendance), [attendance]);
  const overall = useMemo(() => attendanceSummary(attendance), [attendance]);

  const metrics: Metric[] = [
    {
      id: "upcoming",
      label: "Upcoming",
      value: upcoming.length,
      hint: upcoming.length === 1 ? "class booked" : "classes booked",
    },
  ];
  // Absent rather than 0% until something is marked: `attendanceSummary`
  // returns null for "nothing to report", and a parent acts on this number.
  if (overall) {
    metrics.push({
      id: "attendance",
      label: "Attendance",
      value: `${overall.rate}%`,
      hint: `of ${overall.counted} ${overall.counted === 1 ? "class" : "classes"}`,
    });
  }

  return (
    <>
      <MetricRail metrics={metrics} />

      <Section label={`Upcoming${upcoming.length ? ` · ${upcoming.length}` : ""}`}>
        {zone === null ? (
          <Skeleton lines={2} height={96} label="Working out your local times" />
        ) : upcoming.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>Nothing is booked for {childName} right now.</p>
          </Panel>
        ) : (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {upcoming.map((row) => (
                <li key={`${row.kind}-${row.id}`}>
                  <ClassRow
                    when={formatClassTime(row.scheduledAt, zone, now).label}
                    subject={row.subject}
                    tutorName={row.tutorName}
                    tutorPhotoUrl={row.tutorPhotoUrl}
                    status={statusOf(row, now)}
                    detail={[
                      row.mode === "in-person" ? "In person" : "Online",
                      `${row.durationMinutes} minutes`,
                      row.kind === "demo" ? "Free demo" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <Section label={`Past${past.length ? ` · ${past.length}` : ""}`}>
        {zone === null ? (
          <Skeleton lines={2} height={96} label="Loading past classes" />
        ) : past.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>
              Classes {childName} has finished will be listed here with what was covered.
            </p>
          </Panel>
        ) : (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {past.map((row) => {
                // Both come off the lesson note only when the tutor shared it
                // with the family; the loader leaves them null otherwise.
                const covered = row.topicsCovered?.trim();
                const homework = row.homework?.trim();
                return (
                  <li key={`${row.kind}-${row.id}`}>
                    <ClassRow
                      when={formatClassTime(row.scheduledAt, zone, now).label}
                      subject={row.subject}
                      tutorName={row.tutorName}
                      tutorPhotoUrl={row.tutorPhotoUrl}
                      status={statusOf(row, now)}
                      detail={
                        row.attendance || covered || homework ? (
                          <span className="flex flex-col gap-1">
                            {row.attendance && (
                              <span style={{ color: "var(--ac-ink-2)" }}>{ATTENDANCE_WORD[row.attendance]}</span>
                            )}
                            {covered && (
                              <span style={{ color: "var(--ac-ink-2)" }}>
                                <strong style={{ color: "var(--ac-ink)" }}>Covered:</strong> {covered}
                              </span>
                            )}
                            {homework && (
                              <span style={{ color: "var(--ac-ink-2)" }}>
                                <strong style={{ color: "var(--ac-ink)" }}>Homework:</strong> {homework}
                              </span>
                            )}
                          </span>
                        ) : undefined
                      }
                    />
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}
      </Section>

      <Section label="Attendance">
        {!migrated ? (
          <NotMigrated what="Attendance" />
        ) : subjects.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>
              Nothing has been marked yet. The tutor marks each class as it finishes, so no percentage is shown
              until there is a record to show.
            </p>
          </Panel>
        ) : (
          <Panel className="px-4 py-1">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {subjects.map(({ subject, summary }) => (
                <li key={subject} className="py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <p className="min-w-0 flex-1 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {subject}
                    </p>
                    <p className="ac-num shrink-0 tabular-nums font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {summary.rate}%
                      <span className="font-medium" style={{ color: "var(--ac-ink-3)" }}>
                        {" "}
                        of {summary.counted} {summary.counted === 1 ? "class" : "classes"}
                      </span>
                    </p>
                  </div>
                  <TrackMeter
                    className="mt-2"
                    value={summary.rate}
                    tone={summary.rate >= 90 ? "ok" : summary.rate >= 75 ? "warn" : "danger"}
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                    <StatusDot tone="ok" label={`${summary.present} attended`} />
                    {summary.late > 0 && <StatusDot tone="warn" label={`${summary.late} late`} />}
                    {summary.absent > 0 && <StatusDot tone="danger" label={`${summary.absent} absent`} />}
                    {summary.excused > 0 && <StatusDot tone="idle" label={`${summary.excused} excused`} />}
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>
    </>
  );
}
