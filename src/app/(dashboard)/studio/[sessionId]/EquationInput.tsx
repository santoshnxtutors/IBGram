"use client";

import { useCallback, useMemo, useRef, useState } from "react";

import { type FunctionName, MathsSyntaxError } from "@/lib/studio/maths";
import { renderExpression } from "@/lib/studio/pages";

/**
 * Equation entry: a symbol palette over a plain text input.
 *
 * ## This is a deliberate substitution for MathLive, which §T6 names
 *
 * MathLive is **not installed and is not added here**, for three reasons:
 *
 *   1. **It is about a megabyte**, on top of Excalidraw's megabyte and
 *      JSXGraph's. §5.7.1 says the whole Studio architecture turns on the
 *      phone connections these lessons actually run over, and a tutor who
 *      types one equation in a lesson should not pay for a second editor.
 *   2. **The app already has the hard part.** `src/lib/studio/maths.ts` is a
 *      recursive-descent parser with an allow-list of functions and no
 *      `eval`, written because the expression arrives over the data channel
 *      from another person's browser. MathLive produces LaTeX, which would
 *      then need a *second* parser to become something plottable — a new
 *      grammar to get wrong, in the one place in this product where getting it
 *      wrong is arbitrary code execution in a child's session.
 *   3. **The keypad is the actual requirement.** What a tutor needs is the
 *      symbols reachable without hunting: a power, a root, π, the trig and log
 *      functions. That is this file. What MathLive adds beyond it is rendered
 *      two-dimensional typesetting while you type, which is nice and is not
 *      what the plan asks the feature to achieve.
 *
 * **If a tutor asks for stacked fractions and proper typesetting, MathLive is
 * the right answer and this is the wrong one.** The substitution is a size and
 * safety trade, not a claim that a text input is better.
 *
 * ## Parsed, never evaluated
 *
 * Every keystroke goes through `parse` (via `renderExpression`) and nothing
 * else. There is no `new Function` and no `eval` in this file or in the module
 * it calls — and `onCommit` only ever fires with a string that parsed, so the
 * caller's `compile` cannot be handed something unchecked.
 *
 * The preview shows the expression **as the parser grouped it**, not as it was
 * typed. That is the point: a tutor who types `1/2x` sees `1 / 2 · x`, which
 * is what the parser did with it and almost never what they meant. An echo of
 * their own keystrokes would hide the one mistake the preview exists to catch.
 *
 * The errors are the parser's own, surfaced unchanged. They are written for a
 * 16-year-old — "A bracket is not closed." — and replacing them with "invalid
 * expression" teaches nobody anything.
 */

/**
 * The function keys, typed as the parser's own allow-list.
 *
 * `FunctionName` is `keyof typeof FUNCTIONS` in `maths.ts`, so a key the
 * parser does not have fails the typecheck instead of failing in a lesson.
 * The parser also knows `sinh`, `cosh`, `tanh`, `floor` and `ceil`; they are
 * left off the keypad because sixteen buttons at 360px is a wall, and they
 * still work if typed.
 */
const FUNCTION_KEYS: readonly FunctionName[] = [
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "ln",
  "log",
  "sqrt",
  "abs",
];

/** The structural symbols, with the caret landing where the next keystroke goes. */
const SYMBOL_KEYS: readonly { label: string; insert: string; caret: number; name: string }[] = [
  { label: "x", insert: "x", caret: 1, name: "x" },
  { label: "xⁿ", insert: "^", caret: 1, name: "to the power of" },
  { label: "√", insert: "sqrt()", caret: 5, name: "square root" },
  { label: "a/b", insert: "/", caret: 1, name: "divided by" },
  { label: "( )", insert: "()", caret: 1, name: "brackets" },
  { label: "π", insert: "pi", caret: 2, name: "pi" },
  { label: "e", insert: "e", caret: 1, name: "e" },
];

type Props = {
  /** An observer may read the preview but never commit. */
  canEdit: boolean;
  /**
   * What to do with an expression that parsed — plot it, or put it on the
   * board. Only ever called with a string `parse` accepted.
   */
  onCommit: (expression: string) => void;
  /** The verb on the button, in the tutor's own words. */
  action?: string;
};

