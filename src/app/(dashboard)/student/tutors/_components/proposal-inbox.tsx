"use client";

/**
 * A tutor's pitch, and the three answers to it (studentplan.md §S3).
 *
 * ## Why this is not `proposal-actions.tsx`
 *
 * That file answers a `DemoRequest` — a demo the family asked for, one time,
 * no pitch, no rate. This one answers a `TutorProposal`: a tutor wrote why they
 * would be right for this child, named a rate and offered two or three times.
 * The answers are different answers. Booking here means naming ONE of the
 * offered times, which is why there is a button per time rather than a booking
 * sheet with a calendar in it: the tutor already said when they are free, and
 * asking again would throw that away.
 *
 * ## Nothing here decides anything
 *
 * `proposalActions()` says which verbs are legal and the sentence for why not;
 * `futureSlots()` says which times are still answerable. The server action
 * re-asks both questions against the row as the database holds it, so the
 * screen and the write cannot disagree.
 *
 * ## The two panels are `<details>`, not a modal
 *
 * A decline needs a reason and a reply needs a sentence, and both are native:
 * `<details>` opens with the keyboard, needs no state, and traps nothing. The
 * forms are uncontrolled and read with `FormData` — a controlled textarea here
 * would re-render the whole list on every keystroke.
 *
 * ## The times appear once
 *
 * While a proposal can be booked, each offered time IS a Book button, named
 * with the time it books. Once it cannot, the same times show as chips, so the
 * family can still see what was offered.
 */

import { useState } from "react";

import { ProposalCard, StatusDot, Toast, studentButton } from "@/components/student";
import {
  STATE_LABELS,
  declineReasons,
  effectiveState,
  futureSlots,
  isTerminal,
  proposalActions,
  type ProposalState,
  type TutorPitch,
} from "@/lib/student/proposals";

import { answerTutorProposal, type ProposalAnswer } from "../actions";
import { WhenLocal } from "./viewer-clock";

/** The dot beside a state. Never colour alone — the word is always there. */
const STATE_TONE: Record<ProposalState, "idle" | "info" | "ok" | "warn" | "danger"> = {
  sent: "warn",
  viewed: "warn",
  replied: "info",
  booked: "ok",
  declined: "idle",
  withdrawn: "idle",
  expired: "idle",
};

/** The edge colour comes from theme.css (3:1 for inputs), so it is not set here. */
const FIELD = "mt-1.5 block w-full min-w-0 rounded-[var(--ac-radius-sm)] border px-3 py-2.5 outline-none";

const FIELD_STYLE = {
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
};

/** The well an open Reply or Decline panel sits in. */
const PANEL = "mt-2 min-w-0 rounded-[var(--ac-radius-sm)] p-4";

