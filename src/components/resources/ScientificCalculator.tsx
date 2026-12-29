"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { asFraction, CalcError, evaluate, formatResult, type AngleUnit } from "@/lib/resources/calculator";

/**
 * The on-screen scientific calculator: the same one beside a practice
 * question and in the mock exam room, so nothing is new on exam day.
 * Keyboard works too (digits, operators, brackets, Enter, Backspace, Esc).
 * Everything runs in the browser; nothing is sent anywhere.
 */

type Key = { put: string; label: string; kind: "fn" | "num" | "op" | "ctl" | "eq"; aria?: string };

const KEYS: Key[] = [
  { put: "sin(", label: "sin", kind: "fn" },
  { put: "cos(", label: "cos", kind: "fn" },
  { put: "tan(", label: "tan", kind: "fn" },
  { put: "(", label: "(", kind: "fn" },
  { put: ")", label: ")", kind: "fn" },
  { put: "sin⁻¹(", label: "sin⁻¹", kind: "fn", aria: "inverse sine" },
  { put: "cos⁻¹(", label: "cos⁻¹", kind: "fn", aria: "inverse cosine" },
  { put: "tan⁻¹(", label: "tan⁻¹", kind: "fn", aria: "inverse tangent" },
  { put: "log(", label: "log", kind: "fn" },
  { put: "ln(", label: "ln", kind: "fn" },
  { put: "²", label: "x²", kind: "fn", aria: "squared" },
  { put: "^", label: "xʸ", kind: "fn", aria: "to the power" },
  { put: "√(", label: "√", kind: "fn", aria: "square root" },
  { put: "∛(", label: "∛", kind: "fn", aria: "cube root" },
  { put: "!", label: "n!", kind: "fn", aria: "factorial" },
  { put: "7", label: "7", kind: "num" },
  { put: "8", label: "8", kind: "num" },
  { put: "9", label: "9", kind: "num" },
  { put: "DEL", label: "⌫", kind: "ctl", aria: "delete" },
  { put: "AC", label: "AC", kind: "ctl", aria: "clear all" },
  { put: "4", label: "4", kind: "num" },
  { put: "5", label: "5", kind: "num" },
  { put: "6", label: "6", kind: "num" },
  { put: "×", label: "×", kind: "op", aria: "times" },
  { put: "÷", label: "÷", kind: "op", aria: "divide" },
  { put: "1", label: "1", kind: "num" },
  { put: "2", label: "2", kind: "num" },
  { put: "3", label: "3", kind: "num" },
  { put: "+", label: "+", kind: "op", aria: "plus" },
  { put: "−", label: "−", kind: "op", aria: "minus" },
  { put: "0", label: "0", kind: "num" },
  { put: ".", label: ".", kind: "num", aria: "point" },
  { put: "π", label: "π", kind: "fn", aria: "pi" },
  { put: "C", label: "nCr", kind: "fn", aria: "choose" },
  { put: "×10^(", label: "EXP", kind: "fn", aria: "times ten to the power" },
  { put: "Ans", label: "Ans", kind: "fn", aria: "previous answer" },
  { put: "e", label: "e", kind: "fn" },
  { put: "S⇔D", label: "S⇔D", kind: "fn", aria: "switch fraction and decimal" },
  { put: "=", label: "=", kind: "eq", aria: "equals" },
];

const LOOK: Record<Key["kind"], string> = {
  fn: "bg-[#2f7bff]/14 text-[#14397f] hover:bg-[#2f7bff]/22",
  num: "bg-white/85 text-[#0b1530] ring-1 ring-[#2f7bff]/12 hover:bg-white",
  op: "bg-[#2f7bff]/25 text-[#0b1530] hover:bg-[#2f7bff]/35",
  ctl: "bg-[#0b1530]/10 text-[#26334f] hover:bg-[#0b1530]/16",
  eq: "bg-[#f6871f] text-[#0b1530] hover:bg-[#ff9638] col-span-2",
};

