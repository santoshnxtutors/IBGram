"use client";

/**
 * Book a free demo (studentplan.md §S3).
 *
 * One submit, and the server decides between two outcomes:
 *
 *   - **Booked.** The time is inside one of the tutor's real
 *     `TutorAvailability` windows, nothing else holds it, and the tutor has a
 *     login. `bookDemo` writes the demo, its class and the Studio room, and the
 *     sheet becomes the confirmation: the classroom link, and an .ics file for
 *     whatever calendar the family keeps.
 *   - **A request.** A time `bookDemo` cannot confirm on its own goes down the
 *     path that already existed — `createBooking`, the same endpoint and
 *     payload — and the sentence afterwards says who confirms it.
 *
 * The tutor's weekly windows are on screen, each in ITS OWN zone, because
 * `TutorAvailability.timezone` is a real column and a tutor abroad is not a
 * hypothetical. They are still not turned into bookable instants here: that
 * needs week-by-week zone arithmetic, and a slot computed an hour out sends a
 * family to an empty room. The time is typed, and the server judges it against
 * the same windows with `checkBooking`.
 *
 * The sheet is a native `<dialog>` opened with `showModal()`, which gives the
 * focus trap, Escape and the inert page behind it for free (designstudent.md
 * F11). It docks to the bottom on a phone and sits centred on a desktop.
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { InlineError, Toast, studentButton } from "@/components/student";
import { createBooking } from "@/lib/bookings/api";
import { MINOR_CONSENT_STATEMENT } from "@/lib/student/privacy";
import type { AvailabilitySlot } from "@/lib/student/tutor-filters";

import { bookDemo, type DemoBookingReply } from "../actions";
import { demoInvite } from "@/lib/booking/demo-calendar";
import { WhenLocal } from "./viewer-clock";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** The edge colour comes from theme.css (3:1 for inputs), so it is not set here. */
const FIELD = "min-h-11 w-full min-w-0 rounded-[var(--ac-radius-sm)] border px-3 outline-none";

const fieldStyle = {
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;

const LABEL = "block font-semibold";

/** A sheet's two layers, shared with "More filters": docked to the bottom on a phone, centred above. */
export const SHEET_DIALOG =
  "m-0 mt-auto max-h-[92dvh] w-full max-w-full border-0 bg-transparent p-0 backdrop:bg-[rgba(11,21,48,0.55)] sm:m-auto sm:max-w-md";
export const SHEET_CARD =
  "st-rise max-h-[92dvh] overflow-y-auto rounded-t-[var(--ac-radius)] px-5 pt-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:rounded-[var(--ac-radius)] sm:p-6";
export const SHEET_CARD_STYLE = {
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  boxShadow: "var(--st-shadow-sheet)",
} as const;

/**
 * A modal sheet: a native `<dialog>` shown with `showModal()`.
 *
 * Mounted only while open, so opening is the mount and closing is the parent
 * unmounting it. `close()` in the cleanup is what hands focus back to the
 * button that opened it. Escape and a tap on the backdrop call `onClose`.
 *
 * `[data-autofocus]` names the control to start on: React's `autoFocus` fires
 * before `showModal()`, while the dialog is still closed, so it would land on
 * nothing and the browser would pick the first control instead.
 */
export function Sheet({
  labelledBy,
  onClose,
  children,
}: {
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Where the press began. A drag that starts in a field and ends on the
  // backdrop also clicks the dialog itself, and must not throw away the form.
  const pressedBackdrop = useRef(false);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) {
      // jsdom has no showModal; a real browser always does.
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === "function") dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      // Escape and the cleanup both end in `close`. StrictMode's dev remount
      // reopens the dialog before that event lands, so only a dialog that is
      // still shut counts as closed.
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      // The card fills the dialog box, so a press that lands on the box
      // itself landed on the backdrop.
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget) onClose();
      }}
      className={SHEET_DIALOG}
    >
      <div className={SHEET_CARD} style={SHEET_CARD_STYLE}>
        {children}
      </div>
    </dialog>
  );
}

export type BookTarget = {
  tutorId: string;
  tutorName: string;
  subjects: readonly string[];
  defaultSubject?: string | null;
  availability: readonly AvailabilitySlot[];
};

type Booked = Extract<DemoBookingReply, { kind: "booked" }> & {
  /** Read once, when the booking landed: the clock `WhenLocal` dates against. */
  now: number;
  calendarHref: string;
};

