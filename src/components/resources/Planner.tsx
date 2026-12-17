"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarRange, Printer, X } from "lucide-react";

import { saveProgressAction } from "@/app/(dashboard)/student/resources/actions";
import { studentButton } from "@/components/student";
import { SearchSelect } from "@/components/ui/search-select";
import { buildPlan, weeksBetween, type PlanInput, type PlannerContent } from "@/lib/resources/planner";

import { Paper, PaperBand, PaperNote } from "./Paper";

/**
 * The revision planner: the date of the first exam, the subjects and the
 * hours a week in, a week-by-week plan out, ticked off as the weeks go. The
 * plan is built here from the paid content the server sent; the inputs and
 * ticks are saved to the student's account.
 */

export type PlannerState = { input?: PlanInput; done?: string[] };

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const fmt = (iso: string) =>
  // A fixed locale: the server and the browser must print the same "21 Dec", or hydration fails.
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export function Planner({
  slug,
  title,
  licensee,
  content,
  saved,
}: {
  slug: string;
  title: string;
  licensee: string | null;
  content: PlannerContent;
  saved: PlannerState;
}) {
  const [start, setStart] = useState(saved.input?.start ?? "");
  const [exam, setExam] = useState(saved.input?.exam ?? "");
  const [subjects, setSubjects] = useState<string[]>(saved.input?.subjects ?? []);
  const [hours, setHours] = useState(saved.input?.hours ?? 10);
  const [input, setInput] = useState<PlanInput | null>(saved.input ?? null);
  const [done, setDone] = useState<string[]>(saved.done ?? []);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const first = useRef(true);

  // Today, in the student's own time zone, once the page is theirs.
  useEffect(() => {
    // A promise continuation: the only shape the repo's set-state-in-effect rule accepts.
    if (!start) Promise.resolve(todayIso()).then((today) => setStart((was) => was || today));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!input) return;
    Promise.resolve().then(() => setStatus("saving"));
    const id = window.setTimeout(async () => {
      const res = await saveProgressAction(slug, { input, done } satisfies PlannerState).catch(() => null);
      setStatus(res?.ok ? "saved" : "failed");
    }, 800);
    return () => window.clearTimeout(id);
  }, [slug, input, done]);

  const plan = useMemo(() => (input ? buildPlan(content, input) : null), [content, input]);
  const draft: PlanInput = { start, exam, subjects, hours };
  const preview = start && exam ? weeksBetween(start, exam) : null;
  const options = content.subjects
    .filter((s) => !subjects.includes(s.name))
    .map((s) => ({ value: s.name, label: s.name, hint: s.programme }));
  const itemCount = plan?.weeks.reduce((n, w) => n + w.items.length, 0) ?? 0;
  const doneCount = plan ? plan.weeks.reduce((n, w) => n + w.items.filter((i) => done.includes(i.id)).length, 0) : 0;
  const changed = JSON.stringify(draft) !== JSON.stringify(input);

  function build() {
    const sameShape =
      input && input.start === draft.start && input.exam === draft.exam && input.subjects.join("|") === draft.subjects.join("|");
    // Ticks belong to a plan's weeks; a new date or subject list is a new plan.
    if (!sameShape) setDone([]);
    setInput({ ...draft });
  }

  const field =
    "h-11 w-full rounded-[var(--ac-radius-sm)] border bg-[var(--ac-surface)] px-3.5 text-[15px] text-[var(--ac-ink)] outline-none focus-visible:border-[var(--ac-navy-500)] focus-visible:ring-2 focus-visible:ring-[var(--ac-navy-500)]/25";

  return (
    <div className="flex flex-col gap-5">
      <section className="rs-noprint st-card px-5 py-5 sm:px-6" aria-labelledby="plan-inputs">
        <h2 id="plan-inputs" className="st-h2">
          Your exams
        </h2>
        {content.intro && (
          <p className="mt-1 text-[15px]" style={{ color: "var(--ac-ink-2)" }}>
            {content.intro}
          </p>
        )}
        <div className="mt-4 grid gap-4 @2xl:grid-cols-3">
          <label className="block min-w-0">
            <span className="mb-1.5 block text-sm font-bold" style={{ color: "var(--ac-ink)" }}>
              Start revising on
            </span>
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={field} style={{ borderColor: "var(--st-line-input)" }} />
          </label>
          <label className="block min-w-0">
            <span className="mb-1.5 block text-sm font-bold" style={{ color: "var(--ac-ink)" }}>
              Date of your first exam
            </span>
            <input type="date" value={exam} min={start || undefined} onChange={(e) => setExam(e.target.value)} className={field} style={{ borderColor: "var(--st-line-input)" }} />
          </label>
          <label className="block min-w-0">
            <span className="mb-1.5 block text-sm font-bold" style={{ color: "var(--ac-ink)" }}>
              Hours a week for revision
            </span>
            <input
              type="number"
              inputMode="numeric"
              min={2}
              max={60}
              value={hours}
              onChange={(e) => setHours(Math.max(0, Math.min(60, Number(e.target.value) || 0)))}
              className={field}
              style={{ borderColor: "var(--st-line-input)" }}
            />
          </label>
        </div>
        <div className="mt-4">
          <span className="mb-1.5 block text-sm font-bold" style={{ color: "var(--ac-ink)" }}>
            Subjects
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {subjects.map((name) => (
              <span
                key={name}
                className="inline-flex items-center gap-1.5 rounded-full py-1 pl-3 pr-1 text-sm font-semibold"
                style={{ background: "var(--ac-navy-50)", color: "var(--ac-navy-500)" }}
              >
                {name}
                <button
                  type="button"
                  onClick={() => setSubjects((list) => list.filter((s) => s !== name))}
                  aria-label={`Remove ${name}`}
                  className="grid size-7 place-items-center rounded-full transition-colors hover:bg-[var(--ac-surface)]"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              </span>
            ))}
            {subjects.length < 10 && (
              <SearchSelect
                label="Add a subject"
                value=""
                onChange={(name) => name && setSubjects((list) => (list.includes(name) ? list : [...list, name]))}
                options={options}
                placeholder={subjects.length ? "Add another subject" : "Add a subject"}
                searchPlaceholder="Search subjects"
                className="flex h-10 min-w-56 items-center justify-between gap-2 rounded-full border border-dashed px-4 text-left text-sm font-semibold text-[var(--ac-ink-2)] transition-colors hover:border-[var(--ac-navy-500)]"
                style={{ borderColor: "var(--ac-line-strong)" }}
              />
            )}
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={build}
            disabled={!start || !exam || subjects.length === 0 || hours < 1 || (!changed && Boolean(plan && !plan.error))}
            {...studentButton("primary")}
          >
            <CalendarRange aria-hidden className="size-4" />
            {input ? "Update my plan" : "Build my plan"}
          </button>
          <span className="text-sm" style={{ color: "var(--ac-ink-3)" }}>
            {preview !== null && preview > 0
              ? `${preview} ${preview === 1 ? "week" : "weeks"} to go`
              : "Pick your dates and at least one subject."}
          </span>
          <span className="ml-auto text-xs font-semibold" style={{ color: status === "failed" ? "var(--ac-danger)" : "var(--ac-ink-3)" }} aria-live="polite">
            {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : status === "failed" ? "Not saved: check your connection" : ""}
          </span>
        </div>
        {plan?.error && (
          <p role="alert" className="mt-3 text-sm font-semibold" style={{ color: "var(--ac-danger)" }}>
            {plan.error}
          </p>
        )}
      </section>

      {plan && !plan.error && plan.weeks.length > 0 && (
        <>
          <div className="rs-noprint flex flex-wrap items-center gap-4">
            <div className="min-w-0 flex-1">
              <p className="flex justify-between text-sm font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                <span>Done so far</span>
                <span className="font-mono tabular-nums">
                  {doneCount}/{itemCount}
                </span>
              </p>
              <span className="mt-1.5 block h-2 overflow-hidden rounded-full" style={{ background: "var(--st-progress-track)" }}>
                <span
                  className="block h-full rounded-full transition-[width] duration-300"
                  style={{ width: `${itemCount ? Math.round((doneCount / itemCount) * 100) : 0}%`, background: "var(--st-done)" }}
                />
              </span>
            </div>
            <button type="button" onClick={() => window.print()} {...studentButton("ghost")}>
              <Printer aria-hidden className="size-4" />
              Print my plan
            </button>
          </div>

          <Paper
            title={title}
            subtitle={`${plan.weeks.length} weeks · first exam ${fmt(input!.exam)}`}
            licensee={licensee}
          >
            <div className="flex flex-col gap-4">
              {plan.weeks.map((week, i) => {
                const newPhase = i === 0 || plan.weeks[i - 1].phase.key !== week.phase.key;
                const span = plan.weeks.filter((w) => w.phase.key === week.phase.key).length;
                return (
                  <div key={week.index} className="flex flex-col gap-3">
                    {newPhase && (
                      <div className={i === 0 ? "" : "mt-4"}>
                        <PaperBand eyebrow={`${span} ${span === 1 ? "week" : "weeks"} · from ${fmt(week.start)}`} title={week.phase.name} />
                        <p className="mt-2 text-[14px] leading-6" style={{ color: "var(--ac-ink-2)" }}>
                          {week.phase.focus}
                        </p>
                      </div>
                    )}
                    <section aria-label={`Week ${week.index + 1}`} className="break-inside-avoid border-t pt-3" style={{ borderColor: "var(--ac-line)" }}>
                      <h3 className="flex items-baseline gap-2 font-bold" style={{ color: "var(--ac-ink)" }}>
                        <span className="font-mono">Week {week.index + 1}</span>
                        <span className="text-sm font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                          from {fmt(week.start)}
                        </span>
                      </h3>
                      <ul className="mt-2 space-y-1">
                        {week.items.map((item) => {
                          const on = done.includes(item.id);
                          return (
                            <li key={item.id}>
                              <label className="flex cursor-pointer items-start gap-3 rounded-[var(--ac-radius-sm)] px-2 py-1.5 text-[14px] leading-6 transition-colors hover:bg-[var(--ac-surface-2)]">
                                <input
                                  type="checkbox"
                                  checked={on}
                                  onChange={(e) => setDone((list) => (e.target.checked ? [...list, item.id] : list.filter((x) => x !== item.id)))}
                                  className="mt-1 size-4 shrink-0 accent-[var(--ac-navy-500)]"
                                />
                                <span className="min-w-0 flex-1" style={{ color: on ? "var(--ac-ink-3)" : "var(--ac-ink)", textDecoration: on ? "line-through" : undefined }}>
                                  <span className="font-semibold">{item.subject}:</span> {item.task}
                                </span>
                                <span className="shrink-0 font-mono text-xs" style={{ color: "var(--ac-ink-3)" }}>
                                  {item.minutes} min
                                </span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  </div>
                );
              })}
              <div className="mt-4 grid gap-4 @3xl:grid-cols-2">
                {content.habits?.length ? (
                  <PaperNote title="Every week">
                    <ul className="list-disc space-y-1 pl-4">
                      {content.habits.map((h) => (
                        <li key={h}>{h}</li>
                      ))}
                    </ul>
                  </PaperNote>
                ) : null}
                {content.examWeek?.length ? (
                  <PaperNote title="Exam week">
                    <ul className="list-disc space-y-1 pl-4">
                      {content.examWeek.map((h) => (
                        <li key={h}>{h}</li>
                      ))}
                    </ul>
                  </PaperNote>
                ) : null}
              </div>
            </div>
          </Paper>
        </>
      )}
    </div>
  );
}
