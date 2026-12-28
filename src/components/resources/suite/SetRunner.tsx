"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";

import { checkSuiteQuestionAction, revealSuitePartAction, submitSuiteSetAction } from "@/app/(dashboard)/student/resources/suite-actions";
import { saveTicksAction } from "@/app/(dashboard)/student/resources/actions";
import type { RungState } from "@/lib/resources/marking";
import { labelsFor, type CourseLabels } from "@/lib/resources/programme";
import type { ViewQuestion, ViewResult } from "@/lib/resources/questions";
import { hasReveal } from "@/lib/resources/reveal";
import type { Tally } from "@/lib/resources/types";

import { QuestionCard, type PartAnswers, type PartTicks } from "../QuestionCard";
import { RemarkBar } from "./Remarks";
import { ANGLE_NAME, Bar, button, CRITERION_COLOUR, CriterionChip, ErrorNote, Panel } from "./parts";

const MYP = labelsFor("MYP");

/**
 * One sitting of a practice rung or a mastery set: answer every question,
 * hand it in, then see each part marked with its scheme and worked solution.
 * Self-marked parts are ticked after marking and the score updates.
 *
 * Under "try first, then see" (`reveal`) a part left blank is not marked and
 * stays open after hand-in; a wrong part gets one more try (checked on its
 * own, the hand-in score stands); "I'm stuck" and, in a mastery set, "I give
 * up on this question" open the rest.
 */
