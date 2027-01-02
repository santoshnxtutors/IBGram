"use client";

import { ArrowRight, Calculator, Check, ChevronDown, CircleHelp, Eye, Lightbulb, Link2, Loader2, PanelRightClose, PanelRightOpen, PenLine, Route, X } from "lucide-react";
import { Fragment, useContext, useEffect, useMemo, useRef, useState, useTransition } from "react";

import { masterySetAction, roomAction, typeQuestionsAction } from "@/app/(dashboard)/student/resources/suite-actions";
import type { ViewConcept } from "@/lib/resources/concept-map";
import type { ViewQuestion } from "@/lib/resources/questions";
import { type Level, LEVELS } from "@/lib/resources/deep-pages";
import type { ThreeWays, ViewRoom, ViewSection } from "@/lib/resources/room";
import type { TopicView } from "@/lib/resources/suite-dashboard";
import type { CourseLabels } from "@/lib/resources/programme";

import { LabInNote } from "../lab/MathsLab";
import { Rich } from "../Rich";
import { ConceptPath, pickTerm, TermCard } from "./ConceptPath";
import { TypeBody, TypeHead, TypeList, TypeRun } from "./ExamType";
import { IdeaBook } from "./IdeaBook";
import { ListContext } from "./list-context";
import { button, ErrorNote, Num, Panel } from "./parts";
import { RoomGraph } from "./RoomGraph";
import { SetRunner } from "./SetRunner";
import { useStoredFlag } from "./use-stored-flag";
import { OwnNote, PartContext, Write, WriteThenSee } from "./Writing";

const KIND: Record<ViewSection["kind"], string> = {
  start: "The whole idea",
  try: "Try this first",
  ready: "Ready check",
  compare: "Compare the ways",
  spot: "Find the wrong line",
  limits: "Works or breaks",
  idea: "The idea",
  formulas: "Formulas",
  example: "Worked example",
  finish: "Your turn: finish it",
  types: "Exam questions, type by type",
  type: "Exam question type",
  exam: "How the IB asks it",
  mistakes: "Slips to avoid",
  deeper: "Go deeper",
  recall: "Say it from memory",
};

/** A solution one line at a time. In "finish it", a blank step is the student's to write first; their line stays above ours. */
function Steps({ items, finish, stem }: { items: NonNullable<ViewSection["items"]>; finish: boolean; stem: string }) {
  const back = useContext(PartContext)?.back;
  const [shown, setShown] = useState(() => (back && finish ? items.length : finish ? Math.max(0, items.findIndex((s) => s.blank)) : 1));
  const next = items[shown];
  return (
    <div className="mt-4">
      <ol className="flex flex-col gap-2">
        {items.slice(0, next?.blank ? shown + 1 : shown).map((s, i) => (
          <li key={i} className="flex flex-col gap-3">
            {s.blank && <Write place={`step-${i}`} ask={`${stem}<p><strong>Step ${i + 1}</strong></p>`} label={`Your step ${i + 1}`} placeholder="Write this step here, or on paper." />}
            {i < shown && (
              <div className={`grid gap-x-6 gap-y-1 rounded-xl px-4 py-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] ${s.blank ? "bg-[#eef8f6]" : s.b ? "rs-tone-two" : "rs-tone-sky"}`}>
                <Rich html={s.a} />
                {s.b && <Rich html={s.b} className="text-[#41506b] @2xl:pl-2" />}
              </div>
            )}
          </li>
        ))}
      </ol>
      {next ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" className={button.quiet} onClick={() => setShown(shown + 1)}>
            <Eye aria-hidden className="size-4" /> {next.blank ? "Check this step" : "Next step"}
          </button>
          <p className="text-[#41506b]">{next.blank ? "Write it first. Then compare it with ours, line by line." : `Step ${shown + 1} of ${items.length}`}</p>
        </div>
      ) : (
        <p className="mt-3 flex items-center gap-2 font-semibold text-[#0f7a6e]">
          <Check aria-hidden className="size-4" /> That is the whole solution.
        </p>
      )}
    </div>
  );
}

/** The whole idea first: how it goes, step by step, and the one point to keep. */
function Start({ s }: { s: ViewSection }) {
  return (
    <>
      <h4 className="mt-5 font-bold text-[#0b1530]">How it goes</h4>
      <Rich html={s.how ?? ""} className="mt-1 max-w-[72ch] text-[17px] leading-relaxed" />
      <ol className="mt-4 flex flex-col gap-2 @2xl:flex-row @2xl:items-stretch">
        {(s.items ?? []).map((f, i, all) => (
          <li key={i} className="flex flex-1 items-center gap-2 @max-2xl:flex-col @max-2xl:items-stretch">
            <Rich html={f.a} className="grid flex-1 content-center self-stretch rs-glass-box rounded-xl px-3 py-2.5 text-center font-semibold text-[#0b1530]" />
            {i < all.length - 1 && <ArrowRight aria-hidden className="size-4 shrink-0 text-[#1c47a8] @max-2xl:mx-auto @max-2xl:rotate-90" />}
          </li>
        ))}
      </ol>
      <div className="mt-5 rounded-xl border border-[#2f7bff]/30 bg-gradient-to-r from-[#2f7bff]/20 to-[#2f7bff]/[.07] px-5 py-4 text-[#0b1530]">
        <p className="text-sm font-bold text-[#1c47a8]">The exact point</p>
        <Rich html={s.point ?? ""} className="mt-1 text-[17px]" />
      </div>
    </>
  );
}

const good = "border-[#0f7a6e] bg-[#eef8f6]";
const bad = "border-[#d9a19a] bg-[#fdf1ef]";

