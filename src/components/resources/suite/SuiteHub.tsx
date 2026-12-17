"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import {
  BookOpenCheck,
  Calculator,
  CircleDot,
  Clock3,
  GraduationCap,
  Home,
  Layers3,
  Loader2,
  LockKeyhole,
  Orbit,
  Sparkles,
  Timer,
} from "lucide-react";

import {
  bankQuestionsAction,
  checkSuiteQuestionAction,
  masterySetAction,
  rungQuestionsAction,
  type MasteryPick,
} from "@/app/(dashboard)/student/resources/suite-actions";
import type { RungState } from "@/lib/resources/marking";
import type { ViewQuestion, ViewResult } from "@/lib/resources/questions";
import type { Dashboard, TopicView } from "@/lib/resources/suite-dashboard";
import { yearsLabel } from "@/lib/resources/suite-tree";

import { QuestionCard, type PartAnswers, type PartTicks } from "../QuestionCard";
import { ScientificCalculator } from "../ScientificCalculator";
import { ANGLE_NAME, Bar, button, CRITERION_COLOUR, CriterionChip, Empty, Eyebrow, Panel } from "./parts";
import { SetRunner } from "./SetRunner";

/**
 * The suite hub: one subject, four banks, one place. Home says where the
 * student stands and what to do next; the Question bank is browsable and
 * checked one question at a time; the Practice bank is a five-rung ladder per
 * topic; the Mastery bank builds 360° sets from either tree; Mock exams open
 * the full-screen exam room; Solving tools hold the calculator.
 */

type Tab = "home" | "bank" | "practice" | "mastery" | "mocks" | "tools";

const TABS: { key: Tab; label: string; icon: typeof Home }[] = [
  { key: "home", label: "Home", icon: Home },
  { key: "bank", label: "Question bank", icon: BookOpenCheck },
  { key: "practice", label: "Practice bank", icon: Layers3 },
  { key: "mastery", label: "Mastery bank", icon: Orbit },
  { key: "mocks", label: "Mock exams", icon: Timer },
  { key: "tools", label: "Solving tools", icon: Calculator },
];

export function SuiteHub({ slug, title, dash, examPath }: { slug: string; title: string; dash: Dashboard; examPath: string }) {
  const [tab, setTabState] = useState<Tab>("home");
  const [focusTopic, setFocusTopic] = useState<string | null>(null);

  useEffect(() => {
    const read = () => {
      const p = new URLSearchParams(window.location.search);
      const t = p.get("tab") as Tab | null;
      if (t && TABS.some((x) => x.key === t)) setTabState(t);
      setFocusTopic(p.get("topic"));
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);

  const setTab = useCallback((next: Tab, topic?: string | null) => {
    setTabState(next);
    setFocusTopic(topic ?? null);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    if (topic) url.searchParams.set("topic", topic);
    else url.searchParams.delete("topic");
    window.history.pushState(null, "", url);
    window.scrollTo({ top: 0 });
  }, []);

  const counts: Partial<Record<Tab, string>> = {
    bank: dash.totals.bank.toLocaleString("en"),
    practice: `${dash.topics.length} topics`,
    mastery: "360°",
    mocks: String(dash.mocks.length),
  };

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <nav aria-label={`${title} sections`} className="flex gap-1.5 overflow-x-auto lg:sticky lg:top-4 lg:flex-col lg:overflow-visible">
        {TABS.map(({ key, label, icon: Icon }) => {
          const on = tab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              aria-current={on ? "page" : undefined}
              className={`flex shrink-0 items-center gap-3 rounded-xl px-3.5 py-2.5 text-left font-semibold transition-colors ${on ? "bg-white text-[#0b1530] shadow-[0_1px_3px_rgba(11,21,48,.08)]" : "text-[#41506b] hover:bg-white/60"}`}
            >
              <Icon aria-hidden className={`size-[18px] ${on ? "text-[#f6871f]" : "text-[#7a88a3]"}`} />
              <span className="whitespace-nowrap">{label}</span>
              {counts[key] && <span className="ml-auto hidden font-mono text-xs text-[#5d6b85] lg:inline">{counts[key]}</span>}
            </button>
          );
        })}
        <Panel as="div" className="mt-4 hidden p-4 lg:block">
          <p className="font-bold text-[#0b1530]">Stuck on a question?</p>
          <p className="mt-1 text-sm text-[#41506b]">Send it, with its code, to an IBGram tutor who teaches MYP Extended Maths.</p>
          <Link href="/tutors/?subject=mathematics&programme=myp" className={`${button.quiet} mt-3 w-full text-sm`}>
            Ask an IBGram tutor
          </Link>
        </Panel>
      </nav>

      <div className="min-w-0">
        {tab === "home" && <HomeTab dash={dash} setTab={setTab} />}
        {tab === "bank" && <BankTab slug={slug} dash={dash} initialTopic={focusTopic} />}
        {tab === "practice" && <PracticeTab slug={slug} dash={dash} initialTopic={focusTopic} />}
        {tab === "mastery" && <MasteryTab slug={slug} dash={dash} />}
        {tab === "mocks" && <MocksTab dash={dash} examPath={examPath} />}
        {tab === "tools" && <ToolsTab />}
      </div>
    </div>
  );
}

