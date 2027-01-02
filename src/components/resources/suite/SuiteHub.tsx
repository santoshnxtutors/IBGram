"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import {
  BookOpenCheck,
  Calculator,
  ChevronDown,
  CircleDot,
  Clock3,
  GraduationCap,
  Lightbulb,
  Rotate3d,
  Route,
  Home,
  Layers3,
  LineChart,
  Loader2,
  LockKeyhole,
  Maximize2,
  Sigma,
  Atom,
  Bookmark,
  Minimize2,
  Orbit,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sparkles,
  Target,
  Timer,
} from "lucide-react";

import {
  bankQuestionsAction,
  checkSuiteQuestionAction,
  conceptMapAction,
  masterySetAction,
  revealSuitePartAction,
  rungQuestionsAction,
  type MasteryPick,
} from "@/app/(dashboard)/student/resources/suite-actions";
import { inView, REMARK_VIEWS, VIEW_WORDS, type RemarkView } from "@/lib/resources/remarks";
import { hasReveal } from "@/lib/resources/reveal";
import { GRADE_EVIDENCE_MARKS, type RungState } from "@/lib/resources/marking";
import type { ViewQuestion, ViewResult } from "@/lib/resources/questions";
import type { ViewConcept } from "@/lib/resources/concept-map";
import type { Dashboard, TopicView } from "@/lib/resources/suite-dashboard";
import type { BankLevel } from "@/lib/resources/levels";
import {
  BANK_SHORT_MAX_MARKS,
  bankSectionOf,
  labelsFor,
  mockSets,
  PAPER3_LINE,
  paperChipLabel,
  paperRules,
  type CourseLabels,
  type DpCourse,
  type MockSet,
} from "@/lib/resources/programme";
import { COMMAND_TERMS, commandTermsIn } from "@/lib/resources/review-plan";
import type { PaperKey } from "@/lib/resources/types";
import { profileFor } from "@/lib/resources/subjects";
import { yearLabel, yearsLabel } from "@/lib/resources/suite-tree";

import { QuestionCard, type PartAnswers, type PartTicks } from "../QuestionCard";
import { FloatingCalculator } from "../FloatingCalculator";
import { FormulaBooklet } from "../FormulaBooklet";
import { PeriodicTable } from "../PeriodicTable";
import { Powers } from "../Powers";
import { SubjectProvider } from "../SubjectContext";
import { GraphTool } from "../GraphTool";
import { MathsLab } from "../lab/MathsLab";
import { LevelGuide } from "./LevelGuide";
import { ANGLE_NAME, Bar, button, CRITERION_COLOUR, CriterionChip, Empty, ErrorNote, Eyebrow, Panel } from "./parts";
import { ListContext } from "./list-context";
import { MyListProvider, MyListTab, SaveButton, useDueCount } from "./MyList";
import { RemarkBar, RemarkSummary } from "./Remarks";
import { ConceptRoom } from "./ConceptRoom";
import { PracticeMaker } from "./PracticeMaker";
import { SetRunner } from "./SetRunner";
import { useStoredFlag } from "./use-stored-flag";

/**
 * The suite hub: one subject, four banks, one place. Home says where the
 * student stands and what to do next; the Question bank is browsable and
 * checked one question at a time; the Practice bank is a five-rung ladder per
 * topic; the Mastery bank builds 360° sets from either tree; Mock exams open
 * the full-screen exam room. The calculator floats over every tab (Alt+C).
 */

type Tab = "home" | "learn" | "bank" | "practice" | "mastery" | "p3" | "mocks" | "list";

const TABS: { key: Tab; label: string; icon: typeof Home }[] = [
  { key: "home", label: "Home", icon: Home },
  { key: "bank", label: "Question bank", icon: BookOpenCheck },
  { key: "practice", label: "Practice bank", icon: Layers3 },
  { key: "mastery", label: "Mastery bank", icon: Orbit },
  { key: "mocks", label: "Mock exams", icon: Timer },
  { key: "list", label: "My list", icon: Bookmark },
];

/** DP HL holders: the Paper 3 studio sits before Mock exams. */
const TABS_HL: typeof TABS = [...TABS.slice(0, 4), { key: "p3", label: "Paper 3 studio", icon: Target }, ...TABS.slice(4)];

/** Shown once the course has a Concept Room. */
const LEARN: (typeof TABS)[number] = { key: "learn", label: "Concept room", icon: Lightbulb };

type HubProps = { slug: string; title: string; dash: Dashboard; examPath: string };

export function SuiteHub(props: HubProps) {
  return (
    <MyListProvider slug={props.slug} list={props.dash.list} remarks={props.dash.remarks} writing={props.dash.writing}>
      <Hub {...props} />
    </MyListProvider>
  );
}

/** Full screen: the topic rail gives its column to the work and opens as a panel from the bar instead. */
const FullScreen = createContext<{ on: boolean; topics: boolean; setTopics: (open: boolean) => void }>({ on: false, topics: false, setTopics: () => undefined });
/** The tabs with a topic rail. */
const WITH_TOPICS: Tab[] = ["learn", "bank", "practice", "p3"];

