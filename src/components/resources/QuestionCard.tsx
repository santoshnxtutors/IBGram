"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Flag, Lightbulb, Loader2, Minus, X } from "lucide-react";

import type { ViewPartResult, ViewQuestion, ViewResult } from "@/lib/resources/questions";
import { hasReveal, isRevealed, REVEAL_COPY, type RevealStage } from "@/lib/resources/reveal";

import { formatChemInput } from "@/lib/resources/chem";
import { readAnswer, readWritten } from "@/lib/resources/written-maths";

import { MathKeys } from "./MathKeys";
import { afterPress } from "./press";
import { ReportMistake } from "./ReportMistake";
import { Rich } from "./Rich";
import { DrawnBelow, DrawnBox, GivenAnswer, useDrawn } from "./Written";
import "./glass.css";

/**
 * One question, laid out like a printed paper: the number in the gutter, the
 * marks in square brackets on the right, an answer box under each part. After
 * marking, each part shows the mark, the answer, the mark scheme (with the
 * lines this student may tick for themselves) and the worked solution.
 *
 * Under "try first, then see" (reveal.ts) a result carries a stage per part:
 * an untried part stays open, a wrong one says "Not yet" and stays open for
 * one more try, and the scheme and solution show only as far as the server
 * sent them. A result without stages shows everything, as always.
 *
 * Holds no state: the runner and the bank own answers, ticks and results.
 */

export type PartAnswers = Record<string, string>;
export type PartTicks = Record<string, number[]>;

const LETTERS = "ABCDEF";