/** One question inside the reading. A wrong pick says what went wrong and leaves the others open. */
function QuickCheck({ c, onRight }: { c: NonNullable<ViewSection["check"]>[number]; onRight: (firstTime: boolean) => void }) {
  const [picked, setPicked] = useState<number[]>([]);
  const last = picked.at(-1);
  const solved = picked.some((i) => c.options[i].right);
  return (
    <div className="@container min-w-0">
      <Rich html={c.q} className="text-[17px] font-semibold text-[#0b1530]" />
      {/* Beside each other only where this box itself has the room for whole words. */}
      <ul className={`mt-3.5 grid gap-2 ${c.options.length === 3 ? "@2xl:grid-cols-3" : "@lg:grid-cols-2"}`}>
        {c.options.map((o, i) => (
          <li key={i} className="min-w-0">
            <button
              type="button"
              disabled={solved || picked.includes(i)}
              onClick={() => {
                setPicked([...picked, i]);
                if (o.right) onRight(picked.length === 0);
              }}
              className={`flex h-full min-h-12 w-full items-center gap-3 rounded-xl border px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8] ${picked.includes(i) ? (o.right ? good : bad) : "border-[#2f7bff]/18 bg-white enabled:hover:border-[#2f7bff]/50 enabled:hover:bg-[#f4f8ff]"}`}
            >
              {!picked.includes(i) ? <Num>{"ABCDEF"[i]}</Num> : o.right ? <Check aria-label="Right" className="mx-1 size-4 shrink-0 text-[#0f7a6e]" /> : <X aria-label="Not this one" className="mx-1 size-4 shrink-0 text-[#b42318]" />}
              <Rich html={o.a} className="min-w-0 flex-1 text-[#0b1530]" />
            </button>
          </li>
        ))}
      </ul>
      <div role="status">
        {last !== undefined && (
          <div className={`mt-3 rounded-lg border px-4 py-3 ${c.options[last].right ? good : bad}`}>
            <p className="font-bold">{c.options[last].right ? "Yes." : "Not this one. Read why, then pick again."}</p>
            <Rich html={c.options[last].b} />
          </div>
        )}
      </div>
    </div>
  );
}

