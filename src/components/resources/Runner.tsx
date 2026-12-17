"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Clock3, Flag, Loader2, Printer, RotateCcw, Timer } from "lucide-react";

import { checkQuestionAction, saveTicksAction, submitSetAction } from "@/app/(dashboard)/student/resources/actions";
import { studentButton } from "@/components/student";
import type { ViewQuestion, ViewResult } from "@/lib/resources/questions";
import type { Answers, Tally, Ticks } from "@/lib/resources/types";

import { Paper, PaperBand } from "./Paper";
import { QuestionCard } from "./QuestionCard";
import { Breakdown, ScoreHead } from "./Score";

/**
 * A mock paper or practice test, sat two ways.
 *
 * Timed: the whole paper on one page like the printed one, a clock that
 * submits when it runs out, flags and a question map. Practice: the same
 * paper with a Check under every question and hints. Either way the server
 * marks the sitting; afterwards the student ticks the method marks they
 * earned and the score updates from the server.
 *
 * Unfinished work is kept in this browser, so a dropped connection or a
 * closed tab does not cost a sitting.
 */

export type Sitting = { id: string; at: string; score: number; max: number; minutes: number | null };

type Mode = "timed" | "practice";
type Saved = { mode: Mode; answers: Answers; flags: string[]; startedAt: number };
type Review = { attemptId: string; score: number; max: number; byCriterion: Tally; results: ViewResult[] };

const keyFor = (slug: string) => `ibg_res_${slug}`;

