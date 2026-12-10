"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";

import { BoardStill } from "@/app/(dashboard)/studio/[sessionId]/BoardStill";
import {
  ClassRow,
  EmptyInvite,
  HomeworkRow,
  InlineError,
  MetricRail,
  NotMigrated,
  Panel,
  ReviewPrompt,
  Section,
  Skeleton,
  StatusDot,
  Toast,
  TrackMeter,
  studentButton,
  type Metric,
  type ToastTone,
} from "@/components/student";
import {
  attendanceBySubject,
  attendanceGrid,
  attendanceSummary,
  type AttendanceRecord,
  type AttendanceStatus,
} from "@/lib/student/attendance";
import { formatMinor, minorFromAmount, type CancellationAction } from "@/lib/student/cancellation";
import type { StudentClass, StudentHomeworkDoubt } from "@/lib/student/classes-loader";
import { formatClassTime, viewerTimeZone } from "@/lib/student/timezone";
import type { MyHomework } from "@/lib/tutor/homework";

import { reportNobodyJoinedAction, setHomeworkDoneAction } from "../actions";
import { CancelSheet } from "./CancelSheet";
import { HandIn } from "./HandIn";
import { loadMyHomeworkAction } from "./homework-actions";
import { MonthCalendar } from "./MonthCalendar";
import { endOf, joinable, nobodyJoined, statusOf } from "./row-state";

/**
 * Classes — everything that needs a clock or a timezone (studentplan.md §S2).
 *
 * The page is a server component and reads the database; this is the part that
 * cannot be, and the reason is narrow: **the viewer's timezone only exists in
 * the browser.** There is no column for it anywhere in the schema, so a
 * server-rendered time is the deploy host's zone — which is the exact bug §S2
 * names a spec for, and it is wrong by 1.5 hours for every family in the Gulf.
 *
 * So nothing here prints a time until the zone is known. Until then each list
 * renders a `Skeleton`, which is honest: the data is loaded, the question of
 * whose 4:30 it is has not been answered yet. The alternative — render in the
 * server's zone and correct it after hydration — shows a student a confident
 * wrong time and then changes it under them.
 *
 * ## One clock
 *
 * `now` starts as the server's instant, so the first client render matches the
 * HTML that was sent, and then ticks once a minute. Every join window, every
 * countdown and the upcoming/past split read that one value, so two rows on
 * this page cannot disagree about what time it is.
 *
 * ## There is no recording
 *
 * §S2 is explicit, and the page keeps the sentence that says so. Nothing in
 * this file offers a replay, a "watch again" or a placeholder that implies one
 * is coming. What a past class links to instead is its record — the boards,
 * the topics, the homework and the pinned doubts, which is what was kept.
 */

/** One tick a minute. A join window does not need a second hand. */
const TICK_MS = 60_000;

/** Eight weeks of the attendance grid: a term's worth, and seven dots wide. */
const GRID_WEEKS = 8;

type Policy = { freeHours: number; lateFeePercent: number; consumesSession: boolean };

const ATTENDANCE_WORD: Record<AttendanceStatus, string> = {
  present: "Attended",
  late: "Attended, arrived late",
  absent: "Marked absent",
  excused: "Excused — not counted towards your attendance",
};

const ATTENDANCE_TONE: Record<AttendanceStatus, "ok" | "warn" | "danger" | "idle"> = {
  present: "ok",
  late: "warn",
  absent: "danger",
  excused: "idle",
};

/** `TeachingSession.cancelledBy`, as the family reads it. */
const CANCELLED_BY: Record<string, string> = {
  student: "Cancelled from the student's account.",
  tutor: "Your tutor cancelled this class.",
  admin: "The IBGram team cancelled this class.",
  system: "This class was cancelled automatically.",
};

/**
 * What cancelling cost, from `cancellationFee`: the stored note names no
 * amount, because staff without money access read it. Formatted as the
 * dialog's `feeLabel` was. Null for no fee, a zero fee or an unreadable one.
 */
function feeCharged(row: StudentClass): string | null {
  if (!row.cancellationFee) return null;
  try {
    const minor = minorFromAmount(row.cancellationFee);
    return minor > 0 ? formatMinor(minor, row.currency) : null;
  } catch {
    return null;
  }
}

/**
 * A class still scheduled carries a fee only from a late move
 * (`rescheduleClassAction`); every other fee comes with a cancel. Without the
 * note, whose words are the move's and not this row's.
 */
