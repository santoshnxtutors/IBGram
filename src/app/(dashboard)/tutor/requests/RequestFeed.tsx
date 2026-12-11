"use client";

/**
 * Open requests, and the pitch.
 *
 * ## What is NOT on this screen
 *
 * A student's name, email or phone. The rows arrive as `MaskedRequest`, which
 * has no `student` property at all — not a nulled one, no property — so this
 * component could not render a phone number if somebody attached one. See
 * `src/lib/tutor/request-matching.ts`.
 *
 * ## The composer validates with the same function the server does
 *
 * `draftProblem` is pure and is imported here as well as in the action, so the
 * tutor sees the real complaint while they are still in the box rather than
 * after the send. It is one implementation, not two that drift: the server
 * runs it again and is the one that decides.
 *
 * ## The rate says what the tutor keeps
 *
 * The number in the rate box is a GROSS figure — IB Gram takes a cut of it —
 * and a tutor who quotes 1500 meaning "1500 for me" finds that out on their
 * first statement. `quoteRateAction` resolves the commission ladder as the
 * figure changes and the sentence it returns goes under the field. It is
 * resolved on the server, against the class date, by the same `commissionFor`
 * the payout run uses: a cut worked out a second way here would be a number
 * the statement can contradict.
 */

import { useEffect, useMemo, useState, useTransition } from "react";

import { EmptyInvite, Section, tutorButton, tutorField } from "@/components/tutor";
import { draftProblem, MIN_PITCH_CHARS, SLOT_RANGE } from "@/lib/tutor/proposal-state";

import type { T2Result } from "../_lib/t2-rules";
import { sendProposalAction } from "../_lib/t2-actions";
import { quoteRateAction } from "./rate-quote";

/**
 * How long a tutor has to stop typing before the rate is priced.
 *
 * The quote is a server round trip, so it waits for a pause rather than firing
 * per keystroke — and the pause is also when the figure is worth reading.
 */
const QUOTE_DEBOUNCE_MS = 350;

/** One masked request, flattened for rendering. No contact details exist on it. */
export type RequestCard = {
  id: string;
  subjectName: string;
  curriculum: string;
  grade: string;
  mode: "online" | "home" | "hybrid";
  areaName: string | null;
  budgetBand: string | null;
  urgency: "immediate" | "this-week" | "flexible";
  studentInitial: string;
  askedAgo: string;
  /** Null when this tutor may pitch; the reason they may not otherwise. */
  blockedReason: string | null;
};

/** "Needs someone now" is the one a tutor should see first: an orange chip, ink words. */
const URGENCY: Record<RequestCard["urgency"], string> = {
  immediate: "Needs someone now",
  "this-week": "This week",
  flexible: "Flexible",
};

const MODE_LABEL: Record<RequestCard["mode"], string> = {
  online: "Online",
  home: "At their home",
  hybrid: "Online or at home",
};

const CHIP = "inline-flex min-h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold";

/**
 * Three slot inputs, of which two must be filled.
 *
 * `datetime-local` is the platform's own picker — correct on a phone, keyboard
 * reachable, no library.
 */
