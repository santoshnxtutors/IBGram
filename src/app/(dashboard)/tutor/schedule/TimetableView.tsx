"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CalendarClock, ExternalLink, Video, XCircle } from "lucide-react";

import { EmptyInvite, InlineError, Panel, Section, Spine, StatusDot, tutorButton } from "@/components/tutor";
import { cancelledByLabel } from "@/lib/tutor/class-facts";
import { cn } from "@/lib/utils";

import { cancelSessionAction, quoteSessionCancellationAction, rescheduleSessionAction } from "../_lib/t3-actions";
import type { Timetable, TimetableClass } from "../_lib/t3-data";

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
 * cancellation charges a family and takes the tutor's pay for that hour, so it
 * asks who cancelled, shows what it costs, and only then offers the button.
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

const field = "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-sm)]";
const fieldStyle = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

/* -------------------------------------------------------------------------- */
/* Move                                                                       */
/* -------------------------------------------------------------------------- */

function MoveForm({ klass, zone, onDone }: { klass: TimetableClass; zone: string; onDone: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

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
    <form action={submit} className="mt-3 rounded-[var(--ac-radius)] border p-3" style={{ borderColor: "var(--ac-line-strong)" }}>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3">
        <div className="min-w-0">
          <label htmlFor={`move-date-${klass.id}`} className="ac-section mb-1 block">
            New date
          </label>
          <input id={`move-date-${klass.id}`} name="date" type="date" required defaultValue={klass.date} className={field} style={fieldStyle} />
        </div>
        <div className="min-w-0">
          <label htmlFor={`move-time-${klass.id}`} className="ac-section mb-1 block">
            New time
          </label>
          <input id={`move-time-${klass.id}`} name="time" type="time" required defaultValue={klass.clock.split("–")[0]} className={field} style={fieldStyle} />
        </div>
        <div className="col-span-2 min-w-0">
          <label htmlFor={`move-why-${klass.id}`} className="ac-section mb-1 block">
            Why it is moving — the family sees this
          </label>
          <input id={`move-why-${klass.id}`} name="reason" required minLength={5} maxLength={500} placeholder="Clashes with a school exam" className={field} style={fieldStyle} />
        </div>
      </div>

      <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        Times are in {zone.replace("_", " ")}. The old slot frees up at once and the family is told straight away. No
        fee either way — moving a class is not cancelling it.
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
  const [reason, setReason] = useState<"tutor" | "student" | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<string | null>(null);

  function ask(who: "tutor" | "student") {
    setError(null);
    setReason(who);
    setQuote(null);
    start(async () => {
      const form = new FormData();
      form.set("sessionId", klass.id);
      form.set("cancelledBy", who);
      const result = await quoteSessionCancellationAction(form);
      if (result.ok) setQuote(result);
      else setError(result.error);
    });
  }

  function confirm(formData: FormData) {
    if (!quote || !reason) return;
    setError(null);
    start(async () => {
      formData.set("sessionId", klass.id);
      formData.set("cancelledBy", reason);
      formData.set("quotedAt", quote.quotedAt);
      formData.set("fee", quote.fee);
      const result = await cancelSessionAction(formData);
      if (result.ok) onDone();
      else setError(result.error);
    });
  }

  return (
    <div className="mt-3 rounded-[var(--ac-radius)] border p-3" style={{ borderColor: "var(--ac-danger)" }}>
      <p className="ac-section">Who is cancelling?</p>
      <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {(
          [
            { who: "tutor" as const, label: "I have to cancel" },
            { who: "student" as const, label: "The family cancelled" },
          ]
        ).map((option) => (
          <button
            key={option.who}
            type="button"
            disabled={pending}
            onClick={() => ask(option.who)}
            aria-pressed={reason === option.who}
            className={cn(
              "inline-flex min-h-11 items-center justify-center rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold",
            )}
            style={
              reason === option.who
                ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                : { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }
            }
          >
            {option.label}
          </button>
        ))}
      </div>

      {pending && !quote && reason && (
        <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }} role="status">
          Working out what this costs…
        </p>
      )}

      {quote && (
        <form action={confirm} className="mt-3">
          {/* The pay effect, BEFORE the button — the whole point of the step. */}
          <ul
            className="rounded-[var(--ac-radius-sm)] border px-3 py-2.5"
            style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
          >
            {quote.lines.map((line) => (
              <li key={line} className="py-0.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
                {line}
              </li>
            ))}
          </ul>

          <label htmlFor={`cancel-why-${klass.id}`} className="ac-section mb-1 mt-3 block">
            Why — the family sees this
          </label>
          <input
            id={`cancel-why-${klass.id}`}
            name="reason"
            required
            minLength={5}
            maxLength={500}
            placeholder="Unwell, cannot teach today"
            className={field}
            style={fieldStyle}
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
    <div className="px-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="ac-num shrink-0 tabular-nums font-semibold" style={{ color: "var(--ac-ink)" }}>
              {klass.clock}
            </span>
            <span className="min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
              {klass.subject}
            </span>
          </span>
          <span className="mt-0.5 block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            {klass.studentName} · {klass.mode === "online" ? "Online" : "In person"} · {klass.currency} {klass.value}
            {klass.hasNote ? " · note written" : ""}
          </span>
          {klass.theirTime && (
            <span className="mt-0.5 block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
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
          className="mt-2 flex items-start gap-1.5 rounded-[var(--ac-radius-sm)] px-2 py-1.5 text-[length:var(--ac-text-sm)]"
          style={{ background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0">{klass.clashes.join(" ")}</span>
        </p>
      )}

      <div className="mt-2.5 flex flex-wrap gap-2">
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
          <span key={index} className="ac-section py-1.5 text-center">
            {letter}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {Array.from({ length: leading }, (_, index) => (
          <span key={`pad-${index}`} aria-hidden className="min-h-[58px] border-b border-r" style={{ borderColor: "var(--ac-line)" }} />
        ))}
        {Array.from({ length: daysInMonth }, (_, index) => {
          const date = `${first.slice(0, 7)}-${String(index + 1).padStart(2, "0")}`;
          const entry = counts.get(date);
          return (
            <Link
              key={date}
              href={onDate(date)}
              className="flex min-h-[58px] flex-col items-center gap-1 border-b border-r py-1.5 transition-colors"
              style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink)" }}
            >
              <span className="ac-num tabular-nums text-[length:var(--ac-text-sm)]">{index + 1}</span>
              {entry ? (
                <span
                  className="ac-num rounded-full px-1.5 text-[11px] font-semibold leading-[17px]"
                  style={{
                    background: entry.clash ? "var(--ac-danger)" : "var(--ac-navy-500)",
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
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <nav aria-label="Range" className="flex gap-1">
          {(["day", "week", "month"] as View[]).map((option) => (
            <Link
              key={option}
              href={hrefFor({ view: option })}
              aria-current={view === option ? "page" : undefined}
              className="inline-flex min-h-11 items-center rounded-[var(--ac-radius-sm)] border px-3.5 text-[length:var(--ac-text-sm)] font-semibold capitalize"
              style={
                view === option
                  ? { background: "var(--ac-navy-500)", borderColor: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                  : { background: "var(--ac-surface)", borderColor: "var(--ac-line)", color: "var(--ac-ink-2)" }
              }
            >
              {option}
            </Link>
          ))}
        </nav>

        <p className="ac-num tabular-nums text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          {timetable.from === timetable.to ? timetable.from : `${timetable.from} → ${timetable.to}`}
          <span className="ml-2" style={{ color: "var(--ac-ink-3)" }}>
            {timetable.zone.replace("_", " ")}
          </span>
        </p>
      </div>

      {timetable.clashing.length > 0 && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-[var(--ac-radius)] border px-3 py-2.5 text-[length:var(--ac-text-sm)]"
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
            <Link href="/tutor/availability" {...tutorButton("primary")}>
              Set your availability
            </Link>
          }
        >
          An empty week usually means students cannot see when you are free. Set your teaching hours and they can book
          themselves in, without anybody at IB Gram arranging it.
        </EmptyInvite>
      ) : (
        [...days.entries()].map(([date, classes]) => (
          <Section key={date} label={date}>
            <Panel>
              <ul>
                {classes.map((klass, index) => (
                  <li
                    key={klass.id}
                    className={index > 0 ? "border-t" : undefined}
                    style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                  >
                    <Spine state={spineOf(klass)}>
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
          ← Previous {view}
        </Link>
        <Link href={hrefFor({ on: today() })} {...tutorButton()}>
          Today
        </Link>
        <Link href={hrefFor({ on: shift(on, view, 1) })} {...tutorButton()}>
          Next {view} →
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