/** Where a student is in a tab: the topic, and in the Concept Room the part being read (null at the top). */
type Place = { topic: string; part: string | null };
/** Tells the page where the student is now. Without `part` the part already kept for that topic stays. */
const KeepPlace = createContext<(topic: string, part?: string | null) => void>(() => undefined);
function useKeepPlace(topic: string | null) {
  const keep = useContext(KeepPlace);
  useEffect(() => {
    if (topic) keep(topic);
  }, [keep, topic]);
}
/** The last place in each tab of a course, kept on this device: a student comes back to it tomorrow too. */
type Places = Partial<Record<Tab, Place>>;
function savedPlaces(slug: string): Places {
  try {
    const all = JSON.parse(window.localStorage.getItem(`ibg_places_${slug}`) ?? "{}") as Record<string, Partial<Place> | null>;
    return Object.fromEntries(Object.entries(all).flatMap(([tab, p]) => (typeof p?.topic === "string" ? [[tab, { topic: p.topic, part: typeof p.part === "string" ? p.part : null }]] : [])));
  } catch {
    return {}; // private mode, or not ours: start at the first topic
  }
}
function savePlaces(slug: string, places: Places) {
  try {
    window.localStorage.setItem(`ibg_places_${slug}`, JSON.stringify(places));
  } catch {
    /* private mode: the address still has it */
  }
}
/** The address carries the place, so a refresh or a saved link opens there. */
function addressOf(tab: Tab, place: Place | null | undefined): URL {
  const url = new URL(window.location.href);
  url.searchParams.set("tab", tab);
  for (const key of ["topic", "part"] as const) {
    const value = place?.[key];
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  return url;
}

function Hub({ slug, title, dash, examPath }: HubProps) {
  const due = useDueCount();
  const [tab, setTabState] = useState<Tab>("home");
  const [focusTopic, setFocusTopic] = useState<string | null>(null);
  const [calc, setCalc] = useState(false);
  const toggleCalc = useCallback(() => setCalc((c) => !c), []);
  const [graph, setGraph] = useState(false);
  const toggleGraph = useCallback(() => setGraph((g) => !g), []);
  const [lab, setLab] = useState(false);
  const toggleLab = useCallback(() => setLab((l) => !l), []);
  const [formulae, setFormulae] = useState(false);
  const toggleFormulae = useCallback(() => setFormulae((f) => !f), []);
  const [table, setTable] = useState(false);
  const toggleTable = useCallback(() => setTable((t) => !t), []);
  const science = profileFor(dash.subject).science;
  const labels = useMemo(() => labelsFor(dash.programme, { subject: dash.subject, hl: dash.extended }), [dash.programme, dash.subject, dash.extended]);
  // Paper 3 is HL only: the studio shows for a DP holder of the HL (extended) tier.
  const studio = labels.dp && dash.extended;
  const taught = dash.topics.filter((t) => t.room).length;
  const tabs = useMemo(() => {
    const base = studio ? TABS_HL : TABS;
    return taught > 0 ? [base[0], LEARN, ...base.slice(1)] : base;
  }, [studio, taught]);
  // "Read this idea" under a wrong answer opens the room at that section.
  const [focusSection, setFocusSection] = useState<string | null>(null);
  // The last place in each tab, and the part to go back to in the one that opens.
  const places = useRef<Places>({});
  const [focusPart, setFocusPart] = useState<string | null>(null);
  // On a narrow screen the tab bar scrolls sideways: keep the open tab in view.
  const tabBar = useRef<HTMLElement>(null);
  useEffect(() => {
    tabBar.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [tab]);
  // Full screen: only the course is left on screen (no site menu, no page header, no topic rail). Esc closes the topics, then leaves it.
  const [focus, setFocus] = useState(false);
  const [topicsOpen, setTopicsOpen] = useState(false);
  const full = useMemo(() => ({ on: focus, topics: focus && topicsOpen, setTopics: setTopicsOpen }), [focus, topicsOpen]);
  const topicsButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const root = document.documentElement;
    if (focus) root.setAttribute("data-ibg-focus", "");
    else root.removeAttribute("data-ibg-focus");
    if (!focus) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !(event.target as HTMLElement | null)?.closest?.("[data-ibg-calc]")) {
        if (topicsOpen) {
          setTopicsOpen(false);
          topicsButton.current?.focus();
        } else setFocus(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      root.removeAttribute("data-ibg-focus");
    };
  }, [focus, topicsOpen]);

  useEffect(() => {
    const read = () => {
      const p = new URLSearchParams(window.location.search);
      const t = p.get("tab") as Tab | null;
      if (t && tabs.some((x) => x.key === t)) setTabState(t);
      // The old Solving tools tab: its calculator now floats over every tab.
      if ((t as string) === "tools") setCalc(true);
      const topic = p.get("topic");
      const part = p.get("part");
      // What this visit knows is newer than what was saved, and the address is newest of all.
      places.current = { ...savedPlaces(slug), ...places.current, ...(t && topic && { [t]: { topic, part } }) };
      const place = t ? places.current[t] : undefined;
      setFocusTopic(place?.topic ?? null);
      setFocusPart(place?.part ?? null);
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, [tabs, slug]);

  const setTab = useCallback((next: Tab, topic?: string | null, section?: string | null) => {
    setTabState(next);
    setFocusSection(section ?? null);
    setTopicsOpen(false);
    // No topic asked for: back to where the student was in that tab.
    if (topic) places.current[next] = { topic, part: section ?? null };
    const place = places.current[next];
    setFocusTopic(place?.topic ?? null);
    setFocusPart(topic ? null : (place?.part ?? null));
    window.history.pushState(null, "", addressOf(next, place));
    window.scrollTo({ top: 0 });
  }, []);
  const keepPlace = useCallback(
    (topic: string, part?: string | null) => {
      const was = places.current[tab];
      const place = { topic, part: part === undefined ? (was?.topic === topic ? was.part : null) : part };
      places.current[tab] = place;
      savePlaces(slug, places.current);
      const url = addressOf(tab, place);
      if (url.href !== window.location.href) window.history.replaceState(null, "", url);
    },
    [tab, slug],
  );

  const counts: Partial<Record<Tab, string>> = {
    bank: dash.totals.bank.toLocaleString("en"),
    ...(taught > 0 && { learn: String(taught) }),
    practice: `${dash.topics.length} topics`,
    mastery: "360°",
    mocks: String(dash.mocks.length),
    ...(due > 0 && { list: `${due} due` }),
    ...(studio && { p3: String(dash.topics.reduce((n, t) => n + (t.p3 ?? 0), 0)) }),
  };

  return (
    <SubjectProvider value={dash.subject}>
    <FullScreen.Provider value={full}>
    <KeepPlace.Provider value={keepPlace}>
    <div className="rs-soft rs-glass-page flex flex-col gap-5">
      <div className="sticky top-0 z-20 -mx-1 flex items-center gap-1 min-[2100px]:gap-2 rounded-2xl border border-white/80 bg-white/70 p-1.5 shadow-[0_8px_24px_-18px_rgba(28,71,168,.6)] ring-1 ring-[#2f7bff]/12 backdrop-blur-xl backdrop-saturate-150">
        {focus && WITH_TOPICS.includes(tab) && (
          <button
            ref={topicsButton}
            type="button"
            onClick={() => setTopicsOpen((o) => !o)}
            aria-expanded={topicsOpen}
            aria-haspopup="dialog"
            className="flex shrink-0 items-center gap-2 rounded-xl border border-[#d5deeb] bg-white px-3 py-2 text-sm font-semibold text-[#0f2350] hover:bg-[#f0f4fa]"
          >
            <PanelLeftOpen aria-hidden className="size-4" /> Topics
          </button>
        )}
        <nav ref={tabBar} aria-label={`${title} sections`} className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map(({ key, label, icon: Icon }) => {
            const on = tab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                aria-current={on ? "page" : undefined}
                className={`flex shrink-0 items-center gap-2 rounded-xl px-2 py-2 text-sm font-semibold transition-colors min-[2100px]:px-3 ${on ? "rs-glass-on" : "text-[#41506b] hover:bg-[#f0f4fa]"}`}
              >
                <Icon aria-hidden className={`hidden size-4 min-[2100px]:block ${on ? "text-[#1c47a8]" : "text-[#7a88a3]"}`} />
                <span className="whitespace-nowrap">{label}</span>
                {counts[key] && <span className={`hidden rounded-md px-1.5 font-mono ${key === "list" ? "inline" : "min-[2100px]:inline"} text-[11px] ${on ? "bg-white/70 text-[#14397f]" : "bg-[#eef2f8] text-[#5d6b85]"}`}>{counts[key]}</span>}
              </button>
            );
          })}
        </nav>
        <button
          type="button"
          onClick={() => {
            setTopicsOpen(false);
            setFocus((f) => !f);
          }}
          aria-pressed={focus}
          title={focus ? "Exit full screen (Esc)" : "Full screen: hide the menus, keep only the course"}
          className={`flex shrink-0 items-center gap-2 rounded-xl px-2 py-2 text-sm font-semibold transition-colors min-[2100px]:px-3 ${focus ? "rs-glass-on" : "text-[#41506b] hover:bg-[#f0f4fa]"}`}
        >
          {focus ? <Minimize2 aria-hidden className="size-4" /> : <Maximize2 aria-hidden className="size-4 text-[#7a88a3]" />}
          {/* The way back is always in words, never only an icon. */}
          <span className={focus ? "whitespace-nowrap" : "sr-only whitespace-nowrap min-[2100px]:not-sr-only"}>
            {focus ? (
              <>
                Exit<span className="max-sm:sr-only"> full screen</span>
              </>
            ) : (
              "Full screen"
            )}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setCalc((c) => !c)}
          aria-pressed={calc}
          title="Calculator"
          className={`flex shrink-0 items-center gap-2 rounded-xl px-2 py-2 text-sm font-semibold transition-colors min-[2100px]:px-3 ${calc ? "bg-[#fff3e6] text-[#b25a05] ring-1 ring-[#f6b26b]" : "text-[#41506b] hover:bg-[#f0f4fa]"}`}
        >
          <Calculator aria-hidden className={`size-4 ${calc ? "text-[#dd7006]" : "text-[#7a88a3]"}`} />
          <span className="sr-only whitespace-nowrap min-[2100px]:not-sr-only">Calculator</span>
        </button>
        <button
          type="button"
          onClick={toggleGraph}
          aria-pressed={graph}
          title="Graph (Alt+G)"
          className={`flex shrink-0 items-center gap-2 rounded-xl px-2 py-2 text-sm font-semibold transition-colors min-[2100px]:px-3 ${graph ? "bg-[#eef4ff] text-[#1c47a8] ring-1 ring-[#9db8ea]" : "text-[#41506b] hover:bg-[#f0f4fa]"}`}
        >
          <LineChart aria-hidden className={`size-4 ${graph ? "text-[#1c47a8]" : "text-[#7a88a3]"}`} />
          <span className="sr-only whitespace-nowrap min-[2100px]:not-sr-only">Graph</span>
        </button>
        {!profileFor(dash.subject).science && (
        <button
          type="button"
          onClick={toggleLab}
          aria-pressed={lab}
          title="Maths lab: 3D, unit circle, complex numbers (Alt+L)"
          className={`flex shrink-0 items-center gap-2 rounded-xl px-2 py-2 text-sm font-semibold transition-colors min-[2100px]:px-3 ${lab ? "bg-[#eef4ff] text-[#1c47a8] ring-1 ring-[#9db8ea]" : "text-[#41506b] hover:bg-[#f0f4fa]"}`}
        >
          <Rotate3d aria-hidden className={`size-4 ${lab ? "text-[#1c47a8]" : "text-[#7a88a3]"}`} />
          <span className="sr-only whitespace-nowrap min-[2100px]:not-sr-only">Maths lab</span>
        </button>
        )}
        {!profileFor(dash.subject).science && (
        <button
          type="button"
          onClick={toggleFormulae}
          aria-pressed={formulae}
          title="Formula booklet (Alt+B)"
          className={`flex shrink-0 items-center gap-2 rounded-xl px-2 py-2 text-sm font-semibold transition-colors min-[2100px]:px-3 ${formulae ? "bg-[#eef4ff] text-[#1c47a8] ring-1 ring-[#9db8ea]" : "text-[#41506b] hover:bg-[#f0f4fa]"}`}
        >
          <Sigma aria-hidden className={`size-4 ${formulae ? "text-[#1c47a8]" : "text-[#7a88a3]"}`} />
          <span className="sr-only whitespace-nowrap min-[2100px]:not-sr-only">Formulae</span>
        </button>
        )}
        {science && (
          <button
            type="button"
            onClick={toggleTable}
            aria-pressed={table}
            title="Periodic table (Alt+P)"
            className={`flex shrink-0 items-center gap-2 rounded-xl px-2 py-2 text-sm font-semibold transition-colors min-[2100px]:px-3 ${table ? "bg-[#eef4ff] text-[#1c47a8] ring-1 ring-[#9db8ea]" : "text-[#41506b] hover:bg-[#f0f4fa]"}`}
          >
            <Atom aria-hidden className={`size-4 ${table ? "text-[#1c47a8]" : "text-[#7a88a3]"}`} />
            <span className="sr-only whitespace-nowrap min-[2100px]:not-sr-only">Periodic table</span>
          </button>
        )}
        <Link href={`/tutors/?subject=${profileFor(dash.subject).tutorSubject}&programme=${labels.tutorProgramme}`} className="hidden shrink-0 items-center gap-1.5 rounded-xl px-2 py-2 text-sm font-semibold text-[#1c47a8] hover:bg-[#f0f4fa] xl:inline-flex">
          <GraduationCap aria-hidden className="size-4" /> <span className="hidden min-[2100px]:inline">Stuck?</span> Ask a tutor
        </Link>
      </div>

      <div className="min-w-0">
        {tab === "home" && due > 0 && (
          <Panel className="mb-6 flex flex-wrap items-center gap-4 p-5">
            <Bookmark aria-hidden className="size-5 text-[#dd7006]" />
            <p className="min-w-0 flex-1 font-semibold text-[#0b1530]">{due === 1 ? "1 thing on your list is ready to review." : `${due} things on your list are ready to review.`}</p>
            <button type="button" className={button.glass} onClick={() => setTab("list")}>
              Review now
            </button>
          </Panel>
        )}
        {tab === "list" && <MyListTab openTopic={(path) => setTab("bank", path)} openNotes={(path, section) => setTab("learn", path, section)} />}
        {tab === "home" && <HomeTab dash={dash} setTab={setTab} labels={labels} />}
        {tab === "learn" && taught > 0 && <LearnTab slug={slug} dash={dash} initialTopic={focusTopic} section={focusSection} part={focusPart} labels={labels} setTab={setTab} />}
        {tab === "bank" && <BankTab slug={slug} dash={dash} initialTopic={focusTopic} labels={labels} readIdea={(path, section) => setTab("learn", path, section)} />}
        {tab === "practice" && <PracticeTab slug={slug} dash={dash} initialTopic={focusTopic} labels={labels} />}
        {tab === "mastery" && <MasteryTab slug={slug} dash={dash} labels={labels} />}
        {tab === "p3" && studio && <Paper3Tab slug={slug} dash={dash} examPath={examPath} labels={labels} initialTopic={focusTopic} />}
        {tab === "mocks" && <MocksTab dash={dash} examPath={examPath} labels={labels} />}
      </div>
      <FloatingCalculator open={calc} onClose={() => setCalc(false)} onToggle={toggleCalc} />
      <GraphTool open={graph} onClose={() => setGraph(false)} onToggle={toggleGraph} />
      {!profileFor(dash.subject).science && <MathsLab open={lab} onClose={() => setLab(false)} onToggle={toggleLab} />}
      {!profileFor(dash.subject).science && <FormulaBooklet open={formulae} onClose={() => setFormulae(false)} onToggle={toggleFormulae} course={labels.dp ? (dash.course ?? "AA") : null} />}
      {science && <PeriodicTable open={table} onClose={() => setTable(false)} onToggle={toggleTable} />}
    </div>
    </KeepPlace.Provider>
    </FullScreen.Provider>
    </SubjectProvider>
  );
}

/* ── Home ─────────────────────────────────────────────────────────── */

