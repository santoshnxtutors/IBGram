"use client";

import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";

import { findFormulae, formulaeFor } from "@/lib/resources/formulae";
import type { DpCourse } from "@/lib/resources/programme";

import { FloatingWindow } from "./FloatingWindow";

/**
 * The formula booklet, in a floating window like the calculator: the real
 * exam gives candidates one, so the mock exam room and practice do too. MYP
 * shows the MYP 4–5 results; a DP course (AA or AI) shows its own booklet,
 * on every paper, with the HL-only formulae marked HL. Written by IBGram;
 * searchable, drawn with KaTeX.
 */

type Katex = { renderToString: (tex: string, opts: object) => string };

export function FormulaBooklet({
  open,
  onClose,
  onToggle,
  course = null,
}: {
  open: boolean;
  onClose: () => void;
  onToggle?: () => void;
  /** A DP maths course: its booklet instead of the MYP one. */
  course?: DpCourse | null;
}) {
  const [katex, setKatex] = useState<Katex | null>(null);
  const [find, setFind] = useState("");

  useEffect(() => {
    if (!open || katex) return;
    let live = true;
    void import("katex").then((m) => live && setKatex((m.default ?? m) as Katex));
    return () => {
      live = false;
    };
  }, [open, katex]);

  const sections = useMemo(() => formulaeFor(course), [course]);
  const shown = useMemo(() => findFormulae(sections, find), [sections, find]);

  return (
    <FloatingWindow
      open={open}
      onClose={onClose}
      onToggle={onToggle}
      storageKey="ibg_formulae_v1"
      title={course ? `Formulae: Maths ${course}` : "Formulae"}
      shortcut="b"
      dark={false}
      tips={
        course
          ? "The formulae for your course, in topic order, like the booklet you have on every DP maths paper. HL marks the HL-only ones. Search by name, for example cosine, binomial or Euler. Alt+B opens or closes it."
          : "The formulae you may need, like the booklet in the on-screen exam. Search by name, for example cosine, cone or log. Alt+B opens or closes it."
      }
      defaultW={380}
      minW={300}
      maxW={640}
      defaultRight={320}
      defaultTop={130}
      barText="Formulae"
    >
      {() => (
        <div className="flex flex-col">
          <label className="mx-2.5 mt-2.5 flex items-center gap-2 rounded-lg border border-[#d6deea] px-2 focus-within:border-[#1c47a8]">
            <Search aria-hidden className="size-3.5 text-[#7a88a3]" />
            <input
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder="Find a formula"
              aria-label="Find a formula"
              className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none"
            />
          </label>
          <div className="max-h-[min(60vh,32rem)] overflow-y-auto px-2.5 pb-3 pr-3">
            {shown.length === 0 && <p className="px-1 py-4 text-sm text-[#5d6b85]">No formula by that name.</p>}
            {shown.map((s) => (
              <section key={s.title} className="mt-3">
                <h3 className="mb-1 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[#5d6b85]">{s.title}</h3>
                <dl className="divide-y divide-[#eef2f8] rounded-lg border border-[#e3eaf3]">
                  {s.lines.map((l) => (
                    <div key={l.name} className="px-2.5 py-2">
                      <dt className="flex items-center gap-1.5 text-[11px] font-semibold text-[#41506b]">
                        {l.name}
                        {l.hl && <span className="rounded bg-[#fff4d6] px-1 font-mono text-[9px] font-bold tracking-wider text-[#8a5a00]">HL</span>}
                      </dt>
                      <dd className="overflow-x-auto overflow-y-hidden pb-0.5 pt-1 text-[14px] text-[#0b1530]">
                        {katex ? (
                          <span dangerouslySetInnerHTML={{ __html: katex.renderToString(l.tex, { throwOnError: false, output: "html" }) }} />
                        ) : (
                          <span className="font-mono text-xs text-[#7a88a3]">…</span>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      )}
    </FloatingWindow>
  );
}