/** The tutor's weekly windows, grouped by day, each labelled with its own zone. */
function windows(slots: readonly AvailabilitySlot[]): string[] {
  const byDay = new Map<number, string[]>();
  for (const slot of slots) {
    if (slot.isActive === false) continue;
    const day = slot.dayOfWeek;
    const zone = slot.timezone?.split("/").pop()?.replace(/_/g, " ") ?? "";
    const text = `${slot.startTime}–${slot.endTime}${zone ? ` ${zone} time` : ""}`;
    byDay.set(day, [...(byDay.get(day) ?? []), text]);
  }

  return [...byDay.entries()]
    .sort(([a], [b]) => a - b)
    .map(([day, times]) => `${DAY_NAMES[day] ?? "—"} ${times.join(", ")}`);
}

/**
 * The one interactive leaf on an otherwise server-rendered directory row.
 *
 * The row — name, subjects, rate, city, shortlist link — is HTML off the
 * server. This is the only part of it that needs a browser, so it is the only
 * part that ships to one.
 */
export function BookButton({
  target,
  label = "Book a demo",
  tone = "primary",
  className,
}: {
  target: BookTarget;
  label?: string;
  tone?: "primary" | "ghost";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} {...studentButton(tone, className)}>
        {label}
      </button>
      {open && (
        <BookDemoSheet
          target={target}
          onClose={() => setOpen(false)}
          onBooked={(message) => {
            setOpen(false);
            setDone(message);
          }}
        />
      )}
      {done && <Toast message={done} tone="ok" onDone={() => setDone(null)} />}
    </>
  );
}

/**
 * `onBooked` is the request outcome only, and its callers close the sheet and
 * toast the sentence. A booked demo stays on screen instead: the classroom link
 * is the thing the family needs, and a toast cannot hold one.
 */
