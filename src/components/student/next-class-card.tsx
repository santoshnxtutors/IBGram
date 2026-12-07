/**
 * Student dashboard — the hero (studentplan.md §4.3).
 *
 * Not a stat tile. §4.3 calls it "the single most characteristic object in
 * this student's world, given the top of the screen". Everything in this file
 * is downstream of one sentence in the brief: a student opens IBGram and sees
 * exactly one thing — what happens next.
 *
 * ## The two things that are easy to get wrong here
 *
 * **The clock is a prop, never `Date.now()`.** Reading the clock during render
 * makes the component impure, gives two cards on one page two different ideas
 * of the time, and makes the join window untestable. The surface that owns the
 * clock ticks it once and passes it down.
 *
 * **The timezone is never assumed.** Phase S2 names a spec for exactly this —
 * "IST is never hardcoded" — and overseas students are a live segment, not an
 * edge case. The day word, the time and the zone name all come from one
 * `timeZone`, which defaults to the viewer's own resolved zone. A Dubai
 * student and a Delhi tutor must read the same instant as their own local
 * time, simultaneously.
 */
"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { JOIN_WINDOW_MS } from "@/components/tutor";

import { studentButton } from "./chrome";
import { Spine, TutorChip, formatRelative, type SpineState } from "./marks";

export { JOIN_WINDOW_MS };

/** Only inside this much of the start is a live countdown shown. §4.3. */
export const COUNTDOWN_WINDOW_MS = 24 * 60 * 60_000;

/** When a class carries no duration of its own. */
export const DEFAULT_CLASS_MINS = 60;

export type NextClass = {
  id: string;
  startsAt: string | number | Date;
  /** Preferred over `durationMins` when both are present. */
  endsAt?: string | number | Date | null;
  durationMins?: number | null;
  subject: string;
  tutorName: string;
  tutorPhotoUrl?: string | null;
  mode?: "online" | "home" | "hybrid" | null;
  /**
   * False while the tutor has not accepted the slot.
   *
   * The difference between "scheduled" and "not confirmed" is the difference
   * between a student who can plan their evening and one who cannot, so it
   * gets its own state and its own spine colour rather than being folded into
   * "upcoming".
   */
  confirmed?: boolean;
  cancelled?: boolean;
  /** The classroom. Absent until the room exists. */
  joinUrl?: string | null;
};

export type NextClassState = "cancelled" | "unconfirmed" | "scheduled" | "joinable" | "ended";

const ms = (value: string | number | Date | null | undefined): number => {
  if (value == null) return NaN;
  const at = value instanceof Date ? value : new Date(value);
  const time = at.getTime();
  return Number.isFinite(time) ? time : NaN;
};

/** The end of the lesson: explicit if given, otherwise start plus duration. */
export function classEndsAt(klass: NextClass): number {
  const explicit = ms(klass.endsAt);
  if (Number.isFinite(explicit)) return explicit;
  const start = ms(klass.startsAt);
  const mins = klass.durationMins && klass.durationMins > 0 ? klass.durationMins : DEFAULT_CLASS_MINS;
  return Number.isFinite(start) ? start + mins * 60_000 : NaN;
}

/**
 * The one rule this card expresses.
 *
 * Order matters. `cancelled` is a recorded fact and beats the clock, which
 * only predicts. An unconfirmed class is never joinable however close it is,
 * because there is nobody on the other side of the link — an enabled Join on
 * one of those is the cruellest version of this card.
 *
 * An unreadable start time degrades to `scheduled` rather than throwing: one
 * bad row must not take the whole dashboard down.
 */
export function nextClassState(klass: NextClass, now: number): NextClassState {
  if (klass.cancelled) return "cancelled";
  if (klass.confirmed === false) return "unconfirmed";

  const start = ms(klass.startsAt);
  if (!Number.isFinite(start)) return "scheduled";

  const end = classEndsAt(klass);
  if (Number.isFinite(end) && now >= end) return "ended";
  if (now >= start - JOIN_WINDOW_MS) return "joinable";
  return "scheduled";
}

