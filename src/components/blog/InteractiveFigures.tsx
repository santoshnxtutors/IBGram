"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { Check, RotateCcw, X } from "lucide-react";

/**
 * The two blog blocks the reader can touch, written in a post body as
 *
 *   :::quiz <title>        rows: question | correct answer | wrong | wrong...
 *   :::checklist <title>   rows: item | detail
 *
 * Every question, option and item is in the server HTML, so crawlers read the
 * same text the reader sees; only the answer state lives in the browser.
 */

type Rows = string[][];

/** Stable order that hides the correct option without Math.random (which would break hydration). */
function shuffled(options: string[], seed: string): string[] {
  const hash = (s: string) => [...(seed + s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);
  return [...options].sort((a, b) => hash(a) - hash(b));
}

export function Quiz({ rows, note }: { rows: Rows; note?: string }) {
  const questions = rows
    .map(([q, correct, ...wrong]) => ({ q, correct, options: shuffled([correct, ...wrong.filter(Boolean)], q) }))
    .filter((x) => x.q && x.correct);
  const [picked, setPicked] = useState<Record<number, string>>({});
  // What a screen reader hears after each pick; colour and icon alone say nothing to it.
  const [said, setSaid] = useState("");
  const first = useRef<HTMLButtonElement>(null);
  const answered = Object.keys(picked).length;
  const score = questions.filter((x, i) => picked[i] === x.correct).length;

  return (
    <div className="space-y-6">
      {questions.map((x, i) => {
        const choice = picked[i];
        return (
          <fieldset key={x.q} className="space-y-2.5">
            <legend className="mb-2 text-sm font-black leading-snug text-foreground">
              {i + 1}. {x.q}
            </legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {x.options.map((opt, j) => {
                const isRight = opt === x.correct;
                const state = !choice ? "idle" : isRight ? "right" : opt === choice ? "wrong" : "dim";
                return (
                  <button
                    key={opt}
                    ref={i === 0 && j === 0 ? first : undefined}
                    type="button"
                    // aria-disabled, not disabled: a disabled button drops the focus it holds to <body>.
                    aria-disabled={choice ? true : undefined}
                    aria-pressed={opt === choice}
                    onClick={() => {
                      if (choice) return;
                      setPicked((p) => ({ ...p, [i]: opt }));
                      setSaid(
                        opt === x.correct
                          ? `Question ${i + 1}: correct.`
                          : `Question ${i + 1}: not quite. The answer is ${x.correct}.`,
                      );
                    }}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-left text-sm font-bold transition-colors ${choice ? "cursor-default " : ""}${
                      state === "idle"
                        ? "border-border/60 bg-background hover:border-primary/50 hover:bg-primary/5"
                        : state === "right"
                          ? "border-emerald-600/50 bg-emerald-600/10 text-foreground"
                          : state === "wrong"
                            ? "border-red-600/50 bg-red-600/10 text-foreground"
                            : "border-border/40 bg-muted/20 text-muted-foreground"
                    }`}
                  >
                    <span>{opt}</span>
                    {state === "right" && <Check aria-label="Correct answer" className="size-4 shrink-0 text-emerald-700" />}
                    {state === "wrong" && <X aria-label="Your answer, incorrect" className="size-4 shrink-0 text-red-700" />}
                  </button>
                );
              })}
            </div>
          </fieldset>
        );
      })}
      <div aria-live="polite" className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-4">
        <span className="text-sm font-black text-foreground">
          <span className="sr-only">{said} </span>
          {answered < questions.length
            ? `${answered} of ${questions.length} answered`
            : `You scored ${score} of ${questions.length}`}
        </span>
        {answered > 0 && (
          <button
            type="button"
            onClick={() => {
              setPicked({});
              setSaid("");
              // The button unmounts with the answers; put focus back at the first question.
              first.current?.focus();
            }}
            className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-[0.12em] text-primary hover:text-primary/80"
          >
            <RotateCcw className="size-3.5" /> Try again
          </button>
        )}
      </div>
      {note && answered === questions.length && <p className="text-sm font-medium text-muted-foreground">{note}</p>}
    </div>
  );
}

const CHANGE = "ibg-checklist";
const subscribe = (cb: () => void) => {
  window.addEventListener("storage", cb);
  window.addEventListener(CHANGE, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(CHANGE, cb);
  };
};

/** Ticks persist per checklist title in localStorage, so a reader can come back to it. */
export function Checklist({ title, rows }: { title: string; rows: Rows }) {
  const key = `ibg-check:${title}`;
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return window.localStorage.getItem(key) ?? "";
      } catch {
        return "";
      }
    },
    () => "",
  );
  const done = new Set(raw.split(",").filter(Boolean).map(Number));
  const toggle = (i: number) => {
    const next = new Set(done);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    try {
      window.localStorage.setItem(key, [...next].join(","));
    } catch {
      // Private mode or full storage: the tick cannot persist, and nothing else depends on it.
    }
    window.dispatchEvent(new Event(CHANGE));
  };
  const pct = rows.length ? Math.round((done.size / rows.length) * 100) : 0;

  return (
    <div>
      <div className="mb-4 flex items-center gap-3">
        <span className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-muted/40">
          <span className="absolute inset-y-0 left-0 rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
        </span>
        <span aria-live="polite" className="w-24 shrink-0 text-right text-xs font-black text-primary">
          {done.size} of {rows.length} done
        </span>
      </div>
      <ul className="space-y-2">
        {rows.map(([item, detail], i) => {
          const id = `${key}-${i}`.replace(/[^a-z0-9-]/gi, "-");
          const on = done.has(i);
          return (
            <li key={item + i}>
              <label
                htmlFor={id}
                className={`flex cursor-pointer gap-3 rounded-xl border p-3.5 transition-colors ${
                  on ? "border-primary/40 bg-primary/5" : "border-border/60 bg-background hover:border-primary/30"
                }`}
              >
                <input id={id} type="checkbox" checked={on} onChange={() => toggle(i)} className="mt-0.5 size-4 shrink-0 accent-primary" />
                <span>
                  <span className={`block text-sm font-bold ${on ? "text-muted-foreground line-through" : "text-foreground"}`}>{item}</span>
                  {detail && <span className="mt-0.5 block text-xs font-medium leading-snug text-muted-foreground">{detail}</span>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
