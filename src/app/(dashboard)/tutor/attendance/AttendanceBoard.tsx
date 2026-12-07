"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarCheck, Undo2, UserX } from "lucide-react";

import { EmptyInvite, Panel, Section, Spine, StatusDot, tutorButton } from "@/components/tutor";
import { ATTENDANCE_LABELS, type AttendanceStatus } from "@/lib/sessions/attendance";
import { cn } from "@/lib/utils";

import { markAttendanceAction, markGroupAttendanceAction } from "../_lib/t3-actions";
import { describeBulkPlan, planBulkAttendance } from "../_lib/t3-rules";
import type { AttendanceQueue, TimetableClass } from "../_lib/t3-data";

/**
 * The register, designed for one thumb.
 *
 * ## Why the marks are buttons and not a select
 *
 * A `<select>` on a phone is three gestures — tap, scroll the wheel, tap done
 * — and it hides the options until the first one. Four buttons are one tap,
 * and the one the tutor wants is almost always the first. A tutor teaching 25
 * hours a week marks something like 25 registers a week; two saved seconds
 * each is most of an hour a year.
 *
 * ## Why two columns at 360px and not four
 *
 * Four across a 360px screen gives each button 78px of width and about 56px of
 * thumb. Two across gives 165px. The register is marked standing up at the end
 * of a class, usually one-handed, so the target wins over the row height.
 *
 * ## Why a double tap is harmless
 *
 * `markAttendanceAction` applies a DELTA, not the mark — the rule lives in
 * `attendanceChange` and is tested there. So a tutor who taps again because
 * the first tap looked slow does not consume a second session from the
 * family's package or get paid twice. The button is disabled while in flight
 * as a courtesy, not as the safety mechanism.
 */

const MARKS: Array<{ status: AttendanceStatus; tone: string; fill: string }> = [
  { status: "present", tone: "var(--ac-ok)", fill: "var(--ac-ok-50)" },
  { status: "late", tone: "var(--ac-warn)", fill: "var(--ac-warn-50)" },
  { status: "absent", tone: "var(--ac-danger)", fill: "var(--ac-danger-50)" },
  { status: "excused", tone: "var(--ac-ink-2)", fill: "var(--ac-surface-2)" },
];

const DOT_TONE: Record<AttendanceStatus, "ok" | "warn" | "danger" | "idle"> = {
  present: "ok",
  late: "warn",
  absent: "danger",
  excused: "idle",
};

function Outcome({ message, bad }: { message: string; bad: boolean }) {
  return (
    <p
      role="status"
      className="mt-2 text-[length:var(--ac-text-sm)]"
      style={{ color: bad ? "var(--ac-danger)" : "var(--ac-ok)" }}
    >
      {message}
    </p>
  );
}

/** The four marks, as four targets. */
function MarkButtons({
  busyWith,
  disabled,
  onMark,
  idPrefix,
}: {
  busyWith: AttendanceStatus | null;
  disabled: boolean;
  onMark: (status: AttendanceStatus) => void;
  idPrefix: string;
}) {
  return (
    <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
      {MARKS.map((mark) => {
        const busy = busyWith === mark.status;
        return (
          <button
            key={mark.status}
            id={`${idPrefix}-${mark.status}`}
            type="button"
            disabled={disabled}
            onClick={() => onMark(mark.status)}
            aria-busy={busy}
            className={cn(
              "inline-flex min-h-11 items-center justify-center rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)] font-semibold transition-colors",
              disabled && !busy && "opacity-50",
            )}
            style={{ borderColor: mark.tone, background: busy ? mark.tone : mark.fill, color: busy ? "var(--ac-ink-on-fill)" : mark.tone }}
          >
            {busy ? "Saving…" : ATTENDANCE_LABELS[mark.status]}
          </button>
        );
      })}
    </div>
  );
}