/** The quick checks of one part in one box, with a thin line between them. `across`: beside each other where the page is wide. */
function Checks({ checks, across, onRight }: { checks: NonNullable<ViewSection["check"]>; across: boolean; onRight: (i: number, firstTime: boolean) => void }) {
  return (
    <section aria-label={checks.length > 1 ? "Quick checks" : "Quick check"} className="rs-tone-lilac mt-5 rounded-2xl p-4 @lg:p-5">
      <p className="rs-tone-head flex items-center gap-1.5 text-sm font-bold">
        <CircleHelp aria-hidden className="size-4" /> {checks.length > 1 ? "Quick checks" : "Quick check"}
      </p>
      <div className={`mt-2 grid gap-5 ${across && checks.length > 1 ? "@4xl:grid-cols-[repeat(auto-fit,minmax(17rem,1fr))] @4xl:gap-x-8" : ""}`}>
        {checks.map((c, i) => (
          <div key={i} className={`min-w-0 ${i > 0 ? `border-t border-[#8e5fd0]/20 pt-5 ${across ? "@4xl:border-t-0 @4xl:pt-0" : ""}` : ""}`}>
            <QuickCheck c={c} onRight={(firstTime) => onRight(i, firstTime)} />
          </div>
        ))}
      </div>
    </section>
  );
}

/** A problem before the lesson. What others try, and what each try shows, stays closed until the student has had a go. */
function TryFirst({ s }: { s: ViewSection }) {
  const [open, setOpen] = useState(!!useContext(PartContext)?.back);
  const mine = (
    <div className="mt-4">
      <Write place="try" ask={s.html ?? null} label="Your try" placeholder="Write what you would do, even if it is only half an answer." rows={3} />
    </div>
  );
  if (!open)
    return (
      <>
        {mine}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" className={button.glass} onClick={() => setOpen(true)}>
            <Eye aria-hidden className="size-4" /> I have tried: compare
          </button>
          <p className="text-[#41506b]">Give it three minutes, here or on paper. A half answer is fine: it makes the next part easier to understand.</p>
        </div>
      </>
    );
  return (
    <>
      {mine}
      <h4 className="mt-5 font-bold text-[#0b1530]">What students often try</h4>
      <ul className="mt-2 flex flex-col gap-2">
        {(s.items ?? []).map((t, i) => (
          <li key={i} className="rs-tone-two grid gap-x-6 gap-y-1 rounded-xl px-4 py-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Rich html={t.a} className="font-semibold" />
            <Rich html={t.b ?? ""} className="text-[#41506b] @2xl:pl-2" />
          </li>
        ))}
      </ul>
      <Rich html={s.point ?? ""} className="mt-3 rounded-xl bg-[#eef8f6] px-4 py-3 text-[17px]" />
    </>
  );
}

const COMPARE_TONES = ["rs-tone-sky", "rs-tone-lilac", "rs-tone-mix"];

/** One problem solved two or three ways. Side by side where there is room, one under the other on a phone. */
function Compare({ s }: { s: ViewSection }) {
  const ways = s.ways ?? [];
  return (
    <>
      <div className={`mt-4 grid gap-3 ${ways.length === 3 ? "@2xl:grid-cols-3" : "@2xl:grid-cols-2"}`}>
        {ways.map((w, i) => (
          <div key={i} className={`min-w-0 rounded-xl p-4 ${ways.length === 3 ? "" : "@lg:p-5"} ${COMPARE_TONES[i]}`}>
            <h4 className="font-bold text-[#0b1530]">{w.name}</h4>
            <ol className="mt-2 flex flex-col gap-2.5">
              {w.steps.map((x, k) => (
                <li key={k} className="flex items-baseline gap-3">
                  <Num>{k + 1}</Num>
                  <Rich html={x} className="min-w-0 flex-1" />
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      <p className="mt-4 font-semibold text-[#0b1530]">Which would you choose here, and why? Decide before you look.</p>
      <WriteThenSee place="which" ask={`${s.html ?? ""}<p>Which way would you choose here, and why?</p>`} label="Your choice" placeholder="I would choose … because …" ours={s.point ?? ""} show="Compare with ours" />
    </>
  );
}

/** Wrong working, line by line: the student presses the first line that is wrong. */
function Spot({ s }: { s: ViewSection }) {
  const [picked, setPicked] = useState<number[]>([]);
  const wrong = s.wrong ?? 0;
  const found = picked.includes(wrong);
  return (
    <>
      <p className="mt-3 text-[#41506b]">Press the first line that is wrong.</p>
      <ol className="mt-2 flex flex-col gap-2">
        {(s.items ?? []).map((l, i) => (
          <li key={i}>
            <button
              type="button"
              disabled={found || picked.includes(i)}
              onClick={() => setPicked([...picked, i])}
              className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left text-[#0b1530] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8] ${picked.includes(i) ? (i === wrong ? bad : good) : "border-[#2f7bff]/18 bg-white enabled:hover:border-[#2f7bff]/50 enabled:hover:bg-[#f4f8ff]"}`}
            >
              <Num>{i + 1}</Num>
              <Rich html={l.a} className="min-w-0 flex-1" />
              {picked.includes(i) && <span className="shrink-0 text-sm font-bold">{i === wrong ? "Here" : i < wrong ? "This is right" : "Look earlier"}</span>}
            </button>
          </li>
        ))}
      </ol>
      <div role="status">
        {found && (
          <div className="mt-3 rounded-xl bg-[#eef8f6] px-4 py-3">
            <Rich html={s.how ?? ""} />
            <p className="mt-2 font-bold text-[#0f7a6e]">Put right</p>
            <Rich html={s.point ?? ""} />
          </div>
        )}
      </div>
    </>
  );
}

/** Where the maths holds, beside where it breaks and why. */
function Limits({ items }: { items: NonNullable<ViewSection["items"]> }) {
  return (
    <div className="mt-4 grid gap-3 @2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="rounded-xl bg-[#eef8f6] p-4">
        <p className="flex items-center gap-2 font-bold text-[#0f7a6e]">
          <Check aria-hidden className="size-4" /> Defined: this works
        </p>
        <ul className="mt-2 flex flex-col gap-3">
          {items.filter((i) => i.b === null).map((i, k) => (
            <li key={k}>
              <Rich html={i.a} />
            </li>
          ))}
        </ul>
      </div>
      <div className="rounded-xl bg-[#fdf1ef] p-4">
        <p className="flex items-center gap-2 font-bold text-[#b42318]">
          <X aria-hidden className="size-4 shrink-0" /> Undefined or not allowed: this breaks, and why
        </p>
        <ul className="mt-2 flex flex-col gap-3">
          {items.filter((i) => i.b !== null).map((i, k) => (
            <li key={k}>
              <Rich html={i.a} className="font-semibold" />
              <Rich html={i.b ?? ""} className="text-[#41506b]" />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** How much of the notes to read. The student's choice, kept on this device, and theirs to change in any part. */
const DEPTHS = LEVELS;
type Depth = Level;
const DEPTH_WORDS: Record<Depth, string> = { simple: "Simple", full: "Full", deep: "In depth" };
const DEPTH_KEY = "ibg_notes_depth";

function useDepth(): [Depth, (d: Depth) => void] {
  const [depth, setDepth] = useState<Depth>("full");
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(DEPTH_KEY);
    } catch {
      /* private mode: full */
    }
    const found = DEPTHS.find((d) => d === saved);
    if (found) void Promise.resolve().then(() => setDepth(found));
  }, []);
  const choose = (d: Depth) => {
    setDepth(d);
    try {
      window.localStorage.setItem(DEPTH_KEY, d);
    } catch {
      /* private mode: lasts for this page */
    }
  };
  return [depth, choose];
}

function DepthSwitch({ value, onPick, has, label }: { value: Depth; onPick: (d: Depth) => void; has: readonly Depth[]; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 rounded-xl border border-[#d5deeb] bg-[#f4f7fc] p-0.5 text-sm font-semibold">
      {DEPTHS.filter((d) => has.includes(d)).map((d) => (
        <button key={d} type="button" aria-pressed={value === d} onClick={() => onPick(d)} className={`rounded-[10px] border px-3 py-1 whitespace-nowrap ${value === d ? CHOSEN : "border-transparent text-[#41506b] hover:bg-white"}`}>
          {DEPTH_WORDS[d]}
        </button>
      ))}
    </div>
  );
}

/** The light, see-through blue of a choice that is on. */
const CHOSEN = "rs-glass-on border-transparent font-bold";

const WAYS = [
  { key: "see", name: "See it", Icon: Eye, tone: "rs-tone-sky" },
  { key: "why", name: "Say why", Icon: Lightbulb, tone: "rs-tone-lilac" },
  { key: "numbers", name: "Numbers", Icon: Calculator, tone: "rs-tone-mix" },
] as const;

/** One idea three ways. Side by side where there is room, so that they can be compared; one at a time on a phone. `inBook`: the box around it is blue already. */
function Ways({ t, title, inBook }: { t: ThreeWays; title: string; inBook?: boolean }) {
  const [one, setOne] = useState<(typeof WAYS)[number]["key"]>("see");
  return (
    <section aria-label={`Three ways to understand: ${title}`} className="@container mt-4">
      <div role="group" aria-label="Choose a way" className="mb-2 grid grid-cols-3 gap-1.5 @5xl:hidden">
        {WAYS.map(({ key, name }) => (
          <button key={key} type="button" aria-pressed={one === key} onClick={() => setOne(key)} className={`rounded-lg border px-1 py-1.5 text-sm ${one === key ? CHOSEN : "border-[#d5deeb] font-semibold text-[#41506b] hover:bg-[#f4f8fe]"}`}>
            {name}
          </button>
        ))}
      </div>
      <div className="rs-tight grid gap-3 @5xl:grid-cols-3">
        {WAYS.map(({ key, name, Icon, tone }) => (
          <div key={key} className={`min-w-0 ${inBook ? "@5xl:rounded-2xl @5xl:bg-white/70 @5xl:p-4 @5xl:ring-1 @5xl:ring-[#3892c8]/18" : `${tone} rounded-2xl p-4`} ${one === key ? "" : "@max-5xl:hidden"}`}>
            <h4 className="rs-tone-head flex items-center gap-2 font-bold text-[#14397f] @max-5xl:sr-only">
              <Icon aria-hidden className="size-4 shrink-0" /> {name}
            </h4>
            <Rich html={t[key]} className="mt-2 [&_.rs-diagram]:text-[#14397f] [&_.rs-diagram_svg]:max-h-60 [&_.rs-diagram_svg]:max-w-full!" />
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-start gap-2 px-1 text-[#41506b]">
        <Link2 aria-hidden className="mt-1 size-4 shrink-0 text-[#1c47a8]" />
        <Rich html={t.same} className="min-w-0" />
      </div>
    </section>
  );
}

/** Why the student opened these notes today. Each aim keeps the kinds of part that serve it. */
const AIMS: { key: string; name: string; kinds: readonly ViewSection["kind"][] | null }[] = [
  { key: "all", name: "Everything", kinds: null },
  { key: "learn", name: "Understand it", kinds: ["start", "try", "ready", "idea", "formulas", "example", "compare", "limits"] },
  { key: "stuck", name: "Fix my mistakes", kinds: ["ready", "example", "spot", "finish", "limits", "mistakes"] },
  { key: "exam", name: "Get ready for the exam", kinds: ["formulas", "types", "type", "exam", "mistakes", "recall"] },
];
const serves = (aim: string, s: ViewSection) => AIMS.find((a) => a.key === aim)?.kinds?.includes(s.kind) ?? true;

/** A part as it stands in the list now: its number in the whole room, and the stage it belongs to when that is new here. */
type Shown = ViewSection & { n: number };
function shownFor(aim: string, sections: readonly ViewSection[]): Shown[] {
  const out: Shown[] = [];
  let stage: string | undefined;
  let said: string | undefined;
  sections.forEach((s, i) => {
    stage = s.stage ?? stage;
    if (!serves(aim, s)) return;
    out.push({ ...s, n: i + 1, stage: stage === said ? undefined : stage });
    said = stage;
  });
  return out;
}

/** What an exam question type needs of the room around it: the other parts, and our questions of its type. */
type Around = { view: ViewRoom; titles: ReadonlyMap<string, string>; goTo: (id: string) => void; onOurs: (s: ViewSection) => void };

function Section({ s, depth: all, n, badge, onDrill, busy, ideas, onIdea, onCheck, around }: { s: ViewSection; depth: Depth; n: number; badge: string; onDrill: (s: ViewSection) => void; busy: boolean; ideas: ViewConcept[]; onIdea: (id: string) => void; onCheck: (key: string, firstTime: boolean) => void; around: Around }) {
  const items = s.items ?? [];
  // A choice made in this part holds until the choice for the whole room changes.
  const [own, setOwn] = useState<{ under: Depth; depth: Depth } | null>(null);
  const has = DEPTHS.filter((d) => d === "full" || (d === "simple" ? s.easy : s.deep));
  const wanted = own?.under === all ? own.depth : all;
  const depth = has.includes(wanted) ? wanted : "full";
  const text = depth === "simple" ? s.easy : s.html;
  const reads = s.kind === "idea" || s.kind === "deeper" || s.kind === "ready";
  const checks = s.check?.length ? <Checks checks={s.check} across={!reads || s.kind === "ready"} onRight={(i, firstTime) => onCheck(`${s.id}/${i}`, firstTime)} /> : null;
  return (
    <Panel as="article" className="rs-read @container scroll-mt-24 p-5 sm:p-7">
      <div id={`room-${s.id}`} className="scroll-mt-24">
        <div className="flex flex-wrap items-center gap-2">
          <Num>{n}</Num>
          <p className="text-sm font-semibold text-[#5d6b85]">
            <span className="sr-only">{`Part ${n}:`}</span> {KIND[s.kind]}
          </p>
          {s.extended && <span className="rounded bg-[#fff3e6] px-1.5 font-mono text-[11px] font-bold text-[#b25a05]">{badge}</span>}
          {has.length > 1 && (
            <span className="ml-auto max-sm:ml-0 max-sm:basis-full">
              <DepthSwitch value={depth} onPick={(d) => setOwn({ under: all, depth: d })} has={has} label={`How much detail for ${s.title}`} />
            </span>
          )}
        </div>
        <h3 className="mt-2.5 font-['Plus_Jakarta_Sans',sans-serif] text-2xl leading-snug font-bold tracking-[-0.01em] text-[#0b1530]">{s.title}</h3>
      </div>
      {s.type && <TypeHead t={s.type} />}
      {s.type && <h4 className="mt-7 text-lg font-bold text-[#0b1530]">{`Model question (${s.type.marks} ${s.type.marks === 1 ? "mark" : "marks"})`}</h4>}
      {s.three && !s.pages && <Ways t={s.three} title={s.title} />}
      {s.three && s.pages && (
        <IdeaBook pages={s.pages} title={s.title} level={depth}>
          <Ways t={s.three} title={s.title} inBook />
        </IdeaBook>
      )}
      {/* A line of text cannot use a wide screen, so its quick checks stand beside it. */}
      <div className="@container">
        <div className={reads && checks ? (s.kind === "ready" ? "" : "@4xl:grid @4xl:grid-cols-[minmax(0,66ch)_minmax(19rem,1fr)] @4xl:items-start @4xl:gap-x-7") : ""}>
          {text && <Rich html={text} className={`mt-3 text-[17px] [&_:is(td,th)]:[overflow-wrap:normal] [&_:is(td,th)]:[word-break:normal] ${s.kind === "types" ? "rs-beside" : "max-w-[72ch]"}`} />}
          {reads && checks && <div className="min-w-0">{checks}</div>}
        </div>
      </div>
      {s.play && !s.type && <RoomGraph play={s.play} />}
      {s.lab && <LabInNote lab={s.lab} />}
      {s.kind === "types" && <TypeList view={around.view} badge={badge} goTo={around.goTo} />}
      {s.kind === "type" && <TypeBody s={s} titles={around.titles} goTo={around.goTo} onOurs={around.onOurs} busy={busy} />}
      {s.kind === "start" && <Start s={s} />}
      {s.kind === "try" && <TryFirst s={s} />}
      {s.kind === "compare" && <Compare s={s} />}
      {s.kind === "spot" && <Spot s={s} />}
      {s.kind === "limits" && <Limits items={items} />}
      {s.kind === "formulas" && (
        <ul className="mt-4 grid gap-3 @2xl:grid-cols-2">
          {items.map((i, k) => (
            <li key={k} className="rs-glass-box rounded-xl p-4">
              <Rich html={i.a} />
              <Rich html={i.b ?? ""} className="mt-1 text-[#41506b]" />
              {i.tag && <p className="mt-2 text-sm font-semibold text-[#1c47a8]">{i.tag}</p>}
            </li>
          ))}
        </ul>
      )}
      {(s.kind === "example" || s.kind === "finish") && <Steps items={items} finish={s.kind === "finish"} stem={s.html ?? ""} />}
      {s.kind === "exam" && (
        <ul className="mt-4 flex flex-col divide-y divide-[#e3eaf3]">
          {items.map((i, k) => (
            <li key={k} className="grid gap-x-6 gap-y-1 py-3.5 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <Rich html={i.a} className="font-semibold" />
              <Rich html={i.b ?? ""} className="text-[#41506b]" />
            </li>
          ))}
        </ul>
      )}
      {(s.kind === "mistakes" || s.kind === "recall") && (
        <div className="@container mt-4">
          <ul className="grid items-start gap-3 @3xl:grid-cols-2 @3xl:[&>li:last-child:nth-child(odd)]:col-span-2">
            {items.map((i, k) => (
              <li key={k} className="min-w-0 rounded-xl border border-[#2f7bff]/16 p-4">
                <Rich html={i.a} className="font-semibold text-[#0b1530]" />
                {s.kind === "mistakes" ? (
                  <WriteThenSee place={String(k)} ask={i.a} label="What went wrong?" placeholder="Say it in your own words." ours={i.b ?? ""} show="Show what went wrong" />
                ) : (
                  <WriteThenSee place={String(k)} ask={i.a} label="Your answer" placeholder="Write it from memory." ours={i.b ?? ""} show="Compare with ours" />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {depth === "deep" && s.deep && s.pages && (
        <details className="rs-tone-sky group mt-6 rounded-xl">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 font-bold text-[#14397f] sm:px-6 [&::-webkit-details-marker]:hidden">
            <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" /> More to know
          </summary>
          <Rich html={s.deep} className="max-w-[72ch] px-4 pb-4 text-[17px] leading-relaxed sm:px-6 sm:pb-6 [&_:is(td,th)]:[overflow-wrap:normal] [&_:is(td,th)]:[word-break:normal]" />
        </details>
      )}
      {depth === "deep" && s.deep && !s.pages && (
        <div className="rs-tone-sky mt-6 rounded-xl p-4 sm:p-6">
          <p className="text-sm font-bold text-[#14397f]">In depth</p>
          <Rich html={s.deep} className="mt-2 max-w-[72ch] text-[17px] leading-relaxed [&_:is(td,th)]:[overflow-wrap:normal] [&_:is(td,th)]:[word-break:normal]" />
        </div>
      )}
      {!reads && checks}
      <OwnNote>
        {s.drill && (
          <button type="button" className={button.glass} onClick={() => onDrill(s)} disabled={busy}>
            {busy && <Loader2 aria-hidden className="size-4 animate-spin" />} Practise this idea <ArrowRight aria-hidden className="size-4" />
          </button>
        )}
      </OwnNote>
      {ideas.length > 0 && (
        <p className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-[#e3eaf3] pt-4 text-sm text-[#41506b]">
          <span className="flex items-center gap-1.5 font-bold">
            <Route aria-hidden className="size-4" /> See where it connects:
          </span>
          {ideas.map((c) => (
            <button key={c.id} type="button" onClick={() => onIdea(c.id)} className="font-semibold text-[#1c47a8] hover:underline">
              {c.name}
            </button>
          ))}
        </p>
      )}
    </Panel>
  );
}

/** The part being read: the last one to have reached the upper third of the screen. */
function useReading(view: ViewRoom | null, hidden: boolean): string | null {
  const [at, setAt] = useState<string | null>(null);
  useEffect(() => {
    if (!view || hidden) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      const parts = [...document.querySelectorAll<HTMLElement>("[data-part]")];
      setAt((parts.findLast((el) => el.getBoundingClientRect().top < window.innerHeight / 3) ?? parts[0])?.dataset.part ?? null);
    };
    const soon = () => {
      frame ||= requestAnimationFrame(look);
    };
    soon();
    // Any box on the page may be the one that scrolls, so it is heard on the way down.
    window.addEventListener("scroll", soon, { capture: true, passive: true });
    window.addEventListener("resize", soon);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", soon, { capture: true });
      window.removeEventListener("resize", soon);
    };
  }, [view, hidden]);
  return at;
}

type Marks = { written: ReadonlySet<string>; again: ReadonlySet<string> };

/** Every part by name: where they are, where they wrote, and what they said is not there yet. */
function Parts({ parts, badge, at, marks, goTo, wide }: { parts: readonly Shown[]; badge: string; at: string | null; marks: Marks; goTo: (id: string) => void; wide: boolean }) {
  const list = useRef<HTMLOListElement>(null);
  // Only the list scrolls to the part being read, never the page.
  useEffect(() => {
    const box = list.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (box && row && !wide) box.scrollTop = row.offsetTop - box.clientHeight / 2;
  }, [at, wide]);
  return (
    <nav aria-label="In this room" className="min-h-0">
      <ol ref={list} className={wide ? "grid gap-x-6 md:grid-cols-2" : "relative max-h-[calc(100vh-16rem)] overflow-y-auto [scrollbar-width:thin]"}>
        {parts.map((s, i) => (
          <li key={s.id} className={wide && s.stage ? "md:col-span-2" : undefined}>
            {s.stage && <p className={`px-2 pb-1 text-sm font-bold text-[#0b1530] ${i > 0 ? "pt-3" : "pt-1"}`}>{s.stage}</p>}
            <button
              type="button"
              aria-current={at === s.id ? "true" : undefined}
              onClick={() => goTo(s.id)}
              className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm leading-snug ${at === s.id ? "rs-glass-on font-bold" : "text-[#26334f] hover:bg-[#2f7bff]/8"}`}
            >
              <span className="w-5 shrink-0 text-right text-[#5d6b85]">{s.n}</span>
              <span className="min-w-0 flex-1">{s.title}</span>
              {s.extended && <span className="rounded bg-[#fff3e6] px-1.5 font-mono text-[11px] font-bold text-[#b25a05]">{badge}</span>}
              {marks.again.has(s.id) ? (
                <PenLine aria-label="Not yet: look again" className="mt-0.5 size-3.5 shrink-0 text-[#b45309]" />
              ) : (
                marks.written.has(s.id) && <PenLine aria-label="You wrote here" className="mt-0.5 size-3.5 shrink-0 text-[#0f7a6e]" />
              )}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** One topic taught beside its bank: read, move the graph, finish an example, then practise the same idea. */
export function ConceptRoom({
  slug,
  topic,
  section,
  resume,
  onPart,
  labels,
  go,
  concepts,
  topics,
  read,
  onPath,
}: {
  slug: string;
  topic: TopicView;
  /** Open at this section: "Read this idea" under a wrong answer. */
  section: string | null;
  /** The part that was being read before a refresh or a visit to another tab. */
  resume: string | null;
  /** Says which part is being read; null at the top of the room. */
  onPart: (id: string | null) => void;
  labels: CourseLabels;
  go: (tab: "practice" | "bank" | "list", topic?: string) => void;
  /** The course's concept map; empty while it loads, or when there is none. */
  concepts: ViewConcept[];
  topics: TopicView[];
  /** Opens another topic's room at a section. */
  read: (topic: string, section: string) => void;
  /** Tells the page the concept path is open: it wants the whole width. */
  onPath: (open: boolean) => void;
}) {
  const [room, setRoom] = useState<{ of: string; view: ViewRoom } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The concept path (at this idea) and the meaning of a word: both keep the student's place in the notes.
  const [path, setPath] = useState<string | null>(null);
  const [term, setTerm] = useState<string | null>(null);
  const [set, setSet] = useState<{ title: string; from: string | null; questions: ViewQuestion[]; notice: string | null; reveal: boolean } | null>(null);
  // Our own questions of one exam type; the way back is the part that shows how to solve it.
  const [ours, setOurs] = useState<{ from: ViewSection; turn: number; questions: ViewQuestion[]; notice: string | null; reveal: boolean } | null>(null);
  const [back, setBack] = useState<string | null>(null);
  const [loading, start] = useTransition();
  const [busy, build] = useTransition();
  const view = room?.of === topic.path ? room.view : null;
  // Which quick checks were right, and whether at the first pick. It belongs to this visit: marks come from real questions.
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  // The aim belongs to this visit: a new topic opens whole.
  const [aim, setAim] = useState("all");
  const parts = useMemo(() => shownFor(aim, view?.sections ?? []), [aim, view]);

  useEffect(() => {
    let latest = true;
    start(async () => {
      setError(null);
      setSet(null);
      setOurs(null);
      setChecks({});
      setAim("all");
      const res = await roomAction(slug, topic.path);
      if (!latest) return;
      if (!res.ok) return setError(res.error);
      setRoom({ of: topic.path, view: res.room });
    });
    return () => {
      latest = false;
    };
  }, [slug, topic.path]);

  // Arriving from a question, or coming back from a practice set: the section, not the top of the page.
  const target = back ?? section ?? resume;
  const jumped = useRef<string | null>(null);
  useEffect(() => {
    if (!view || set || ours || !target || jumped.current === target) return;
    const part = document.getElementById(`room-${target}`);
    if (!part) return;
    jumped.current = target;
    // At once: a slow scroll would aim at where the part was before the pictures above it were drawn.
    part.scrollIntoView?.({ block: "start", behavior: "instant" });
  }, [view, set, ours, target, aim]);

  const [depth, setDepth] = useDepth();
  const depths = DEPTHS.filter((d) => d === "full" || view?.sections.some((s) => (d === "simple" ? s.easy : s.deep)));
  const writing = useContext(ListContext)?.writing;
  const marks = useMemo(() => {
    const here = [...(writing?.values() ?? [])].filter((w) => w.topic === topic.path);
    return { written: new Set(here.map((w) => w.section)), again: new Set(here.filter((w) => w.said === "not").map((w) => w.section)) };
  }, [writing, topic.path]);
  const at = useReading(view, !!path || !!set || !!ours);
  // Once the page has come to rest, not at every part that runs past.
  useEffect(() => {
    if (!view || !at) return;
    const rest = setTimeout(() => onPart(at === view.sections[0]?.id ? null : at), 400);
    return () => clearTimeout(rest);
  }, [view, at, onPart]);
  const [folded, setFolded] = useStoredFlag("ibg_parts_small");

  const all = useMemo(() => new Map(concepts.map((c) => [c.id, c])), [concepts]);
  const wide = !!path && all.size > 0 && !set;
  useEffect(() => {
    onPath(wide);
    return () => onPath(false);
  }, [wide, onPath]);
  const ideasIn = (id: string) => concepts.filter((c) => c.open?.topic === topic.path && c.open.section === id);
  /** A part outside today's aim brings the whole room back first. */
  const jump = (id: string) => {
    if (!parts.some((s) => s.id === id)) setAim("all");
    jumped.current = null;
    setBack(id);
  };
  const openPath = (id: string) => {
    setTerm(null);
    setPath(id);
    window.scrollTo({ top: 0 });
  };

  /** `from`: the section to come back to; null comes back to the concept path. */
  const drill = (s: { title: string; drill?: string }, from: string | null, of = topic.path) =>
    build(async () => {
      setError(null);
      const res = await masterySetAction(slug, { picks: [{ topic: of, section: s.drill }], size: 6 });
      if (!res.ok) return setError(res.error);
      setTerm(null);
      setSet({ title: s.title, from, questions: res.questions, notice: res.notice ?? null, reveal: !!res.reveal });
      window.scrollTo({ top: 0 });
    });

  const openOurs = (s: ViewSection) =>
    build(async () => {
      setError(null);
      const res = await typeQuestionsAction(slug, topic.path, s.id);
      if (!res.ok) {
        setOurs(null);
        jump(s.id);
        return setError(res.error);
      }
      setTerm(null);
      setOurs((was) => ({ from: s, turn: (was?.turn ?? 0) + 1, questions: res.questions, notice: res.notice, reveal: res.reveal }));
      window.scrollTo({ top: 0 });
    });

  if (ours) {
    const leave = () => {
      jump(ours.from.id);
      setOurs(null);
    };
    return <TypeRun key={ours.turn} slug={slug} topic={topic} title={ours.from.title} set={ours} onExit={leave} onMore={() => openOurs(ours.from)} busy={busy} />;
  }

  if (set) {
    const leave = () => {
      if (set.from) jump(set.from);
      setSet(null);
    };
    return <SetRunner slug={slug} kind="mastery" title={set.title} subtitle={`${set.questions.length} questions on the idea you just read`} questions={set.questions} onExit={leave} labels={labels} notice={set.notice} reveal={set.reveal} />;
  }

  const doors = {
    read: (of: string, id: string) => {
      setTerm(null);
      setPath(null);
      if (of === topic.path) jump(id);
      else read(of, id);
    },
    practise: (c: ViewConcept) => {
      if (!c.open) return;
      if (c.open.drill) drill({ title: c.name, drill: c.open.drill }, path ? null : c.open.section, c.open.topic);
      else go("bank", c.open.topic);
    },
    busy,
  };

  if (path && all.size > 0)
    return (
      <>
        {error && <ErrorNote error={error} slug={slug} />}
        <ConceptPath concepts={concepts} book={slug.startsWith("dp-maths-aa") ? "AA" : slug.startsWith("dp-maths-ai") ? "AI" : null} topics={topics} focus={path} onFocus={setPath} onBack={() => setPath(null)} {...doors} />
      </>
    );

  const word = term ? all.get(term) : undefined;
  const asked = view?.sections.reduce((n, s) => n + (s.check?.length ?? 0), 0) ?? 0;
  const again = view?.sections.filter((s) => s.check?.some((_, i) => checks[`${s.id}/${i}`] === false)) ?? [];
  const goTo = (id: string) => {
    const part = document.getElementById(`room-${id}`);
    if (part) part.scrollIntoView({ block: "start", behavior: "instant" });
    else jump(id);
  };
  const titles = new Map(view?.sections.map((s) => [s.id, s.title]));
  const first = view?.sections.map((s) => ideasIn(s.id)[0]).find(Boolean);
  return (
    <div className="rs-air flex flex-col gap-4" onClick={(e) => pickTerm(e, setTerm)} onKeyDown={(e) => pickTerm(e, setTerm)}>
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#5d6b85]">{view ? `Concept room · about ${view.minutes} minutes` : "Concept room"}</p>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] mt-1 text-[1.75rem] leading-tight font-extrabold tracking-[-0.015em] text-[#0b1530]">{topic.title}</h2>
          {view && <p className="mt-1 max-w-[72ch] text-[17px] text-[#41506b]">{view.big}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {depths.length > 1 && <DepthSwitch value={depths.includes(depth) ? depth : "full"} onPick={setDepth} has={depths} label="How much detail in these notes" />}
          {first && (
            <button type="button" className={button.quiet} onClick={() => openPath(first.id)}>
              <Route aria-hidden className="size-4" /> See the concept path
            </button>
          )}
        </div>
      </header>
      {error && <ErrorNote error={error} slug={slug} />}
      {loading && !view && (
        <p className="flex items-center gap-2 text-[#41506b]">
          <Loader2 aria-hidden className="size-4 animate-spin" /> Opening the room
        </p>
      )}
      {view && (
        <>
          {writing === null && <ErrorNote error="Your saved writing could not be opened just now, so the writing boxes are closed. Refresh the page to try again." slug={slug} tone="note" />}
          {view.more === 0 && view.sections.length > 8 && (
            <div role="group" aria-label="What do you need today?" className="flex flex-wrap items-center gap-2">
              <p className="mr-1 font-bold text-[#0b1530]">What do you need today?</p>
              {AIMS.map((a) => {
                const size = view.sections.filter((s) => serves(a.key, s)).length;
                return (
                  <button key={a.key} type="button" aria-pressed={aim === a.key} onClick={() => setAim(a.key)} className={`rounded-full border px-3.5 py-1.5 text-sm ${aim === a.key ? CHOSEN : "border-[#cbd5e3] bg-white font-semibold text-[#41506b] hover:bg-[#f4f8fe]"}`}>
                    {a.name} <span className="font-normal">{`${size} parts`}</span>
                  </button>
                );
              })}
            </div>
          )}
          {/* The reading, and beside it the way around: the width a line of text cannot use. */}
          <div className="@container">
            <div className={`grid items-start gap-5 ${folded ? "@5xl:grid-cols-[minmax(0,1fr)_3rem]" : "@5xl:grid-cols-[minmax(0,1fr)_17.5rem]"}`}>
              <div className="flex min-w-0 flex-col gap-4">
                {/* No room beside the reading: the same list, closed until asked for. */}
                <details className="group rounded-xl border border-[#d5deeb] bg-white @5xl:hidden">
                  <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 font-semibold text-[#1c47a8] [&::-webkit-details-marker]:hidden">
                    <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" /> {`In this room: ${parts.length} short parts`}
                    {marks.written.size > 0 && <span className="ml-auto text-sm text-[#0f7a6e]">{`You wrote in ${marks.written.size}`}</span>}
                  </summary>
                  <div className="border-t border-[#e3eaf3] p-3">
                    <Parts parts={parts} badge={labels.tiers.badge} at={null} marks={marks} goTo={goTo} wide />
                  </div>
                </details>
                {parts.map((s) => (
                  <Fragment key={s.id}>
                    {s.stage && (
                      <h3 className="mt-4 flex items-center gap-3 font-['Plus_Jakarta_Sans',sans-serif] text-lg font-extrabold text-[#14397f] after:h-px after:flex-1 after:bg-gradient-to-r after:from-[#2f7bff]/35 after:to-transparent">{s.stage}</h3>
                    )}
                    <PartContext.Provider value={{ topic: topic.path, title: topic.title, section: s.id, part: s.title, back: section === s.id && marks.written.has(s.id) }}>
                      <div data-part={s.id}>
                        <Section s={s} depth={depth} n={s.n} badge={labels.tiers.badge} onDrill={(x) => drill(x, x.id)} busy={busy} ideas={ideasIn(s.id)} onIdea={openPath} onCheck={(key, firstTime) => setChecks((all) => ({ ...all, [key]: firstTime }))} around={{ view, titles, goTo, onOurs: openOurs }} />
                      </div>
                    </PartContext.Provider>
                  </Fragment>
                ))}
                {Object.keys(checks).length > 0 && (
                  <Panel className="p-5 sm:p-7">
                    <h3 className="text-lg font-extrabold text-[#0b1530]">Your quick checks</h3>
                    <p className="mt-1 text-[#41506b]">{`${Object.values(checks).filter(Boolean).length} of ${asked} right at the first pick, ${asked - Object.keys(checks).length} not answered yet.`}</p>
                    {again.length > 0 && (
                      <>
                        <p className="mt-3 font-semibold text-[#0b1530]">Read these once more:</p>
                        <ul className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
                          {again.map((s) => (
                            <li key={s.id}>
                              <button type="button" onClick={() => goTo(s.id)} className="font-semibold text-[#1c47a8] hover:underline">
                                {s.title}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </Panel>
                )}
                {aim !== "all" && (
                  <Panel as="div" className="flex flex-wrap items-center gap-3 p-5">
                    <p className="text-[#41506b]">{`These were the ${parts.length} parts for: ${AIMS.find((a) => a.key === aim)?.name}.`}</p>
                    <button type="button" className={button.quiet} onClick={() => setAim("all")}>
                      {`Show all ${view.sections.length} parts`}
                    </button>
                  </Panel>
                )}
                {view.more > 0 ? (
                  <ErrorNote error={`Your trial opens the start of every room. ${view.more} more parts of this one open with the full course.`} slug={slug} tone="note" />
                ) : (
                  <section className="flex flex-wrap items-center gap-4 rounded-2xl border border-[#2f7bff]/30 bg-gradient-to-r from-[#2f7bff]/20 to-[#2f7bff]/[.07] p-5 text-[#0b1530] sm:p-7">
                    <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                      <h3 className="text-xl font-extrabold">Now use it</h3>
                      <p>Climb the practice ladder from easy to exam level, or open the whole question bank for this topic.</p>
                    </div>
                    {topic.ladder.total > 0 && (
                      <button type="button" className={button.primary} onClick={() => go("practice", topic.path)}>
                        Start the ladder
                      </button>
                    )}
                    {topic.bank.total > 0 && (
                      <button type="button" className={button.quiet} onClick={() => go("bank", topic.path)}>
                        {`Open the ${topic.bank.total} bank questions`}
                      </button>
                    )}
                  </section>
                )}
              </div>
              {folded ? (
                <button
                  type="button"
                  onClick={() => setFolded(false)}
                  title="Show the parts"
                  aria-label={`Show the ${parts.length} parts`}
                  className="sticky top-[4.5rem] hidden flex-col items-center gap-3 rounded-2xl border border-[#e3eaf3] bg-white py-3 text-[#41506b] shadow-[0_1px_3px_rgba(11,21,48,.06)] hover:bg-[#f4f8fe] @5xl:flex"
                >
                  <PanelRightOpen aria-hidden className="size-5" />
                  <span className="font-mono text-[11px] font-bold uppercase tracking-[0.14em] [writing-mode:vertical-rl]">{`Parts · ${parts.length}`}</span>
                </button>
              ) : (
              <Panel as="div" className="sticky top-[4.5rem] hidden p-3 @5xl:block">
                <div className="flex items-center justify-between gap-2 pb-2 pl-2">
                  <p className="text-sm font-semibold text-[#41506b]">{`${parts.length} short parts`}</p>
                  <button type="button" onClick={() => setFolded(true)} title="Hide the parts" aria-label="Hide the parts, for more reading space" className="grid size-8 place-items-center rounded-lg text-[#5d6b85] hover:bg-[#f0f4fa]">
                    <PanelRightClose aria-hidden className="size-4" />
                  </button>
                </div>
                <Parts parts={parts} badge={labels.tiers.badge} at={at} marks={marks} goTo={goTo} wide={false} />
                {writing && (
                  <div className="mt-3 border-t border-[#e3eaf3] px-2 pt-3 text-sm">
                    <p className="text-[#41506b]">{marks.written.size === 0 ? "Write as you read. It is saved here and in My list." : `You wrote in ${marks.written.size} of ${view.sections.length} parts.`}</p>
                    {marks.written.size > 0 && (
                      <button type="button" onClick={() => go("list")} className="mt-1 font-semibold text-[#1c47a8] hover:underline">
                        See all my writing
                      </button>
                    )}
                  </div>
                )}
              </Panel>
              )}
            </div>
          </div>
        </>
      )}
      {word && <TermCard key={word.id} c={word} all={all} here={null} onPick={setTerm} onPath={() => openPath(word.id)} onClose={() => setTerm(null)} {...doors} />}
    </div>
  );
}