function Composer({ request }: { request: RequestCard }) {
  const [pitch, setPitch] = useState("");
  const [rate, setRate] = useState("");
  const [slots, setSlots] = useState<string[]>(["", "", ""]);
  const [result, setResult] = useState<T2Result | null>(null);
  const [touched, setTouched] = useState(false);
  const [pending, start] = useTransition();
  const [quote, setQuote] = useState<{ amount: string; on: string; result: T2Result } | null>(null);

  // Blank boxes are dropped before validation, so a tutor who offers two is
  // not fighting the third empty one.
  const filled = useMemo(() => slots.filter(Boolean), [slots]);

  const problem = useMemo(
    () => draftProblem({ pitch, rate: rate.trim() || null, slots: filled.map((value) => new Date(value)) }),
    [pitch, rate, filled],
  );

  const amount = rate.trim();

  /**
   * Which class the rate is quoted against: the earliest time on offer.
   *
   * `datetime-local` emits zero-padded `YYYY-MM-DDTHH:mm`, so earliest is a
   * plain string sort — no `Date` on the client, where the browser's zone and
   * the server's disagree about which day a late slot falls on. The server
   * parses it, as it does when the proposal is sent.
   */
  const on = useMemo(() => [...filled].sort()[0] ?? "", [filled]);

  useEffect(() => {
    if (!amount) return;
    let live = true;
    const timer = setTimeout(() => {
      // `.then`, not `await` into a setState: `react-hooks/set-state-in-effect`
      // is flow-insensitive and reads the direct call as a render loop.
      quoteRateAction(amount, on).then((next) => {
        if (live) setQuote({ amount, on, result: next });
      });
    }, QUOTE_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [amount, on]);

  // Stamped with what it was asked about, so a quote in flight while the tutor
  // keeps typing can never be shown under a different number. Nothing to clear
  // on a change, which is also why there is no setState in the effect body.
  const keeps =
    quote && quote.amount === amount && quote.on === on
      ? quote.result.ok
        ? quote.result.message
        : quote.result.error
      : null;

  const send = () => {
    setTouched(true);
    if (problem) return;
    const form = new FormData();
    form.set("requestId", request.id);
    form.set("pitch", pitch);
    form.set("rate", rate.trim());
    for (const slot of filled) form.append("slot", slot);
    start(async () => setResult(await sendProposalAction(form)));
  };

  if (result?.ok) {
    return (
      <p
        role="status"
        className="mt-4 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[14px]"
        style={{ background: "var(--tu-money-soft)", color: "var(--tu-money)" }}
      >
        {result.message}
      </p>
    );
  }

  return (
    <details className="mt-4">
      {/* Right-aligned on a wide screen, full width on a phone; the form it
          opens always runs the full width of the card. */}
      <summary {...tutorButton("primary", "flex w-full cursor-pointer select-none sm:ml-auto sm:w-fit")}>
        Send a proposal
      </summary>

      <div className="mt-4 flex flex-col gap-4 border-t pt-4" style={{ borderColor: "var(--ac-line)" }}>
        <div className="flex flex-col gap-1.5">
          <label className="ac-section" htmlFor={`pitch-${request.id}`}>
            How you would teach this
          </label>
          <textarea
            id={`pitch-${request.id}`}
            rows={4}
            value={pitch}
            onChange={(event) => setPitch(event.target.value)}
            placeholder="What you would start with, and why that works for this grade."
            {...tutorField("h-auto py-2.5")}
          />
          <p className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            <span className="tu-fig">
              {pitch.trim().length} / {MIN_PITCH_CHARS}
            </span>{" "}
            characters minimum
          </p>
        </div>

        <div>
          <label className="ac-section block pb-1.5" htmlFor={`rate-${request.id}`}>
            Your hourly rate
          </label>
          {/* inputMode, not type="number": a rate typed into a number input
              arrives as a float and this figure ends up on an invoice. It is
              carried as a string the whole way and cast once, in Postgres. */}
          <input
            id={`rate-${request.id}`}
            inputMode="decimal"
            value={rate}
            onChange={(event) => setRate(event.target.value)}
            placeholder="1500"
            {...tutorField("tu-fig sm:max-w-[12rem]")}
            // Described by the sentence below, so the cut is read out when
            // focus lands on the box and not only when it changes.
            aria-describedby={keeps ? `keeps-${request.id}` : undefined}
          />
          {/* Always in the DOM, empty until there is a figure: a live region
              created at the same moment as its first text is missed by some
              screen readers, and this text changes while the tutor is typing
              and never takes focus. The margin goes with the text. */}
          <p
            id={`keeps-${request.id}`}
            role="status"
            className={keeps ? "mt-1.5 text-[13px]" : undefined}
            style={{ color: "var(--ac-ink-2)" }}
          >
            {keeps}
          </p>
        </div>

        <fieldset className="min-w-0">
          <legend className="ac-section mb-1.5">
            Offer {SLOT_RANGE.min} or {SLOT_RANGE.max} times
          </legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {slots.map((slot, index) => (
              <div key={index} className="min-w-0">
                <label className="sr-only" htmlFor={`slot-${request.id}-${index}`}>
                  Option {index + 1}
                </label>
                <input
                  id={`slot-${request.id}-${index}`}
                  type="datetime-local"
                  value={slot}
                  onChange={(event) =>
                    setSlots((current) => current.map((value, at) => (at === index ? event.target.value : value)))
                  }
                  {...tutorField("tu-fig")}
                />
              </div>
            ))}
          </div>
          <p className="mt-1.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            These are checked against your availability grid before they reach the family.
          </p>
        </fieldset>

        {touched && problem && (
          <p role="alert" className="text-[14px] font-medium" style={{ color: "var(--ac-danger)" }}>
            {problem}
          </p>
        )}
        {result && !result.ok && (
          <p role="alert" className="text-[14px] font-medium" style={{ color: "var(--ac-danger)" }}>
            {result.error}
          </p>
        )}

        <div className="flex sm:justify-end">
          <button type="button" disabled={pending} onClick={send} {...tutorButton("primary", "w-full sm:w-auto")}>
            {pending ? "Sending…" : "Send proposal"}
          </button>
        </div>
      </div>
    </details>
  );
}

function RequestRow({ request }: { request: RequestCard }) {
  const urgent = request.urgency === "immediate";

  return (
    <li className="tu-panel min-w-0 px-4 py-4 md:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="text-[16px] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
            {request.subjectName}
          </p>
          <p className="mt-0.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            {request.curriculum} · {request.grade}
          </p>
        </div>
        <span
          className={CHIP}
          style={
            urgent
              ? { background: "var(--tu-attention-soft)", color: "var(--ac-ink)" }
              : { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }
          }
        >
          {urgent && <span aria-hidden className="size-1.5 rounded-full" style={{ background: "var(--tu-attention)" }} />}
          {URGENCY[request.urgency]}
        </span>
      </div>

      <p className="mt-3 flex flex-wrap gap-x-2 gap-y-1 text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
        <span>{MODE_LABEL[request.mode]}</span>
        {request.areaName && <span>· {request.areaName}</span>}
        {request.budgetBand && (
          <span>
            · Budget{" "}
            <span className="tu-fig" data-money="">
              {request.budgetBand}
            </span>
          </span>
        )}
      </p>

      <p className="mt-1 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
        {request.studentInitial} · asked <span className="tu-fig">{request.askedAgo}</span>
      </p>

      {request.blockedReason ? (
        <p
          className="mt-4 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[14px]"
          style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
        >
          {request.blockedReason}
        </p>
      ) : (
        <Composer request={request} />
      )}
    </li>
  );
}

export function RequestList({ requests }: { requests: RequestCard[] }) {
  if (requests.length === 0) {
    return (
      <EmptyInvite title="No matching requests right now">
        Nothing open matches your subjects, curricula and area at this moment. Widening any of the three on your
        profile is what changes it.
      </EmptyInvite>
    );
  }

  return (
    <Section label={`${requests.length} open ${requests.length === 1 ? "request" : "requests"}`}>
      <ul className="flex flex-col gap-3">
        {requests.map((request) => (
          <RequestRow key={request.id} request={request} />
        ))}
      </ul>
    </Section>
  );
}
