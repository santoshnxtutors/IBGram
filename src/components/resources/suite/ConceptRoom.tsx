"use client";

import { ArrowRight, Check, ChevronDown, Eye, Loader2, Route, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";

import { masterySetAction, roomAction } from "@/app/(dashboard)/student/resources/suite-actions";
import type { ViewConcept } from "@/lib/resources/concept-map";
import type { ViewQuestion } from "@/lib/resources/questions";
import type { ViewRoom, ViewSection } from "@/lib/resources/room";
import type { TopicView } from "@/lib/resources/suite-dashboard";
import type { CourseLabels } from "@/lib/resources/programme";

import { Rich } from "../Rich";
import { ConceptPath, pickTerm, TermCard } from "./ConceptPath";
import { button, ErrorNote, Eyebrow, Panel } from "./parts";
import { RoomGraph } from "./RoomGraph";
import { SetRunner } from "./SetRunner";

const KIND: Record<ViewSection["kind"], string> = {
  start: "Start here",
  limits: "Works or breaks",
  idea: "The idea",
  formulas: "Formulas",
  example: "Worked example",
  finish: "Your turn: finish it",
  exam: "How the IB asks it",
  mistakes: "Find the mistake",
  deeper: "Go deeper",
  recall: "Say it from memory",
};

/** A row whose second half stays closed until asked for. */
function Hidden({ a, b, show, hide }: { a: string; b: string; show: string; hide: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-xl border border-[#e3eaf3] p-4">
      <Rich html={a} />
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-2 inline-flex items-center gap-1.5 rounded-lg py-1 font-semibold text-[#1c47a8] hover:underline">
        <ChevronDown aria-hidden className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} /> {open ? hide : show}
      </button>
      {open && <Rich html={b} className="mt-2 rounded-lg bg-[#eef8f6] px-4 py-3" />}
    </li>
  );
}

/** A solution one line at a time. In "finish it", a blank step asks the student to write it first. */
function Steps({ items, finish }: { items: NonNullable<ViewSection["items"]>; finish: boolean }) {
  const [shown, setShown] = useState(() => (finish ? Math.max(0, items.findIndex((s) => s.blank)) : 1));
  const next = items[shown];
  return (
    <div className="mt-4">
      <ol className="flex flex-col gap-2">
        {items.slice(0, shown).map((s, i) => (
          <li key={i} className="grid gap-x-6 gap-y-1 rounded-xl bg-[#f8fafd] px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Rich html={s.a} />
            {s.b && <Rich html={s.b} className="text-[#41506b] md:border-l md:border-[#dbe4f0] md:pl-6" />}
          </li>
        ))}
      </ol>
      {next ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" className={button.quiet} onClick={() => setShown(shown + 1)}>
            <Eye aria-hidden className="size-4" /> {next.blank ? "Check this step" : "Next step"}
          </button>
          <p className="text-[#41506b]">{next.blank ? `Write step ${shown + 1} on paper first, then check it.` : `Step ${shown + 1} of ${items.length}`}</p>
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
      <ol className="mt-4 flex flex-col gap-2 md:flex-row md:items-stretch">
        {(s.items ?? []).map((f, i, all) => (
          <li key={i} className="flex flex-1 items-center gap-2 max-md:flex-col max-md:items-stretch">
            <Rich html={f.a} className="grid flex-1 content-center self-stretch rounded-xl border border-[#c9d8f0] bg-[#f3f7fe] px-3 py-2.5 text-center font-semibold" />
            {i < all.length - 1 && <ArrowRight aria-hidden className="size-4 shrink-0 text-[#1c47a8] max-md:mx-auto max-md:rotate-90" />}
          </li>
        ))}
      </ol>
      <div className="mt-5 rounded-xl bg-[#1b3a6b] px-5 py-4 text-white">
        <p className="text-sm font-bold text-[#ffb469]">The exact point</p>
        <Rich html={s.point ?? ""} className="mt-1 text-[17px]" />
      </div>
    </>
  );
}

/** Where the maths holds, beside where it breaks and why. */
function Limits({ items }: { items: NonNullable<ViewSection["items"]> }) {
  return (
    <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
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

function Section({ s, n, badge, onDrill, busy, ideas, onIdea }: { s: ViewSection; n: number; badge: string; onDrill: (s: ViewSection) => void; busy: boolean; ideas: ViewConcept[]; onIdea: (id: string) => void }) {
  const items = s.items ?? [];
  return (
    <Panel as="article" className="scroll-mt-24 p-5 sm:p-7">
      <div id={`room-${s.id}`} className="scroll-mt-24">
        <div className="flex flex-wrap items-center gap-2">
          <Eyebrow>{`${n} · ${KIND[s.kind]}`}</Eyebrow>
          {s.extended && <span className="rounded bg-[#fff3e6] px-1.5 font-mono text-[11px] font-bold text-[#b25a05]">{badge}</span>}
        </div>
        <h3 className="mt-1 font-['Plus_Jakarta_Sans',sans-serif] text-xl font-extrabold tracking-tight text-[#0b1530]">{s.title}</h3>
      </div>
      {s.html && <Rich html={s.html} className="mt-3 max-w-[72ch] text-[17px] leading-relaxed [&_:is(td,th)]:[overflow-wrap:normal] [&_:is(td,th)]:[word-break:normal]" />}
      {s.play && <RoomGraph play={s.play} />}
      {s.kind === "start" && <Start s={s} />}
      {s.kind === "limits" && <Limits items={items} />}
      {s.kind === "formulas" && (
        <ul className="mt-4 grid gap-3 lg:grid-cols-2">
          {items.map((i, k) => (
            <li key={k} className="rounded-xl border border-[#e3eaf3] p-4">
              <Rich html={i.a} />
              <Rich html={i.b ?? ""} className="mt-1 text-[#41506b]" />
              {i.tag && <p className="mt-2 text-sm font-semibold text-[#1c47a8]">{i.tag}</p>}
            </li>
          ))}
        </ul>
      )}
      {(s.kind === "example" || s.kind === "finish") && <Steps items={items} finish={s.kind === "finish"} />}
      {s.kind === "exam" && (
        <ul className="mt-4 flex flex-col divide-y divide-[#e3eaf3]">
          {items.map((i, k) => (
            <li key={k} className="grid gap-x-6 gap-y-1 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <Rich html={i.a} className="font-semibold" />
              <Rich html={i.b ?? ""} className="text-[#41506b]" />
            </li>
          ))}
        </ul>
      )}
      {(s.kind === "mistakes" || s.kind === "recall") && (
        <ul className="mt-4 flex flex-col gap-3">
          {items.map((i, k) => (
            <Hidden key={k} a={i.a} b={i.b ?? ""} show={s.kind === "mistakes" ? "Show what went wrong" : "Check your answer"} hide="Hide" />
          ))}
        </ul>
      )}
      {s.drill && (
        <button type="button" className={`${button.navy} mt-5`} onClick={() => onDrill(s)} disabled={busy}>
          {busy && <Loader2 aria-hidden className="size-4 animate-spin" />} Practise this idea <ArrowRight aria-hidden className="size-4" />
        </button>
      )}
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

/** One topic taught beside its bank: read, move the graph, finish an example, then practise the same idea. */
export function ConceptRoom({
  slug,
  topic,
  section,
  labels,
  go,
  concepts,
  topics,
  read,
}: {
  slug: string;
  topic: TopicView;
  /** Open at this section: "Read this idea" under a wrong answer. */
  section: string | null;
  labels: CourseLabels;
  go: (tab: "practice" | "bank", topic: string) => void;
  /** The course's concept map; empty while it loads, or when there is none. */
  concepts: ViewConcept[];
  topics: TopicView[];
  /** Opens another topic's room at a section. */
  read: (topic: string, section: string) => void;
}) {
  const [room, setRoom] = useState<{ of: string; view: ViewRoom } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The concept path (at this idea) and the meaning of a word: both keep the student's place in the notes.
  const [path, setPath] = useState<string | null>(null);
  const [term, setTerm] = useState<string | null>(null);
  const [set, setSet] = useState<{ title: string; from: string | null; questions: ViewQuestion[]; notice: string | null; reveal: boolean } | null>(null);
  const [back, setBack] = useState<string | null>(null);
  const [loading, start] = useTransition();
  const [busy, build] = useTransition();
  const view = room?.of === topic.path ? room.view : null;

  useEffect(() => {
    let latest = true;
    start(async () => {
      setError(null);
      setSet(null);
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
  const target = back ?? section;
  const jumped = useRef<string | null>(null);
  useEffect(() => {
    if (!view || set || !target || jumped.current === target) return;
    jumped.current = target;
    document.getElementById(`room-${target}`)?.scrollIntoView?.({ block: "start" });
  }, [view, set, target]);

  const all = useMemo(() => new Map(concepts.map((c) => [c.id, c])), [concepts]);
  const ideasIn = (id: string) => concepts.filter((c) => c.open?.topic === topic.path && c.open.section === id);
  const jump = (id: string) => {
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
        <ConceptPath concepts={concepts} topics={topics} focus={path} onFocus={setPath} onBack={() => setPath(null)} {...doors} />
      </>
    );

  const word = term ? all.get(term) : undefined;
  const first = view?.sections.map((s) => ideasIn(s.id)[0]).find(Boolean);
  return (
    <div className="flex flex-col gap-4" onClick={(e) => pickTerm(e, setTerm)} onKeyDown={(e) => pickTerm(e, setTerm)}>
      <header>
        <Eyebrow>{view ? `Concept room · about ${view.minutes} minutes` : "Concept room"}</Eyebrow>
        <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">{topic.title}</h2>
        {view && <p className="mt-1 max-w-[72ch] text-[17px] text-[#41506b]">{view.big}</p>}
        {first && (
          <button type="button" className={`${button.quiet} mt-3`} onClick={() => openPath(first.id)}>
            <Route aria-hidden className="size-4" /> See the concept path
          </button>
        )}
      </header>
      {error && <ErrorNote error={error} slug={slug} />}
      {loading && !view && (
        <p className="flex items-center gap-2 text-[#41506b]">
          <Loader2 aria-hidden className="size-4 animate-spin" /> Opening the room
        </p>
      )}
      {view && (
        <>
          {/* Closed until asked for: the reading comes first. */}
          <details className="group rounded-xl border border-[#d5deeb] bg-white">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 font-semibold text-[#1c47a8] [&::-webkit-details-marker]:hidden">
              <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" /> {`In this room: ${view.sections.length} short parts`}
            </summary>
            <nav aria-label="In this room">
              <ol className="grid gap-x-6 border-t border-[#e3eaf3] p-3 md:grid-cols-2">
                {view.sections.map((s, i) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => document.getElementById(`room-${s.id}`)?.scrollIntoView({ block: "start", behavior: "smooth" })}
                      className="flex w-full gap-2 rounded-lg px-2 py-1.5 text-left text-[#0b1530] hover:bg-[#edf2fb]"
                    >
                      <span className="w-5 shrink-0 font-mono text-[#5d6b85]">{i + 1}</span>
                      <span className="flex-1">{s.title}</span>
                      {s.extended && <span className="self-center rounded bg-[#fff3e6] px-1.5 font-mono text-[11px] font-bold text-[#b25a05]">{labels.tiers.badge}</span>}
                    </button>
                  </li>
                ))}
              </ol>
            </nav>
          </details>
          {view.sections.map((s, i) => (
            <Section key={s.id} s={s} n={i + 1} badge={labels.tiers.badge} onDrill={(x) => drill(x, x.id)} busy={busy} ideas={ideasIn(s.id)} onIdea={openPath} />
          ))}
          {view.more > 0 ? (
            <ErrorNote error={`Your trial opens the start of every room. ${view.more} more parts of this one open with the full course.`} slug={slug} tone="note" />
          ) : (
            <section className="flex flex-wrap items-center gap-4 rounded-2xl bg-[#1b3a6b] p-5 text-white sm:p-7">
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
        </>
      )}
      {word && <TermCard key={word.id} c={word} all={all} here={null} onPick={setTerm} onPath={() => openPath(word.id)} onClose={() => setTerm(null)} {...doors} />}
    </div>
  );
}
