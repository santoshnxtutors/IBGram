"use client";

import { Minus, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { type Control, type DeepPage as Page, KEEP } from "@/lib/resources/deep-pages";

import { Rich } from "../Rich";
import { button, Num } from "./parts";
import { SCENE } from "./scenes";
import type { State } from "./scenes/types";
import { WriteThenSee } from "./Writing";

/** Every number of the picture before the student touches it. */
export function firstState(page: Page): State {
  const out: Record<string, number> = { ...SCENE[page.scene].start };
  for (const c of page.controls ?? []) {
    if (c.kind === "slide" || c.kind === "count") out[c.key] = c.value;
    if (c.kind === "type") for (const k of c.keys) out[k] ??= 0;
    if (c.kind === "choose") Object.assign(out, c.options[0].set);
  }
  return out;
}

/** A number or a formula in the letters of the maths; words stay as the words around them. */
const written = (value: string) => (/[a-z]{2}/i.test(value) ? value : `<span class="rs-value">${value.replace(/[a-z]/g, "<i>$&</i>")}</span>`);
/** What the picture finds, in the gaps of a text. It comes from the picture's own code, never from a person. */
const fill = (html: string, values: Record<string, string>) => html.replace(/\[\[(\w+)\]\]/g, (_, name: string) => written(values[name] ?? ""));

/** A number that runs to its new value; at once for those who asked for less movement. */
function useGlide(to: number): number {
  const [now, setNow] = useState(to);
  const from = useRef(to);
  useEffect(() => {
    if (from.current === to) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const [began, first] = [performance.now(), from.current];
    let frame = 0;
    const go = (t: number) => {
      const k = still ? 1 : Math.min(1, Math.max(0, (t - began) / 700));
      from.current = k === 1 ? to : first + (to - first) * (1 - (1 - k) ** 3);
      setNow(from.current);
      if (k < 1) frame = requestAnimationFrame(go);
    };
    frame = requestAnimationFrame(go);
    return () => cancelAnimationFrame(frame);
  }, [to]);
  return now;
}

function Picture({ page, seen }: { page: Page; seen: readonly State[] }) {
  const scene = SCENE[page.scene];
  const s = seen[seen.length - 1];
  const glide = useGlide(scene.glide?.(s) ?? 0);
  return (
    <svg viewBox="0 0 480 360" role="img" aria-label={page.alt} className="mx-auto block max-h-[21rem] w-full font-['Plus_Jakarta_Sans',sans-serif] @max-xl:max-h-72">
      {scene.draw(s, seen, glide).parts}
    </svg>
  );
}

const white = "rounded-xl bg-white/75 px-4 py-3 ring-1 ring-[#3892c8]/18";
const small = "rounded-xl border px-3.5 py-1.5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8]";
const free = "border-[#cbd5e3] bg-white text-[#0b1530] enabled:hover:bg-[#f4f8fe] disabled:opacity-45";

function Typed({ name, value, onSet }: { name: string; value: number; onSet: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  const [of, setOf] = useState(value);
  // The number changed somewhere else: a sample point was chosen.
  if (of !== value) {
    setOf(value);
    setText(String(value));
  }
  return (
    <label className="flex items-center gap-1.5">
      <i>{name}</i>
      <input
        type="number"
        step="1"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const v = e.target.valueAsNumber;
          if (!Number.isFinite(v) || Math.abs(v) > 999) return;
          setOf(v);
          onSet(v);
        }}
        className="w-16 rounded-lg border border-[#cbd5e3] bg-white px-2 py-1.5"
      />
    </label>
  );
}

