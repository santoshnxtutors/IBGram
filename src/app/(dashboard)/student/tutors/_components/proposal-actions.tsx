"use client";

/**
 * The reply set on a proposal, and the two live controls on a tutor you
 * already work with (studentplan.md §S3).
 *
 * ## Nothing here decides anything
 *
 * Which of the seven verbs is legal, and the sentence explaining why not, come
 * from `proposalActions()` — already written and already tested. This file
 * renders what it returns, in the order it returns it, including the ones that
 * are disabled: the module's comment says why a button that disappears teaches
 * a student nothing where *"You already booked Priya for this request"* does.
 * The server action re-asks the same question before it writes, so the two can
 * never disagree.
 *
 * ## The reason list is fixed, and that is the point
 *
 * `declineReasons()` is eight options with no text box. Free text is a reason
 * nobody can count, and the whole value of a decline reason is the count —
 * "times did not suit" on a third of declines is a supply problem the ops board
 * can act on, where three hundred sentences are three hundred sentences.
 */

import Link from "next/link";
import { useState } from "react";

import { Money, Panel, ProposalCard, StatusDot, Toast, studentButton } from "@/components/student";
import { threadHref } from "@/components/threads/deep-link";
import {
  STATE_LABELS,
  declineReasons,
  effectiveState,
  proposalActions,
  type DeclineReasonCode,
  type ProposalState,
  type StudentAction,
  type StudentProposal,
} from "@/lib/student/proposals";

import { BookDemoSheet, type BookTarget } from "./book-demo";
import { requestATutorChange, respondToProposal } from "../actions";
import { WhenLocal } from "./viewer-clock";

/** Which verbs ask for a reason. The same split the server action enforces. */
const ASKS_WHY: ReadonlySet<StudentAction> = new Set(["decline", "keep-looking", "found-elsewhere"]);

const LABEL: Record<StudentAction, string> = {
  reply: "Reply",
  decline: "Decline",
  book: "Book a slot",
  "keep-looking": "Keep looking",
  "open-to-others": "Open to others",
  "found-elsewhere": "I found someone elsewhere",
  withdraw: "Withdraw the request",
};

/** The dot beside a proposal's state. Never colour alone — the word is always there. */
const STATE_TONE: Record<ProposalState, "idle" | "info" | "ok" | "warn" | "danger"> = {
  sent: "warn",
  viewed: "warn",
  replied: "info",
  booked: "ok",
  declined: "idle",
  withdrawn: "idle",
  expired: "idle",
};

/* ------------------------------------------------------------ reason sheet */

