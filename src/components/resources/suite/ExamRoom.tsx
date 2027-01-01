"use client";

import { useCallback, useContext, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Atom, Calculator, ChevronLeft, ChevronRight, Flag, LineChart, Loader2, NotebookPen, Send, Sigma, X } from "lucide-react";

import { saveTicksAction } from "@/app/(dashboard)/student/resources/actions";
import { checkSuiteQuestionAction, revealSuitePartAction, remarkAction, saveMockAction, startMockAction, submitMockAction } from "@/app/(dashboard)/student/resources/suite-actions";
import { groupByTask, isTaskPaper, taskOf, type ExamTask } from "@/lib/resources/exam-tasks";
import { dpExamIntro, labelsFor, paperOfMock, paperRules, paperSections, type CourseLabels, type DpCourse, type PaperRules } from "@/lib/resources/programme";
import { hasReveal } from "@/lib/resources/reveal";
import { GRADE_EVIDENCE_MARKS, estimatedMypGrade, levelFor } from "@/lib/resources/marking";
import { profileFor } from "@/lib/resources/subjects";
import type { ViewQuestion, ViewResult } from "@/lib/resources/questions";
import { cleanHighlights, type Highlight } from "@/lib/resources/highlights";
import { EMPTY, type RemarkItem } from "@/lib/resources/remarks";
import type { Answers, Tally } from "@/lib/resources/types";

import { QuestionCard, type PartTicks } from "../QuestionCard";
import { FloatingCalculator } from "../FloatingCalculator";
import { FormulaBooklet } from "../FormulaBooklet";
import { GraphTool } from "../GraphTool";
import { PeriodicTable } from "../PeriodicTable";
import { SubjectProvider } from "../SubjectContext";
import { DrawnBelow, useWritten } from "../Written";
import { Highlighter } from "./Highlighter";
import { LevelGuide } from "./LevelGuide";
import { ListContext } from "./list-context";
import { MyListProvider } from "./MyList";
import { RemarkBar } from "./Remarks";
import { Bar, button, CRITERION_COLOUR, CriterionChip, ErrorNote } from "./parts";

/**
 * The mock exam room, full screen and built like the MYP on-screen exam: one
 * clock (the server's), a navigator laid out by task, flags, the tools the
 * real exam gives (a scientific calculator, the formula booklet, rough
 * notes; no graphing calculator), a review screen, then results by task and
 * criterion. Answers autosave; a refresh resumes where the student was.
 *
 * A DP paper (programme "IB DP") follows the DP rules instead: Section A then
 * Section B (Papers 1 and 2), no calculator on AA Paper 1 and the graph tool
 * with the calculator on every other paper, results by assessment objective.
 */

type Live = { id: string; endsAt: number; questions: ViewQuestion[]; answers: Answers; flags: string[] };
/** One block of the question navigator: an MYP task or a DP section. */
type NavGroup = { key: string; title: string; about: string; tip: string; marks: number; items: { question: ViewQuestion; index: number }[] };

/** What each AA section holds, for the navigator and the question header. */
const SECTION_ABOUT = { A: "Short questions", B: "Long questions" } as const;

/** An AA paper's Section A (short questions) then Section B (long), from paperSections(); null for AI papers, Paper 3 and MYP. */
function sectionGroups(questions: ViewQuestion[], tags: ("A" | "B")[] | null): NavGroup[] | null {
  if (!tags) return null;
  const groups: NavGroup[] = [];
  questions.forEach((question, index) => {
    const tag = tags[index];
    let group = groups.find((g) => g.key === tag);
    if (!group) {
      const about = SECTION_ABOUT[tag];
      group = { key: tag, title: `Section ${tag}`, about, tip: `Section ${tag} · ${about.toLowerCase()}`, marks: 0, items: [] };
      groups.push(group);
    }
    group.marks += question.marks;
    group.items.push({ question, index });
  });
  return groups;
}
type Marked = { attemptId: string; score: number; max: number; byCriterion: Tally; results: ViewResult[] };

const UNMARKED: Highlight[] = [];

/** What was highlighted on this paper, kept on the device while it is sat. */
function readPen(key: string): Record<string, Highlight[]> {
  if (typeof window === "undefined") return {};
  try {
    const all: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    return Object.fromEntries(Object.entries(all && typeof all === "object" ? all : {}).map(([id, list]) => [id, cleanHighlights(list)]));
  } catch {
    return {};
  }
}

