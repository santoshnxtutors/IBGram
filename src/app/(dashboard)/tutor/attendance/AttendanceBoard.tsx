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

/** Each mark's dot. The word carries the meaning; the dot only helps the eye find it. */
const MARKS: Array<{ status: AttendanceStatus; dot: string }> = [
  { status: "present", dot: "var(--tu-money-fill)" },
  { status: "late", dot: "var(--tu-attention)" },
  { status: "absent", dot: "var(--ac-danger)" },
  { status: "excused", dot: "var(--ac-ink-3)" },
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
      className="mt-2.5 text-[13px] font-semibold"
      style={{ color: bad ? "var(--ac-danger)" : "var(--tu-money)" }}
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
    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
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
              "tu-btn inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] border px-3 text-[14px] font-semibold",
              disabled && !busy && "opacity-55",
            )}
            style={
              busy
                ? { borderColor: "var(--ac-navy-900)", background: "var(--ac-navy-900)", color: "var(--ac-ink-on-fill)" }
                : { borderColor: "var(--tu-line-input)", background: "var(--ac-surface)", color: "var(--ac-ink)" }
            }
          >
            {!busy && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: mark.dot }} />}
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
    <div className="px-4 py-3.5 md:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
          {klass.studentName}
        </span>
        <span className="tu-fig shrink-0 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          {klass.clock}
        </span>
      </div>

      <MarkButtons busyWith={busyWith} disabled={pending} onMark={(status) => submit(status)} idPrefix={`mark-${klass.id}`} />

      <button
        type="button"
        disabled={pending}
        onClick={() => submit("excused", "absent")}
        className="mt-1.5 inline-flex min-h-11 items-center gap-1.5 text-[13px] font-semibold underline underline-offset-2"
        style={{ color: "var(--ac-ink-2)" }}
      >
        <UserX className="size-4" aria-hidden /> I could not attend this class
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
    <Panel>
      <header
        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b px-4 py-3 md:px-5"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
      >
        <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: "var(--ac-navy-900)" }}>
          {group.subject}
        </span>
        <span className="tu-fig shrink-0 text-[13px]" style={{ color: "var(--ac-ink-2)" }}>
          {group.date} · {group.clock}
          {isGroup ? ` · ${group.classes.length} students` : ""}
        </span>
      </header>

      {isGroup && (
        <div className="border-b px-4 py-3.5 md:px-5" style={{ borderColor: "var(--ac-line)" }}>
          <p className="ac-section">Whole group</p>
          <MarkButtons
            busyWith={busyWith}
            disabled={pending}
            onMark={markAll}
            idPrefix={`group-${group.key.replace(/\W+/g, "-")}`}
          />
          <p className="mt-2.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            Present: {describeBulkPlan(planBulkAttendance(targets, "present"), "present").toLowerCase()} Anyone
            different, mark them below afterwards — the later mark wins and nothing is counted twice.
          </p>
          {outcome && <Outcome message={outcome.message} bad={outcome.bad} />}
        </div>
      )}

      <ul>
        {group.classes.map((klass, index) => (
          <li key={klass.id} className={index > 0 ? "border-t" : undefined} style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}>
            <Spine state="attention" className="pl-0">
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
    <div className="px-4 py-3.5 md:px-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
            {klass.studentName}
          </span>
          <span className="mt-0.5 block truncate text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            {klass.subject} · <span className="tu-fig">{klass.date} {klass.clock}</span>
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
      {open && (
        <div className="-mx-4 -mb-3.5 mt-3.5 border-t md:-mx-5" style={{ borderColor: "var(--ac-line)" }}>
          <ClassRow klass={klass} onDone={onDone} />
        </div>
      )}
    </div>
  );
}

export function AttendanceBoard({ queue }: { queue: AttendanceQueue }) {
  const router = useRouter();
  const refresh = () => router.refresh();

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <Section
        label={`To mark${queue.due.length > 0 ? ` · ${queue.due.length}` : ""}`}
        action={
          <span className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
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
          <div className="flex flex-col gap-3">
            {queue.due.map((group) => (
              <GroupBlock key={group.key} group={group} onDone={refresh} />
            ))}
          </div>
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
                  <Spine
                    state={klass.studentMark === "present" || klass.studentMark === "late" ? "done" : "danger"}
                    className="pl-0"
                  >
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
