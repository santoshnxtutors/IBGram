"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";

import { InlineError, Money, Spine, StatusDot, studentButton } from "@/components/student";
import {
  cancellationOutcome,
  minorFromAmount,
  type CancellationAction,
  type CancellationOutcome,
} from "@/lib/student/cancellation";
import type { StudentClass } from "@/lib/student/classes-loader";

import {
  cancelClassAction,
  loadRescheduleSlotsAction,
  requestRescheduleAction,
  rescheduleClassAction,
} from "../actions";
import { whenLabel } from "./when";

/**
 * "Can't make it" and "Reschedule" — the fee, before the button.
 *
 * studentplan.md §S2 names one spec for this: *"the fee shown equals the fee
 * charged, inside and outside the window"*. Three things here are what make
 * that true rather than hoped for:
 *
 *   1. **One function.** The sentence in this sheet and the number sent to the
 *      server are both `cancellationOutcome`'s. There is no second place that
 *      can work out a fee, so there is nothing for the two to disagree about.
 *   2. **One instant.** `quotedAt` is frozen when the sheet opens. A sheet
 *      opened at 14:59:59 and confirmed at 15:00:01 must not re-price itself
 *      under the reader's thumb.
 *   3. **The server has the last word.** It recomputes from its own clock and
 *      REFUSES if the figure moved, rather than charging the new one. So a
 *      disagreement costs the student a second tap, never money they did not
 *      see. Nothing here is trusted to be right; it is only trusted to be
 *      shown.
 *
 * The confirm button carries the amount in its own label. A student who reads
 * nothing else on this sheet still cannot press it without seeing the number.
 */

type Policy = { freeHours: number; lateFeePercent: number; consumesSession: boolean };

/** §10: the sheet slides up over 220ms and away over 120ms; under reduced motion it only fades. */
const OUT_MS = 120;

