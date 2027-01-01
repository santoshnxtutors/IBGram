"use client";

import { type RefObject, useEffect, useMemo, useState } from "react";

import type { PartKind } from "@/lib/resources/types";
import { hasMaths, type Piece, readAnswer, readWritten } from "@/lib/resources/written-maths";

type Katex = { renderToString: (tex: string, opts: object) => string };
type Drawn = { pieces: readonly Piece[]; draw: Katex };
let loaded: Katex | null = null;

/** KaTeX, fetched only when there is maths to draw. */
function useKatex(wanted: boolean): Katex | null {
  const [katex, setKatex] = useState<Katex | null>(loaded);
  useEffect(() => {
    if (!wanted || katex) return;
    let live = true;
    void import("katex").then((m) => {
      loaded = (m.default ?? m) as Katex;
      if (live) setKatex(loaded);
    });
    return () => {
      live = false;
    };
  }, [wanted, katex]);
  return katex;
}

/** Lines of words and maths, once they can be drawn. Null when there is no maths in them. */
export function useDrawn(lines: Piece[][]): Piece[][] | null {
  const wanted = lines.some(hasMaths);
  return useKatex(wanted) && wanted ? lines : null;
}

/** The same for what a student typed. */
export const useWritten = (text: string) => useDrawn(useMemo(() => readWritten(text), [text]));

function Line({ pieces, draw }: Drawn) {
  return pieces.map((p, i) =>
    "text" in p ? <span key={i}>{p.text}</span> : <span key={i} dangerouslySetInnerHTML={{ __html: draw.renderToString(`\\displaystyle ${p.latex}`, { throwOnError: false, output: "html" }) }} />,
  );
}

/** Their writing as it would stand on paper. Their words are plain text; only KaTeX's own output is HTML. */
export function Written({ lines }: { lines: readonly (readonly Piece[])[] }) {
  return lines.map((pieces, i) => (
    <span key={i} className={`break-words whitespace-pre-wrap ${lines.length > 1 ? "block min-h-7" : ""}`}>
      {loaded && <Line pieces={pieces} draw={loaded} />}
    </span>
  ));
}

/**
 * Stands where a typing box stands once they have left it. One press opens the box again, with the cursor at the end.
 * The box itself stays in the page (`sr-only`) for the keyboard and for a screen reader: this is only how it looks.
 */
export function DrawnBox({ lines, field, className }: { lines: readonly (readonly Piece[])[]; field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>; className: string }) {
  const open = () => {
    const box = field.current;
    box?.focus();
    box?.setSelectionRange(box.value.length, box.value.length);
  };
  return (
    <div aria-hidden onClick={open} className={`cursor-text overflow-x-auto ${className}`}>
      <Written lines={lines} />
    </div>
  );
}

/** Under a box while they type: only the lines with maths in them. */
export function DrawnBelow({ lines }: { lines: readonly (readonly Piece[])[] }) {
  return (
    <div aria-hidden className="mt-1.5 overflow-x-auto rounded-lg bg-[#2f7bff]/[.06] px-3 py-1.5 text-base leading-7 text-[#0b1530]">
      <Written lines={lines.filter(hasMaths)} />
    </div>
  );
}

/** The same for writing that is only read. */
export function WrittenText({ text }: { text: string }) {
  const lines = useWritten(text);
  return lines ? <Written lines={lines} /> : text;
}

/** "You wrote: x = 3/4", drawn the way the marker read it. */
export function GivenAnswer({ given, kind }: { given: string; kind: PartKind }) {
  const lines = useDrawn(useMemo(() => readAnswer(given, kind), [given, kind]));
  return lines ? <Written lines={lines} /> : <span className="font-mono">{given}</span>;
}