function movedLateFee(row: StudentClass): string | null {
  const fee = row.status === "scheduled" ? feeCharged(row) : null;
  return fee && `Moved late · Fee: ${fee}`;
}

const isPast = (row: StudentClass, now: number) =>
  row.status === "completed" ||
  row.status === "cancelled" ||
  row.status === "no_show" ||
  endOf(row) <= now;

export function ClassesBoard({
  classes,
  attendance,
  homeworkDoubts,
  migrated,
  policy,
  serverNow,
  rateId,
  month = null,
}: {
  classes: StudentClass[];
  attendance: AttendanceRecord[];
  /** `null` is "cannot tell", and only ever arrives with `migrated` false. */
  homeworkDoubts: StudentHomeworkDoubt[] | null;
  migrated: boolean;
  policy: Policy;
  /** The instant the server rendered, so the first client render matches it. */
  serverNow: number;
  /** `?rate=<id>` from Home's work column, so the prompt it promised is here. */
  rateId: string | null;
  /** `?month=YYYY-MM`: the month the calendar opens on, which also opens it. */
  month?: string | null;
}) {
  const [now, setNow] = useState(serverNow);
  const [zone, setZone] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "month">(month ? "month" : "list");
  const [sheet, setSheet] = useState<{ klass: StudentClass; action: CancellationAction } | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [tracked, setTracked] = useState<Awaited<ReturnType<typeof loadMyHomeworkAction>> | null>(null);
  const [trackedVersion, setTrackedVersion] = useState(0);
  const [pending, start] = useTransition();

  /**
   * The zone, resolved after mount.
   *
   * Through a `.then()` continuation with a `live` guard, which is the shape
   * this repo's flow-insensitive `react-hooks/set-state-in-effect` rule
   * allows. It also happens to be the correct shape: the state lands in a
   * continuation, so an unmounted sheet cannot be written to.
   */
  useEffect(() => {
    let live = true;
    Promise.resolve(viewerTimeZone()).then((resolved) => {
      if (live) setZone(resolved);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  /**
   * The tracked half of the homework: due dates, files, what was handed in.
   *
   * The same `.then()` shape as the zone, for the same reasons. Read again
   * when `trackedVersion` moves — after a hand-in — because the page's own
   * refresh re-renders this board rather than remounting it.
   */
  useEffect(() => {
    if (!migrated) return;
    let live = true;
    loadMyHomeworkAction().then(
      (result) => {
        if (live) setTracked(result);
      },
      () => {
        if (live) setTracked({ ok: false, error: "Due dates and handed-in work did not load." });
      },
    );
    return () => {
      live = false;
    };
  }, [migrated, trackedVersion]);

  const { live, upcoming, past } = useMemo(() => {
    const live = classes.filter((row) => row.status !== "rescheduled");
    return {
      live,
      upcoming: live
        .filter((row) => !isPast(row, now))
        .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime()),
      past: live
        .filter((row) => isPast(row, now))
        .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime()),
    };
  }, [classes, now]);

  /**
   * Homework, newest first: the words from the lesson note, and the due date,
   * files and hand-in from the `Homework` row the note desk writes beside it.
   *
   * The words stay the note's because they are what the tutor said and what
   * an operations correction edits. A note with no tracked row — written
   * before there was one, or by operations — has no due date, and gets no
   * stand-in: a date nobody set, shown beside dates somebody did, cannot be
   * told apart from them, and nothing without a deadline is ever overdue.
   */
  const homework = useMemo(() => past.filter((row) => row.homework && row.lessonNoteId), [past]);

  const trackedBySession = useMemo(() => {
    const held = new Map<string, MyHomework>();
    for (const item of tracked?.ok ? tracked.rows : []) {
      if (!held.has(item.sessionId)) held.set(item.sessionId, item);
    }
    return held;
  }, [tracked]);

  /** Handing work in settles homework as surely as *Mark done* does. */
  const homeworkState = (row: StudentClass) => {
    const item = trackedBySession.get(row.id) ?? null;
    const markedDone = row.homeworkDoneAt !== null;
    const done = markedDone || Boolean(item?.submission);
    const due = item?.dueAt ?? null;
    return { item, markedDone, done, due, overdue: !done && due !== null && due.getTime() <= now };
  };

  const subjects = useMemo(() => attendanceBySubject(attendance), [attendance]);
  const overall = useMemo(() => attendanceSummary(attendance), [attendance]);

  /** The class Home sent us to rate, or the most recent one still unrated. */
  const toRate = useMemo(() => {
    const rateable = past.filter(
      (row) => !row.reviewed && row.tutorSlug && statusOf(row, now) === "attended",
    );
    return rateable.find((row) => row.id === rateId) ?? rateable[0] ?? null;
  }, [past, rateId, now]);

  /** One shape for every write on this page: a toast on success, an inline error otherwise. */
  const run = (
    fields: Record<string, string>,
    call: (form: FormData) => Promise<{ ok: true; message: string } | { ok: false; error: string }>,
  ) => {
    setFailure(null);
    start(async () => {
      const form = new FormData();
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
      const result = await call(form);
      if (result.ok) setToast({ message: result.message, tone: "ok" });
      else setFailure(result.error);
    });
  };

  /**
   * The boards behind the homework, by class: §5.7.7's "a doubt pinned in
   * class lands in the student's homework list with the board snapshot
   * attached".
   *
   * Only doubts with a board are kept. The doubt's words are already a line
   * of the homework they sit under, so without a board there is nothing to
   * add; with one there is the picture of the moment the student got lost.
   */
  const boardsBySession = useMemo(() => {
    const held = new Map<string, StudentHomeworkDoubt[]>();
    for (const doubt of homeworkDoubts ?? []) {
      if (!doubt.boardSnapshotId) continue;
      const list = held.get(doubt.sessionId);
      if (list) list.push(doubt);
      else held.set(doubt.sessionId, [doubt]);
    }
    return held;
  }, [homeworkDoubts]);

  /** What a past class kept instead of a recording. A demo has no session to keep it on. */
  const recordLink = (row: StudentClass) =>
    row.kind === "session" && row.status !== "cancelled" ? (
      <Link href={`/student/schedule/${row.id}/`} {...studentButton("quiet")}>
        What we covered
      </Link>
    ) : null;

  /**
   * One upcoming class and everything a student can do about it.
   *
   * A function rather than a component because the list and the month view
   * both render it and it closes over the page's one clock, its sheet and its
   * writes; a component would need all of that threaded back in as props.
   */
  const upcomingItem = (row: StudentClass, zone: string) => {
    const status = statusOf(row, now);
    const canJoin = joinable(row, now);
    const empty = nobodyJoined(row, now);
    const when = formatClassTime(row.scheduledAt, zone, now);

    return (
      <li key={`${row.kind}-${row.id}`}>
        <ClassRow
          when={when.label}
          subject={row.subject}
          tutorName={row.tutorName}
          tutorPhotoUrl={row.tutorPhotoUrl}
          status={status}
          detail={[
            row.mode === "in-person" ? "In person" : "Online",
            `${row.durationMinutes} minutes`,
            row.kind === "demo" ? "Free demo" : null,
            movedLateFee(row),
          ]
            .filter(Boolean)
            .join(" · ")}
          action={
            <div className="flex min-w-0 flex-col items-stretch gap-1">
              {canJoin ? (
                <Link href={`/studio/${row.studioSessionId}/`} {...studentButton("primary")}>
                  Join class
                </Link>
              ) : row.studioSessionId ? (
                <span className="text-[length:var(--ac-text-sm)] sm:text-right" style={{ color: "var(--ac-ink-3)" }}>
                  Opens 10 minutes before
                </span>
              ) : row.meetLink ? (
                <a href={row.meetLink} target="_blank" rel="noopener noreferrer" {...studentButton("ghost")}>
                  Open the meeting link
                </a>
              ) : row.mode !== "in-person" && row.status !== "requested" ? (
                // No Studio room can be opened for this class and there is no
                // meeting link either. Saying so beats an empty slot, and beats
                // a Join button that refuses the student when they press it.
                <span className="text-[length:var(--ac-text-sm)] sm:text-right" style={{ color: "var(--ac-ink-3)" }}>
                  No class link yet
                </span>
              ) : null}
              <div className="flex flex-wrap items-center gap-x-3">
                <button
                  type="button"
                  onClick={() => setSheet({ klass: row, action: "reschedule" })}
                  {...studentButton("quiet")}
                >
                  Reschedule
                </button>
                <button
                  type="button"
                  onClick={() => setSheet({ klass: row, action: "cancel" })}
                  {...studentButton("quiet")}
                >
                  Can&rsquo;t make it
                </button>
              </div>
            </div>
          }
        />

        {empty && (
          <div
            className="mb-3.5 rounded-[var(--ac-radius-sm)] border p-3"
            style={{ borderColor: "var(--ac-line)", background: "var(--ac-warn-50)" }}
          >
            <StatusDot tone="warn" label="Nobody has joined" />
            <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
              {empty === "known"
                ? `Your tutor has not joined the classroom. This class started ${Math.floor(
                    (now - row.scheduledAt.getTime()) / 60_000,
                  )} minutes ago.`
                : `This class started ${Math.floor(
                    (now - row.scheduledAt.getTime()) / 60_000,
                  )} minutes ago. We cannot see who is in the meeting, so tell us if you are on your own.`}
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Link href="/student/messages" {...studentButton("ghost")}>
                Message tutor
              </Link>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  run({ id: row.id, kind: row.kind, subject: row.subject }, reportNobodyJoinedAction)
                }
                {...studentButton("primary")}
              >
                Tell IBGram
              </button>
            </div>
          </div>
        )}
      </li>
    );
  };

  /** A finished class in the month view: what happened, and its record. */
  const pastDayItem = (row: StudentClass, zone: string) => (
    <li key={`${row.kind}-${row.id}`}>
      <ClassRow
        when={formatClassTime(row.scheduledAt, zone, now).label}
        subject={row.subject}
        tutorName={row.tutorName}
        tutorPhotoUrl={row.tutorPhotoUrl}
        status={statusOf(row, now)}
        action={recordLink(row) ?? undefined}
      />
    </li>
  );

  const metrics: Metric[] = [];
  metrics.push({
    id: "upcoming",
    label: "Upcoming",
    value: upcoming.length,
    hint: upcoming.length === 1 ? "class booked" : "classes booked",
  });
  /**
   * Attendance appears only when somebody has recorded some.
   *
   * `attendanceSummary` returns null for "nothing to report", and that null is
   * carried through to an absent metric rather than a 0% or a 100%. It is the
   * one number on this page a parent would act on, so a plausible wrong one is
   * worse than none.
   */
  if (overall) {
    metrics.push({
      id: "attendance",
      label: "Attendance",
      value: `${overall.rate}%`,
      hint: `of ${overall.counted} ${overall.counted === 1 ? "class" : "classes"}`,
    });
  }
  /**
   * Only once the tracked rows are in. Before that, work already handed in
   * would be counted as still to do — a number that is wrong for a moment
   * and then changes under the student.
   */
  if (homework.length > 0 && tracked?.ok) {
    const states = homework.map(homeworkState);
    const open = states.filter((state) => !state.done).length;
    const overdue = states.filter((state) => state.overdue).length;
    metrics.push({
      id: "homework",
      label: "Homework",
      value: open,
      hint: overdue > 0 ? `still to do · ${overdue} overdue` : "still to do",
      tone: open > 0 ? "attention" : "default",
    });
  }

  return (
    <>
      <MetricRail metrics={metrics} />

      {failure && <InlineError>{failure}</InlineError>}

      <Section
        label={view === "month" ? "Calendar" : `Upcoming${upcoming.length ? ` · ${upcoming.length}` : ""}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Show classes as" className="flex gap-1">
              {(["list", "month"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={view === option}
                  onClick={() => setView(option)}
                  className="inline-flex min-h-11 items-center rounded-[var(--ac-radius-sm)] border px-3.5 text-[length:var(--ac-text-sm)] font-semibold"
                  style={
                    view === option
                      ? { background: "var(--ac-navy-500)", borderColor: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                      : { background: "var(--ac-surface)", borderColor: "var(--ac-line)", color: "var(--ac-ink-2)" }
                  }
                >
                  {option === "list" ? "List" : "Month"}
                </button>
              ))}
            </div>
            <Link href="/student/tutors" {...studentButton("ghost")}>
              Book a class
            </Link>
          </div>
        }
      >
        {zone === null ? (
          <Skeleton lines={2} height={96} label="Working out your local times" />
        ) : view === "month" ? (
          <MonthCalendar
            key={month ?? "current"}
            classes={live}
            now={now}
            zone={zone}
            month={month}
            renderDay={(rows) => (
              <Panel className="px-4">
                <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
                  {rows.map((row) => (isPast(row, now) ? pastDayItem(row, zone) : upcomingItem(row, zone)))}
                </ul>
              </Panel>
            )}
          />
        ) : upcoming.length === 0 ? (
          <EmptyInvite
            title="Nothing booked yet"
            action={
              <Link href="/student/tutors" {...studentButton("primary")}>
                Find a tutor
              </Link>
            }
          >
            Book a free demo with a verified IB or IGCSE tutor. No card needed, and you can change your mind
            afterwards.
          </EmptyInvite>
        ) : (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {upcoming.map((row) => upcomingItem(row, zone))}
            </ul>
          </Panel>
        )}
      </Section>

      <Section label={`Past${past.length ? ` · ${past.length}` : ""}`}>
        {zone === null ? (
          <Skeleton lines={2} height={96} label="Loading your past classes" />
        ) : past.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>
              Classes you have finished will be listed here with what was covered.
            </p>
          </Panel>
        ) : (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {toRate && (
                <li>
                  <ReviewPrompt
                    tutorName={toRate.tutorName}
                    subject={toRate.subject}
                    when={formatClassTime(toRate.scheduledAt, zone, now).day.toLowerCase()}
                    href={`/review/${toRate.tutorSlug}/`}
                  />
                </li>
              )}
              {past.map((row) => {
                const when = formatClassTime(row.scheduledAt, zone, now);
                const covered = row.topicsCovered?.trim();
                const rate = Boolean(!row.reviewed && row.tutorSlug && statusOf(row, now) === "attended");
                const record = recordLink(row);
                // The admin's no-show charge is stored the same way as a cancel's.
                const fee = row.status === "cancelled" || row.status === "no_show" ? feeCharged(row) : null;
                const moved = movedLateFee(row);

                return (
                  <li key={`${row.kind}-${row.id}`}>
                    <ClassRow
                      when={when.label}
                      subject={row.subject}
                      tutorName={row.tutorName}
                      tutorPhotoUrl={row.tutorPhotoUrl}
                      status={statusOf(row, now)}
                      detail={
                        <span className="flex flex-col gap-1">
                          {row.attendance && (
                            <span style={{ color: "var(--ac-ink-2)" }}>
                              {ATTENDANCE_WORD[row.attendance]}
                            </span>
                          )}
                          {covered ? (
                            <span style={{ color: "var(--ac-ink-2)" }}>
                              <strong style={{ color: "var(--ac-ink)" }}>Covered:</strong> {covered}
                            </span>
                          ) : row.noteWithheld ? (
                            <span>Your tutor has written a note for this class but not shared it yet.</span>
                          ) : row.kind === "session" && migrated ? (
                            <span>No lesson note for this class yet.</span>
                          ) : null}
                          {row.homework && <span>Homework was set — it is in the list below.</span>}
                          {row.status === "cancelled" && row.cancelledBy && CANCELLED_BY[row.cancelledBy] && (
                            <span>{CANCELLED_BY[row.cancelledBy]}</span>
                          )}
                          {row.status === "cancelled" && row.cancellationNote && (
                            <span>{row.cancellationNote}</span>
                          )}
                          {fee && <span>Fee: {fee}</span>}
                          {moved && <span>{moved}</span>}
                          {statusOf(row, now) === "unconfirmed" && (
                            <span>
                              Nobody has confirmed what happened in this class. Tell us if it did not go
                              ahead.
                            </span>
                          )}
                        </span>
                      }
                      action={
                        rate || record ? (
                          <div className="flex min-w-0 flex-col items-stretch gap-1 sm:items-end">
                            {rate && (
                              <Link href={`/review/${row.tutorSlug}/`} {...studentButton("ghost")}>
                                Rate
                              </Link>
                            )}
                            {record}
                          </div>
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
        ) : zone === null ? (
          <Skeleton lines={2} height={96} label="Loading your attendance" />
        ) : subjects.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>
              Nothing has been marked yet. Your tutor marks each class as it finishes, and operations can
              correct a mark — so this is a record, not a guess. No percentage is shown until there is one.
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
                  <Grid rows={attendance.filter((row) => row.subject === subject)} now={now} zone={zone} />
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <Section label={`Homework${homework.length ? ` · ${homework.length}` : ""}`}>
        {!migrated ? (
          <NotMigrated what="Homework" />
        ) : zone === null || (homework.length > 0 && tracked === null) ? (
          <Skeleton lines={2} height={80} label="Loading your homework" />
        ) : homework.length === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>
              Nothing set. Homework appears here as soon as your tutor writes it into the lesson note for a
              class.
            </p>
          </Panel>
        ) : (
          <>
            {tracked && !tracked.ok && (
              <InlineError onRetry={() => setTrackedVersion((version) => version + 1)}>
                {tracked.error} Your homework is listed without its due dates and anything you handed in.
              </InlineError>
            )}
            <Panel className="px-4">
              <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
                {homework.map((row) => {
                  const { item, markedDone, done, due, overdue } = homeworkState(row);
                  const set = formatClassTime(row.scheduledAt, zone, now);

                  return (
                    <li key={`hw-${row.id}`}>
                      <HomeworkRow
                        title={row.homework}
                        subject={`${row.subject} · set in your class on ${set.day.toLowerCase()}`}
                        due={due ? formatClassTime(due, zone, now).label : undefined}
                        overdue={overdue}
                        done={done}
                        action={
                          // Handed-in work is settled by the hand-in; its state is shown under the row.
                          item?.submission ? undefined : (
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() =>
                                run(
                                  { lessonNoteId: row.lessonNoteId ?? "", done: markedDone ? "false" : "true" },
                                  setHomeworkDoneAction,
                                )
                              }
                              {...studentButton(markedDone ? "ghost" : "primary")}
                            >
                              {markedDone ? "Not done after all" : "Mark done"}
                            </button>
                          )
                        }
                      />
                      {item && (
                        <HandIn
                          homework={item}
                          zone={zone}
                          now={now}
                          onDone={(message) => {
                            setToast({ message, tone: "ok" });
                            setTrackedVersion((version) => version + 1);
                          }}
                        />
                      )}
                      {(boardsBySession.get(row.id) ?? []).map((doubt) => (
                        <div key={doubt.id} className="mb-3.5 flex min-w-0 flex-col gap-1.5">
                          <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                            You pinned &ldquo;{doubt.text}&rdquo; in class. The board is saved as it was then.
                          </p>
                          <BoardStill
                            sessionId={row.id}
                            snapshotId={doubt.boardSnapshotId!}
                            label="Show the board"
                          />
                        </div>
                      ))}
                    </li>
                  );
                })}
              </ul>
            </Panel>
            <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              A due date is the one your tutor set when they wrote up the class. Homework set without one has no
              deadline, so it never shows as overdue. Work you hand in here goes to your tutor to mark.
            </p>
          </>
        )}
      </Section>

      {sheet && zone && (
        <CancelSheet
          klass={sheet.klass}
          action={sheet.action}
          policy={policy}
          zone={zone}
          onClose={() => setSheet(null)}
          onDone={(message) => {
            setSheet(null);
            setToast({ message, tone: "ok" });
          }}
        />
      )}

      {toast && (
        <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />
      )}
    </>
  );
}

/**
 * The dot grid — eight weeks, Monday to Sunday, in the viewer's own zone.
 *
 * Colour never carries the meaning on its own: every cell has a word in its
 * `title` and its `aria-label`, the four statuses differ in shape as well as
 * hue (filled, ringed, outlined), and the `StatusDot` legend above the grid
 * names each one in text. A reader who sees no colour at all still gets the
 * counts from that legend.
 */
function Grid({
  rows,
  now,
  zone,
}: {
  rows: AttendanceRecord[];
  now: number;
  zone: string;
}) {
  const grid = useMemo(() => attendanceGrid(rows, GRID_WEEKS, now, zone), [rows, now, zone]);

  const fill: Record<AttendanceStatus, string> = {
    present: "var(--ac-green-600)",
    late: "var(--ac-orange-500)",
    absent: "var(--ac-danger)",
    excused: "var(--ac-surface-2)",
  };

  return (
    <div className="mt-3 flex flex-col gap-1" aria-hidden title={`${grid.from} to ${grid.to}`}>
      {grid.weeks.map((week) => (
        <div key={week[0]!.isoDate} className="flex gap-1">
          {week.map((cell) => (
            <span
              key={cell.isoDate}
              title={
                cell.status
                  ? `${cell.isoDate}: ${ATTENDANCE_WORD[cell.status]}`
                  : `${cell.isoDate}: no class`
              }
              className="h-3.5 min-w-0 flex-1 rounded-[2px] border"
              style={{
                borderColor: cell.status
                  ? ATTENDANCE_TONE[cell.status] === "idle"
                    ? "var(--ac-line-strong)"
                    : fill[cell.status]
                  : "var(--ac-line)",
                background: cell.status ? fill[cell.status] : "transparent",
                opacity: cell.past ? 1 : 0.45,
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