/**
 * §4.5: "Azure in progress, orange needs you, green settled, danger
 * cancelled." An unconfirmed class needs the student to chase it, so it is
 * orange rather than azure.
 */
const SPINE: Record<NextClassState, SpineState> = {
  cancelled: "danger",
  unconfirmed: "attention",
  scheduled: "active",
  joinable: "active",
  ended: "done",
};

/* ----------------------------------------------------------- time and zone */

/** The calendar date as it reads in `timeZone`, not in UTC. */
function zonedYmd(at: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Whole calendar days between two instants, as counted in `timeZone`.
 *
 * Computed by differencing the two dates at UTC midnight rather than by adding
 * 86,400,000ms to `now`, which is the version that breaks: on a DST boundary a
 * day is 23 or 25 hours long, so "tomorrow" computed by adding 24 hours lands
 * on the wrong date twice a year in every zone that observes it.
 */
export function dayGap(at: Date, now: Date, timeZone?: string): number {
  const index = (value: string) => Math.round(Date.parse(`${value}T00:00:00Z`) / 86_400_000);
  return index(zonedYmd(at, timeZone)) - index(zonedYmd(now, timeZone));
}

/**
 * "TODAY", "TOMORROW", "YESTERDAY", or "SAT 29 NOV".
 *
 * Uppercase because this is the §4.2 Section style — a label, not a sentence.
 */
export function dayLabel(at: Date, now: Date, timeZone?: string): string {
  const gap = dayGap(at, now, timeZone);
  if (gap === 0) return "TODAY";
  if (gap === 1) return "TOMORROW";
  if (gap === -1) return "YESTERDAY";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
  })
    .format(at)
    .toUpperCase();
}

/** "4:30 PM". */
export function clockLabel(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(at)
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** "IST", or "GMT+4" where there is no abbreviation. Never hardcoded. */
export function zoneLabel(at: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "short" }).formatToParts(at);
  return parts.find((part) => part.type === "timeZoneName")?.value ?? "";
}

const MODE_WORD: Record<"online" | "home" | "hybrid", string> = {
  online: "Online",
  home: "At home",
  hybrid: "Online or at home",
};

function durationWord(klass: NextClass): string {
  const start = ms(klass.startsAt);
  const end = classEndsAt(klass);
  const mins =
    Number.isFinite(start) && Number.isFinite(end) && end > start
      ? Math.round((end - start) / 60_000)
      : (klass.durationMins ?? DEFAULT_CLASS_MINS);
  return `${mins} minutes`;
}

/* ------------------------------------------------------------------- shell */

/**
 * The hairline card both the class and the invitation sit in, so the slot at
 * the top of Home keeps its shape whether or not there is a class. §4.3: "With
 * no next class, the same slot becomes a single invitation with one action.
 * Never an empty rectangle."
 */
function Frame({
  state,
  label,
  children,
  className,
}: {
  state: SpineState;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn("rounded-[var(--ac-radius)] border", className)}
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-label={label}
    >
      <Spine state={state} className="p-4 sm:p-5">
        {children}
      </Spine>
    </section>
  );
}

/**
 * The no-class state. One sentence and one action — and the action is finding
 * a tutor, because that is the only thing a student with no classes can do
 * that leads anywhere.
 */
export function NoNextClass({
  href = "/student/tutors",
  action = "Find a tutor",
  title = "No classes booked yet",
  children = "Pick a subject, compare verified IB and IGCSE tutors, and book a free demo. No card needed.",
}: {
  href?: string;
  action?: string;
  title?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Frame state="idle" label="Your next class">
      <p className="ac-section">WHAT HAPPENS NEXT</p>
      <h2 className="ac-title mt-2">{title}</h2>
      <p className="mt-1.5 max-w-[56ch]" style={{ color: "var(--ac-ink-2)" }}>
        {children}
      </p>
      <Link href={href} {...studentButton("primary", "mt-4")}>
        {action}
      </Link>
    </Frame>
  );
}

