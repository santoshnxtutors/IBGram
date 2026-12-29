"use client";

import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, Eye, FileText, Loader2, TriangleAlert } from "lucide-react";
import { useContext, useState } from "react";

import type { ViewQuestion } from "@/lib/resources/questions";
import type { ViewRoom, ViewSection } from "@/lib/resources/room";

import { Rich } from "../Rich";
import { ReviewCard } from "./MyList";
import { button, CriterionChip, ErrorNote, Num } from "./parts";
import { RoomGraph } from "./RoomGraph";
import { PartContext, Write, WriteThenSee } from "./Writing";

/**
 * Exam questions, type by type: know the type, plan it, watch a model answer being written, meet the ways
 * the question can change, do one alone, then go to our own questions of that type.
 */

type Shown = NonNullable<ViewSection["type"]>;
const link = "font-semibold text-[#1c47a8] hover:underline";
const marksOf = (n: number) => `${n} ${n === 1 ? "mark" : "marks"}`;

/** Where a type is asked, as tags: "Paper 1 or 2, Section A" is 1 and 2; "Criteria A and C" is A and C. `rest` is what the tags do not say. */
export function placesOf(where: string): { papers: string[]; criteria: string[]; rest: string } {
  const papers = new Set<string>();
  const criteria = new Set<string>();
  const rest = where
    .replace(/(?:, or )?Paper (\d)(?: or (?:Paper )?(\d))?/g, (_, a: string, b?: string) => {
      papers.add(a);
      if (b) papers.add(b);
      return "";
    })
    .replace(/Criteri(?:on|a) ([A-D])(?: and ([A-D]))?/g, (_, a: string, b?: string) => {
      criteria.add(a);
      if (b) criteria.add(b);
      return "";
    });
  // Two courses in one line: the tags alone would mix them up, so the whole line stays.
  return { papers: [...papers].sort(), criteria: [...criteria].sort(), rest: /\bA[AI]\b/.test(where) ? where : rest.replace(/^[\s,()]+|[\s,()]+$/g, "") };
}

const PAPER_TINT: Record<string, string> = { "1": "bg-[#2f7bff]/12 text-[#14397f]", "2": "bg-[#0f7a6e]/12 text-[#0a5a51]", "3": "bg-[#7a3fb8]/12 text-[#5b2c8c]" };

function Where({ at }: { at: string }) {
  const { papers, criteria, rest } = placesOf(at);
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {papers.map((p) => (
        <span key={p} className={`rounded-md px-2 py-0.5 text-xs font-bold ${PAPER_TINT[p] ?? PAPER_TINT[1]}`}>{`Paper ${p}`}</span>
      ))}
      {criteria.map((k) => (
        <CriterionChip key={k} k={k}>
          <span className="sr-only">criterion</span>
        </CriterionChip>
      ))}
      {rest && <span>{rest}</span>}
    </span>
  );
}

