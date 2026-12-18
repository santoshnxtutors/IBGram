"use client";

import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";

import { FloatingWindow } from "./FloatingWindow";

/**
 * The formula booklet, in a floating window like the calculator: the real
 * on-screen exam gives candidates one, so the mock exam room and practice do
 * too. Standard results for MYP 4–5 Extended mathematics, written by IBGram;
 * searchable, drawn with KaTeX.
 */

type Line = { name: string; tex: string };
const SECTIONS: { title: string; lines: Line[] }[] = [
  {
    title: "Number",
    lines: [
      { name: "Percentage change", tex: "\\dfrac{\\text{new} - \\text{original}}{\\text{original}} \\times 100\\%" },
      { name: "Compound interest", tex: "A = P\\left(1 + \\dfrac{r}{100}\\right)^{n}" },
      { name: "Depreciation", tex: "A = P\\left(1 - \\dfrac{r}{100}\\right)^{n}" },
      { name: "Standard form", tex: "a \\times 10^{k},\\quad 1 \\le a < 10,\\ k \\in \\mathbb{Z}" },
    ],
  },
  {
    title: "Algebra",
    lines: [
      { name: "Quadratic formula, for ax² + bx + c = 0", tex: "x = \\dfrac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}" },
      { name: "Discriminant", tex: "\\Delta = b^2 - 4ac" },
      { name: "Difference of two squares", tex: "a^2 - b^2 = (a + b)(a - b)" },
      { name: "Laws of indices", tex: "a^m a^n = a^{m+n},\\quad \\dfrac{a^m}{a^n} = a^{m-n},\\quad (a^m)^n = a^{mn}" },
      { name: "Fractional and negative indices", tex: "a^{-n} = \\dfrac{1}{a^n},\\quad a^{\\frac{m}{n}} = \\sqrt[n]{a^m},\\quad a^0 = 1" },
      { name: "Logarithms", tex: "a^x = b \\iff x = \\log_a b" },
      { name: "Laws of logarithms", tex: "\\log_a xy = \\log_a x + \\log_a y,\\quad \\log_a \\dfrac{x}{y} = \\log_a x - \\log_a y,\\quad \\log_a x^n = n\\log_a x" },
      { name: "Change of base", tex: "\\log_a b = \\dfrac{\\log b}{\\log a}" },
      { name: "Arithmetic sequence", tex: "u_n = u_1 + (n - 1)d,\\quad S_n = \\dfrac{n}{2}\\big(2u_1 + (n - 1)d\\big)" },
      { name: "Geometric sequence", tex: "u_n = u_1 r^{\\,n-1},\\quad S_n = \\dfrac{u_1(1 - r^n)}{1 - r},\\ r \\ne 1" },
    ],
  },
  {
    title: "Coordinate geometry",
    lines: [
      { name: "Gradient", tex: "m = \\dfrac{y_2 - y_1}{x_2 - x_1}" },
      { name: "Straight line", tex: "y = mx + c,\\quad y - y_1 = m(x - x_1)" },
      { name: "Distance", tex: "d = \\sqrt{(x_2 - x_1)^2 + (y_2 - y_1)^2}" },
      { name: "Midpoint", tex: "\\left(\\dfrac{x_1 + x_2}{2},\\ \\dfrac{y_1 + y_2}{2}\\right)" },
      { name: "Perpendicular lines", tex: "m_1 m_2 = -1" },
      { name: "Magnitude of a vector", tex: "\\left|\\begin{pmatrix} x \\\\ y \\end{pmatrix}\\right| = \\sqrt{x^2 + y^2}" },
    ],
  },
  {
    title: "Trigonometry",
    lines: [
      { name: "Pythagoras", tex: "a^2 + b^2 = c^2" },
      { name: "Right-angled triangle", tex: "\\sin\\theta = \\dfrac{\\text{opp}}{\\text{hyp}},\\ \\cos\\theta = \\dfrac{\\text{adj}}{\\text{hyp}},\\ \\tan\\theta = \\dfrac{\\text{opp}}{\\text{adj}}" },
      { name: "Sine rule", tex: "\\dfrac{a}{\\sin A} = \\dfrac{b}{\\sin B} = \\dfrac{c}{\\sin C}" },
      { name: "Cosine rule", tex: "a^2 = b^2 + c^2 - 2bc\\cos A,\\quad \\cos A = \\dfrac{b^2 + c^2 - a^2}{2bc}" },
      { name: "Area of a triangle", tex: "A = \\tfrac{1}{2}ab\\sin C" },
    ],
  },
  {
    title: "Mensuration",
    lines: [
      { name: "Triangle", tex: "A = \\tfrac{1}{2}bh" },
      { name: "Trapezium", tex: "A = \\tfrac{1}{2}(a + b)h" },
      { name: "Circle", tex: "A = \\pi r^2,\\quad C = 2\\pi r" },
      { name: "Arc and sector", tex: "\\ell = \\dfrac{\\theta}{360}\\times 2\\pi r,\\quad A = \\dfrac{\\theta}{360}\\times \\pi r^2" },
      { name: "Prism and cylinder", tex: "V = Ah,\\quad V_{\\text{cylinder}} = \\pi r^2 h" },
      { name: "Pyramid and cone", tex: "V = \\tfrac{1}{3}Ah,\\quad V_{\\text{cone}} = \\tfrac{1}{3}\\pi r^2 h" },
      { name: "Sphere", tex: "V = \\tfrac{4}{3}\\pi r^3,\\quad S = 4\\pi r^2" },
      { name: "Curved surfaces", tex: "S_{\\text{cylinder}} = 2\\pi r h,\\quad S_{\\text{cone}} = \\pi r \\ell" },
    ],
  },
  {
    title: "Statistics and probability",
    lines: [
      { name: "Mean", tex: "\\bar{x} = \\dfrac{\\sum x}{n} = \\dfrac{\\sum fx}{\\sum f}" },
      { name: "Interquartile range", tex: "\\text{IQR} = Q_3 - Q_1" },
      { name: "Outlier rule", tex: "x < Q_1 - 1.5\\,\\text{IQR}\\ \\text{ or }\\ x > Q_3 + 1.5\\,\\text{IQR}" },
      { name: "Complement", tex: "P(A') = 1 - P(A)" },
      { name: "Either event", tex: "P(A \\cup B) = P(A) + P(B) - P(A \\cap B)" },
      { name: "Independent events", tex: "P(A \\cap B) = P(A)\\,P(B)" },
      { name: "Conditional probability", tex: "P(A \\mid B) = \\dfrac{P(A \\cap B)}{P(B)}" },
    ],
  },
];

type Katex = { renderToString: (tex: string, opts: object) => string };

export function FormulaBooklet({ open, onClose, onToggle }: { open: boolean; onClose: () => void; onToggle?: () => void }) {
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

  const shown = useMemo(() => {
    const term = find.trim().toLowerCase();
    if (!term) return SECTIONS;
    return SECTIONS.map((s) => ({
      ...s,
      lines: s.title.toLowerCase().includes(term) ? s.lines : s.lines.filter((l) => l.name.toLowerCase().includes(term)),
    })).filter((s) => s.lines.length);
  }, [find]);

  return (
    <FloatingWindow
      open={open}
      onClose={onClose}
      onToggle={onToggle}
      storageKey="ibg_formulae_v1"
      title="Formulae"
      shortcut="b"
      dark={false}
      tips="The formulae you may need, like the booklet in the on-screen exam. Search by name, for example cosine, cone or log. Alt+B opens or closes it."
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
                      <dt className="text-[11px] font-semibold text-[#41506b]">{l.name}</dt>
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