/* ── Home ─────────────────────────────────────────────────────────── */

function HomeTab({ dash, setTab }: { dash: Dashboard; setTab: (t: Tab, topic?: string | null) => void }) {
  const weeks = dash.weeksToExam;
  const measured = dash.criteria.filter((c) => c.max > 0);
  const weakest = [...measured].sort((a, b) => a.got / a.max - b.got / b.max)[0];
  const missing = dash.family.filter((f) => !f.held && f.status === "published" && f.years.some((y) => !dash.years.includes(y)));

  return (
    <div className="flex flex-col gap-6">
      <section className="relative overflow-hidden rounded-2xl bg-[#0f2350] text-white shadow-[0_18px_40px_-24px_rgba(11,21,48,.7)]">
        <div aria-hidden className="absolute -right-24 -top-24 size-72 rounded-full bg-[#f6871f]/15 blur-2xl" />
        <div className="relative grid gap-6 p-6 sm:p-8 md:grid-cols-[minmax(0,1fr)_auto]">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#f6b26b]">{dash.next ? "Your next step" : "Welcome"}</p>
            <h2 className="mt-2 font-['Plus_Jakarta_Sans',sans-serif] text-3xl font-extrabold tracking-tight">{dash.next?.title ?? "Your course is being prepared"}</h2>
            <p className="mt-2 max-w-xl text-[#c7dcf5]">{dash.next?.why ?? "Questions are being added topic by topic."}</p>
            {dash.next && (
              <button
                type="button"
                className={`${button.primary} mt-5`}
                onClick={() => setTab(dash.next?.kind === "mock" ? "mocks" : "practice", dash.next?.topic ?? null)}
              >
                {dash.next.kind === "mock" ? "Return to the exam room" : "Start now"}
              </button>
            )}
          </div>
          <div className="flex gap-6 self-end md:flex-col md:gap-3 md:text-right">
            <div>
              <p className="text-3xl font-extrabold">{weeks}</p>
              <p className="text-sm text-[#c7dcf5]">weeks to the May eAssessment</p>
            </div>
            <div>
              <p className="text-3xl font-extrabold">{dash.totals.done}</p>
              <p className="text-sm text-[#c7dcf5]">questions tried</p>
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby="crit-h">
        <div className="mb-3 flex items-end justify-between gap-3">
          <h3 id="crit-h" className="text-lg font-bold text-[#0b1530]">
            Where you stand, by criterion
          </h3>
          {weakest && <p className="text-sm text-[#41506b]">Weakest: Criterion {weakest.key}</p>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {dash.criteria.map((c) => (
            <Panel key={c.key} className="p-4">
              <div className="flex items-center justify-between">
                <CriterionChip k={c.key} />
                <span className="font-mono text-xs text-[#5d6b85]">{c.max ? `${c.got}/${c.max}` : "Not yet"}</span>
              </div>
              <p className="mt-2 font-semibold leading-snug text-[#0b1530]">{c.name}</p>
              <p className="mt-1 text-sm" style={{ color: CRITERION_COLOUR[c.key] }}>
                {c.level ? `Level ${c.level} · about band ${c.band}` : "Answer a few questions to see your level"}
              </p>
              <div className="mt-3">
                <Bar value={c.max ? c.got / c.max : 0} colour={CRITERION_COLOUR[c.key]} label={`Criterion ${c.key} progress`} />
              </div>
            </Panel>
          ))}
        </div>
      </section>

      <section aria-label="Banks" className="grid gap-3 sm:grid-cols-2">
        {[
          { t: "bank" as Tab, icon: BookOpenCheck, name: "Question bank", line: `${dash.totals.bank} questions, checked one at a time with worked solutions.` },
          { t: "practice" as Tab, icon: Layers3, name: "Practice bank", line: "Five rungs per topic, from one criterion to a timed exam-style task." },
          { t: "mastery" as Tab, icon: Orbit, name: "Mastery bank", line: "360°: six angles on every skill. Pick by content or by skill." },
          { t: "mocks" as Tab, icon: Timer, name: "Mock exams", line: "Full papers in an exam room like the on-screen eAssessment." },
        ].map(({ t, icon: Icon, name, line }) => (
          <button key={t} type="button" onClick={() => setTab(t)} className="text-left">
            <Panel as="div" className="flex h-full items-start gap-4 p-5 transition-shadow hover:shadow-[0_10px_30px_-18px_rgba(11,21,48,.45)]">
              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#fff3e6] text-[#dd7006]">
                <Icon aria-hidden className="size-5" />
              </span>
              <span>
                <span className="block font-bold text-[#0b1530]">{name}</span>
                <span className="mt-0.5 block text-sm text-[#41506b]">{line}</span>
              </span>
            </Panel>
          </button>
        ))}
      </section>

      {missing.length > 0 && (
        <Panel className="flex flex-wrap items-center gap-4 p-5">
          <Sparkles aria-hidden className="size-5 text-[#f6871f]" />
          <p className="min-w-0 flex-1 text-[#0b1530]">
            You have <b>{yearsLabel(dash.years)}</b>. Add {missing.map((m) => m.title).join(" or ")} to open the other year: your progress carries over.
          </p>
          <Link href={`/student/resources/${missing[0].slug}/`} className={button.quiet}>
            See {missing[0].title.split(":")[0]}
          </Link>
        </Panel>
      )}
    </div>
  );
}

/* ── Topic picker shared by bank and practice ──────────────────────── */

function TopicList({ topics, current, onPick, meta }: { topics: TopicView[]; current: string | null; onPick: (path: string) => void; meta: (t: TopicView) => string }) {
  const branches = [...new Set(topics.map((t) => t.branch))];
  return (
    <div className="flex flex-col gap-4">
      {branches.map((b) => (
        <div key={b}>
          <Eyebrow>{b}</Eyebrow>
          <ul className="mt-2 flex flex-col gap-1">
            {topics
              .filter((t) => t.branch === b)
              .map((t) => (
                <li key={t.path}>
                  <button
                    type="button"
                    onClick={() => onPick(t.path)}
                    aria-current={current === t.path ? "true" : undefined}
                    className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors ${current === t.path ? "bg-[#edf2fb] font-bold text-[#0f2350]" : "text-[#0b1530] hover:bg-[#f4f8fe]"}`}
                  >
                    <span className="min-w-0 flex-1 truncate">{t.title}</span>
                    {t.extended && <span className="rounded bg-[#fff3e6] px-1.5 font-mono text-[10px] font-bold text-[#b25a05]">EXT</span>}
                    <span className="font-mono text-[11px] text-[#5d6b85]">{meta(t)}</span>
                  </button>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/* ── Question bank ─────────────────────────────────────────────────── */

function BankTab({ slug, dash, initialTopic }: { slug: string; dash: Dashboard; initialTopic: string | null }) {
  const withBank = dash.topics.filter((t) => t.bank.total > 0);
  const [topic, setTopic] = useState<string | null>(initialTopic && withBank.some((t) => t.path === initialTopic) ? initialTopic : (withBank[0]?.path ?? null));
  const [questions, setQuestions] = useState<ViewQuestion[] | null>(null);
  const [answers, setAnswers] = useState<Record<string, PartAnswers>>({});
  const [ticks, setTicks] = useState<Record<string, PartTicks>>({});
  const [results, setResults] = useState<Record<string, ViewResult>>({});
  const [checking, setChecking] = useState<string | null>(null);
  const [criterion, setCriterion] = useState<string>("all");
  const [error, setError] = useState<string | null>(null);
  const [loading, start] = useTransition();

  useEffect(() => {
    if (!topic) return;
    start(async () => {
      setError(null);
      setQuestions(null);
      const res = await bankQuestionsAction(slug, topic);
      if (!res.ok) return setError(res.error);
      setQuestions(res.questions);
    });
  }, [slug, topic]);

  if (withBank.length === 0) return <Empty title="The question bank is being filled">New topics are added every week.</Empty>;
  const current = dash.topics.find((t) => t.path === topic);
  const shown = (questions ?? []).filter((q) => criterion === "all" || q.criteria.includes(criterion));

  const check = async (q: ViewQuestion) => {
    setChecking(q.id);
    const res = await checkSuiteQuestionAction(slug, q.id, answers[q.id] ?? {}, ticks[q.id]);
    setChecking(null);
    if (!res.ok) return setError(res.error);
    setResults((r) => ({ ...r, [q.id]: res.result }));
  };

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[16rem_minmax(0,1fr)]">
      <Panel className="p-4 xl:sticky xl:top-4">
        <TopicList topics={withBank} current={topic} onPick={setTopic} meta={(t) => `${t.bank.done}/${t.bank.total}`} />
      </Panel>
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Eyebrow>Question bank{current?.year ? ` · MYP ${current.year}` : ""}</Eyebrow>
            <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">{current?.title}</h2>
            {current?.keyIdeas && <p className="text-[#41506b]">{current.keyIdeas}</p>}
          </div>
          <div role="group" aria-label="Filter by criterion" className="flex gap-1.5">
            {["all", "A", "B", "C", "D"].map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={criterion === k}
                onClick={() => setCriterion(k)}
                className={`rounded-full px-3 py-1 text-sm font-semibold ${criterion === k ? "bg-[#0f2350] text-white" : "bg-white text-[#41506b] ring-1 ring-[#e3eaf3]"}`}
              >
                {k === "all" ? "All" : k}
              </button>
            ))}
          </div>
        </div>
        {error && (
          <p role="alert" className="rounded-xl bg-[#fdecea] px-4 py-3 font-semibold text-[#b42318]">
            {error}
          </p>
        )}
        {loading && !questions && (
          <p className="flex items-center gap-2 text-[#41506b]">
            <Loader2 aria-hidden className="size-4 animate-spin" /> Loading questions
          </p>
        )}
        <ol className="flex flex-col gap-4">
          {shown.map((q, i) => (
            <li key={q.id}>
              <QuestionCard
                q={q}
                number={i + 1}
                answers={answers[q.id] ?? {}}
                onAnswer={(label, value) => setAnswers((a) => ({ ...a, [q.id]: { ...a[q.id], [label]: value } }))}
                result={results[q.id] ?? null}
                ticks={ticks[q.id]}
                onTick={(label, index, on) =>
                  setTicks((t) => {
                    const now = new Set(t[q.id]?.[label] ?? []);
                    if (on) now.add(index);
                    else now.delete(index);
                    return { ...t, [q.id]: { ...t[q.id], [label]: [...now] } };
                  })
                }
                locked={!!results[q.id]}
                onCheck={() => check(q)}
                checking={checking === q.id}
                hints
                aside={
                  <span className="flex flex-wrap items-center gap-1.5">
                    {q.criteria.map((k) => (
                      <CriterionChip key={k} k={k} />
                    ))}
                    <span className="font-mono text-[11px] text-[#5d6b85]">{q.code}</span>
                  </span>
                }
                reportSlug={slug}
              />
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/* ── Practice bank (the ladder) ────────────────────────────────────── */

function PracticeTab({ slug, dash, initialTopic }: { slug: string; dash: Dashboard; initialTopic: string | null }) {
  const withLadder = dash.topics.filter((t) => t.ladder.total > 0);
  const [topic, setTopic] = useState<string | null>(initialTopic && withLadder.some((t) => t.path === initialTopic) ? initialTopic : (withLadder[0]?.path ?? null));
  const [rungs, setRungs] = useState<Record<string, RungState[]>>(() => Object.fromEntries(dash.topics.map((t) => [t.path, t.ladder.rungs])));
  const [sitting, setSitting] = useState<{ rung: number; questions: ViewQuestion[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, start] = useTransition();

  if (withLadder.length === 0) return <Empty title="The practice ladders are being built">New topics are added every week.</Empty>;
  const current = dash.topics.find((t) => t.path === topic);
  const ladder = topic ? (rungs[topic] ?? []) : [];

  const open = (rung: number) =>
    start(async () => {
      if (!topic) return;
      setError(null);
      const res = await rungQuestionsAction(slug, topic, rung);
      if (!res.ok) return setError(res.error);
      setSitting({ rung, questions: res.questions });
    });

  if (sitting && current) {
    return (
      <SetRunner
        slug={slug}
        kind="rung"
        topic={current.path}
        rung={sitting.rung}
        title={`${current.title} · Rung ${sitting.rung}`}
        subtitle={ladder.find((r) => r.rung === sitting.rung)?.name ?? ""}
        questions={sitting.questions}
        onExit={() => setSitting(null)}
        onDone={(next) => next && setRungs((r) => ({ ...r, [current.path]: next }))}
      />
    );
  }

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[16rem_minmax(0,1fr)]">
      <Panel className="p-4 xl:sticky xl:top-4">
        <TopicList topics={withLadder} current={topic} onPick={setTopic} meta={(t) => `${(rungs[t.path] ?? []).filter((r) => r.passed).length}/5`} />
      </Panel>
      <div className="flex min-w-0 flex-col gap-4">
        <div>
          <Eyebrow>Practice bank · the ladder</Eyebrow>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">{current?.title}</h2>
          <p className="text-[#41506b]">Each rung opens when you score 80% on the one below. Fail a rung and you see the solutions, then try again.</p>
        </div>
        {error && (
          <p role="alert" className="rounded-xl bg-[#fdecea] px-4 py-3 font-semibold text-[#b42318]">
            {error}
          </p>
        )}
        <ol className="flex flex-col gap-3">
          {ladder.map((r) => (
            <li key={r.rung}>
              <Panel as="div" className={`flex flex-wrap items-center gap-4 p-4 ${r.open ? "" : "opacity-70"}`}>
                <span className={`grid size-11 shrink-0 place-items-center rounded-xl font-extrabold ${r.passed ? "bg-[#e8f5f3] text-[#0f7a6e]" : r.open ? "bg-[#edf2fb] text-[#1c47a8]" : "bg-[#f0f3f7] text-[#7a88a3]"}`}>
                  {r.rung}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-[#0b1530]">
                    Rung {r.rung}: {r.name}
                  </p>
                  <p className="text-sm text-[#41506b]">
                    {r.passed ? `Passed · best ${Math.round((r.best ?? 0) * 100)}%` : r.best !== null ? `Best so far ${Math.round(r.best * 100)}%` : r.open ? "Ready when you are" : `Opens at 80% on rung ${r.rung - 1}`}
                    {r.rung === 5 && " · timed 25 minutes"}
                  </p>
                </div>
                {r.open ? (
                  <button type="button" className={r.passed ? button.quiet : button.primary} onClick={() => open(r.rung)} disabled={loading}>
                    {loading && <Loader2 aria-hidden className="size-4 animate-spin" />}
                    {r.passed ? "Practise again" : r.best !== null ? "Try again" : "Start"}
                  </button>
                ) : (
                  <LockKeyhole aria-label="Locked" className="size-5 text-[#7a88a3]" />
                )}
              </Panel>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/* ── Mastery bank (360°, two trees) ────────────────────────────────── */

function MasteryTab({ slug, dash }: { slug: string; dash: Dashboard }) {
  const [tree, setTree] = useState<"content" | "skill">("content");
  const [picks, setPicks] = useState<Record<string, MasteryPick>>({});
  const [skills, setSkills] = useState<Set<string>>(new Set());
  const [size, setSize] = useState(12);
  const [set, setSet] = useState<ViewQuestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, start] = useTransition();

  const togglePick = (key: string, pick: MasteryPick) =>
    setPicks((p) => {
      const next = { ...p };
      if (next[key]) delete next[key];
      else next[key] = pick;
      return next;
    });
  const toggleSkill = (path: string) =>
    setSkills((s) => {
      const next = new Set(s);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const chosen = tree === "content" ? Object.keys(picks).length : skills.size;

  const build = () =>
    start(async () => {
      setError(null);
      const res = await masterySetAction(slug, tree === "content" ? { picks: Object.values(picks), size } : { skills: [...skills], size });
      if (!res.ok) return setError(res.error);
      setSet(res.questions);
    });

  if (set) {
    return <SetRunner slug={slug} kind="mastery" title="Mastery set" subtitle={`${set.length} questions, every angle in turn`} questions={set} onExit={() => setSet(null)} />;
  }

  const Dots = ({ angles }: { angles: string[] }) => (
    <span className="flex gap-0.5" aria-label={`${angles.length} of 6 angles`}>
      {Object.keys(ANGLE_NAME).map((a) => (
        <span key={a} title={ANGLE_NAME[a]} className={`size-1.5 rounded-full ${angles.includes(a) ? "bg-[#0f7a6e]" : "bg-[#d6deea]"}`} />
      ))}
    </span>
  );
  const State = ({ total, tried, share, mastered }: { total: number; tried: number; share: number; mastered: boolean }) => (
    <span className={`font-mono text-[11px] ${mastered ? "font-bold text-[#0f7a6e]" : "text-[#5d6b85]"}`}>
      {total === 0 ? "Coming soon" : mastered ? "Mastered" : tried === 0 ? "Not started" : `${Math.round(share * 100)}%`}
    </span>
  );

  return (
    <div className="flex flex-col gap-4 pb-24">
      <div>
        <Eyebrow>Mastery bank · 360°</Eyebrow>
        <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">Master a skill from every side</h2>
        <p className="text-[#41506b]">Six angles: know it, do it, reverse it, spot the error, explain it, use it. Pick one family, or mix several.</p>
      </div>
      <div role="tablist" aria-label="Choose by" className="flex w-fit gap-1 rounded-xl bg-[#e6edf6] p-1">
        {(["content", "skill"] as const).map((t) => (
          <button key={t} role="tab" type="button" aria-selected={tree === t} onClick={() => setTree(t)} className={`rounded-lg px-4 py-1.5 text-sm font-bold ${tree === t ? "bg-white text-[#0b1530] shadow-sm" : "text-[#41506b]"}`}>
            {t === "content" ? "By content" : "By skill"}
          </button>
        ))}
      </div>

      {tree === "content" ? (
        <div className="grid gap-3 xl:grid-cols-2">
          {dash.topics
            .filter((t) => t.mastery.subtopics.length)
            .map((t) => (
              <Panel key={t.path} className="p-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="font-bold text-[#0b1530]">{t.title}</p>
                  <span className="font-mono text-[11px] text-[#5d6b85]">{t.mastery.total} questions</span>
                </div>
                <ul className="flex flex-col gap-1">
                  {t.mastery.subtopics.map((s) => {
                    const key = `${t.path}|${s.key}`;
                    return (
                      <li key={s.key}>
                        <label className={`flex items-center gap-3 rounded-lg px-2 py-1.5 ${s.total ? "cursor-pointer hover:bg-[#f4f8fe]" : "opacity-60"}`}>
                          <input type="checkbox" disabled={!s.total} checked={!!picks[key]} onChange={() => togglePick(key, { topic: t.path, section: s.key })} className="size-4 accent-[#0f2350]" />
                          <span className="min-w-0 flex-1 text-sm font-semibold text-[#0b1530]">{s.title}</span>
                          <Dots angles={s.angles} />
                          <State {...s} />
                        </label>
                        {s.ultras.some((u) => u.total) && (
                          <ul className="ml-9 flex flex-col">
                            {s.ultras
                              .filter((u) => u.total)
                              .map((u) => {
                                const uk = `${t.path}|${u.key}`;
                                return (
                                  <li key={u.key}>
                                    <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1 hover:bg-[#f4f8fe]">
                                      <input type="checkbox" checked={!!picks[uk]} onChange={() => togglePick(uk, { topic: t.path, section: u.key })} className="size-3.5 accent-[#0f2350]" />
                                      <span className="min-w-0 flex-1 text-sm text-[#41506b]">{u.title}</span>
                                      <Dots angles={u.angles} />
                                      <State {...u} />
                                    </label>
                                  </li>
                                );
                              })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Panel>
            ))}
        </div>
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {dash.skills.map((k) => (
            <Panel key={k.slug} className="p-4">
              <p className="mb-2 font-bold text-[#0b1530]">{k.title}</p>
              {k.subs.map((s) => (
                <div key={s.slug} className="mb-2">
                  <p className="px-2 text-xs font-semibold uppercase tracking-wide text-[#5d6b85]">{s.title}</p>
                  {s.leaves.map((l) => (
                    <label key={l.path} className={`flex items-center gap-3 rounded-lg px-2 py-1 ${l.total ? "cursor-pointer hover:bg-[#f4f8fe]" : "opacity-60"}`}>
                      <input type="checkbox" disabled={!l.total} checked={skills.has(l.path)} onChange={() => toggleSkill(l.path)} className="size-3.5 accent-[#0f2350]" />
                      <span className="min-w-0 flex-1 text-sm text-[#0b1530]">{l.title}</span>
                      <span className="font-mono text-[11px] text-[#5d6b85]">{l.total || ""}</span>
                      <State {...l} />
                    </label>
                  ))}
                </div>
              ))}
            </Panel>
          ))}
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-xl bg-[#fdecea] px-4 py-3 font-semibold text-[#b42318]">
          {error}
        </p>
      )}
      <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-2xl border border-[#e3eaf3] bg-white/95 px-4 py-3 shadow-[0_12px_30px_-18px_rgba(11,21,48,.5)] backdrop-blur">
        <CircleDot aria-hidden className="size-4 text-[#f6871f]" />
        <span className="mr-auto text-sm font-semibold text-[#0b1530]">{chosen ? `${chosen} selected` : "Choose one or more families"}</span>
        <label className="flex items-center gap-2 text-sm text-[#41506b]">
          Questions
          <select value={size} onChange={(e) => setSize(Number(e.target.value))} className="rounded-lg border border-[#cbd5e3] px-2 py-1">
            {[6, 12, 18, 24, 30].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button type="button" className={button.primary} disabled={!chosen || loading} onClick={build}>
          {loading && <Loader2 aria-hidden className="size-4 animate-spin" />} Start mastery set
        </button>
      </div>
    </div>
  );
}

/* ── Mocks and tools ───────────────────────────────────────────────── */

function MocksTab({ dash, examPath }: { dash: Dashboard; examPath: string }) {
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Eyebrow>Mock exams</Eyebrow>
        <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">Sit it like the real thing</h2>
        <p className="max-w-2xl text-[#41506b]">
          A full-screen exam room built like the on-screen eAssessment: one clock, a question navigator, flags, the on-screen calculator and a review screen before you hand in. The clock runs on our server, so a refresh never resets it.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {dash.mocks.map((m) => {
          const best = m.attempts.reduce<number | null>((b, a) => (a.max ? Math.max(b ?? 0, a.score / a.max) : b), null);
          return (
            <Panel key={m.key} className="flex flex-col p-5">
              <Eyebrow>
                {m.year ? `MYP ${m.year}` : "MYP 4–5"} · {m.minutes} min
              </Eyebrow>
              <h3 className="mt-1 text-lg font-bold leading-snug text-[#0b1530]">{m.title}</h3>
              <p className="mt-1 text-sm text-[#41506b]">{m.summary}</p>
              <p className="mt-3 flex items-center gap-3 font-mono text-xs text-[#5d6b85]">
                <span className="inline-flex items-center gap-1">
                  <Clock3 aria-hidden className="size-3.5" /> {m.minutes} min
                </span>
                <span>{m.questions} questions</span>
                {best !== null && <span>best {Math.round(best * 100)}%</span>}
              </p>
              <div className="mt-auto pt-4">
                {m.questions === 0 ? (
                  <span className="inline-flex rounded-xl bg-[#edf2fb] px-4 py-2 text-sm font-semibold text-[#1c47a8]">Being prepared</span>
                ) : (
                  <Link href={`${examPath}/${m.key}/`} className={m.inProgress ? button.navy : button.primary}>
                    <GraduationCap aria-hidden className="size-4" /> {m.inProgress ? "Return to the exam room" : m.attempts.length ? "Sit it again" : "Enter the exam room"}
                  </Link>
                )}
              </div>
            </Panel>
          );
        })}
      </div>
    </div>
  );
}

function ToolsTab() {
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[24rem_minmax(0,1fr)]">
      <ScientificCalculator />
      <Panel className="p-5">
        <Eyebrow>Solving tools</Eyebrow>
        <h2 className="mt-1 text-xl font-bold text-[#0b1530]">The same calculator as the exam room</h2>
        <ul className="mt-3 flex list-disc flex-col gap-1.5 pl-5 text-[#41506b]">
          <li>Click the calculator, then type: digits, + − × ÷ ^ ( ) and Enter all work from the keyboard.</li>
          <li>DEG and RAD switch the angle unit. Check it before any trigonometry.</li>
          <li>Ans reuses your last answer; S⇔D turns a decimal into a fraction when it is one.</li>
          <li>EXP enters ×10^ for standard form: 3 EXP 4 is 30 000.</li>
        </ul>
      </Panel>
    </div>
  );
}
