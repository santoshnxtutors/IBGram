"use client";

import { ArrowLeft, BookOpen, Layers, ListChecks, Loader2, RotateCcw, RotateCw, Search, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { around, type Book, dpLabel, FLOORS, gapBefore, onRoute, type Standing, standingOf, trailTo, type ViewConcept } from "@/lib/resources/concept-map";
import { pathLine, pathScene, type Stand, TURN } from "@/lib/resources/path-scene";
import type { TopicView } from "@/lib/resources/suite-dashboard";

import { Rich } from "../Rich";
import { button, Eyebrow, Panel } from "./parts";

/** A floor's colour: the plane, the edge of its ideas and its label. Never green or orange: those say how the student is doing. */
const TONE = ["#64748b", "#0e7490", "#1c47a8", "#6d28d9", "#9d174d"];

/** A name on its lines and the box they need, so that room is made for it before anything is drawn. */
function boxOf(name: string, main: boolean, small: boolean, tag: string) {
  const letter = small ? 6.9 : 8.1;
  const most = small ? 12 : 17;
  const lines: string[] = [];
  for (const word of name.split(" ")) {
    const last = lines.length - 1;
    if (last >= 0 && lines[last].length + 1 + word.length <= most) lines[last] += ` ${word}`;
    else lines.push(word);
  }
  return { lines, tag, w: Math.max(...lines.map((l) => l.length * letter), tag.length * 6.4) + (small ? 16 : main ? 54 : 46), h: lines.length * (small ? 15 : 17.5) + (tag ? 14 : 0) + (main ? 22 : 17) };
}
/** Which DP course holds an idea on a DP floor; nothing when the page already shows one course only. */
const tagOf = (c: ViewConcept, route: Book | null) => (route || c.level < 3 ? "" : dpLabel(c, true));

const calm = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const byName = (all: ReadonlyMap<string, ViewConcept>, ids: readonly string[]) => ids.flatMap((id) => all.get(id) ?? []);

/** The width a box really has; a fixed guess until it is measured. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return { ref, width };
}

const STATE: Record<Standing["state"], { word: string; colour: string }> = {
  strong: { word: "Strong", colour: "#0f7a6e" },
  started: { word: "In progress", colour: "#d96f0b" },
  new: { word: "Not tried yet", colour: "#64748b" },
};

/** "Not tried yet" is an empty ring, so the three differ without their colours. */
const dot = (s: Standing["state"]) => (s === "new" ? { background: "#fff", border: "3px solid #94a3b8" } : { background: STATE[s].colour, border: "2px solid #fff", boxShadow: `0 0 0 1px ${STATE[s].colour}` });

/** Where the idea sits, how much there is on it, and how the student is doing: one glance, from their own marks. */
function Facts({ c, topic, now }: { c: ViewConcept; topic: TopicView | undefined; now: Standing | null }) {
  if (!topic || !now) return null;
  const own = !!c.open?.drill && now.total !== topic.bank.total;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-xl bg-[#f3f7fe] p-4 text-sm">
      <dt className="font-bold text-[#41506b]">Where</dt>
      <dd className="text-[#0b1530]">
        {topic.title} <span className="text-[#41506b]">· {topic.branch}</span>
      </dd>
      <dt className="font-bold text-[#41506b]">How much</dt>
      <dd className="text-[#0b1530]">{own ? `${now.total} questions on this idea` : `${now.total} questions in this topic`}</dd>
      <dt className="font-bold text-[#41506b]">You</dt>
      <dd>
        <span className="font-bold" style={{ color: STATE[now.state].colour }}>
          {STATE[now.state].word}
        </span>
        {now.tried > 0 && <span className="text-[#41506b]">{` · ${now.tried} tried${now.share === null ? "" : `, ${Math.round(now.share * 100)}% of the marks`}`}</span>}
        <span aria-hidden className="mt-1.5 block h-2 overflow-hidden rounded-full bg-[#dbe4f0]">
          <span className="block h-full rounded-full" style={{ width: `${Math.max(now.tried ? 4 : 0, (100 * now.tried) / now.total)}%`, background: STATE[now.state].colour }} />
        </span>
      </dd>
    </dl>
  );
}

/** Ideas as a list of buttons, by name. */
function Chips({ title, items, onPick }: { title: string; items: ViewConcept[]; onPick: (id: string) => void }) {
  if (!items.length) return null;
  return (
    <div>
      <p className="text-sm font-bold text-[#41506b]">{title}</p>
      <ul className="mt-1.5 flex flex-wrap gap-1.5">
        {items.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onPick(c.id)} className="rounded-full border bg-white px-3 py-1 text-left text-sm font-semibold text-[#0b1530] hover:bg-[#f4f8fe]" style={{ borderColor: TONE[c.level] }}>
              {c.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const Floor = ({ level }: { level: number }) => (
  <span className="rounded px-1.5 py-0.5 text-xs font-bold text-white" style={{ background: TONE[level] }}>
    {FLOORS[level]}
  </span>
);

export type Openers = {
  /** Opens the notes at the part that teaches the idea. */
  read: (topic: string, section: string) => void;
  /** Questions on the idea alone, when its part has a set; otherwise the topic's bank. */
  practise: (c: ViewConcept) => void;
  busy: boolean;
};

function Doors({ c, read, practise, busy, here }: Openers & { c: ViewConcept; here?: string | null }) {
  const open = c.open;
  if (!open) return <p className="text-sm text-[#41506b]">{c.level === 0 ? "You met this before MYP 4. Its meaning is all you need here." : `This belongs to ${FLOORS[c.level]}. It is not part of your course, so there are no questions here.`}</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {open.section && open.section !== here && (
        <button type="button" className={button.glass} onClick={() => read(open.topic, open.section!)}>
          <BookOpen aria-hidden className="size-4" /> Read the concept
        </button>
      )}
      <button type="button" className={button.quiet} onClick={() => practise(c)} disabled={busy}>
        {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <ListChecks aria-hidden className="size-4" />} {open.drill ? "Practise this idea" : "See the questions"}
      </button>
    </div>
  );
}

/** What a word means, over the page the student is reading; Esc or the cross closes it. */
export function TermCard({ c, all, here, onPath, onPick, onClose, ...doors }: Openers & { c: ViewConcept; all: ReadonlyMap<string, ViewConcept>; here: string | null; onPath: () => void; onPick: (id: string) => void; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => back?.focus?.();
  }, []);
  return (
    <div
      role="dialog"
      aria-label={`What ${c.name} means`}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-x-3 bottom-3 z-40 flex max-h-[70vh] flex-col gap-3 overflow-y-auto rounded-2xl border border-[#d5deeb] bg-white p-5 shadow-2xl sm:left-auto sm:w-[26rem]"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <Floor level={c.level} />
          <p className="mt-1 text-lg font-extrabold text-[#0b1530]">{c.name}</p>
        </div>
        <button ref={close} type="button" onClick={onClose} aria-label="Close" className="grid size-8 shrink-0 place-items-center rounded-lg text-[#5d6b85] hover:bg-[#f0f4fa]">
          <X aria-hidden className="size-4" />
        </button>
      </div>
      <Meaning c={c} onPick={onPick} />
      <Chips title="You need first" items={byName(all, c.needs)} onPick={onPick} />
      <Doors c={c} here={here} {...doors} />
      <button type="button" onClick={onPath} className="self-start font-semibold text-[#1c47a8] hover:underline">
        See it on the concept path
      </button>
    </div>
  );
}

/** A meaning whose own hard words open too. */
function Meaning({ c, onPick }: { c: ViewConcept; onPick: (id: string) => void }) {
  if (c.say === null) return <p className="text-[#8a4b00]">Its meaning opens with the full course.</p>;
  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        pickTerm(e, onPick);
      }}
      onKeyDown={(e) => pickTerm(e, onPick)}
    >
      <Rich html={c.say} />
    </div>
  );
}