type RoomProps = {
  subject?: string | null;
  /** The pool's programme: "IB DP" sits the paper by DP rules. */
  programme?: string | null;
  /** DP maths: AA or AI, for the Paper 1 calculator rule. */
  course?: DpCourse | null;
  slug: string;
  mockKey: string;
  title: string;
  minutes: number;
  candidate: string;
  code: string;
  backHref: string;
  resume: { id: string; endsAt: string; questions: ViewQuestion[]; answers: Answers; flags: string[]; now: string } | null;
};

/** The remarks from earlier are held round the whole room; only the results show them. */
export function ExamRoom({ remarks, ...room }: RoomProps & { remarks?: RemarkItem[] }) {
  return (
    <MyListProvider slug={room.slug} remarks={remarks}>
      <Sitting {...room} />
    </MyListProvider>
  );
}

function Sitting({
  slug,
  mockKey,
  title,
  minutes,
  candidate,
  code,
  backHref,
  resume,
  subject = null,
  programme = null,
  course = null,
}: RoomProps) {
  const toLive = (data: NonNullable<typeof resume>): Live => ({
    id: data.id,
    endsAt: new Date(data.endsAt).getTime(),
    questions: data.questions,
    answers: data.answers ?? {},
    flags: data.flags ?? [],
  });
  const [live, setLive] = useState<Live | null>(() => (resume ? toLive(resume) : null));
  // Server time minus device time, measured when the paper arrives: the countdown uses the server's clock.
  const [offset, setOffset] = useState(() => (resume ? new Date(resume.now).getTime() - Date.now() : 0));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const profile = profileFor(subject);
  const labels = labelsFor(programme, { subject });
  // DP: the paper's rules (calculator, sections) from its key; an unmarked key is sat as Paper 1.
  const rules = labels.dp ? paperRules(course, paperOfMock(mockKey) ?? "P1") : null;

  const begin = (data: NonNullable<typeof resume>) => {
    setOffset(new Date(data.now).getTime() - Date.now());
    setLive(toLive(data));
  };

  if (!live) {
    return (
      <div className="grid min-h-screen place-items-center bg-[#eef3f9] px-4 py-10">
        <div className="w-full max-w-2xl rounded-2xl border border-[#e3eaf3] bg-white p-8 shadow-[0_20px_50px_-30px_rgba(11,21,48,.5)]">
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#5d6b85]">Exam room</p>
          <h1 className="mt-1 font-['Plus_Jakarta_Sans',sans-serif] text-3xl font-extrabold tracking-tight text-[#0b1530]">{title}</h1>
          <p className="mt-1 text-[#41506b]">
            Candidate {candidate} · {code}
          </p>
          {rules ? (
            <ul className="mt-6 flex list-disc flex-col gap-2 pl-5 text-[#0b1530]">
              {dpExamIntro(rules, minutes).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
          <ul className="mt-6 flex list-disc flex-col gap-2 pl-5 text-[#0b1530]">
            <li>You have {minutes} minutes. The clock starts when you press Begin and does not stop, even if you close the page.</li>
            {minutes >= 100 && (
              <li>
                Like the on-screen exam, the paper has three tasks: {([1, 2, 3] as ExamTask[]).map((t, i) => (
                  <span key={t}>
                    {i ? (i === 2 ? " and " : ", ") : ""}
                    <b>{profile.tasks[t].name.toLowerCase()}</b> ({profile.tasks[t].criteria.includes(" and ") ? "criteria" : "criterion"} {profile.tasks[t].criteria})
                  </span>
                ))}
                . {profile.examTip}
              </li>
            )}
            <li>
              Type every answer and all your working on screen. The keys under each box give fractions, powers and roots
              {profile.keysTab === "Chemistry" ? ", and chemical formulae and equations" : profile.science ? ", and units and science symbols" : ""}.
            </li>
            <li>The tools are the ones the exam gives you: an on-screen scientific calculator, {profile.science ? "the periodic table and " : "the formula booklet and "}a notepad for rough work (not marked). There is no graphing calculator and no handheld calculator.</li>
            <li>Give exact answers or answers correct to three significant figures unless a question says otherwise. Flag any question to come back to it.</li>
            <li>Your work saves itself every few seconds. When time runs out, what you have saved is marked.</li>
          </ul>
          )}
          {error && <ErrorNote error={error} slug={slug} className="mt-5" />}
          <div className="mt-7 flex flex-wrap gap-3">
            <button
              type="button"
              className={button.primary}
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await startMockAction(slug, mockKey);
                  if (!res.ok) return setError(res.error);
                  begin({ ...res.sitting, questions: res.questions, now: res.now });
                })
              }
            >
              {pending && <Loader2 aria-hidden className="size-4 animate-spin" />} Begin the exam
            </button>
            <Link href={backHref} className={button.quiet}>
              Not now
            </Link>
          </div>
        </div>
      </div>
    );
  }
  return (
    <SubjectProvider value={profile.subject}>
      <Room slug={slug} title={title} candidate={candidate} code={code} backHref={backHref} live={live} offset={offset} subject={profile.subject} labels={labels} rules={rules} course={course} />
    </SubjectProvider>
  );
}

