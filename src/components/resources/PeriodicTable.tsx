"use client";

import { useMemo, useState } from "react";
import { Search } from "lucide-react";

import { CATEGORY_NAME, ELEMENTS, type Category, type Element } from "@/lib/resources/periodic";

import { FloatingWindow } from "./FloatingWindow";

/**
 * The periodic table in a floating window, like the interactive table the
 * on-screen science exams give: tap an element for its name, number, group,
 * period and relative atomic mass; search by name or symbol.
 */

const TINT: Record<Category, string> = {
  alkali: "#fde2d6",
  "alkaline-earth": "#fdedc9",
  transition: "#dfe8f7",
  "post-transition": "#e3eef0",
  metalloid: "#e7e2f6",
  nonmetal: "#ddf2e3",
  halogen: "#f6e0ef",
  "noble-gas": "#e9dcf7",
  lanthanoid: "#f3eadc",
  actinoid: "#f1e1dc",
};

export function PeriodicTable({ open, onClose, onToggle }: { open: boolean; onClose: () => void; onToggle?: () => void }) {
  const [picked, setPicked] = useState<Element | null>(null);
  const [find, setFind] = useState("");
  const hits = useMemo(() => {
    const term = find.trim().toLowerCase();
    if (!term) return null;
    return new Set(ELEMENTS.filter((e) => e.symbol.toLowerCase() === term || e.name.toLowerCase().startsWith(term) || String(e.z) === term).map((e) => e.z));
  }, [find]);
  const shown = picked ?? (hits && hits.size === 1 ? ELEMENTS.find((e) => hits.has(e.z)) ?? null : null);

  return (
    <FloatingWindow
      open={open}
      onClose={onClose}
      onToggle={onToggle}
      storageKey="ibg_periodic_v1"
      title="Periodic table"
      shortcut="p"
      dark={false}
      tips="Tap an element for its details, or search by name, symbol or atomic number. Relative atomic masses are to one decimal place; a number in brackets is the mass number of the longest-lived isotope. Alt+P opens or closes it."
      defaultW={560}
      minW={420}
      maxW={980}
      defaultRight={24}
      defaultTop={120}
      barText={shown ? `${shown.symbol} · ${shown.mass}` : "Periodic table"}
    >
      {(w) => {
        const cell = Math.floor((w - 20) / 18);
        const small = cell < 34;
        return (
          <div className="flex flex-col gap-2 p-2.5">
            <div className="flex items-center gap-2">
              <label className="flex flex-1 items-center gap-2 rounded-lg border border-[#d6deea] px-2 focus-within:border-[#1c47a8]">
                <Search aria-hidden className="size-3.5 text-[#7a88a3]" />
                <input
                  value={find}
                  onChange={(e) => {
                    setFind(e.target.value);
                    setPicked(null);
                  }}
                  placeholder="Find an element"
                  aria-label="Find an element"
                  className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none"
                />
              </label>
            </div>
            <div className="flex min-h-12 items-center gap-3 rounded-lg bg-[#f4f7fb] px-3 py-1.5 text-sm text-[#0b1530]" aria-live="polite">
              {shown ? (
                <>
                  <span className="grid size-11 shrink-0 place-items-center rounded-md text-lg font-bold" style={{ background: TINT[shown.category] }}>
                    {shown.symbol}
                  </span>
                  <span className="leading-tight">
                    <b>{shown.name}</b> · atomic number {shown.z}
                    <br />
                    <span className="text-[#41506b]">
                      Relative atomic mass {shown.mass} · {shown.group ? `group ${shown.group}` : CATEGORY_NAME[shown.category]} · period {shown.period}
                    </span>
                  </span>
                </>
              ) : (
                <span className="text-[#5d6b85]">Tap an element to see its details.</span>
              )}
            </div>
            <div
              role="grid"
              aria-label="Periodic table of the elements"
              className="grid gap-px"
              style={{ gridTemplateColumns: `repeat(18, ${cell}px)`, gridTemplateRows: `repeat(7, ${cell}px) ${Math.round(cell / 3)}px repeat(2, ${cell}px)` }}
            >
              {ELEMENTS.map((e) => {
                const dim = hits && !hits.has(e.z);
                const on = shown?.z === e.z;
                return (
                  <button
                    key={e.z}
                    type="button"
                    role="gridcell"
                    aria-label={`${e.name}, ${e.symbol}, atomic number ${e.z}, relative atomic mass ${e.mass}`}
                    onClick={() => setPicked(e)}
                    className={`relative flex flex-col items-center justify-center rounded-[3px] leading-none text-[#0b1530] transition-opacity ${on ? "ring-2 ring-[#1c47a8]" : "hover:ring-1 hover:ring-[#1c47a8]"}`}
                    style={{ gridRow: e.row, gridColumn: e.col, background: TINT[e.category], opacity: dim ? 0.25 : 1 }}
                  >
                    {!small && <span className="absolute left-0.5 top-0.5 text-[8px] text-[#41506b]">{e.z}</span>}
                    <span className={`font-bold ${small ? "text-[10px]" : "text-[13px]"}`}>{e.symbol}</span>
                    {!small && <span className="text-[8px] text-[#41506b]">{e.mass}</span>}
                  </button>
                );
              })}
            </div>
            <ul className="flex flex-wrap gap-x-3 gap-y-1 pr-6 text-[10px] text-[#41506b]">
              {(Object.keys(CATEGORY_NAME) as Category[]).map((c) => (
                <li key={c} className="flex items-center gap-1">
                  <span className="size-2.5 rounded-sm" style={{ background: TINT[c] }} />
                  {CATEGORY_NAME[c]}
                </li>
              ))}
            </ul>
          </div>
        );
      }}
    </FloatingWindow>
  );
}