/** Every type in this room, as a card: its name, the words that give it away, the first thing to do, and where it is asked. */
export function TypeList({ view, badge, goTo }: { view: ViewRoom; badge: string; goTo: (id: string) => void }) {
  const [only, setOnly] = useState<string | null>(null);
  const all = view.sections.flatMap((s) => (s.type ? [{ s, t: s.type, at: placesOf(s.type.for) }] : []));
  const papers = [...new Set(all.flatMap((x) => x.at.papers))].sort();
  const criteria = [...new Set(all.flatMap((x) => x.at.criteria))].sort();
  const places = papers.length > 0 ? papers : criteria;
  const isIn = (x: (typeof all)[number], k: string) => x.at.papers.includes(k) || x.at.criteria.includes(k);
  const shown = only ? all.filter((x) => isIn(x, only)) : all;
  return (
    <div className="mt-6">
      {places.length > 1 && all.length > 4 && (
        <div role="group" aria-label="Show the types for" className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="mr-1 font-semibold text-[#41506b]">{papers.length > 0 ? "Which paper?" : "Which criterion?"}</span>
          {[null, ...places].map((k) => (
            <button
              key={k ?? "all"}
              type="button"
              aria-pressed={only === k}
              onClick={() => setOnly(k)}
              className={`rounded-full px-3.5 py-1 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8] ${only === k ? "rs-glass-on" : "bg-white text-[#41506b] ring-1 ring-[#2f7bff]/18 hover:bg-[#f4f8ff]"}`}
            >
              {k === null ? "All" : papers.length > 0 ? `Paper ${k}` : k} <span className="font-normal">{k === null ? all.length : all.filter((x) => isIn(x, k)).length}</span>
            </button>
          ))}
        </div>
      )}
      <ol aria-label="Question types" className="grid gap-3 @2xl:grid-cols-2 @6xl:grid-cols-3">
        {shown.map(({ s, t }) => (
          <li key={s.id} className="group relative flex min-w-0 flex-col rounded-2xl bg-white p-4 shadow-[0_8px_22px_-20px_rgba(28,71,168,.7)] ring-1 ring-[#2f7bff]/18 transition-shadow hover:shadow-[0_14px_30px_-20px_rgba(28,71,168,.9)] hover:ring-[#2f7bff]/45">
            <div className="flex items-start gap-2">
              {/* The whole card is the button; a word inside it that explains itself stays on top. */}
              <button type="button" onClick={() => goTo(s.id)} className="flex-1 text-left leading-snug font-bold text-[#0b1530] group-hover:text-[#1c47a8] after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-[#1c47a8]">
                {s.title}
              </button>
              {s.extended && <span className="mt-0.5 rounded bg-[#fff3e6] px-1.5 font-mono text-[11px] font-bold text-[#b25a05]">{badge}</span>}
              <ArrowRight aria-hidden className="mt-1 size-4 shrink-0 text-[#1c47a8]/50 transition-transform group-hover:translate-x-0.5 group-hover:text-[#1c47a8]" />
            </div>
            <Rich html={t.clue} className="mt-1 text-[15px] text-[#41506b] [&_.rs-term]:relative [&_.rs-term]:z-10" />
            <div className="mt-3 flex items-baseline gap-2 border-l-2 border-[#2f7bff]/35 pl-3 text-[15px]">
              <span className="shrink-0 font-bold text-[#1c47a8]">Start:</span>
              <Rich html={t.plan[0]} className="min-w-0 flex-1 text-[#0b1530] [&_.rs-term]:relative [&_.rs-term]:z-10" />
            </div>
            <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-3 text-sm text-[#5d6b85]">
              <Where at={t.for} />
              <span className="whitespace-nowrap">{marksOf(t.marks)}</span>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** What the letters of a mark scheme stand for. */
const CODES: Record<string, string> = { M: "method", A: "accurate answer", R: "reason", G: "the answer was given, so every step must show" };
function Codes({ t }: { t: Shown }) {
  const used = new Set(t.steps.flatMap((s) => (s.code ?? "").split(" ").filter(Boolean).map((c) => (c === "AG" ? "G" : c[0]))));
  if (used.size === 0) return null;
  return (
    <p className="mt-3 text-sm text-[#41506b]">
      {["M", "A", "R", "G"].filter((c) => used.has(c)).map((c, i) => (
        <span key={c}>
          {i > 0 && " · "}
          <b className="font-mono text-[#0f7a6e]">{c === "G" ? "AG" : c}</b> {CODES[c]}
        </span>
      ))}
    </p>
  );
}

/** The model answer: written line by line with the thinking beside it, or whole, as it would look on the page. */
function Model({ t, titles, goTo }: { t: Shown; titles: ReadonlyMap<string, string>; goTo: (id: string) => void }) {
  const [whole, setWhole] = useState(false);
  const [shown, setShown] = useState(useContext(PartContext)?.back ? t.steps.length : 0);
  const got = t.steps.slice(0, shown).reduce((n, s) => n + (s.marks ?? 0), 0);
  const done = shown >= t.steps.length;
  if (whole)
    return (
      <div className="mt-4">
        <div className="rounded-xl border border-[#cbd5e3] bg-white px-5 py-4">
          <p className="flex items-center gap-2 text-sm font-bold text-[#0f7a6e]">
            <FileText aria-hidden className="size-4" /> {`The whole answer, as you would write it: ${marksOf(t.marks)}`}
          </p>
          <ol className="mt-2 flex flex-col gap-2">
            {t.steps.map((s, i) => (
              <li key={i} className="flex items-start gap-3">
                <Rich html={s.do} className="min-w-0 flex-1" />
                {(s.code || !!s.marks) && <span className="shrink-0 pt-0.5 font-mono text-sm font-bold text-[#0f7a6e]">{s.code ?? `[${s.marks}]`}</span>}
              </li>
            ))}
          </ol>
          <Codes t={t} />
        </div>
        <button type="button" onClick={() => setWhole(false)} className={`mt-2 py-1 ${link}`}>
          Go back to line by line
        </button>
      </div>
    );
  return (
    <div className="mt-4">
      {shown > 0 && (
        <ol className="flex flex-col gap-2">
          {t.steps.slice(0, shown).map((s, i) => (
            <li key={i} className="grid gap-x-6 rs-glass-box gap-y-1 rounded-xl px-4 py-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <div className="flex min-w-0 items-start gap-3">
                <Rich html={s.do} className="min-w-0 flex-1" />
                {(s.code || !!s.marks) && <span className={`shrink-0 rounded-full bg-[#eef8f6] px-2 py-0.5 text-sm font-bold text-[#0f7a6e] ${s.code ? "font-mono" : ""}`}>{s.code ?? `+${marksOf(s.marks!)}`}</span>}
              </div>
              <div className="min-w-0 text-[#41506b] @2xl:border-l @2xl:border-[#2f7bff]/15 @2xl:pl-6">
                <Rich html={s.why} />
                {s.see && titles.has(s.see) && (
                  <button type="button" onClick={() => goTo(s.see!)} className={`mt-1 inline-flex items-start gap-1.5 text-left text-sm ${link}`}>
                    <BookOpen aria-hidden className="mt-0.5 size-3.5 shrink-0" /> {`The idea behind this line: ${titles.get(s.see)}`}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {done ? (
          <p className="flex items-center gap-2 font-semibold text-[#0f7a6e]">
            <Check aria-hidden className="size-4" /> {`That is all ${marksOf(t.marks)}.`}
          </p>
        ) : (
          <>
            <button type="button" className={shown === 0 ? button.glass : button.quiet} onClick={() => setShown(shown + 1)}>
              <Eye aria-hidden className="size-4" /> {shown === 0 ? "Show me how, line by line" : "Next line"}
            </button>
            {shown > 0 && <p className="text-[#41506b]">{`${got} of ${marksOf(t.marks)} so far`}</p>}
          </>
        )}
        <button type="button" onClick={() => setWhole(true)} className={`py-1 ${link}`}>
          See the whole answer
        </button>
      </div>
      {done && <Codes t={t} />}
    </div>
  );
}

export function TypeHead({ t }: { t: Shown }) {
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm font-semibold text-[#41506b]">
        <Where at={t.for} />
        {t.famous && <span className="rounded-full bg-[#fff3e6] px-2.5 py-0.5 text-[#8a4504]">{`Famous problem: ${t.famous}`}</span>}
      </div>
      <div className="mt-4 grid gap-3 @2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="rs-glass-box min-w-0 rounded-xl p-4 @lg:p-5">
          <h4 className="font-bold text-[#0b1530]">How to know it</h4>
          <Rich html={t.spot} className="mt-1" />
        </div>
        <div className="rs-glass-box min-w-0 rounded-xl p-4 @lg:p-5">
          <h4 className="font-bold text-[#0b1530]">The plan</h4>
          <ol className="mt-2 flex flex-col gap-2">
            {t.plan.map((p, i) => (
              <li key={i} className="flex items-baseline gap-3">
                <Num>{i + 1}</Num>
                <Rich html={p} className="min-w-0 flex-1" />
              </li>
            ))}
          </ol>
        </div>
      </div>
    </>
  );
}

export function TypeBody({ s, titles, goTo, onOurs, busy }: { s: ViewSection; titles: ReadonlyMap<string, string>; goTo: (id: string) => void; onOurs: (s: ViewSection) => void; busy: boolean }) {
  const t = s.type;
  if (!t) return null;
  return (
    <>
      <div className="mt-4">
        <Write place="model" ask={s.html ?? null} label="Your try first" placeholder="Even the first line is worth writing." rows={3} />
      </div>
      <Model t={t} titles={titles} goTo={goTo} />
      {/* After the answer: moving it would give the answer away. */}
      {s.play && (
        <details className="group mt-5">
          <summary className={`flex cursor-pointer list-none items-center gap-2 py-1 [&::-webkit-details-marker]:hidden ${link}`}>
            <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" /> See it move, once you have an answer
          </summary>
          <RoomGraph play={s.play} />
        </details>
      )}
      <div className="mt-6 flex gap-3 rounded-xl bg-[#fdf1ef] px-4 py-3">
        <TriangleAlert aria-hidden className="mt-1 size-4 shrink-0 text-[#b42318]" />
        <div className="min-w-0">
          <h4 className="font-bold text-[#b42318]">Where marks are lost</h4>
          <Rich html={t.trap} />
        </div>
      </div>
      <h4 className="mt-7 text-lg font-bold text-[#0b1530]">If the question changes</h4>
      <ul className="mt-1 flex flex-col divide-y divide-[#2f7bff]/12">
        {t.twists.map((x, i) => (
          <li key={i} className="grid gap-x-6 gap-y-1 py-3.5 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Rich html={x.change} className="font-semibold text-[#0b1530]" />
            <Rich html={x.then} className="text-[#41506b]" />
          </li>
        ))}
      </ul>
      <div className="mt-6 rounded-xl border border-[#2f7bff]/20 p-4 @lg:p-5">
        <h4 className="font-bold text-[#0b1530]">Now one on your own</h4>
        <Rich html={t.yours.q} className="mt-1 text-[17px]" />
        <WriteThenSee place="yours" ask={t.yours.q} label="Your answer" placeholder="Write every line, as you would in the exam." ours={t.yours.a} show="Compare with ours" />
      </div>
      {!!t.ours && (
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="button" className={button.glass} onClick={() => onOurs(s)} disabled={busy}>
            {busy && <Loader2 aria-hidden className="size-4 animate-spin" />} Practise our questions of this type <ArrowRight aria-hidden className="size-4" />
          </button>
          <p className="text-[#41506b]">{t.ours === 1 ? "1 question in your course" : `${t.ours} questions in your course, a few at a time`}</p>
        </div>
      )}
    </>
  );
}

/** Our questions of one type, each checked on its own; the way back is to how it is solved. */
export function TypeRun({ slug, topic, title, set, onExit, onMore, busy }: { slug: string; topic: { path: string; title: string }; title: string; set: { questions: ViewQuestion[]; notice: string | null; reveal: boolean }; onExit: () => void; onMore: () => void; busy: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <button type="button" className={`${button.quiet} self-start`} onClick={onExit}>
        <ArrowLeft aria-hidden className="size-4" /> Back to how to solve it
      </button>
      <div>
        <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">{title}</h2>
        <p className="mt-1 text-[17px] text-[#41506b]">{`${set.questions.length === 1 ? "1 question" : `${set.questions.length} questions`} of this type, the easier ones first. Say the plan to yourself before you write.`}</p>
      </div>
      {set.notice && <ErrorNote error={set.notice} slug={slug} tone="note" />}
      <ol className="flex flex-col gap-4">
        {set.questions.map((q, i) => (
          <li key={q.id}>
            <ReviewCard slug={slug} q={q} number={i + 1} item={{ kind: "question", ref: q.id, topic: topic.path, title: topic.title, detail: q.mode === "bank" ? "Question bank" : "Mastery bank", remindAt: null, smart: false, step: 0, loose: true }} reveal={set.reveal} />
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-3">
        <button type="button" className={button.glass} onClick={onMore} disabled={busy}>
          {busy && <Loader2 aria-hidden className="size-4 animate-spin" />} More of this type
        </button>
        <button type="button" className={button.quiet} onClick={onExit}>
          Back to how to solve it
        </button>
      </div>
    </div>
  );
}
