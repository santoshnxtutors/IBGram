"use client";

import { Check, RotateCcw, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { QuestionCard } from "@/components/resources/QuestionCard";
import type { QuestionDraft } from "@/lib/resources/draft";
import type { ViewQuestion, ViewResult } from "@/lib/resources/questions";
import { MIN_NOTE, MOVES, QUESTION_STATUSES, STATUS_LABEL, type Move, type QuestionStatus } from "@/lib/resources/review";

import { Message, StatusPill, button, input, primary, secondary } from "../../ui";
import { moveQuestionAction, previewQuestionAction, reorderQuestionAction, resolveReportAction, restoreVersionAction, saveQuestionAction, testAnswersAction } from "../actions";

export type HistoryEntry = { id: string; verb: string; who: string; at: string; changed: string[]; reason: string | null; restorable: boolean };
export type OpenReport = { id: string; part: string | null; message: string; at: string; who: string };

type Base = { id: string; code: string; mode: string };
type Note = { tone: "ok" | "error"; text: string } | null;

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const label = "grid gap-1 text-xs font-semibold text-[var(--ac-ink-3)]";
const area = `${input} h-auto py-2 leading-6`;

function Panel({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="rounded-[var(--ac-radius)] border p-4 sm:p-5" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold" style={{ color: "var(--ac-ink)" }}>
          {title}
        </h2>
        {aside}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function QuestionEditor({
  base,
  initial,
  initialView,
  initialErrors,
  status,
  moves,
  canEdit,
  reports,
  history,
  liveHref,
}: {
  base: Base;
  initial: QuestionDraft;
  initialView: ViewQuestion | null;
  initialErrors: string[];
  status: QuestionStatus;
  moves: Move[];
  canEdit: boolean;
  reports: OpenReport[];
  history: HistoryEntry[];
  liveHref: string;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(initial);
  const [view, setView] = useState(initialView);
  const [errors, setErrors] = useState(initialErrors);
  const [parseError, setParseError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [ticks, setTicks] = useState<Record<string, number[]>>({});
  const [result, setResult] = useState<ViewResult | null>(null);
  const [testing, startTest] = useTransition();
  const [saving, startSave] = useTransition();
  const [saveNote, setSaveNote] = useState<Note>(null);
  const first = useRef(true);

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  // The preview follows the fields, half a second after typing stops.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const timer = setTimeout(async () => {
      const preview = await previewQuestionAction(base, draft);
      if (preview.ok) {
        setView(preview.view);
        setErrors(preview.errors);
        setParseError(null);
      } else setParseError(preview.error);
    }, 450);
    return () => clearTimeout(timer);
  }, [base, draft]);

  function set<K extends keyof QuestionDraft>(key: K, value: QuestionDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setResult(null);
    setSaveNote(null);
  }

  function test() {
    startTest(async () => {
      const tested = await testAnswersAction(base, draft, answers, ticks);
      if (tested.ok) setResult(tested.result);
      else setParseError(tested.error);
    });
  }

  function save() {
    setSaveNote(null);
    startSave(async () => {
      const saved = await saveQuestionAction(base.id, draft);
      if (!saved.ok) return setSaveNote({ tone: "error", text: saved.error });
      setSaveNote({
        tone: "ok",
        text: saved.status !== status ? `Saved. Edited after review, so it is back to ${STATUS_LABEL[saved.status as QuestionStatus]}.` : saved.status === "published" ? "Saved. Students see the correction now." : "Saved.",
      });
      router.refresh();
    });
  }

  const fields = (
    <fieldset disabled={!canEdit} className="grid gap-3 disabled:opacity-70">
      <label className={label}>
        Question (LaTeX between $ … $)
        <textarea value={draft.stem} onChange={(e) => set("stem", e.target.value)} rows={4} className={area} />
      </label>
      <label className={label}>
        Parts (JSON: label, text, marks, kind, answer / options + correct / expr, scheme, solution, hint)
        <textarea value={draft.parts} onChange={(e) => set("parts", e.target.value)} rows={14} spellCheck={false} className={`${area} font-mono text-[0.8rem] leading-5`} />
      </label>
      {(base.mode === "puzzle" || draft.steps) && (
        <label className={label}>
          Steps, in order (JSON list of strings; the puzzle shuffles them)
          <textarea value={draft.steps} onChange={(e) => set("steps", e.target.value)} rows={5} spellCheck={false} className={`${area} font-mono text-[0.8rem] leading-5`} />
        </label>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <label className={label}>
          Section
          <input value={draft.section} onChange={(e) => set("section", e.target.value)} className={input} />
        </label>
        <label className={label}>
          Rung (ladder, 1–5)
          <input value={draft.rung} onChange={(e) => set("rung", e.target.value)} inputMode="numeric" className={input} />
        </label>
        <label className={label}>
          Angle (mastery)
          <input value={draft.angle} onChange={(e) => set("angle", e.target.value)} className={input} />
        </label>
        <label className={label}>
          Skill
          <input value={draft.skill} onChange={(e) => set("skill", e.target.value)} className={input} />
        </label>
        <label className={label}>
          Criteria (A, B, …)
          <input value={draft.criteria} onChange={(e) => set("criteria", e.target.value)} className={input} />
        </label>
        <label className={label}>
          Difficulty (1–5)
          <input value={draft.difficulty} onChange={(e) => set("difficulty", e.target.value)} inputMode="numeric" className={input} />
        </label>
        <label className={label}>
          Position
          <input value={draft.position} onChange={(e) => set("position", e.target.value)} inputMode="numeric" className={input} />
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-sm font-semibold" style={{ color: "var(--ac-ink-2)" }}>
          <input type="checkbox" checked={draft.calculator} onChange={(e) => set("calculator", e.target.checked)} />
          Calculator allowed
        </label>
      </div>
    </fieldset>
  );

  return (
    <div className="grid gap-4">
      <Stepper status={status} moves={moves} id={base.id} errors={errors} dirty={dirty} />

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel
          title="Edit"
          aside={
            <div className="flex items-center gap-2">
              <Reorder id={base.id} />
              <button type="button" onClick={save} disabled={!canEdit || !dirty || saving} className={button} style={primary}>
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          }
        >
          {!canEdit && (
            <p className="mb-3 rounded-[var(--ac-radius-sm)] px-3 py-2 text-sm" style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}>
              Editing a {STATUS_LABEL[status].toLowerCase()} question needs publish rights. Ask a reviewer, or send it back to draft.
            </p>
          )}
          {fields}
          {saveNote && <Message tone={saveNote.tone}>{saveNote.text}</Message>}
        </Panel>

        <div className="grid gap-4 xl:sticky xl:top-20">
          <Panel
            title="What a student sees"
            aside={
              status === "published" ? (
                <Link href={liveHref} className="text-sm font-semibold underline-offset-2 hover:underline" style={{ color: "var(--ac-navy-700)" }}>
                  Open the live resource
                </Link>
              ) : null
            }
          >
            <Check2 errors={errors} parseError={parseError} />
            <div className="student-ui mt-3 rounded-[var(--ac-radius-sm)] p-3" style={{ background: "var(--ac-canvas)" }}>
              {view ? (
                <QuestionCard
                  q={view}
                  showCode
                  number={1}
                  answers={answers}
                  onAnswer={(part, value) => {
                    setAnswers((current) => ({ ...current, [part]: value }));
                    setResult(null);
                  }}
                  ticks={ticks}
                  onTick={(part, index, on) => {
                    setTicks((current) => {
                      const set = new Set(current[part] ?? []);
                      if (on) set.add(index);
                      else set.delete(index);
                      return { ...current, [part]: [...set] };
                    });
                    setResult(null);
                  }}
                  result={result}
                  onCheck={test}
                  checking={testing}
                  hints
                />
              ) : (
                <p className="p-4 text-sm" style={{ color: "var(--ac-ink-2)" }}>
                  The preview appears once the parts are valid JSON.
                </p>
              )}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" onClick={test} disabled={!view || testing} className={button} style={secondary}>
                {testing ? "Marking…" : "Test these answers"}
              </button>
              {result && (
                <span className="text-sm font-semibold tabular-nums" style={{ color: result.got === result.max ? "var(--ac-ok)" : "var(--ac-ink-2)" }}>
                  The marker gives {result.got} / {result.max}
                </span>
              )}
              {(Object.keys(answers).length > 0 || result) && (
                <button
                  type="button"
                  onClick={() => {
                    setAnswers({});
                    setTicks({});
                    setResult(null);
                  }}
                  className="text-sm font-semibold underline-offset-2 hover:underline"
                  style={{ color: "var(--ac-ink-3)" }}
                >
                  Clear answers
                </button>
              )}
            </div>
          </Panel>

          {reports.length > 0 && <Reports reports={reports} />}
        </div>
      </div>

      <History entries={history} canEdit={canEdit} />
    </div>
  );
}

function Check2({ errors, parseError }: { errors: string[]; parseError: string | null }) {
  if (parseError) {
    return (
      <p role="alert" className="flex items-start gap-2 rounded-[var(--ac-radius-sm)] px-3 py-2 text-sm font-medium" style={{ background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}>
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        {parseError}
      </p>
    );
  }
  if (errors.length === 0) {
    return (
      <p role="status" className="flex items-center gap-2 rounded-[var(--ac-radius-sm)] px-3 py-2 text-sm font-semibold" style={{ background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}>
        <Check className="size-4" aria-hidden />
        Computer check passed
      </p>
    );
  }
  return (
    <details className="rounded-[var(--ac-radius-sm)] px-3 py-2 text-sm" style={{ background: "var(--ac-warn-50)", color: "var(--ac-warn)" }} open={errors.length <= 3}>
      <summary className="cursor-pointer font-semibold">
        {errors.length} problem{errors.length === 1 ? "" : "s"} for the computer check
      </summary>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-5" style={{ color: "var(--ac-ink)" }}>
        {errors.map((error) => (
          <li key={error}>{error}</li>
        ))}
      </ul>
    </details>
  );
}

function Stepper({ status, moves, id, errors, dirty }: { status: QuestionStatus; moves: Move[]; id: string; errors: string[]; dirty: boolean }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState<Move | null>(null);
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<Note>(null);
  const at = QUESTION_STATUSES.indexOf(status);

  function run(move: Move) {
    if (MOVES[move].reason && asking !== move) return setAsking(move);
    setMessage(null);
    start(async () => {
      const moved = await moveQuestionAction({ id, move, note });
      if (!moved.ok) return setMessage({ tone: "error", text: moved.error });
      setMessage({ tone: "ok", text: moved.done });
      setAsking(null);
      setNote("");
      router.refresh();
    });
  }

  return (
    <section className="rounded-[var(--ac-radius)] border p-4" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ol className="flex flex-wrap items-center gap-1.5" aria-label="Review stage">
          {QUESTION_STATUSES.map((s, i) => (
            <li key={s} className="flex items-center gap-1.5">
              {i > 0 && <span aria-hidden className="h-px w-5" style={{ background: i <= at ? "var(--ac-navy-500)" : "var(--ac-line-strong)" }} />}
              {i === at ? (
                <span aria-current="step">
                  <StatusPill status={s} />
                </span>
              ) : (
                <span className="text-xs font-semibold" style={{ color: i < at ? "var(--ac-ink-2)" : "var(--ac-ink-3)" }}>
                  {STATUS_LABEL[s]}
                </span>
              )}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center gap-2">
          {moves.length === 0 && (
            <span className="text-sm" style={{ color: "var(--ac-ink-3)" }}>
              Nothing for you to move here.
            </span>
          )}
          {moves.map((move) => {
            const blocked = dirty ? "Save first" : move === "check" && errors.length > 0 ? "Fix the computer check first" : null;
            return (
              <button
                key={move}
                type="button"
                onClick={() => run(move)}
                disabled={pending || !!blocked}
                title={blocked ?? undefined}
                className={button}
                style={MOVES[move].reason ? secondary : primary}
              >
                {MOVES[move].label}
              </button>
            );
          })}
        </div>
      </div>
      {asking && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            autoFocus
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={asking === "sendBack" ? "What needs fixing? The author reads this." : "Why is it coming down?"}
            aria-label="Reason"
            className={`${input} min-w-64 flex-1`}
          />
          <button type="button" onClick={() => run(asking)} disabled={pending || note.trim().length < MIN_NOTE} className={button} style={primary}>
            {MOVES[asking].label}
          </button>
          <button type="button" onClick={() => setAsking(null)} className={button} style={secondary}>
            Cancel
          </button>
        </div>
      )}
      {message && <Message tone={message.tone}>{message.text}</Message>}
    </section>
  );
}

function Reorder({ id }: { id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const go = (direction: "up" | "down") =>
    start(async () => {
      const moved = await reorderQuestionAction({ id, direction });
      if (moved.ok) router.refresh();
    });
  return (
    <span className="inline-flex overflow-hidden rounded-[var(--ac-radius-sm)] border" style={{ borderColor: "var(--ac-line-strong)" }}>
      <button type="button" onClick={() => go("up")} disabled={pending} className="h-9 px-2.5 text-sm font-semibold disabled:opacity-50" style={{ color: "var(--ac-ink-2)" }} aria-label="Move earlier">
        ↑
      </button>
      <button type="button" onClick={() => go("down")} disabled={pending} className="h-9 border-l px-2.5 text-sm font-semibold disabled:opacity-50" style={{ color: "var(--ac-ink-2)", borderColor: "var(--ac-line-strong)" }} aria-label="Move later">
        ↓
      </button>
    </span>
  );
}

function Reports({ reports }: { reports: OpenReport[] }) {
  return (
    <Panel title={`Reported mistakes (${reports.length})`}>
      <ul className="grid gap-3">
        {reports.map((report) => (
          <ReportItem key={report.id} report={report} />
        ))}
      </ul>
    </Panel>
  );
}

export function ReportItem({ report, extra }: { report: OpenReport; extra?: React.ReactNode }) {
  const router = useRouter();
  const [resolution, setResolution] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const close = (status: "fixed" | "dismissed") =>
    start(async () => {
      const done = await resolveReportAction({ id: report.id, status, resolution });
      if (!done.ok) return setError(done.error);
      router.refresh();
    });
  return (
    <li className="rounded-[var(--ac-radius-sm)] border p-3" style={{ borderColor: "var(--ac-line)" }}>
      <p className="text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
        {report.who} · {when.format(new Date(report.at))}
        {report.part ? ` · part (${report.part})` : ""}
      </p>
      {extra}
      <p className="mt-1 whitespace-pre-wrap text-sm" style={{ color: "var(--ac-ink)" }}>
        {report.message}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input value={resolution} onChange={(e) => setResolution(e.target.value)} placeholder="What you did, for the record" aria-label="Resolution" className={`${input} min-w-48 flex-1`} />
        <button type="button" onClick={() => close("fixed")} disabled={pending || resolution.trim().length < MIN_NOTE} className={button} style={primary}>
          Fixed
        </button>
        <button type="button" onClick={() => close("dismissed")} disabled={pending || resolution.trim().length < MIN_NOTE} className={button} style={secondary}>
          Dismiss
        </button>
      </div>
      {error && <Message tone="error">{error}</Message>}
    </li>
  );
}

function History({ entries, canEdit }: { entries: HistoryEntry[]; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<Note>(null);
  const restore = (entry: HistoryEntry) => {
    if (!window.confirm(`Put back ${entry.changed.join(", ")} as they were before this change?`)) return;
    start(async () => {
      const done = await restoreVersionAction(entry.id);
      if (!done.ok) return setMessage({ tone: "error", text: done.error });
      setMessage({ tone: "ok", text: "Restored. The restore is itself in the history, so it can be undone the same way." });
      router.refresh();
    });
  };
  return (
    <Panel title="History">
      {entries.length === 0 ? (
        <p className="text-sm" style={{ color: "var(--ac-ink-3)" }}>
          No changes recorded yet.
        </p>
      ) : (
        <ol className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm" style={{ borderColor: "var(--ac-line)" }}>
              <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                {entry.verb}
              </span>
              <span style={{ color: "var(--ac-ink-2)" }}>{entry.who}</span>
              <span className="tabular-nums" style={{ color: "var(--ac-ink-3)" }}>
                {when.format(new Date(entry.at))}
              </span>
              {entry.changed.length > 0 && (
                <span className="font-mono text-xs" style={{ color: "var(--ac-ink-3)" }}>
                  {entry.changed.join(", ")}
                </span>
              )}
              {entry.reason && (
                <span className="basis-full text-sm" style={{ color: "var(--ac-ink-2)" }}>
                  “{entry.reason}”
                </span>
              )}
              {entry.restorable && canEdit && (
                <button type="button" onClick={() => restore(entry)} disabled={pending} className="ml-auto inline-flex items-center gap-1.5 text-sm font-semibold underline-offset-2 hover:underline disabled:opacity-50" style={{ color: "var(--ac-navy-700)" }}>
                  <RotateCcw className="size-3.5" aria-hidden />
                  Restore what this changed
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {message && <Message tone={message.tone}>{message.text}</Message>}
    </Panel>
  );
}