export function SetRunner({
  slug,
  title,
  subtitle,
  kind,
  topic,
  rung,
  questions,
  onExit,
  onDone,
  labels = MYP,
  notice = null,
  reveal = false,
}: {
  slug: string;
  title: string;
  subtitle: string;
  kind: "rung" | "mastery";
  topic?: string;
  rung?: number;
  questions: ViewQuestion[];
  onExit: () => void;
  onDone?: (ladder: RungState[] | null) => void;
  /** The course's words: which tally keys are its criteria (DP: assessment objectives). */
  labels?: Pick<CourseLabels, "isObjective" | "objectiveTitle">;
  /** A trial held part of this set back: why, and where to unlock the rest. */
  notice?: string | null;
  /** "Try first, then see" is on for this learner. */
  reveal?: boolean;
}) {
  const [answers, setAnswers] = useState<Record<string, PartAnswers>>({});
  const [ticks, setTicks] = useState<Record<string, PartTicks>>({});
  const [results, setResults] = useState<ViewResult[] | null>(null);
  const [score, setScore] = useState<{ score: number; max: number; byCriterion: Tally } | null>(null);
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [ladder, setLadder] = useState<RungState[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paperDone, setPaperDone] = useState<Record<string, Record<string, boolean>>>({});
  const [busy, setBusy] = useState<{ id: string; label: string } | null>(null);
  const [notes, setNotes] = useState<Record<string, string | null>>({});
  const [fairNote, setFairNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const startedAt = useRef<number | undefined>(undefined);
  useEffect(() => {
    startedAt.current = Date.now();
  }, []);

  const answered = useMemo(
    () => questions.filter((q) => q.parts.every((p) => (answers[q.id]?.[p.label] ?? "").trim())).length,
    [questions, answers],
  );
  const total = questions.reduce((n, q) => n + q.marks, 0);

  const submit = () =>
    start(async () => {
      setError(null);
      const paper = Object.fromEntries(Object.entries(paperDone).map(([id, parts]) => [id, Object.keys(parts).filter((label) => parts[label])]));
      const res = await submitSuiteSetAction({ slug, kind, topic, rung, ids: questions.map((q) => q.id), answers, startedAt: startedAt.current, paper });
      if (!res.ok) return setError(res.error);
      setResults(res.results);
      setScore({ score: res.score, max: res.max, byCriterion: res.byCriterion as Tally });
      setFairNote(res.notice ?? null);
      setAttemptId(res.attemptId);
      setLadder(res.ladder);
      onDone?.(res.ladder);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

  const saveTicks = () =>
    start(async () => {
      if (!attemptId) return;
      const res = await saveTicksAction(slug, attemptId, ticks);
      if (!res.ok) return setError(res.error);
      // Saving ticks re-marks the hand-in answers. Under the reveal rule a part opened since (tried
      // again, stuck, given up) keeps what it shows now; self-marked parts take their new ticked marks.
      setResults((now) =>
        res.results.map((next) => {
          const shown = now?.find((r) => r.id === next.id);
          if (!shown || !hasReveal(next)) return next;
          const parts = next.parts.map((part, i) => (part.kind === "self" || !shown.parts[i] ? part : shown.parts[i]));
          return { ...next, parts, got: parts.reduce((n, p) => n + (p.reveal?.counted ?? p.got), 0) };
        }),
      );
      setScore({ score: res.score, max: res.max, byCriterion: res.byCriterion as Tally });
    });

  const byId = new Map((results ?? []).map((r) => [r.id, r]));
  const replace = (next: ViewResult) => setResults((list) => (list ?? []).map((r) => (r.id === next.id ? next : r)));
  const paperOf = (id: string) => Object.keys(paperDone[id] ?? {}).filter((label) => paperDone[id]?.[label]);
  /** After hand-in: a part tried again, or opened. The hand-in score stands; these only show more. */
  const checkOne = async (q: ViewQuestion) => {
    setBusy({ id: q.id, label: "check" });
    const res = await checkSuiteQuestionAction(slug, q.id, answers[q.id] ?? {}, ticks[q.id], paperOf(q.id));
    setBusy(null);
    if (!res.ok) return setNotes((n) => ({ ...n, [q.id]: res.error }));
    replace(res.result);
    setNotes((n) => ({ ...n, [q.id]: res.notice ?? null }));
  };
  const openPart = async (q: ViewQuestion, label: string, how: "stuck" | "full" | "give-up") => {
    setBusy({ id: q.id, label });
    const res = await revealSuitePartAction(slug, q.id, { part: label, how, answers: answers[q.id] ?? {}, ticks: ticks[q.id] });
    setBusy(null);
    if (!res.ok) return setNotes((n) => ({ ...n, [q.id]: res.error }));
    replace(res.result);
    setNotes((n) => ({ ...n, [q.id]: res.notice ?? null }));
  };
  const hasSelf = questions.some((q) => q.parts.some((p) => p.kind === "self"));
  const passedRung = kind === "rung" && score && score.max > 0 && score.score / score.max >= 0.8;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <button type="button" onClick={onExit} className="mb-2 inline-flex items-center gap-1.5 text-sm font-semibold text-[#1c47a8] hover:underline">
            <ArrowLeft aria-hidden className="size-4" /> Back
          </button>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">{title}</h2>
          <p className="text-[#41506b]">{subtitle}</p>
        </div>
        {!results && (
          <p className="font-mono text-sm text-[#41506b]">
            {answered} of {questions.length} answered · {total} marks
          </p>
        )}
      </div>

      {notice && !results && <ErrorNote error={notice} slug={slug} tone="note" />}
      {fairNote && results && <ErrorNote error={fairNote} slug={slug} tone="note" />}

      {score && (
        <Panel className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-6 bg-[#0f2350] px-6 py-5 text-white">
            <div>
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#c7dcf5]">Your score</p>
              <p className="text-4xl font-extrabold">
                {score.score}
                <span className="text-xl text-[#c7dcf5]"> / {score.max}</span>
              </p>
            </div>
            <div className="min-w-0 flex-1">
              {kind === "rung" && (
                <p className="font-semibold">
                  {passedRung ? `Rung ${rung} passed. ${rung && rung < 5 ? `Rung ${rung + 1} is open.` : "Topic ladder complete."}` : "80% opens the next rung. Read the solutions, then try a fresh sitting."}
                </p>
              )}
              {kind === "mastery" && <p className="font-semibold">Each question keeps your best mark. Mastered means 80% with every question tried.</p>}
            </div>
          </div>
          <div className="grid gap-4 px-6 py-5 sm:grid-cols-4">
            {Object.entries(score.byCriterion)
              .filter(([k]) => labels.isObjective(k))
              .map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <div className="mb-1.5 flex items-center justify-between">
                    <CriterionChip k={k} />
                    <span className="font-mono text-sm text-[#41506b]">
                      {v.got}/{v.max}
                    </span>
                  </div>
                  <Bar value={v.max ? v.got / v.max : 0} colour={CRITERION_COLOUR[k]} label={labels.objectiveTitle(k)} />
                </div>
              ))}
          </div>
          {ladder && (
            <div className="flex flex-wrap gap-2 border-t border-[#e3eaf3] px-6 py-4">
              {ladder.map((r) => (
                <span key={r.rung} className={`rounded-full px-3 py-1 text-xs font-semibold ${r.passed ? "bg-[#e8f5f3] text-[#0f7a6e]" : r.open ? "bg-[#edf2fb] text-[#1c47a8]" : "bg-[#f0f3f7] text-[#7a88a3]"}`}>
                  Rung {r.rung} {r.passed ? "passed" : r.open ? "open" : "locked"}
                </span>
              ))}
            </div>
          )}
        </Panel>
      )}

      <ol className="flex flex-col gap-4">
        {questions.map((q, i) => (
          <li key={q.id}>
            <QuestionCard
              q={q}
              number={i + 1}
              answers={answers[q.id] ?? {}}
              onAnswer={(label, value) => setAnswers((a) => ({ ...a, [q.id]: { ...a[q.id], [label]: value } }))}
              result={byId.get(q.id) ?? null}
              ticks={ticks[q.id]}
              onTick={(label, index, on) =>
                setTicks((t) => {
                  const now = new Set(t[q.id]?.[label] ?? []);
                  if (on) now.add(index);
                  else now.delete(index);
                  return { ...t, [q.id]: { ...t[q.id], [label]: [...now] } };
                })
              }
              locked={!!results && !hasReveal(byId.get(q.id))}
              aside={q.angle ? <span className="text-xs font-semibold text-[#5d6b85]">{ANGLE_NAME[q.angle] ?? q.angle}</span> : undefined}
              reportSlug={slug}
              reveal={reveal}
              paper={paperDone[q.id]}
              onPaper={reveal ? (label, on) => setPaperDone((d) => ({ ...d, [q.id]: { ...d[q.id], [label]: on } })) : undefined}
              onCheck={hasReveal(byId.get(q.id)) ? () => checkOne(q) : undefined}
              checking={busy?.id === q.id && busy.label === "check"}
              onStuck={hasReveal(byId.get(q.id)) ? (label) => openPart(q, label, "stuck") : undefined}
              onShowSolution={(label) => openPart(q, label, "full")}
              onGiveUp={kind === "mastery" ? () => openPart(q, "", "give-up") : undefined}
              revealing={busy?.id === q.id ? (busy.label === "" ? "give-up" : busy.label) : null}
              note={notes[q.id] ?? null}
              foot={<RemarkBar id={q.id} result={byId.get(q.id) ?? null} />}
            />
          </li>
        ))}
      </ol>

      {error && <ErrorNote error={error} slug={slug} />}

      <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-3 rounded-2xl border border-[#e3eaf3] bg-white/95 px-4 py-3 shadow-[0_12px_30px_-18px_rgba(11,21,48,.5)] backdrop-blur">
        {!results ? (
          <>
            <span className="mr-auto text-sm text-[#41506b]">
              {reveal ? "Answer what you can. Parts you leave blank are not marked and stay open after you hand in." : "Answer what you can. Everything is marked when you hand in."}
            </span>
            <button type="button" className={button.primary} onClick={submit} disabled={pending}>
              {pending && <Loader2 aria-hidden className="size-4 animate-spin" />} Hand in and mark
            </button>
          </>
        ) : (
          <>
            {hasSelf && (
              <button type="button" className={button.quiet} onClick={saveTicks} disabled={pending}>
                {pending && <Loader2 aria-hidden className="size-4 animate-spin" />} Save my ticks
              </button>
            )}
            <button type="button" className={button.navy} onClick={onExit}>
              Done
            </button>
          </>
        )}
      </div>
    </div>
  );
}