function Room({
  slug,
  title,
  candidate,
  code,
  backHref,
  live,
  offset,
  subject,
  labels,
  rules,
  course,
}: {
  slug: string;
  title: string;
  candidate: string;
  code: string;
  backHref: string;
  live: Live;
  offset: number;
  subject: string;
  labels: CourseLabels;
  /** DP: the paper's rules; null for MYP. */
  rules: PaperRules | null;
  /** DP maths: AA or AI, for the course's formula booklet. */
  course: DpCourse | null;
}) {
  const { questions } = live;
  const profile = profileFor(subject);
  // MYP gives a scientific calculator; DP gives the graph tool and calculator, or nothing on AA Paper 1.
  const calculator = !rules || rules.calculator;
  const [graph, setGraph] = useState(false);
  const toggleGraph = useCallback(() => setGraph((g) => !g), []);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Answers>(live.answers);
  const [flags, setFlags] = useState<Set<string>>(new Set(live.flags));
  const [view, setView] = useState<"question" | "review">("question");
  const [calc, setCalc] = useState(false);
  const toggleCalc = useCallback(() => setCalc((c) => !c), []);
  const [formulae, setFormulae] = useState(false);
  const toggleFormulae = useCallback(() => setFormulae((f) => !f), []);
  const [table, setTable] = useState(false);
  const toggleTable = useCallback(() => setTable((t) => !t), []);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState(() => (typeof window === "undefined" ? "" : (window.localStorage.getItem(`ibg-notes-${live.id}`) ?? "")));
  const penKey = `ibg-pen-${live.id}`;
  const [pen, setPen] = useState(() => readPen(penKey));
  const own = useContext(ListContext);
  const [now, setNow] = useState(() => Date.now() + offset);
  const [saved, setSaved] = useState<string | null>(null);
  const [marked, setMarked] = useState<Marked | null>(null);
  const [ticks, setTicks] = useState<Record<string, PartTicks>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, startSubmit] = useTransition();
  const dirty = useRef(false);
  const latest = useRef({ answers, flags, pen, own });
  useEffect(() => {
    latest.current = { answers, flags, pen, own };
  }, [answers, flags, pen, own]);

  const left = Math.max(0, Math.floor((live.endsAt - now) / 1000));
  const drawnNotes = useWritten(notesOpen ? notes : "");
  const notesKey = `ibg-notes-${live.id}`;

  useEffect(() => {
    window.localStorage.setItem(notesKey, notes);
  }, [notes, notesKey]);

  const highlight = (id: string, next: Highlight[]) => {
    const all = { ...pen, [id]: next };
    setPen(all);
    window.localStorage.setItem(penKey, JSON.stringify(all));
  };

  const save = useCallback(async () => {
    if (!dirty.current) return;
    dirty.current = false;
    const res = await saveMockAction(slug, live.id, latest.current.answers, [...latest.current.flags]);
    if (res.ok) setSaved(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    else {
      dirty.current = true;
      setError(res.error);
    }
  }, [slug, live.id]);

  const submit = useCallback(() => {
    startSubmit(async () => {
      const res = await submitMockAction(slug, live.id, latest.current.answers);
      if (!res.ok) return setError(res.error);
      setMarked({ attemptId: res.attemptId, score: res.score, max: res.max, byCriterion: res.byCriterion as Tally, results: res.results });
      window.localStorage.removeItem(notesKey);
      window.scrollTo({ top: 0 });
      // A mock's questions take remarks only once it is handed in: now what was highlighted joins them.
      const { pen: drawn, own: list } = latest.current;
      let kept = true;
      for (const [id, highlights] of Object.entries(drawn)) {
        if (highlights.length === 0) continue;
        const before = list?.remarks.get(id) ?? EMPTY;
        const said = await remarkAction(slug, id, { feel: before.feel, whys: before.whys, note: before.note, highlights });
        if (said.ok) list?.remark(id, said.item);
        else kept = false;
      }
      if (kept) window.localStorage.removeItem(penKey);
    });
  }, [slug, live.id, notesKey, penKey]);

  useEffect(() => {
    if (marked) return;
    const tick = window.setInterval(() => setNow(Date.now() + offset), 1000);
    const autosave = window.setInterval(save, 10_000);
    const leave = () => void save();
    window.addEventListener("pagehide", leave);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(autosave);
      window.removeEventListener("pagehide", leave);
    };
  }, [offset, save, marked]);

  const handedIn = useRef(false);
  useEffect(() => {
    if (left === 0 && !marked && !handedIn.current) {
      handedIn.current = true;
      submit();
    }
  }, [left, marked, submit]);

  const groups = useMemo(() => groupByTask(questions, profile), [questions, profile]);
  // DP papers have sections, not MYP tasks.
  const byTask = !rules && isTaskPaper(groups);
  // AA Papers 1 and 2: Section A then Section B, from each question's marks. AI papers and Paper 3 have no sections.
  const sectionTags = useMemo(() => paperSections(rules, questions), [rules, questions]);
  const sections = useMemo(() => sectionGroups(questions, sectionTags), [questions, sectionTags]);
  const nav: NavGroup[] | null = byTask
    ? groups.map((g) => ({
        key: String(g.task),
        title: `Task ${g.task}`,
        about: profile.tasks[g.task as ExamTask].name,
        tip: `${profile.tasks[g.task as ExamTask].name} · ${profile.tasks[g.task as ExamTask].criteria}`,
        marks: g.marks,
        items: g.items,
      }))
    : sections;
  const answeredIds = useMemo(
    () => new Set(questions.filter((q) => q.parts.some((p) => (answers[q.id]?.[p.label] ?? "").trim())).map((q) => q.id)),
    [questions, answers],
  );

  if (marked) return <Results labels={labels} dp={!!rules} profile={profile} slug={slug} title={title} backHref={backHref} questions={questions} answers={answers} marked={marked} setMarked={setMarked} ticks={ticks} setTicks={setTicks} />;

  const q = questions[index];
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  const clock = `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  const low = left <= 600;
  const go = (i: number) => {
    void save();
    setView("question");
    setIndex(Math.max(0, Math.min(questions.length - 1, i)));
  };
  const toggleFlag = (id: string) => {
    dirty.current = true;
    setFlags((f) => {
      const next = new Set(f);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const topBtn = (on: boolean) =>
    `inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold ${on ? "rs-glass-on border-transparent" : "border-[#2f7bff]/25 bg-white/60 text-[#26334f] hover:bg-white"}`;

  return (
    <div className="rs-soft flex min-h-screen flex-col bg-[#eef3f9]">
      <header className="sticky top-0 z-30 flex flex-wrap items-center gap-3 border-b border-[#2f7bff]/25 bg-[#dfeaff]/80 px-4 py-2.5 text-[#0b1530] backdrop-blur-xl backdrop-saturate-150 sm:px-6">
        <div className="mr-auto min-w-0 text-sm leading-tight">
          <p className="truncate font-semibold">{title}</p>
          <p className="text-[#41506b]">
            Candidate {candidate} · {code}
          </p>
        </div>
        <span className="hidden text-xs text-[#41506b] sm:inline" aria-live="polite">
          {saved ? `Saved ${saved}` : "Autosave on"}
        </span>
        {calculator && (
        <button type="button" aria-pressed={calc} className={topBtn(calc)} onClick={() => setCalc((c) => !c)}>
          <Calculator aria-hidden className="size-4" /> Calculator
        </button>
        )}
        {rules?.calculator && (
          <button type="button" aria-pressed={graph} className={topBtn(graph)} onClick={toggleGraph}>
            <LineChart aria-hidden className="size-4" /> Graph
          </button>
        )}
        {!profile.science && (
          <button type="button" aria-pressed={formulae} className={topBtn(formulae)} onClick={toggleFormulae}>
            <Sigma aria-hidden className="size-4" /> Formulae
          </button>
        )}
        {profile.science && (
          <button type="button" aria-pressed={table} className={topBtn(table)} onClick={toggleTable}>
            <Atom aria-hidden className="size-4" /> Periodic table
          </button>
        )}
        <button type="button" aria-pressed={notesOpen} className={topBtn(notesOpen)} onClick={() => setNotesOpen((n) => !n)}>
          <NotebookPen aria-hidden className="size-4" /> Notepad
        </button>
        <span
          role="timer" suppressHydrationWarning
          aria-label={`Time left ${clock}`}
          className={`rounded-lg px-3 py-1 font-mono text-xl font-medium tabular-nums ${low ? "bg-[#f6871f] text-[#0b1530]" : "bg-white/80 ring-1 ring-[#2f7bff]/25"}`}
        >
          {clock}
        </span>
      </header>

      <div className="grid flex-1 gap-5 p-4 sm:p-6 lg:grid-cols-[13rem_minmax(0,1fr)] xl:grid-cols-[13rem_minmax(0,1fr)_auto]">
        <nav aria-label="Questions" className="lg:sticky lg:top-20 lg:self-start">
          <div className="rounded-2xl border border-[#e3eaf3] bg-white p-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#5d6b85]">Questions</p>
            {(nav ?? [{ key: "0", title: "", about: "", tip: "", marks: 0, items: questions.map((question, index) => ({ question, index })) }]).map((g) => (
            <div key={g.key} className={nav ? "mb-2.5" : ""}>
            {nav && (
              <div className="mb-1.5" title={g.tip}>
                <p className="flex items-baseline justify-between gap-2 text-xs font-bold text-[#0b1530]">
                  <span className="whitespace-nowrap">{g.title}</span>
                  <span className="whitespace-nowrap font-mono text-[11px] font-medium text-[#5d6b85]">{g.marks} marks</span>
                </p>
                <p className="truncate text-[11px] leading-tight text-[#5d6b85]">{g.about}</p>
              </div>
            )}
            <div className="grid grid-cols-6 gap-1.5 lg:grid-cols-4">
              {g.items.map(({ question: x, index: i }) => {
                const current = i === index && view === "question";
                const done = answeredIds.has(x.id);
                return (
                  <button
                    key={x.id}
                    type="button"
                    onClick={() => go(i)}
                    aria-current={current ? "step" : undefined}
                    aria-label={`Question ${i + 1}${done ? ", answered" : ", not answered"}${flags.has(x.id) ? ", flagged" : ""}`}
                    className={`relative h-9 rounded-lg font-mono text-sm font-semibold ${current ? "outline-2 outline-offset-1 outline-[#f6871f]" : ""} ${done ? "rs-glass-on" : "bg-white text-[#41506b] ring-1 ring-[#cbd5e3]"}`}
                  >
                    {i + 1}
                    {flags.has(x.id) && <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-[#f6871f] ring-2 ring-white" />}
                  </button>
                );
              })}
            </div>
            </div>
            ))}
            <ul className="mt-3 flex flex-col gap-1 text-xs text-[#41506b]">
              <li className="flex items-center gap-2">
                <span className="rs-glass-on size-3 rounded" /> Answered
              </li>
              <li className="flex items-center gap-2">
                <span className="size-3 rounded bg-white ring-1 ring-[#cbd5e3]" /> Not answered
              </li>
              <li className="flex items-center gap-2">
                <span className="size-2.5 rounded-full bg-[#f6871f]" /> Flagged
              </li>
            </ul>
            <button type="button" onClick={() => setView("review")} className={`${button.quiet} mt-3 w-full text-sm`}>
              Review and hand in
            </button>
          </div>
        </nav>

        <main className="min-w-0">
          {error && <ErrorNote error={error} slug={slug} className="mb-4" />}
          {view === "question" ? (
            <div className="flex flex-col gap-4">
              {sectionTags && (
                <p className="font-mono text-xs font-bold uppercase tracking-[0.14em] text-[#5d6b85]">{`Section ${sectionTags[index]} · ${SECTION_ABOUT[sectionTags[index]].toLowerCase()}`}</p>
              )}
              <QuestionCard
                q={q}
                number={index + 1}
                answers={answers[q.id] ?? {}}
                onAnswer={(label, value) => {
                  dirty.current = true;
                  setAnswers((a) => ({ ...a, [q.id]: { ...a[q.id], [label]: value } }));
                }}
                flagged={flags.has(q.id)}
                onFlag={() => toggleFlag(q.id)}
                foot={
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[#e3eaf3] px-4 py-2.5 text-sm empty:hidden sm:px-5">
                    <Highlighter highlights={pen[q.id] ?? UNMARKED} onChange={(next) => highlight(q.id, next)} />
                  </div>
                }
              />
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className={button.quiet} onClick={() => go(index - 1)} disabled={index === 0}>
                  <ChevronLeft aria-hidden className="size-4" /> Previous
                </button>
                <button type="button" className={`${button.quiet} ${flags.has(q.id) ? "border-[#f6871f] bg-[#fff1e3]" : ""}`} aria-pressed={flags.has(q.id)} onClick={() => toggleFlag(q.id)}>
                  <Flag aria-hidden className="size-4" /> {flags.has(q.id) ? "Flagged" : "Flag for review"}
                </button>
                <span className="mx-auto font-mono text-sm text-[#5d6b85]">
                  {answeredIds.size} of {questions.length} answered · {flags.size} flagged
                </span>
                {index < questions.length - 1 ? (
                  <button type="button" className={button.glass} onClick={() => go(index + 1)}>
                    Next <ChevronRight aria-hidden className="size-4" />
                  </button>
                ) : (
                  <button type="button" className={button.glass} onClick={() => setView("review")}>
                    Review
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-[#e3eaf3] bg-white p-6">
              <h2 className="text-2xl font-extrabold text-[#0b1530]">Review before you hand in</h2>
              <p className="mt-1 text-[#41506b]">
                {answeredIds.size} of {questions.length} questions answered, {flags.size} flagged. You can still go back to any question.
              </p>
              <ul className="mt-5 grid gap-2 sm:grid-cols-2">
                {questions.map((x, i) => (
                  <li key={x.id}>
                    <button type="button" onClick={() => go(i)} className="flex w-full items-center gap-3 rounded-xl border border-[#e3eaf3] px-4 py-2.5 text-left hover:bg-[#f4f8fe]">
                      <span className="font-mono font-bold text-[#0b1530]">Q{i + 1}</span>
                      {byTask && <span className="font-mono text-xs text-[#5d6b85]">Task {taskOf(x, profile)}</span>}
                      {sectionTags && <span className="font-mono text-xs text-[#5d6b85]">{`Section ${sectionTags[i]}`}</span>}
                      <span className={`text-sm ${answeredIds.has(x.id) ? "text-[#0f7a6e]" : "text-[#b42318]"}`}>{answeredIds.has(x.id) ? "Answered" : "Not answered"}</span>
                      {flags.has(x.id) && <span className="ml-auto text-sm font-semibold text-[#b25a05]">Flagged</span>}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="mt-6 flex flex-wrap gap-3">
                <button type="button" className={button.quiet} onClick={() => setView("question")}>
                  Back to the questions
                </button>
                <button type="button" className={button.primary} disabled={submitting} onClick={submit}>
                  {submitting ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Send aria-hidden className="size-4" />} Hand in my paper
                </button>
              </div>
            </div>
          )}
        </main>

        {calculator && <FloatingCalculator open={calc} onClose={() => setCalc(false)} onToggle={toggleCalc} exam />}
        {rules?.calculator && <GraphTool open={graph} onClose={() => setGraph(false)} onToggle={toggleGraph} />}
        {!profile.science && <FormulaBooklet open={formulae} onClose={() => setFormulae(false)} onToggle={toggleFormulae} course={rules ? (course ?? "AA") : null} />}
        {profile.science && <PeriodicTable open={table} onClose={() => setTable(false)} onToggle={toggleTable} />}
        {notesOpen && (
          <aside className="flex flex-col gap-4 xl:sticky xl:top-20 xl:w-[22rem] xl:self-start">
            {notesOpen && (
              <div className="rounded-2xl border border-[#e3eaf3] bg-white p-3">
                <div className="mb-2 flex items-center justify-between">
                  <label htmlFor="exam-notes" className="text-sm font-semibold text-[#0b1530]">
                    Notepad
                  </label>
                  <button type="button" aria-label="Close notepad" onClick={() => setNotesOpen(false)}>
                    <X aria-hidden className="size-4 text-[#5d6b85]" />
                  </button>
                </div>
                <textarea id="exam-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={10} className="w-full rounded-lg border border-[#cbd5e3] p-2.5 font-mono text-sm" placeholder="Rough working. Not marked, like rough paper in the exam: put the working that earns marks in the answer boxes. Stays on this device." />
                {drawnNotes && <DrawnBelow lines={drawnNotes} />}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

/** "About 6 out of 8 · band 5–6". */
function levelWords(got: number, max: number): string {
  const level = levelFor(got, max);
  return level ? `About ${level.level} out of 8 · band ${level.band}` : "";
}

function Results({
  labels,
  dp,
  profile,
  slug,
  title,
  backHref,
  questions,
  answers,
  marked,
  setMarked,
  ticks,
  setTicks,
}: {
  labels: CourseLabels;
  /** DP: results by assessment objective only (no MYP tasks). */
  dp: boolean;
  profile: ReturnType<typeof profileFor>;
  slug: string;
  title: string;
  backHref: string;
  questions: ViewQuestion[];
  answers: Answers;
  marked: Marked;
  setMarked: (m: Marked) => void;
  ticks: Record<string, PartTicks>;
  setTicks: (fn: (t: Record<string, PartTicks>) => Record<string, PartTicks>) => void;
}) {
  const [saving, start] = useTransition();
  const byId = new Map(marked.results.map((r) => [r.id, r]));
  const hasSelf = questions.some((q) => q.parts.some((p) => p.kind === "self"));
  const pct = marked.max ? Math.round((marked.score / marked.max) * 100) : 0;
  // Only a paper that tests all four criteria can give a grade.
  const grade = dp ? null : estimatedMypGrade(Object.entries(marked.byCriterion).map(([key, v]) => ({ key, ...v })));
  // MYP: what the levels mean, opening on the weakest criterion with enough marks to judge (else the one with most marks).
  const levelRows = dp ? [] : labels.objectives.flatMap(({ key, name }) => (marked.byCriterion[key]?.max ? [{ key, name, ...marked.byCriterion[key] }] : []));
  const judged = levelRows.filter((r) => r.max >= GRADE_EVIDENCE_MARKS);
  const opensOn = judged.length > 0 ? [...judged].sort((a, b) => a.got / a.max - b.got / b.max || b.max - a.max)[0] : [...levelRows].sort((a, b) => b.max - a.max)[0];
  // A practice paper is made of bank questions, so its solutions open as the bank's do: a part tried, then seen.
  const staged = marked.results.some((r) => hasReveal(r));
  const [tries, setTries] = useState<Answers>(answers);
  const [notes, setNotes] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState<{ id: string; label: string | null } | null>(null);
  const show = async (id: string, label: string | null, run: () => Promise<{ ok: true; result: ViewResult; notice: string | null } | { ok: false; error: string }>) => {
    setBusy({ id, label });
    const res = await run();
    setBusy(null);
    setNotes((n) => ({ ...n, [id]: res.ok ? res.notice : res.error }));
    // The paper's score stays as handed in; only what this question shows changes.
    if (res.ok) setMarked({ ...marked, results: marked.results.map((r) => (r.id === id ? res.result : r)) });
  };
  const openPart = (q: ViewQuestion, label: string, how: "stuck" | "full") =>
    void show(q.id, label, () => revealSuitePartAction(slug, q.id, { part: label, how, answers: tries[q.id] ?? {}, ticks: ticks[q.id] }));
  const groups = groupByTask(questions, profile);
  const tasks = !dp && isTaskPaper(groups)
    ? groups.map((g) => {
        const got = g.items.reduce((sum, { question }) => sum + (byId.get(question.id)?.got ?? 0), 0);
        return { task: g.task, got, max: g.marks };
      })
    : [];
  return (
    <div className="rs-soft min-h-screen bg-[#eef3f9] px-4 py-8 sm:px-6">
      <div className="mx-auto flex max-w-4xl flex-col gap-5">
        <div className="overflow-hidden rounded-2xl bg-white shadow-[0_20px_50px_-30px_rgba(11,21,48,.5)]">
          <div className="rs-glass-band px-6 py-6">
            <p className="text-sm font-bold text-[#7a3c03]">Paper handed in</p>
            <h1 className="mt-1 text-2xl font-extrabold">{title}</h1>
            <p className="mt-3 text-5xl font-extrabold">
              {marked.score}
              <span className="text-2xl text-[#41506b]"> / {marked.max}</span>
              <span className="ml-3 text-xl text-[#41506b]">{pct}%</span>
            </p>
          </div>
          <div className={`grid gap-4 px-6 py-5 ${dp ? "sm:grid-cols-3" : "sm:grid-cols-4"}`}>
            {Object.entries(marked.byCriterion)
              .filter(([k]) => labels.isObjective(k))
              .map(([k, v]) => (
                <div key={k}>
                  <div className="mb-1.5 flex items-center justify-between">
                    <CriterionChip k={k} />
                    <span className="font-mono text-sm text-[#41506b]">
                      {v.got}/{v.max}
                    </span>
                  </div>
                  <Bar value={v.max ? v.got / v.max : 0} colour={CRITERION_COLOUR[k]} label={labels.objectiveTitle(k)} />
                  <p className="mt-1.5 text-sm font-semibold" style={{ color: CRITERION_COLOUR[k] }}>
                    {dp ? (v.max ? `${Math.round((v.got / v.max) * 100)}% of the marks` : "") : levelWords(v.got, v.max)}
                  </p>
                </div>
              ))}
          </div>
          {levelRows.length > 0 && (
            <div className="border-t border-[#e3eaf3] px-6 py-5">
              <LevelGuide rows={levelRows} profile={profile} openOn={opensOn?.key ?? null} />
            </div>
          )}
          {grade && (
            <p className="border-t border-[#e3eaf3] px-6 py-4 text-[#0b1530]">
              <span className="font-semibold">Estimated MYP grade for this paper: </span>
              <span className="text-xl font-extrabold">{grade.grade}</span>
              <span className="text-[#5d6b85]">{` of 7 · criterion levels add up to ${grade.total} of 32`}</span>
              <span className="block text-xs text-[#5d6b85]">An estimate from your marks, using the IB grade boundaries. Your teacher and the IB award each level by best fit against the criterion descriptors.</span>
            </p>
          )}
          {tasks.length > 0 && (
            <div className="grid gap-4 border-t border-[#e3eaf3] px-6 py-5 sm:grid-cols-3">
              {tasks.map((t) => (
                <div key={t.task}>
                  <div className="mb-1.5 flex items-baseline justify-between gap-2">
                    <span className="text-sm font-bold text-[#0b1530]">
                      Task {t.task} <span className="font-semibold text-[#5d6b85]">{profile.tasks[t.task].name}</span>
                    </span>
                    <span className="shrink-0 font-mono text-sm text-[#41506b]">
                      {t.got}/{t.max}
                    </span>
                  </div>
                  <Bar value={t.max ? t.got / t.max : 0} colour="#1c47a8" label={`Task ${t.task}`} />
                </div>
              ))}
            </div>
          )}
          {hasSelf && <p className="border-t border-[#e3eaf3] px-6 py-3 text-sm text-[#41506b]">Written parts are marked by you: tick the scheme lines you earned below, then save. Your score updates.</p>}
        </div>
        <ol className="flex flex-col gap-4">
          {questions.map((q, i) => (
            <li key={q.id}>
              <QuestionCard
                q={q}
                number={i + 1}
                answers={(staged ? tries : answers)[q.id] ?? {}}
                onAnswer={(label, value) => staged && setTries((a) => ({ ...a, [q.id]: { ...a[q.id], [label]: value } }))}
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
                locked={!hasReveal(byId.get(q.id))}
                {...(staged && {
                  reveal: true,
                  onCheck: () => void show(q.id, null, () => checkSuiteQuestionAction(slug, q.id, tries[q.id] ?? {}, ticks[q.id])),
                  checking: busy?.id === q.id && busy.label === null,
                  onStuck: (label: string) => openPart(q, label, "stuck"),
                  onShowSolution: (label: string) => openPart(q, label, "full"),
                  revealing: busy?.id === q.id ? busy.label : null,
                  note: notes[q.id] ?? null,
                })}
                reportSlug={slug}
                foot={<RemarkBar id={q.id} result={byId.get(q.id) ?? null} />}
              />
            </li>
          ))}
        </ol>
        <div className="sticky bottom-3 flex flex-wrap justify-end gap-3 rounded-2xl border border-[#e3eaf3] bg-white/95 px-4 py-3 backdrop-blur">
          {hasSelf && (
            <button
              type="button"
              className={button.quiet}
              disabled={saving}
              onClick={() =>
                start(async () => {
                  const res = await saveTicksAction(slug, marked.attemptId, ticks);
                  if (res.ok) setMarked({ ...marked, score: res.score, max: res.max, byCriterion: res.byCriterion as Tally, results: res.results });
                })
              }
            >
              {saving && <Loader2 aria-hidden className="size-4 animate-spin" />} Save my ticks
            </button>
          )}
          <Link href={backHref} className={button.glass}>
            Back to Mock exams
          </Link>
        </div>
      </div>
    </div>
  );
}
