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

const FIELD =
  "mt-1.5 w-full min-w-0 rounded-[var(--ac-radius-sm)] border px-3 py-2 outline-none focus:border-[var(--ac-azure-500)]";

const FIELD_STYLE = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
};

/** A `<summary>` styled as a button. `list-none` kills the disclosure triangle. */
function Disclosure({ label, tone = "ghost" }: { label: string; tone?: "ghost" | "quiet" }) {
  const button = studentButton(tone);
  return (
    <summary
      className={`${button.className} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
      style={button.style}
    >
      {label}
    </summary>
  );
}

export function ProposalInbox({ proposals, now }: { proposals: TutorPitch[]; now: number }) {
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

        return (
          <ProposalCard
            key={pitch.id}
            tutorName={pitch.tutorName}
            subject={pitch.request.subject ?? undefined}
            rate={pitch.rate}
            currency={pitch.currency}
            when={<StatusDot tone={STATE_TONE[state]} label={STATE_LABELS[state]} />}
            message={
              <span className="flex flex-col gap-1.5">
                <span className="min-w-0">{pitch.pitch}</span>

                {slots.length > 0 && (
                  <span className="min-w-0" style={{ color: "var(--ac-ink-3)" }}>
                    Offered:{" "}
                    {slots.map((slot, index) => (
                      <span key={slot.toISOString()}>
                        {index > 0 && " · "}
                        <WhenLocal at={slot.toISOString()} now={now} />
                      </span>
                    ))}
                  </span>
                )}

                {/* Quoted back, because this is what the tutor was told. */}
                {state === "declined" && pitch.declineReason && (
                  <span style={{ color: "var(--ac-ink-3)" }}>
                    You declined this: {pitch.declineReason.toLowerCase()}.
                  </span>
                )}

                {blocked.map((reason) => (
                  <span key={reason} style={{ color: "var(--ac-ink-3)" }}>
                    {reason}
                  </span>
                ))}
              </span>
            }
            actions={
              isTerminal(state) ? null : (
                <div className="flex w-full flex-col gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {allowed("book") &&
                      slots.map((slot) => (
                        <button
                          key={slot.toISOString()}
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void run(null, pitch.id, "book", { slot: slot.toISOString() })
                          }
                          {...studentButton("primary")}
                        >
                          Book <WhenLocal at={slot.toISOString()} now={now} />
                        </button>
                      ))}
                  </div>

                  {allowed("reply") && (
                    <details className="min-w-0">
                      <Disclosure label="Reply" tone="quiet" />
                      <form
                        className="mt-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const panel = event.currentTarget.closest("details");
                          const message = String(new FormData(event.currentTarget).get("message") ?? "");
                          void run(panel, pitch.id, "reply", { message });
                        }}
                      >
                        <label htmlFor={`reply-${pitch.id}`} className="ac-section">
                          YOUR MESSAGE
                        </label>
                        <textarea
                          id={`reply-${pitch.id}`}
                          name="message"
                          rows={3}
                          required
                          placeholder={`Ask ${pitch.tutorName.split(" ")[0]} for a different time, or anything else you need to know.`}
                          className={FIELD}
                          style={FIELD_STYLE}
                        />
                        <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                          This goes to {pitch.tutorName} as a message, and their answer comes back in
                          your messages.
                        </p>
                        <button type="submit" disabled={busy} {...studentButton("ghost", "mt-2")}>
                          {busy ? "Sending…" : "Send"}
                        </button>
                      </form>
                    </details>
                  )}

                  {allowed("decline") && (
                    <details className="min-w-0">
                      <Disclosure label="Decline" tone="quiet" />
                      <form
                        className="mt-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const panel = event.currentTarget.closest("details");
                          const reasonCode = String(new FormData(event.currentTarget).get("reason") ?? "");
                          void run(panel, pitch.id, "decline", { reasonCode });
                        }}
                      >
                        <fieldset className="min-w-0">
                          <legend className="ac-section">WHY?</legend>
                          <ul className="mt-1 divide-y" style={{ borderColor: "var(--ac-line)" }}>
                            {declineReasons().map((reason) => (
                              <li key={reason.code}>
                                <label className="flex min-h-11 min-w-0 cursor-pointer items-start gap-3 py-2">
                                  <input
                                    type="radio"
                                    name="reason"
                                    value={reason.code}
                                    required
                                    className="mt-1 size-4 shrink-0"
                                  />
                                  <span className="min-w-0">
                                    <span className="block font-semibold" style={{ color: "var(--ac-ink)" }}>
                                      {reason.label}
                                    </span>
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
                        <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                          {pitch.tutorName} is told you declined and sees the reason, so the next pitch is
                          a better one. Your request stays open for other tutors.
                        </p>
                        <button type="submit" disabled={busy} {...studentButton("ghost", "mt-2")}>
                          {busy ? "Sending…" : "Decline"}
                        </button>
                      </form>
                    </details>
                  )}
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