function ReasonSheet({
  title,
  lede,
  busy,
  onPick,
  onClose,
}: {
  title: string;
  lede: string;
  busy: boolean;
  onPick: (code: DeclineReasonCode) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<DeclineReasonCode | null>(null);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto p-0 sm:items-center sm:p-4"
      style={{ background: "color-mix(in srgb, var(--ac-ink) 55%, transparent)" }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reason-title"
        tabIndex={-1}
        className="w-full sm:max-w-md"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      >
        <Panel className="rounded-b-none p-5 sm:rounded-[var(--ac-radius)]">
          <h2
            id="reason-title"
            className="text-[length:var(--ac-text-student-title)] font-semibold"
            style={{ color: "var(--ac-navy-700)" }}
          >
            {title}
          </h2>
          <p className="mt-1" style={{ color: "var(--ac-ink-2)" }}>
            {lede}
          </p>

          <fieldset className="mt-4">
            <legend className="ac-section">WHY?</legend>
            <ul className="mt-1.5 divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {declineReasons().map((reason) => (
                <li key={reason.code}>
                  <label className="flex min-h-11 min-w-0 cursor-pointer items-start gap-3 py-2.5">
                    <input
                      type="radio"
                      name="decline-reason"
                      value={reason.code}
                      checked={picked === reason.code}
                      onChange={() => setPicked(reason.code)}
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

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || picked === null}
              onClick={() => picked && onPick(picked)}
              {...studentButton("primary")}
            >
              {busy ? "Sending…" : "Send"}
            </button>
            <button type="button" onClick={onClose} {...studentButton("ghost")}>
              Cancel
            </button>
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- proposals */

type Pending = { proposalId: string; action: StudentAction } | null;

export function ProposalList({
  proposals,
  targets,
  threads,
  now,
}: {
  proposals: StudentProposal[];
  /** Booking data per tutor, for the `book` verb. Absent when unpublished. */
  targets: Record<string, BookTarget>;
  /**
   * The chat thread per tutor id, from `MyTutor.conversationId`. Absent or
   * null while there is none, and Reply then goes to the inbox. Required for
   * the reason `MyTutorActions` gives below.
   */
  threads: Record<string, string | null>;
  now: number;
}) {
  const [asking, setAsking] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [booking, setBooking] = useState<BookTarget | null>(null);
  const [toast, setToast] = useState<{ message: string; ok: boolean } | null>(null);

  const run = async (proposalId: string, action: StudentAction, reasonCode?: DeclineReasonCode) => {
    setBusy(true);
    const reply = await respondToProposal({ proposalId, action, reasonCode });
    setBusy(false);
    setAsking(null);
    setToast({ message: reply.message, ok: reply.ok });
  };

  return (
    <div className="flex flex-col gap-4">
      {proposals.map((proposal) => {
        const actions = proposalActions(proposal, now);
        const state = effectiveState(proposal, now);
        const target = targets[proposal.tutorId];
        const slot = proposal.slots[0];
        const slotIso = slot ? new Date(slot).toISOString() : null;

        // One line for every distinct reason, rather than one per button: the
        // blocked verbs almost always share a cause, and four copies of "This
        // proposal has expired" is noise a student has to read past.
        const blocked = [
          ...new Set(
            actions.flatMap((entry) => (!entry.allowed && entry.reason ? [entry.reason] : [])),
          ),
        ];

        const control = (action: StudentAction) => {
          const entry = actions.find((candidate) => candidate.action === action);
          if (!entry) return null;
          // Quiet for the request-scoped verbs, ghost for the proposal ones.
          const tone = action === "decline" ? "ghost" : action === "book" ? "ghost" : "quiet";

          if (!entry.allowed) {
            return (
              <button
                key={action}
                type="button"
                disabled
                title={entry.reason ?? undefined}
                {...studentButton(tone)}
              >
                {LABEL[action]}
              </button>
            );
          }

          // Reply is a message, not a transition — §S4 owns the thread, and
          // sending the student there beats a second message box on this page.
          // This tutor's thread, not the inbox, which opens on whichever is newest.
          if (action === "reply") {
            return (
              <Link
                key={action}
                href={threadHref("/student/messages", threads[proposal.tutorId])}
                {...studentButton("quiet")}
              >
                {LABEL[action]}
              </Link>
            );
          }

          if (action === "book") {
            // No published tutor row means no subjects and no availability to
            // book against. Reply is still open, so the student is not stuck.
            if (!target) return null;
            return (
              <button
                key={action}
                type="button"
                onClick={() => setBooking(target)}
                {...studentButton("primary")}
              >
                {LABEL[action]}
              </button>
            );
          }

          return (
            <button
              key={action}
              type="button"
              disabled={busy}
              onClick={() =>
                ASKS_WHY.has(action)
                  ? setAsking({ proposalId: proposal.id, action })
                  : void run(proposal.id, action)
              }
              {...studentButton(tone)}
            >
              {LABEL[action]}
            </button>
          );
        };

        return (
          <ProposalCard
            key={proposal.id}
            tutorName={proposal.tutorName}
            subject={proposal.request.subject ?? undefined}
            when={<StatusDot tone={STATE_TONE[state]} label={STATE_LABELS[state]} />}
            message={
              <span className="flex flex-col gap-1">
                {slotIso && (
                  <span className="min-w-0">
                    You asked for <WhenLocal at={slotIso} now={now} />.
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
              <>
                <span className="flex flex-wrap items-center gap-2">
                  {(["book", "reply", "decline"] as const).map(control)}
                </span>
                <span
                  className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 border-t pt-2"
                  style={{ borderColor: "var(--ac-line)" }}
                >
                  {(["keep-looking", "open-to-others", "found-elsewhere", "withdraw"] as const).map(
                    control,
                  )}
                </span>
              </>
            }
          />
        );
      })}

      {asking && (
        <ReasonSheet
          title={
            asking.action === "decline"
              ? "Decline this proposal"
              : asking.action === "found-elsewhere"
                ? "You found a tutor elsewhere"
                : "Keep looking"
          }
          lede={
            asking.action === "decline"
              ? "The tutor is told you have declined. The reason goes to our team, not to them."
              : asking.action === "found-elsewhere"
                ? "We will close the request. Telling us why helps us fix what went wrong."
                : "We will look for another tutor. The more we know, the better the next match."
          }
          busy={busy}
          onPick={(code) => void run(asking.proposalId, asking.action, code)}
          onClose={() => setAsking(null)}
        />
      )}

      {booking && (
        <BookDemoSheet
          target={booking}
          onClose={() => setBooking(null)}
          onBooked={(message) => {
            setBooking(null);
            setToast({ message, ok: true });
          }}
        />
      )}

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

/* --------------------------------------------------------------- my tutors */

/**
 * *Message* / *Book* / *Request a change* on a tutor the student works with.
 *
 * Message opens the thread with this tutor on §S4's page, not the inbox: a
 * student with three tutors who lands on whichever thread is newest has to
 * find the right one again, and the loader already knows which it is. Book
 * reuses the same sheet the directory uses. "Request a change" is §S3's
 * *"one click into the admin demand console as a lead with a reason"*, which
 * is the same hand-off as a decline with no proposal to close.
 */
export function MyTutorActions({
  tutorId,
  tutorName,
  subject,
  conversationId,
  target,
  rate,
  currency,
}: {
  tutorId: string;
  tutorName: string;
  subject?: string | null;
  /**
   * `MyTutor.conversationId`, null when no thread has been opened yet.
   *
   * Required rather than optional: the loader had this id all along and the
   * row never passed it, and an optional prop is exactly how that stayed
   * invisible — the button still rendered, it just opened the wrong thread.
   */
  conversationId: string | null;
  target?: BookTarget;
  rate?: string | null;
  currency?: string;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [booking, setBooking] = useState<BookTarget | null>(null);
  const [toast, setToast] = useState<{ message: string; ok: boolean } | null>(null);

  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      {rate && (
        <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          <Money amount={rate} currency={currency ?? "INR"} /> / hour
        </span>
      )}
      <Link href={threadHref("/student/messages", conversationId)} {...studentButton("ghost")}>
        Message
      </Link>
      {target && (
        <button type="button" onClick={() => setBooking(target)} {...studentButton("ghost")}>
          Book
        </button>
      )}
      <button type="button" onClick={() => setAsking(true)} {...studentButton("quiet")}>
        Request a change
      </button>

      {asking && (
        <ReasonSheet
          title="Request a different tutor"
          lede={`Your classes with ${tutorName} carry on until you tell us otherwise. Our team will come back to you with another match.`}
          busy={busy}
          onPick={(code) => {
            setBusy(true);
            void requestATutorChange({ tutorId, subject, reasonCode: code }).then((reply) => {
              setBusy(false);
              setAsking(false);
              setToast({ message: reply.message, ok: reply.ok });
            });
          }}
          onClose={() => setAsking(false)}
        />
      )}

      {booking && (
        <BookDemoSheet
          target={booking}
          onClose={() => setBooking(null)}
          onBooked={(message) => {
            setBooking(null);
            setToast({ message, ok: true });
          }}
        />
      )}

      {toast && (
        <Toast
          message={toast.message}
          tone={toast.ok ? "ok" : "danger"}
          onDone={() => setToast(null)}
        />
      )}
    </span>
  );
}
