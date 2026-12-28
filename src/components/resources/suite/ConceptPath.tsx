"use client";

import { ArrowLeft, BookOpen, ListChecks, Loader2, RotateCcw, RotateCw, Search, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { around, FLOORS, gapBefore, spread, type Spot, type Standing, standingOf, trailTo, type ViewConcept } from "@/lib/resources/concept-map";
import type { TopicView } from "@/lib/resources/suite-dashboard";

import { Rich } from "../Rich";
import { button, Eyebrow, Panel } from "./parts";

/** A floor's colour: the plane, the edge of its ideas and its label. Never green or orange: those say how the student is doing. */
const TONE = ["#64748b", "#0e7490", "#1c47a8", "#6d28d9", "#9d174d"];
const VIEW = { yaw: -0.5, pitch: 0.36 };
type Point = { x: number; y: number; scale: number; depth: number };

/** A name on its lines and the box they need, so that boxes can be kept apart before they are drawn. */
function boxOf(name: string, main: boolean, small: boolean) {
  const letter = small ? 6.9 : 8.1;
  const most = small ? 13 : 17;
  const lines: string[] = [];
  for (const word of name.split(" ")) {
    const last = lines.length - 1;
    if (last >= 0 && lines[last].length + 1 + word.length <= most) lines[last] += ` ${word}`;
    else lines.push(word);
  }
  return { lines, w: Math.max(...lines.map((l) => l.length)) * letter + (main ? 34 : 24), h: lines.length * (small ? 15 : 17.5) + (main ? 20 : 13) };
}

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
        <button type="button" className={button.navy} onClick={() => read(open.topic, open.section!)}>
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
export function ConceptPath({ concepts, topics: list, focus, onFocus, onBack, ...doors }: Openers & { concepts: ViewConcept[]; topics: TopicView[]; focus: string; onFocus: (id: string) => void; onBack: () => void }) {
  const all = useMemo(() => new Map(concepts.map((c) => [c.id, c])), [concepts]);
  const now = all.get(focus) ?? concepts[0];
  const [seen, setSeen] = useState<string[]>([]);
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
          </div>
          <Stage concepts={concepts} all={all} standing={standing} now={now} go={go} />
          <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-[#e3eaf3] px-4 py-3 text-sm text-[#41506b]">
            <span>Choose an idea to move to it. Drag to turn the path.</span>
            <span className="flex items-center gap-2">
              <span aria-hidden className="w-6 border-t-2 border-[#1c47a8]" /> builds the next idea
            </span>
            <span className="flex items-center gap-2">
              <span aria-hidden className="w-6 border-t-2 border-dashed border-[#d96f0b]" /> grows into this later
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
    <label className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-[#cbd5e3] bg-[#f8fafd] px-3 py-2 focus-within:border-[#1c47a8]">
      <Search aria-hidden className="size-4 shrink-0 text-[#5d6b85]" />
      <input list={list} value={q} onChange={(e) => {
          setQ(e.target.value);
          // A name chosen from the list goes straight there; a typed one waits for Enter ("Factor" also starts "Factor theorem").
          if (!/^(insertText|insertComp|delete)/.test((e.nativeEvent as InputEvent).inputType ?? "")) pick(e.target.value);
        }}
        onKeyDown={(e) => e.key === "Enter" && pick(q)}
        placeholder={`Find an idea (${concepts.length})`} aria-label="Find an idea" className="min-w-0 flex-1 bg-transparent text-[#0b1530] !outline-none placeholder:text-[#5d6b85]" />
      <datalist id={list}>
        {concepts.map((c) => (
          <option key={c.id} value={c.name} />
        ))}
      </datalist>
    </label>
  );
}

const KEYS: Record<string, "needs" | "next" | "up" | "down"> = { ArrowLeft: "needs", ArrowRight: "next", ArrowUp: "up", ArrowDown: "down" };

function Stage({ concepts, all, standing, now, go }: { concepts: ViewConcept[]; all: ReadonlyMap<string, ViewConcept>; standing: ReadonlyMap<string, Standing | null>; now: ViewConcept; go: (id: string) => void }) {
  const { ref, width } = useWidth();
  const small = width < 620;
  const [view, setView] = useState(VIEW);
  const drag = useRef<{ x: number; y: number; from: typeof VIEW } | null>(null);
  const { spots, links } = useMemo(() => around(concepts, now.id, small ? 1 : 2), [concepts, now.id, small]);
  const height = (small ? 340 : 440) + new Set(spots.map((s) => s.floor)).size * (small ? 32 : 44);

  // Ideas slide from where they were to where they belong; new ones grow out of the idea that was opened.
  const last = useRef(new Map<string, [number, number, number]>());
  const [t, setT] = useState(1);
  const gap = small ? { x: 135, y: 118, z: 92 } : { x: Math.min(250, width / 4.4), y: 128, z: 118 };
  // Only the floors in the picture take room: they are stacked evenly, whatever lies between them.
  const floors = [...new Set(spots.map((s) => s.floor))].sort((a, b) => a - b);
  const high = (floor: number) => (floors.indexOf(floor) - floors.indexOf(0)) * gap.y;
  const goal = (s: Spot): [number, number, number] => [s.step * gap.x, high(s.floor), s.lane * gap.z];
  const [from, setFrom] = useState<ReadonlyMap<string, [number, number, number]>>(new Map());
  useEffect(() => {
    setFrom(new Map(last.current));
    last.current = new Map(spots.map((s) => [s.id, goal(s)]));
    if (calm() || typeof requestAnimationFrame === "undefined") return setT(1);
    let frame = 0;
    const began = performance.now();
    const tick = (at: number) => {
      const p = Math.min(1, (at - began) / 420);
      setT(1 - (1 - p) ** 3);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    setT(0);
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new size or turn redraws in place; only a new idea moves things
  }, [spots]);

  const middle = (high(floors[0] ?? 0) + high(floors[floors.length - 1] ?? 0)) / 2;
  const tall = Math.max(0, floors.length - 1) * gap.y;
  const zoom = Math.min(1, (height - 130) / Math.max(1, tall + 120));
  const project = ([x, y, z]: readonly [number, number, number]): Point => {
    const cos = Math.cos(view.yaw);
    const sin = Math.sin(view.yaw);
    const across = x * cos + z * sin;
    const deep = -x * sin + z * cos;
    const up = (y - middle) * Math.cos(view.pitch) + deep * Math.sin(view.pitch);
    const away = -(y - middle) * Math.sin(view.pitch) + deep * Math.cos(view.pitch);
    const scale = (900 / (900 + away)) * zoom;
    return { x: width / 2 + across * scale, y: height / 2 - up * scale, scale, depth: away };
  };
  const start = from.get(now.id) ?? [0, 0, 0];
  const wide = (small ? 1.35 : 2.45) * gap.x;
  const back = 1.9 * gap.z;
  const labels = floors.map((f) => {
    const p = project([-wide, high(f) - 20, -back]);
    const q = project([-wide, high(f) - 20, back]);
    return { floor: f, y: Math.min(height - 40, Math.max(14, (p.x < q.x ? p : q).y + 12)) };
  });
  const flat = spots.map((s) => project(goal(s).map((v, i) => (from.get(s.id) ?? start)[i] * (1 - t) + v * t) as [number, number, number]));
  // Whatever the angle, no name covers another, a floor's label or the buttons.
  const free = spread(
    [
      ...spots.map((s, i) => ({ x: flat[i].x, y: flat[i].y, w: boxOf(all.get(s.id)!.name, s.id === now.id, small).w, h: boxOf(all.get(s.id)!.name, s.id === now.id, small).h, fixed: s.id === now.id })),
      ...labels.map((l) => ({ x: 52, y: l.y, w: 96, h: 18, fixed: true })),
      { x: width - 50, y: height - 30, w: 100, h: 52, fixed: true },
      { x: width / 2, y: 16, w: width, h: 32, fixed: true },
    ],
    width,
    height,
  );
  const at = new Map(spots.map((s, i) => [s.id, { ...free[i], depth: flat[i].depth }]));

  return (
    <div
      ref={ref}
      role="group"
      aria-label={`Concept path around ${now.name}. Left arrow: what comes first. Right arrow: what comes next. Up and down arrows: the same idea at another level.`}
      tabIndex={0}
      className="relative touch-pan-y overflow-hidden bg-[radial-gradient(circle_at_50%_40%,#ffffff,#eaf0f9)] outline-none select-none focus-visible:ring-2 focus-visible:ring-[#1c47a8] focus-visible:ring-inset"
      style={{ height, cursor: "grab" }}
      onKeyDown={(e) => {
        const way = KEYS[e.key];
        const to = way && now[way][0];
        if (!way) return;
        e.preventDefault();
        if (to) go(to);
      }}
      onPointerDown={(e) => {
        if (!(e.target as HTMLElement).closest("button")) drag.current = { x: e.clientX, y: e.clientY, from: view };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) setView({ yaw: Math.max(-1.25, Math.min(1.25, d.from.yaw + (e.clientX - d.x) / 220)), pitch: Math.max(0.08, Math.min(0.95, d.from.pitch + (e.clientY - d.y) / 260)) });
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerLeave={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      <svg aria-hidden width={width} height={height} className="absolute inset-0">
        <defs>
          <marker id="path-end" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0 8 4 0 8z" fill="#5d6b85" />
          </marker>
        </defs>
        {floors.map((f) => {
          const level = now.level + f;
          const corners = ([[-wide, -back], [wide, -back], [wide, back], [-wide, back]] as const).map(([x, z]) => project([x, high(f) - 20, z]));
          return <polygon key={f} points={corners.map((p) => `${p.x},${p.y}`).join(" ")} fill={TONE[level]} fillOpacity={f === 0 ? 0.1 : 0.05} stroke={TONE[level]} strokeOpacity={0.35} />;
        })}
        {links.map((l) => {
          const a = at.get(l.from)!;
          const b = at.get(l.to)!;
          const near = l.from === now.id || l.to === now.id;
          // The arrow stops halfway-and-a-bit, where no box hides it.
          const m = { x: a.x + (b.x - a.x) * 0.56, y: a.y + (b.y - a.y) * 0.56 };
          const look = { stroke: l.up ? "#d96f0b" : near ? "#1c47a8" : "#5d6b85", strokeWidth: near ? 2.2 : 1.2, strokeOpacity: near ? 0.95 : 0.4, strokeDasharray: l.up ? "6 5" : undefined };
          return (
            <g key={`${l.from}-${l.to}-${l.up}`}>
              <line x1={a.x} y1={a.y} x2={m.x} y2={m.y} {...look} markerEnd="url(#path-end)" />
              <line x1={m.x} y1={m.y} x2={b.x} y2={b.y} {...look} />
            </g>
          );
        })}
      </svg>
      {labels.map((l) => (
        <span key={l.floor} className="pointer-events-none absolute left-2 -translate-y-1/2 text-xs font-bold whitespace-nowrap" style={{ top: l.y, color: TONE[now.level + l.floor] }}>
          {FLOORS[now.level + l.floor]}
        </span>
      ))}
      {spots.map((s) => {
        const c = all.get(s.id)!;
        const p = at.get(s.id)!;
        const main = s.id === now.id;
        const far = Math.abs(s.step) > 1;
        const size = boxOf(c.name, main, small);
        const state = standing.get(c.id);
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => go(s.id)}
            aria-current={main ? "true" : undefined}
            className={`absolute grid place-items-center rounded-xl border-2 px-1.5 text-center leading-tight font-bold shadow-[0_8px_18px_-10px_rgba(11,21,48,.5)] ${main ? "text-white" : "bg-white text-[#0b1530] hover:bg-[#f4f8fe]"} ${small ? "text-xs" : "text-sm"}`}
            style={{
              left: p.x,
              top: p.y,
              width: size.w,
              height: size.h,
              transform: "translate(-50%, -50%)",
              zIndex: main ? 900 : Math.round(500 - p.depth),
              borderColor: TONE[c.level],
              ...(main && { background: TONE[c.level] }),
              ...(far && { color: "#41506b" }),
            }}
          >
            <span>
              {size.lines.map((line, i) => (
                <span key={i} className="block whitespace-nowrap">
                  {i ? ` ${line}` : line}
                </span>
              ))}
            </span>
            {state && (
              <span className="absolute -top-1.5 -right-1.5 size-3.5 rounded-full" style={dot(state.state)}>
                <span className="sr-only">{`: ${STATE[state.state].word}`}</span>
              </span>
            )}
          </button>
        );
      })}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 grid grid-cols-3 px-3 py-2.5 text-xs font-bold text-[#41506b]">
        <span>{small ? "← First" : "← What comes first"}</span>
        <span className="text-center text-[#0b1530]">You are here</span>
        <span className="text-right">{small ? "Next →" : "What comes next →"}</span>
      </div>
      <div className="absolute right-3 bottom-3 z-[950] flex gap-1.5">
        {([["Turn left", -0.35, RotateCcw], ["Turn right", 0.35, RotateCw]] as const).map(([name, by, Icon]) => (
          <button key={name} type="button" aria-label={name} title={name} onClick={() => setView((v) => ({ ...v, yaw: Math.max(-1.25, Math.min(1.25, v.yaw + by)) }))} className="grid size-9 place-items-center rounded-lg border border-[#cbd5e3] bg-white text-[#0b1530] hover:bg-[#f4f8fe]">
            <Icon aria-hidden className="size-4" />
          </button>
        ))}
      </div>
          </div>
  );
}
