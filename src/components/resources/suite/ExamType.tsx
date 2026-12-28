"use client";

import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, Eye, FileText, Loader2, TriangleAlert } from "lucide-react";
import { useContext, useState } from "react";

import type { ViewQuestion } from "@/lib/resources/questions";
import type { ViewRoom, ViewSection } from "@/lib/resources/room";

import { Rich } from "../Rich";
import { ReviewCard } from "./MyList";
import { button, ErrorNote } from "./parts";
import { RoomGraph } from "./RoomGraph";
import { PartContext, Write, WriteThenSee } from "./Writing";

/**
 * Exam questions, type by type: know the type, plan it, watch a model answer being written, meet the ways
 * the question can change, do one alone, then go to our own questions of that type.
 */

type Shown = NonNullable<ViewSection["type"]>;
const link = "font-semibold text-[#1c47a8] hover:underline";
const marksOf = (n: number) => `${n} ${n === 1 ? "mark" : "marks"}`;

/** Every type in this room: the words that give it away, and the way to it. */
export function TypeList({ view, badge, goTo }: { view: ViewRoom; badge: string; goTo: (id: string) => void }) {
  return (
    <ol aria-label="Question types" className="mt-4 flex flex-col divide-y divide-[#e3eaf3] rounded-xl border border-[#d5deeb]">
      {view.sections.map((s) =>
        s.type ? (
          <li key={s.id} className="grid items-center gap-x-5 gap-y-1 px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7.5rem]">
            <Rich html={s.type.clue} className="text-[#41506b]" />
            <p className="flex flex-wrap items-center gap-x-2">
              <button type="button" onClick={() => goTo(s.id)} className={`text-left ${link}`}>
                {s.title}
              </button>
              {s.extended && <span className="rounded bg-[#fff3e6] px-1.5 font-mono text-[11px] font-bold text-[#b25a05]">{badge}</span>}
            </p>
            <p className="text-sm text-[#41506b] md:text-right">{s.type.for}</p>
          </li>
        ) : null,
      )}
    </ol>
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
            <li key={i} className="grid gap-x-6 gap-y-1 rounded-xl bg-[#f8fafd] px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <div className="flex min-w-0 items-start gap-3">
                <Rich html={s.do} className="min-w-0 flex-1" />
                {(s.code || !!s.marks) && <span className={`shrink-0 rounded-full bg-[#eef8f6] px-2 py-0.5 text-sm font-bold text-[#0f7a6e] ${s.code ? "font-mono" : ""}`}>{s.code ?? `+${marksOf(s.marks!)}`}</span>}
              </div>
              <div className="min-w-0 text-[#41506b] md:border-l md:border-[#dbe4f0] md:pl-6">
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
            <button type="button" className={shown === 0 ? button.navy : button.quiet} onClick={() => setShown(shown + 1)}>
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
      <p className="mt-2 flex flex-wrap items-center gap-2 text-sm font-semibold">
        <span className="rounded-full bg-[#eaf0fb] px-2.5 py-0.5 text-[#1c47a8]">{t.for}</span>
        {t.famous && <span className="rounded-full bg-[#fff3e6] px-2.5 py-0.5 text-[#8a4504]">{`Famous problem: ${t.famous}`}</span>}
      </p>
      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <div className="min-w-0 rounded-xl border border-[#c9d8f0] bg-[#f3f7fe] p-4">
          <h4 className="font-bold text-[#0b1530]">How to know it</h4>
          <Rich html={t.spot} className="mt-1" />
        </div>
        <div className="min-w-0 rounded-xl border border-[#c9d8f0] bg-[#f3f7fe] p-4">
          <h4 className="font-bold text-[#0b1530]">The plan</h4>
          <ol className="mt-1 flex flex-col gap-1.5">
            {t.plan.map((p, i) => (
              <li key={i} className="flex gap-3">
                <span aria-hidden className="font-mono text-[#5d6b85]">{i + 1}</span>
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
      <div className="mt-5 flex gap-3 rounded-xl bg-[#fdf1ef] px-4 py-3">
        <TriangleAlert aria-hidden className="mt-1 size-4 shrink-0 text-[#b42318]" />
        <div className="min-w-0">
          <h4 className="font-bold text-[#b42318]">Where marks are lost</h4>
          <Rich html={t.trap} />
        </div>
      </div>
      <h4 className="mt-6 text-lg font-bold text-[#0b1530]">If the question changes</h4>
      <ul className="mt-1 flex flex-col divide-y divide-[#e3eaf3]">
        {t.twists.map((x, i) => (
          <li key={i} className="grid gap-x-6 gap-y-1 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Rich html={x.change} className="font-semibold" />
            <Rich html={x.then} className="text-[#41506b]" />
          </li>
        ))}
      </ul>
      <div className="mt-5 rounded-xl border border-[#e3eaf3] p-4">
        <h4 className="font-bold text-[#0b1530]">Now one on your own</h4>
        <Rich html={t.yours.q} className="mt-1 text-[17px]" />
        <WriteThenSee place="yours" ask={t.yours.q} label="Your answer" placeholder="Write every line, as you would in the exam." ours={t.yours.a} show="Compare with ours" />
      </div>
      {!!t.ours && (
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="button" className={button.navy} onClick={() => onOurs(s)} disabled={busy}>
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
        <button type="button" className={button.navy} onClick={onMore} disabled={busy}>
          {busy && <Loader2 aria-hidden className="size-4 animate-spin" />} More of this type
        </button>
        <button type="button" className={button.quiet} onClick={onExit}>
          Back to how to solve it
        </button>
      </div>
    </div>
  );
}