function ControlView({ c, s, set, act, values }: { c: Control; s: State; set: (next: State) => void; act: (does: string) => State | null; values: Record<string, string> }) {
  const id = useId();
  switch (c.kind) {
    case "slide":
      return (
        <div>
          <label htmlFor={id} className="block text-[15px] font-semibold text-[#0b1530]">
            <Rich as="span" html={fill(c.label, values)} />
          </label>
          <input id={id} type="range" min={c.min} max={c.max} step={c.step} value={s[c.key]} onChange={(e) => set({ ...s, [c.key]: e.target.valueAsNumber })} className="block h-9 w-full cursor-pointer accent-[#2f7bff]" />
          {c.ends && (
            <p aria-hidden className="flex justify-between text-sm text-[#41506b]">
              {c.ends.map((e, i) => (
                <Rich key={i} as="span" html={e} />
              ))}
            </p>
          )}
        </div>
      );
    case "choose":
      return (
        <div role="group" className={`flex flex-wrap gap-2 ${c.beside ? "" : "justify-center"}`}>
          {c.options.map((o, i) => {
            const on = Object.entries(o.set).every(([k, v]) => s[k] === v);
            return (
              <button key={i} type="button" aria-pressed={on} onClick={() => set({ ...s, ...o.set })} className={`${small} ${on ? "rs-glass-on border-transparent" : free}`}>
                <Rich as="span" html={o.label} />
              </button>
            );
          })}
        </div>
      );
    case "press":
      return (
        <div role="group" className={`flex flex-wrap gap-2 ${c.beside ? "" : "justify-center"}`}>
          {c.buttons.map((b) => {
            const next = act(b.does);
            return (
              <button key={b.does} type="button" disabled={!next} onClick={() => next && set(next)} className={`${small} ${free}`}>
                <Rich as="span" html={b.label} />
              </button>
            );
          })}
        </div>
      );
    case "count":
      return (
        <div role="group" className="grid grid-cols-[minmax(0,8.5rem)_auto_2rem_auto] items-center justify-start gap-2">
          <Rich as="span" html={c.label} />
          {([-1, 0, 1] as const).map((by) =>
            by ? (
              <button key={by} type="button" aria-label={by < 0 ? "One less" : "One more"} disabled={s[c.key] + by < c.min || s[c.key] + by > c.max} onClick={() => set({ ...s, [c.key]: s[c.key] + by })} className={`${small} ${free} py-2`}>
                {by < 0 ? <Minus aria-hidden className="size-4" /> : <Plus aria-hidden className="size-4" />}
              </button>
            ) : (
              <output key={by} className="rs-value text-center font-bold">
                {s[c.key]}
              </output>
            ),
          )}
        </div>
      );
    case "type":
      return (
        <div role="group" className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Rich as="span" html={c.label} className="basis-full" />
          {c.keys.map((k) => (
            <Typed key={k} name={k} value={s[k]} onSet={(v) => set({ ...s, [k]: v })} />
          ))}
        </div>
      );
  }
}

/** A reason in small questions. An open answer leaves one line, and the lines together are the proof. */
function Questions({ page, title }: { page: Page; title: React.ReactNode }) {
  const steps = page.steps ?? [];
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const done = at === steps.length;
  const k = Math.min(at, steps.length - 1);
  const shown = done || open ? k + 1 : k;
  const go = () => {
    if (done) setAt(0);
    else if (open) setAt(at + 1);
    setOpen(!done && !open);
  };
  return (
    <div className="grid items-start gap-x-7 gap-y-4 @xl:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
      <Picture page={page} seen={[{ n: shown, k }]} />
      <div className="flex min-w-0 flex-col gap-3">
        {title}
        {page.text && <Rich html={page.text} />}
        <ol aria-label="What we know so far" className="flex flex-col gap-1.5">
          {steps.slice(0, shown).map((s, i) => (
            <li key={i} className="flex items-baseline gap-3 rounded-xl bg-white/70 px-3 py-1.5">
              <Num>{i + 1}</Num>
              <Rich as="span" html={s.line} className="min-w-0" />
            </li>
          ))}
        </ol>
        <div role="status" className={white}>
          {done ? (
            <Rich html={page.end ?? ""} />
          ) : (
            <>
              <Rich html={steps[k].q} className="font-semibold" />
              {open ? <Rich html={steps[k].a} className="mt-2" /> : <p className="mt-2 text-[15px] text-[#41506b]">Say your answer first. Then open it.</p>}
            </>
          )}
        </div>
        <button type="button" onClick={go} className={`${button.glass} self-start`}>
          {done ? "Start again" : !open ? "Show the answer" : at === steps.length - 1 ? "Finish" : "Next question"}
        </button>
      </div>
    </div>
  );
}

