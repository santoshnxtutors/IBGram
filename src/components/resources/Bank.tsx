"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Clock3, GripVertical, Loader2, LockKeyhole, RotateCcw } from "lucide-react";

import {
  checkPuzzleAction,
  checkQuestionAction,
  saveTicksAction,
  submitSetAction,
} from "@/app/(dashboard)/student/resources/actions";
import { studentButton } from "@/components/student";
import type { RungState } from "@/lib/resources/marking";
import type { ViewQuestion, ViewResult } from "@/lib/resources/questions";
import { labelsFor, type CourseLabels } from "@/lib/resources/programme";
import { ANGLES, RUNG5_MINUTES, UNLOCK_AT, type Answers, type Tally, type Ticks } from "@/lib/resources/types";

import { Paper } from "./Paper";
import { QuestionCard } from "./QuestionCard";
import { Rich } from "./Rich";
import { clock } from "./Runner";
import { Breakdown, ScoreHead } from "./Score";

/**
 * The MYP question bank, three ways in.
 *
 * Ladder: five rungs, each a short set marked on the server; the next rung
 * opens at 80%, and the fifth is a timed exam-style task. Mastery: one idea
 * met six ways (know it, do it, reverse it, spot the error, explain it, use
 * it). Puzzles: a worked solution cut into steps, to put back in order.
 *
 * Levels per criterion come from the student's best mark on each question,
 * so they rise as the student improves and never fall for a bad day.
 */

type Marks = Record<string, { best: number; max: number }>;
type Tab = "ladder" | "mastery" | "puzzles";
type SetResult = { attemptId: string; score: number; max: number; byCriterion: Tally; results: ViewResult[] };

const LEVEL_BANDS = ["1–2", "3–4", "5–6", "7–8"];

/** The course's words (MYP criteria A–D, or DP assessment objectives), for every tab of the bank. */
const Labels = createContext<CourseLabels>(labelsFor("MYP"));

function levelsFrom(questions: ViewQuestion[], marks: Marks, puzzleKey = "C") {
  const tally: Record<string, { got: number; max: number; tried: number }> = {};
  const add = (key: string, got: number, max: number) => {
    const row = (tally[key] ??= { got: 0, max: 0, tried: 0 });
    row.got += got;
    row.max += max;
    row.tried += 1;
  };
  for (const q of questions) {
    const mark = marks[q.id];
    if (!mark || mark.max <= 0) continue;
    const share = mark.best / mark.max;
    if (q.mode === "puzzle") add(puzzleKey, share * 2, 2);
    else for (const part of q.parts) add(part.criterion ?? q.criteria[0] ?? "A", share * part.marks, part.marks);
  }
  return tally;
}

function useSet(slug: string) {
  const [answers, setAnswers] = useState<Answers>({});
  const [ticks, setTicks] = useState<Ticks>({});
  const [result, setResult] = useState<SetResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const timer = useRef<number | null>(null);

  const reset = () => {
    setAnswers({});
    setTicks({});
    setResult(null);
    setError(null);
    setSaving("idle");
  };
  const answer = (qid: string) => (label: string, value: string) =>
    setAnswers((all) => ({ ...all, [qid]: { ...all[qid], [label]: value } }));

  function retick(qid: string, label: string, index: number, on: boolean, onSaved: (r: SetResult) => void) {
    const mine = new Set(ticks[qid]?.[label] ?? []);
    if (on) mine.add(index);
    else mine.delete(index);
    const next: Ticks = { ...ticks, [qid]: { ...ticks[qid], [label]: [...mine] } };
    setTicks(next);
    if (!result) return;
    setSaving("saving");
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      const saved = await saveTicksAction(slug, result.attemptId, next).catch(() => null);
      if (saved?.ok) {
        const updated = { ...result, score: saved.score, max: saved.max, byCriterion: saved.byCriterion, results: saved.results };
        setResult(updated);
        onSaved(updated);
        setSaving("saved");
      } else setSaving("failed");
    }, 600);
  }

  return { answers, setAnswers, ticks, setTicks, result, setResult, busy, setBusy, error, setError, saving, reset, answer, retick };
}