export function ScientificCalculator({
  className = "",
  compact = false,
  onResult,
  insert,
  exam = false,
}: {
  className?: string;
  /** The mock exam room: like the IB's on-screen calculator, no fraction-decimal switch. */
  exam?: boolean;
  compact?: boolean;
  /** Told after every "=": the expression and the shown result. */
  onResult?: (expr: string, value: number, shown: string) => void;
  /** Text to type into the expression; a new object each time, so the same text can go in twice. */
  insert?: { text: string } | null;
}) {
  const [expr, setExpr] = useState("");
  const [out, setOut] = useState("0");
  const [error, setError] = useState<string | null>(null);
  const [angle, setAngle] = useState<AngleUnit>("deg");
  const [fraction, setFraction] = useState(false);
  const [last, setLast] = useState(0);
  const ans = useRef(0);
  const fresh = useRef(false);

  const run = useCallback(() => {
    try {
      const value = evaluate(expr, { angle, ans: ans.current });
      ans.current = value;
      setLast(value);
      setOut(formatResult(value));
      setFraction(false);
      setError(null);
      fresh.current = true;
      onResult?.(expr, value, formatResult(value));
    } catch (e) {
      setError(e instanceof CalcError ? e.message : "Check the expression.");
    }
  }, [expr, angle, onResult]);

  const press = useCallback(
    (put: string) => {
      setError(null);
      if (put === "=") return run();
      if (put === "AC") {
        setExpr("");
        setOut("0");
        setFraction(false);
        return;
      }
      if (put === "DEL") {
        setExpr((e) => e.replace(/(sin⁻¹\(|cos⁻¹\(|tan⁻¹\(|sin\(|cos\(|tan\(|log\(|ln\(|√\(|∛\(|×10\^\(|Ans|.)$/u, ""));
        return;
      }
      if (put === "S⇔D") {
        const f = asFraction(ans.current);
        if (!f) return setError("This answer has no simple fraction form.");
        setFraction((on) => !on);
        return;
      }
      setExpr((e) => {
        // After "=", an operator carries on from Ans; anything else starts fresh.
        if (fresh.current) {
          fresh.current = false;
          return /^[+−×÷^²!C]/.test(put) ? `Ans${put}` : put;
        }
        return e + put;
      });
    },
    [run],
  );

  useEffect(() => {
    // Only when the calculator (or nothing) has focus: typing in an answer box is not calculator input.
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest?.("[data-ibg-calc]")) return;
      const map: Record<string, string> = { "*": "×", "/": "÷", "-": "−", Enter: "=", "=": "=", Backspace: "DEL", Escape: "AC" };
      const put = map[event.key] ?? (/^[0-9.+()^!]$/.test(event.key) ? event.key : null);
      if (!put) return;
      event.preventDefault();
      press(put);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press]);

  // Each insert goes in once: `press` changes with every keystroke, which re-runs this effect.
  const inserted = useRef<object | null>(null);
  useEffect(() => {
    if (!insert || inserted.current === insert) return;
    inserted.current = insert;
    void Promise.resolve().then(() => press(insert.text));
  }, [insert, press]);

  const shown = fraction ? (asFraction(last) ?? out) : out;

  return (
    <section
      data-ibg-calc=""
      tabIndex={-1}
      aria-label="Scientific calculator"
      className={`rounded-2xl border border-white/70 bg-[#dfeaff]/80 p-3 text-[#0b1530] shadow-[0_18px_40px_-22px_rgba(28,71,168,.6)] outline-none backdrop-blur-xl backdrop-saturate-150 ${className}`}
    >
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <span className="text-sm font-semibold text-[#41506b]">Scientific</span>
        <button
          type="button"
          onClick={() => setAngle((a) => (a === "deg" ? "rad" : "deg"))}
          aria-label={`Angle unit ${angle === "deg" ? "degrees" : "radians"}; switch`}
          className="rounded-md border border-[#2f7bff]/30 px-2 py-0.5 font-mono text-xs font-semibold hover:bg-white/60"
        >
          {angle === "deg" ? "DEG" : "RAD"}
        </button>
      </div>
      <div className="mb-3 rounded-xl bg-white/80 px-3 py-2 text-right font-mono text-[#0b1530]" aria-live="polite">
        <div className="min-h-5 truncate text-sm text-[#41506b]">{expr || " "}</div>
        <div className={`truncate font-semibold ${compact ? "text-xl" : "text-2xl"}`}>{shown}</div>
        {error && <div className="mt-0.5 text-left font-sans text-xs font-semibold text-[#b42318]">{error}</div>}
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {KEYS.map((key) => (
          <button
            key={key.label}
            type="button"
            aria-label={key.aria ?? key.label}
            onClick={() => press(key.put)}
            disabled={exam && key.put === "S⇔D"}
            title={exam && key.put === "S⇔D" ? "Not on the exam calculator" : undefined}
            className={`${compact ? "h-9" : "h-11"} rounded-[10px] font-mono disabled:cursor-not-allowed disabled:opacity-35 ${key.label.length > 3 ? "text-[11px]" : "text-[15px]"} font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#f6871f] ${LOOK[key.kind]}`}
          >
            {key.label}
          </button>
        ))}
      </div>
    </section>
  );
}