export function BookDemoSheet({
  target,
  onClose,
  onBooked,
}: {
  target: BookTarget;
  onClose: () => void;
  onBooked: (message: string) => void;
}) {
  const [subject, setSubject] = useState(target.defaultSubject ?? target.subjects[0] ?? "");
  const [when, setWhen] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [booked, setBooked] = useState<Booked | null>(null);
  // Phase 14: shown once the server says this student is under 18 with no
  // parent or guardian agreement on record.
  const [guardianAsk, setGuardianAsk] = useState(false);
  const [guardianEmail, setGuardianEmail] = useState("");
  const [guardianConsent, setGuardianConsent] = useState(false);

  const hours = windows(target.availability);
  const first = target.tutorName.split(" ")[0] || target.tutorName;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!subject.trim() || !when) {
      setError("Please choose a subject and a date and time.");
      return;
    }
    if (new Date(when).getTime() < Date.now()) {
      setError("Please pick a time in the future.");
      return;
    }

    const request = {
      tutorId: target.tutorId,
      subject: subject.trim(),
      // The field is local to the browser; the server stores UTC.
      scheduledAt: new Date(when).toISOString(),
      notes,
    };

    setBusy(true);
    try {
      const reply = await bookDemo(guardianAsk ? { ...request, guardianEmail, guardianConsent } : request);
      if (reply.kind === "refused") {
        if (reply.guardian) setGuardianAsk(true);
        setError(reply.message);
        return;
      }
      if (reply.kind === "booked") {
        const invite = demoInvite({
          uid: reply.sessionId,
          title: `Free demo: ${reply.subject} with ${target.tutorName}`,
          startsAt: new Date(reply.startsAt),
          minutes: reply.minutes,
          url: new URL(reply.studioHref, window.location.origin).toString(),
          now: new Date(),
        });
        setBooked({
          ...reply,
          now: Date.now(),
          calendarHref: `data:text/calendar;charset=utf-8,${encodeURIComponent(invite)}`,
        });
        return;
      }
      await createBooking(request);
      onBooked(reply.message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not book the demo.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet labelledBy="book-demo-title" onClose={onClose}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="book-demo-title"
            className="st-display text-[1.375rem] font-bold leading-tight"
            style={{ color: "var(--ac-navy-900)" }}
          >
            {booked ? "Demo booked" : "Book a free demo"}
          </h2>
          <p className="mt-1 min-w-0 break-words" style={{ color: "var(--ac-ink-2)" }}>
            with {target.tutorName}
          </p>
        </div>
        <button type="button" onClick={onClose} {...studentButton("ghost", "shrink-0 px-3")}>
          {booked ? "Done" : "Close"}
        </button>
      </div>

      {booked ? (
        <div className="mt-5 flex flex-col gap-4">
          <p role="status">{booked.message}</p>
          <p
            className="ac-num rounded-[var(--ac-radius-sm)] px-4 py-3 font-semibold"
            style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-900)" }}
          >
            <WhenLocal at={booked.startsAt} now={booked.now} full />
          </p>
          <a href={booked.studioHref} autoFocus {...studentButton("primary", "w-full")}>
            Open your classroom
          </a>
          <a href={booked.calendarHref} download="ibgram-demo.ics" {...studentButton("ghost", "w-full")}>
            Add to calendar
          </a>
          <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            It&apos;s on your timetable with the same link, and {first} knows.
          </p>
        </div>
      ) : (
        <>
          {error && <InlineError className="mt-4">{error}</InlineError>}

          <form onSubmit={submit} className="mt-5 flex flex-col gap-5">
            <div className="min-w-0">
              <label htmlFor="demo-subject" className={LABEL}>
                Subject
              </label>
              <input
                id="demo-subject"
                list="demo-subjects"
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                placeholder="e.g. IB Maths AA HL"
                required
                data-autofocus
                className={`mt-1.5 ${FIELD}`}
                style={fieldStyle}
              />
              <datalist id="demo-subjects">
                {target.subjects.map((entry) => (
                  <option key={entry} value={entry} />
                ))}
              </datalist>
            </div>

            <div className="min-w-0">
              <label htmlFor="demo-when" className={LABEL}>
                Date and time
              </label>
              <input
                id="demo-when"
                type="datetime-local"
                value={when}
                onChange={(event) => setWhen(event.target.value)}
                required
                aria-describedby={hours.length ? "demo-hours" : undefined}
                className={`ac-num mt-1.5 ${FIELD}`}
                style={fieldStyle}
              />
              {hours.length > 0 && (
                <div
                  id="demo-hours"
                  className="mt-2.5 min-w-0 rounded-[var(--ac-radius-sm)] px-4 py-3"
                  style={{ background: "var(--ac-surface-2)" }}
                >
                  <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                    {first} usually teaches at these times. Pick one inside them and the demo is booked
                    straight away.
                  </p>
                  <ul className="mt-1.5 flex flex-col gap-0.5">
                    {hours.map((line) => (
                      <li
                        key={line}
                        className="ac-num min-w-0 text-[length:var(--ac-text-sm)] font-semibold"
                        style={{ color: "var(--ac-ink)" }}
                      >
                        {line}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="min-w-0">
              <label htmlFor="demo-notes" className={LABEL}>
                Anything your tutor should know
              </label>
              <textarea
                id="demo-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="Your grade, and the topics you are stuck on"
                className="mt-1.5 min-h-[88px] w-full min-w-0 resize-none rounded-[var(--ac-radius-sm)] border p-3 outline-none"
                style={fieldStyle}
              />
            </div>

            {guardianAsk && (
              <fieldset
                className="flex min-w-0 flex-col gap-3 rounded-[var(--ac-radius-sm)] border p-4"
                style={{ borderColor: "var(--ac-line-strong)" }}
              >
                <legend className="px-1 font-semibold">Parent or guardian</legend>
                <div className="min-w-0">
                  <label htmlFor="demo-guardian-email" className={LABEL}>
                    Their email address
                  </label>
                  <input
                    id="demo-guardian-email"
                    type="email"
                    value={guardianEmail}
                    onChange={(event) => setGuardianEmail(event.target.value)}
                    required
                    autoComplete="off"
                    maxLength={200}
                    placeholder="parent@example.com"
                    className={`mt-1.5 ${FIELD}`}
                    style={fieldStyle}
                  />
                </div>
                <label className="flex min-w-0 items-start gap-3" style={{ color: "var(--ac-ink-2)" }}>
                  <input
                    type="checkbox"
                    checked={guardianConsent}
                    onChange={(event) => setGuardianConsent(event.target.checked)}
                    required
                    className="mt-0.5 size-5 shrink-0"
                    style={{ accentColor: "var(--ac-navy-500)" }}
                  />
                  <span className="min-w-0 text-[length:var(--ac-text-sm)]">{MINOR_CONSENT_STATEMENT}</span>
                </label>
              </fieldset>
            )}

            <div className="flex flex-col gap-2.5">
              <button type="submit" disabled={busy} {...studentButton("primary", "w-full")}>
                {busy ? "Booking…" : "Book the demo"}
              </button>
              <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                Free, and no card needed. Any other time goes to {first} as a request. If they
                haven&apos;t set up their dashboard yet, our team confirms the time with you.
              </p>
            </div>
          </form>
        </>
      )}
    </Sheet>
  );
}
