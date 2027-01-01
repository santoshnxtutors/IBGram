"use client";

import { useEffect, useMemo, useState } from "react";

import { hasMaths, type Piece, readWritten } from "@/lib/resources/written-maths";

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

/** What a student typed, in lines of words and maths. Null when there is no maths in it, or it cannot be drawn yet. */
export function useWritten(text: string): Piece[][] | null {
  const lines = useMemo(() => readWritten(text), [text]);
  const wanted = lines.some(hasMaths);
  return useKatex(wanted) && wanted ? lines : null;
}

function Line({ pieces, draw }: Drawn) {
  return pieces.map((p, i) =>
    "text" in p ? <span key={i}>{p.text}</span> : <span key={i} dangerouslySetInnerHTML={{ __html: draw.renderToString(`\\displaystyle ${p.latex}`, { throwOnError: false, output: "html" }) }} />,
  );
}

/** Their writing as it would stand on paper. Their words are plain text; only KaTeX's own output is HTML. */
export function Written({ lines }: { lines: readonly (readonly Piece[])[] }) {
  return lines.map((pieces, i) => (
    <span key={i} className="block min-h-7 break-words whitespace-pre-wrap">
      {loaded && <Line pieces={pieces} draw={loaded} />}
    </span>
  ));
}

/** The same for writing that is only read. */
export function WrittenText({ text }: { text: string }) {
  const lines = useWritten(text);
  return lines ? <Written lines={lines} /> : text;
}
