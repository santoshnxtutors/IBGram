"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CalendarClock, ChevronLeft, ChevronRight, ExternalLink, Video, XCircle } from "lucide-react";

import { EmptyInvite, InlineError, Panel, Section, Spine, StatusDot, tutorButton, tutorField } from "@/components/tutor";
import { cancelledByLabel } from "@/lib/tutor/class-facts";

import { cancelSessionAction, quoteSessionCancellationAction, rescheduleSessionAction } from "../_lib/t3-actions";
import type { Timetable, TimetableClass } from "../_lib/t3-data";
import { zoneName } from "@/lib/sessions/zone-options";

import { BothClocks } from "./clocks";

/**
 * The tutor's calendar: a day, a week or a month, with every clash named.
 *
 * ## Why changes open in place and never in a modal
 *
 * The brief's standard is "no modal mazes". A dialog over a calendar hides the
 * row it is about, so a tutor moving a class cannot see what is on either side
 * of it — which is the one thing they need to see. Everything here opens
 * underneath the class it belongs to and closes back into it.
 *
 * ## Why cancelling is three steps and marking is one
 *
 * Attendance is reversible and costs nothing to get wrong, so it is one tap. A
 * cancellation takes the tutor's pay for that hour and counts against their
 * reliability, so it shows what it costs and only then offers the button.
 * The fee shown is the fee charged — `quoteSessionCancellationAction` returns
 * the instant it was quoted at, the confirm sends it back, and the server
 * recomputes at that same instant rather than at a clock that has moved.
 */

export type View = "day" | "week" | "month";

const STATUS_TONE: Record<string, "idle" | "ok" | "warn" | "danger" | "info"> = {
  scheduled: "info",
  completed: "ok",
  no_show: "warn",
  cancelled: "danger",
  rescheduled: "idle",
};

const STATUS_LABEL: Record<string, string> = {
  scheduled: "Scheduled",
  completed: "Taught",
  no_show: "Nobody joined",
  cancelled: "Cancelled",
  rescheduled: "Moved",
};

function spineOf(klass: TimetableClass) {
  if (klass.clashes.length > 0) return "danger" as const;
  if (klass.status === "completed") return "done" as const;
  if (klass.status === "cancelled" || klass.status === "rescheduled") return "idle" as const;
  if (klass.status === "no_show") return "attention" as const;
  return "active" as const;
}

/** The well a Move or Cancel form opens in, under its class: sunk, not a card in a card. */
const well = "mt-3 rounded-[var(--ac-radius-sm)] p-3 md:p-4";

/* -------------------------------------------------------------------------- */
/* Move                                                                       */
/* -------------------------------------------------------------------------- */

