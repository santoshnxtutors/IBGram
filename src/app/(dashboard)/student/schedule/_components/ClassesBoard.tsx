"use client";

import { useEffect, useId, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, MoreHorizontal } from "lucide-react";

import { BoardStill } from "@/app/(dashboard)/studio/[sessionId]/BoardStill";
import {
  ClassRow,
  EmptyInvite,
  HomeworkRow,
  InlineError,
  JumpBar,
  NotMigrated,
  Panel,
  ReviewPrompt,
  Section,
  Skeleton,
  StatusDot,
  Toast,
  TrackMeter,
  studentButton,
  type JumpLink,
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
import {
  addLocalDays,
  formatClassTime,
  localParts,
  startOfLocalWeek,
  viewerTimeZone,
} from "@/lib/student/timezone";
import type { MyHomework } from "@/lib/tutor/homework";

import { reportNobodyJoinedAction, setHomeworkDoneAction } from "../actions";
import { CancelSheet } from "./CancelSheet";
import { HandIn } from "./HandIn";
import { loadMyHomeworkAction } from "./homework-actions";
import { longDate } from "./month";
import { MonthCalendar } from "./MonthCalendar";
import { endOf, joinable, nobodyJoined, NOBODY_JOINED_AFTER_MS, statusOf } from "./row-state";
import { dayInline, When, whenLabel } from "./when";

/**
 * Classes — everything that needs a clock or a timezone (studentplan.md §S2),
 * laid out as docs/designstudent.md §7 orders it: a jump bar, then Upcoming,
 * Homework, Past and Attendance. The page adds "Where you are" and Resources
 * after these, and passes their ids in so the jump bar can reach them.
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

/** Eight weeks of the attendance grid: a term's worth. */
const GRID_WEEKS = 8;

/** Past classes listed before "Show all". */
const PAST_SHOWN = 5;

type Policy = { freeHours: number; lateFeePercent: number; consumesSession: boolean };

const ATTENDANCE_WORD: Record<AttendanceStatus, string> = {
  present: "Attended",
  late: "Attended, arrived late",
  absent: "Marked absent",
  excused: "Excused — not counted towards your attendance",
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
  pageLinks = [],
  arrival = null,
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
  /** The sections the page draws after this board, so the jump bar reaches them too. */
  pageLinks?: JumpLink[];
  /** `?class=<id>&do=reschedule|cancel`: Home's Reschedule and "Can't make it" (decision W3). */
  arrival?: { classId: string; action: CancellationAction | null } | null;
}) {
  const router = useRouter();
  const [now, setNow] = useState(serverNow);
  const [zone, setZone] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "month">(month ? "month" : "list");

  /**
   * Home's Reschedule and "Can't make it" open that class's sheet here, once,
   * when the class is still upcoming: the only rows that offer either. Any
   * other arrival brings the row into view instead, if it is on the page.
   * Decided at mount, against the instant the rows were read.
   */
  const [arrived] = useState(() => {
    if (!arrival) return null;
    const row = arrival.action
      ? classes.find((one) => one.id === arrival.classId && one.status !== "rescheduled" && !isPast(one, serverNow))
      : undefined;
    return { classId: arrival.classId, sheet: row && arrival.action ? { klass: row, action: arrival.action } : null };
  });
  const [sheet, setSheet] = useState<{ klass: StudentClass; action: CancellationAction } | null>(
    arrived?.sheet ?? null,
  );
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
   * Who had joined is read with the rows, and "nobody has joined" is decided
   * five minutes in. A Studio class's row read before then was not asked who
   * is in the room, so it says nothing until the class gets there and the row
   * is read again. A row with the prompt up is read again on each tick too,
   * which is how the prompt goes once the tutor is in.
   */
  const studio = (row: StudentClass) => row.kind === "session" && row.studioSessionId !== null;
  const fiveIn = (row: StudentClass) => row.scheduledAt.getTime() + NOBODY_JOINED_AFTER_MS;
  const readEarly = (row: StudentClass) => studio(row) && serverNow < fiveIn(row);
  const reread =
    // Not on the render the rows arrived with: they are as fresh as they get.
    now !== serverNow &&
    classes.some((row) =>
      readEarly(row)
        ? row.status === "scheduled" && now >= fiveIn(row) && now < endOf(row)
        : studio(row) && nobodyJoined(row, now) !== null,
    );
  useEffect(() => {
    // A hidden tab does not ask; the first tick after it is looked at does.
    if (reread && document.visibilityState === "visible") router.refresh();
  }, [reread, now, router]);

  /**
   * The arrival, finished once the zone is known (the rows and the sheet are
   * drawn from then on): scroll to the row when no sheet opened, then drop the
   * two params without a navigation, so a refresh does not open it again.
   */
  useEffect(() => {
    if (zone === null || !arrived) return;
    if (!arrived.sheet) {
      const row = document.getElementById(`class-${arrived.classId}`);
      // Older past classes sit folded under "Show all"; unfold them first.
      const folded = row?.closest("details");
      if (folded) folded.open = true;
      row?.scrollIntoView?.({ block: "center" });
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("class");
    url.searchParams.delete("do");
    window.history.replaceState(null, "", url);
  }, [zone, arrived]);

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
        if (live) {
          setTracked({
            ok: false,
            error: "Couldn’t load your due dates and handed-in work. Check your connection and try again.",
          });
        }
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
        <ArrowRight aria-hidden className="size-4" />
      </Link>
    ) : null;

  /**
   * The class a student can walk into right now gets the page's one orange
   * button. A second class open at the same moment (rare: an overlap) gets a
   * navy one, so the screen never has two things shouting "now".
   */
  const joinNow = upcoming.find((row) => joinable(row, now)) ?? null;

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
    const empty = readEarly(row) ? null : nobodyJoined(row, now);
    const minutesIn = Math.floor((now - row.scheduledAt.getTime()) / 60_000);
    const time = formatClassTime(row.scheduledAt, zone, now);

    return (
      <li key={`${row.kind}-${row.id}`} id={`class-${row.id}`}>
        <ClassRow
          when={<When at={row.scheduledAt} zone={zone} now={now} />}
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
            // A phone shows the one action and a "⋯" for the rest; a wider screen shows them all.
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 sm:flex-col sm:items-end">
              {canJoin ? (
                <Link
                  href={`/studio/${row.studioSessionId}/`}
                  {...studentButton(row === joinNow ? "go" : "primary")}
                >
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
              <RowMenu
                label={`Reschedule or cancel ${row.subject}, ${dayInline(time.day)} at ${time.time}`}
                items={[
                  { label: "Reschedule", onSelect: () => setSheet({ klass: row, action: "reschedule" }) },
                  { label: "Can’t make it", onSelect: () => setSheet({ klass: row, action: "cancel" }) },
                ]}
              />
            </div>
          }
        />

        {empty && (
          <div className="mb-4 ml-3 rounded-[var(--ac-radius-sm)] p-3.5" style={{ background: "var(--ac-warn-50)" }}>
            <StatusDot tone="warn" label="Nobody has joined" />
            <p className="ac-num mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
              {empty === "known"
                ? `Your tutor has not joined the classroom. This class started ${minutesIn} minutes ago.`
                : `This class started ${minutesIn} minutes ago. We cannot see who is in the meeting, so tell us if you are on your own.`}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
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

  /** One finished class: what happened, what it cost if anything, and its record. */
  const pastItem = (row: StudentClass, zone: string) => {
    const status = statusOf(row, now);
    const covered = row.topicsCovered?.trim();
    const rate = Boolean(!row.reviewed && row.tutorSlug && status === "attended");
    const record = recordLink(row);
    // The admin's no-show charge is stored the same way as a cancel's.
    const fee = row.status === "cancelled" || row.status === "no_show" ? feeCharged(row) : null;
    const moved = movedLateFee(row);

    return (
      <li key={`${row.kind}-${row.id}`} id={`class-${row.id}`}>
        <ClassRow
          when={<When at={row.scheduledAt} zone={zone} now={now} />}
          subject={row.subject}
          tutorName={row.tutorName}
          tutorPhotoUrl={row.tutorPhotoUrl}
          status={status}
          detail={
            <span className="flex flex-col gap-1">
              {/* "Attended" is already the row's status word; the others add something. */}
              {row.attendance && row.attendance !== "present" && (
                <span style={{ color: "var(--ac-ink-2)" }}>{ATTENDANCE_WORD[row.attendance]}</span>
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
              {row.homework && <span>Homework was set — it&rsquo;s in your Homework list.</span>}
              {row.status === "cancelled" && row.cancelledBy && CANCELLED_BY[row.cancelledBy] && (
                <span>{CANCELLED_BY[row.cancelledBy]}</span>
              )}
              {row.status === "cancelled" && row.cancellationNote && <span>{row.cancellationNote}</span>}
              {fee && <span>Fee: {fee}</span>}
              {moved && <span>{moved}</span>}
              {status === "unconfirmed" && (
                <span>Nobody has confirmed what happened in this class. Tell us if it did not go ahead.</span>
              )}
            </span>
          }
          action={
            rate || record ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 sm:flex-col sm:items-end">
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
  };

  /**
   * Homework with its state, grouped the way a week is planned (Google
   * Classroom's model, §7): what is late, what is due this week, what can
   * wait, what has no date, what is done. Pure presentation over rows already
   * loaded; dated groups run soonest first.
   *
   * "This week" is the viewer's calendar week, Monday to Sunday in their own
   * zone — the week the attendance grid and the month view use — so the word
   * is true on a Saturday as well as on a Monday.
   */
  const states = homework.map((row) => ({ row, ...homeworkState(row) }));
  const byDue = (a: (typeof states)[number], b: (typeof states)[number]) =>
    (a.due?.getTime() ?? 0) - (b.due?.getTime() ?? 0);
  const sunday = zone === null ? null : addLocalDays(startOfLocalWeek(now, zone), 6);
  const thisWeek = (due: Date) => zone !== null && sunday !== null && localParts(due, zone).isoDate <= sunday;
  const open = states.filter((s) => !s.done && !s.overdue);
  const groups = [
    { key: "overdue", label: "Overdue", items: states.filter((s) => s.overdue).sort(byDue) },
    { key: "week", label: "This week", items: open.filter((s) => s.due && thisWeek(s.due)).sort(byDue) },
    { key: "later", label: "Later", items: open.filter((s) => s.due && !thisWeek(s.due)).sort(byDue) },
    { key: "undated", label: "No due date", items: open.filter((s) => !s.due) },
    { key: "done", label: "Done", items: states.filter((s) => s.done) },
  ].filter((group) => group.items.length > 0);

  /**
   * Counted only once the tracked rows are in. Before that, work already
   * handed in would be counted as still to do — a number that is wrong for a
   * moment and then changes under the student.
   */
  const openHomework = tracked?.ok ? states.filter((s) => !s.done).length : undefined;
  const overdueHomework = tracked?.ok ? states.filter((s) => s.overdue).length : 0;

  const homeworkItem = ({ row, item, markedDone, done, due, overdue }: (typeof states)[number], zone: string) => {
    const boards = boardsBySession.get(row.id) ?? [];
    return (
      <li key={`hw-${row.id}`}>
        <HomeworkRow
          title={row.homework}
          subject={`${row.subject} · set ${dayInline(formatClassTime(row.scheduledAt, zone, now).day)}`}
          due={due ? whenLabel(due, zone, now) : undefined}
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
                {...studentButton(markedDone ? "quiet" : "ghost")}
              >
                {markedDone ? "Not done after all" : "Mark done"}
              </button>
            )
          }
        >
          {(item || boards.length > 0) && (
            // Inside the row, under its spine. The boards are siblings of the
            // hand-in form, never inside it (see HandIn).
            <div className="flex min-w-0 flex-col gap-3">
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
              {boards.map((doubt) => (
                <div key={doubt.id} className="flex min-w-0 flex-col gap-1.5">
                  <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                    You pinned &ldquo;{doubt.text}&rdquo; in class. The board is saved as it was then.
                  </p>
                  <BoardStill sessionId={row.id} snapshotId={doubt.boardSnapshotId!} label="Show the board" />
                </div>
              ))}
            </div>
          )}
        </HomeworkRow>
      </li>
    );
  };

  const links: JumpLink[] = [
    { id: "upcoming", label: view === "month" ? "Calendar" : "Upcoming" },
    { id: "homework", label: "Homework", count: openHomework, attention: overdueHomework > 0 },
    { id: "past", label: "Past" },
    { id: "attendance", label: "Attendance" },
    ...pageLinks,
  ];

  const list = "divide-y divide-[var(--ac-line)]";

  return (
    <>
      <JumpBar links={links} />

      {failure && <InlineError>{failure}</InlineError>}

      <Section
        id="upcoming"
        label={view === "month" ? "Calendar" : "Upcoming"}
        count={view === "list" ? upcoming.length : undefined}
        action={
          <div
            role="group"
            aria-label="Show classes as"
            className="inline-flex rounded-[var(--ac-radius-sm)] p-1"
            style={{ background: "var(--ac-surface-2)" }}
          >
            {(["list", "month"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={view === option}
                onClick={() => setView(option)}
                className="inline-flex min-h-11 min-w-[4.5rem] items-center justify-center rounded-[10px] px-4 text-[length:var(--ac-text-sm)] font-semibold transition-colors"
                style={
                  view === option
                    ? { background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                    : { color: "var(--ac-ink-2)" }
                }
              >
                {option === "list" ? "List" : "Month"}
              </button>
            ))}
          </div>
        }
      >
        {zone === null ? (
          <Skeleton lines={2} height={104} label="Working out your local times" />
        ) : view === "month" ? (
          <MonthCalendar
            key={month ?? "current"}
            classes={live}
            now={now}
            zone={zone}
            month={month}
            renderDay={(rows) => (
              <Panel className="px-4 sm:px-5">
                <ul className={list}>
                  {rows.map((row) => (isPast(row, now) ? pastItem(row, zone) : upcomingItem(row, zone)))}
                </ul>
              </Panel>
            )}
          />
        ) : upcoming.length === 0 ? (
          <EmptyInvite
            title="No class booked yet"
            action={
              <Link href="/student/tutors" {...studentButton("ghost")}>
                Find a tutor
              </Link>
            }
          >
            Book a free demo with a verified IB or IGCSE tutor. No card needed, and you can change your mind
            afterwards.
          </EmptyInvite>
        ) : (
          <Panel className="px-4 sm:px-5">
            <ul className={list}>{upcoming.map((row) => upcomingItem(row, zone))}</ul>
          </Panel>
        )}
      </Section>

      <Section id="homework" label="Homework" count={openHomework}>
        {!migrated ? (
          <NotMigrated what="Homework" />
        ) : zone === null || (homework.length > 0 && tracked === null) ? (
          <Skeleton lines={2} height={80} label="Loading your homework" />
        ) : homework.length === 0 ? (
          <EmptyInvite
            title="No homework right now"
            action={
              <a href="#upcoming" {...studentButton("ghost")}>
                Open timetable
              </a>
            }
          >
            When a tutor sets some after class, it lands here with a due date.
          </EmptyInvite>
        ) : (
          <div className="flex min-w-0 flex-col gap-5">
            {tracked && !tracked.ok && (
              <InlineError onRetry={() => setTrackedVersion((version) => version + 1)}>
                {tracked.error} Your homework is listed without its due dates and anything you handed in.
              </InlineError>
            )}
            {groups.map((group) => (
              <div key={group.key} className="min-w-0">
                <h3 className="mb-2 flex items-center gap-2 font-semibold" style={{ color: "var(--ac-ink)" }}>
                  {group.label}
                  <span className="ac-num text-[length:var(--ac-text-sm)] font-medium" style={{ color: "var(--ac-ink-3)" }}>
                    {group.items.length}
                  </span>
                </h3>
                <Panel className="px-4 sm:px-5">
                  <ul className={list}>{group.items.map((state) => homeworkItem(state, zone))}</ul>
                </Panel>
              </div>
            ))}
            <p className="max-w-[70ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              A due date is the one your tutor set when they wrote up the class. Homework set without one has no
              deadline, so it never shows as overdue. Work you hand in here goes to your tutor to mark.
            </p>
          </div>
        )}
      </Section>

      <Section id="past" label="Past" count={past.length}>
        {zone === null ? (
          <Skeleton lines={2} height={96} label="Loading your past classes" />
        ) : past.length === 0 ? (
          <EmptyInvite title="No finished classes yet">
            Your finished classes will appear here, with what you covered.
          </EmptyInvite>
        ) : (
          <Panel className="px-4 sm:px-5">
            <ul className={list}>
              {toRate && (
                <li>
                  <ReviewPrompt
                    tutorName={toRate.tutorName}
                    subject={toRate.subject}
                    when={dayInline(formatClassTime(toRate.scheduledAt, zone, now).day)}
                    href={`/review/${toRate.tutorSlug}/`}
                  />
                </li>
              )}
              {past.slice(0, PAST_SHOWN).map((row) => pastItem(row, zone))}
            </ul>
            {past.length > PAST_SHOWN && (
              // Native disclosure: every row is already on the page, this only folds the older ones away.
              <details className="group border-t border-[var(--ac-line)]">
                <summary
                  className="ac-num flex min-h-12 cursor-pointer items-center font-semibold underline decoration-[1.5px] underline-offset-4"
                  style={{ color: "var(--ac-navy-500)" }}
                >
                  <span className="group-open:hidden">Show all {past.length}</span>
                  <span className="hidden group-open:inline">Show fewer</span>
                </summary>
                <ul className={`${list} border-t border-[var(--ac-line)]`}>
                  {past.slice(PAST_SHOWN).map((row) => pastItem(row, zone))}
                </ul>
              </details>
            )}
          </Panel>
        )}
      </Section>

      <Section
        id="attendance"
        label="Attendance"
        action={
          // The overall figure earns its place only when there is more than one subject to sum.
          overall && subjects.length > 1 ? (
            <p className="ac-num text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              <span className="st-display text-[1.125rem] font-bold" style={{ color: "var(--ac-navy-900)" }}>
                {overall.rate}%
              </span>{" "}
              overall, of {overall.counted} {overall.counted === 1 ? "class" : "classes"}
            </p>
          ) : undefined
        }
      >
        {!migrated ? (
          <NotMigrated what="Attendance" />
        ) : zone === null ? (
          <Skeleton lines={2} height={96} label="Loading your attendance" />
        ) : subjects.length === 0 ? (
          <EmptyInvite title="Nothing has been marked yet">
            Your tutor marks each class when it ends. No percentage is shown until there is a record to count.
          </EmptyInvite>
        ) : (
          <Panel className="px-4 sm:px-5">
            <ul className={list}>
              {subjects.map(({ subject, summary }) => (
                <li key={subject} className="flex flex-col gap-4 py-4 sm:flex-row sm:items-end sm:gap-8">
                  <div className="min-w-0 flex-1">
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
                    <div className="ac-num mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--ac-text-sm)]">
                      <StatusDot tone="ok" label={`${summary.present} attended`} />
                      {summary.late > 0 && <StatusDot tone="warn" label={`${summary.late} late`} />}
                      {summary.absent > 0 && <StatusDot tone="danger" label={`${summary.absent} absent`} />}
                      {summary.excused > 0 && <StatusDot tone="idle" label={`${summary.excused} excused`} />}
                    </div>
                  </div>
                  <Grid rows={attendance.filter((row) => row.subject === subject)} now={now} zone={zone} />
                </li>
              ))}
            </ul>
          </Panel>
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

      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
    </>
  );
}

/**
 * Reschedule and "Can't make it" for one upcoming class: beside its action on
 * a wider screen, behind a "⋯" on a phone, so each row there shows one action
 * (§7). One set of buttons either way; the breakpoint decides where they show.
 */
function RowMenu({ label, items }: { label: string; items: Array<{ label: string; onSelect: () => void }> }) {
  const [open, setOpen] = useState(false);
  const id = useId();

  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={label}
        onClick={() => setOpen((was) => !was)}
        {...studentButton("ghost", "w-11 px-0 sm:hidden")}
      >
        <MoreHorizontal aria-hidden className="size-5" />
      </button>
      <div
        id={id}
        className={`${open ? "flex" : "hidden"} basis-full flex-wrap items-center gap-x-4 sm:flex sm:basis-auto`}
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            onClick={() => {
              setOpen(false);
              item.onSelect();
            }}
            {...studentButton("quiet")}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}

/** A day's mark as a cell: the same fills as the legend's dots, so the two read together. */
const CELL: Record<AttendanceStatus, { fill: string; edge: string }> = {
  present: { fill: "var(--st-done)", edge: "var(--st-done)" },
  late: { fill: "var(--st-go)", edge: "var(--st-go)" },
  absent: { fill: "var(--ac-danger)", edge: "var(--ac-danger)" },
  excused: { fill: "var(--ac-surface-2)", edge: "var(--ac-line-strong)" },
};

/**
 * The cell grid — eight weeks, one column a week (oldest on the left), Monday
 * at the top, in the viewer's own zone. 14px cells, 2px apart (§7).
 *
 * Colour never carries the meaning on its own: every marked cell says its day
 * and its word — present, late, absent, excused — in its `title` and in
 * screen-reader text, the statuses differ in shape as well as hue (filled,
 * outlined), and the `StatusDot` legend beside the grid counts each one in
 * words. Days with no class are only spacing, so they are hidden from screen
 * readers rather than read out fifty times.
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

  return (
    <div className="shrink-0">
      <p className="mb-1.5 text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-ink-3)" }}>
        Last {GRID_WEEKS} weeks
      </p>
      <div className="flex gap-0.5">
        {grid.weeks.map((week) => (
          <div key={week[0]!.isoDate} className="flex flex-col gap-0.5">
            {week.map((cell) => {
              const said = `${longDate(cell.isoDate)}: ${cell.status ?? "no class"}`;
              return (
                <span
                  key={cell.isoDate}
                  title={said}
                  aria-hidden={cell.status ? undefined : true}
                  className="block size-3.5 rounded-[4px] border"
                  style={{
                    borderColor: cell.status ? CELL[cell.status].edge : "var(--ac-line)",
                    background: cell.status ? CELL[cell.status].fill : "transparent",
                    opacity: cell.past ? 1 : 0.45,
                  }}
                >
                  {cell.status && <span className="sr-only">{said}</span>}
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
