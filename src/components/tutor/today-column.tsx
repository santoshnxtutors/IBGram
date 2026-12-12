/**
 * Tutor dashboard — today's column (teacherplan.md §4.3).
 *
 * The hero of the dashboard is not a stat grid: it is today's classes in time
 * order, each row carrying exactly one action, and that action is decided by
 * the clock rather than by the tutor. Nothing to choose, just the next thing
 * to do. When today is empty the same column becomes the work supply.
 */
import type { ReactNode } from "react";
import Link from "next/link";

import { isValidTimeZone } from "@/lib/sessions/timezone";
import { cn } from "@/lib/utils";
import { tutorButton } from "./chrome";
import { Countdown, Spine, type SpineState } from "./marks";
import { EmptyInvite, Skeleton } from "./states";

/** A class as today's column needs it. Everything optional is genuinely optional. */
export type TodayClass = {
  id: string;
  startsAt: string | number | Date;
  /** Preferred. Falls back to `startsAt + durationMins`. */
  endsAt?: string | number | Date | null;
  /** Used only when `endsAt` is absent. */
  durationMins?: number | null;
  studentName: string;
  /** The class on the student's clock, already worded (`theirTime` in t3-rules); absent when it reads the same. */
  theirTime?: string | null;
  subject: string;
  mode?: "online" | "home" | "hybrid" | null;
  /** Set for a group class; renders as "Group · 4". */
  groupSize?: number | null;
  cancelled?: boolean;
  /** Set once the tutor has marked who turned up. */
  attendanceMarked?: boolean;
  /** Set once the lesson note is written. */
  noteWritten?: boolean;
  /** Meet/Zoom URL. Opens in a new tab when present. */
  joinUrl?: string | null;
  /** Where every other action goes. Defaults to the class's own page. */
  href?: string;
  /**
   * When the tutor entered the classroom. `null` means an online class they
   * have not joined; leave it undefined when presence is unknown or irrelevant.
   */
  tutorJoinedAt?: string | number | Date | null;
};

export type ClassAction = "scheduled" | "join" | "late" | "attendance" | "note" | "done" | "cancelled";

/** Join opens ten minutes before the start. §4.3. */
export const JOIN_WINDOW_MS = 10 * 60_000;

/** When neither `endsAt` nor `durationMins` is given. */
export const DEFAULT_DURATION_MINS = 60;

const time = (value: string | number | Date): number => {
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  return Number.isFinite(ms) ? ms : NaN;
};

/** Exported for the test and for the lanes that need the same boundary. */
export function classEnd(klass: TodayClass): number {
  const explicit = klass.endsAt == null ? NaN : time(klass.endsAt);
  if (Number.isFinite(explicit)) return explicit;
  const start = time(klass.startsAt);
  const mins = klass.durationMins && klass.durationMins > 0 ? klass.durationMins : DEFAULT_DURATION_MINS;
  return Number.isFinite(start) ? start + mins * 60_000 : NaN;
}

/**
 * The one rule this column exists to express.
 *
 * Flags win over the clock, because they record something that actually
 * happened; the clock only predicts it. A class with an unreadable start time
 * falls back to `scheduled` rather than throwing — a bad row must not take the
 * dashboard down with it.
 */
export function classAction(klass: TodayClass, now: number): ClassAction {
  if (klass.cancelled) return "cancelled";
  if (klass.noteWritten) return "done";
  if (klass.attendanceMarked) return "note";

  const start = time(klass.startsAt);
  if (!Number.isFinite(start)) return "scheduled";

  const end = classEnd(klass);
  if (Number.isFinite(end) && now >= end) return "attendance";
  // Started, still running, and the tutor is not in the room: say so loudly.
  if (now >= start && klass.tutorJoinedAt === null) return "late";
  if (now >= start - JOIN_WINDOW_MS) return "join";
  return "scheduled";
}

const SPINE: Record<ClassAction, SpineState> = {
  scheduled: "active",
  join: "active",
  late: "danger",
  attendance: "attention",
  note: "attention",
  done: "done",
  cancelled: "danger",
};

const LABEL: Record<ClassAction, string> = {
  scheduled: "Scheduled",
  join: "Join",
  late: "Join now",
  attendance: "Mark attendance",
  note: "Write note",
  done: "Done",
  cancelled: "Cancelled",
};

/** In the tutor's own zone when the page knows it; otherwise the device's, as before. */
const hhmm = (value: string | number | Date, zone?: string | null): string => {
  const ms = time(value);
  if (!Number.isFinite(ms)) return "--:--";
  return new Intl.DateTimeFormat("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...(zone && isValidTimeZone(zone) ? { timeZone: zone } : {}),
  }).format(new Date(ms));
};

const minutes = (klass: TodayClass): number | null => {
  const start = time(klass.startsAt);
  const end = classEnd(klass);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return klass.durationMins ?? null;
  return Math.round((end - start) / 60_000);
};

/**
 * One class. The action is the only control on the row, and it is always the
 * same control in the same place — a tutor doing this twenty times a week
 * should never have to look for it.
 */