/** One deeper page: a picture to move, a few words, and what it shows once they have moved it. */
export function DeepPage({ page }: { page: Page }) {
  const scene = SCENE[page.scene];
  const [seen, setSeen] = useState<readonly State[]>(() => [firstState(page)]);
  const [guess, setGuess] = useState<string | null>(null);
  const s = seen[seen.length - 1];
  const set = (next: State) => setSeen((was) => [...was, next]);
  const values = scene.values?.(s, seen) ?? {};
  const waits = !!page.guess && guess === null;
  const found = !waits && (scene.found?.(seen) ?? true);

  const title = <Rich as="span" html={page.title} className="block text-xl leading-snug font-bold text-[#14397f]!" />;
  if (page.steps) return <Questions page={page} title={title} />;

  const controls = (beside: boolean) => (page.controls ?? []).filter((c) => !!c.beside === beside).map((c, i) => <ControlView key={i} c={c} s={s} set={set} act={(does) => scene.act?.(s, does) ?? null} values={values} />);
  const line = page.say?.[scene.say?.(s, seen) ?? ""];
  const said = line && (
    <div role="status" className={white}>
      <Rich html={fill(line, values)} />
    </div>
  );
  const readings = (
    <>
      {page.read && (
        <dl className={`${white} grid grid-cols-[minmax(0,max-content)_auto] items-baseline justify-start gap-x-4 gap-y-1`}>
          {page.read.map((r, i) => (
            <div key={i} className="contents">
              <dt className="text-[15px] text-[#41506b]">
                <Rich as="span" html={r.label} />
              </dt>
              <dd className="font-bold text-[#0b1530]">
                <Rich as="span" html={fill(r.value, values)} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {said}
    </>
  );
  const under = !!page.read && !page.readBeside;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid items-start gap-x-7 gap-y-4 @xl:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-3 @xl:order-last">
          {title}
          {page.text && <Rich html={fill(page.text, values)} />}
          {page.guess && waits && (
            <>
              <Rich html={page.guess.ask} />
              <p className="font-bold text-[#0b1530]">Guess first.</p>
              <div role="group" aria-label="Your guess" className="flex flex-wrap gap-2">
                {page.guess.options.map((o, i) => (
                  <button key={i} type="button" onClick={() => setGuess(o)} className={`${small} ${free}`}>
                    <Rich as="span" html={o} />
                  </button>
                ))}
              </div>
            </>
          )}
          {page.guess && guess !== null && (
            <>
              <p>
                Your guess: <Rich as="span" html={guess} className="font-bold" />. Now test it.
              </p>
              <Rich html={page.guess.then} />
            </>
          )}
          {!waits && controls(true)}
          {!waits && !under && readings}
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <Picture page={page} seen={seen} />
          {controls(false)}
          {under && readings}
        </div>
      </div>
      <div role="status" className="empty:hidden">
        {found && (page.look || page.more) && (
          <div className="grid gap-3 @xl:grid-flow-col @xl:auto-cols-fr">
            {page.look && <Rich html={page.look} className="rs-tone-lilac rounded-xl px-4 py-3" />}
            {page.more?.map((m, i) => (
              <div key={i} className={i % 2 ? "rs-tone-lilac rounded-xl px-4 py-3" : white}>
                <Rich as="span" html={m.title} className="block font-bold" />
                <Rich html={m.text} />
              </div>
            ))}
          </div>
        )}
      </div>
      {page.keep && (
        <div className="rs-tone-lilac rounded-xl px-4 py-3">
          <p className="rs-tone-head text-sm font-bold">Keep this sentence</p>
          <Rich as="span" html={page.keep.sentence} className="mt-1 block text-[17px] font-bold" />
          <Rich html={page.keep.ask} className="mt-3" />
          <WriteThenSee place={KEEP} ask={page.keep.ask} label="In your own words" placeholder="Say it as if to a friend." ours={page.keep.ours} show="Compare with ours" />
        </div>
      )}
    </div>
  );
}