export function clock(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function duration(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h} hour${h > 1 ? "s" : ""}` : "", m ? `${m} minutes` : ""].filter(Boolean).join(" ");
}

export function Runner({
  slug,
  title,
  edition,
  licensee,
  minutes,
  marks,
  calculator,
  sections,
  questions,
  history,
  startIn = "timed",
}: {
  slug: string;
  /** The paper's running head: "IB Maths AA SL · Paper 1". */
  title: string;
  /** Under it: "Mock paper · Student edition". */
  edition: string;
  licensee: string | null;
  minutes: number | null;
  marks: number;
  calculator: boolean | null;
  sections: { name: string; marks?: number; questions?: number; note?: string }[];
  questions: ViewQuestion[];
  history: Sitting[];
  startIn?: Mode;
}) {
  const [stage, setStage] = useState<"cover" | "sitting" | "review">("cover");
  const [mode, setMode] = useState<Mode>(startIn);
  const [answers, setAnswers] = useState<Answers>({});
  const [ticks, setTicks] = useState<Ticks>({});
  const [flags, setFlags] = useState<string[]>([]);
  const [checked, setChecked] = useState<Record<string, ViewResult>>({});
  const [checking, setChecking] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [resume, setResume] = useState<Saved | null>(null);
  const [past, setPast] = useState(history);
  const submittingRef = useRef(false);
  const topRef = useRef<HTMLDivElement>(null);

  const timed = mode === "timed" && Boolean(minutes);
  const deadline = timed && startedAt ? startedAt + (minutes ?? 0) * 60_000 : null;
  const left = deadline ? deadline - now : null;
  const timeUp = left !== null && left <= 0;

  // An unfinished sitting from earlier, offered on the cover, never forced.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(keyFor(slug));
      const saved = raw ? (JSON.parse(raw) as Saved) : null;
      if (saved && typeof saved.startedAt === "number" && Date.now() - saved.startedAt < 6 * 3_600_000) {
        // A promise continuation: the only shape the repo's set-state-in-effect rule accepts.
        Promise.resolve(saved).then(setResume);
      } else if (raw) window.localStorage.removeItem(keyFor(slug));
    } catch {
      /* storage blocked: nothing to resume */
    }
  }, [slug]);

  useEffect(() => {
    if (stage !== "sitting" || !startedAt) return;
    try {
      window.localStorage.setItem(keyFor(slug), JSON.stringify({ mode, answers, flags, startedAt } satisfies Saved));
    } catch {
      /* storage full or blocked: the sitting still works, it just cannot be resumed */
    }
  }, [stage, mode, answers, flags, startedAt, slug]);

  useEffect(() => {
    if (stage !== "sitting") return;
    Promise.resolve().then(() => setNow(Date.now()));
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [stage]);

  const answeredCount = useMemo(
    () => questions.filter((q) => q.parts.some((p) => (answers[q.id]?.[p.label] ?? "").trim())).length,
    [questions, answers],
  );

  function begin(next: Mode, from?: Saved) {
    setMode(from?.mode ?? next);
    setAnswers(from?.answers ?? {});
    setFlags(from?.flags ?? []);
    setTicks({});
    setChecked({});
    setReview(null);
    setError(null);
    setConfirming(false);
    setSaving("idle");
    setStartedAt(from?.startedAt ?? Date.now());
    setResume(null);
    setStage("sitting");
    topRef.current?.scrollIntoView({ block: "start" });
  }

  function discard() {
    try {
      window.localStorage.removeItem(keyFor(slug));
    } catch {
      /* nothing to remove */
    }
    setResume(null);
  }

  const answer = (qid: string) => (label: string, value: string) =>
    setAnswers((all) => ({ ...all, [qid]: { ...all[qid], [label]: value } }));

  async function submit() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    const result = await submitSetAction({ slug, kind: "paper", answers, ticks, startedAt: startedAt ?? undefined }).catch(() => null);
    submittingRef.current = false;
    setSubmitting(false);
    if (!result || !result.ok) {
      setError(result?.error ?? "We could not reach our server. Your answers are safe on this screen; try again.");
      return;
    }
    discard();
    setReview({
      attemptId: result.attemptId,
      score: result.score,
      max: result.max,
      byCriterion: result.byCriterion,
      results: result.results,
    });
    setPast((list) => [
      {
        id: result.attemptId,
        at: new Date().toISOString(),
        score: result.score,
        max: result.max,
        minutes: startedAt ? Math.round((Date.now() - startedAt) / 60_000) : null,
      },
      ...list,
    ]);
    setConfirming(false);
    setStage("review");
    topRef.current?.scrollIntoView({ block: "start" });
  }

  // The clock ran out: hand the paper in, once.
  useEffect(() => {
    if (stage === "sitting" && timeUp && !submittingRef.current && !error) void submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, timeUp]);

  async function check(q: ViewQuestion, withTicks?: Record<string, number[]>) {
    setChecking(q.id);
    const result = await checkQuestionAction(slug, q.id, answers[q.id] ?? {}, withTicks ?? ticks[q.id]).catch(() => null);
    setChecking(null);
    if (result?.ok) setChecked((all) => ({ ...all, [q.id]: result.result }));
    else setError(result?.error ?? "We could not check that answer. Try again.");
  }

  // Review: every tick re-marks on the server, a moment after the last one.
  const tickTimer = useRef<number | null>(null);
  function tick(qid: string, label: string, index: number, on: boolean) {
    const mine = new Set(ticks[qid]?.[label] ?? []);
    if (on) mine.add(index);
    else mine.delete(index);
    const next: Ticks = { ...ticks, [qid]: { ...ticks[qid], [label]: [...mine] } };
    setTicks(next);

    if (stage === "sitting") {
      const q = questions.find((item) => item.id === qid);
      if (q) void check(q, next[qid]);
      return;
    }
    if (!review) return;
    setSaving("saving");
    if (tickTimer.current) window.clearTimeout(tickTimer.current);
    tickTimer.current = window.setTimeout(async () => {
      const result = await saveTicksAction(slug, review.attemptId, next).catch(() => null);
      if (result?.ok) {
        setReview((r) => (r ? { ...r, score: result.score, max: result.max, byCriterion: result.byCriterion, results: result.results } : r));
        setPast((list) => list.map((s) => (s.id === review.attemptId ? { ...s, score: result.score } : s)));
        setSaving("saved");
      } else setSaving("failed");
    }, 600);
  }

  const sectionOf = (q: ViewQuestion) => q.section ?? "";
  const grouped = useMemo(() => {
    const out: { name: string; items: { q: ViewQuestion; n: number }[] }[] = [];
    questions.forEach((q, i) => {
      const name = sectionOf(q);
      const last = out.at(-1);
      if (last && last.name === name) last.items.push({ q, n: i + 1 });
      else out.push({ name, items: [{ q, n: i + 1 }] });
    });
    return out;
  }, [questions]);

  /* ── Cover ─────────────────────────────────────────────────────── */

  if (stage === "cover") {
    return (
      <div ref={topRef} className="grid scroll-mt-24 gap-5 @3xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Paper title={title} subtitle={edition} licensee={licensee} className="min-w-0">
        <section aria-labelledby="cover-title">
          <div>
            <h2 id="cover-title" className="st-h2">
              Before you start
            </h2>
            <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2 font-mono text-[13px]" style={{ color: "var(--ac-ink-2)" }}>
              {minutes ? (
                <div className="flex gap-1.5">
                  <dt>Time</dt>
                  <dd className="font-bold" style={{ color: "var(--ac-ink)" }}>
                    {duration(minutes)}
                  </dd>
                </div>
              ) : null}
              <div className="flex gap-1.5">
                <dt>Marks</dt>
                <dd className="font-bold" style={{ color: "var(--ac-ink)" }}>
                  {marks}
                </dd>
              </div>
              <div className="flex gap-1.5">
                <dt>Questions</dt>
                <dd className="font-bold" style={{ color: "var(--ac-ink)" }}>
                  {questions.length}
                </dd>
              </div>
              {calculator !== null && (
                <div className="flex gap-1.5">
                  <dt>Calculator</dt>
                  <dd className="font-bold" style={{ color: "var(--ac-ink)" }}>
                    {calculator ? "Allowed" : "Not allowed"}
                  </dd>
                </div>
              )}
            </dl>
          </div>
          <div className="mt-5">
            <ol className="list-decimal space-y-2 pl-5 text-[15px]" style={{ color: "var(--ac-ink-2)" }}>
              <li>Answer every question in the box under it. Marks for each part are in square brackets.</li>
              <li>Give exact answers unless a question asks otherwise; decimals to 3 significant figures.</li>
              <li>
                Type maths as plain text: <code className="font-mono">2x^2 - 3x</code>,{" "}
                <code className="font-mono">sqrt(5)</code>, <code className="font-mono">pi</code>,{" "}
                <code className="font-mono">(x - 2)(x + 3)</code>. For two answers, separate them with a comma.
              </li>
              <li>
                Final answers are marked the moment you finish. Then you see the mark scheme and tick any method marks
                you earned on paper.
              </li>
            </ol>

            {sections.length > 0 && (
              <div className="mt-5 overflow-x-auto">
                <table className="w-full min-w-[22rem] text-left text-[14px]">
                  <thead>
                    <tr className="font-mono text-[11px] uppercase tracking-[0.08em]" style={{ color: "var(--ac-ink-3)" }}>
                      <th className="py-2 pr-3 font-semibold">Section</th>
                      <th className="py-2 pr-3 font-semibold">Questions</th>
                      <th className="py-2 pr-3 font-semibold">Marks</th>
                      <th className="py-2 font-semibold">Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sections.map((s) => (
                      <tr key={s.name} className="border-t" style={{ borderColor: "var(--ac-line)" }}>
                        <td className="py-2 pr-3 font-semibold" style={{ color: "var(--ac-ink)" }}>
                          {s.name}
                        </td>
                        <td className="py-2 pr-3 tabular-nums">{s.questions ?? "—"}</td>
                        <td className="py-2 pr-3 tabular-nums">{s.marks ?? "—"}</td>
                        <td className="py-2" style={{ color: "var(--ac-ink-2)" }}>
                          {s.note ?? ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {resume && (
              <div
                className="mt-5 flex flex-wrap items-center gap-3 rounded-[var(--ac-radius-sm)] px-4 py-3"
                style={{ background: "var(--ac-warn-50)", color: "var(--ac-warn)" }}
              >
                <span className="min-w-0 flex-1 text-sm font-semibold">
                  You have an unfinished {resume.mode === "timed" ? "timed sitting" : "practice sitting"} on this device.
                </span>
                <button type="button" onClick={() => begin(resume.mode, resume)} {...studentButton("primary")}>
                  Resume
                </button>
                <button type="button" onClick={discard} {...studentButton("quiet")}>
                  Discard it
                </button>
              </div>
            )}

            <div className="mt-6 flex flex-wrap gap-3">
              {minutes ? (
                <button type="button" onClick={() => begin("timed")} {...studentButton("go")}>
                  <Timer aria-hidden className="size-4" />
                  Start timed ({minutes} min)
                </button>
              ) : null}
              <button type="button" onClick={() => begin("practice")} {...studentButton(minutes ? "ghost" : "primary")}>
                Practise with instant checks
              </button>
            </div>
          </div>
        </section>
        </Paper>

        <aside className="st-card min-w-0 self-start p-5" aria-labelledby="past-title">
          <h2 id="past-title" className="font-bold" style={{ color: "var(--ac-ink)" }}>
            Your sittings
          </h2>
          {past.length === 0 ? (
            <p className="mt-2 text-sm" style={{ color: "var(--ac-ink-2)" }}>
              None yet. Your best score and every sitting will show here.
            </p>
          ) : (
            <ol className="mt-3 space-y-2.5">
              {past.slice(0, 8).map((s) => (
                <li key={s.id} className="flex items-center gap-3 text-sm">
                  <time dateTime={s.at} suppressHydrationWarning className="min-w-0 flex-1" style={{ color: "var(--ac-ink-2)" }}>
                    {new Date(s.at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
                  </time>
                  {s.minutes !== null && (
                    <span className="font-mono text-xs" style={{ color: "var(--ac-ink-3)" }}>
                      {s.minutes} min
                    </span>
                  )}
                  <span className="font-mono font-bold tabular-nums" style={{ color: "var(--ac-ink)" }}>
                    {s.score}/{s.max}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </aside>
      </div>
    );
  }

  /* ── Review ────────────────────────────────────────────────────── */

  if (stage === "review" && review) {
    return (
      <div ref={topRef} className="flex scroll-mt-24 flex-col gap-5">
        <ScoreHead
          score={review.score}
          max={review.max}
          // `now` stops ticking when the sitting ends, so it is the finish time.
          minutes={startedAt && now ? Math.max(0, Math.round((now - startedAt) / 60_000)) : null}
          saving={saving}
        >
          <button type="button" onClick={() => setStage("cover")} {...studentButton("ghost")}>
            <RotateCcw aria-hidden className="size-4" />
            Sit it again
          </button>
          <Link href="/student/resources/" {...studentButton("quiet")}>
            My resources
          </Link>
        </ScoreHead>
        <Breakdown tally={review.byCriterion} />
        <div className="rs-noprint flex justify-end">
          <button type="button" onClick={() => window.print()} {...studentButton("quiet")}>
            <Printer aria-hidden className="size-4" />
            Print with solutions
          </button>
        </div>
        <Paper title={title} subtitle={`${edition} · Marked`} licensee={licensee}>
        {questions.map((q, i) => (
          <QuestionCard
            key={q.id}
            reportSlug={slug}
            q={q}
            number={i + 1}
            answers={answers[q.id] ?? {}}
            onAnswer={() => undefined}
            result={review.results.find((r) => r.id === q.id) ?? null}
            ticks={ticks[q.id]}
            onTick={(label, index, on) => tick(q.id, label, index, on)}
            locked
          />
        ))}
        </Paper>
      </div>
    );
  }

  /* ── Sitting ───────────────────────────────────────────────────── */

  const unanswered = questions.length - answeredCount;
  return (
    <div ref={topRef} className="flex scroll-mt-24 flex-col gap-5">
      <div
        className="st-card sticky top-2 z-20 flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:px-5"
        role="region"
        aria-label="Sitting controls"
      >
        <span
          className="inline-flex items-center gap-2 font-mono text-lg font-bold tabular-nums"
          style={{ color: left !== null && left < 5 * 60_000 ? "var(--ac-danger)" : "var(--ac-ink)" }}
          aria-live={left !== null && left < 60_000 ? "polite" : "off"}
        >
          {timed ? <Clock3 aria-hidden className="size-4" /> : <Timer aria-hidden className="size-4" />}
          <span className="sr-only">{timed ? "Time left" : "Time so far"}</span>
          {timed ? clock(left ?? 0) : clock(startedAt && now ? now - startedAt : 0)}
        </span>
        <nav aria-label="Questions" className="order-3 flex w-full min-w-0 flex-wrap gap-1.5 @2xl:order-none @2xl:w-auto @2xl:flex-1">
          {questions.map((q, i) => {
            const done = q.parts.some((p) => (answers[q.id]?.[p.label] ?? "").trim());
            const flagged = flags.includes(q.id);
            return (
              <a
                key={q.id}
                href={`#q-${q.id}`}
                aria-label={`Question ${i + 1}${done ? ", answered" : ""}${flagged ? ", flagged" : ""}`}
                className="relative grid size-8 place-items-center rounded-md border font-mono text-[13px] font-bold tabular-nums transition-colors"
                style={{
                  borderColor: flagged ? "var(--ac-warn)" : done ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                  background: done ? "var(--ac-navy-500)" : "var(--ac-surface)",
                  color: done ? "var(--ac-ink-on-fill)" : "var(--ac-ink-2)",
                }}
              >
                {i + 1}
                {flagged && (
                  <Flag aria-hidden className="absolute -right-1.5 -top-1.5 size-3" style={{ color: "var(--ac-warn)" }} fill="currentColor" />
                )}
              </a>
            );
          })}
        </nav>
        <span className="text-sm font-semibold tabular-nums" style={{ color: "var(--ac-ink-2)" }}>
          {answeredCount}/{questions.length} answered
        </span>
        <button
          type="button"
          onClick={() => window.print()}
          aria-label="Print this paper"
          title="Print this paper"
          className="grid size-10 place-items-center rounded-full transition-colors hover:bg-[var(--ac-surface-2)] max-sm:hidden"
          style={{ color: "var(--ac-ink-2)" }}
        >
          <Printer aria-hidden className="size-4" />
        </button>
        <button type="button" onClick={() => setConfirming(true)} disabled={submitting} {...studentButton("primary", "ml-auto")}>
          {mode === "timed" ? "Finish" : "Finish and save"}
        </button>
      </div>

      {(confirming || timeUp || error) && (
        <div
          className="st-card flex flex-wrap items-center gap-3 px-5 py-4"
          role={timeUp || error ? "alert" : "dialog"}
          aria-label="Submit this sitting"
        >
          <p className="min-w-0 flex-1 font-semibold" style={{ color: error ? "var(--ac-danger)" : "var(--ac-ink)" }}>
            {error ??
              (timeUp
                ? "Time is up. Handing your paper in…"
                : unanswered > 0
                  ? `${unanswered} ${unanswered === 1 ? "question has" : "questions have"} no answer${flags.length ? ` and ${flags.length} ${flags.length === 1 ? "is" : "are"} flagged` : ""}. Submit anyway?`
                  : "Every question has an answer. Submit for marking?")}
          </p>
          {(!timeUp || error) && (
            <>
              <button type="button" onClick={submit} disabled={submitting} {...studentButton("go")}>
                {submitting && <Loader2 aria-hidden className="size-4 animate-spin" />}
                {error ? "Try again" : "Submit for marking"}
              </button>
              {!timeUp && (
                <button type="button" onClick={() => (setConfirming(false), setError(null))} {...studentButton("ghost")}>
                  Keep working
                </button>
              )}
            </>
          )}
          {timeUp && submitting && <Loader2 aria-hidden className="size-5 animate-spin" style={{ color: "var(--ac-ink-2)" }} />}
        </div>
      )}

      <Paper title={title} subtitle={edition} licensee={licensee}>
      {grouped.map((group) => {
        const name = /^section/i.test(group.name) ? group.name : `Section ${group.name}`;
        const info = sections.find((s) => s.name.toLowerCase() === name.toLowerCase());
        const sectionMarks = group.items.reduce((sum, { q }) => sum + q.marks, 0);
        return (
        <section key={group.name || "paper"} aria-label={group.name ? name : undefined} className="flex flex-col">
          {group.name && grouped.length > 1 && (
            <div className="mb-2 mt-4 first:mt-0">
              <PaperBand eyebrow={`${sectionMarks} marks${info?.note ? ` · ${info.note}` : ""}`} title={name} />
            </div>
          )}
          {group.items.map(({ q, n }) => (
            <QuestionCard
              key={q.id}
              reportSlug={slug}
              q={q}
              number={n}
              answers={answers[q.id] ?? {}}
              onAnswer={answer(q.id)}
              locked={timeUp || submitting}
              flagged={flags.includes(q.id)}
              onFlag={() => setFlags((all) => (all.includes(q.id) ? all.filter((id) => id !== q.id) : [...all, q.id]))}
              {...(mode === "practice"
                ? {
                    result: checked[q.id] ?? null,
                    ticks: ticks[q.id],
                    onTick: (label: string, index: number, on: boolean) => tick(q.id, label, index, on),
                    onCheck: () => void check(q),
                    checking: checking === q.id,
                    hints: true,
                  }
                : {})}
            />
          ))}
        </section>
        );
      })}
      </Paper>

      <div className="rs-noprint flex justify-end">
        <button type="button" onClick={() => setConfirming(true)} disabled={submitting} {...studentButton("primary")}>
          {mode === "timed" ? "Finish" : "Finish and save"}
        </button>
      </div>
    </div>
  );
}