function HomeTab({ dash, setTab, labels }: { dash: Dashboard; setTab: (t: Tab, topic?: string | null) => void; labels: CourseLabels }) {
  const weeks = dash.weeksToExam;
  const measured = dash.criteria.filter((c) => c.max > 0);
  const weakest = [...measured].sort((a, b) => a.got / a.max - b.got / b.max)[0];
  // Same tier, other year: "Add MYP 5". A Standard holder is also offered Extended for the years they hold.
  const tier = dash.extended ? "extended" : "standard";
  const missing = dash.family.filter((f) => !f.held && f.status === "published" && f.tier === tier && f.years.some((y) => !dash.years.includes(y)));
  const upgrades = dash.extended ? [] : dash.family.filter((f) => !f.held && f.status === "published" && f.tier === "extended" && dash.years.every((y) => f.years.includes(y)));
  const upgrade = upgrades.sort((a, b) => a.years.length - b.years.length)[0];

  return (
    <div className="flex flex-col gap-6">
      <section className="rs-glass-band relative overflow-hidden rounded-2xl border border-[#2f7bff]/25 shadow-[0_18px_40px_-28px_rgba(28,71,168,.6)]">
        <div className="relative grid gap-6 p-6 sm:p-8 md:grid-cols-[minmax(0,1fr)_auto]">
          <div>
            <p className="text-sm font-bold text-[#7a3c03]">{dash.next ? "Your next step" : "Welcome"}</p>
            <h2 className="mt-2 font-['Plus_Jakarta_Sans',sans-serif] text-3xl font-extrabold tracking-tight">{dash.next?.title ?? "Your course is being prepared"}</h2>
            <p className="mt-2 max-w-xl text-[#41506b]">{dash.next?.why ?? "Questions are being added topic by topic."}</p>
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
              <p className="text-sm text-[#41506b]">{`weeks to ${labels.examWindow}`}</p>
            </div>
            <div>
              <p className="text-3xl font-extrabold">{dash.totals.done}</p>
              <p className="text-sm text-[#41506b]">questions tried</p>
            </div>
          </div>
        </div>
      </section>

      <RemarkSummary onOpen={() => setTab("list")} />

      <section aria-labelledby="crit-h">
        <div className="mb-3 flex items-end justify-between gap-3">
          <h3 id="crit-h" className="text-lg font-bold text-[#0b1530]">
            {`Where you stand, by ${labels.objectiveWord}`}
          </h3>
          {weakest && <p className="text-sm text-[#41506b]">{`Weakest: ${labels.objectiveTitle(weakest.key)}`}</p>}
        </div>
        {!labels.dp && <GradeEstimate dash={dash} />}
        <div className={`grid gap-3 sm:grid-cols-2 ${dash.criteria.length > 4 ? "xl:grid-cols-3" : "xl:grid-cols-4"}`}>
          {dash.criteria.map((c) => (
            <Panel key={c.key} className="p-4">
              <div className="flex items-center justify-between">
                <CriterionChip k={c.key} />
                <span className="font-mono text-xs text-[#5d6b85]">{c.max ? `${c.got}/${c.max}` : "Not yet"}</span>
              </div>
              <p className="mt-2 font-semibold leading-snug text-[#0b1530]">{c.name}</p>
              <p className="mt-1 text-sm" style={{ color: CRITERION_COLOUR[c.key] }}>
                {c.level !== null
                  ? `About ${c.level} out of 8 · band ${c.band}`
                  : labels.dp && c.max
                    ? `${Math.round((c.got / c.max) * 100)}% of the marks so far`
                    : "Answer a few questions to see your level"}
              </p>
              <div className="mt-3">
                <Bar value={c.max ? c.got / c.max : 0} colour={CRITERION_COLOUR[c.key]} label={`${labels.objectiveTitle(c.key)} progress`} />
              </div>
            </Panel>
          ))}
        </div>
        {!labels.dp && (
          <div className="mt-4">
            <LevelGuide rows={dash.criteria} profile={profileFor(dash.subject)} />
          </div>
        )}
      </section>

      {dash.split && <TierSplit split={dash.split} labels={labels} />}

      <section aria-label="Banks" className="grid gap-3 sm:grid-cols-2">
        {[
          { t: "bank" as Tab, icon: BookOpenCheck, name: "Question bank", line: `${dash.totals.bank} questions, checked one at a time with worked solutions.` },
          { t: "practice" as Tab, icon: Layers3, name: "Practice bank", line: labels.ladderLine },
          { t: "mastery" as Tab, icon: Orbit, name: "Mastery bank", line: "360°: six angles on every skill. Pick by content or by skill." },
          { t: "mocks" as Tab, icon: Timer, name: "Mock exams", line: labels.mocksLine },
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

      {upgrade && labels.dp && (
        <Panel className="flex flex-wrap items-center gap-4 p-5">
          <GraduationCap aria-hidden className="size-5 text-[#1c47a8]" />
          <p className="min-w-0 flex-1 text-[#0b1530]">
            You study <b>SL</b>. Taking HL? <b>{upgrade.title.split(":")[0]}</b> adds the AHL topics, Paper 3 and the Paper 3 studio, the Final Boss level and the HL mocks. Your progress carries over.
          </p>
          <Link href={`/student/resources/${upgrade.slug}/`} className={button.quiet}>
            See HL
          </Link>
        </Panel>
      )}

      {upgrade && !labels.dp && (
        <Panel className="flex flex-wrap items-center gap-4 p-5">
          <GraduationCap aria-hidden className="size-5 text-[#1c47a8]" />
          <p className="min-w-0 flex-1 text-[#0b1530]">
            You study <b>Standard</b>. Moving to Extended, or aiming for DP Maths AA? <b>{upgrade.title.split(":")[0]}</b> adds the Extended-only topics
            (surds, quadratics, functions, logarithms, sine and cosine rules, vectors, conditional probability), their questions and the Extended mocks. Your progress carries over.
          </p>
          <Link href={`/student/resources/${upgrade.slug}/`} className={button.quiet}>
            See Extended
          </Link>
        </Panel>
      )}
    </div>
  );
}


/**
 * MYP: the estimated grade 1–7 from the four criterion levels, as a school adds them up (out of 32),
 * or what is still needed before there is one.
 */
function GradeEstimate({ dash }: { dash: Dashboard }) {
  if (!dash.grade) {
    return (
      <p className="mb-3 text-sm text-[#5d6b85]">
        {`Your estimated MYP grade (1–7) appears once each of the four criteria has at least ${GRADE_EVIDENCE_MARKS} marks of work.`}
      </p>
    );
  }
  const { grade, total, levels } = dash.grade;
  return (
    <Panel className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 p-4">
      <div className="flex items-baseline gap-2">
        <span className="text-sm font-semibold text-[#41506b]">Estimated MYP grade</span>
        <span className="text-3xl font-extrabold text-[#0f2350]">{grade}</span>
        <span className="text-sm text-[#5d6b85]">of 7</span>
      </div>
      <p className="font-mono text-sm text-[#41506b]">
        {`${Object.entries(levels)
          .map(([k, v]) => `${k} ${v}`)
          .join(" + ")} = ${total} of 32`}
      </p>
      <p className="min-w-0 basis-full text-xs text-[#5d6b85]">
        An estimate from your recent work, using the IB grade boundaries. Your teacher and the IB award each level by best fit against the criterion descriptors.
      </p>
    </Panel>
  );
}

/**
 * Extended / HL holders: the shared (Standard / SL) part of the course and the rest, side by side,
 * so a student sees at a glance which part needs the work.
 */
function TierSplit({ split, labels }: { split: NonNullable<Dashboard["split"]>; labels: CourseLabels }) {
  const lower = labels.tiers.standard;
  const higher = labels.dp ? "AHL" : labels.tiers.extended;
  const share = (n: number, of: number) => (of > 0 ? n / of : null);
  const sides = [
    { key: "lower", name: `${lower} part`, about: labels.dp ? "The SL topics: on every HL paper too." : "The Standard topics: on every Extended paper too.", p: split.lower, colour: "#1c47a8" },
    { key: "higher", name: `${higher} part`, about: labels.dp ? "The AHL topics and Paper 3." : "The Extended-only topics and questions.", p: split.higher, colour: "#dd7006" },
  ];
  return (
    <section aria-labelledby="split-h">
      <h3 id="split-h" className="mb-3 text-lg font-bold text-[#0b1530]">
        {`Where you stand: ${lower} and ${higher}`}
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {sides.map(({ key, name, about, p, colour }) => {
          const rows = [
            { label: "Question bank", n: p.bank.done, of: p.bank.total, unit: "questions tried" },
            { label: "Practice ladder", n: p.ladder.passed, of: p.ladder.total, unit: "rungs passed" },
            { label: "Mastery", n: p.mastery.mastered, of: p.mastery.total, unit: "sets mastered" },
          ].filter((r) => r.of > 0);
          const parts = rows.map((r) => share(r.n, r.of) ?? 0);
          const overall = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0;
          return (
            <Panel key={key} className="p-4">
              <div className="flex items-baseline justify-between gap-3">
                <p className="font-bold text-[#0b1530]">{name}</p>
                <p className="font-mono text-sm font-bold" style={{ color: colour }}>{`${Math.round(overall * 100)}% done`}</p>
              </div>
              <p className="text-sm text-[#5d6b85]">{about}</p>
              <ul className="mt-3 flex flex-col gap-2.5">
                {rows.map((r) => (
                  <li key={r.label}>
                    <div className="mb-1 flex justify-between gap-2 text-sm">
                      <span className="text-[#0b1530]">{r.label}</span>
                      <span className="font-mono text-xs text-[#5d6b85]">{`${r.n.toLocaleString("en")} of ${r.of.toLocaleString("en")} ${r.unit}`}</span>
                    </div>
                    <Bar value={share(r.n, r.of) ?? 0} colour={colour} label={`${name}: ${r.label}`} />
                  </li>
                ))}
              </ul>
            </Panel>
          );
        })}
      </div>
    </section>
  );
}

/* ── Topic picker shared by bank and practice ──────────────────────── */

/** The two-column layout of the bank and the ladder: the topic rail (full or slim) and the work. */
function TopicLayout({
  topics,
  current,
  onPick,
  meta,
  children,
  badge = "EXT",
  lower,
  bare = false,
}: {
  topics: TopicView[];
  current: string | null;
  onPick: (path: string) => void;
  meta: (t: TopicView) => string;
  children: React.ReactNode;
  /** The tag on extended-only topics: "EXT" (MYP Extended), "HL" (DP). */
  badge?: string;
  /** Extended / HL holders: the "SL topics only" / "Standard topics only" switch. */
  lower?: LowerSwitch;
  /** The work has its own way of moving about and wants the width: no topic list beside it. */
  bare?: boolean;
}) {
  const [slim, setSlim] = useStoredFlag("ibg_topics_small");
  const now = topics.find((t) => t.path === current);
  const full = useContext(FullScreen);
  // Another topic opens at its start, not as far down as the last one was read. On a phone that is below the list.
  const work = useRef<HTMLDivElement>(null);
  const last = useRef(current);
  useEffect(() => {
    if (last.current === current) return;
    last.current = current;
    // Near the start it is set too: that also stops a scroll that is still running to the old place.
    const top = work.current?.getBoundingClientRect().top ?? 0;
    if (top < 120 || top > window.innerHeight / 2) work.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
  }, [current]);
  return (
    // One tree for both views: going full screen moves nothing, so a half-typed answer or an open hint stays.
    <div className={`grid items-start gap-5 ${full.on || bare ? "grid-cols-[minmax(0,1fr)]" : slim ? "lg:grid-cols-[3rem_minmax(0,1fr)]" : "lg:grid-cols-[17rem_minmax(0,1fr)]"}`}>
      {full.on ? (
        full.topics && (
          <div className="fixed inset-0 z-40">
            <div aria-hidden className="absolute inset-0 bg-[#0b1530]/40" onClick={() => full.setTopics(false)} />
            <div role="dialog" aria-modal="true" aria-label="Topics" className="absolute inset-y-0 left-0 flex w-[min(22rem,88vw)] flex-col bg-white shadow-2xl">
              <div className="flex items-center justify-between gap-3 border-b border-[#e3eaf3] px-4 py-3">
                <p className="font-bold text-[#0b1530]">Topics</p>
                <button type="button" autoFocus onClick={() => full.setTopics(false)} aria-label="Close the topics" className="grid size-9 place-items-center rounded-lg text-[#5d6b85] hover:bg-[#f0f4fa]">
                  <PanelLeftClose aria-hidden className="size-5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-3">
                <TopicList
                  topics={topics}
                  current={current}
                  onPick={(path) => {
                    onPick(path);
                    full.setTopics(false);
                  }}
                  meta={meta}
                  badge={badge}
                  lower={lower}
                />
              </div>
            </div>
          </div>
        )
      ) : bare ? null : slim ? (
        <button
          type="button"
          onClick={() => setSlim(false)}
          title="Show the topics"
          aria-label={`Show the topics. Now: ${now?.title ?? "none"}`}
          className="hidden flex-col items-center gap-3 rounded-2xl border border-[#e3eaf3] bg-white py-3 text-[#41506b] shadow-[0_1px_3px_rgba(11,21,48,.06)] hover:bg-[#f4f8fe] lg:sticky lg:top-[4.5rem] lg:flex"
        >
          <PanelLeftOpen aria-hidden className="size-5" />
          <span className="font-mono text-[11px] font-bold uppercase tracking-[0.14em] [writing-mode:vertical-rl]">Topics · {topics.length}</span>
        </button>
      ) : (
        <Panel className="p-3 lg:sticky lg:top-[4.5rem] lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
          <TopicList topics={topics} current={current} onPick={onPick} meta={meta} onSlim={() => setSlim(true)} badge={badge} lower={lower} />
        </Panel>
      )}
      {/* On small screens the rail is always the full list, above the work. */}
      {slim && !full.on && !bare && (
        <Panel className="p-3 lg:hidden">
          <TopicList topics={topics} current={current} onPick={onPick} meta={meta} badge={badge} lower={lower} />
        </Panel>
      )}
      {/* As tall as the screen from the first moment, so the start can be reached while a topic still loads. */}
      <div ref={work} data-work className="flex min-h-screen min-w-0 scroll-mt-20 flex-col gap-4">
        {children}
      </div>
    </div>
  );
}

/** The lower-tier switch: on, the topic list and the bank keep only the Standard / SL part of the course. */
type LowerSwitch = { label: string; on: boolean; set: (on: boolean) => void };

function TopicList({
  topics,
  current,
  onPick,
  meta,
  onSlim,
  badge,
  lower,
}: {
  topics: TopicView[];
  current: string | null;
  onPick: (path: string) => void;
  meta: (t: TopicView) => string;
  onSlim?: () => void;
  badge: string;
  lower?: LowerSwitch;
}) {
  const [q, setQ] = useState("");
  const words = q.trim().toLowerCase();
  const shown = words ? topics.filter((t) => `${t.title} ${t.branch}`.toLowerCase().includes(words)) : topics;
  const branches = [...new Set(shown.map((t) => t.branch))];
  return (
    <div className="flex flex-col gap-3">
      {/* The rail scrolls on its own: the search and the "hide" button stay in view (the negative margins and top cover the panel's padding). */}
      <div className="flex items-center gap-1.5 lg:sticky lg:-top-3 lg:z-10 lg:-mx-3 lg:-mt-3 lg:bg-white lg:px-3 lg:pt-3 lg:pb-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-[#e3eaf3] bg-[#f8fafd] px-2.5 py-1.5 focus-within:border-[#1c47a8]">
          <Search aria-hidden className="size-3.5 shrink-0 text-[#7a88a3]" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Find a topic (${topics.length})`}
            aria-label="Find a topic"
            className="min-w-0 flex-1 bg-transparent text-sm text-[#0b1530] outline-none placeholder:text-[#7a88a3]"
          />
        </label>
        {onSlim && (
          <button type="button" onClick={onSlim} title="Hide the topics" aria-label="Hide the topics" className="hidden size-8 shrink-0 place-items-center rounded-lg text-[#5d6b85] hover:bg-[#f0f4fa] lg:grid">
            <PanelLeftClose aria-hidden className="size-4" />
          </button>
        )}
      </div>
      {lower && (
        <button
          type="button"
          aria-pressed={lower.on}
          onClick={() => lower.set(!lower.on)}
          title={lower.on ? "Show the whole course again" : `Keep only the ${lower.label} part of the course`}
          className={`self-start rounded-full px-3 py-1 text-xs font-semibold ${lower.on ? "rs-glass-on" : "bg-white text-[#41506b] ring-1 ring-[#e3eaf3]"}`}
        >
          {`${lower.label} topics only`}
        </button>
      )}
      {shown.length === 0 && <p className="px-1 text-sm text-[#5d6b85]">No topic matches “{q}”.</p>}
      {branches.map((b) => (
        <div key={b}>
          <Eyebrow>{b}</Eyebrow>
          <ul className="mt-2 flex flex-col gap-1">
            {shown
              .filter((t) => t.branch === b)
              .map((t) => (
                <li key={t.path}>
                  <button
                    type="button"
                    onClick={() => onPick(t.path)}
                    aria-current={current === t.path ? "true" : undefined}
                    className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm leading-snug transition-colors ${current === t.path ? "bg-[#edf2fb] font-bold text-[#0f2350]" : "text-[#0b1530] hover:bg-[#f4f8fe]"}`}
                  >
                    <span className="min-w-0 flex-1">{t.title}</span>
                    {t.extended && <span className="rounded bg-[#fff3e6] px-1.5 font-mono text-[10px] font-bold text-[#b25a05]">{badge}</span>}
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

/* ── Concept room ──────────────────────────────────────────────────── */

function LearnTab({ slug, dash, initialTopic, section, part, labels, setTab }: { slug: string; dash: Dashboard; initialTopic: string | null; section: string | null; part: string | null; labels: CourseLabels; setTab: (t: Tab, topic?: string | null) => void }) {
  const rooms = dash.topics.filter((t) => t.room);
  const [topic, setTopic] = useState<string>(rooms.some((t) => t.path === initialTopic) ? (initialTopic as string) : rooms[0].path);
  const [at, setAt] = useState(topic === initialTopic ? section : null);
  // Read once: later the student moves by themselves.
  const [resume, setResume] = useState(topic === initialTopic ? part : null);
  useKeepPlace(topic);
  const keep = useContext(KeepPlace);
  const onPart = useCallback((id: string | null) => keep(topic, id), [keep, topic]);
  const current = rooms.find((t) => t.path === topic) ?? rooms[0];
  // The map joins every topic of the course, so it is read once for all the rooms. Without it a room still opens.
  const [concepts, setConcepts] = useState<ViewConcept[]>([]);
  useEffect(() => {
    let latest = true;
    conceptMapAction(slug).then((res) => latest && res.ok && setConcepts(res.concepts), () => undefined);
    return () => {
      latest = false;
    };
  }, [slug]);
  const [onPath, setOnPath] = useState(false);
  const open = (path: string, part: string | null) => {
    setTopic(path);
    setAt(part);
    setResume(null);
  };
  return (
    <TopicLayout topics={rooms} current={current.path} onPick={(path) => open(path, null)} meta={() => ""} badge={labels.tiers.badge} bare={onPath}>
      <ConceptRoom key={current.path} slug={slug} topic={current} section={at} resume={resume} onPart={onPart} labels={labels} go={setTab} concepts={concepts} topics={dash.topics} read={open} onPath={setOnPath} />
    </TopicLayout>
  );
}

/* ── Question bank ─────────────────────────────────────────────────── */

/** A topic's bank on one exam paper; the whole bank for "all", or when the dashboard has no per-paper counts. */
function onPaperOf(t: TopicView, k: "all" | PaperKey): { total: number; done: number } {
  return k === "all" ? t.bank : (t.papers?.[k] ?? t.bank);
}

type MineView = "new" | RemarkView;

function BankTab({
  slug,
  dash,
  initialTopic,
  labels,
  paper,
  readIdea,
}: {
  slug: string;
  dash: Dashboard;
  initialTopic: string | null;
  labels: CourseLabels;
  /** Opens the topic's Concept Room, at the section that teaches a skill when one does. */
  readIdea?: (topic: string, section: string | null) => void;
  /** The Paper 3 studio: one paper's questions only, topics that have them. */
  paper?: "P3";
}) {
  // DP only: the exam paper is the bank's first choice (above the topics) and stays while the topic changes.
  const [onPaper, setOnPaper] = useState<"all" | PaperKey>("all");
  // AA Papers 1 and 2 only: Section A (short) or Section B (long) questions.
  const [onSection, setOnSection] = useState<"all" | "A" | "B">("all");
  const filterPapers = labels.dp && !paper ? labels.papers : [];
  const course: DpCourse | null = labels.dp ? dash.course : null;
  // Extended / HL holders may keep only the lower tier's part (the syllabus nests it): its topics, and its questions in shared topics.
  const [lowerOnly, setLowerOnly] = useStoredFlag("ibg_lower_only");
  const canLower = !paper && dash.extended && dash.topics.some((t) => t.extended) && dash.topics.some((t) => !t.extended && (t.lowerBank?.total ?? 0) > 0);
  const lowerOn = canLower && lowerOnly;
  const bankOf = (t: TopicView) => (lowerOn && t.lowerBank ? t.lowerBank : t.bank);
  const allBank = paper ? dash.topics.filter((t) => (t.p3 ?? 0) > 0) : dash.topics.filter((t) => (lowerOn ? !t.extended : true) && bankOf(t).total > 0);
  const withBank = paper || onPaper === "all" ? allBank : allBank.filter((t) => onPaperOf(t, onPaper).total > 0);
  const [picked, setTopic] = useState<string | null>(initialTopic && withBank.some((t) => t.path === initialTopic) ? initialTopic : (withBank[0]?.path ?? null));
  // When a switch hides the open topic, the first topic still shown opens instead.
  const topic = picked && withBank.some((t) => t.path === picked) ? picked : (withBank[0]?.path ?? null);
  useKeepPlace(topic);
  // Kept with the topic they belong to: while another topic loads, the old one's questions never stand under its name.
  const [bank, setBank] = useState<{ of: string; questions: ViewQuestion[]; marks: Record<string, { best: number; max: number; at: string }> } | null>(null);
  const wanted = `${paper ?? ""}|${topic}`;
  const questions = bank?.of === wanted ? bank.questions : null;
  const marksOf = (id: string) => (bank?.of === wanted ? (bank.marks[id] ?? null) : null);
  // "Struggling", "Will do", "Not tried yet"…: the questions are fixed when the filter is chosen, so one never vanishes while it is being answered.
  const own = useContext(ListContext);
  const [mine, setMine] = useState<{ of: string; view: MineView; ids: Set<string> } | null>(null);
  const mineOn = mine?.of === wanted ? mine : null;
  // The numbered list of questions: closed until asked for, so it never covers the page.
  const [numbers, setNumbers] = useState(false);
  const [answers, setAnswers] = useState<Record<string, PartAnswers>>({});
  const [ticks, setTicks] = useState<Record<string, PartTicks>>({});
  const [results, setResults] = useState<Record<string, ViewResult>>({});
  const [checking, setChecking] = useState<string | null>(null);
  const [criterion, setCriterion] = useState<string>("all");
  const [level, setLevel] = useState<string>("all");
  // DP only: by what the question asks.
  const [intent, setIntent] = useState<string>("all");
  // By command term: "Show that", "Justify"…
  const [term, setTerm] = useState<string>("all");
  const [error, setError] = useState<string | null>(null);
  // A trial: part of this topic stayed closed.
  const [notice, setNotice] = useState<string | null>(null);
  // "Try first, then see" (reveal.ts): on for this learner, parts done on paper, a reveal on its way, fair-use words per question.
  const [revealMode, setRevealMode] = useState(false);
  const [paperDone, setPaperDone] = useState<Record<string, Record<string, boolean>>>({});
  const [revealing, setRevealing] = useState<{ id: string; label: string } | null>(null);
  const [notes, setNotes] = useState<Record<string, string | null>>({});
  const [loading, start] = useTransition();

  useEffect(() => {
    if (!topic) return;
    let latest = true;
    start(async () => {
      setError(null);
      setNotice(null);
      const res = paper ? await bankQuestionsAction(slug, topic, paper) : await bankQuestionsAction(slug, topic);
      // Another topic was opened meanwhile: this answer is out of date.
      if (!latest) return;
      if (!res.ok) return setError(res.error);
      setBank({ of: `${paper ?? ""}|${topic}`, questions: res.questions, marks: res.marks ?? {} });
      setNotice(res.notice ?? null);
      setRevealMode(!!res.reveal);
    });
    return () => {
      latest = false;
    };
  }, [slug, topic, paper]);

  if (allBank.length === 0) {
    return paper ? (
      <Empty title="Paper 3 questions are being written">They appear here topic by topic as they are added.</Empty>
    ) : (
      <Empty title="The question bank is being filled">New topics are added every week.</Empty>
    );
  }
  const current = dash.topics.find((t) => t.path === topic);
  const levelsShown = labels.levels;
  const levelOf = labels.levelOf;
  const levelInfo = (key: string) => levelsShown.find((l) => l.key === key) ?? null;
  const sectioned = course === "AA" && (onPaper === "P1" || onPaper === "P2");
  const beforeMine = (questions ?? []).filter((q) => (onPaper === "all" || q.paper === onPaper) && !(lowerOn && q.extended));
  const inMine = (q: ViewQuestion, view: MineView) => {
    if (view === "new") return !marksOf(q.id) && !results[q.id];
    const r = own?.remarks.get(q.id);
    return !!r && inView(r, view);
  };
  const mineShown = (["new", ...REMARK_VIEWS] as const).map((view) => ({ view, n: beforeMine.filter((q) => inMine(q, view)).length })).filter((x) => x.n > 0 || x.view === mineOn?.view);
  const onThisPaper = mineOn ? beforeMine.filter((q) => mineOn.ids.has(q.id)) : beforeMine;
  const bySection = (k: "A" | "B") => onThisPaper.filter((q) => bankSectionOf(q.marks) === k);
  const byPaper = sectioned && onSection !== "all" ? bySection(onSection) : onThisPaper;
  // Section chips count what the question-type and AO filters let through, so a chip never promises questions the list will not show.
  const passesFilters = (q: (typeof onThisPaper)[number]) => (term === "all" || commandTermsIn(q.parts).some((t) => t === term)) && (intent === "all" || (q.intents ?? []).includes(intent)) && (criterion === "all" || q.criteria.includes(criterion));
  const byIntent = byPaper.filter((q) => intent === "all" || (q.intents ?? []).includes(intent));
  const beforeTerm = byIntent.filter((q) => criterion === "all" || q.criteria.includes(criterion));
  const termsOf = new Map((questions ?? []).map((q) => [q.id, commandTermsIn(q.parts)]));
  const withTerm = (t: string) => beforeTerm.filter((q) => (termsOf.get(q.id) as string[] | undefined)?.includes(t));
  // The chosen term stays listed when this topic has none, so the filter can always be seen and cleared.
  const filterTerms = COMMAND_TERMS.filter((t) => t === term || withTerm(t).length > 0);
  const byCriterion = term === "all" ? beforeTerm : withTerm(term);
  const shown = byCriterion.filter((q) => level === "all" || levelOf(q.difficulty) === level);
  // MYP: what each criterion chip would leave on the list, with the other filters as they are.
  const onCriterion = (key: string) =>
    byIntent.filter(
      (q) => (key === "all" || q.criteria.includes(key)) && (term === "all" || (termsOf.get(q.id) as string[] | undefined)?.includes(term)) && (level === "all" || levelOf(q.difficulty) === level),
    ).length;
  const perLevel = (key: string) => byCriterion.filter((q) => levelOf(q.difficulty) === key).length;
  const filterIntents = labels.dp ? labels.intents.filter((i) => byPaper.some((q) => (q.intents ?? []).includes(i.key))) : [];
  const chosenLevel = level === "all" ? null : levelInfo(level);

  const paperOf = (id: string) => Object.keys(paperDone[id] ?? {}).filter((label) => paperDone[id]?.[label]);
  const check = async (q: ViewQuestion) => {
    setChecking(q.id);
    const res = await checkSuiteQuestionAction(slug, q.id, answers[q.id] ?? {}, ticks[q.id], paperOf(q.id));
    setChecking(null);
    if (!res.ok) return setError(res.error);
    setResults((r) => ({ ...r, [q.id]: res.result }));
    setNotes((n) => ({ ...n, [q.id]: res.notice ?? null }));
  };
  const open = async (q: ViewQuestion, label: string, how: "stuck" | "full") => {
    setRevealing({ id: q.id, label });
    const res = await revealSuitePartAction(slug, q.id, { part: label, how, answers: answers[q.id] ?? {}, ticks: ticks[q.id] });
    setRevealing(null);
    if (!res.ok) return setNotes((n) => ({ ...n, [q.id]: res.error }));
    setResults((r) => ({ ...r, [q.id]: res.result }));
    setNotes((n) => ({ ...n, [q.id]: res.notice ?? null }));
  };

  const jump = (id: string) => document.getElementById(`q-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const stateOf = (q: ViewQuestion) => {
    const r = results[q.id];
    if (r) return r.got >= r.max ? "full" : r.got > 0 ? "part" : "none";
    return Object.values(answers[q.id] ?? {}).some((v) => v.trim()) ? "answered" : "new";
  };
  const DOT: Record<string, string> = {
    full: "bg-[#0f7a6e] text-white",
    part: "bg-[#f6b26b] text-[#0b1530]",
    none: "bg-[#d64545] text-white",
    answered: "bg-white text-[#1c47a8] ring-2 ring-[#1c47a8]",
    new: "bg-[#eef2f8] text-[#5d6b85]",
  };
  const marked = shown.filter((q) => results[q.id]);
  const got = marked.reduce((a, q) => a + results[q.id].got, 0);
  const max = marked.reduce((a, q) => a + results[q.id].max, 0);
  const chip = (on: boolean) => `rounded-full px-3 py-1 text-sm font-semibold ${on ? "rs-glass-on" : "bg-white text-[#41506b] ring-1 ring-[#e3eaf3]"}`;
  const pickPaper = (k: "all" | PaperKey) => {
    setOnPaper(k);
    if (!(course === "AA" && (k === "P1" || k === "P2"))) setOnSection("all");
    // Keep the topic when it has questions on that paper, else open the first topic that does.
    const then = k === "all" ? allBank : allBank.filter((t) => onPaperOf(t, k).total > 0);
    if (!then.some((t) => t.path === topic)) setTopic(then[0]?.path ?? null);
  };
  const paperTotal = (k: "all" | PaperKey) => allBank.reduce((n, t) => n + onPaperOf(t, k).total, 0);
  const paperBar = filterPapers.length > 0 && (
    <Panel className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <Eyebrow>Paper</Eyebrow>
      <div role="group" aria-label="Filter by paper" className="flex flex-wrap gap-1.5">
        {(["all", ...filterPapers] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={onPaper === k}
            title={k === "all" ? "Every paper" : `${paperRules(course, k).name}: ${paperRules(course, k).style}`}
            onClick={() => pickPaper(k)}
            className={chip(onPaper === k)}
          >
            {k === "all" ? "All papers" : paperChipLabel(course, k)}
            <span className={`ml-1.5 font-mono text-[11px] ${onPaper === k ? "text-[#2a4a8f]" : "text-[#7a88a3]"}`}>{paperTotal(k).toLocaleString("en")}</span>
          </button>
        ))}
      </div>
      <p className="min-w-0 flex-1 basis-64 text-sm text-[#5d6b85]">
        {onPaper === "all" ? "Pick a paper to practise only its questions, topic by topic." : paperRules(course, onPaper).about}
      </p>
    </Panel>
  );
  if (withBank.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        {paperBar}
        <Empty title={onPaper === "all" ? "The question bank is being filled" : `Paper ${onPaper.slice(1)} questions are being written`}>They appear here topic by topic as they are added.</Empty>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
    {paperBar}
    <TopicLayout
      topics={withBank}
      current={topic}
      onPick={setTopic}
      meta={(t) => {
        if (paper) return `${t.p3 ?? 0}`;
        const b = lowerOn && onPaper === "all" ? bankOf(t) : onPaperOf(t, onPaper);
        return `${b.done}/${b.total}`;
      }}
      badge={labels.tiers.badge}
      lower={canLower ? { label: labels.tiers.standard, on: lowerOnly, set: setLowerOnly } : undefined}
    >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Eyebrow>{paper ? "Paper 3 studio" : "Question bank"}{current?.year ? ` · ${yearLabel(current.year)}` : ""}</Eyebrow>
            <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">{current?.title}</h2>
            {current?.keyIdeas && <p className="text-[#41506b]"><Powers text={current.keyIdeas} /></p>}
            {current?.room && readIdea && (
              <button type="button" onClick={() => readIdea(current.path, null)} className={`${button.quiet} mr-2 mt-2`}>
                <Lightbulb aria-hidden className="size-4 text-[#dd7006]" /> Learn this topic first
              </button>
            )}
            {current && <span className="mt-2 inline-block"><SaveButton key={current.path} place={{ kind: "topic", ref: current.path, title: current.title, detail: "Topic" }} noun="topic" /></span>}
          </div>
          {labels.dp && (
            <div role="group" aria-label={`Filter by ${labels.objectiveWord}`} className="flex flex-wrap gap-1.5">
              {["all", ...labels.objectives.map((o) => o.key)].map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={criterion === k}
                  title={k === "all" ? `All ${labels.objectiveWords}` : `${labels.objectiveTitle(k)}: ${labels.objectives.find((o) => o.key === k)?.name}`}
                  onClick={() => setCriterion(k)}
                  className={chip(criterion === k)}
                >
                  {k === "all" ? "All" : k}
                </button>
              ))}
            </div>
          )}
        </div>
        {!labels.dp && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <p className="text-sm font-semibold text-[#41506b]">Criterion</p>
              <div role="group" aria-label="Filter by criterion" className="flex flex-wrap gap-1.5">
                {[{ key: "all", name: "All criteria" }, ...labels.objectives].map((o) => (
                  <button key={o.key} type="button" aria-pressed={criterion === o.key} onClick={() => setCriterion(o.key)} className={chip(criterion === o.key)}>
                    {o.key === "all" ? o.name : `${o.key}: ${o.name}`}{" "}
                    {questions && <span className={`ml-0.5 font-mono text-[11px] ${criterion === o.key ? "text-[#2a4a8f]" : "text-[#7a88a3]"}`}>{onCriterion(o.key)}</span>}
                  </button>
                ))}
              </div>
            </div>
            {criterion !== "all" && <LevelGuide key={criterion} rows={dash.criteria.filter((c) => c.key === criterion)} profile={profileFor(dash.subject)} />}
          </div>
        )}
        {questions && questions.length > 0 && (sectioned || filterIntents.length > 0 || filterTerms.length > 0) && (
          <div className="flex flex-wrap items-center gap-3">
            {sectioned && (
              <div role="group" aria-label="Filter by section" className="flex flex-wrap gap-1.5">
                {(["all", "A", "B"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={onSection === k}
                    title={
                      k === "all"
                        ? "Both sections"
                        : k === "A"
                          ? `Section A: short questions, up to ${BANK_SHORT_MAX_MARKS} marks`
                          : `Section B: long questions, more than ${BANK_SHORT_MAX_MARKS} marks`
                    }
                    onClick={() => setOnSection(k)}
                    className={chip(onSection === k)}
                  >
                    {k === "all" ? "Both sections" : k === "A" ? "Section A (short)" : "Section B (long)"}
                    <span className={`ml-1.5 font-mono text-[11px] ${onSection === k ? "text-[#2a4a8f]" : "text-[#7a88a3]"}`}>{k === "all" ? onThisPaper.filter(passesFilters).length : bySection(k).filter(passesFilters).length}</span>
                  </button>
                ))}
              </div>
            )}
            {filterIntents.length > 0 && (
              <label className="flex items-center gap-2 text-sm font-semibold text-[#41506b]">
                Question type
                <select value={intent} onChange={(e) => setIntent(e.target.value)} className="rounded-lg border border-[#cbd5e3] bg-white px-2 py-1 font-normal text-[#0b1530]">
                  <option value="all">Every type</option>
                  {filterIntents.map((i) => (
                    <option key={i.key} value={i.key}>
                      {i.name} ({byPaper.filter((q) => (q.intents ?? []).includes(i.key)).length})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {/* Only once there is something to tell apart: a remark, or a question already tried. */}
            {(mineOn || mineShown.some((x) => x.view !== "new" || x.n < beforeMine.length)) && (
              <label className="flex items-center gap-2 text-sm font-semibold text-[#41506b]">
                My remarks
                <select
                  value={mineOn?.view ?? "all"}
                  onChange={(e) => {
                    const view = e.target.value as MineView | "all";
                    setMine(view === "all" ? null : { of: wanted, view, ids: new Set((questions ?? []).filter((q) => inMine(q, view)).map((q) => q.id)) });
                  }}
                  className="rounded-lg border border-[#cbd5e3] bg-white px-2 py-1 font-normal text-[#0b1530]"
                >
                  <option value="all">Every question</option>
                  {mineShown.map(({ view, n }) => (
                    <option key={view} value={view}>
                      {`${view === "new" ? "Not tried yet" : VIEW_WORDS[view]} (${n})`}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {filterTerms.length > 0 && (
              <label className="flex items-center gap-2 text-sm font-semibold text-[#41506b]">
                Command term
                <select value={term} onChange={(e) => setTerm(e.target.value)} className="rounded-lg border border-[#cbd5e3] bg-white px-2 py-1 font-normal text-[#0b1530]">
                  <option value="all">Every term</option>
                  {filterTerms.map((t) => (
                    <option key={t} value={t}>
                      {t} ({withTerm(t).length})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        {questions && questions.length > 0 && (
          // The columns follow the room beside the topic list, not the screen, so a level's name never breaks inside a word.
          <div className="@container">
            <div
              role="group"
              aria-label="Filter by level"
              className={`grid grid-cols-2 gap-2 ${labels.dp ? (levelsShown.length > 6 ? "@xl:grid-cols-4 @min-[65rem]:grid-cols-8" : "@xl:grid-cols-4 @min-[57rem]:grid-cols-7") : "@xl:grid-cols-5"}`}
            >
              {["all", ...levelsShown.map((l) => l.key)].map((k) => {
                const on = level === k;
                const info = k === "all" ? null : levelInfo(k);
                const count = k === "all" ? byCriterion.length : perLevel(k);
                const extra = !!info?.top;
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={on}
                    title={info ? `${info.name} · ${info.band}: ${info.about}` : "Every level"}
                    onClick={() => setLevel(k)}
                    disabled={count === 0 && k !== "all"}
                    className={`flex flex-col items-start rounded-xl px-3 py-2 text-left transition-colors disabled:opacity-40 ${
                      on
                        ? extra
                          ? "bg-gradient-to-b from-[#fdf3d3] to-[#f8e3a6] text-[#5c4300] ring-2 ring-[#d4a537]"
                          : "rs-glass-on"
                        : extra
                          ? "bg-[#fff8e6] text-[#5c4300] ring-1 ring-[#e9cf86] hover:ring-[#d4a537]"
                          : "bg-white text-[#0b1530] ring-1 ring-[#e3eaf3] hover:ring-[#9fb3d9]"
                    }`}
                  >
                    <span className="flex w-full items-center justify-between gap-2 text-sm font-bold">
                      <span className="flex items-center gap-1 break-words">
                        {extra && <Sparkles aria-hidden className="size-3.5" />}
                        {info ? info.name : "All levels"}
                      </span>
                      <span className={`shrink-0 whitespace-nowrap font-mono text-xs ${on && !extra ? "text-[#2a4a8f]" : "text-[#5d6b85]"}`}>{count}</span>
                    </span>
                    <span className={`text-xs ${extra ? "text-[#7a5a00]" : on ? "text-[#2a4a8f]" : "text-[#5d6b85]"}`}>{info ? info.band : labels.levelRange}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {chosenLevel && <p className="-mt-2 text-sm text-[#41506b]">{chosenLevel.about}</p>}
        {error && <ErrorNote error={error} slug={slug} />}
        {notice && !error && <ErrorNote error={notice} slug={slug} tone="note" />}
        {loading && !questions && (
          <p className="flex items-center gap-2 text-[#41506b]">
            <Loader2 aria-hidden className="size-4 animate-spin" /> Loading questions
          </p>
        )}
        {questions && questions.length > 0 && shown.length === 0 && (
          <p className="rounded-xl bg-[#f4f7fb] px-4 py-3 text-[#41506b]">{`No questions match these filters in this topic yet. Try another level or ${labels.objectiveWord}.`}</p>
        )}
        {shown.length > 0 && (
          <nav aria-label="Jump to a question" className="sticky top-[4.25rem] z-10 rounded-xl border border-[#e3eaf3] bg-white/95 px-3 py-2 backdrop-blur">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <button
                type="button"
                aria-expanded={numbers}
                aria-controls="question-numbers"
                onClick={() => setNumbers(!numbers)}
                className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-sm font-semibold text-[#1c47a8] hover:bg-[#edf2fb] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8]"
              >
                <ChevronDown aria-hidden className={`size-4 transition-transform ${numbers ? "rotate-180" : ""}`} />
                {numbers ? "Hide question numbers" : "Go to a question"}
              </button>
              <span className="font-mono text-xs text-[#5d6b85]">
                {marked.length}/{shown.length} checked{max ? ` · ${got}/${max} marks` : ""}
              </span>
            </div>
            {/* Floats over the page: opening or closing it never moves the questions. */}
            <div id="question-numbers" hidden={!numbers} className="absolute inset-x-0 top-full mt-1 max-h-[45vh] overflow-y-auto rounded-xl border border-[#e3eaf3] bg-white p-3 shadow-[0_18px_40px_-20px_rgba(11,21,48,.45)]">
              <div className="flex flex-wrap gap-1.5 p-0.5">
                {(numbers ? shown : []).map((q, i) => {
                  const st = stateOf(q);
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        setNumbers(false);
                        jump(q.id);
                      }}
                      title={`Question ${i + 1} · ${{ full: "full marks", part: "some marks", none: "no marks yet", answered: "answered, not checked", new: "not tried" }[st]}`}
                      className={`grid size-7 place-items-center rounded-full font-mono text-[11px] font-bold transition-transform hover:scale-110 ${DOT[st]}`}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>
            </div>
          </nav>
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
                locked={!!results[q.id] && !hasReveal(results[q.id])}
                onCheck={() => check(q)}
                checking={checking === q.id}
                reveal={revealMode}
                paper={paperDone[q.id]}
                onPaper={revealMode ? (label, on) => setPaperDone((d) => ({ ...d, [q.id]: { ...d[q.id], [label]: on } })) : undefined}
                onStuck={revealMode ? (label) => open(q, label, "stuck") : undefined}
                onShowSolution={(label) => open(q, label, "full")}
                revealing={revealing?.id === q.id ? revealing.label : null}
                note={notes[q.id] ?? null}
                hints
                aside={
                  <span className="mb-2 flex flex-wrap items-center gap-1.5">
                    {levelInfo(levelOf(q.difficulty)) && <LevelChip level={levelInfo(levelOf(q.difficulty)) as BankLevel} />}
                    {labels.dp && q.paper && (
                      <span className="inline-flex items-center rounded-full bg-[#eef2f8] px-2 py-0.5 font-mono text-[11px] font-bold text-[#41506b]">
                        {paperChipLabel(course, q.paper as PaperKey)}
                        {course === "AA" && q.paper !== "P3" ? ` · Section ${bankSectionOf(q.marks)}` : ""}
                      </span>
                    )}
                    {q.criteria.map((k) => (
                      <CriterionChip key={k} k={k} />
                    ))}
                    <span className="ml-auto">
                      <SaveButton place={{ kind: "question", ref: q.id, topic, title: current?.title ?? "Question", detail: "Question bank" }} noun="question" />
                    </span>
                  </span>
                }
                reportSlug={slug}
                foot={<RemarkBar id={q.id} mark={marksOf(q.id)} result={results[q.id] ?? null} />}
              />
              {/* A slip points back to the part of the Concept Room that teaches it. */}
              {current?.room && readIdea && results[q.id] && stateOf(q) !== "full" && (
                <button type="button" onClick={() => readIdea(current.path, current.room?.[q.skillPath ?? ""] ?? null)} className={`${button.quiet} mt-2`}>
                  <Lightbulb aria-hidden className="size-4 text-[#dd7006]" /> Read the idea behind this question
                </button>
              )}
              {readIdea && current?.how?.[q.pattern ?? ""] && results[q.id] && stateOf(q) !== "full" && (
                <button type="button" onClick={() => readIdea(current.path, current.how?.[q.pattern ?? ""] ?? null)} className={`${button.quiet} mt-2 ml-2 max-sm:ml-0`}>
                  <Route aria-hidden className="size-4 text-[#1c47a8]" /> See how to solve this type
                </button>
              )}
            </li>
          ))}
        </ol>
    </TopicLayout>
    </div>
  );
}

const LEVEL_TONE: Record<BankLevel["tone"], string> = {
  extra: "bg-gradient-to-r from-[#0b1530] to-[#3a2a07] text-[#f3d27a]",
  hard: "bg-[#fde8e8] text-[#9b1c1c]",
  medium: "bg-[#fff1dc] text-[#8a4b00]",
  easy: "bg-[#e3f4ef] text-[#0b5e54]",
};

function LevelChip({ level }: { level: BankLevel }) {
  return (
    <span title={`${level.band}: ${level.about}`} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${LEVEL_TONE[level.tone]}`}>
      {level.top && <Sparkles aria-hidden className="size-3" />}
      {level.name}
    </span>
  );
}

/* ── Practice bank (the ladder) ────────────────────────────────────── */

function PracticeTab({ slug, dash, initialTopic, labels }: { slug: string; dash: Dashboard; initialTopic: string | null; labels: CourseLabels }) {
  const withLadder = dash.topics.filter((t) => t.ladder.total > 0);
  const [topic, setTopic] = useState<string | null>(initialTopic && withLadder.some((t) => t.path === initialTopic) ? initialTopic : (withLadder[0]?.path ?? null));
  useKeepPlace(topic);
  const [rungs, setRungs] = useState<Record<string, RungState[]>>(() => Object.fromEntries(dash.topics.map((t) => [t.path, t.ladder.rungs])));
  const [sitting, setSitting] = useState<{ rung: number; questions: ViewQuestion[]; notice: string | null; reveal: boolean } | null>(null);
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
      setSitting({ rung, questions: res.questions, notice: res.notice ?? null, reveal: !!res.reveal });
    });

  if (sitting && current) {
    return (
      <SetRunner
        slug={slug}
        kind="rung"
        topic={current.path}
        rung={sitting.rung}
        title={`${current.title} · Rung ${sitting.rung}`}
        subtitle={ladder.some((r) => r.rung === sitting.rung) ? labels.rungName(sitting.rung) : ""}
        questions={sitting.questions}
        onExit={() => setSitting(null)}
        onDone={(next) => next && setRungs((r) => ({ ...r, [current.path]: next }))}
        labels={labels}
        notice={sitting.notice}
        reveal={sitting.reveal}
      />
    );
  }

  return (
    <TopicLayout topics={withLadder} current={topic} onPick={setTopic} meta={(t) => `${(rungs[t.path] ?? []).filter((r) => r.passed).length}/5`} badge={labels.tiers.badge}>
        <div>
          <Eyebrow>Practice bank · the ladder</Eyebrow>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">{current?.title}</h2>
          <p className="text-[#41506b]">Each rung opens when you score 80% on the one below. Fail a rung and you see the solutions, then try again.</p>
        </div>
        {error && <ErrorNote error={error} slug={slug} />}
        <ol className="flex flex-col gap-3">
          {ladder.map((r) => (
            <li key={r.rung}>
              <Panel as="div" className={`flex flex-wrap items-center gap-4 p-4 ${r.open ? "" : "opacity-70"}`}>
                <span className={`grid size-11 shrink-0 place-items-center rounded-xl font-extrabold ${r.passed ? "bg-[#e8f5f3] text-[#0f7a6e]" : r.open ? "bg-[#edf2fb] text-[#1c47a8]" : "bg-[#f0f3f7] text-[#7a88a3]"}`}>
                  {r.rung}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-[#0b1530]">
                    Rung {r.rung}: {labels.rungName(r.rung)}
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
    </TopicLayout>
  );
}

/* ── Mastery bank (360°, two trees) ────────────────────────────────── */

function MasteryTab({ slug, dash, labels }: { slug: string; dash: Dashboard; labels: CourseLabels }) {
  const [tree, setTree] = useState<"content" | "skill">("content");
  const [picks, setPicks] = useState<Record<string, MasteryPick>>({});
  const [skills, setSkills] = useState<Set<string>>(new Set());
  const [size, setSize] = useState(12);
  const [set, setSet] = useState<ViewQuestion[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revealMode, setRevealMode] = useState(false);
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
      setNotice(res.notice ?? null);
      setRevealMode(!!res.reveal);
    });

  if (set) {
    return <SetRunner slug={slug} kind="mastery" title="Mastery set" subtitle={`${set.length} questions, every angle in turn`} questions={set} onExit={() => setSet(null)} labels={labels} notice={notice} reveal={revealMode} />;
  }

  const Dots = ({ angles }: { angles: string[] }) => (
    <span className="flex gap-0.5" aria-label={`${angles.length} of 6 angles`}>
      {Object.keys(ANGLE_NAME).map((a) => (
        <span key={a} title={labels.dp ? `${ANGLE_NAME[a]} · ${labels.angleObjective[a]}` : ANGLE_NAME[a]} className={`size-1.5 rounded-full ${angles.includes(a) ? "bg-[#0f7a6e]" : "bg-[#d6deea]"}`} />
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
                          <input type="checkbox" disabled={!s.total} checked={!!picks[key]} onChange={() => togglePick(key, { topic: t.path, section: s.key })} className="size-4 accent-[#2f7bff]" />
                          <span className="min-w-0 flex-1 text-sm font-semibold text-[#0b1530]"><Powers text={s.title} /></span>
                          <Dots angles={s.angles} />
                          <State total={s.total} tried={s.tried} share={s.share} mastered={s.mastered} />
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
                                      <input type="checkbox" checked={!!picks[uk]} onChange={() => togglePick(uk, { topic: t.path, section: u.key })} className="size-3.5 accent-[#2f7bff]" />
                                      <span className="min-w-0 flex-1 text-sm text-[#41506b]"><Powers text={u.title} /></span>
                                      <Dots angles={u.angles} />
                                      <State total={u.total} tried={u.tried} share={u.share} mastered={u.mastered} />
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
          {/* Skills with no questions in this course or tier are hidden, not shown as "Coming soon". */}
          {dash.skills
            .filter((k) => k.subs.some((s) => s.leaves.some((l) => l.total)))
            .map((k) => (
            <Panel key={k.slug} className="p-4">
              <p className="mb-2 font-bold text-[#0b1530]">{k.title}</p>
              {k.subs.filter((s) => s.leaves.some((l) => l.total)).map((s) => (
                <div key={s.slug} className="mb-2">
                  <p className="px-2 text-xs font-semibold uppercase tracking-wide text-[#5d6b85]"><Powers text={s.title} /></p>
                  {s.leaves.filter((l) => l.total).map((l) => (
                    <label key={l.path} className={`flex items-center gap-3 rounded-lg px-2 py-1 ${l.total ? "cursor-pointer hover:bg-[#f4f8fe]" : "opacity-60"}`}>
                      <input type="checkbox" disabled={!l.total} checked={skills.has(l.path)} onChange={() => toggleSkill(l.path)} className="size-3.5 accent-[#2f7bff]" />
                      <span className="min-w-0 flex-1 text-sm text-[#0b1530]"><Powers text={l.title} /></span>
                      <span className="font-mono text-[11px] text-[#5d6b85]">{l.total || ""}</span>
                      <State total={l.total} tried={l.tried} share={l.share} mastered={l.mastered} />
                    </label>
                  ))}
                </div>
              ))}
            </Panel>
          ))}
        </div>
      )}

      {error && <ErrorNote error={error} slug={slug} />}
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

/* ── Paper 3 studio (DP HL) ────────────────────────────────────────── */

function Paper3Tab({
  slug,
  dash,
  examPath,
  labels,
  initialTopic,
}: {
  slug: string;
  dash: Dashboard;
  examPath: string;
  labels: CourseLabels;
  initialTopic: string | null;
}) {
  const mocks = dash.mocks.filter((m) => m.paper === "P3");
  return (
    <div className="flex flex-col gap-5">
      <div>
        <Eyebrow>Paper 3 studio · HL</Eyebrow>
        <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">Extended problem solving</h2>
        <p className="max-w-2xl text-[#41506b]">{PAPER3_LINE}</p>
      </div>
      <BankTab slug={slug} dash={dash} initialTopic={initialTopic} labels={labels} paper="P3" />
      {mocks.length > 0 && (
        <section aria-labelledby="p3-mocks" className="flex flex-col gap-3">
          <h3 id="p3-mocks" className="text-lg font-bold text-[#0b1530]">
            Paper 3 mocks
          </h3>
          <MockGrid mocks={mocks.filter((m) => !m.elite)} examPath={examPath} allYears={labels.allYears} />
          {mocks.some((m) => m.elite) && <MockGrid mocks={mocks.filter((m) => m.elite)} examPath={examPath} allYears={labels.allYears} elite />}
        </section>
      )}
    </div>
  );
}

/* ── Mocks and tools ───────────────────────────────────────────────── */

function MocksTab({ dash, examPath, labels }: { dash: Dashboard; examPath: string; labels: CourseLabels }) {
  // DP: 25 sets of two or three papers each. One card per set, a row per paper; the filter keeps the sets that have that paper.
  const [onPaper, setOnPaper] = useState<"all" | PaperKey>("all");
  // MYP: full papers, one-criterion papers, one-year papers, Level up.
  const [mockKind, setMockKind] = useState<string>("all");
  const kinds = labels.dp ? [] : mockKinds(dash.mocks);
  const onThisPaper = dash.mocks.filter((m) => (onPaper === "all" || m.paper === onPaper) && (mockKind === "all" || mockKindOf(m) === mockKind));
  // Extended / HL holders also sit every Standard / SL paper: those come last, in their own group.
  const mocks = onThisPaper.filter((m) => !m.lower);
  const lower = onThisPaper.filter((m) => m.lower);
  const sets = labels.dp ? mockSets(mocks) : [];
  const lowerSets = labels.dp ? mockSets(lower) : [];
  const std = labels.tiers.standard;
  const ext = labels.tiers.extended;
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Eyebrow>Mock exams</Eyebrow>
        <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">Sit it like the real thing</h2>
        <p className="max-w-2xl text-[#41506b]">{labels.mocksIntro}</p>
      </div>
      <PracticeMaker dash={dash} examPath={examPath} labels={labels} />
      {dash.mocks.length === 0 && (
        <p role="status" className="max-w-2xl rounded-2xl bg-white p-5 text-[#41506b] ring-1 ring-[#e3eaf3]">
          Mock exams are coming soon. They are included in your course at no extra cost and will appear here as soon as they are ready.
        </p>
      )}
      {labels.dp && dash.mocks.length > 0 && (
        <div role="group" aria-label="Filter by paper" className="flex flex-wrap gap-1.5">
          {(["all", ...labels.papers] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={onPaper === k}
              onClick={() => setOnPaper(k)}
              className={`rounded-full px-3 py-1 text-sm font-semibold ${onPaper === k ? "rs-glass-on" : "bg-white text-[#41506b] ring-1 ring-[#e3eaf3]"}`}
            >
              {k === "all" ? "All papers" : `Paper ${k.slice(1)}`}
            </button>
          ))}
        </div>
      )}
      {kinds.length > 1 && (
        <div role="group" aria-label="Filter mock papers" className="flex flex-wrap gap-1.5">
          {[{ key: "all", name: "All papers", count: dash.mocks.length }, ...kinds].map((k) => (
            <button
              key={k.key}
              type="button"
              aria-pressed={mockKind === k.key}
              onClick={() => setMockKind(k.key)}
              className={`rounded-full px-3 py-1 text-sm font-semibold ${mockKind === k.key ? "rs-glass-on" : "bg-white text-[#41506b] ring-1 ring-[#e3eaf3]"}`}
            >
              {k.name}
              <span className={`ml-1.5 font-mono text-[11px] ${mockKind === k.key ? "text-[#2a4a8f]" : "text-[#7a88a3]"}`}>{k.count}</span>
            </button>
          ))}
        </div>
      )}
      {labels.dp ? (
        <MockSetGrid sets={sets.filter((s) => !s.elite)} examPath={examPath} course={dash.course} allYears={labels.allYears} />
      ) : (
        <MockGrid mocks={mocks.filter((m) => !m.elite)} examPath={examPath} allYears={labels.allYears} />
      )}
      {mocks.some((m) => m.elite) && (
        <section className="mt-4 flex flex-col gap-4 rounded-2xl border border-[#f0c674] bg-gradient-to-br from-[#fff8e6] to-[#fff] p-5 sm:p-6">
          <div>
            <p className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#b8860b] to-[#e0a82e] px-3 py-1 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-white">
              <Sparkles aria-hidden className="size-3.5" /> Level up · Elite
            </p>
            <h2 className="mt-2 font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">Papers beyond a 7</h2>
            <p className="max-w-2xl text-[#41506b]">{labels.eliteIntro}</p>
          </div>
          {labels.dp ? (
            <MockSetGrid sets={sets.filter((s) => s.elite)} examPath={examPath} course={dash.course} allYears={labels.allYears} elite />
          ) : (
            <MockGrid mocks={mocks.filter((m) => m.elite)} examPath={examPath} allYears={labels.allYears} elite />
          )}
        </section>
      )}
      {lower.length > 0 && (
        <section aria-labelledby="lower-mocks" className="mt-4 flex flex-col gap-4 rounded-2xl border border-[#e3eaf3] bg-[#f8fafd] p-5 sm:p-6">
          <div>
            <Eyebrow>{`Included with ${ext}`}</Eyebrow>
            <h2 id="lower-mocks" className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">
              {`${std} papers: extra practice`}
            </h2>
            <p className="max-w-2xl text-[#41506b]">
              {`Your ${ext} course includes every ${std} paper. They cover ${std} topics only${labels.dp ? " and are shorter than the HL papers" : ""}: good for warm-ups and for revising the part of the course ${std} and ${ext} share. Your ${ext} papers above stay your real exam practice.`}
            </p>
          </div>
          {labels.dp ? (
            <>
              <MockSetGrid sets={lowerSets.filter((s) => !s.elite)} examPath={examPath} course={dash.course} allYears={labels.allYears} />
              {lowerSets.some((s) => s.elite) && <MockSetGrid sets={lowerSets.filter((s) => s.elite)} examPath={examPath} course={dash.course} allYears={labels.allYears} elite />}
            </>
          ) : (
            <>
              <MockGrid mocks={lower.filter((m) => !m.elite)} examPath={examPath} allYears={labels.allYears} />
              {lower.some((m) => m.elite) && <MockGrid mocks={lower.filter((m) => m.elite)} examPath={examPath} allYears={labels.allYears} elite />}
            </>
          )}
        </section>
      )}
    </div>
  );
}

const MOCK_KINDS = [
  { key: "full", name: "Full papers" },
  { key: "criterion", name: "One or two criteria" },
  { key: "year", name: "End-of-year tests" },
  { key: "short", name: "Short papers" },
  { key: "elite", name: "Level up" },
] as const;

/** What sort of MYP paper a mock is: from its flags, its title ("Criterion B and D…"), then its length. */
function mockKindOf(m: Dashboard["mocks"][number]): string {
  if (m.elite) return "elite";
  if (/\bcriteri(?:on|a)\b/i.test(m.title) || /criterion/.test(m.key)) return "criterion";
  // Full papers are tagged with a year too (MYP 5), so length decides first.
  if (m.minutes >= 100) return "full";
  return m.year !== null ? "year" : "short";
}

function mockKinds(mocks: Dashboard["mocks"]) {
  return MOCK_KINDS.map((k) => ({ ...k, count: mocks.filter((m) => mockKindOf(m) === k.key).length })).filter((k) => k.count > 0);
}

/** A mock's best score so far, as a share of its marks; null before the first sitting. */
function bestOf(m: Dashboard["mocks"][number]): number | null {
  return m.attempts.reduce<number | null>((b, a) => (a.max ? Math.max(b ?? 0, a.score / a.max) : b), null);
}

/** DP: one card per mock set, a row per paper (Paper 1, Paper 2, Paper 3 for HL), each with its own way into the exam room. */
function MockSetGrid({
  sets,
  examPath,
  course,
  elite = false,
  allYears,
}: {
  sets: MockSet<Dashboard["mocks"][number]>[];
  examPath: string;
  course: DpCourse | null;
  elite?: boolean;
  allYears: string;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
      {sets.map((set) => {
        const year = set.papers.find((m) => m.year)?.year ?? null;
        const sat = set.papers.filter((m) => m.attempts.length > 0).length;
        return (
          <Panel key={set.key} as="article" className="flex flex-col p-5">
            <Eyebrow>
              {elite ? "Elite · " : ""}
              {year ? yearLabel(year) : allYears} · {set.papers.length === 1 ? "1 paper" : `${set.papers.length} papers`}
            </Eyebrow>
            <h3 className="mt-1 text-lg font-bold leading-snug text-[#0b1530]">{set.title}</h3>
            {sat > 0 && <p className="mt-0.5 text-sm text-[#41506b]">{`${sat} of ${set.papers.length} sat`}</p>}
            <ul aria-label={`${set.title} papers`} className="mt-3 flex flex-col divide-y divide-[#eef2f8] rounded-xl border border-[#e3eaf3]">
              {set.papers.map((m) => {
                const rules = m.paper ? paperRules(course, m.paper) : null;
                const name = rules?.name ?? m.title;
                const best = bestOf(m);
                const action = m.inProgress ? "Continue" : m.attempts.length ? "Sit again" : "Enter";
                return (
                  <li key={m.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-[#0b1530]" title={rules ? `${rules.name}: ${rules.style}` : undefined}>
                        {name}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-xs text-[#5d6b85]">
                        <span className="inline-flex items-center gap-1">
                          <Clock3 aria-hidden className="size-3.5" /> {m.minutes} min
                        </span>
                        <span>{m.questions} questions</span>
                        {rules && <span>{rules.calculator ? "calculator" : "no calculator"}</span>}
                        {best !== null && <span className="font-bold text-[#0f7a6e]">best {Math.round(best * 100)}%</span>}
                      </p>
                    </div>
                    {m.questions === 0 ? (
                      <span className="inline-flex rounded-lg bg-[#edf2fb] px-3 py-1.5 text-sm font-semibold text-[#1c47a8]">Being prepared</span>
                    ) : (
                      <Link
                        href={`${examPath}/${m.key}/`}
                        aria-label={`${action}: ${set.title}, ${name}`}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${
                          m.inProgress
                            ? "rs-glass-go focus-visible:outline-[#1c47a8]"
                            : m.attempts.length
                              ? "border border-[#cbd5e3] bg-white text-[#0b1530] hover:bg-[#f4f8fe] focus-visible:outline-[#1c47a8]"
                              : "rs-glass-warm focus-visible:outline-[#1c47a8]"
                        }`}
                      >
                        <GraduationCap aria-hidden className="size-4" /> {action}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </Panel>
        );
      })}
    </div>
  );
}

function MockGrid({ mocks, examPath, elite = false, allYears = "MYP 4–5" }: { mocks: Dashboard["mocks"]; examPath: string; elite?: boolean; allYears?: string }) {
  return (
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {mocks.map((m) => {
          const best = m.attempts.reduce<number | null>((b, a) => (a.max ? Math.max(b ?? 0, a.score / a.max) : b), null);
          return (
            <Panel key={m.key} className="flex flex-col p-5">
              <Eyebrow>
                {elite ? "Elite · " : ""}
                {m.year ? yearLabel(m.year) : allYears} · {m.minutes} min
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
                  <Link href={`${examPath}/${m.key}/`} className={m.inProgress ? button.glass : button.primary}>
                    <GraduationCap aria-hidden className="size-4" /> {m.inProgress ? "Return to the exam room" : m.attempts.length ? "Sit it again" : "Enter the exam room"}
                  </Link>
                )}
              </div>
            </Panel>
          );
        })}
      </div>
  );
}
