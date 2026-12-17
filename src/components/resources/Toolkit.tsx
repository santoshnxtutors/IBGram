"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, CircleAlert, Printer, X } from "lucide-react";

import { saveProgressAction } from "@/app/(dashboard)/student/resources/actions";

import { Paper, PaperBand, PaperNote } from "./Paper";

/**
 * The IB Maths IA toolkit: the five criteria in plain words, a mark estimate
 * the student builds from their own draft, a research-question checker, the
 * submission checklist, a timeline and topic ideas. Ticks, the estimate and
 * the draft question are saved to the student's account.
 *
 * It never writes an IA: it teaches the criteria and checks a plan.
 */

export type ToolkitContent = {
  intro?: string;
  criteria: {
    key: string;
    name: string;
    max: number;
    summary: string;
    levels: { marks: string; what: string }[];
    moveUp: string[];
    pitfalls: string[];
  }[];
  rq: { good: { rq: string; why: string }[]; weak: { rq: string; why: string; better: string }[] };
  checklist: { group: string; items: string[] }[];
  timeline: { when: string; task: string }[];
  ideas: { area: string; ideas: string[] }[];
};

export type ToolkitState = { done?: string[]; estimate?: Record<string, number>; rq?: string };

type Tab = "criteria" | "estimate" | "rq" | "checklist" | "plan";
const TABS: { key: Tab; label: string }[] = [
  { key: "criteria", label: "Criteria A–E" },
  { key: "estimate", label: "Estimate my mark" },
  { key: "rq", label: "Research question" },
  { key: "checklist", label: "Checklist" },
  { key: "plan", label: "Timeline and ideas" },
];

const METHOD =
  /\b(model|modell?ing|regression|correlation|calculus|derivative|differentiat\w*|integra\w*|optimi[sz]\w*|maxim\w*|minim\w*|probabilit\w*|distribution|binomial|normal|statistic\w*|chi|hypothesis|trigonometr\w*|geometr\w*|vector\w*|matri\w*|graph theory|network|sequence|series|exponential|logarithm\w*|logistic|differential equation|volume|area|rate of change)\b/i;

/** Plain checks a teacher would make on a first draft of the question. Heuristics, said as such. */
export function rqChecks(text: string) {
  const t = text.trim();
  const words = t.split(/\s+/).filter(Boolean).length;
  return [
    {
      ok: words >= 8 && words <= 35,
      label: "A focused length",
      tip: words < 8 ? "Too short to be specific: name the situation and what you will find out." : "Over 35 words hides the aim: cut it to one clear question.",
    },
    {
      ok: !/^(is|are|does|do|can|will|should|could)\b/i.test(t),
      label: "Not a yes-or-no question",
      tip: "Start with how, to what extent, or what, so the answer needs mathematics rather than a yes.",
    },
    {
      ok: METHOD.test(t),
      label: "Names the mathematics",
      tip: "Say which mathematics you will use: a model, regression, calculus, optimisation, a probability distribution, trigonometry.",
    },
    {
      ok: /\d|\b(data|measure\w*|rate|area|volume|distance|time|probabilit\w*|cost|price|population|speed|angle|length|height|temperature)\b/i.test(t),
      label: "Points at something you can measure or calculate",
      tip: "Name the quantity your mathematics will produce or test.",
    },
    {
      ok: !/\b(everything|in general|all about|history of|the meaning of)\b/i.test(t),
      label: "Narrow enough for 12–20 pages",
      tip: "Words like 'everything' or 'in general' make the scope too wide.",
    },
    { ok: /\?\s*$/.test(t), label: "Asked as a question", tip: "End it with a question mark: it keeps clear what you are answering." },
  ];
}

