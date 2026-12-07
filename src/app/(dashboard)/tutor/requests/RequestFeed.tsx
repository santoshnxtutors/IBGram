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

import { EmptyInvite, Panel, Section, Spine, StatusDot, tutorButton } from "@/components/tutor";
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

const URGENCY: Record<RequestCard["urgency"], { label: string; tone: "danger" | "warn" | "info" }> = {
  immediate: { label: "Needs someone now", tone: "danger" },
  "this-week": { label: "This week", tone: "warn" },
  flexible: { label: "Flexible", tone: "info" },
};

const MODE_LABEL: Record<RequestCard["mode"], string> = {
  online: "Online",
  home: "At their home",
  hybrid: "Online or at home",
};

const FIELD = "w-full rounded-[var(--ac-radius-sm)] border px-2.5 py-2 text-[length:var(--ac-text-sm)]";
const FIELD_STYLE = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;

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
      <p role="status" className="mt-2.5" style={{ color: "var(--ac-ok)" }}>
        {result.message}
      </p>
    );
  }

  return (
    <details className="mt-2.5">
      <summary
        className="inline-flex min-h-9 cursor-pointer list-none items-center rounded-[var(--ac-radius-sm)] border px-3 font-semibold"
        style={{ background: "var(--ac-navy-500)", borderColor: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
      >
        Send a proposal
      </summary>

      <div className="mt-3 flex flex-col gap-3">
        <div>
          <label className="ac-section block pb-1" htmlFor={`pitch-${request.id}`}>
            How you would teach this
          </label>
          <textarea
            id={`pitch-${request.id}`}
            rows={4}
            value={pitch}
            onChange={(event) => setPitch(event.target.value)}
            placeholder="What you would start with, and why that works for this grade."
            className={FIELD}
            style={FIELD_STYLE}
          />
          <p className="mt-1" style={{ color: "var(--ac-ink-3)" }}>
            {pitch.trim().length} / {MIN_PITCH_CHARS} characters minimum
          </p>
        </div>

        <div>
          <label className="ac-section block pb-1" htmlFor={`rate-${request.id}`}>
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
            className={`${FIELD} max-w-[12rem]`}
            style={FIELD_STYLE}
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
            className={keeps ? "mt-1" : undefined}
            style={{ color: "var(--ac-ink-3)" }}
          >
            {keeps}
          </p>
        </div>

        <fieldset className="min-w-0">
          <legend className="ac-section pb-1">
            Offer {SLOT_RANGE.min} or {SLOT_RANGE.max} times
          </legend>
          <div className="flex flex-col gap-2">
            {slots.map((slot, index) => (
              <div key={index}>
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
                  className={`${FIELD} max-w-[16rem]`}
                  style={FIELD_STYLE}
                />
              </div>
            ))}
          </div>
          <p className="mt-1" style={{ color: "var(--ac-ink-3)" }}>
            These are checked against your availability grid before they reach the family.
          </p>
        </fieldset>

        {touched && problem && (
          <p role="alert" style={{ color: "var(--ac-danger)" }}>
            {problem}
          </p>
        )}
        {result && !result.ok && (
          <p role="alert" style={{ color: "var(--ac-danger)" }}>
            {result.error}
          </p>
        )}

        <div>
          <button type="button" disabled={pending} onClick={send} {...tutorButton("primary")}>
            {pending ? "Sending…" : "Send proposal"}
          </button>
        </div>
      </div>
    </details>
  );
}

function RequestRow({ request }: { request: RequestCard }) {
  const urgency = URGENCY[request.urgency];

  return (
    <li className="border-b px-4 py-4 last:border-b-0" style={{ borderColor: "var(--ac-line)" }}>
      <Spine state={request.urgency === "immediate" ? "attention" : "active"}>
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
            {request.subjectName}
            <span className="font-normal" style={{ color: "var(--ac-ink-3)" }}>
              {" "}
              · {request.curriculum} · {request.grade}
            </span>
          </p>
          <span className="shrink-0">
            <StatusDot tone={urgency.tone} label={urgency.label} />
          </span>
        </div>

        <p className="mt-1 flex flex-wrap gap-x-2 gap-y-1" style={{ color: "var(--ac-ink-2)" }}>
          <span>{MODE_LABEL[request.mode]}</span>
          {request.areaName && <span>· {request.areaName}</span>}
          {request.budgetBand && <span>· Budget {request.budgetBand}</span>}
        </p>

        <p className="mt-0.5" style={{ color: "var(--ac-ink-3)" }}>
          {request.studentInitial} · asked {request.askedAgo}
        </p>

        {request.blockedReason ? (
          <p className="mt-2.5" style={{ color: "var(--ac-ink-3)" }}>
            {request.blockedReason}
          </p>
        ) : (
          <Composer request={request} />
        )}
      </Spine>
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
      <Panel>
        <ul>
          {requests.map((request) => (
            <RequestRow key={request.id} request={request} />
          ))}
        </ul>
      </Panel>
    </Section>
  );
}