export function EquationInput({ canEdit, onCommit, action = "Add" }: Props) {
  const [draft, setDraft] = useState("");
  const field = useRef<HTMLInputElement | null>(null);

  /**
   * The parse result for what is typed right now.
   *
   * One parse per keystroke, in a `useMemo`, so the preview and the button's
   * enabled state cannot disagree about whether the expression is valid.
   */
  const parsed = useMemo((): { preview: string } | { problem: string } | null => {
    if (!draft.trim()) return null;
    try {
      return { preview: renderExpression(draft) };
    } catch (caught) {
      return {
        problem:
          caught instanceof MathsSyntaxError
            ? caught.message
            : "That expression could not be read. Try something like x^2 - 3x + 2.",
      };
    }
  }, [draft]);

  const valid = parsed !== null && "preview" in parsed;

  /**
   * Insert a symbol where the caret is, not at the end.
   *
   * A palette that appends is useless for anything but the first character —
   * the tutor is usually fixing the middle of an expression.
   */
  const put = useCallback((insert: string, caret: number) => {
    const input = field.current;
    if (!input) return;
    const start = input.selectionStart ?? draft.length;
    const end = input.selectionEnd ?? start;
    const next = draft.slice(0, start) + insert + draft.slice(end);
    setDraft(next);
    // After React has written the value, or the caret snaps back to the end.
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + caret, start + caret);
    });
  }, [draft]);

  const commit = useCallback(() => {
    if (!canEdit || !valid) return;
    onCommit(draft.trim());
    setDraft("");
  }, [canEdit, valid, onCommit, draft]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <input
          ref={field}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
          disabled={!canEdit}
          placeholder="x^2 - 3x + 2"
          aria-label="Equation"
          aria-invalid={parsed !== null && "problem" in parsed}
          aria-describedby="equation-preview"
          maxLength={500}
          className="ac-num min-w-0 flex-1 rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
          style={{
            minHeight: 44,
            borderColor:
              parsed !== null && "problem" in parsed
                ? "var(--ac-danger)"
                : "var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink)",
          }}
        />
        <button
          type="button"
          onClick={commit}
          disabled={!canEdit || !valid}
          className="shrink-0 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold"
          style={{
            minHeight: 44,
            background: valid ? "var(--ac-navy-500)" : "var(--ac-surface-2)",
            color: valid ? "#fff" : "var(--ac-ink-3)",
            border: valid ? "none" : "1px solid var(--ac-line)",
          }}
        >
          {action}
        </button>
      </div>

      {canEdit ? (
        <div className="flex flex-col gap-1.5">
          <ul className="flex flex-wrap gap-1.5" aria-label="Symbols">
            {SYMBOL_KEYS.map((key) => (
              <li key={key.insert}>
                <button
                  type="button"
                  onClick={() => put(key.insert, key.caret)}
                  aria-label={key.name}
                  className="ac-num rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
                  style={{
                    minHeight: 44,
                    minWidth: 44,
                    borderColor: "var(--ac-line-strong)",
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink)",
                  }}
                >
                  {key.label}
                </button>
              </li>
            ))}
          </ul>

          <ul className="flex flex-wrap gap-1.5" aria-label="Functions">
            {FUNCTION_KEYS.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  // `name(` with the caret inside, and the closing bracket
                  // already there: an unclosed bracket is the single most
                  // common thing the parser rejects.
                  onClick={() => put(`${name}()`, name.length + 1)}
                  aria-label={name}
                  className="ac-num rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
                  style={{
                    minHeight: 44,
                    borderColor: "var(--ac-line)",
                    background: "var(--ac-surface-2)",
                    color: "var(--ac-ink)",
                  }}
                >
                  {name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* The preview and the error share one slot, so they can never both show. */}
      <div id="equation-preview">
        {parsed === null ? (
          <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            Type or tap an expression. <span className="ac-num">2x</span>,{" "}
            <span className="ac-num">sin(x)</span> and <span className="ac-num">pi</span> all
            work.
          </p>
        ) : "problem" in parsed ? (
          <p role="alert" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
            {parsed.problem}
          </p>
        ) : (
          <p
            role="status"
            className="text-[length:var(--ac-text-xs)]"
            style={{ color: "var(--ac-ink-2)" }}
          >
            Reads as <span className="ac-num" style={{ color: "var(--ac-ink)" }}>{parsed.preview}</span>
          </p>
        )}
      </div>
    </div>
  );
}
