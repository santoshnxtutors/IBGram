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
import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";
import { JOIN_WINDOW_MS } from "@/components/tutor";

import { studentButton } from "./chrome";
import { TutorChip, formatRelative, type SpineState } from "./marks";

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

/** The state's mark beside the eyebrow. Colour is never the only signal: the action row says it in words. */
const STATE_DOT: Record<SpineState, string> = {
  idle: "var(--st-hero-ink-2)",
  active: "var(--ac-azure-500)",
  attention: "var(--st-go)",
  danger: "var(--ac-danger)",
  done: "var(--st-done)",
};

/**
 * An open book in line strokes: the logo's object, drawn faint in the
 * ticket's corner (§6.3). Decoration only, so `aria-hidden`.
 */
function BookMotif({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 120 80"
      fill="none"
      strokeWidth={3}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("pointer-events-none absolute -z-10", className)}
      style={style}
    >
      <path d="M60 18C48 10 30 8 10 10v56c20-2 38 0 50 8 12-8 30-10 50-8V10c-20-2-38 0-50 8Z" />
      <path d="M60 18v56" />
      <path d="M20 22c12-1 24 1 32 5M20 34c12-1 24 1 32 5M20 46c12-1 24 1 32 5M68 27c8-4 20-6 32-5M68 39c8-4 20-6 32-5M68 51c8-4 20-6 32-5" />
    </svg>
  );
}

/**
 * The navy ticket the class sits in. `data-state` carries the class's state
 * for styling and tests.
 */
function Ticket({
  state,
  children,
  className,
}: {
  state: SpineState;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label="Your next class"
      data-state={state}
      className={cn(
        "st-on-dark st-rise relative isolate overflow-hidden rounded-[var(--ac-radius)] p-5 sm:p-6",
        className,
      )}
      style={{ background: "var(--st-hero)", color: "var(--st-hero-ink)", boxShadow: "var(--st-shadow-hero)" }}
    >
      {/* A soft light in one corner, so the navy reads as a surface rather than a hole. */}
      <span
        aria-hidden
        className="pointer-events-none absolute -right-20 -top-24 -z-10 size-72 rounded-full"
        style={{ background: "radial-gradient(closest-side, var(--st-hero-glow), transparent)" }}
      />
      <BookMotif className="-right-4 -top-3 w-52" style={{ stroke: "var(--ac-azure-500)", opacity: 0.08 }} />
      {children}
    </section>
  );
}

function Eyebrow({ state, children }: { state: SpineState; children: ReactNode }) {
  return (
    <p className="st-eyebrow flex min-w-0 items-center gap-2" style={{ color: "var(--st-hero-ink-2)" }}>
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: STATE_DOT[state] }} />
      <span className="min-w-0 truncate">{children}</span>
    </p>
  );
}

const quietOnDark =
  "inline-flex min-h-11 items-center font-semibold underline decoration-[1.5px] underline-offset-[4px] text-[var(--st-hero-ink)] hover:text-[var(--st-hero-ink-2)]";

/**
 * The no-class state: the white card variant of the same slot (§6.3), so the
 * top of Home keeps its shape and label whether or not there is a class.
 * Finding a tutor leads; asking us to find one is the other way in.
 */