export function NextClassCard({
  klass,
  now,
  timeZone,
  rescheduleHref,
  cancelHref,
  className,
}: {
  klass: NextClass;
  /** The clock, ticked by the page. Never read inside this component. */
  now: number;
  /** An IANA zone. Defaults to the viewer's own. */
  timeZone?: string;
  rescheduleHref?: string;
  cancelHref?: string;
  className?: string;
}) {
  const state = nextClassState(klass, now);
  const start = ms(klass.startsAt);
  const at = Number.isFinite(start) ? new Date(start) : null;

  const opensAt = at ? new Date(start - JOIN_WINDOW_MS) : null;
  const joinable = state === "joinable";
  const untilStart = at ? start - now : Number.POSITIVE_INFINITY;
  const showCountdown = at !== null && untilStart > 0 && untilStart <= COUNTDOWN_WINDOW_MS;

  return (
    <Frame state={SPINE[state]} label="Your next class" className={className}>
      {/* When, and how long until. */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="ac-section min-w-0">
          {at ? (
            <>
              {dayLabel(at, new Date(now), timeZone)} · {clockLabel(at, timeZone)} {zoneLabel(at, timeZone)}
            </>
          ) : (
            "TIME TO BE CONFIRMED"
          )}
        </p>
        {showCountdown && at && (
          <span
            className="ac-num shrink-0 tabular-nums text-[length:var(--ac-text-xs)] font-semibold"
            style={{ color: "var(--ac-ink-3)" }}
          >
            {formatRelative(at, new Date(now))}
          </span>
        )}
      </div>

      <h2 className="ac-title mt-2.5 min-w-0">{klass.subject}</h2>

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-5 gap-y-1">
        <TutorChip name={klass.tutorName} photoUrl={klass.tutorPhotoUrl} className="min-w-0" />
        <p className="shrink-0" style={{ color: "var(--ac-ink-3)" }}>
          {klass.mode ? `${MODE_WORD[klass.mode]} · ` : ""}
          {durationWord(klass)}
        </p>
      </div>

      {/* The action. Exactly one primary on this card, always. */}
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        {state === "cancelled" ? (
          <p className="font-semibold" style={{ color: "var(--ac-danger)" }}>
            This class was cancelled. Nothing was charged.
          </p>
        ) : state === "ended" ? (
          <p style={{ color: "var(--ac-ink-2)" }}>This class has finished.</p>
        ) : (
          <>
            {/**
             * A real link once it opens, a disabled button before.
             *
             * Not a link with a click guard, and not a hidden link: one that
             * looks live and refuses on click is the worst of the three, and a
             * `pointer-events: none` link is still in the tab order and still
             * followed by Enter.
             */}
            {joinable && klass.joinUrl ? (
              <Link href={klass.joinUrl} {...studentButton("primary")}>
                Join class
              </Link>
            ) : (
              <button type="button" disabled {...studentButton("primary")}>
                Join class
              </button>
            )}

            <p className="min-w-0" style={{ color: "var(--ac-ink-3)" }}>
              {state === "unconfirmed"
                ? "Waiting for your tutor to confirm the time."
                : joinable && !klass.joinUrl
                  ? "Your tutor has not opened the classroom yet."
                  : opensAt
                    ? `Opens ${clockLabel(opensAt, timeZone)}`
                    : null}
            </p>
          </>
        )}
      </div>

      {(rescheduleHref || cancelHref) && state !== "cancelled" && state !== "ended" && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          {rescheduleHref && (
            <Link href={rescheduleHref} {...studentButton("quiet")}>
              Reschedule
            </Link>
          )}
          {rescheduleHref && cancelHref && (
            <span aria-hidden style={{ color: "var(--ac-ink-3)" }}>
              ·
            </span>
          )}
          {cancelHref && (
            <Link href={cancelHref} {...studentButton("quiet")}>
              Can&apos;t make it
            </Link>
          )}
        </div>
      )}
    </Frame>
  );
}
