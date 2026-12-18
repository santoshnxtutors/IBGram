"use client";

import { useEffect, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import { ChemError, parseChem, prettyChem } from "@/lib/resources/chem";
import { previewAnswer } from "@/lib/resources/math-preview";

import { useSubject } from "./SubjectContext";

/**
 * Maths keys and a "Reads as" preview under an answer box.
 *
 * The keys type the same plain text the marker reads (^, √( ), π, ±,
 * abs( )), so nothing typed with them can be marked differently from typing
 * it by hand. With text selected, a key wraps it: select "x+1", press the
 * fraction key, and it becomes (x+1)/( ) with the cursor in the bottom.
 *
 * The preview draws the answer as it will be read (math-preview.ts), so a
 * missing bracket shows up before Check, not after it.
 */

type Key = { label: string; title: string; t: string; tSel?: string };

// "|" is where the cursor lands; "§" is the selected text.
const MAIN: Key[] = [
  { label: "a⁄b", title: "Fraction", t: "(|)/()", tSel: "(§)/(|)" },
  { label: "x²", title: "Squared", t: "^2|", tSel: "(§)^2|" },
  { label: "xⁿ", title: "Power", t: "^(|)", tSel: "(§)^(|)" },
  { label: "√", title: "Square root", t: "√(|)", tSel: "√(§)|" },
  { label: "( )", title: "Brackets", t: "(|)", tSel: "(§)|" },
  { label: "π", title: "Pi", t: "π|" },
  { label: "±", title: "Plus or minus", t: "±|" },
  { label: "×", title: "Times", t: "×|" },
  { label: "÷", title: "Divide", t: "÷|" },
  { label: "|x|", title: "Absolute value", t: "abs(|)", tSel: "abs(§)|" },
];

const TABS: { name: string; keys: Key[] }[] = [
  {
    name: "Functions",
    keys: [
      { label: "sin", title: "Sine", t: "sin(|)", tSel: "sin(§)|" },
      { label: "cos", title: "Cosine", t: "cos(|)", tSel: "cos(§)|" },
      { label: "tan", title: "Tangent", t: "tan(|)", tSel: "tan(§)|" },
      { label: "sin⁻¹", title: "Inverse sine", t: "asin(|)", tSel: "asin(§)|" },
      { label: "cos⁻¹", title: "Inverse cosine", t: "acos(|)", tSel: "acos(§)|" },
      { label: "tan⁻¹", title: "Inverse tangent", t: "atan(|)", tSel: "atan(§)|" },
      { label: "log", title: "Log base 10", t: "log(|)", tSel: "log(§)|" },
      { label: "ln", title: "Natural log", t: "ln(|)", tSel: "ln(§)|" },
      { label: "eˣ", title: "e to the power", t: "e^(|)", tSel: "e^(§)|" },
      { label: "°", title: "Degrees", t: "°|" },
      { label: ",", title: "Next value", t: ", |" },
      { label: "or", title: "Another answer", t: " or |" },
    ],
  },
  {
    name: "Symbols",
    keys: ["≤", "≥", "≠", "≈", "<", ">", "∞", "θ", "α", "β", "Δ", "∠", "⊥", "∥", "∈", "∪", "∩", "ℕ", "ℤ", "ℚ", "ℝ"].map((c) => ({
      label: c,
      title: c,
      t: `${c}|`,
    })),
  },
  {
    name: "Science",
    keys: [
      { label: "×10ⁿ", title: "Times ten to the power", t: "×10^(|)", tSel: "(§)×10^(|)" },
      ...["m/s", "m/s²", "N", "J", "W", "Pa", "kg/m³", "V", "A", "Ω", "Hz", "°C", "K", "mol", "g/mol"].map((u) => ({ label: u, title: `Unit ${u}`, t: ` ${u}|` })),
      ...["λ", "μ", "Δ", "θ", "ρ", "≈", "∝", "→"].map((c) => ({ label: c, title: c, t: `${c}|` })),
    ],
  },
  {
    name: "Chemistry",
    keys: [
      { label: "→", title: "Reacts to give", t: " → |" },
      { label: "⇌", title: "Equilibrium", t: " ⇌ |" },
      ...["₂", "₃", "₄", "₅", "₆"].map((c) => ({ label: `x${c}`, title: `Subscript ${"₀₁₂₃₄₅₆₇₈₉".indexOf(c)}`, t: `${c}|` })),
      ...["⁺", "⁻", "²⁺", "³⁺", "²⁻"].map((c) => ({ label: c, title: `Charge ${c}`, t: `${c}|` })),
      { label: "(s)", title: "Solid", t: "(s)|" },
      { label: "(l)", title: "Liquid", t: "(l)|" },
      { label: "(g)", title: "Gas", t: "(g)|" },
      { label: "(aq)", title: "Aqueous", t: "(aq)|" },
      { label: "e⁻", title: "Electron", t: "e⁻|" },
      { label: "°C", title: "Degrees Celsius", t: "°C|" },
      { label: "ΔH", title: "Enthalpy change", t: "ΔH|" },
    ],
  },
];

// The graph's function boxes: only what a function of x can use.
const GRAPH_MAIN: Key[] = MAIN.filter((k) => !["Plus or minus", "Times", "Divide"].includes(k.title));
const GRAPH_TABS: { name: string; keys: Key[] }[] = [
  { name: "Functions", keys: TABS[0].keys.filter((k) => !["Degrees", "Next value", "Another answer"].includes(k.title)) },
];

type Field = HTMLInputElement | HTMLTextAreaElement;

function press(field: Field | null, value: string, onChange: (v: string) => void, key: Key) {
  const start = field?.selectionStart ?? value.length;
  const end = field?.selectionEnd ?? value.length;
  const sel = value.slice(start, end);
  const tpl = sel && key.tSel ? key.tSel : key.t;
  const filled = tpl.replace("§", sel);
  const caret = filled.indexOf("|");
  const text = filled.replace("|", "");
  const next = value.slice(0, start) + text + value.slice(end);
  if (field && next.length > field.maxLength && field.maxLength > 0) return;
  onChange(next);
  requestAnimationFrame(() => {
    if (!field) return;
    field.focus();
    const at = start + (caret < 0 ? text.length : caret);
    field.setSelectionRange(at, at);
  });
}

/** The chemistry preview: as it will read, or why it cannot be read. Never says whether it is right. */
function readChem(value: string): { text: string } | { error: string } | null {
  if (!value.trim()) return null;
  try {
    parseChem(value);
    return { text: prettyChem(value) };
  } catch (e) {
    return { error: e instanceof ChemError ? e.message : "We cannot read this yet." };
  }
}

type Katex = { renderToString: (tex: string, opts: object) => string };

export function MathKeys({
  field,
  value,
  onChange,
  open,
  preview = true,
  set = "answer",
  prefix = "",
  chem = false,
}: {
  /** A chemistry formula or equation answer: Chemistry keys first, and the preview reads it as chemistry. */
  chem?: boolean;
  field: RefObject<Field | null>;
  value: string;
  onChange: (value: string) => void;
  /** Keys show while the answer box is in use; the preview shows whenever there is an answer. */
  open: boolean;
  preview?: boolean;
  /** "graph": the keys a function of x can use, smaller, for the graph tool. */
  set?: "answer" | "graph";
  /** Drawn before the preview, e.g. "y_1 =" in the graph tool. */
  prefix?: string;
}) {
  const [tab, setTab] = useState<string | null>(null);
  const small = set === "graph";
  const profile = useSubject();
  const mainKeys = small ? GRAPH_MAIN : MAIN;
  // The subject's own set comes first (Chemistry, Science); maths keeps Functions first and no Science set.
  const tabs = small
    ? GRAPH_TABS
    : chem || profile.keysTab
      ? [...TABS.filter((t) => t.name === (chem ? "Chemistry" : profile.keysTab)), ...TABS.filter((t) => t.name !== (chem ? "Chemistry" : profile.keysTab))]
      : TABS.filter((t) => t.name !== "Science");
  const [katex, setKatex] = useState<Katex | null>(null);
  const chemReads = chem && preview ? readChem(value) : null;
  const reads = preview && !chem ? previewAnswer(value) : null;

  // KaTeX only once there is something to draw.
  useEffect(() => {
    if (!reads || katex) return;
    let live = true;
    void import("katex").then((m) => live && setKatex((m.default ?? m) as Katex));
    return () => {
      live = false;
    };
  }, [reads, katex]);

  const keyBtn =
    `${small ? "h-7 min-w-7 px-1.5 text-xs" : "h-8 min-w-9 px-2 text-[13px]"} shrink-0 rounded-md border border-[var(--ac-line)] bg-[var(--ac-surface)] font-mono font-semibold text-[var(--ac-ink)] transition-colors hover:border-[var(--ac-navy-500)] hover:bg-[var(--ac-navy-50)]`;
  const keys = (list: Key[]) =>
    list.map((k) => (
      <button
        key={k.title + k.label}
        type="button"
        title={k.title}
        aria-label={k.title}
        // Keep the cursor and the selection in the answer box.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => press(field.current, value, onChange, k)}
        className={keyBtn}
      >
        {k.label}
      </button>
    ));

  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {chemReads && (
        <div className="flex min-h-7 flex-wrap items-center gap-2 text-[13px]" aria-live="polite">
          {"text" in chemReads ? (
            <>
              <span className="font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                Reads as
              </span>
              <span className="rounded-md px-2 py-0.5 font-mono text-[15px]" style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink)" }}>
                {chemReads.text}
              </span>
            </>
          ) : (
            <span className="font-semibold" style={{ color: "var(--ac-warn)" }}>
              {chemReads.error}
            </span>
          )}
        </div>
      )}
      {reads && (
        <div className="flex min-h-7 flex-wrap items-center gap-2 text-[13px]" aria-live="polite">
          {"latex" in reads ? (
            <>
              <span className="font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                Reads as
              </span>
              {katex ? (
                <span
                  className="rounded-md px-2 py-0.5 text-[15px]"
                  style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink)" }}
                  dangerouslySetInnerHTML={{ __html: katex.renderToString(`\\displaystyle ${prefix ? `${prefix} ` : ""}${reads.latex}`, { throwOnError: false, output: "html" }) }}
                />
              ) : null}
            </>
          ) : (
            <span className="font-semibold" style={{ color: "var(--ac-warn)" }}>
              {reads.error}
            </span>
          )}
        </div>
      )}
      {open && (
        <div className="flex flex-col gap-1.5" role="toolbar" aria-label="Maths keys">
          <div className="flex flex-wrap items-center gap-1">
            {keys(mainKeys)}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setTab((t) => (t ? null : tabs[0].name))}
              aria-expanded={Boolean(tab)}
              className={`ml-1 inline-flex ${small ? "h-7 text-xs" : "h-8 text-[13px]"} items-center gap-1 rounded-md px-2 font-bold`}
              style={{ color: "var(--ac-navy-500)" }}
            >
              {small ? "sin, ln…" : "More"} {tab ? <ChevronUp aria-hidden className="size-3.5" /> : <ChevronDown aria-hidden className="size-3.5" />}
            </button>
          </div>
          {tab && (
            <div className="rounded-lg border p-1.5" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}>
              <div className={tabs.length > 1 ? "mb-1.5 flex gap-1" : "hidden"}>
                {tabs.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setTab(t.name)}
                    aria-pressed={tab === t.name}
                    className={`rounded-md px-2.5 py-1 text-xs font-bold ${tab === t.name ? "bg-[var(--ac-navy-500)] text-white" : "text-[var(--ac-ink-2)] hover:bg-white"}`}
                  >
                    {t.name}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1">{keys(tabs.find((t) => t.name === tab)?.keys ?? [])}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