export function NoNextClass({
  href = "/student/tutors",
  action = "Find a tutor",
  title = "No class booked yet",
  children = "Pick a subject, compare verified IB and IGCSE tutors, and book a free demo. No card needed.",
  className,
}: {
  href?: string;
  action?: string;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label="Your next class"
      data-state="idle"
      className={cn("st-card st-rise relative isolate overflow-hidden p-5 sm:p-6", className)}
    >
      <BookMotif className="-right-4 -top-3 w-52" style={{ stroke: "var(--ac-azure-500)", opacity: 0.12 }} />
      <p className="st-eyebrow">Up next</p>
      <h2
        className="st-display mt-3 text-[1.625rem] font-bold leading-tight sm:text-[2rem]"
        style={{ color: "var(--ac-navy-900)" }}
      >
        {title}
      </h2>
      <p className="mt-2 max-w-[52ch]" style={{ color: "var(--ac-ink-2)" }}>
        {children}
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        <Link href={href} {...studentButton("primary")}>
          {action}
        </Link>
        <Link href="/student/requests" {...studentButton("ghost")}>
          Ask for a tutor
        </Link>
      </div>
    </section>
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

  const spine = SPINE[state];
  const live = state !== "cancelled" && state !== "ended";

  return (
    <Ticket state={spine} className={className}>
      {/* When, and how long until. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Eyebrow state={spine}>Up next{at ? ` · ${dayLabel(at, new Date(now), timeZone)}` : ""}</Eyebrow>
        {showCountdown && at && (
          <span
            className="ac-num shrink-0 rounded-full px-3 py-1 text-[length:var(--ac-text-sm)] font-bold tabular-nums"
            style={{ background: "rgba(255, 255, 255, 0.12)", color: "var(--st-hero-ink)" }}
          >
            {formatRelative(at, new Date(now))}
          </span>
        )}
      </div>

      <div className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <div className="min-w-0">
          {at ? (
            <p className="st-display flex flex-wrap items-baseline gap-x-2 leading-none">
              <span
                className={cn("text-[2.5rem] font-bold sm:text-[3rem]", state === "cancelled" && "line-through decoration-2")}
              >
                {clockLabel(at, timeZone)}
              </span>
              <span className="text-[1rem] font-semibold" style={{ color: "var(--st-hero-ink-2)" }}>
                {zoneLabel(at, timeZone)}
              </span>
            </p>
          ) : (
            <p className="st-display text-[1.75rem] font-bold leading-tight">Time to be confirmed</p>
          )}
          <h2 className="st-display mt-3 min-w-0 text-[1.375rem] font-bold leading-snug sm:text-[1.5rem]">
            {klass.subject}
          </h2>
          <p className="mt-1" style={{ color: "var(--st-hero-ink-2)" }}>
            {klass.mode ? `${MODE_WORD[klass.mode]} · ` : ""}
            {durationWord(klass)}
          </p>
        </div>
        <TutorChip name={klass.tutorName} photoUrl={klass.tutorPhotoUrl} onDark className="min-w-0" />
      </div>

      {/* The action. Exactly one primary on this card, always. */}
      <div
        className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-3 border-t pt-4"
        style={{ borderColor: "var(--st-hero-line)" }}
      >
        {state === "cancelled" ? (
          <p className="font-semibold">This class was cancelled. Nothing was charged.</p>
        ) : state === "ended" ? (
          <p style={{ color: "var(--st-hero-ink-2)" }}>This class has finished.</p>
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
              <Link href={klass.joinUrl} {...studentButton("go", "st-pulse min-h-13 w-full px-6 text-[1.0625rem] sm:w-auto")}>
                Join class
              </Link>
            ) : (
              <button
                type="button"
                disabled
                {...studentButton(
                  "onDark",
                  "min-h-13 w-full px-6 bg-[rgba(255,255,255,0.12)] text-[var(--st-hero-ink-2)] disabled:opacity-100 sm:w-auto",
                )}
              >
                Join class
              </button>
            )}

            <p className="min-w-0" style={{ color: "var(--st-hero-ink-2)" }}>
              {state === "unconfirmed"
                ? "Waiting for your tutor to confirm the time."
                : joinable && !klass.joinUrl
                  ? "Your tutor will send the class link."
                  : opensAt
                    ? `Opens ${clockLabel(opensAt, timeZone)}`
                    : null}
            </p>
          </>
        )}

        {live && (rescheduleHref || cancelHref) && (
          <div className="flex flex-wrap items-center gap-x-4 sm:ml-auto">
            {rescheduleHref && (
              <Link href={rescheduleHref} className={quietOnDark}>
                Reschedule
              </Link>
            )}
            {cancelHref && (
              <Link href={cancelHref} className={quietOnDark}>
                Can&apos;t make it
              </Link>
            )}
          </div>
        )}
      </div>
    </Ticket>
  );
}