/** Characters a reader sees in an option: tags and KaTeX's hidden MathML annotation left out. */
function visibleLength(html: string): number {
  return html
    .replace(/<annotation[\s\S]*?<\/annotation>/g, "")
    .replace(/<span class="katex-mathml">[\s\S]*?<\/math><\/span>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z#0-9]+;/gi, "x")
    .trim().length;
}

const field =
  "w-full rounded-[var(--ac-radius-sm)] border bg-[var(--ac-surface)] px-3.5 text-[15px] text-[var(--ac-ink)] outline-none transition-colors placeholder:text-[var(--ac-ink-3)] focus-visible:border-[var(--ac-navy-500)] focus-visible:ring-2 focus-visible:ring-[var(--ac-navy-500)]/25 disabled:opacity-80";

function PartInput({
  inputId,
  label,
  part,
  value,
  onChange,
  locked,
}: {
  inputId: string;
  label: string;
  part: ViewQuestion["parts"][number];
  value: string;
  onChange: (value: string) => void;
  locked: boolean;
}) {
  if (part.kind === "mcq" && part.optionsHtml) {
    // Very short options sit four in a row, a bracketed product two (four would break it over two lines); long ones keep a row each.
    const longest = Math.max(...part.optionsHtml.map((h) => visibleLength(h)));
    const cols = longest <= 8 ? "grid-cols-2 md:grid-cols-4" : longest <= 48 ? "sm:grid-cols-2" : "";
    return (
      <fieldset className={`grid gap-2 ${cols}`}>
        <legend className="sr-only">Options for {label}</legend>
        {part.optionsHtml.map((html, i) => (
          <label
            key={i}
            className="flex cursor-pointer items-start gap-3 rounded-[var(--ac-radius-sm)] border px-3.5 py-2.5 transition-colors has-checked:border-[var(--ac-navy-500)] has-checked:bg-[var(--ac-navy-50)] has-disabled:cursor-default"
            style={{ borderColor: "var(--ac-line-strong)" }}
          >
            <input
              type="radio"
              name={inputId}
              value={String(i)}
              checked={value === String(i)}
              onChange={() => onChange(String(i))}
              disabled={locked}
              className="mt-1 size-4 shrink-0 accent-[var(--ac-navy-500)]"
            />
            <span className="mt-0.5 font-mono text-xs font-bold" style={{ color: "var(--ac-ink-3)" }}>
              {LETTERS[i]}
            </span>
            <Rich as="span" html={html} className="min-w-0 flex-1" />
          </label>
        ))}
      </fieldset>
    );
  }
  return <TextPart inputId={inputId} label={label} part={part} value={value} onChange={onChange} locked={locked} />;
}

/**
 * A typed answer (a number, an expression, or working to self-mark), with the
 * maths keys under it while it is in use and a "Reads as" preview of what was
 * typed. Working (self-marked) is words and maths: its maths is drawn under it
 * instead. Once they leave the box, the box itself shows the maths.
 */
function TextPart({
  inputId,
  label,
  part,
  value,
  onChange,
  locked,
}: {
  inputId: string;
  label: string;
  part: ViewQuestion["parts"][number];
  value: string;
  onChange: (value: string) => void;
  locked: boolean;
}) {
  const ref = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const [inUse, setInUse] = useState(false);
  // The keys close only when a press is over: closing them moves the Check button from under it.
  const leaving = useRef<(() => void) | null>(null);
  useEffect(() => () => leaving.current?.(), []);
  const self = part.kind === "self";
  const read = useMemo(() => (part.kind === "self" ? readWritten(value) : readAnswer(value, part.kind)), [value, part.kind]);
  const lines = useDrawn(read);
  const drawn = lines && !inUse ? lines : null;
  const drawnLook = "w-full rounded-[var(--ac-radius-sm)] border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] px-3.5 text-base leading-7 text-[var(--ac-ink)]";
  return (
    <div
      className="relative"
      onFocus={() => {
        leaving.current?.();
        setInUse(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) leaving.current = afterPress(() => setInUse(false));
      }}
    >
      {drawn && self && <DrawnBox lines={drawn} field={ref} className={`${drawnLook} min-h-28 py-2`} />}
      {self ? (
        <textarea
          ref={(el) => {
            ref.current = el;
          }}
          id={inputId}
          aria-label={`Working for ${label}`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={locked}
          rows={4}
          maxLength={400}
          placeholder="Work it out here or on paper. After you check, tick the mark-scheme lines you earned."
          className={drawn ? "sr-only" : `${field} rs-ruled min-h-28 py-2 leading-7`}
          style={{ borderColor: "var(--ac-line-strong)" }}
        />
      ) : (
        <div className="flex min-w-0 items-center gap-2">
          {drawn && <DrawnBox lines={drawn} field={ref} className={`${drawnLook} flex min-h-11 min-w-0 flex-1 items-center py-1`} />}
          <input
            ref={(el) => {
              ref.current = el;
            }}
            id={inputId}
            type="text"
            aria-label={`Answer to ${label}`}
            value={value}
            onChange={(event) => {
              if (part.kind !== "chem") return onChange(event.target.value);
              // Chemistry formats as it is typed (H2O -> H₂O, -> -> →); keep the cursor where it was.
              const el = event.target;
              const raw = el.value;
              const caret = el.selectionStart ?? raw.length;
              const next = formatChemInput(raw);
              onChange(next);
              if (next !== raw) {
                const at = caret >= raw.length ? next.length : Math.max(0, Math.min(next.length, caret + next.length - raw.length));
                requestAnimationFrame(() => el.setSelectionRange(at, at));
              }
            }}
            disabled={locked}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={400}
            placeholder={part.kind === "expr" ? "e.g. (x - 2)(x + 3)" : part.kind === "chem" ? "e.g. 2H2 + O2 -> 2H2O, charges as Fe^3+" : "Your answer"}
            className={drawn ? "sr-only" : `${field} h-11 min-w-0 flex-1 ${part.kind === "expr" || part.kind === "chem" ? "font-mono" : "tabular-nums"}`}
            style={{ borderColor: "var(--ac-line-strong)" }}
          />
          {part.unit && (
            <span className="shrink-0 text-sm font-semibold" style={{ color: "var(--ac-ink-2)" }}>
              {part.unit}
            </span>
          )}
        </div>
      )}
      {self && inUse && lines && <DrawnBelow lines={lines} />}
      {!locked && <MathKeys field={ref} value={value} onChange={onChange} open={inUse} preview={!self && !drawn} chem={part.kind === "chem"} />}
    </div>
  );
}

const linkButton =
  "inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[13px] font-bold transition-colors hover:bg-[var(--ac-surface-2)] disabled:cursor-not-allowed disabled:opacity-55";

function PartOutcome({
  r,
  ticked,
  onTick,
  options,
  onShow,
  busy = false,
}: {
  r: ViewPartResult;
  ticked: number[];
  onTick?: (index: number, on: boolean) => void;
  /** A multiple-choice part's options: the answer is stored as the option's index, shown as its letter. */
  options?: string[];
  /** Reveal rule: open the whole part ("Show worked solution" / "Show full solution"). */
  onShow?: () => void;
  busy?: boolean;
}) {
  const stage: RevealStage | null = r.reveal?.stage ?? null;
  const choice = options && /^\d+$/.test(r.given.trim()) ? Number(r.given.trim()) : null;
  const full = r.got >= r.max;
  const tone = r.kind === "self" && r.got === 0 ? "plain" : full ? "ok" : r.got > 0 ? "warn" : "danger";
  const colours = {
    ok: { fg: "var(--ac-ok)", bg: "var(--ac-ok-50)", icon: Check, word: "Full marks" },
    warn: { fg: "var(--ac-warn)", bg: "var(--ac-warn-50)", icon: Minus, word: "Some marks" },
    danger: { fg: "var(--ac-danger)", bg: "var(--ac-danger-50)", icon: X, word: "No marks yet" },
    plain: { fg: "var(--ac-ink-2)", bg: "var(--ac-surface-2)", icon: Minus, word: "Mark it yourself" },
  }[tone];
  const Icon = colours.icon;
  const canTick = r.claimable.some(Boolean);

  return (
    <div className="rs-rise mt-3 overflow-hidden rounded-[var(--ac-radius-sm)] border" style={{ borderColor: "var(--ac-line)" }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5" style={{ background: colours.bg }}>
        <span className="inline-flex items-center gap-1.5 text-sm font-bold" style={{ color: colours.fg }}>
          <Icon aria-hidden className="size-4" />
          {colours.word}
        </span>
        <span className="ml-auto font-mono text-sm font-bold tabular-nums" style={{ color: "var(--ac-ink)" }}>
          {r.got}/{r.max}
        </span>
      </div>
      <div className="space-y-3 px-3.5 py-3 text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
        {r.kind !== "self" && (
          <p>
            <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
              You wrote:{" "}
            </span>
            {choice !== null && options?.[choice] !== undefined ? (
              <span className="inline-flex items-baseline gap-1.5">
                <span className="font-mono font-bold">{LETTERS[choice]}</span>
                <Rich as="span" html={options[choice]} />
              </span>
            ) : r.given.trim() ? (
              <GivenAnswer given={r.given} kind={r.kind} />
            ) : (
              <em>nothing</em>
            )}
          </p>
        )}
        {r.note && <p style={{ color: "var(--ac-warn)" }}>{r.note}</p>}
        {r.reveal?.route === "correct" && r.reveal.counted !== undefined && (
          <p style={{ color: "var(--ac-ink-2)" }}>
            Right on your second try · first try counted: {r.reveal.counted}/{r.max}
          </p>
        )}
        {r.expectedHtml && (
          <p className="flex flex-wrap items-baseline gap-x-1.5">
            <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
              Answer:
            </span>
            <Rich as="span" html={r.expectedHtml} />
          </p>
        )}
        {r.scheme.length > 0 && (
          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-[0.08em]" style={{ color: "var(--ac-ink-3)" }}>
              {stage === "method" ? "Mark scheme · the first step" : "Mark scheme"}
              {canTick ? " · tick the lines you earned" : ""}
            </p>
            <ul className="space-y-1.5">
              {r.scheme.map((item, i) => {
                // A line sent on its own keeps its place in the full scheme, so a tick names the right line.
                const at = item.index ?? i;
                const claim = r.claimable[at];
                const on = ticked.includes(at);
                return (
                  <li key={at} className="flex items-start gap-2.5">
                    {claim && onTick ? (
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(event) => onTick(at, event.target.checked)}
                        aria-label={`I earned ${item.code}: ${item.text}`}
                        className="mt-0.5 size-4 shrink-0 accent-[var(--ac-navy-500)]"
                      />
                    ) : (
                      <span aria-hidden className="mt-0.5 size-4 shrink-0" />
                    )}
                    <span className="w-9 shrink-0 font-mono text-[13px] font-bold" style={{ color: "var(--ac-navy-500)" }}>
                      {item.code}
                    </span>
                    <Rich as="span" html={item.html} className="min-w-0 flex-1" />
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {stage === "method" || stage === "scheme" ? (
          onShow && (
            <button type="button" onClick={onShow} disabled={busy} className={linkButton} style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-navy-500)" }}>
              {busy && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
              {stage === "method" ? REVEAL_COPY.full : REVEAL_COPY.worked}
            </button>
          )
        ) : r.reveal?.withheld ? (
          <Rich html={r.solutionHtml} className="mt-2" />
        ) : (
          <details open={!full || stage === "full"} className="group">
            <summary className="cursor-pointer select-none text-sm font-bold" style={{ color: "var(--ac-navy-500)" }}>
              Worked solution
            </summary>
            <Rich html={r.solutionHtml} className="rs-protect mt-2 border-l-2 pl-3.5" />
          </details>
        )}
      </div>
    </div>
  );
}

/** A part tried and not yet right, or held back in fair-use mode: what to do next, the hint, and nothing more. */
function NotYet({ r, hint, held }: { r: ViewPartResult; hint: string | null; held: boolean }) {
  return (
    <div className="rs-rise mt-3 rounded-[var(--ac-radius-sm)] border px-3.5 py-2.5 text-[14px]" style={{ borderColor: "var(--ac-line)", background: "var(--ac-warn-50)" }}>
      <p className="inline-flex items-center gap-1.5 font-bold" style={{ color: "var(--ac-warn)" }}>
        <Minus aria-hidden className="size-4" />
        {held ? "Not yet" : REVEAL_COPY.notYet}
      </p>
      {r.note && <p className="mt-1" style={{ color: "var(--ac-ink-2)" }}>{r.note}</p>}
      {held && <p className="mt-1" style={{ color: "var(--ac-ink-2)" }}>{REVEAL_COPY.fairUse}</p>}
      {hint && (
        <p className="mt-1.5 flex items-start gap-1.5" style={{ color: "var(--ac-ink-2)" }}>
          <Lightbulb aria-hidden className="mt-0.5 size-3.5 shrink-0" /> {hint}
        </p>
      )}
    </div>
  );
}

export function QuestionCard({
  q,
  number,
  answers,
  onAnswer,
  result,
  ticks,
  onTick,
  locked = false,
  flagged,
  onFlag,
  onCheck,
  checking = false,
  hints = false,
  aside,
  reportSlug,
  showCode = false,
  reveal = false,
  paper,
  onPaper,
  onStuck,
  onShowSolution,
  onGiveUp,
  revealing = null,
  note = null,
  foot,
}: {
  q: ViewQuestion;
  number: number | string;
  answers: PartAnswers;
  onAnswer: (label: string, value: string) => void;
  result?: ViewResult | null;
  ticks?: PartTicks;
  onTick?: (label: string, index: number, on: boolean) => void;
  locked?: boolean;
  flagged?: boolean;
  onFlag?: () => void;
  onCheck?: () => void;
  checking?: boolean;
  hints?: boolean;
  /** A line above the stem: the angle or rung this question belongs to. */
  aside?: React.ReactNode;
  /** The resource's slug: once marked, the student may report a mistake in the question. */
  reportSlug?: string;
  /** Show the question's internal code ("DAA-W15-M-05"): admin views only, never to students. */
  showCode?: boolean;
  /** "Try first, then see" is on for this learner (the server said so when it sent the questions). */
  reveal?: boolean;
  /** Self-marked parts the student did on paper. */
  paper?: Record<string, boolean>;
  onPaper?: (label: string, on: boolean) => void;
  /** "I'm stuck" on a part; leave out where it is not offered (a set before hand-in). */
  onStuck?: (label: string) => void;
  /** "Show worked solution" / "Show full solution" on an opened part. */
  onShowSolution?: (label: string) => void;
  /** Mastery: "I give up on this question". */
  onGiveUp?: () => void;
  /** The part label (or "give-up") whose reveal is on its way. */
  revealing?: string | null;
  /** Calm words from the server, such as the fair-use note. */
  note?: string | null;
  /** Under the question: the student's own remark (Remarks.tsx). */
  foot?: React.ReactNode;
}) {
  const solo = q.parts.length === 1;
  const staged = hasReveal(result);
  const stageOf = (label: string): RevealStage | null => result?.parts.find((p) => p.label === label)?.reveal?.stage ?? null;
  const shut = (label: string) => !isRevealed(stageOf(label) ?? "open");
  // What a Check would mark now: parts with an answer (or done on paper) that are not open yet.
  const ready = q.parts.filter((p) => (!staged || shut(p.label)) && ((answers[p.label] ?? "").trim() || (p.kind === "self" && paper?.[p.label]))).length;
  const answered = q.parts.filter((p) => (answers[p.label] ?? "").trim()).length;
  const canCheck = onCheck && (!result || (staged && q.parts.some((p) => shut(p.label))));
  const allOpen = staged && q.parts.every((p) => !shut(p.label));
  const smallButton = { borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" };

  return (
    <article
      id={`q-${q.id}`}
      className="st-card scroll-mt-32 overflow-hidden"
      aria-labelledby={`q-${q.id}-title`}
    >
      <header className="flex items-center gap-3 border-b px-4 py-2.5 sm:px-5" style={{ borderColor: "var(--ac-line)" }}>
        <h3 id={`q-${q.id}-title`} className="flex min-w-0 items-baseline gap-2.5">
          <span className="font-mono text-xl font-bold tabular-nums" style={{ color: "var(--ac-ink)" }}>
            {number}
          </span>
          <span className="sr-only">Question {number}</span>
          <span className="truncate font-mono text-[11px] font-semibold uppercase tracking-[0.1em]" style={{ color: "var(--ac-ink-3)" }}>
            {[showCode ? q.code : null, q.skill].filter(Boolean).join(" · ")}
          </span>
        </h3>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {result && (!staged || allOpen) && (
            <span className="font-mono text-sm font-bold tabular-nums" style={{ color: "var(--ac-ink)" }}>
              {result.got}/{result.max}
            </span>
          )}
          {(!result || (staged && !allOpen)) && (
            <span className="font-mono text-[13px] font-semibold tabular-nums" style={{ color: "var(--ac-ink-3)" }}>
              [{q.marks} {q.marks === 1 ? "mark" : "marks"}]
            </span>
          )}
          {onFlag && !result && (
            <button
              type="button"
              onClick={onFlag}
              aria-pressed={Boolean(flagged)}
              aria-label={flagged ? `Unflag question ${number}` : `Flag question ${number} to come back to`}
              className="grid size-9 place-items-center rounded-full transition-colors hover:bg-[var(--ac-surface-2)]"
              style={{ color: flagged ? "var(--ac-warn)" : "var(--ac-ink-3)" }}
            >
              <Flag aria-hidden className="size-4" fill={flagged ? "currentColor" : "none"} />
            </button>
          )}
        </span>
      </header>

      <div className="px-4 py-4 sm:px-5 sm:py-5">
        {aside}
        {/* data-hl: the words a student may highlight (suite/Highlighter.tsx). */}
        <div data-hl="stem">
          <Rich html={q.stemHtml} className="text-[15.5px]" />
        </div>
        <ol className="mt-4 space-y-5">
          {q.parts.map((part) => {
            const label = solo ? `question ${number}` : `question ${number} part (${part.label})`;
            const inputId = `a-${q.id}-${part.label}`;
            const outcome = result?.parts.find((p) => p.label === part.label);
            const stage = outcome?.reveal?.stage ?? null;
            const partOpen = !outcome || (stage !== null && !isRevealed(stage));
            const busy = revealing === part.label;
            return (
              <li key={part.label} className="min-w-0">
                <div className="flex items-start gap-3">
                  {!solo && (
                    <span className="mt-[3px] shrink-0 font-mono text-sm font-bold" style={{ color: "var(--ac-ink)" }}>
                      ({part.label})
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start gap-3">
                      <div data-hl={part.label} className="min-w-0 flex-1">
                        <Rich html={part.html} className="text-[15px]" />
                      </div>
                      {!solo && (
                        <span className="mt-[3px] shrink-0 font-mono text-[13px] font-semibold tabular-nums" style={{ color: "var(--ac-ink-3)" }}>
                          [{part.marks}]
                        </span>
                      )}
                    </div>
                    <div className="mt-2.5">
                      <PartInput
                        inputId={inputId}
                        label={label}
                        part={part}
                        value={answers[part.label] ?? ""}
                        onChange={(value) => onAnswer(part.label, value)}
                        locked={locked || (Boolean(result) && !(staged && partOpen))}
                      />
                    </div>
                    {outcome && (stage === "retry" || stage === "held") && <NotYet r={outcome} hint={part.hint} held={stage === "held"} />}
                    {(reveal || staged) && partOpen && !locked && (onStuck || (part.kind === "self" && onPaper)) && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {part.kind === "self" && onPaper && (
                          <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                            <input
                              type="checkbox"
                              checked={!!paper?.[part.label]}
                              onChange={(event) => onPaper(part.label, event.target.checked)}
                              className="size-4 accent-[var(--ac-navy-500)]"
                            />
                            {REVEAL_COPY.paper}
                          </label>
                        )}
                        {onStuck && (outcome ? outcome.reveal?.stuck : true) && (
                          <button type="button" onClick={() => onStuck(part.label)} disabled={busy} className={linkButton} style={smallButton}>
                            {busy && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
                            {REVEAL_COPY.stuck}
                          </button>
                        )}
                      </div>
                    )}
                    {hints && part.hint && (!result || (staged && stage === "open")) && (
                      <details className="mt-2">
                        <summary
                          className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[13px] font-bold"
                          style={{ color: "var(--ac-ink-2)" }}
                        >
                          <Lightbulb aria-hidden className="size-3.5" /> Hint
                        </summary>
                        <p className="mt-1 text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
                          {part.hint}
                        </p>
                      </details>
                    )}
                    {outcome && !partOpen && (
                      <PartOutcome
                        r={outcome}
                        ticked={ticks?.[part.label] ?? []}
                        onTick={onTick ? (index, on) => onTick(part.label, index, on) : undefined}
                        options={part.kind === "mcq" ? (part.optionsHtml ?? undefined) : undefined}
                        onShow={onShowSolution ? () => onShowSolution(part.label) : undefined}
                        busy={busy}
                      />
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>

        {note && (
          <p className="mt-4 rounded-[var(--ac-radius-sm)] px-3.5 py-2.5 text-[14px]" style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}>
            {note}
          </p>
        )}
        {canCheck && (
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onCheck}
              disabled={checking || (reveal || staged ? ready === 0 : answered === 0)}
              className="rs-glass-go inline-flex h-11 items-center gap-2 rounded-[var(--ac-radius-sm)] px-5 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-55"
            >
              {checking ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Check aria-hidden className="size-4" />}
              Check
            </button>
            <span className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
              {reveal || staged
                ? ready === 0
                  ? "Answer a part first."
                  : REVEAL_COPY.checkHint
                : answered === 0
                  ? "Answer at least one part first."
                  : "Checking shows the answer and the worked solution."}
            </span>
          </div>
        )}
        {onGiveUp && result?.giveUp && (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => {
                if (window.confirm("Open the full solution to every part you have not opened yet? Those parts score 0.")) onGiveUp();
              }}
              disabled={revealing === "give-up"}
              className={linkButton}
              style={smallButton}
            >
              {revealing === "give-up" && <Loader2 aria-hidden className="size-3.5 animate-spin" />}
              {REVEAL_COPY.giveUp}
            </button>
          </div>
        )}
        {reportSlug && result && <ReportMistake slug={reportSlug} questionId={q.id} parts={q.parts.map((p) => p.label)} />}
      </div>
      {foot}
    </article>
  );
}
