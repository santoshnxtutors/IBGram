"use client";

import { useEffect, useMemo, useState } from "react";

import {
  ClassRow,
  EmptyInvite,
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
import { viewerTimeZone } from "@/lib/student/timezone";

import { endOf, statusOf } from "./row-state";
import { When } from "./when";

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

  const list = "divide-y divide-[var(--ac-line)]";

  return (
    <>
      <MetricRail metrics={metrics} />

      <Section label="Upcoming" count={upcoming.length}>
        {zone === null ? (
          <Skeleton lines={2} height={104} label="Working out your local times" />
        ) : upcoming.length === 0 ? (
          <EmptyInvite title="Nothing booked right now">
            When a class is booked for {childName}, it appears here with its time in your time zone.
          </EmptyInvite>
        ) : (
          <Panel className="px-4 sm:px-5">
            <ul className={list}>
              {upcoming.map((row) => (
                <li key={`${row.kind}-${row.id}`}>
                  <ClassRow
                    when={<When at={row.scheduledAt} zone={zone} now={now} />}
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

      <Section label="Past" count={past.length}>
        {zone === null ? (
          <Skeleton lines={2} height={96} label="Loading past classes" />
        ) : past.length === 0 ? (
          <EmptyInvite title="No finished classes yet">
            Classes {childName} has finished will appear here, with what was covered.
          </EmptyInvite>
        ) : (
          <Panel className="px-4 sm:px-5">
            <ul className={list}>
              {past.map((row) => {
                // Both come off the lesson note only when the tutor shared it
                // with the family; the loader leaves them null otherwise.
                const covered = row.topicsCovered?.trim();
                const homework = row.homework?.trim();
                return (
                  <li key={`${row.kind}-${row.id}`}>
                    <ClassRow
                      when={<When at={row.scheduledAt} zone={zone} now={now} />}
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
          <EmptyInvite title="Nothing has been marked yet">
            The tutor marks each class when it ends, so no percentage is shown until there is a record to count.
          </EmptyInvite>
        ) : (
          <Panel className="px-4 sm:px-5">
            <ul className={list}>
              {subjects.map(({ subject, summary }) => (
                <li key={subject} className="py-4">
                  <div className="flex items-baseline justify-between gap-4">
                    <p className="min-w-0 flex-1 break-words font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {subject}
                    </p>
                    <p className="ac-num shrink-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                      <span className="st-display text-[1.25rem] font-bold" style={{ color: "var(--ac-navy-900)" }}>
                        {summary.rate}%
                      </span>{" "}
                      of {summary.counted} {summary.counted === 1 ? "class" : "classes"}
                    </p>
                  </div>
                  <TrackMeter className="mt-2.5" value={summary.rate} />
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--ac-text-sm)]">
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