export function Toolkit({
  slug,
  title,
  licensee,
  content,
  saved,
}: {
  slug: string;
  title: string;
  licensee: string | null;
  content: ToolkitContent;
  saved: ToolkitState;
}) {
  const [tab, setTab] = useState<Tab>("criteria");
  const [done, setDone] = useState<string[]>(saved.done ?? []);
  const [estimate, setEstimate] = useState<Record<string, number>>(saved.estimate ?? {});
  const [rq, setRq] = useState(saved.rq ?? "");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const first = useRef(true);

  // Save a moment after the last change; the first render is what the server already has.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setStatus("saving");
    const id = window.setTimeout(async () => {
      const res = await saveProgressAction(slug, { done, estimate, rq } satisfies ToolkitState).catch(() => null);
      setStatus(res?.ok ? "saved" : "failed");
    }, 800);
    return () => window.clearTimeout(id);
  }, [slug, done, estimate, rq]);

  const items = useMemo(
    () => content.checklist.flatMap((g, gi) => g.items.map((text, ii) => ({ id: `${gi}-${ii}`, text }))),
    [content.checklist],
  );
  const total = content.criteria.reduce((s, c) => s + c.max, 0);
  const estimated = content.criteria.reduce((s, c) => s + (estimate[c.key] ?? 0), 0);
  const allRated = content.criteria.every((c) => estimate[c.key] !== undefined);
  const checks = rqChecks(rq);

  return (
    <div className="flex flex-col gap-5">
      <div className="rs-noprint flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label="Toolkit sections" className="st-scroll-x flex min-w-0 flex-1 gap-1 overflow-x-auto rounded-[var(--ac-radius-sm)] p-1" style={{ background: "var(--ac-surface-2)" }}>
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`tk-${t.key}`}
              aria-selected={tab === t.key}
              aria-controls="tk-panel"
              onClick={() => setTab(t.key)}
              className="min-h-11 shrink-0 whitespace-nowrap rounded-[calc(var(--ac-radius-sm)-4px)] px-3.5 text-sm font-bold transition-colors"
              style={
                tab === t.key
                  ? { background: "var(--ac-surface)", color: "var(--ac-ink)", boxShadow: "0 1px 2px rgba(15,35,80,0.1)" }
                  : { color: "var(--ac-ink-2)" }
              }
            >
              {t.label}
            </button>
          ))}
        </div>
        <span className="text-xs font-semibold" style={{ color: status === "failed" ? "var(--ac-danger)" : "var(--ac-ink-3)" }} aria-live="polite">
          {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : status === "failed" ? "Not saved: check your connection" : ""}
        </span>
        <button
          type="button"
          onClick={() => window.print()}
          aria-label="Print this section"
          className="grid size-10 place-items-center rounded-full transition-colors hover:bg-[var(--ac-surface-2)]"
          style={{ color: "var(--ac-ink-2)" }}
        >
          <Printer aria-hidden className="size-4" />
        </button>
      </div>

      <div role="tabpanel" id="tk-panel" aria-labelledby={`tk-${tab}`}>
        <Paper title={title} subtitle={TABS.find((t) => t.key === tab)?.label} licensee={licensee}>
          {tab === "criteria" && (
            <div className="flex flex-col gap-8">
              {content.intro && <p className="text-[15px] leading-7" style={{ color: "var(--ac-ink-2)" }}>{content.intro}</p>}
              {content.criteria.map((c) => (
                <section key={c.key} aria-labelledby={`crit-${c.key}`} className="flex flex-col gap-4">
                  <PaperBand id={`crit-${c.key}`} eyebrow={`Criterion ${c.key} · ${c.max} marks`} title={c.name} />
                  <p className="text-[15px] leading-7" style={{ color: "var(--ac-ink-2)" }}>
                    {c.summary}
                  </p>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[30rem] border-collapse text-left text-[14px]">
                      <thead>
                        <tr style={{ background: "var(--rs-navy)", color: "#fff" }}>
                          <th scope="col" className="w-20 px-3 py-2 font-semibold">Marks</th>
                          <th scope="col" className="px-3 py-2 font-semibold">What the work looks like</th>
                        </tr>
                      </thead>
                      <tbody>
                        {c.levels.map((level) => (
                          <tr key={level.marks} className="border-b" style={{ borderColor: "var(--ac-line)" }}>
                            <td className="px-3 py-2.5 align-top font-mono font-bold" style={{ color: "var(--ac-navy-500)" }}>
                              {level.marks}
                            </td>
                            <td className="px-3 py-2.5 leading-6" style={{ color: "var(--ac-ink-2)" }}>
                              {level.what}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="grid gap-4 @3xl:grid-cols-2">
                    <div>
                      <h3 className="text-sm font-bold" style={{ color: "var(--ac-ink)" }}>
                        To move up a level
                      </h3>
                      <ul className="mt-2 space-y-2 text-[14px] leading-6" style={{ color: "var(--ac-ink-2)" }}>
                        {c.moveUp.map((line) => (
                          <li key={line} className="flex gap-2">
                            <Check aria-hidden className="mt-1 size-4 shrink-0" style={{ color: "var(--ac-ok)" }} />
                            {line}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <PaperNote title="Where marks are lost">
                      <ul className="space-y-1.5">
                        {c.pitfalls.map((line) => (
                          <li key={line} className="flex gap-2">
                            <CircleAlert aria-hidden className="mt-1 size-3.5 shrink-0" />
                            {line}
                          </li>
                        ))}
                      </ul>
                    </PaperNote>
                  </div>
                </section>
              ))}
            </div>
          )}

          {tab === "estimate" && (
            <div className="flex flex-col gap-6">
              <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
                <p className="text-[15px] leading-7" style={{ color: "var(--ac-ink-2)" }}>
                  Read your draft, then pick the row that honestly fits it for each criterion. This is an estimate for
                  your own planning; your teacher marks the IA and the IB moderates it.
                </p>
                <p className="ml-auto font-mono text-3xl font-extrabold tabular-nums" style={{ color: "var(--ac-ink)" }} aria-live="polite">
                  {estimated}
                  <span className="text-lg" style={{ color: "var(--ac-ink-3)" }}>
                    /{total}
                  </span>
                </p>
              </div>
              {!allRated && (
                <p className="text-sm" style={{ color: "var(--ac-ink-3)" }}>
                  {content.criteria.filter((c) => estimate[c.key] === undefined).length} criteria still to rate.
                </p>
              )}
              {content.criteria.map((c) => (
                <fieldset key={c.key} className="flex flex-col gap-2">
                  <legend className="mb-2 flex items-baseline gap-2">
                    <span className="font-mono font-bold" style={{ color: "var(--ac-navy-500)" }}>
                      {c.key}
                    </span>
                    <span className="font-bold" style={{ color: "var(--ac-ink)" }}>
                      {c.name}
                    </span>
                    <span className="font-mono text-sm" style={{ color: "var(--ac-ink-3)" }}>
                      {estimate[c.key] ?? "–"}/{c.max}
                    </span>
                  </legend>
                  {c.levels.map((level) => {
                    const value = Number.parseInt(level.marks, 10);
                    return (
                      <label
                        key={level.marks}
                        className="flex cursor-pointer items-start gap-3 rounded-[var(--ac-radius-sm)] border px-3.5 py-2.5 text-[14px] leading-6 transition-colors has-checked:border-[var(--ac-navy-500)] has-checked:bg-[var(--ac-navy-50)]"
                        style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-2)" }}
                      >
                        <input
                          type="radio"
                          name={`est-${c.key}`}
                          checked={estimate[c.key] === value}
                          onChange={() => setEstimate((e) => ({ ...e, [c.key]: value }))}
                          className="mt-1 size-4 shrink-0 accent-[var(--ac-navy-500)]"
                        />
                        <span className="w-6 shrink-0 font-mono font-bold" style={{ color: "var(--ac-ink)" }}>
                          {level.marks}
                        </span>
                        <span className="min-w-0 flex-1">{level.what}</span>
                      </label>
                    );
                  })}
                </fieldset>
              ))}
            </div>
          )}

          {tab === "rq" && (
            <div className="flex flex-col gap-6">
              <div>
                <label htmlFor="rq-draft" className="font-bold" style={{ color: "var(--ac-ink)" }}>
                  Your research question
                </label>
                <textarea
                  id="rq-draft"
                  value={rq}
                  onChange={(event) => setRq(event.target.value.slice(0, 600))}
                  rows={3}
                  placeholder="e.g. How accurately does a logistic model predict the spread of …?"
                  className="mt-2 w-full rounded-[var(--ac-radius-sm)] border px-3.5 py-2.5 text-[15px] leading-7 outline-none focus-visible:border-[var(--ac-navy-500)] focus-visible:ring-2 focus-visible:ring-[var(--ac-navy-500)]/25"
                  style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)", background: "var(--ac-surface)" }}
                />
                {rq.trim() && (
                  <ul className="mt-3 grid gap-2 @2xl:grid-cols-2" aria-live="polite">
                    {checks.map((check) => (
                      <li
                        key={check.label}
                        className="flex gap-2.5 rounded-[var(--ac-radius-sm)] px-3 py-2.5 text-[14px]"
                        style={{ background: check.ok ? "var(--ac-ok-50)" : "var(--ac-warn-50)" }}
                      >
                        {check.ok ? (
                          <Check aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-ok)" }} />
                        ) : (
                          <X aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-warn)" }} />
                        )}
                        <span className="min-w-0">
                          <span className="block font-semibold" style={{ color: "var(--ac-ink)" }}>
                            {check.label}
                          </span>
                          {!check.ok && <span style={{ color: "var(--ac-ink-2)" }}>{check.tip}</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-xs" style={{ color: "var(--ac-ink-3)" }}>
                  Quick checks a teacher would make on a first draft. Passing them all does not make a question good; failing
                  one is worth a second look.
                </p>
              </div>
              <PaperBand eyebrow="Examples" title="Strong research questions, and why" />
              <ul className="flex flex-col gap-3">
                {content.rq.good.map((g) => (
                  <li key={g.rq} className="text-[14px] leading-6">
                    <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {g.rq}
                    </p>
                    <p style={{ color: "var(--ac-ink-2)" }}>{g.why}</p>
                  </li>
                ))}
              </ul>
              <PaperBand eyebrow="Fix these" title="Weak research questions, made better" />
              <ul className="flex flex-col gap-4">
                {content.rq.weak.map((w) => (
                  <li key={w.rq} className="grid gap-1 text-[14px] leading-6">
                    <p style={{ color: "var(--ac-ink)" }}>
                      <span className="mr-2 font-mono text-xs font-bold" style={{ color: "var(--ac-danger)" }}>
                        WEAK
                      </span>
                      {w.rq}
                    </p>
                    <p style={{ color: "var(--ac-ink-2)" }}>{w.why}</p>
                    <p style={{ color: "var(--ac-ink)" }}>
                      <span className="mr-2 font-mono text-xs font-bold" style={{ color: "var(--ac-ok)" }}>
                        BETTER
                      </span>
                      {w.better}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {tab === "checklist" && (
            <div className="flex flex-col gap-6">
              <div>
                <p className="flex items-baseline justify-between gap-3 text-sm font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                  <span>Before you hand it in</span>
                  <span className="font-mono tabular-nums">
                    {done.length}/{items.length} done
                  </span>
                </p>
                <span className="mt-2 block h-2 overflow-hidden rounded-full" style={{ background: "var(--ac-surface-2)" }}>
                  <span
                    className="block h-full rounded-full transition-[width] duration-300"
                    style={{ width: `${items.length ? Math.round((done.length / items.length) * 100) : 0}%`, background: "var(--st-progress, #17699e)" }}
                  />
                </span>
              </div>
              {content.checklist.map((group, gi) => (
                <fieldset key={group.group}>
                  <legend className="mb-2 font-bold" style={{ color: "var(--ac-ink)" }}>
                    {group.group}
                  </legend>
                  <ul className="space-y-1.5">
                    {group.items.map((text, ii) => {
                      const id = `${gi}-${ii}`;
                      const on = done.includes(id);
                      return (
                        <li key={id}>
                          <label className="flex cursor-pointer items-start gap-3 rounded-[var(--ac-radius-sm)] px-2 py-1.5 text-[14px] leading-6 transition-colors hover:bg-[var(--ac-surface-2)]">
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={(event) =>
                                setDone((list) => (event.target.checked ? [...list, id] : list.filter((x) => x !== id)))
                              }
                              className="mt-1 size-4 shrink-0 accent-[var(--ac-navy-500)]"
                            />
                            <span style={{ color: on ? "var(--ac-ink-3)" : "var(--ac-ink)", textDecoration: on ? "line-through" : undefined }}>
                              {text}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </fieldset>
              ))}
            </div>
          )}

          {tab === "plan" && (
            <div className="flex flex-col gap-6">
              <PaperBand eyebrow="From topic to submission" title="A timeline that works" />
              <ol className="relative ml-2 border-l-2 pl-5" style={{ borderColor: "var(--rs-orange)" }}>
                {content.timeline.map((row) => (
                  <li key={row.when} className="relative pb-4 last:pb-0">
                    <span aria-hidden className="absolute -left-[27px] top-1.5 size-3 rounded-full" style={{ background: "var(--rs-navy)" }} />
                    <p className="font-mono text-xs font-bold uppercase tracking-[0.08em]" style={{ color: "var(--rs-orange-ink)" }}>
                      {row.when}
                    </p>
                    <p className="text-[14px] leading-6" style={{ color: "var(--ac-ink)" }}>
                      {row.task}
                    </p>
                  </li>
                ))}
              </ol>
              <PaperBand eyebrow="Starting points" title="Exploration ideas by area" />
              <div className="grid gap-5 @3xl:grid-cols-2">
                {content.ideas.map((area) => (
                  <div key={area.area}>
                    <h3 className="font-bold" style={{ color: "var(--ac-ink)" }}>
                      {area.area}
                    </h3>
                    <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[14px] leading-6" style={{ color: "var(--ac-ink-2)" }}>
                      {area.ideas.map((idea) => (
                        <li key={idea}>{idea}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
              <PaperNote title="Academic honesty">
                Use these as starting points, not as your exploration. Your IA must be your own work: your question, your
                data, your mathematics and your reflection.
              </PaperNote>
            </div>
          )}
        </Paper>
      </div>
    </div>
  );
}