export function Bank({
  slug,
  title,
  licensee,
  areas,
  ladder,
  mastery,
  puzzles,
  rungs: initialRungs,
  marks: initialMarks,
  programme = null,
}: {
  slug: string;
  title: string;
  licensee: string | null;
  areas: { key: string; name: string }[];
  ladder: ViewQuestion[];
  mastery: ViewQuestion[];
  puzzles: ViewQuestion[];
  rungs: RungState[];
  marks: Marks;
  /** The product's programme: "IB DP" names assessment objectives where MYP names criteria. */
  programme?: string | null;
}) {
  const labels = useMemo(() => labelsFor(programme), [programme]);
  const [tab, setTab] = useState<Tab>("ladder");
  const [rungs, setRungs] = useState(initialRungs);
  const [marks, setMarks] = useState(initialMarks);
  const all = useMemo(() => [...ladder, ...mastery, ...puzzles], [ladder, mastery, puzzles]);
  const levels = useMemo(() => levelsFrom(all, marks, puzzleObjective(labels)), [all, marks, labels]);

  const keepBest = (results: ViewResult[]) =>
    setMarks((m) => {
      const next = { ...m };
      for (const r of results) next[r.id] = { best: Math.max(m[r.id]?.best ?? 0, r.got), max: r.max };
      return next;
    });

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: "ladder", label: "Ladder", count: ladder.length },
    { key: "mastery", label: "Mastery", count: mastery.length },
    { key: "puzzles", label: "Puzzles", count: puzzles.length },
  ];

  return (
    <Labels.Provider value={labels}>
    <div className="flex flex-col gap-5">
      <section className="st-card px-5 py-5 sm:px-6" aria-labelledby="levels-title">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="levels-title" className="st-h2">
            Your level by {labels.objectiveWord}
          </h2>
          <p className="text-sm" style={{ color: "var(--ac-ink-3)" }}>
            From your best mark on each question you have tried.
          </p>
        </div>
        <ul className="mt-4 grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-4">
          {labels.objectives.map(({ key, name }) => {
            const row = levels[key];
            const share = row && row.max > 0 ? row.got / row.max : null;
            const level = share === null ? null : share < 0.25 ? 1 : share < 0.5 ? 2 : share < 0.75 ? 3 : 4;
            return (
              <li key={key} className="min-w-0 rounded-[var(--ac-radius-sm)] border px-4 py-3" style={{ borderColor: "var(--ac-line)" }}>
                <p className="flex items-baseline gap-2">
                  <span className="font-mono text-lg font-bold" style={{ color: "var(--ac-navy-500)" }}>
                    {key}
                  </span>
                  <span className="min-w-0 truncate text-sm font-semibold" style={{ color: "var(--ac-ink)" }}>
                    {name}
                  </span>
                </p>
                <p className="mt-1 text-sm" style={{ color: "var(--ac-ink-2)" }}>
                  {level ? (
                    <>
                      <span className="font-bold" style={{ color: "var(--ac-ink)" }}>
                        {labels.dp ? `${Math.round((share ?? 0) * 100)}% of marks` : `Band ${LEVEL_BANDS[level - 1]}`}
                      </span>{" "}
                      · {row!.tried} {row!.tried === 1 ? "part" : "parts"}
                    </>
                  ) : (
                    "Not tried yet"
                  )}
                </p>
                <span className="mt-2 block h-1.5 overflow-hidden rounded-full" style={{ background: "var(--st-progress-track)" }}>
                  <span
                    className="rs-fill block h-full rounded-full"
                    style={{ width: `${Math.round((share ?? 0) * 100)}%`, background: "var(--st-progress)" }}
                  />
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <div role="tablist" aria-label="Ways to practise" className="flex gap-1 rounded-[var(--ac-radius-sm)] p-1" style={{ background: "var(--ac-surface-2)" }}>
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`panel-${t.key}`}
            onClick={() => setTab(t.key)}
            className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-[calc(var(--ac-radius-sm)-4px)] px-3 text-sm font-bold transition-colors"
            style={
              tab === t.key
                ? { background: "var(--ac-surface)", color: "var(--ac-ink)", boxShadow: "0 1px 2px rgba(15,35,80,0.1)" }
                : { color: "var(--ac-ink-2)" }
            }
          >
            {t.label}
            <span className="font-mono text-xs" style={{ color: "var(--ac-ink-3)" }}>
              {t.count}
            </span>
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "ladder" && (
          <Ladder slug={slug} title={title} licensee={licensee} questions={ladder} rungs={rungs} setRungs={setRungs} keepBest={keepBest} />
        )}
        {tab === "mastery" && (
          <Mastery slug={slug} title={title} licensee={licensee} areas={areas} questions={mastery} marks={marks} keepBest={keepBest} />
        )}
        {tab === "puzzles" && <Puzzles slug={slug} questions={puzzles} marks={marks} setMarks={setMarks} />}
      </div>
    </div>
    </Labels.Provider>
  );
}

/** Puzzles train communication: criterion C in MYP, AO3 in DP. */
function puzzleObjective(labels: CourseLabels): string {
  return labels.dp ? "AO3" : "C";
}

/* ── Ladder ──────────────────────────────────────────────────────── */

function Ladder({
  slug,
  title,
  licensee,
  questions,
  rungs,
  setRungs,
  keepBest,
}: {
  slug: string;
  title: string;
  licensee: string | null;
  questions: ViewQuestion[];
  rungs: RungState[];
  setRungs: (update: (r: RungState[]) => RungState[]) => void;
  keepBest: (results: ViewResult[]) => void;
}) {
  const labels = useContext(Labels);
  const firstOpen = [...rungs].reverse().find((r) => r.open && !r.passed) ?? rungs.find((r) => r.open) ?? rungs[0];
  const [rung, setRung] = useState(firstOpen?.rung ?? 1);
  const set = useSet(slug);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const handedIn = useRef(false);
  const state = rungs.find((r) => r.rung === rung);
  const mine = questions.filter((q) => q.rung === rung);
  const timedRung = rung === 5;
  const left = timedRung && startedAt ? startedAt + RUNG5_MINUTES * 60_000 - now : null;

  useEffect(() => {
    if (!startedAt || set.result) return;
    // Set from a promise continuation: the only shape the repo's set-state-in-effect rule accepts.
    Promise.resolve().then(() => setNow(Date.now()));
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt, set.result]);

  function pick(next: number) {
    setRung(next);
    set.reset();
    setStartedAt(null);
    handedIn.current = false;
  }

  function applyScore(score: number, max: number) {
    const share = max > 0 ? score / max : 0;
    setRungs((list) =>
      list.map((r) =>
        r.rung === rung
          ? { ...r, best: Math.max(r.best ?? 0, share), passed: r.passed || share >= UNLOCK_AT }
          : r.rung === rung + 1
            ? { ...r, open: r.open || share >= UNLOCK_AT }
            : r,
      ),
    );
  }

  async function submit() {
    if (set.busy) return;
    set.setBusy(true);
    set.setError(null);
    const res = await submitSetAction({
      slug,
      kind: "rung",
      rung,
      answers: set.answers,
      ticks: set.ticks,
      startedAt: startedAt ?? undefined,
    }).catch(() => null);
    set.setBusy(false);
    if (!res || !res.ok) return set.setError(res?.error ?? "We could not reach our server. Your answers are still here; try again.");
    set.setResult({ attemptId: res.attemptId, score: res.score, max: res.max, byCriterion: res.byCriterion, results: res.results });
    if (res.ladder) setRungs(() => res.ladder!);
    keepBest(res.results);
  }

  useEffect(() => {
    if (left !== null && left <= 0 && !set.result && !handedIn.current) {
      handedIn.current = true;
      void submit();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left, set.result]);

  const passedNow = set.result && set.result.max > 0 && set.result.score / set.result.max >= UNLOCK_AT;

  return (
    <div className="flex flex-col gap-5">
      <ol className="grid gap-2 @3xl:grid-cols-5" aria-label="Rungs">
        {rungs.map((r) => {
          const current = r.rung === rung;
          return (
            <li key={r.rung} className="min-w-0">
              <button
                type="button"
                onClick={() => r.open && pick(r.rung)}
                disabled={!r.open}
                aria-current={current ? "step" : undefined}
                className="flex h-full w-full min-w-0 items-start gap-3 rounded-[var(--ac-radius-sm)] border px-3.5 py-3 text-left transition-colors enabled:hover:border-[var(--ac-navy-500)] disabled:cursor-not-allowed"
                style={{
                  borderColor: current ? "var(--ac-navy-500)" : "var(--ac-line)",
                  background: current ? "var(--ac-navy-50)" : r.open ? "var(--ac-surface)" : "var(--ac-surface-2)",
                  boxShadow: current ? "inset 0 0 0 1px var(--ac-navy-500)" : undefined,
                }}
              >
                <span
                  className="grid size-8 shrink-0 place-items-center rounded-full font-mono text-sm font-bold"
                  style={
                    r.passed
                      ? { background: "var(--st-done)", color: "var(--ac-ink-on-fill)" }
                      : r.open ? { background: "#dbe7ff", color: "#14397f" } : { background: "var(--ac-line-strong)", color: "var(--ac-ink-on-fill)" }
                  }
                  aria-hidden
                >
                  {r.passed ? <Check className="size-4" /> : r.open ? r.rung : <LockKeyhole className="size-3.5" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-bold" style={{ color: r.open ? "var(--ac-ink)" : "var(--ac-ink-3)" }}>
                    Rung {r.rung}
                    <span className="sr-only">{r.passed ? ", passed" : r.open ? ", open" : ", locked"}</span>
                  </span>
                  <span className="block text-[13px] leading-snug" style={{ color: "var(--ac-ink-2)" }}>
                    {labels.dp ? labels.rungName(r.rung) : r.name}
                  </span>
                  <span className="mt-1 block font-mono text-xs" style={{ color: "var(--ac-ink-3)" }}>
                    {r.best !== null ? `Best ${Math.round(r.best * 100)}%` : r.open ? "Not tried" : `80% on rung ${r.rung - 1}`}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {set.result ? (
        <>
          <ScoreHead score={set.result.score} max={set.result.max} minutes={null} saving={set.saving}>
            {passedNow && rung < 5 && (
              <button type="button" onClick={() => pick(rung + 1)} {...studentButton("go")}>
                Go to rung {rung + 1}
              </button>
            )}
            <button type="button" onClick={() => pick(rung)} {...studentButton("ghost")}>
              <RotateCcw aria-hidden className="size-4" />
              Try this rung again
            </button>
          </ScoreHead>
          {!passedNow && (
            <p className="rounded-[var(--ac-radius-sm)] px-4 py-3 text-sm font-semibold" style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}>
              {rung < 5 ? `Rung ${rung + 1} opens at 80%. ` : ""}Read the worked solutions, then try this rung again: your best
              score is the one that counts.
            </p>
          )}
          <Breakdown tally={set.result.byCriterion} title="By criterion" />
        </>
      ) : null}

      {timedRung && !startedAt && !set.result ? (
        <div className="st-card flex flex-wrap items-center gap-4 px-5 py-5 sm:px-6">
          <Clock3 aria-hidden className="size-6 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
          <p className="min-w-0 flex-1" style={{ color: "var(--ac-ink-2)" }}>
            <span className="font-bold" style={{ color: "var(--ac-ink)" }}>
              Rung 5 is a timed exam-style task: {RUNG5_MINUTES} minutes.
            </span>{" "}
            It hands itself in when the time is up.
          </p>
          <button type="button" onClick={() => setStartedAt(Date.now())} {...studentButton("go")}>
            Start the {RUNG5_MINUTES}-minute task
          </button>
        </div>
      ) : (
        <>
          {left !== null && !set.result && (
            <p
              className="st-card sticky top-2 z-20 flex items-center gap-2 px-4 py-2.5 font-mono text-lg font-bold tabular-nums"
              style={{ color: left < 5 * 60_000 ? "var(--ac-danger)" : "var(--ac-ink)" }}
            >
              <Clock3 aria-hidden className="size-4" />
              <span className="sr-only">Time left</span>
              {clock(left)}
            </p>
          )}
          {mine.length === 0 ? (
            <p className="st-card px-5 py-6" style={{ color: "var(--ac-ink-2)" }}>
              No questions on this rung yet.
            </p>
          ) : (
            <Paper title={title} subtitle={`Rung ${rung} · ${(labels.dp ? labels.rungName(rung) : state?.name) ?? ""}`} licensee={licensee}>
              {mine.map((q, i) => (
                <QuestionCard
                  key={q.id}
                  reportSlug={slug}
                  q={q}
                  number={i + 1}
                  answers={set.answers[q.id] ?? {}}
                  onAnswer={set.answer(q.id)}
                  result={set.result?.results.find((r) => r.id === q.id) ?? null}
                  ticks={set.ticks[q.id]}
                  onTick={(label, index, on) =>
                    set.retick(q.id, label, index, on, (updated) => {
                      applyScore(updated.score, updated.max);
                      keepBest(updated.results);
                    })
                  }
                  locked={set.busy || (left !== null && left <= 0)}
                  aside={
                    <p className="mb-2 font-mono text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ color: "var(--ac-ink-3)" }}>
                      {labels.dp ? q.criteria.join(" + ") : <>Criteria {q.criteria.join(" + ")}</>}
                    </p>
                  }
                />
              ))}
            </Paper>
          )}
          {!set.result && mine.length > 0 && (
            <div className="flex flex-wrap items-center justify-end gap-3">
              {set.error && (
                <p role="alert" className="min-w-0 flex-1 text-sm font-semibold" style={{ color: "var(--ac-danger)" }}>
                  {set.error}
                </p>
              )}
              <button type="button" onClick={submit} disabled={set.busy} {...studentButton("primary")}>
                {set.busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
                Mark rung {rung}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ── Mastery ─────────────────────────────────────────────────────── */

function Mastery({
  slug,
  title,
  licensee,
  areas: declared,
  questions,
  marks,
  keepBest,
}: {
  slug: string;
  title: string;
  licensee: string | null;
  areas: { key: string; name: string }[];
  questions: ViewQuestion[];
  marks: Marks;
  keepBest: (results: ViewResult[]) => void;
}) {
  const labels = useContext(Labels);
  const areas = useMemo(() => {
    const keys = [...new Set(questions.map((q) => q.section ?? ""))].filter(Boolean);
    return keys.map((key) => ({ key, name: declared.find((a) => a.key === key)?.name ?? key }));
  }, [questions, declared]);
  const [area, setArea] = useState(areas[0]?.key ?? "");
  const set = useSet(slug);
  const [checked, setChecked] = useState<Record<string, ViewResult>>({});
  const [checking, setChecking] = useState<string | null>(null);
  const order = (q: ViewQuestion) => {
    const i = ANGLES.findIndex((a) => a.key === q.angle);
    return i < 0 ? 99 : i;
  };
  const mine = questions.filter((q) => q.section === area).sort((a, b) => order(a) - order(b) || a.position - b.position);

  function choose(next: string) {
    setArea(next);
    set.reset();
    setChecked({});
  }

  async function check(q: ViewQuestion, ticks?: Record<string, number[]>) {
    setChecking(q.id);
    const res = await checkQuestionAction(slug, q.id, set.answers[q.id] ?? {}, ticks ?? set.ticks[q.id]).catch(() => null);
    setChecking(null);
    if (res?.ok) setChecked((all) => ({ ...all, [q.id]: res.result }));
    else set.setError(res?.error ?? "We could not check that answer. Try again.");
  }

  async function save() {
    set.setBusy(true);
    set.setError(null);
    const res = await submitSetAction({ slug, kind: "mastery", area, answers: set.answers, ticks: set.ticks }).catch(() => null);
    set.setBusy(false);
    if (!res || !res.ok) return set.setError(res?.error ?? "We could not save this round. Try again.");
    set.setResult({ attemptId: res.attemptId, score: res.score, max: res.max, byCriterion: res.byCriterion, results: res.results });
    keepBest(res.results);
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-2 @2xl:grid-cols-2" role="group" aria-label="Topic">
        {areas.map((a) => {
          const qs = questions.filter((q) => q.section === a.key);
          const rows = qs.map((q) => marks[q.id]).filter(Boolean);
          const got = rows.reduce((s, r) => s + r.best, 0);
          const max = qs.reduce((s, q) => s + q.marks, 0);
          const done = rows.length === qs.length && max > 0 && got / max >= UNLOCK_AT;
          const current = a.key === area;
          return (
            <button
              key={a.key}
              type="button"
              aria-pressed={current}
              onClick={() => choose(a.key)}
              className="flex min-w-0 flex-col gap-2 rounded-[var(--ac-radius-sm)] border px-4 py-3 text-left transition-colors hover:border-[var(--ac-navy-500)]"
              style={{
                borderColor: current ? "var(--ac-navy-500)" : "var(--ac-line)",
                background: current ? "var(--ac-navy-50)" : "var(--ac-surface)",
              }}
            >
              <span className="flex items-center gap-2 font-bold" style={{ color: "var(--ac-ink)" }}>
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                {done && (
                  <span className="inline-flex items-center gap-1 text-xs font-bold" style={{ color: "var(--ac-ok)" }}>
                    <Check aria-hidden className="size-3.5" /> Mastered
                  </span>
                )}
              </span>
              <span className="flex items-center gap-1.5" aria-label={`${rows.length} of ${qs.length} angles tried`}>
                {ANGLES.map((angle) => {
                  const q = qs.find((item) => item.angle === angle.key);
                  const m = q ? marks[q.id] : undefined;
                  const tone = !m ? "var(--ac-line-strong)" : m.best >= m.max ? "var(--st-done)" : m.best > 0 ? "var(--st-progress)" : "var(--ac-danger)";
                  return <span key={angle.key} className="h-1.5 flex-1 rounded-full" style={{ background: tone }} title={angle.name} />;
                })}
              </span>
            </button>
          );
        })}
      </div>

      {set.result && (
        <ScoreHead score={set.result.score} max={set.result.max} minutes={null} saving={set.saving}>
          <button type="button" onClick={() => (set.reset(), setChecked({}))} {...studentButton("ghost")}>
            <RotateCcw aria-hidden className="size-4" />
            New round
          </button>
        </ScoreHead>
      )}

      <Paper title={title} subtitle={`Mastery · ${areas.find((a) => a.key === area)?.name ?? ""}`} licensee={licensee}>
        {mine.map((q, i) => {
          const angle = ANGLES.find((a) => a.key === q.angle);
          const result = set.result?.results.find((r) => r.id === q.id) ?? checked[q.id] ?? null;
          return (
            <QuestionCard
              key={q.id}
              reportSlug={slug}
              q={q}
              number={i + 1}
              answers={set.answers[q.id] ?? {}}
              onAnswer={set.answer(q.id)}
              result={result}
              ticks={set.ticks[q.id]}
              onTick={(label, index, on) => {
                if (set.result) return set.retick(q.id, label, index, on, (updated) => keepBest(updated.results));
                const mineTicks = new Set(set.ticks[q.id]?.[label] ?? []);
                if (on) mineTicks.add(index);
                else mineTicks.delete(index);
                const next = { ...set.ticks[q.id], [label]: [...mineTicks] };
                set.setTicks((all) => ({ ...all, [q.id]: next }));
                void check(q, next);
              }}
              onCheck={set.result ? undefined : () => void check(q)}
              checking={checking === q.id}
              hints={!set.result}
              aside={
                angle && (
                  <p className="mb-2 flex flex-wrap items-center gap-2">
                    <span
                      className="rounded-full px-2.5 py-0.5 text-xs font-bold"
                      style={{ background: "var(--ac-navy-50)", color: "var(--ac-navy-500)" }}
                    >
                      {angle.name}
                    </span>
                    <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ color: "var(--ac-ink-3)" }}>
                      {labels.dp ? labels.angleObjective[angle.key] : <>Criterion {angle.criterion}</>}
                    </span>
                  </p>
                )
              }
            />
          );
        })}
      </Paper>

      {!set.result && mine.length > 0 && (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {set.error && (
            <p role="alert" className="min-w-0 flex-1 text-sm font-semibold" style={{ color: "var(--ac-danger)" }}>
              {set.error}
            </p>
          )}
          <button type="button" onClick={save} disabled={set.busy} {...studentButton("primary")}>
            {set.busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
            Save this round
          </button>
        </div>
      )}
    </div>
  );
}

/* ── Puzzles ─────────────────────────────────────────────────────── */

function Puzzles({
  slug,
  questions,
  marks,
  setMarks,
}: {
  slug: string;
  questions: ViewQuestion[];
  marks: Marks;
  setMarks: (update: (m: Marks) => Marks) => void;
}) {
  if (questions.length === 0) {
    return (
      <p className="st-card px-5 py-6" style={{ color: "var(--ac-ink-2)" }}>
        No puzzles in this bank yet.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      {questions.map((q, i) => (
        <Puzzle
          key={q.id}
          slug={slug}
          q={q}
          number={i + 1}
          solvedBefore={(marks[q.id]?.best ?? 0) > 0}
          onSolved={() => setMarks((m) => ({ ...m, [q.id]: { best: 2, max: 2 } }))}
        />
      ))}
    </div>
  );
}

function Puzzle({
  slug,
  q,
  number,
  solvedBefore,
  onSolved,
}: {
  slug: string;
  q: ViewQuestion;
  number: number;
  solvedBefore: boolean;
  onSolved: () => void;
}) {
  const labels = useContext(Labels);
  const [tiles, setTiles] = useState(q.tiles ?? []);
  const [state, setState] = useState<{ solved: boolean; inPlace: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  // Fixed on arrival: the parent marks it solved the moment it is, and the 2 marks are news only the first time.
  const [already] = useState(solvedBefore);
  const solved = state?.solved ?? false;

  function move(from: number, to: number) {
    if (to < 0 || to >= tiles.length || from === to) return;
    setTiles((list) => {
      const next = [...list];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
    setState(null);
  }

  async function check() {
    setBusy(true);
    setError(null);
    const res = await checkPuzzleAction(slug, q.id, tiles.map((t) => t.text)).catch(() => null);
    setBusy(false);
    if (!res || !res.ok) return setError(res?.error ?? "We could not check that order. Try again.");
    setState({ solved: res.solved, inPlace: res.inPlace, total: res.total });
    if (res.solved) onSolved();
  }

  return (
    <article className="st-card overflow-hidden" aria-labelledby={`pz-${q.id}`}>
      <header className="flex items-center gap-3 border-b px-4 py-2.5 sm:px-5" style={{ borderColor: "var(--ac-line)" }}>
        <h3 id={`pz-${q.id}`} className="flex min-w-0 items-baseline gap-2.5">
          <span className="font-mono text-xl font-bold" style={{ color: "var(--ac-ink)" }}>
            {number}
          </span>
          <span className="truncate font-mono text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ color: "var(--ac-ink-3)" }}>
            {labels.dp ? "Put the steps in order · AO3" : "Put the steps in order · Criterion C"}
          </span>
        </h3>
        {(solved || solvedBefore) && (
          <span className="ml-auto inline-flex items-center gap-1 text-sm font-bold" style={{ color: "var(--ac-ok)" }}>
            <Check aria-hidden className="size-4" /> Solved
          </span>
        )}
      </header>
      <div className="px-4 py-4 sm:px-5 sm:py-5">
        <Rich html={q.stemHtml} className="text-[15.5px]" />
        <ol className="mt-4 space-y-2" aria-label="Steps, in your order">
          {tiles.map((tile, i) => (
            <li
              key={tile.id}
              draggable={!solved}
              onDragStart={() => setDragging(i)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => {
                if (dragging !== null) move(dragging, i);
                setDragging(null);
              }}
              onDragEnd={() => setDragging(null)}
              className="flex items-center gap-2 rounded-[var(--ac-radius-sm)] border px-2 py-2 transition-colors"
              style={{
                borderColor: solved ? "var(--ac-ok)" : dragging === i ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                background: solved ? "var(--ac-ok-50)" : "var(--ac-surface)",
              }}
            >
              <GripVertical aria-hidden className="size-4 shrink-0 cursor-grab max-sm:hidden" style={{ color: "var(--ac-ink-3)" }} />
              <span className="w-6 shrink-0 text-center font-mono text-sm font-bold" style={{ color: "var(--ac-ink-3)" }}>
                {i + 1}
              </span>
              <Rich as="span" html={tile.html} className="min-w-0 flex-1" />
              {!solved && (
                <span className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    onClick={() => move(i, i - 1)}
                    disabled={i === 0}
                    aria-label={`Move step ${i + 1} up`}
                    className="grid size-9 place-items-center rounded-md transition-colors hover:bg-[var(--ac-surface-2)] disabled:opacity-30"
                    style={{ color: "var(--ac-ink-2)" }}
                  >
                    <ArrowUp aria-hidden className="size-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(i, i + 1)}
                    disabled={i === tiles.length - 1}
                    aria-label={`Move step ${i + 1} down`}
                    className="grid size-9 place-items-center rounded-md transition-colors hover:bg-[var(--ac-surface-2)] disabled:opacity-30"
                    style={{ color: "var(--ac-ink-2)" }}
                  >
                    <ArrowDown aria-hidden className="size-4" />
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
        <div className="mt-4 flex flex-wrap items-center gap-3" aria-live="polite">
          {!solved && (
            <button type="button" onClick={check} disabled={busy} {...studentButton("primary")}>
              {busy && <Loader2 aria-hidden className="size-4 animate-spin" />}
              Check my order
            </button>
          )}
          {state && !state.solved && (
            <span className="text-sm font-semibold" style={{ color: "var(--ac-warn)" }}>
              {state.inPlace} of {state.total} steps are in the right place.
            </span>
          )}
          {solved && (
            <span className="text-sm font-semibold" style={{ color: "var(--ac-ok)" }}>
              That is the order. {already ? "" : labels.dp ? "2 marks towards AO3." : "2 marks towards Criterion C."}
            </span>
          )}
          {error && (
            <span role="alert" className="text-sm font-semibold" style={{ color: "var(--ac-danger)" }}>
              {error}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