/** A `<summary>` styled as a button. `list-none` kills the disclosure triangle. */
function Disclosure({ label }: { label: string }) {
  const button = studentButton("ghost");
  return (
    <summary
      className={`${button.className} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
      style={button.style}
    >
      {label}
    </summary>
  );
}

/**
 * Past this many characters a pitch is cut to three lines with "Read more".
 *
 * ponytail: a length, not a measured overflow, so a pitch just past it on a
 * wide screen offers a "Read more" that reveals little. Measure with a
 * ResizeObserver if that ever reads as broken.
 */
const CLAMP_AT = 160;

/**
 * The pitch, three lines at most until asked for the rest.
 *
 * A button rather than a `<details>`: the card sets its message inside a
 * `<p>`, where only phrasing content is valid, and the clamp is visual only —
 * a screen reader reads the whole pitch either way.
 */
function Pitch({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > CLAMP_AT;

  return (
    <span className="block min-w-0">
      <span
        className={`block whitespace-pre-line ${long && !open ? "line-clamp-3" : ""}`}
        style={{ color: "var(--ac-ink)" }}
      >
        {text}
      </span>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          {...studentButton("quiet")}
        >
          {open ? "Show less" : "Read more"}
        </button>
      )}
    </span>
  );
}

export function ProposalInbox({
  proposals,
  photos,
  now,
}: {
  proposals: TutorPitch[];
  /** Tutor photos by tutor id, from the directory. Initials where there is none. */
  photos?: Record<string, string | null>;
  now: number;
}) {
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; ok: boolean } | null>(null);

  const run = async (
    panel: HTMLDetailsElement | null,
    proposalId: string,
    answer: ProposalAnswer,
    extra?: { slot?: string; reasonCode?: string; message?: string },
  ) => {
    setBusy(true);
    const reply = await answerTutorProposal({ proposalId, answer, ...extra });
    setBusy(false);
    // Only on success: a refused decline leaves the reason the student chose on
    // screen, so they can read why it was refused and send the same one again.
    if (reply.ok && panel) panel.open = false;
    setToast({ message: reply.message, ok: reply.ok });
  };

  return (
    <div className="flex flex-col gap-4">
      {proposals.map((pitch) => {
        const state = effectiveState(pitch, now);
        const actions = proposalActions(pitch, now);
        const allowed = (answer: ProposalAnswer) =>
          actions.find((entry) => entry.action === answer)?.allowed ?? false;
        const slots = futureSlots(pitch, now);

        // One line per distinct reason rather than one per button: the blocked
        // verbs almost always share a cause, and three copies of "This proposal
        // is booked" is noise a student has to read past.
        const blocked = [
          ...new Set(
            actions
              .filter((entry) => entry.scope === "proposal" && !entry.allowed && entry.reason)
              .map((entry) => entry.reason as string),
          ),
        ];

        const bookable = allowed("book") && slots.length > 0;
        const first = pitch.tutorName.split(" ")[0] || pitch.tutorName;

        return (
          <ProposalCard
            key={pitch.id}
            tutorName={pitch.tutorName}
            tutorPhotoUrl={photos?.[pitch.tutorId]}
            subject={pitch.request.subject ?? undefined}
            rate={pitch.rate}
            currency={pitch.currency}
            when={<StatusDot tone={STATE_TONE[state]} label={STATE_LABELS[state]} />}
            message={
              <span className="flex min-w-0 flex-col gap-2.5">
                <Pitch text={pitch.pitch} />

                {!bookable && slots.length > 0 && (
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                      Times offered
                    </span>
                    {slots.map((slot) => (
                      <span
                        key={slot.toISOString()}
                        className="ac-num inline-flex min-h-7 items-center rounded-full px-3 text-[length:var(--ac-text-sm)] font-semibold"
                        style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" }}
                      >
                        <WhenLocal at={slot.toISOString()} now={now} sentence />
                      </span>
                    ))}
                  </span>
                )}

                {/* Quoted back, because this is what the tutor was told. */}
                {state === "declined" && pitch.declineReason && (
                  <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                    You declined this: {pitch.declineReason.toLowerCase()}.
                  </span>
                )}

                {blocked.map((reason) => (
                  <span key={reason} className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                    {reason}
                  </span>
                ))}
              </span>
            }
            actions={
              isTerminal(state) ? null : (
                <div className="flex w-full min-w-0 flex-col gap-3">
                  {bookable && (
                    <div className="min-w-0">
                      <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                        Pick a time to book
                      </p>
                      <div className="mt-2 flex min-w-0 flex-wrap gap-2">
                        {slots.map((slot) => (
                          <button
                            key={slot.toISOString()}
                            type="button"
                            disabled={busy}
                            onClick={() => void run(null, pitch.id, "book", { slot: slot.toISOString() })}
                            {...studentButton("primary", "ac-num max-w-full whitespace-normal text-left")}
                          >
                            Book <WhenLocal at={slot.toISOString()} now={now} sentence />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex min-w-0 flex-wrap items-start gap-2">
                    {allowed("reply") && (
                      <details className="min-w-0 open:basis-full">
                        <Disclosure label="Reply" />
                        <form
                          className={PANEL}
                          style={{ background: "var(--ac-surface-2)" }}
                          onSubmit={(event) => {
                            event.preventDefault();
                            const panel = event.currentTarget.closest("details");
                            const message = String(new FormData(event.currentTarget).get("message") ?? "");
                            void run(panel, pitch.id, "reply", { message });
                          }}
                        >
                          <label htmlFor={`reply-${pitch.id}`} className="block font-semibold">
                            Your message
                          </label>
                          <textarea
                            id={`reply-${pitch.id}`}
                            name="message"
                            rows={3}
                            required
                            placeholder={`Ask ${first} for a different time, or anything else you need to know.`}
                            className={FIELD}
                            style={FIELD_STYLE}
                          />
                          <p className="mt-1.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                            This goes to {pitch.tutorName} as a message, and their answer arrives in your
                            messages.
                          </p>
                          <button type="submit" disabled={busy} {...studentButton("primary", "mt-3")}>
                            {busy ? "Sending…" : "Send"}
                          </button>
                        </form>
                      </details>
                    )}

                    {allowed("decline") && (
                      <details className="min-w-0 open:basis-full">
                        <Disclosure label="Decline" />
                        <form
                          className={PANEL}
                          style={{ background: "var(--ac-surface-2)" }}
                          onSubmit={(event) => {
                            event.preventDefault();
                            const panel = event.currentTarget.closest("details");
                            const reasonCode = String(new FormData(event.currentTarget).get("reason") ?? "");
                            void run(panel, pitch.id, "decline", { reasonCode });
                          }}
                        >
                          <fieldset className="min-w-0">
                            <legend className="font-semibold">Tell us why</legend>
                            <ul className="mt-1 divide-y divide-[var(--ac-line-strong)]">
                              {declineReasons().map((reason) => (
                                <li key={reason.code}>
                                  <label className="flex min-h-11 min-w-0 cursor-pointer items-start gap-3 py-2.5">
                                    <input
                                      type="radio"
                                      name="reason"
                                      value={reason.code}
                                      required
                                      className="mt-1 size-4 shrink-0"
                                      style={{ accentColor: "var(--ac-navy-500)" }}
                                    />
                                    <span className="min-w-0">
                                      <span className="block font-semibold">{reason.label}</span>
                                      <span
                                        className="block text-[length:var(--ac-text-sm)]"
                                        style={{ color: "var(--ac-ink-3)" }}
                                      >
                                        {reason.hint}
                                      </span>
                                    </span>
                                  </label>
                                </li>
                              ))}
                            </ul>
                          </fieldset>
                          <p className="mt-1.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                            {pitch.tutorName} is told you declined and sees the reason, so the next proposal
                            fits better. Your request stays open for other tutors.
                          </p>
                          <button type="submit" disabled={busy} {...studentButton("primary", "mt-3")}>
                            {busy ? "Sending…" : "Decline"}
                          </button>
                        </form>
                      </details>
                    )}
                  </div>
                </div>
              )
            }
          />
        );
      })}

      {toast && (
        <Toast
          message={toast.message}
          tone={toast.ok ? "ok" : "danger"}
          onDone={() => setToast(null)}
        />
      )}
    </div>
  );
}
