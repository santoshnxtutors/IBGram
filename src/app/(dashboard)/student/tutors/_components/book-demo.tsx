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
 * ponytail: no focus trap. `role="dialog"`, `aria-modal`, a labelled heading,
 * Escape and an autofocused first control — the keyboard-accessible minimum. A
 * trap belongs in the shared component set, not in one route's sheet.
 */

import { useState } from "react";

import { Panel, Toast, studentButton } from "@/components/student";
import { createBooking } from "@/lib/bookings/api";
import { MINOR_CONSENT_STATEMENT } from "@/lib/student/privacy";
import type { AvailabilitySlot } from "@/lib/student/tutor-filters";

import { bookDemo, type DemoBookingReply } from "../actions";
import { demoInvite } from "@/lib/booking/demo-calendar";
import { WhenLocal } from "./viewer-clock";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const FIELD =
  "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 outline-none focus:border-[var(--ac-azure-500)]";

const fieldStyle = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;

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
}: {
  target: BookTarget;
  label?: string;
  tone?: "primary" | "ghost";
}) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} {...studentButton(tone)}>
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
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto p-0 sm:items-center sm:p-4"
      style={{ background: "color-mix(in srgb, var(--ac-ink) 55%, transparent)" }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="book-demo-title"
        tabIndex={-1}
        className="w-full sm:max-w-md"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      >
        <Panel className="rounded-b-none p-5 sm:rounded-[var(--ac-radius)]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                id="book-demo-title"
                className="text-[length:var(--ac-text-student-title)] font-semibold"
                style={{ color: "var(--ac-navy-700)" }}
              >
                {booked ? "Demo booked" : "Book a free demo"}
              </h2>
              <p className="mt-0.5 min-w-0 truncate" style={{ color: "var(--ac-ink-2)" }}>
                with {target.tutorName}
              </p>
            </div>
            <button type="button" onClick={onClose} {...studentButton("ghost", "shrink-0 px-3")}>
              {booked ? "Done" : "Close"}
            </button>
          </div>

          {booked ? (
            <div className="mt-4 flex flex-col gap-4">
              <p role="status" style={{ color: "var(--ac-ink)" }}>
                {booked.message}
              </p>
              <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                <WhenLocal at={booked.startsAt} now={booked.now} full />
              </p>
              <a href={booked.studioHref} autoFocus {...studentButton("primary", "w-full")}>
                Open your classroom
              </a>
              <a href={booked.calendarHref} download="ibgram-demo.ics" {...studentButton("ghost", "w-full")}>
                Add to calendar
              </a>
              <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                It is on your schedule with the same link, and {first} has been told.
              </p>
            </div>
          ) : (
            <>
              {error && (
                <p
                  role="alert"
                  className="mt-4 rounded-[var(--ac-radius-sm)] border px-3 py-2"
                  style={{ borderColor: "var(--ac-danger)", color: "var(--ac-danger)" }}
                >
                  {error}
                </p>
              )}

              <form onSubmit={submit} className="mt-4 flex flex-col gap-4">
                <div>
                  <label htmlFor="demo-subject" className="ac-section">
                    SUBJECT
                  </label>
                  <input
                    id="demo-subject"
                    list="demo-subjects"
                    value={subject}
                    onChange={(event) => setSubject(event.target.value)}
                    placeholder="e.g. IB Maths AA HL"
                    required
                    autoFocus
                    className={`mt-1.5 ${FIELD}`}
                    style={fieldStyle}
                  />
                  <datalist id="demo-subjects">
                    {target.subjects.map((entry) => (
                      <option key={entry} value={entry} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label htmlFor="demo-when" className="ac-section">
                    DATE AND TIME
                  </label>
                  <input
                    id="demo-when"
                    type="datetime-local"
                    value={when}
                    onChange={(event) => setWhen(event.target.value)}
                    required
                    aria-describedby={hours.length ? "demo-hours" : undefined}
                    className={`mt-1.5 ${FIELD}`}
                    style={fieldStyle}
                  />
                  {hours.length > 0 && (
                    <div id="demo-hours" className="mt-2 min-w-0">
                      <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                        {first} teaches at these times. A time inside them is booked straight away:
                      </p>
                      <ul className="mt-1 flex flex-col gap-0.5">
                        {hours.map((line) => (
                          <li
                            key={line}
                            className="min-w-0 truncate text-[length:var(--ac-text-sm)]"
                            style={{ color: "var(--ac-ink-2)" }}
                          >
                            {line}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="demo-notes" className="ac-section">
                    ANYTHING THE TUTOR SHOULD KNOW
                  </label>
                  <textarea
                    id="demo-notes"
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    placeholder="Your grade, and the topics you are stuck on"
                    className="mt-1.5 min-h-[88px] w-full resize-none rounded-[var(--ac-radius-sm)] border p-3 outline-none focus:border-[var(--ac-azure-500)]"
                    style={fieldStyle}
                  />
                </div>

                {guardianAsk && (
                  <fieldset
                    className="flex min-w-0 flex-col gap-3 rounded-[var(--ac-radius-sm)] border p-3"
                    style={{ borderColor: "var(--ac-line-strong)" }}
                  >
                    <legend className="ac-section px-1">PARENT OR GUARDIAN</legend>
                    <div>
                      <label htmlFor="demo-guardian-email" className="font-semibold" style={{ color: "var(--ac-ink)" }}>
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

                <button type="submit" disabled={busy} {...studentButton("primary", "w-full")}>
                  {busy ? "Booking…" : "Book the demo"}
                </button>
                <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                  Free, and no card is needed. Any other time goes to {first} as a request, and if they
                  have not set up their dashboard yet, our team confirms it with you.
                </p>
              </form>
            </>
          )}
        </Panel>
      </div>
    </div>
  );
}
