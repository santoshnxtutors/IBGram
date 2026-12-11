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
import { useState, type ReactNode } from "react";

import { Money, ProposalCard, Sheet, StatusDot, Toast, studentButton, useSheetExit } from "@/components/student";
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
  const { leaving, leave } = useSheetExit(onClose);

  return (
    <Sheet labelledBy="reason-title" onClose={() => leave()} leaving={leaving}>
      <h2
        id="reason-title"
        className="st-display text-[1.375rem] font-bold leading-tight"
        style={{ color: "var(--ac-navy-900)" }}
      >
        {title}
      </h2>
      <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
        {lede}
      </p>

      <fieldset className="mt-5 min-w-0">
        <legend className="font-semibold">Tell us why</legend>
        <ul className="mt-1.5 divide-y divide-[var(--ac-line)]">
          {declineReasons().map((reason) => (
            <li key={reason.code}>
              <label className="flex min-h-11 min-w-0 cursor-pointer items-start gap-3 py-3">
                <input
                  type="radio"
                  name="decline-reason"
                  value={reason.code}
                  checked={picked === reason.code}
                  onChange={() => setPicked(reason.code)}
                  className="mt-1 size-4 shrink-0"
                  style={{ accentColor: "var(--ac-navy-500)" }}
                />
                <span className="min-w-0">
                  <span className="block font-semibold">{reason.label}</span>
                  <span className="block text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                    {reason.hint}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || picked === null}
          onClick={() => picked && onPick(picked)}
          {...studentButton("primary")}
        >
          {busy ? "Sending…" : "Send"}
        </button>
        <button type="button" onClick={() => leave()} {...studentButton("ghost")}>
          Cancel
        </button>
      </div>
    </Sheet>
  );
}

/* --------------------------------------------------------------- proposals */

type Pending = { proposalId: string; action: StudentAction } | null;

export function ProposalList({
  proposals,
  targets,
  threads,
  photos,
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
  /** Tutor photos by tutor id, from the directory. Initials where there is none. */
  photos?: Record<string, string | null>;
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
          // Buttons for the three proposal verbs, text links for the four
          // that act on the whole request.
          const tone = action === "book" ? "primary" : action === "reply" || action === "decline" ? "ghost" : "quiet";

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
                {...studentButton(tone)}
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
            tutorPhotoUrl={photos?.[proposal.tutorId]}
            subject={proposal.request.subject ?? undefined}
            when={<StatusDot tone={STATE_TONE[state]} label={STATE_LABELS[state]} />}
            message={
              <span className="flex min-w-0 flex-col gap-1.5">
                {slotIso && (
                  <span className="min-w-0" style={{ color: "var(--ac-ink)" }}>
                    You asked for <WhenLocal at={slotIso} now={now} sentence />.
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
              <div className="flex w-full min-w-0 flex-col gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {(["book", "reply", "decline"] as const).map(control)}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-x-5 border-t border-[var(--ac-line)] pt-2">
                  <span className="w-full pt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                    For the whole request
                  </span>
                  {(["keep-looking", "open-to-others", "found-elsewhere", "withdraw"] as const).map(
                    control,
                  )}
                </div>
              </div>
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
 * *Message* / *Book a demo* / *Request a change* on a tutor the student works with.
 *
 * Message opens the thread with this tutor on §S4's page, not the inbox: a
 * student with three tutors who lands on whichever thread is newest has to
 * find the right one again, and the loader already knows which it is. Book a
 * demo reuses the same sheet the directory uses. "Request a change" is §S3's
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
  children,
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
  /** A second button, set right after Message ("Buy lessons" on the Tutors page). */
  children?: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [booking, setBooking] = useState<BookTarget | null>(null);
  const [toast, setToast] = useState<{ message: string; ok: boolean } | null>(null);

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {rate && (
        <span className="ac-num text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          <Money amount={rate} currency={currency ?? "INR"} /> / hour
        </span>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Link href={threadHref("/student/messages", conversationId)} {...studentButton("primary")}>
          Message
        </Link>
        {children}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-5">
        {target && (
          <button type="button" onClick={() => setBooking(target)} {...studentButton("quiet")}>
            Book a demo
          </button>
        )}
        <button type="button" onClick={() => setAsking(true)} {...studentButton("quiet")}>
          Request a change
        </button>
      </div>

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
    </div>
  );
}
