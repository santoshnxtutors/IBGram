"use client";

import { useState } from "react";
import { Check, X } from "lucide-react";

import { parseNumbers } from "@/lib/resources/marking";

import { Rich } from "./Rich";

/**
 * "Try the marker": the public example from the homepage (x² − 5x + 6 = 0),
 * marked in the browser exactly the way a paid question is marked on the
 * server, line by line against its scheme. Public on purpose — it is the
 * homepage's own example, not a question from any paid set.
 */

const SAMPLES = ["x = 2 or x = 3", "3, 2", "x = 2", "2, 3, 6"];

export function MarkerDemo({ questionHtml }: { questionHtml: string }) {
  const [input, setInput] = useState("");
  const [marked, setMarked] = useState<null | { lines: { code: string; text: string; ok: boolean }[]; note: string | null }>(null);

  function mark(value = input) {
    const values = parseNumbers(value);
    if (!values) {
      setMarked({ lines: [], note: value.trim() ? "That could not be read as numbers. Try “x = 2 or x = 3”." : "Type your answer first." });
      return;
    }
    const near = (target: number) => values.some((v) => Math.abs(v - target) < 1e-9);
    const extras = values.filter((v) => Math.abs(v - 2) > 1e-9 && Math.abs(v - 3) > 1e-9).length;
    const lines = [
      { code: "M1", text: "Factorises: (x − 2)(x − 3) = 0", ok: near(2) || near(3) },
      { code: "A1", text: "x = 2", ok: near(2) },
      { code: "A1", text: "x = 3", ok: near(3) },
    ];
    // Each value that does not fit takes back an answer mark, last first.
    for (let left = extras, i = lines.length - 1; left > 0 && i > 0; i -= 1) {
      if (lines[i].ok) {
        lines[i].ok = false;
        left -= 1;
      }
    }
    setMarked({ lines, note: extras ? "An extra value that does not fit costs a mark." : null });
  }

  const got = marked?.lines.filter((line) => line.ok).length ?? 0;

  return (
    <div className="relative rounded-[1.25rem] border border-border bg-card shadow-[0_24px_60px_-30px_rgba(15,35,80,0.45)]">
      <div className="flex items-center justify-between border-b border-border px-5 py-3 font-mono text-[11px] font-semibold text-muted-foreground">
        <span>Try the marker</span>
        <span>[Maximum mark: 3]</span>
      </div>
      <div className="px-5 pb-5 pt-4">
        <div className="flex items-start gap-3">
          <span className="font-mono text-sm font-bold text-primary">1.</span>
          <Rich html={questionHtml} className="text-[15px] font-medium text-foreground" />
        </div>
        <form
          className="mt-4 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            mark();
          }}
        >
          <label htmlFor="demo-answer" className="sr-only">
            Your answer
          </label>
          <input
            id="demo-answer"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setMarked(null);
            }}
            placeholder="x = …"
            autoComplete="off"
            inputMode="text"
            className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--ac-line-strong)] bg-background px-3.5 font-mono text-[15px] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/25"
          />
          <button
            type="submit"
            className="h-11 shrink-0 cursor-pointer rounded-xl bg-foreground px-4 text-sm font-bold text-background transition-colors hover:bg-primary"
          >
            Mark it
          </button>
        </form>
        <div className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Example answers">
          {SAMPLES.map((sample) => (
            <button
              key={sample}
              type="button"
              onClick={() => {
                setInput(sample);
                mark(sample);
              }}
              className="cursor-pointer rounded-md border border-border bg-background px-2 py-1 font-mono text-[11px] font-semibold text-foreground/75 transition-colors hover:border-primary/50 hover:text-primary"
            >
              {sample}
            </button>
          ))}
        </div>

        <div aria-live="polite" className="mt-4 min-h-[7.5rem]">
          {marked && marked.lines.length > 0 && (
            <div className="rs-rise rounded-xl border border-border bg-background font-mono text-[13px]">
              {marked.lines.map((line, i) => (
                <div key={i} className="flex items-center justify-between gap-3 border-b border-border px-3.5 py-2 last:border-b-0">
                  <span className={line.ok ? "text-foreground" : "text-muted-foreground line-through decoration-1"}>{line.text}</span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold ${
                      line.ok ? "bg-primary/10 text-primary" : "bg-destructive/10 text-destructive"
                    }`}
                  >
                    {line.ok ? <Check aria-hidden className="size-3" /> : <X aria-hidden className="size-3" />}
                    {line.ok ? line.code : line.code.replace("1", "0")}
                    <span className="sr-only">{line.ok ? " awarded" : " not awarded"}</span>
                  </span>
                </div>
              ))}
              <div className="flex items-center justify-between px-3.5 py-2.5 font-sans">
                <span className="text-[12px] font-semibold text-muted-foreground">{marked.note ?? "Marked against the scheme, line by line."}</span>
                <span className="text-base font-extrabold tabular-nums text-foreground">{got} / 3</span>
              </div>
            </div>
          )}
          {marked && marked.lines.length === 0 && (
            <p className="rs-rise rounded-xl border border-border bg-background px-3.5 py-3 text-[13px] font-semibold text-muted-foreground">{marked.note}</p>
          )}
          {!marked && (
            <p className="px-1 text-[12px] font-medium leading-relaxed text-muted-foreground">
              Type it the way you would write it. The marker reads “x = 2 or x = 3”, fractions, surds and units, then
              awards each mark-scheme line.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