function MoveForm({ klass, zone, onDone }: { klass: TimetableClass; zone: string; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState(klass.date);
  const [time, setTime] = useState(klass.clock.split("–")[0] ?? "");

  function submit(formData: FormData) {
    setError(null);
    start(async () => {
      formData.set("sessionId", klass.id);
      formData.set("timezone", zone);
      const result = await rescheduleSessionAction(formData);
      if (result.ok) onDone();
      else setError(result.error);
    });
  }

  return (
    <form action={submit} className={well} style={{ background: "var(--ac-surface-2)" }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="min-w-0">
          <label htmlFor={`move-date-${klass.id}`} className="ac-section mb-1.5 block">
            New date
          </label>
          <input
            id={`move-date-${klass.id}`}
            name="date"
            type="date"
            required
            value={date}
            onChange={(event) => setDate(event.target.value)}
            {...tutorField("tu-fig")}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor={`move-time-${klass.id}`} className="ac-section mb-1.5 block">
            New time
          </label>
          <input
            id={`move-time-${klass.id}`}
            name="time"
            type="time"
            required
            value={time}
            onChange={(event) => setTime(event.target.value)}
            {...tutorField("tu-fig")}
          />
        </div>
        <div className="min-w-0 sm:col-span-2">
          <label htmlFor={`move-why-${klass.id}`} className="ac-section mb-1.5 block">
            Why it is moving — the family sees this
          </label>
          <input id={`move-why-${klass.id}`} name="reason" required minLength={5} maxLength={500} placeholder="Clashes with a school exam" {...tutorField()} />
        </div>
      </div>

      {/* The family's clock beside the tutor's, when we know where they are. */}
      {klass.studentZone && (
        <BothClocks
          date={date}
          time={time}
          typedZone={zone}
          tutorZone={zone}
          studentZone={klass.studentZone}
          studentName={klass.studentName}
        />
      )}

      <p className="mt-2 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
        Times are in {zoneName(zone)}. The old slot frees up at once and the family is told straight away
        {klass.studentZone ? ", on their own clock" : ""}. No fee either way — moving a class is not cancelling it.
      </p>

      {error && <InlineError className="mt-3">{error}</InlineError>}

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" disabled={pending} {...tutorButton("primary")}>
          {pending ? "Moving…" : "Move the class"}
        </button>
      </div>
    </form>
  );
}

/* -------------------------------------------------------------------------- */
/* Cancel — the fee and the pay effect, before the button                     */
/* -------------------------------------------------------------------------- */

type Quote = { quotedAt: string; fee: string; currency: string; waived: boolean; hoursBefore: number; lines: string[] };

function CancelForm({ klass, onDone }: { klass: TimetableClass; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [asked, setAsked] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<string | null>(null);

  function ask() {
    setError(null);
    setAsked(true);
    setQuote(null);
    start(async () => {
      const form = new FormData();
      form.set("sessionId", klass.id);
      const result = await quoteSessionCancellationAction(form);
      if (result.ok) setQuote(result);
      else setError(result.error);
    });
  }

  function confirm(formData: FormData) {
    if (!quote) return;
    setError(null);
    start(async () => {
      formData.set("sessionId", klass.id);
      formData.set("quotedAt", quote.quotedAt);
      formData.set("fee", quote.fee);
      const result = await cancelSessionAction(formData);
      if (result.ok) onDone();
      else setError(result.error);
    });
  }

  return (
    <div className={well} style={{ background: "var(--ac-danger-50)" }}>
      {/* A cancel from here is always yours. The family cancels from their own
          schedule, which is what keeps a late-notice charge theirs to accept. */}
      <p className="text-[14px]" style={{ color: "var(--ac-ink)" }}>
        This records the class as cancelled by you. If the family asked to cancel, they do it from their own schedule.
        If you were ready and nobody joined, close this and mark attendance instead.
      </p>
      {!quote && (
        <div className="mt-3">
          <button type="button" disabled={pending} onClick={ask} {...tutorButton()}>
            See what cancelling costs
          </button>
        </div>
      )}

      {pending && !quote && asked && (
        <p className="mt-3 text-[13px]" style={{ color: "var(--ac-ink-2)" }} role="status">
          Working out what this costs…
        </p>
      )}

      {quote && (
        <form action={confirm} className="mt-3">
          {/* The pay effect, BEFORE the button — the whole point of the step. */}
          <ul
            className="rounded-[var(--ac-radius-sm)] border px-3 py-2.5"
            style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
          >
            {quote.lines.map((line) => (
              <li key={line} className="py-0.5 text-[14px]" style={{ color: "var(--ac-ink)" }}>
                {line}
              </li>
            ))}
          </ul>

          <label htmlFor={`cancel-why-${klass.id}`} className="ac-section mb-1.5 mt-3 block">
            Why — the family sees this
          </label>
          <input
            id={`cancel-why-${klass.id}`}
            name="reason"
            required
            minLength={5}
            maxLength={500}
            placeholder="Unwell, cannot teach today"
            {...tutorField()}
          />

          {error && <InlineError className="mt-3">{error}</InlineError>}

          <div className="mt-3 flex flex-wrap gap-2">
            {/* The danger tone is applied to `style`, not as a Tailwind class:
                `tutorButton` sets the background inline, and an inline style
                beats any class, so a `!bg-` override here would silently
                render the confirm button navy. */}
            <button
              type="submit"
              disabled={pending}
              {...tutorButton("primary")}
              style={{
                ...tutorButton("primary").style,
                background: "var(--ac-danger)",
                borderColor: "var(--ac-danger)",
              }}
            >
              {pending
                ? "Cancelling…"
                : quote.waived
                  ? "Cancel, no charge"
                  : `Cancel and charge ${quote.currency} ${quote.fee}`}
            </button>
          </div>
        </form>
      )}

      {error && !quote && <InlineError className="mt-3">{error}</InlineError>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Rows                                                                       */
/* -------------------------------------------------------------------------- */

function ClassBlock({ klass, zone, onChanged }: { klass: TimetableClass; zone: string; onChanged: () => void }) {
  const [open, setOpen] = useState<"none" | "move" | "cancel">("none");
  const changeable = klass.status === "scheduled";

  return (
    <div className="px-4 py-3.5 md:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
            <span className="tu-fig shrink-0 font-semibold" style={{ color: "var(--ac-navy-900)" }}>
              {klass.clock}
            </span>
            <span className="min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
              {klass.subject}
            </span>
          </span>
          <span className="mt-0.5 block truncate text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            {klass.studentName} · {klass.mode === "online" ? "Online" : "In person"} ·{" "}
            <span className="tu-fig" data-money="">
              {klass.currency} {klass.value}
            </span>
            {klass.hasNote ? " · note written" : ""}
          </span>
          {klass.theirTime && (
            <span className="tu-fig mt-0.5 block truncate text-[13px]" style={{ color: "var(--ac-ink-2)" }}>
              {klass.theirTime}
            </span>
          )}
        </span>
        <StatusDot
          tone={STATUS_TONE[klass.status] ?? "idle"}
          label={(klass.status === "cancelled" && cancelledByLabel(klass.cancelledBy)) || STATUS_LABEL[klass.status] || klass.status}
        />
      </div>

      {klass.clashes.length > 0 && (
        <p
          role="alert"
          className="mt-2.5 flex items-start gap-2 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[13px]"
          style={{ background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0">{klass.clashes.join(" ")}</span>
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {/**
         * The IB Gram classroom is the primary action; Meet is the fallback.
         *
         * Not shown side by side when both exist. Two "Join" buttons on one
         * class is how a tutor lands in Meet while the student is waiting in
         * the Studio — the one failure that costs a lesson. The classroom wins
         * because it is where attendance, the board and the event log are;
         * `meetLink` stays visible only for classes that have no room, which
         * is how an older booking still works.
         *
         * No `target="_blank"`: the classroom asks for camera and microphone,
         * and a popup-blocked tab is a student who thinks the link is broken.
         */}
        {klass.studioHref && klass.status === "scheduled" ? (
          <a href={klass.studioHref} {...tutorButton("primary")}>
            <Video className="size-4" aria-hidden /> Join classroom
          </a>
        ) : (
          klass.meetLink &&
          klass.status === "scheduled" && (
            <a href={klass.meetLink} target="_blank" rel="noopener noreferrer" {...tutorButton("primary")}>
              <ExternalLink className="size-4" aria-hidden /> Join
            </a>
          )
        )}
        {changeable && (
          <>
            <button
              type="button"
              onClick={() => setOpen(open === "move" ? "none" : "move")}
              aria-expanded={open === "move"}
              {...tutorButton()}
            >
              <CalendarClock className="size-4" aria-hidden /> Move
            </button>
            <button
              type="button"
              onClick={() => setOpen(open === "cancel" ? "none" : "cancel")}
              aria-expanded={open === "cancel"}
              {...tutorButton()}
            >
              <XCircle className="size-4" aria-hidden /> Cancel
            </button>
          </>
        )}
        {klass.status === "completed" && !klass.hasNote && (
          <Link href="/tutor/notes" {...tutorButton()}>
            Write it up
          </Link>
        )}
        {klass.status === "scheduled" && klass.studentMark === null && (
          <Link href="/tutor/attendance" {...tutorButton()}>
            Mark attendance
          </Link>
        )}
      </div>

      {open === "move" && (
        <MoveForm
          klass={klass}
          zone={zone}
          onDone={() => {
            setOpen("none");
            onChanged();
          }}
        />
      )}
      {open === "cancel" && (
        <CancelForm
          klass={klass}
          onDone={() => {
            setOpen("none");
            onChanged();
          }}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Month                                                                      */
/* -------------------------------------------------------------------------- */

function MonthGrid({ timetable, onDate }: { timetable: Timetable; onDate: (date: string) => string }) {
  const counts = new Map<string, { total: number; clash: boolean }>();
  for (const klass of timetable.classes) {
    const entry = counts.get(klass.date) ?? { total: 0, clash: false };
    entry.total += 1;
    if (klass.clashes.length > 0) entry.clash = true;
    counts.set(klass.date, entry);
  }

  const first = timetable.from;
  const year = Number(first.slice(0, 4));
  const month = Number(first.slice(5, 7));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  // 0 = Sunday, matching every other weekday in this codebase.
  const leading = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();

  return (
    <Panel>
      <div className="grid grid-cols-7 border-b" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}>
        {["S", "M", "T", "W", "T", "F", "S"].map((letter, index) => (
          <span key={index} className="py-2 text-center text-[13px] font-semibold" style={{ color: "var(--ac-ink-3)" }}>
            {letter}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {Array.from({ length: leading }, (_, index) => (
          <span key={`pad-${index}`} aria-hidden className="min-h-16 border-b border-r" style={{ borderColor: "var(--ac-line)" }} />
        ))}
        {Array.from({ length: daysInMonth }, (_, index) => {
          const date = `${first.slice(0, 7)}-${String(index + 1).padStart(2, "0")}`;
          const entry = counts.get(date);
          return (
            <Link
              key={date}
              href={onDate(date)}
              className="tu-row-link flex min-h-16 min-w-0 flex-col items-center gap-1.5 border-b border-r py-2"
              style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink)" }}
            >
              <span className="tu-fig text-[13px]">{index + 1}</span>
              {entry ? (
                <span
                  className="tu-fig grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[12px] font-semibold leading-none"
                  style={{
                    background: entry.clash ? "var(--ac-danger)" : "var(--ac-navy-900)",
                    color: "var(--ac-ink-on-fill)",
                  }}
                >
                  {entry.total}
                </span>
              ) : (
                <span className="sr-only">No classes</span>
              )}
            </Link>
          );
        })}
      </div>
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* The surface                                                                */
/* -------------------------------------------------------------------------- */

export function TimetableView({ timetable, view, on }: { timetable: Timetable; view: View; on: string }) {
  const router = useRouter();
  const refresh = () => router.refresh();

  // Built here rather than passed in: a function is not serialisable across
  // the server/client boundary, and the only inputs are the two props above.
  const hrefFor = (next: { view?: View; on?: string }) =>
    `/tutor/schedule?view=${next.view ?? view}&on=${next.on ?? on}`;

  const days = new Map<string, TimetableClass[]>();
  for (const klass of timetable.classes) {
    const bucket = days.get(klass.date);
    if (bucket) bucket.push(klass);
    else days.set(klass.date, [klass]);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        {/* The same sunk track as the sub-nav, so a view reads as a tab, not a button. */}
        <nav aria-label="Range" className="min-w-0">
          <div className="flex gap-1 rounded-[calc(var(--ac-radius-sm)+4px)] p-1" style={{ background: "var(--ac-surface-2)" }}>
            {(["day", "week", "month"] as View[]).map((option) => (
              <Link
                key={option}
                href={hrefFor({ view: option })}
                aria-current={view === option ? "page" : undefined}
                className="tu-row-link inline-flex min-h-10 items-center justify-center rounded-[var(--ac-radius-sm)] px-4 text-[14px] font-semibold capitalize"
                style={
                  view === option
                    ? { background: "var(--ac-surface)", color: "var(--ac-navy-900)", boxShadow: "var(--tu-shadow-1), inset 0 -2px 0 var(--ac-navy-900)" }
                    : { color: "var(--ac-ink-2)" }
                }
              >
                {option}
              </Link>
            ))}
          </div>
        </nav>

        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[13px]" style={{ color: "var(--ac-ink-2)" }}>
          <span className="tu-fig">
            {timetable.from === timetable.to ? timetable.from : `${timetable.from} → ${timetable.to}`}
          </span>
          <span style={{ color: "var(--ac-ink-3)" }}>{timetable.zone.replace("_", " ")}</span>
        </p>
      </div>

      {timetable.clashing.length > 0 && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-[var(--ac-radius)] border px-4 py-3"
          style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0">
            {timetable.clashing.length} {timetable.clashing.length === 1 ? "class overlaps" : "classes overlap"} another
            in this range. Move one of each pair — back-to-back is fine, overlapping is not.
          </span>
        </p>
      )}

      {view === "month" ? (
        <MonthGrid timetable={timetable} onDate={(date) => hrefFor({ view: "day", on: date })} />
      ) : days.size === 0 ? (
        <EmptyInvite
          title="Nothing booked in this range"
          action={
            <div className="flex flex-wrap gap-2">
              <Link href="/tutor/schedule?book=open#schedule-class" {...tutorButton("primary")}>
                Schedule a class
              </Link>
              <Link href="/tutor/availability" {...tutorButton("ghost")}>
                Set your availability
              </Link>
            </div>
          }
        >
          Book a class with one of your students from <strong>Schedule a class</strong> above — once, or the same time
          every week. Setting your teaching hours also lets families book themselves in.
        </EmptyInvite>
      ) : (
        [...days.entries()].map(([date, classes]) => (
          <Section
            key={date}
            label={<span className="tu-fig">{date}</span>}
            action={
              <span className="tu-fig text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                {classes.length} {classes.length === 1 ? "class" : "classes"}
              </span>
            }
          >
            <Panel>
              <ul>
                {classes.map((klass, index) => (
                  <li
                    key={klass.id}
                    className={index > 0 ? "border-t" : undefined}
                    style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                  >
                    <Spine state={spineOf(klass)} className="pl-0">
                      <ClassBlock klass={klass} zone={timetable.zone} onChanged={refresh} />
                    </Spine>
                  </li>
                ))}
              </ul>
            </Panel>
          </Section>
        ))
      )}

      <nav aria-label="Move the range" className="flex flex-wrap justify-between gap-2">
        <Link href={hrefFor({ on: shift(on, view, -1) })} {...tutorButton()}>
          <ChevronLeft className="size-4" aria-hidden /> Previous {view}
        </Link>
        <Link href={hrefFor({ on: today() })} {...tutorButton()}>
          Today
        </Link>
        <Link href={hrefFor({ on: shift(on, view, 1) })} {...tutorButton()}>
          Next {view} <ChevronRight className="size-4" aria-hidden />
        </Link>
      </nav>
    </div>
  );
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Step a `YYYY-MM-DD` by one day, week or month. */
function shift(date: string, view: View, direction: 1 | -1): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  if (view === "month") {
    return new Date(Date.UTC(year, month - 1 + direction, 1)).toISOString().slice(0, 10);
  }
  const step = view === "week" ? 7 : 1;
  return new Date(Date.UTC(year, month - 1, day + step * direction)).toISOString().slice(0, 10);
}