export function ClassRow({
  klass,
  now,
  action,
  zone,
}: {
  klass: TodayClass;
  now: number;
  action?: ClassAction;
  /** The tutor's zone (`tutorScope`), so the row and "their time" are both stated, not guessed. */
  zone?: string | null;
}) {
  const state = action ?? classAction(klass, now);
  const mins = minutes(klass);
  const who = klass.groupSize && klass.groupSize > 1 ? `Group · ${klass.groupSize}` : klass.studentName;
  const href = klass.href ?? `/tutor/schedule`;

  return (
    <Spine state={SPINE[state]} className="flex min-h-[68px] flex-wrap items-center gap-x-4 gap-y-2 py-3 pl-4 pr-4 sm:flex-nowrap md:pl-5 md:pr-5">
      <span
        className="tu-fig w-14 shrink-0 text-[16px] font-semibold"
        style={{ color: state === "cancelled" ? "var(--ac-ink-3)" : "var(--ac-ink)" }}
      >
        {hhmm(klass.startsAt, zone)}
      </span>

      <span className="min-w-0 flex-1 basis-[55%] sm:basis-auto">
        <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
          {who}
        </span>
        <span className="block truncate text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          {[klass.subject, mins ? `${mins}m` : null, klass.mode].filter(Boolean).join(" · ")}
        </span>
        {klass.theirTime && (
          <span className="block truncate text-[13px]" style={{ color: "var(--ac-ink-2)" }}>
            {klass.theirTime}
          </span>
        )}
      </span>

      <span className="ml-auto flex shrink-0 items-center gap-3">
        {state === "scheduled" && <Countdown to={klass.startsAt} now={now} className="tu-fig text-[13px]" />}

        {state === "done" || state === "cancelled" ? (
          <span
            className="inline-flex min-h-7 items-center rounded-full px-2.5 text-[13px] font-semibold"
            style={
              state === "done"
                ? { background: "var(--tu-money-soft)", color: "var(--tu-money)" }
                : { background: "var(--ac-surface-2)", color: "var(--ac-ink-3)" }
            }
          >
            {LABEL[state]}
          </span>
        ) : state === "scheduled" ? (
          <Link href={href} {...tutorButton("ghost")} aria-label={`Open ${klass.subject} with ${who}`}>
            Open
          </Link>
        ) : state === "late" ? (
          <Link
            href={klass.joinUrl ?? `/studio/${klass.id}/`}
            {...tutorButton("primary")}
            style={{ background: "var(--ac-danger)", borderColor: "var(--ac-danger)", color: "var(--ac-ink-on-fill)" }}
          >
            {`Join now - started ${Math.max(1, Math.floor((now - time(klass.startsAt)) / 60_000))}m ago`}
          </Link>
        ) : state === "join" && klass.joinUrl ? (
          <a href={klass.joinUrl} target="_blank" rel="noopener noreferrer" {...tutorButton("primary")}>
            {LABEL.join}
          </a>
        ) : (
          <Link href={href} {...tutorButton(state === "join" ? "primary" : "ghost")}>
            {LABEL[state]}
          </Link>
        )}
      </span>
    </Spine>
  );
}

/**
 * Today, in time order. `now` is required, not defaulted: reading the clock
 * during render is impure, and one timer owned by the page keeps every row on
 * the same second — and lets a test move the clock instead of waiting.
 */
export function TodayColumn({
  classes,
  now,
  zone,
  loading,
  /** Replaces the default work-supply copy when today is empty. */
  supply,
  className,
}: {
  classes: TodayClass[];
  now: number;
  /** The tutor's zone; see `ClassRow`. */
  zone?: string | null;
  loading?: boolean;
  supply?: ReactNode;
  className?: string;
}) {
  if (loading) return <Skeleton lines={3} height={60} className={className} label="Loading today's classes" />;

  // §4.3: when today is empty this column becomes the work supply. An empty
  // box would tell a tutor with no classes nothing about how to get one.
  if (!classes.length) {
    return (
      <div className={className}>
        {supply ?? (
          <EmptyInvite
            title="No classes today"
            action={
              <>
                <Link href="/tutor/schedule?book=open#schedule-class" {...tutorButton("primary")}>
                  Schedule a class
                </Link>
                <Link href="/tutor/requests" {...tutorButton("ghost")}>
                  See open requests
                </Link>
                <Link href="/tutor/profile" {...tutorButton("ghost")}>
                  Sharpen my profile
                </Link>
              </>
            }
          >
            Book a class with one of your students — once, or the same time every week. Families asking for a tutor in
            your subjects are on your requests page, and a complete profile is the biggest reason a student picks you.
          </EmptyInvite>
        )}
      </div>
    );
  }

  const ordered = [...classes].sort((a, b) => {
    const left = time(a.startsAt);
    const right = time(b.startsAt);
    // An unreadable time sorts last instead of poisoning the comparator.
    if (!Number.isFinite(left)) return 1;
    if (!Number.isFinite(right)) return -1;
    return left - right;
  });

  return (
    <ul className={cn("tu-panel flex flex-col", className)}>
      {ordered.map((klass, index) => (
        <li key={klass.id} className={cn(index > 0 && "border-t")} style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}>
          <ClassRow klass={klass} now={now} zone={zone} />
        </li>
      ))}
    </ul>
  );
}