/** A click, Enter or Space on an explained word (`data-term`, written by concept-map.ts). */
export function pickTerm(e: React.MouseEvent | React.KeyboardEvent, onPick: (id: string) => void) {
  const id = (e.target as HTMLElement).closest<HTMLElement>("[data-term]")?.dataset.term;
  if (!id || ("key" in e && e.key !== "Enter" && e.key !== " ")) return;
  e.preventDefault();
  onPick(id);
}

/** The 3D path: floors are levels, left is what comes first, right is what comes next, up is the same idea later on. */
export function ConceptPath({ concepts: whole, book, topics: list, focus, onFocus, onBack, ...doors }: Openers & { concepts: ViewConcept[]; /** The DP course being read; null in MYP, where the student may look at either. */ book: Book | null; topics: TopicView[]; focus: string; onFocus: (id: string) => void; onBack: () => void }) {
  const [route, setRoute] = useState<Book | null>(book);
  const concepts = useMemo(() => onRoute(whole, route, focus), [whole, route, focus]);
  const all = useMemo(() => new Map(concepts.map((c) => [c.id, c])), [concepts]);
  const now = all.get(focus) ?? concepts[0];
  const [seen, setSeen] = useState<string[]>([]);
  const [turn, setAngle] = useState(TURN.start);
  const setTurn = useCallback((to: number) => setAngle(Math.max(-TURN.most, Math.min(TURN.most, to))), []);
  const go = useCallback(
    (id: string) => {
      if (id === now.id || !all.has(id)) return;
      setSeen((s) => [...s, now.id].slice(-30));
      onFocus(id);
    },
    [all, now.id, onFocus],
  );
  const trail = useMemo(() => byName(all, trailTo(concepts, now.id)), [all, concepts, now.id]);
  const topics = useMemo(() => new Map(list.map((t) => [t.path, t])), [list]);
  const standing = useMemo(() => new Map(concepts.map((c) => [c.id, standingOf(c, topics)])), [concepts, topics]);
  // The nearest step first: what the idea leans on directly, then further back.
  const weak = useMemo(() => gapBefore([...byName(all, now.needs), ...trail.slice(0, -1).reverse()], topics), [all, now.needs, trail, topics]);

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Eyebrow>Concept path</Eyebrow>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">See where an idea comes from, and where it goes</h2>
        </div>
        <button type="button" className={button.quiet} onClick={onBack}>
          <ArrowLeft aria-hidden className="size-4" /> Back to the notes
        </button>
      </header>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Panel className="overflow-hidden p-0">
          <div className="flex flex-wrap items-center gap-2 border-b border-[#e3eaf3] p-3">
            <Finder concepts={concepts} onPick={go} />
            <button
              type="button"
              className={button.quiet}
              disabled={!seen.length}
              onClick={() => {
                onFocus(seen[seen.length - 1]);
                setSeen(seen.slice(0, -1));
              }}
            >
              <Undo2 aria-hidden className="size-4" /> Last idea
            </button>
            {!book && (
              <div role="group" aria-label="Which DP course to show" className="flex items-center overflow-hidden rounded-xl border border-[#cbd5e3] bg-white text-sm font-bold">
                <span className="hidden px-3 text-[#41506b] sm:block">DP route</span>
                {([null, "AA", "AI"] as const).map((b) => (
                  <button key={b ?? "both"} type="button" aria-pressed={route === b} title={b === "AA" ? "Analysis and approaches" : b === "AI" ? "Applications and interpretation" : "Both DP courses"} onClick={() => setRoute(b)} className={`h-10 border-l border-[#e3eaf3] px-3 first:border-l-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1c47a8] ${route === b ? "rs-glass-on" : "text-[#0b1530] hover:bg-[#f4f8fe]"}`}>
                    {b ?? "Both"}
                  </button>
                ))}
              </div>
            )}
            <div role="group" aria-label="Turn the path" className="flex overflow-hidden rounded-xl border border-[#cbd5e3] bg-white">
              {(
                [
                  ["Turn left", RotateCcw, turn - 0.16],
                  ["Face the front", Layers, 0],
                  ["Turn right", RotateCw, turn + 0.16],
                ] as const
              ).map(([name, Icon, to]) => (
                <button key={name} type="button" aria-label={name} title={name} onClick={() => setTurn(to)} className="grid h-10 w-10 place-items-center border-l border-[#e3eaf3] text-[#0b1530] first:border-l-0 hover:bg-[#f4f8fe] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1c47a8]">
                  <Icon aria-hidden className="size-4" />
                </button>
              ))}
            </div>
          </div>
          <Stage concepts={concepts} all={all} standing={standing} now={now} go={go} route={route} turn={turn} setTurn={setTurn} />
          <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-[#e3eaf3] px-4 py-3 text-sm text-[#41506b]">
            <span className="basis-full">Choose an idea to move to it. Each floor is a level of the course. Drag to turn it.</span>
            <span className="flex items-center gap-2">
              <span aria-hidden className="w-6 border-t-2 border-[#1c47a8]" /> builds the next idea
            </span>
            <span className="flex items-center gap-2">
              <span aria-hidden className="w-6 border-t-2 border-dashed border-[#c25e06]" /> the same idea, at a higher level
            </span>
            <span className="flex items-center gap-2">
              <span aria-hidden className="w-6 border-t-2 border-dotted border-[#94a3b8]" /> leads there later
            </span>
            {(["strong", "started", "new"] as const).map((s) => (
              <span key={s} className="flex items-center gap-1.5">
                <span aria-hidden className="size-3 rounded-full" style={dot(s)} /> {STATE[s].word}
              </span>
            ))}
          </div>
        </Panel>
        <Panel className="flex flex-col gap-4 p-5" as="article">
          <div aria-live="polite">
            <Floor level={now.level} />
            <h3 className="mt-1 text-xl font-extrabold text-[#0b1530]">{now.name}</h3>
            <div className="mt-2">
              <Meaning c={now} onPick={go} />
            </div>
          </div>
          <Facts c={now} topic={now.open ? topics.get(now.open.topic) : undefined} now={standing.get(now.id) ?? null} />
          {!book && now.dp.length > 0 && (
            <p className="text-sm text-[#41506b]">
              <strong className="text-[#0b1530]">In the DP: </strong>
              {dpLabel(now)}
            </p>
          )}
          <Doors c={now} {...doors} />
          {now.open && trail.length > 1 && (
            <p className="rounded-xl border border-[#e3eaf3] px-4 py-3 text-sm text-[#41506b]">
              <strong className="block text-[#0b1530]">Are you ready for this?</strong>
              {weak ? (
                <>
                  {"Look at this first: "}
                  <button type="button" onClick={() => go(weak.id)} className="font-semibold text-[#1c47a8] hover:underline">
                    {weak.name}
                  </button>
                  {` (${STATE[standing.get(weak.id)!.state].word.toLowerCase()})`}
                </>
              ) : (
                "Yes. Your marks show nothing to go back to."
              )}
            </p>
          )}
          <Chips title="← You need first" items={byName(all, now.needs)} onPick={go} />
          <Chips title="It leads to →" items={byName(all, now.next.filter((id) => !now.up.includes(id)))} onPick={go} />
          <Chips title="↑ The same idea, further up" items={byName(all, now.up)} onPick={go} />
          <Chips title="↓ Where it started" items={byName(all, now.down)} onPick={go} />
          {trail.length > 1 && (
            <div>
              <p className="text-sm font-bold text-[#41506b]">How this idea is built</p>
              <ol className="mt-1.5 border-l-2 border-[#dbe4f0] pl-4">
                {trail.map((c, i) => (
                  <li key={c.id} className="relative py-1">
                    <span aria-hidden className="absolute top-2.5 -left-[23px] size-3 rounded-full" style={standing.get(c.id) ? dot(standing.get(c.id)!.state) : { background: "#dbe4f0" }} />
                    {c.id === now.id ? (
                      <strong className="text-[#0b1530]">{`${i + 1}. ${c.name}`}</strong>
                    ) : (
                      <button type="button" onClick={() => go(c.id)} className="text-left font-semibold text-[#1c47a8] hover:underline">{`${i + 1}. ${c.name}`}</button>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

function Finder({ concepts, onPick }: { concepts: ViewConcept[]; onPick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const list = useId();
  const pick = (name: string) => {
    const word = name.trim().toLowerCase();
    const hit = word && (concepts.find((c) => c.name.toLowerCase() === word) ?? concepts.find((c) => c.name.toLowerCase().includes(word)));
    if (!hit) return;
    onPick(hit.id);
    setQ("");
  };
  return (
    <label className="flex min-w-0 flex-1 basis-full items-center gap-2 rounded-xl border border-[#cbd5e3] bg-[#f8fafd] px-3 py-2 sm:basis-0 focus-within:border-[#1c47a8]">
      <Search aria-hidden className="size-4 shrink-0 text-[#5d6b85]" />
      <input list={list} value={q} onChange={(e) => {
          setQ(e.target.value);
          // A name chosen from the list goes straight there; a typed one waits for Enter ("Factor" also starts "Factor theorem").
          if (!/^(insertText|insertComp|delete)/.test((e.nativeEvent as InputEvent).inputType ?? "")) pick(e.target.value);
        }}
        onKeyDown={(e) => e.key === "Enter" && pick(q)}
        placeholder={`Find an idea (${concepts.length})`} aria-label="Find an idea" className="min-w-0 flex-1 bg-transparent text-[#0b1530] !shadow-none !outline-none placeholder:text-[#5d6b85]" />
      <datalist id={list}>
        {concepts.map((c) => (
          <option key={c.id} value={c.name} />
        ))}
      </datalist>
    </label>
  );
}

const KEYS: Record<string, "needs" | "next" | "up" | "down"> = { ArrowLeft: "needs", ArrowRight: "next", ArrowUp: "up", ArrowDown: "down" };
const points = (list: { x: number; y: number }[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function Stage({ concepts, all, standing, now, go, route, turn, setTurn }: { concepts: ViewConcept[]; all: ReadonlyMap<string, ViewConcept>; standing: ReadonlyMap<string, Standing | null>; now: ViewConcept; go: (id: string) => void; route: Book | null; turn: number; setTurn: (to: number) => void }) {
  const { ref, width } = useWidth();
  const small = width < 620;
  const near = width < 880;
  const drag = useRef<{ x: number; from: number } | null>(null);
  // The idea under the pointer or the keyboard: its own lines come forward and the rest step back.
  const [hot, setHot] = useState<string | null>(null);
  const { spots, links, left } = useMemo(() => around(concepts, now.id, near ? 1 : 2), [concepts, now.id, near]);
  const boxes = useMemo(() => new Map(spots.map((s) => [s.id, boxOf(all.get(s.id)!.name, s.id === now.id, small, tagOf(all.get(s.id)!, route))])), [spots, all, now.id, small, route]);
  const { height, shelves, at, columns } = useMemo(() => pathScene(spots, boxes, width, turn, small), [spots, boxes, width, turn, small]);
  // The highest floor this course holds: anything above it is for later.
  const mine = useMemo(() => Math.max(0, ...concepts.filter((c) => c.open).map((c) => c.level)), [concepts]);

  // Ideas slide from where they stood to where they belong; new ones come out of the idea that was opened.
  const last = useRef<ReadonlyMap<string, Stand>>(new Map());
  const [from, setFrom] = useState<ReadonlyMap<string, Stand>>(new Map());
  const [t, setT] = useState(1);
  useLayoutEffect(() => {
    if (!last.current.size || calm() || typeof requestAnimationFrame === "undefined") return setT(1);
    setFrom(last.current);
    let frame = 0;
    const began = performance.now();
    const tick = (time: number) => {
      const p = Math.min(1, Math.max(0, (time - began) / 460));
      setT(1 - (1 - p) ** 3);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    setT(0);
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [spots]);
  useLayoutEffect(() => {
    last.current = at;
  }, [at]);
  const stand = (id: string): Stand => {
    const to = at.get(id)!;
    const a = t < 1 ? (from.get(id) ?? from.get(now.id)) : undefined;
    return a ? { ...to, x: mix(a.x, to.x, t), y: mix(a.y, to.y, t), foot: { x: mix(a.foot.x, to.foot.x, t), y: mix(a.foot.y, to.foot.y, t) } } : to;
  };
  const lit = hot && at.has(hot) ? hot : now.id;
  const joined = new Set(links.filter((l) => l.from === lit || l.to === lit).flatMap((l) => [l.from, l.to]));
  const here = columns.find((c) => c.step === 0)?.x ?? width / 2;

  return (
    <div
      ref={ref}
      role="group"
      aria-label={`Concept path around ${now.name}. Left arrow: what comes first. Right arrow: what comes next. Up and down arrows: the same idea at another level.`}
      tabIndex={0}
      className="relative cursor-grab touch-pan-y overflow-hidden bg-[linear-gradient(180deg,#f9fbfe_0%,#e9eff8_100%)] outline-none select-none focus-visible:ring-2 focus-visible:ring-[#1c47a8] focus-visible:ring-inset active:cursor-grabbing"
      style={{ height }}
      onKeyDown={(e) => {
        const way = KEYS[e.key];
        const to = way && now[way][0];
        if (!way) return;
        e.preventDefault();
        if (to) go(to);
      }}
      onPointerDown={(e) => {
        if (!(e.target as HTMLElement).closest("button")) drag.current = { x: e.clientX, from: turn };
      }}
      onPointerMove={(e) => {
        if (drag.current) setTurn(drag.current.from + (e.clientX - drag.current.x) / 700);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerLeave={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      <svg aria-hidden width={width} height={height} className="absolute inset-0">
        <defs>
          <filter id="path-soft" x="-10%" y="-40%" width="120%" height="200%">
            <feGaussianBlur stdDeviation="9" />
          </filter>
          {TONE.map((colour, i) => (
            <linearGradient key={colour} id={`path-floor-${i}`} x1="0" y1="1" x2="1" y2="0">
              <stop offset="0" stopColor="#fff" stopOpacity=".96" />
              <stop offset="1" stopColor={colour} stopOpacity=".2" />
            </linearGradient>
          ))}
          {["#1c47a8", "#c25e06", "#94a3b8"].map((colour, i) => (
            <marker key={colour} id={`path-end-${i}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M1 1 9 5 1 9z" fill={colour} />
            </marker>
          ))}
        </defs>
        {shelves.map((f) => {
          const level = now.level + f.floor;
          const main = f.floor === 0;
          return (
            <g key={f.floor} opacity={0.35 + 0.65 * t}>
              <polygon points={points(f.front.map((p, i) => (i < 2 ? p : { x: p.x, y: p.y + 12 })))} fill="#0b1530" opacity={0.16} filter="url(#path-soft)" />
              <polygon points={points(f.side)} fill={TONE[level]} />
              <polygon points={points(f.side)} fill="#0b1530" opacity={0.28} />
              <polygon points={points(f.top)} fill="#fff" />
              <polygon points={points(f.top)} fill={`url(#path-floor-${level})`} stroke={TONE[level]} strokeOpacity={main ? 0.75 : 0.4} strokeLinejoin="round" />
              {f.marks.map(([a, b], i) => (
                <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={TONE[level]} strokeOpacity={0.16} />
              ))}
              <polygon points={points(f.front)} fill={TONE[level]} fillOpacity={main ? 1 : 0.86} />
              <text transform={`matrix(1 ${f.slope} 0 1 ${f.label.x} ${f.label.y})`} dominantBaseline="central" textAnchor={small ? "end" : "start"} fill="#fff" fontSize={small ? 11 : 12.5} fontWeight={700}>
                {route && level > 2 ? `DP ${route} ${level === 3 ? "SL" : "HL"}` : FLOORS[level]}
                {level > mine && <tspan fontWeight={500}>{" · later"}</tspan>}
              </text>
            </g>
          );
        })}
        {spots.map((s) => {
          const p = stand(s.id);
          const colour = TONE[now.level + s.floor];
          const r = s.id === now.id ? 1.5 : 1;
          return (
            <g key={s.id}>
              <ellipse cx={p.foot.x} cy={p.foot.y} rx={15 * r} ry={5.5 * r} fill={colour} opacity={0.2} />
              <ellipse cx={p.foot.x} cy={p.foot.y} rx={5 * r} ry={2.2 * r} fill={colour} />
              <line x1={p.foot.x} y1={p.foot.y} x2={p.foot.x} y2={p.y} stroke={colour} strokeWidth={2} />
            </g>
          );
        })}
        {[...links]
          .sort((a, b) => Number(a.from === lit || a.to === lit) - Number(b.from === lit || b.to === lit))
          .map((l) => {
            const own = l.from === lit || l.to === lit;
            const d = pathLine(stand(l.from), stand(l.to), l.up);
            const kind = !own || l.far ? 2 : l.up ? 1 : 0;
            const colour = ["#1c47a8", "#c25e06", "#94a3b8"][kind];
            return (
              <g key={`${l.from}-${l.to}-${l.up}`} fill="none" strokeLinecap="round">
                {own && <path d={d} stroke="#fff" strokeWidth={6} strokeOpacity={0.85} />}
                <path d={d} stroke={colour} strokeWidth={own || l.far ? 2.4 : 1.4} strokeOpacity={own ? 1 : 0.6} strokeDasharray={l.far ? "1.5 6" : l.up ? "7 6" : undefined} markerEnd={`url(#path-end-${kind})`} />
                {own && !l.up && !l.far && <path d={d} stroke="#a9c4ff" strokeWidth={2.4} className="rs-path-flow" />}
              </g>
            );
          })}
      </svg>
      {spots.map((s) => {
        const c = all.get(s.id)!;
        const p = stand(s.id);
        const main = s.id === now.id;
        const state = standing.get(c.id);
        const quiet = !main && !joined.has(s.id);
        return (
          <button
            key={s.id}
            type="button"
            title={FLOORS[c.level]}
            onClick={() => go(s.id)}
            onPointerEnter={() => setHot(s.id)}
            onPointerLeave={() => setHot(null)}
            onFocus={() => setHot(s.id)}
            onBlur={() => setHot(null)}
            aria-current={main ? "true" : undefined}
            className={`absolute flex items-center justify-center gap-2 rounded-xl border text-center leading-tight font-bold transition-[background-color,box-shadow,border-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8] ${main ? "text-white" : `bg-white hover:bg-[#f4f8fe] ${quiet ? "text-[#41506b]" : "text-[#0b1530]"}`} ${small ? "px-1 text-xs" : "px-3 text-sm"}`}
            style={{
              left: p.x,
              top: p.y,
              width: p.w,
              height: p.h,
              transform: "translate(-50%, -50%)",
              zIndex: main ? 900 : Math.round(p.foot.y),
              borderColor: main ? "#fff" : quiet ? "#cbd5e3" : TONE[c.level],
              background: main ? TONE[c.level] : undefined,
              boxShadow: main ? `0 0 0 5px ${TONE[c.level]}2e, 0 16px 28px -10px ${TONE[c.level]}b0` : "0 1px 2px rgba(11,21,48,.08), 0 10px 18px -10px rgba(11,21,48,.4)",
            }}
          >
            {state && (
              <span className={`size-3 shrink-0 rounded-full ${small ? "absolute -top-1 -right-1" : ""}`} style={dot(state.state)}>
                <span className="sr-only">{`${STATE[state.state].word}: `}</span>
              </span>
            )}
            <span>
              {boxes.get(s.id)!.lines.map((line, i) => (
                <span key={i} className="block whitespace-nowrap">
                  {i ? ` ${line}` : line}
                </span>
              ))}
              {boxes.get(s.id)!.tag && <span className="block text-[11px] leading-[14px] font-semibold whitespace-nowrap opacity-85">{` ${boxes.get(s.id)!.tag}`}</span>}
            </span>
          </button>
        );
      })}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-9 text-xs font-bold text-[#41506b]">
        {columns[0].step < 0 && <span className="absolute top-3 left-4">{small ? "← First" : "← What comes first"}</span>}
        <span className="absolute top-2 -translate-x-1/2 rounded-full border border-[#2f7bff]/30 bg-white/90 px-3 py-1 font-semibold text-[#14397f] shadow-[0_6px_18px_-10px_rgba(28,71,168,.7)] backdrop-blur" style={{ left: here }}>
          You are here
        </span>
        {columns[columns.length - 1].step > 0 && <span className="absolute top-3 right-4">{small ? "Next →" : "What comes next →"}</span>}
      </div>
      {left > 0 && <p className={`absolute bottom-2 z-[950] rounded-md bg-white/90 px-2 py-0.5 text-xs font-semibold text-[#41506b] ${small ? "left-3" : "right-3"}`}>{`${left} more in the lists ${small ? "below" : "beside this"}`}</p>}
    </div>
  );
}
