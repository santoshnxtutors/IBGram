"use client";

import { useCallback, useState } from "react";

import { FloatingWindow } from "./FloatingWindow";
import { ScientificCalculator } from "./ScientificCalculator";

/**
 * The scientific calculator in a floating window (see FloatingWindow): over
 * the question bank, a ladder rung, a mastery set or the exam room.
 *
 * - Collapsed, its bar still shows the last answer.
 * - Recent answers sit under the keys: tap one to put it back in.
 * - Alt+C opens and closes it.
 */

const BASE = 300; // the width the keys are drawn for; other widths scale from it
const RECENT = 6;

type Recent = { expr: string; value: number; shown: string };

const TIPS =
  "Click the calculator, then type: digits, + − × ÷ ^ ( ) and Enter work from the keyboard. DEG/RAD switches the angle unit. Ans reuses your last answer; S⇔D turns a decimal into a fraction. EXP enters ×10^ (3 EXP 4 is 30 000). Alt+C opens or closes the calculator.";

/** A recent answer as calculator input: negatives bracketed, tiny or huge numbers in EXP form. */
function asInput(value: number): string {
  const abs = Math.abs(value);
  let text: string;
  if (abs !== 0 && (abs < 1e-6 || abs >= 1e12)) {
    const [m, e] = abs.toExponential(9).split("e");
    text = `${Number(m)}×10^(${Number(e) < 0 ? "−" : ""}${Math.abs(Number(e))})`;
  } else {
    text = String(Number(abs.toPrecision(12)));
  }
  return value < 0 ? `(−${text})` : text;
}

export function FloatingCalculator({ open, onClose, onToggle, exam = false }: { open: boolean; onClose: () => void; onToggle?: () => void; exam?: boolean }) {
  const [recent, setRecent] = useState<Recent[]>([]);
  const [insert, setInsert] = useState<{ text: string } | null>(null);

  const onResult = useCallback((expr: string, value: number, shown: string) => {
    setRecent((r) => [{ expr, value, shown }, ...r.filter((x) => x.shown !== shown)].slice(0, RECENT));
  }, []);

  return (
    <FloatingWindow
      open={open}
      onClose={onClose}
      onToggle={onToggle}
      storageKey="ibg_calc_v2"
      title="Calculator"
      shortcut="c"
      tips={TIPS}
      // The owner's pick (17 Dec 2026): opens at 260 wide, just under the course tab row; ↺ returns to it.
      defaultW={260}
      minW={240}
      maxW={480}
      barText={recent[0] ? `= ${recent[0].shown}` : undefined}
    >
      {(width) => (
        <div style={{ zoom: width / BASE }}>
          <ScientificCalculator compact className="!rounded-none !pt-0 !shadow-none" onResult={onResult} insert={insert} exam={exam} />
          {recent.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 px-3 pb-3 pr-8">
              <span className="mr-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-[#c7dcf5]/80">Recent</span>
              {recent.map((r) => (
                <button
                  key={r.shown}
                  type="button"
                  onClick={() => setInsert({ text: asInput(r.value) })}
                  title={`${r.expr} = ${r.shown} · tap to use`}
                  className="max-w-[9rem] truncate rounded-md bg-white/10 px-2 py-0.5 font-mono text-xs hover:bg-white/20"
                >
                  {r.shown}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </FloatingWindow>
  );
}
