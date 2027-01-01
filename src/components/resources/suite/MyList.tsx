"use client";

import { useCallback, useContext, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { BellRing, Bookmark, BookmarkCheck, ChevronLeft, Loader2 } from "lucide-react";

import {
  checkSuiteQuestionAction,
  listQuestionsAction,
  removeItemAction,
  revealSuitePartAction,
  reviewItemAction,
  saveItemAction,
} from "@/app/(dashboard)/student/resources/suite-actions";
import type { ViewQuestion, ViewResult } from "@/lib/resources/questions";
import { hasReveal } from "@/lib/resources/reveal";
import { isDue, MAX_REMIND_DAYS, REVIEW_DAYS, type RemindChoice } from "@/lib/resources/review-plan";
import { inView, isEmpty, REMARK_VIEWS, type RemarkItem, type RemarkView, topReason, VIEW_WORDS, WHY_WORDS, WHYS } from "@/lib/resources/remarks";
import type { Dashboard, ListItem } from "@/lib/resources/suite-dashboard";
import { type Said, SAID_WORDS, SAIDS, type WritingItem } from "@/lib/resources/writing";

import { Powers } from "../Powers";
import { Rich } from "../Rich";
import { WrittenText } from "../Written";
import { QuestionCard, type PartAnswers, type PartTicks } from "../QuestionCard";
import { ListContext as Context, type Place, type Plan } from "./list-context";
import { button, Empty, ErrorNote, Eyebrow, Panel } from "./parts";
import { RemarkBar, RemarkTags } from "./Remarks";
import { SAID_LOOK } from "./Writing";

/**
 * My list: questions and topics a student keeps, when to be reminded of them, and the mistakes still
 * to put right. A Save button sits on every bank question and topic; the list has its own tab.
 */

const NO_LIST: Dashboard["list"] = { saved: [], mistakes: [], mistakesTotal: 0 };

/** The exam room passes remarks only: its results carry the same strip under each question. */
export function MyListProvider({ slug, list = NO_LIST, remarks: before = [], writing: wrote = null, children }: { slug: string; list?: Dashboard["list"]; remarks?: RemarkItem[]; writing?: WritingItem[] | null; children: ReactNode }) {
  const [saved, setSaved] = useState(list.saved);
  const [mistakes, setMistakes] = useState(list.mistakes);
  const [total, setTotal] = useState(list.mistakesTotal);
  const [now] = useState(() => Date.now());
  const [remarks, setRemarks] = useState<ReadonlyMap<string, RemarkItem>>(() => new Map(before.map((r) => [r.ref, r])));
  const counted = useRef(new WeakSet<object>());
  const remark = useCallback((ref: string, item: RemarkItem | null) => {
    setRemarks((all) => {
      // The latest first, as the server lists them.
      const rest = [...all].filter(([id]) => id !== ref);
      return new Map(item && !isEmpty(item) ? [[ref, item], ...rest] : rest);
    });
  }, []);
  const [writing, setWriting] = useState<ReadonlyMap<string, WritingItem> | null>(() => wrote && new Map(wrote.map((w) => [w.ref, w])));
  const write = useCallback((ref: string, item: WritingItem | null) => {
    setWriting((all) => {
      if (!all) return all;
      const rest = [...all].filter(([id]) => id !== ref);
      return new Map(item ? [[ref, item], ...rest] : rest);
    });
  }, []);
  const tried = useCallback((ref: string, result: { got: number; max: number }) => {
    if (counted.current.has(result)) return;
    counted.current.add(result);
    setRemarks((all) => {
      const item = all.get(ref);
      if (!item) return all;
      // Never before the remark itself, whatever the device's clock says.
      const at = new Date(Math.max(Date.now(), new Date(item.at).getTime() + 1)).toISOString();
      return new Map(all).set(ref, { ...item, best: Math.max(item.best ?? 0, result.got), max: result.max, triedAt: at });
    });
  }, []);
  const drop = useCallback((kind: ListItem["kind"], ref: string) => setSaved((all) => all.filter((x) => x.kind !== kind || x.ref !== ref)), []);
  const keep = useCallback((place: Place, plan: Plan) => {
    setSaved((all) =>
      all.some((x) => x.kind === place.kind && x.ref === place.ref)
        ? all.map((x) => (x.kind === place.kind && x.ref === place.ref ? { ...x, ...plan } : x))
        : [{ ...place, topic: place.topic ?? (place.kind === "topic" ? place.ref : null), ...plan }, ...all],
    );
  }, []);
  const replan = useCallback((item: ListItem, plan: Plan, done: boolean) => {
    const same = (x: ListItem) => x.kind === item.kind && x.ref === item.ref;
    const change = (all: ListItem[]) => (done ? all.filter((x) => !same(x)) : all.map((x) => (same(x) ? { ...x, ...plan } : x)));
    if (item.kind === "mistake") {
      setMistakes(change);
      if (done) setTotal((n) => Math.max(0, n - 1));
    } else setSaved(change);
  }, []);
  const value = useMemo(() => ({ slug, saved, mistakes, mistakesTotal: total, remarks, writing, now, keep, drop, replan, remark, write, tried }), [slug, saved, mistakes, total, remarks, writing, now, keep, drop, replan, remark, write, tried]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** How many saved things and reviewed mistakes are due now, for the tab. */
export function useDueCount(): number {
  const list = useContext(Context);
  return list ? [...list.saved, ...list.mistakes].filter((x) => isDue(x, list.now)).length : 0;
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const planWords = (p: Plan, now: number) => (p.remindAt === null ? "Saved, no reminder" : isDue(p, now) ? "Ready to review" : `Back on ${day(p.remindAt)}`);

const REMIND: { key: Exclude<RemindChoice, object>; label: string; about?: string }[] = [
  { key: "smart", label: "Let IBGram choose", about: `Back after ${REVIEW_DAYS.slice(0, -1).join(", ")} and ${REVIEW_DAYS.at(-1)} days, for as long as you get it` },
  { key: "tomorrow", label: "Tomorrow" },
  { key: "3-days", label: "In 3 days" },
  { key: "week", label: "In a week" },
  { key: "none", label: "Just save it, no reminder" },
];

/** Save / Remind me later, on a question card or a topic. Shows nothing outside a course page. */
export function SaveButton({ place, noun }: { place: Place; noun: "question" | "topic" }) {
  const list = useContext(Context);
  const [open, setOpen] = useState(false);
  const [toRight, setToRight] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const box = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  if (!list) return null;
  const item = list.saved.find((x) => x.kind === place.kind && x.ref === place.ref);

  const save = (remind: RemindChoice) =>
    start(async () => {
      setError(null);
      const res = await saveItemAction(list.slug, place.kind, place.ref, remind);
      if (!res.ok) return setError(res.error);
      list.keep(place, res.saved);
      setOpen(false);
    });
  const remove = () =>
    start(async () => {
      setError(null);
      const res = await removeItemAction(list.slug, place.kind, place.ref);
      if (!res.ok) return setError(res.error);
      list.drop(place.kind, place.ref);
      setOpen(false);
    });
  const iso = (days: number) => new Date(list.now + days * 86_400_000).toISOString().slice(0, 10);

  return (
    <span ref={box} className="relative inline-block">
      <button
        type="button"
        aria-expanded={open}
        aria-label={item ? `Saved ${noun}: ${planWords(item, list.now)}. Change` : `Save this ${noun} or set a reminder`}
        onClick={() => {
          // The menu is 256px wide: near the left edge it opens to the right, so it stays on the screen.
          setToRight((box.current?.getBoundingClientRect().right ?? 0) < 270);
          setOpen((o) => !o);
        }}
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${item ? "bg-[#e8f5f3] text-[#0b5e54]" : "bg-white text-[#41506b] ring-1 ring-[#cbd5e3] hover:bg-[#f4f8fe]"}`}
      >
        {item ? <BookmarkCheck aria-hidden className="size-3.5" /> : <Bookmark aria-hidden className="size-3.5" />}
        {item ? planWords(item, list.now) : "Save"}
      </button>
      {open && (
        <span role="group" aria-label={`Remind me about this ${noun}`} className={`absolute ${toRight ? "left-0" : "right-0"} top-full z-30 mt-1.5 flex w-64 flex-col gap-0.5 rounded-xl border border-[#e3eaf3] bg-white p-2 text-left shadow-[0_18px_40px_-18px_rgba(11,21,48,.5)]`}>
          <span className="px-2 pb-1 text-xs font-semibold text-[#5d6b85]">Remind me later</span>
          {REMIND.map((r) => (
            <button key={r.key} type="button" disabled={busy} onClick={() => save(r.key)} className="rounded-lg px-2 py-1.5 text-left text-sm font-semibold text-[#0b1530] hover:bg-[#f4f8fe] disabled:opacity-60">
              {r.label}
              {r.about && <span className="block text-xs font-normal text-[#5d6b85]">{r.about}</span>}
            </button>
          ))}
          <label className="flex items-center justify-between gap-2 px-2 py-1.5 text-sm font-semibold text-[#0b1530]">
            On
            <input
              type="date"
              min={iso(1)}
              max={iso(MAX_REMIND_DAYS - 1)}
              disabled={busy}
              onChange={(e) => {
                // Early on that day, on the student's own clock.
                if (e.target.value) save({ date: new Date(`${e.target.value}T06:00:00`).toISOString() });
              }}
              className="rounded-lg border border-[#cbd5e3] px-2 py-1 font-normal"
            />
          </label>
          {item && (
            <button type="button" disabled={busy} onClick={remove} className="rounded-lg px-2 py-1.5 text-left text-sm font-semibold text-[#b42318] hover:bg-[#fdecea] disabled:opacity-60">
              Remove from my list
            </button>
          )}
          {error && (
            <span role="alert" className="px-2 py-1 text-xs font-semibold text-[#b42318]">
              {error}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

/* ── The tab ───────────────────────────────────────────────────────── */

const AT_ONCE = 10;

export function MyListTab({ openTopic, openNotes }: { openTopic: (path: string) => void; openNotes: (topic: string, section: string) => void }) {
  const list = useContext(Context);
  const [run, setRun] = useState<{ title: string; items: RunItem[] } | null>(null);
  const [only, setOnly] = useState("all");
  if (!list) return null;
  if (run) return <ReviewRun title={run.title} items={run.items} slug={list.slug} onDone={() => setRun(null)} />;

  const { now } = list;
  const everything = [...list.saved, ...list.mistakes, ...list.remarks.values(), ...(list.writing?.values() ?? [])];
  const topics = [...new Map(everything.flatMap((x) => (x.topic ? [[x.topic, x.title] as const] : []))).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  // A topic whose last item has gone is no longer a filter.
  const topic = topics.some(([path]) => path === only) ? only : "all";
  const here = <T extends { topic: string | null }>(all: T[]) => (topic === "all" ? all : all.filter((x) => x.topic === topic));
  const saved = here(list.saved);
  const mistakes = here(list.mistakes);
  const mistakesTotal = topic === "all" ? list.mistakesTotal : mistakes.length;
  const remarks = here([...list.remarks.values()]);
  const due = [...saved, ...mistakes].filter((x) => isDue(x, now));
  const dueQuestions = due.filter((x) => x.kind !== "topic");
  const ready = mistakes.filter((x) => x.remindAt === null || isDue(x, now));
  const keptQuestions = saved.filter((x) => x.kind === "question");
  const practise = (title: string, items: RunItem[]) => setRun({ title, items: items.slice(0, AT_ONCE) });
  const many = (n: number) => `Practise ${n > AT_ONCE ? `${AT_ONCE} of them` : n === 1 ? "it" : `all ${n}`}`;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Eyebrow>My list</Eyebrow>
        <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">Come back to what matters</h2>
        <p className="max-w-2xl text-[#41506b]">
          Press Save on any question or topic to keep it here, with a reminder if you want one. Questions you lost marks on are added for you, and so is what you
          said under each question, and what you write in the Concept room.
        </p>
        {topics.length > 1 && (
          <label className="mt-3 flex flex-wrap items-center gap-2 text-sm font-semibold text-[#41506b]">
            Topic
            <select value={topic} onChange={(e) => setOnly(e.target.value)} className="max-w-full rounded-lg border border-[#cbd5e3] bg-white px-2 py-1.5 font-normal text-[#0b1530]">
              <option value="all">Every topic</option>
              {topics.map(([path, title]) => (
                <option key={path} value={path}>
                  {`${title} (${new Set(everything.filter((x) => x.topic === path).map((x) => x.ref)).size})`}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <Section title="Ready to review" count={due.length} action={dueQuestions.length > 0 && { label: many(dueQuestions.length), run: () => practise("Ready to review", dueQuestions) }}>
        {due.length === 0 ? <Quiet>Nothing is due today.</Quiet> : <Items items={due} openTopic={openTopic} />}
      </Section>

      {list.writing && <MyWriting key={`${topic}-writing`} items={here([...list.writing.values()])} openNotes={openNotes} />}

      <Section title="Mistakes to fix" count={mistakesTotal} action={ready.length > 0 && { label: many(ready.length), run: () => practise("Mistakes to fix", ready) }}>
        <p className="mb-2 text-sm text-[#5d6b85]">Each “Got it” brings a mistake back a little later, until it is fixed for good. “Still tricky” brings it back tomorrow.</p>
        {mistakes.length === 0 ? <Quiet>No mistakes waiting. Questions you lose marks on appear here.</Quiet> : <Items items={mistakes.slice(0, 20)} openTopic={openTopic} />}
        {mistakesTotal > 20 && mistakes.length > 20 && <p className="mt-2 text-sm text-[#5d6b85]">{`Showing 20 of ${mistakesTotal}, those ready now first.`}</p>}
      </Section>

      <Section title="Saved" count={saved.length} action={keptQuestions.length > 0 && { label: many(keptQuestions.length), run: () => practise("Saved questions", keptQuestions) }}>
        {saved.length === 0 ? <Quiet>Nothing saved yet.</Quiet> : <Items items={saved} openTopic={openTopic} />}
      </Section>

      <MyRemarks key={topic} items={remarks} practise={practise} many={many} />
    </div>
  );
}

/** A question to try again. `loose`: only a remark holds it, so there is no review date to move. */
type RunItem = ListItem & { loose?: true };

const ROWS = 20;
const chip = (on: boolean) => `rounded-full px-3 py-1 text-sm font-semibold ${on ? "rs-glass-on" : "bg-white text-[#41506b] ring-1 ring-[#cbd5e3] hover:bg-[#f4f8fe]"}`;

/** Everything the student said about questions: by how it felt, by reason, and topic by topic. */
function MyRemarks({ items, practise, many }: { items: RemarkItem[]; practise: (title: string, items: RunItem[]) => void; many: (n: number) => string }) {
  const list = useContext(Context);
  const [view, setView] = useState<RemarkView | "all">("all");
  const [why, setWhy] = useState<string>("all");
  const [all, setAll] = useState(false);
  if (!list) return null;
  const views = REMARK_VIEWS.map((v) => ({ v, n: items.filter((r) => inView(r, v)).length })).filter((x) => x.n > 0 || x.v === view);
  const inThisView = view === "all" ? items : items.filter((r) => inView(r, view));
  const whys = WHYS.map((w) => ({ w, n: inThisView.filter((r) => r.whys.includes(w)).length })).filter((x) => x.n > 0 || x.w === why);
  const shown = why === "all" ? inThisView : inThisView.filter((r) => (r.whys as string[]).includes(why));
  const often = topReason(items);
  const runItem = (r: RemarkItem): RunItem =>
    list.saved.find((x) => x.kind === "question" && x.ref === r.ref) ??
    list.mistakes.find((x) => x.ref === r.ref) ?? { kind: "question", ref: r.ref, topic: r.topic, title: r.title, detail: r.detail, remindAt: null, smart: false, step: 0, loose: true };
  const title = view === "all" ? "My remarks" : VIEW_WORDS[view];
  const rows = all ? shown : shown.slice(0, ROWS);
  const groups = [...new Set(rows.map((r) => r.title))].map((name) => ({ name, rows: rows.filter((r) => r.title === name) }));
  return (
    <Section title="My remarks" count={items.length} action={shown.length > 0 && { label: many(shown.length), run: () => practise(title, shown.map(runItem)) }}>
      {items.length === 0 ? (
        <Quiet>Under any question, tick “Struggling”, “Will do” or “I’m OK with this”. It is kept here, by topic.</Quiet>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Filter my remarks" className="flex flex-wrap gap-1.5">
              {[{ v: "all" as const, n: items.length }, ...views].map(({ v, n }) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={chip(view === v)}>
                  {v === "all" ? "All" : VIEW_WORDS[v]} <span className="ml-0.5 font-mono text-xs opacity-80">{n}</span>
                </button>
              ))}
            </div>
            {whys.length > 0 && (
              <label className="flex max-w-full items-center gap-2 text-sm font-semibold text-[#41506b]">
                <span className="shrink-0">Reason</span>
                <select value={why} onChange={(e) => setWhy(e.target.value)} className="min-w-0 max-w-full rounded-lg border border-[#cbd5e3] bg-white px-2 py-1 font-normal text-[#0b1530]">
                  <option value="all">Every reason</option>
                  {whys.map(({ w, n }) => (
                    <option key={w} value={w}>
                      {`${WHY_WORDS[w].label} (${n})`}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {often && (
            <p className="mt-3 rounded-lg bg-[#fff8e8] px-3 py-2 text-sm text-[#0b1530]">
              <b>{`You tick this most: ${WHY_WORDS[often.why].label.toLowerCase()} (${often.count}).`}</b> {WHY_WORDS[often.why].tip}
            </p>
          )}
          {shown.length === 0 && <p className="mt-3 text-[#41506b]">No remarks match these filters.</p>}
          {groups.map((g) => (
            <div key={g.name} className="mt-4">
              <h4 className="font-bold text-[#0b1530]">
                {g.name} <span className="ml-1 font-mono text-xs font-medium text-[#5d6b85]">{shown.filter((r) => r.title === g.name).length}</span>
              </h4>
              <ul className="flex flex-col divide-y divide-[#eef2f8]">
                {g.rows.map((r) => (
                  <li key={r.ref} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
                    <span className="min-w-0 flex-1 basis-60">
                      <span className="block text-sm text-[#41506b]">
                        <Powers text={[r.detail, r.max ? `best ${r.best ?? 0} of ${r.max} marks` : "not tried yet", r.triedAt && `last tried ${day(r.triedAt)}`].filter(Boolean).join(" · ")} />
                      </span>
                      <RemarkTags r={r} />
                      {r.note && <span className="mt-1 block break-words text-sm text-[#0b1530]">“<WrittenText text={r.note} />”</span>}
                    </span>
                    <button type="button" className={button.quiet} aria-label={`Try this ${g.name} question`} onClick={() => practise(g.name, [runItem(r)])}>
                      {r.max ? "Try it again" : "Try it"}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {shown.length > rows.length && (
            <button type="button" className={`${button.quiet} mt-3`} onClick={() => setAll(true)}>
              {`Show all ${shown.length}`}
            </button>
          )}
        </>
      )}
    </Section>
  );
}

/** Everything written in the Concept Rooms: what was asked, their words, how close they came, and the way back to that place. */
function MyWriting({ items, openNotes }: { items: WritingItem[]; openNotes: (topic: string, section: string) => void }) {
  const [view, setView] = useState<Said | "note" | "all">("all");
  const [all, setAll] = useState(false);
  const is = (w: WritingItem, v: typeof view) => v === "all" || (v === "note" ? w.ask === null : w.said === v);
  const views = (["all", ...[...SAIDS].reverse(), "note"] as const).map((v) => ({ v, n: items.filter((w) => is(w, v)).length })).filter((x) => x.v === "all" || x.n > 0 || x.v === view);
  const shown = items.filter((w) => is(w, view));
  const rows = all ? shown : shown.slice(0, ROWS);
  return (
    <Section title="My writing" count={items.length} action={false}>
      {items.length === 0 ? (
        <Quiet>Write in any box in the Concept room. Your words are kept here, with the part you wrote them in.</Quiet>
      ) : (
        <>
          {views.length > 1 && (
            <div role="group" aria-label="Filter my writing" className="flex flex-wrap gap-1.5">
              {views.map(({ v, n }) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={chip(view === v)}>
                  {v === "all" ? "All" : v === "note" ? "My notes" : SAID_WORDS[v]} <span className="ml-0.5 font-mono text-xs opacity-80">{n}</span>
                </button>
              ))}
            </div>
          )}
          {[...new Set(rows.map((w) => w.topic))].map((path) => {
            const here = rows.filter((w) => w.topic === path);
            return (
              <div key={path} className="mt-4">
                <h4 className="font-bold text-[#0b1530]">
                  {here[0].title} <span className="ml-1 font-mono text-xs font-medium text-[#5d6b85]">{shown.filter((w) => w.topic === path).length}</span>
                </h4>
                <ul className="mt-2 grid items-stretch gap-3 lg:grid-cols-2">
                  {here.map((w) => (
                    <li key={w.ref} className="flex min-w-0 flex-col gap-2 rounded-xl border border-[#e3eaf3] p-4">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[#5d6b85]">
                        <span className="font-semibold text-[#41506b]">{w.part}</span>
                        <span>{`· ${day(w.at)}`}</span>
                        {w.unsaved && <span className="font-semibold text-[#b42318]">· Not saved yet</span>}
                        {w.said && <span className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${SAID_LOOK[w.said]}`}>{SAID_WORDS[w.said]}</span>}
                      </p>
                      {w.ask && <Rich html={w.ask} className="text-[#0b1530]" />}
                      <p className={`max-h-56 overflow-y-auto rounded-lg px-3 py-2 break-words whitespace-pre-wrap ${w.ask ? "bg-[#f3f7fe]" : "bg-[#fffaf0]"} ${w.text ? "text-[#0b1530]" : "text-[#5d6b85]"}`}>{w.text ? <WrittenText text={w.text} /> : "Nothing written: done on paper."}</p>
                      <button type="button" onClick={() => openNotes(w.topic, w.section)} aria-label={`Open ${w.part} in the notes`} className="mt-auto self-start font-semibold text-[#1c47a8] hover:underline">
                        {w.ask ? "Open it beside ours" : "Open it in the notes"}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {shown.length > rows.length && (
            <button type="button" className={`${button.quiet} mt-3`} onClick={() => setAll(true)}>
              {`Show all ${shown.length}`}
            </button>
          )}
        </>
      )}
    </Section>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="text-[#41506b]">{children}</p>;
}

function Section({ title, count, action, children }: { title: string; count: number; action: { label: string; run: () => void } | false; children: ReactNode }) {
  return (
    <Panel className="p-5">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h3 className="mr-auto text-lg font-bold text-[#0b1530]">
          {title} <span className="ml-1 font-mono text-sm font-medium text-[#5d6b85]">{count}</span>
        </h3>
        {action && (
          <button type="button" className={button.glass} onClick={action.run}>
            {action.label}
          </button>
        )}
      </div>
      {children}
    </Panel>
  );
}

function Items({ items, openTopic }: { items: ListItem[]; openTopic: (path: string) => void }) {
  const list = useContext(Context);
  if (!list) return null;
  return (
    <ul className="flex flex-col divide-y divide-[#eef2f8]">
      {items.map((x) => (
        <li key={`${x.kind}:${x.ref}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
          <span className="min-w-0 flex-1 basis-60">
            <span className="block font-semibold text-[#0b1530]">{x.title}</span>
            <span className="block text-sm text-[#5d6b85]"><Powers text={x.max ? `${x.detail} · ${x.best} of ${x.max} marks` : x.detail} /></span>
            {list.remarks.has(x.ref) && <RemarkTags r={list.remarks.get(x.ref)!} />}
          </span>
          {x.kind === "mistake" ? (
            x.remindAt && <span className="text-sm text-[#41506b]">{planWords(x, list.now)}</span>
          ) : (
            <SaveButton place={{ kind: x.kind, ref: x.ref, topic: x.topic, title: x.title, detail: x.detail }} noun={x.kind} />
          )}
          {x.kind === "topic" && (
            <>
              {isDue(x, list.now) && <Verdict item={x} />}
              <button type="button" className={button.quiet} onClick={() => openTopic(x.ref)}>
                Open topic
              </button>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** "Got it" / "Still tricky": the student's own call, since written answers are theirs to judge. */
function Verdict({ item, onSaid }: { item: ListItem; onSaid?: (got: boolean) => void }) {
  const list = useContext(Context);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  if (!list) return null;
  const say = (got: boolean) =>
    start(async () => {
      setError(null);
      const res = await reviewItemAction(list.slug, item.kind, item.ref, got);
      if (!res.ok) return setError(res.error);
      list.replan(item, res.saved, res.done);
      onSaid?.(got);
    });
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button type="button" disabled={busy} className={button.quiet} onClick={() => say(false)}>
        Still tricky
      </button>
      <button type="button" disabled={busy} className={button.glass} onClick={() => say(true)}>
        Got it
      </button>
      {error && (
        <span role="alert" className="text-sm font-semibold text-[#b42318]">
          {error}
        </span>
      )}
    </span>
  );
}

/** A few questions from the list, tried again from a blank answer box, each with its verdict. */
function ReviewRun({ title, items, slug, onDone }: { title: string; items: RunItem[]; slug: string; onDone: () => void }) {
  const [questions, setQuestions] = useState<ViewQuestion[] | null>(null);
  const [reveal, setReveal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();
  // The set stays as it was opened: a verdict changes the list, not the page being worked on.
  const [set] = useState(items);
  useEffect(() => {
    start(async () => {
      const res = await listQuestionsAction(slug, set.map((x) => x.ref));
      if (!res.ok) return setError(res.error);
      setQuestions(res.questions);
      setReveal(res.reveal);
    });
  }, [slug, set]);

  return (
    <div className="flex flex-col gap-4">
      <button type="button" className={`${button.quiet} self-start`} onClick={onDone}>
        <ChevronLeft aria-hidden className="size-4" /> Back to my list
      </button>
      <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-extrabold tracking-tight text-[#0b1530]">{title}</h2>
      {error && <ErrorNote error={error} slug={slug} />}
      {!questions && !error && (
        <p className="flex items-center gap-2 text-[#41506b]">
          <Loader2 aria-hidden className="size-4 animate-spin" /> Loading questions
        </p>
      )}
      {questions?.length === 0 && <Empty title="Nothing to practise here" />}
      <ol className="flex flex-col gap-4">
        {questions?.map((q, i) => {
          const item = set.find((x) => x.ref === q.id);
          return item ? (
            <li key={q.id}>
              <ReviewCard slug={slug} q={q} number={i + 1} item={item} reveal={reveal && q.mode !== "paper"} />
            </li>
          ) : null;
        })}
      </ol>
    </div>
  );
}

/** One question on its own: answered, checked, and any part opened. A `loose` item is in no list, so nothing is asked about reminders. */
export function ReviewCard({ slug, q, number, item, reveal }: { slug: string; q: ViewQuestion; number: number; item: RunItem; reveal: boolean }) {
  const [answers, setAnswers] = useState<PartAnswers>({});
  const [ticks, setTicks] = useState<PartTicks>({});
  const [paper, setPaper] = useState<Record<string, boolean>>({});
  const [result, setResult] = useState<ViewResult | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [said, setSaid] = useState<boolean | null>(null);
  const [revealing, setRevealing] = useState<string | null>(null);
  const [checking, start] = useTransition();
  const show = (res: { ok: true; result: ViewResult; notice: string | null } | { ok: false; error: string }) => {
    setNote(res.ok ? res.notice : res.error);
    if (res.ok) setResult(res.result);
  };
  const open = async (label: string, how: "stuck" | "full") => {
    setRevealing(label);
    show(await revealSuitePartAction(slug, q.id, { part: label, how, answers, ticks }));
    setRevealing(null);
  };
  return (
    <div className="flex flex-col gap-2">
      <QuestionCard
        q={q}
        number={number}
        answers={answers}
        onAnswer={(label, value) => setAnswers((a) => ({ ...a, [label]: value }))}
        result={result}
        ticks={ticks}
        onTick={(label, index, on) => setTicks((t) => ({ ...t, [label]: on ? [...new Set([...(t[label] ?? []), index])] : (t[label] ?? []).filter((x) => x !== index) }))}
        locked={!!result && !hasReveal(result)}
        onCheck={() => start(async () => show(await checkSuiteQuestionAction(slug, q.id, answers, ticks, Object.keys(paper).filter((k) => paper[k]))))}
        checking={checking}
        reveal={reveal}
        paper={paper}
        onPaper={reveal ? (label, on) => setPaper((p) => ({ ...p, [label]: on })) : undefined}
        onStuck={reveal ? (label) => void open(label, "stuck") : undefined}
        onShowSolution={(label) => void open(label, "full")}
        revealing={revealing}
        note={note}
        hints
        aside={<span className="mb-2 block text-sm font-semibold text-[#5d6b85]"><Powers text={`${item.title} · ${item.detail}`} /></span>}
        reportSlug={slug}
        foot={<RemarkBar id={q.id} result={result} />}
      />
      {result && !item.loose && (
        <Panel as="div" className="flex flex-wrap items-center gap-3 px-4 py-3">
          <BellRing aria-hidden className="size-4 text-[#dd7006]" />
          <p role="status" className="mr-auto text-sm font-semibold text-[#0b1530]">
            {said === null ? "How did it go this time?" : said ? "Good. It comes back later, or leaves your list if it is done." : "It comes back tomorrow."}
          </p>
          {said === null && <Verdict item={item} onSaid={setSaid} />}
        </Panel>
      )}
    </div>
  );
}