export function CancelSheet({
  klass,
  action,
  policy,
  zone,
  onClose,
  onDone,
}: {
  klass: StudentClass;
  action: CancellationAction;
  policy: Policy;
  zone: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const first = useRef<HTMLButtonElement>(null);

  /**
   * Frozen at open. See (2) in the header.
   *
   * A lazy `useState` initialiser rather than a render-time `Date.now()`,
   * which `react-hooks/purity` forbids — and the state is never set again, so
   * re-rendering the sheet cannot re-price it.
   */
  const [quotedAt] = useState(() => Date.now());

  /**
   * The quote, or `null` when this class has no price on record.
   *
   * A one-off class with no package behind it has no session value anywhere in
   * the schema, and a fee computed against an invented value is an invented
   * fee. So the sheet says that in words and the server writes no charge.
   */
  const outcome = useMemo<CancellationOutcome | null>(() => {
    if (klass.sessionValue === null) return null;
    try {
      return cancellationOutcome({
        startsAt: klass.scheduledAt,
        now: quotedAt,
        action,
        policy: {
          freeHours: policy.freeHours,
          lateFeePercent: policy.lateFeePercent,
          consumesSession: policy.consumesSession,
          sessionValueMinor: minorFromAmount(klass.sessionValue),
          currency: klass.currency,
        },
      });
    } catch {
      // An unreadable price or a misconfigured policy refuses to quote rather
      // than guessing. The sheet falls back to the unpriced wording below.
      return null;
    }
  }, [klass.sessionValue, klass.scheduledAt, klass.currency, quotedAt, action, policy]);

  /**
   * Leaving plays the 120ms exit before the caller unmounts the sheet. Every
   * way out goes through here: Escape, the scrim, "Keep the class", and done.
   */
  const [leaving, setLeaving] = useState(false);
  const leave = useCallback((then: () => void) => {
    setLeaving(true);
    setTimeout(then, OUT_MS);
  }, []);

  // The sheet takes focus once, when it opens, so a keyboard user is not left
  // tabbing through the page behind it. Not on every render: the board ticks
  // once a minute and hands down a new `onClose` each time, which would pull
  // focus out of the note being typed.
  useEffect(() => {
    first.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") leave(onClose);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [leave, onClose]);

  const when = whenLabel(klass.scheduledAt, zone, quotedAt);
  const moving = action === "reschedule";

  /**
   * The tutor's free times, for a class (not a bare demo booking). `undefined`
   * while loading, `null` when the tutor has no weekly hours — then the sheet
   * falls back to asking, which is what it did before self-serve existed.
   */
  const selfServe = moving && klass.kind !== "demo";
  const [slots, setSlots] = useState<string[] | null | undefined>(selfServe ? undefined : null);
  const [slotError, setSlotError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (!selfServe) return;
    let live = true;
    loadRescheduleSlotsAction(klass.id)
      .then((answer) => {
        if (!live) return;
        if (answer.ok) setSlots(answer.slots);
        else {
          setSlots(null);
          setSlotError(answer.error);
        }
      })
      .catch(() => {
        if (live) setSlots(null);
      });
    return () => {
      live = false;
    };
  }, [selfServe, klass.id]);
  const direct = selfServe && Array.isArray(slots) && slots.length > 0;
  const title = moving ? "Move this class" : "Cancel this class";

  const confirm = () => {
    setError(null);
    start(async () => {
      const form = new FormData();
      form.set("id", klass.id);
      form.set("kind", klass.kind);
      form.set("note", note);
      // The number that reaches the ledger is the one this sheet showed.
      form.set("quotedFeeMinor", String(outcome?.feeMinor ?? 0));

      if (direct) {
        if (!chosen) {
          setError("Pick one of the free times first.");
          return;
        }
        form.set("to", chosen);
      }

      const result = direct
        ? await rescheduleClassAction(form)
        : moving
          ? await requestRescheduleAction(form)
          : await cancelClassAction(form);
      if (result.ok) {
        leave(() => onDone(result.message));
        return;
      }
      setError(
        "requote" in result && result.requote
          ? `${result.error} ${result.requote.reason}`
          : result.error,
      );
    });
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex items-end justify-center animate-[st-fade_220ms_var(--st-ease)_backwards] transition-opacity duration-120 sm:items-center ${
        leaving ? "opacity-0" : ""
      }`}
      style={{ background: "var(--ac-scrim)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) leave(onClose);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cancel-sheet-title"
        className={`max-h-[90vh] w-full max-w-[32rem] overflow-y-auto rounded-t-[var(--ac-radius)] border px-4 pb-6 pt-5 animate-[st-sheet_220ms_var(--st-ease)_backwards] transition-[opacity,translate] duration-120 motion-reduce:animate-[st-fade_220ms_var(--st-ease)_backwards] sm:rounded-[var(--ac-radius)] sm:px-6 ${
          leaving ? "translate-y-4 opacity-0 motion-reduce:translate-y-0" : ""
        }`}
        style={{
          borderColor: "var(--ac-line)",
          background: "var(--ac-surface)",
          boxShadow: "var(--st-shadow-2)",
        }}
      >
        <Spine state={outcome && !outcome.waived ? "attention" : "active"}>
          <p className="ac-section ac-num">{when}</p>
          <h2
            id="cancel-sheet-title"
            className="st-display mt-1 text-[1.375rem] font-bold leading-tight"
            style={{ color: "var(--ac-navy-900)" }}
          >
            {title}
          </h2>
          <p className="mt-1 min-w-0 break-words" style={{ color: "var(--ac-ink-2)" }}>
            {klass.subject} · {klass.tutorName}
          </p>
        </Spine>

        <div className="mt-5 rounded-[var(--ac-radius-sm)] p-4" style={{ background: "var(--ac-surface-2)" }}>
          {outcome ? (
            <>
              <StatusDot tone={outcome.waived ? "ok" : "warn"} label={outcome.waived ? "No charge" : "You will be charged"} />
              <p
                className="st-display mt-1.5 text-[1.75rem] font-bold leading-none"
                style={{ color: "var(--ac-navy-900)" }}
              >
                {/*
                 * `feeLabel`, not `Money`. The label is built from `feeMinor`
                 * inside `cancellationOutcome`, so the figure on screen and the
                 * figure in the ledger cannot drift apart. Formatting it again
                 * here would be the second opinion that module exists to stop.
                 */}
                {outcome.feeLabel}
              </p>
              <p className="ac-num mt-2.5" style={{ color: "var(--ac-ink-2)" }}>
                {direct
                  ? outcome.reason
                  : moving
                  ? `Nothing is charged now. If this class is moved inside the ${policy.freeHours}-hour notice period, this is the fee that applies. ${outcome.reason}`
                  : outcome.reason}
              </p>
              {outcome.consumesSession && !moving && (
                <p className="mt-2 font-semibold" style={{ color: "var(--ac-ink)" }}>
                  This class also comes off your package.
                </p>
              )}
              {klass.sessionValue !== null && !outcome.waived && (
                <p className="ac-num mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                  The class is worth{" "}
                  <Money amount={klass.sessionValue} currency={klass.currency} /> and the late fee is{" "}
                  {policy.lateFeePercent}% of that.
                </p>
              )}
            </>
          ) : (
            <>
              <StatusDot tone="idle" label="No price on record" />
              <p className="mt-1.5" style={{ color: "var(--ac-ink-2)" }}>
                This class is not drawn from a package, so there is no price on record for it and we will not
                guess one. Nothing is charged by this button. If anything is owed, the team will say so in
                writing first.
              </p>
            </>
          )}
        </div>

        {selfServe && slots === undefined && (
          <p role="status" className="mt-4" style={{ color: "var(--ac-ink-2)" }}>
            Finding your tutor&rsquo;s free times…
          </p>
        )}
        {selfServe && Array.isArray(slots) && slots.length === 0 && (
          <p className="mt-4" style={{ color: "var(--ac-ink-2)" }}>
            Your tutor has no free time in the next two weeks. Ask to move it below and they will offer one.
          </p>
        )}
        {slotError && (
          <p className="mt-4" style={{ color: "var(--ac-ink-2)" }}>
            {slotError} You can still ask to move it below.
          </p>
        )}
        {direct && (
          <fieldset className="mt-4">
            <legend className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
              Pick a new time (shown in your time zone)
            </legend>
            <div className="mt-2 grid max-h-[40vh] grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
              {slots.map((iso) => {
                const label = whenLabel(new Date(iso), zone, quotedAt);
                const picked = chosen === iso;
                return (
                  <label
                    key={iso}
                    className="ac-num flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--ac-radius-sm)] border px-3"
                    style={{
                      borderColor: picked ? "var(--ac-navy-500)" : "var(--st-line-input)",
                      background: picked ? "var(--ac-surface-2)" : "var(--ac-surface)",
                      boxShadow: picked ? "inset 0 0 0 1px var(--ac-navy-500)" : undefined,
                      color: "var(--ac-ink)",
                    }}
                  >
                    <input
                      type="radio"
                      name="reschedule-slot"
                      value={iso}
                      checked={picked}
                      onChange={() => setChosen(iso)}
                    />
                    <span className="min-w-0 truncate">{label}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        <label className="mt-5 block">
          <span className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
            {moving && !direct ? "When would suit you? (optional)" : "Tell your tutor why (optional)"}
          </span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={500}
            className="mt-1.5 w-full rounded-[var(--ac-radius-sm)] border px-3 py-2.5 max-md:text-[16px]"
            style={{
              borderColor: "var(--st-line-input)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink)",
            }}
            placeholder={moving ? "Any afternoon after 5pm would work." : "Something came up at school."}
          />
        </label>

        {error && (
          <div className="mt-3">
            <InlineError>{error}</InlineError>
          </div>
        )}

        <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
          <button
            type="button"
            onClick={confirm}
            disabled={pending || (selfServe && slots === undefined) || (direct && !chosen)}
            {...studentButton("primary", "w-full sm:w-auto")}
          >
            {pending
              ? "Working…"
              : direct
                ? outcome && !outcome.waived
                  ? `Move it — ${outcome.feeLabel}`
                  : "Move it"
                : moving
                ? "Ask to move it"
                : outcome
                  ? `Cancel it — ${outcome.feeLabel}`
                  : "Cancel it"}
          </button>
          <button
            ref={first}
            type="button"
            onClick={() => leave(onClose)}
            disabled={pending}
            {...studentButton("ghost", "w-full sm:w-auto")}
          >
            Keep the class
          </button>
        </div>
      </div>
    </div>
  );
}