function ClassRow({ klass, onDone }: { klass: TimetableClass; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [busyWith, setBusyWith] = useState<AttendanceStatus | null>(null);
  const [outcome, setOutcome] = useState<{ message: string; bad: boolean } | null>(null);

  function submit(studentStatus: AttendanceStatus, tutorStatus: AttendanceStatus = "present") {
    setBusyWith(studentStatus);
    setOutcome(null);
    start(async () => {
      const form = new FormData();
      form.set("sessionId", klass.id);
      form.set("studentStatus", studentStatus);
      form.set("tutorStatus", tutorStatus);
      form.set("note", "");
      const result = await markAttendanceAction(form);
      setBusyWith(null);
      setOutcome(result.ok ? { message: result.message, bad: false } : { message: result.error, bad: true });
      if (result.ok) onDone();
    });
  }

  return (
    <div className="px-3 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
          {klass.studentName}
        </span>
        <span className="ac-num shrink-0 tabular-nums text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {klass.clock}
        </span>
      </div>

      <MarkButtons busyWith={busyWith} disabled={pending} onMark={(status) => submit(status)} idPrefix={`mark-${klass.id}`} />

      <button
        type="button"
        disabled={pending}
        onClick={() => submit("excused", "absent")}
        className="mt-2 inline-flex min-h-9 items-center gap-1.5 text-[length:var(--ac-text-xs)] font-semibold underline underline-offset-2"
        style={{ color: "var(--ac-ink-3)" }}
      >
        <UserX className="size-3.5" aria-hidden /> I could not attend this class
      </button>

      {outcome && <Outcome message={outcome.message} bad={outcome.bad} />}
    </div>
  );
}

/** A group of classes at the same time: one control for all of them. */
function GroupBlock({
  group,
  onDone,
}: {
  group: AttendanceQueue["due"][number];
  onDone: () => void;
}) {
  const [pending, start] = useTransition();
  const [busyWith, setBusyWith] = useState<AttendanceStatus | null>(null);
  const [outcome, setOutcome] = useState<{ message: string; bad: boolean } | null>(null);

  const isGroup = group.classes.length > 1;

  const targets = group.classes.map((klass) => ({
    id: klass.id,
    studentName: klass.studentName,
    status: klass.status,
    currentStudentMark: klass.studentMark,
  }));

  function markAll(status: AttendanceStatus) {
    setBusyWith(status);
    setOutcome(null);
    start(async () => {
      const form = new FormData();
      for (const klass of group.classes) form.append("sessionIds", klass.id);
      form.set("studentStatus", status);
      const result = await markGroupAttendanceAction(form);
      setBusyWith(null);
      setOutcome(result.ok ? { message: result.message, bad: false } : { message: result.error, bad: true });
      if (result.ok) onDone();
    });
  }

  return (
    <Panel className="mb-4">
      <header
        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b px-3 py-2.5"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
      >
        <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
          {group.subject}
        </span>
        <span className="ac-num shrink-0 tabular-nums text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
          {group.date} · {group.clock}
          {isGroup ? ` · ${group.classes.length} students` : ""}
        </span>
      </header>

      {isGroup && (
        <div className="border-b px-3 py-3" style={{ borderColor: "var(--ac-line)" }}>
          <p className="ac-section">Whole group</p>
          <MarkButtons
            busyWith={busyWith}
            disabled={pending}
            onMark={markAll}
            idPrefix={`group-${group.key.replace(/\W+/g, "-")}`}
          />
          <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            Present: {describeBulkPlan(planBulkAttendance(targets, "present"), "present").toLowerCase()} Anyone
            different, mark them below afterwards — the later mark wins and nothing is counted twice.
          </p>
          {outcome && <Outcome message={outcome.message} bad={outcome.bad} />}
        </div>
      )}

      <ul>
        {group.classes.map((klass, index) => (
          <li key={klass.id} className={index > 0 ? "border-t" : undefined} style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}>
            <Spine state="attention">
              <ClassRow klass={klass} onDone={onDone} />
            </Spine>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** A class already marked, with the mark changeable in place. */
function MarkedRow({ klass, onDone }: { klass: TimetableClass; onDone: () => void }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
            {klass.studentName}
          </span>
          <span className="block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            {klass.subject} · {klass.date} {klass.clock}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-3">
          {klass.studentMark && (
            <StatusDot tone={DOT_TONE[klass.studentMark]} label={ATTENDANCE_LABELS[klass.studentMark]} />
          )}
          <button
            type="button"
            onClick={() => setOpen((was) => !was)}
            aria-expanded={open}
            {...tutorButton("ghost")}
          >
            <Undo2 className="size-4" aria-hidden /> {open ? "Close" : "Change"}
          </button>
        </span>
      </div>
      {open && <ClassRow klass={klass} onDone={onDone} />}
    </div>
  );
}

export function AttendanceBoard({ queue }: { queue: AttendanceQueue }) {
  const router = useRouter();
  const refresh = () => router.refresh();

  return (
    <div className="flex flex-col gap-7">
      <Section
        label={`To mark${queue.due.length > 0 ? ` · ${queue.due.length}` : ""}`}
        action={
          <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            Times in {queue.zone}
          </span>
        }
      >
        {queue.due.length === 0 ? (
          <EmptyInvite
            title="Every class is marked"
            action={
              <Link href="/tutor/schedule" {...tutorButton("ghost")}>
                <CalendarCheck className="size-4" aria-hidden /> See the timetable
              </Link>
            }
          >
            Nothing is waiting on you. A class appears here as soon as it has finished, and marking it updates the
            family&rsquo;s remaining sessions, your pending earnings and their notification together.
          </EmptyInvite>
        ) : (
          queue.due.map((group) => <GroupBlock key={group.key} group={group} onDone={refresh} />)
        )}
      </Section>

      <Section label="Marked recently">
        {queue.recent.length === 0 ? (
          <EmptyInvite title="Nothing marked yet">
            Once you mark a class it stays here for three weeks, so a mistake is one tap to put right rather than
            something you have to ask operations about.
          </EmptyInvite>
        ) : (
          <Panel>
            <ul>
              {queue.recent.map((klass, index) => (
                <li
                  key={klass.id}
                  className={index > 0 ? "border-t" : undefined}
                  style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                >
                  <Spine state={klass.studentMark === "present" || klass.studentMark === "late" ? "done" : "danger"}>
                    <MarkedRow klass={klass} onDone={refresh} />
                  </Spine>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>
    </div>
  );
}
