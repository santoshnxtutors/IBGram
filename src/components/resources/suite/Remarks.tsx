"use client";

import { Check, Clock, History, NotebookPen, TriangleAlert, type LucideIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState, useTransition } from "react";

import { remarkAction } from "@/app/(dashboard)/student/resources/suite-actions";
import { HUE_LOOK } from "@/lib/resources/highlights";
import type { ViewResult } from "@/lib/resources/questions";
import { EMPTY, FEEL_WORDS, FEELS, inView, NOTE_MAX, nowDone, type Feel, type Remark, type RemarkItem, sureButWrong, VIEW_WORDS, WHY_WORDS, WHYS } from "@/lib/resources/remarks";
import { isRevealed } from "@/lib/resources/reveal";

import { DrawnBelow, useWritten, WrittenText } from "../Written";
import { Highlighter } from "./Highlighter";
import { ListContext } from "./list-context";
import { button, Eyebrow, Panel } from "./parts";

export const FEEL_LOOK: Record<Feel, { Icon: LucideIcon; on: string }> = {
  ok: { Icon: Check, on: "bg-[#0f7a6e]/14 text-[#0a5a51] ring-1 ring-[#0f7a6e]/45" },
  struggling: { Icon: TriangleAlert, on: "bg-[#f6871f]/16 text-[#8a4504] ring-1 ring-[#b45309]/45" },
  later: { Icon: Clock, on: "rs-glass-on" },
};
const OFF = "bg-white text-[#41506b] ring-1 ring-[#cbd5e3] hover:bg-[#f4f8fe]";
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/**
 * The strip under every question: when it was last tried, how it felt, why, and a note to yourself.
 * Reasons open only when they help: marks were lost, it was a struggle, or the student asks for them.
 */
export function RemarkBar({ id, mark = null, result = null }: { id: string; mark?: { best: number; max: number; at: string } | null; result?: ViewResult | null }) {
  const list = useContext(ListContext);
  const [more, setMore] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const drawn = useWritten(draft ?? "");
  const [error, setError] = useState<string | null>(null);
  const [coming, setComing] = useState(false);
  const [busy, start] = useTransition();
  const latest = useRef(0);
  const tried = list?.tried;
  useEffect(() => {
    if (result) tried?.(id, result);
  }, [id, result, tried]);
  if (!list) return null;
  const item = list.remarks.get(id);
  const now: Remark = item ? { feel: item.feel, whys: item.whys, note: item.note, highlights: item.highlights } : EMPTY;
  const seen = mark ?? (item?.max ? { best: item.best ?? 0, max: item.max, at: item.triedAt ?? item.at } : null);
  // A part still open can still earn its marks.
  const settled = !!result && result.parts.every((p) => !p.reveal || isRevealed(p.reveal.stage));
  const lost = result && settled ? result.max - result.got : 0;
  const reasons = more || now.feel === "struggling" || now.whys.length > 0 || lost > 0;

  const save = (next: Remark) => {
    const turn = ++latest.current;
    setError(null);
    const before = item ?? null;
    // Shown at once (so outside the transition, which waits for the server); put back if it could not be saved.
    list.remark(id, { ...(item ?? { ref: id, topic: null, title: "Question", detail: "" }), ...next, at: new Date().toISOString() });
    start(async () => {
      const res = await remarkAction(list.slug, id, next);
      // Something newer is already on its way (two quick highlights): that answer will count.
      if (turn !== latest.current) return;
      if (!res.ok) {
        list.remark(id, before);
        return setError(res.error);
      }
      const history = result ? { best: Math.max(result.got, seen?.best ?? 0), max: result.max, triedAt: res.item.at } : seen ? { best: seen.best, max: seen.max, triedAt: seen.at } : {};
      list.remark(id, { ...res.item, ...history });
      setComing(!!res.saved);
      if (res.saved) list.keep({ kind: "question", ref: id, topic: res.item.topic, title: res.item.title, detail: res.item.detail }, res.saved);
      setDraft(null);
    });
  };

  return (
    <div className="border-t border-[#e3eaf3] bg-[#fafcff] px-4 py-3 text-sm sm:px-5">
      {seen && !result && (
        <p className="mb-2 flex items-center gap-1.5 text-[#41506b]">
          <History aria-hidden className="size-4" /> {`Last tried ${day(seen.at)} · best ${seen.best} of ${seen.max} marks`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-semibold text-[#0b1530]">{item && nowDone(item) ? "You have done it now. How was it?" : "How is this one?"}</p>
        <div role="group" aria-label="How is this question for you?" className="flex flex-wrap gap-1.5">
          {FEELS.map((f) => {
            const { Icon, on } = FEEL_LOOK[f];
            return (
              <button key={f} type="button" aria-pressed={now.feel === f} disabled={busy} onClick={() => save({ ...now, feel: now.feel === f ? null : f })} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold ${now.feel === f ? on : OFF}`}>
                <Icon aria-hidden className="size-3.5" /> {FEEL_WORDS[f]}
              </button>
            );
          })}
        </div>
        {!reasons && (
          <button type="button" onClick={() => setMore(true)} className="font-semibold text-[#1c47a8] hover:underline">
            Add a reason
          </button>
        )}
        {draft === null && !now.note && (
          <button type="button" onClick={() => setDraft("")} className="inline-flex items-center gap-1 font-semibold text-[#1c47a8] hover:underline">
            <NotebookPen aria-hidden className="size-3.5" /> Add a note
          </button>
        )}
        <Highlighter highlights={now.highlights} onChange={(highlights) => save({ ...now, highlights })} />
      </div>
      {reasons && (
        <div role="group" aria-label="Why? Tick any" className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[#41506b]">{lost > 0 ? "What happened? Tick any:" : "Why? Tick any:"}</span>
          {WHYS.map((w) => {
            const on = now.whys.includes(w);
            return (
              <label key={w} className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium has-focus-visible:outline-2 has-focus-visible:outline-[#1c47a8] ${on ? "bg-[#e6edfb] text-[#0f2350] ring-1 ring-[#1c47a8]" : OFF}`}>
                <input type="checkbox" checked={on} disabled={busy} onChange={() => save({ ...now, whys: on ? now.whys.filter((x) => x !== w) : [...now.whys, w] })} className="size-3.5 accent-[#1c47a8]" />
                {WHY_WORDS[w].label}
              </label>
            );
          })}
        </div>
      )}
      {draft !== null ? (
        <form
          className="mt-2.5 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save({ ...now, note: draft.trim() || null });
          }}
        >
          <label className="min-w-0 flex-1 basis-64 text-[#41506b]">
            A note to yourself
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={NOTE_MAX} rows={2} autoFocus placeholder="What should you remember next time?" className="mt-1 block w-full rounded-lg border border-[#cbd5e3] bg-white px-3 py-2 text-[#0b1530]" />
            {drawn && <DrawnBelow lines={drawn} />}
          </label>
          <button type="submit" className={button.glass} disabled={busy}>
            Save note
          </button>
          <button type="button" className={button.quiet} onClick={() => setDraft(null)}>
            Cancel
          </button>
        </form>
      ) : (
        now.note && (
          <p className="mt-2.5 rounded-lg bg-[#fff8e8] px-3 py-2 text-[#0b1530]">
            <WrittenText text={now.note} />{" "}
            <button type="button" onClick={() => setDraft(now.note ?? "")} className="font-semibold text-[#1c47a8] hover:underline">
              Change
            </button>
          </p>
        )
      )}
      <p role="status" className="text-[#41506b] not-empty:mt-2">
        {coming && now.feel === "struggling" && "It is on My list and comes back tomorrow, then a little later each time you get it."}
        {lost > 0 && sureButWrong(now, result && { best: result.got, max: result.max }) && `You felt OK, but lost ${lost} ${lost === 1 ? "mark" : "marks"}. These are the best ones to see again.`}
      </p>
      {error && (
        <p role="alert" className="mt-2 font-semibold text-[#b42318]">
          {error}
        </p>
      )}
    </div>
  );
}

/** A remark's words on a list row. */
export function RemarkTags({ r }: { r: RemarkItem }) {
  const look = r.feel && FEEL_LOOK[r.feel];
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
      {r.feel && look && (
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${look.on}`}>
          <look.Icon aria-hidden className="size-3" /> {FEEL_WORDS[r.feel]}
        </span>
      )}
      {r.whys.map((w) => (
        <span key={w} className="rounded-lg bg-[#e6edfb] px-2 py-0.5 font-medium text-[#0f2350]">
          {WHY_WORDS[w].label}
        </span>
      ))}
      {r.highlights.length > 0 && <span className="rounded-lg px-2 py-0.5 font-medium text-[#0f2350]" style={{ background: HUE_LOOK.key.fill }}>{`${r.highlights.length} ${r.highlights.length === 1 ? "highlight" : "highlights"}`}</span>}
    </span>
  );
}

/** On the course's home: what the student's own remarks say to do next. */
export function RemarkSummary({ onOpen }: { onOpen: () => void }) {
  const list = useContext(ListContext);
  const items = list ? [...list.remarks.values()] : [];
  const counts = (["struggling", "later", "sure"] as const).map((v) => ({ v, n: items.filter((r) => inView(r, v)).length })).filter((x) => x.n > 0);
  if (counts.length === 0) return null;
  return (
    <Panel className="flex flex-wrap items-center gap-x-6 gap-y-3 p-5">
      <div className="mr-auto">
        <Eyebrow>From your own remarks</Eyebrow>
        <p className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-[#0b1530]">
          {counts.map(({ v, n }) => (
            <span key={v}>
              <b className="text-lg">{n}</b> {VIEW_WORDS[v]}
            </span>
          ))}
        </p>
      </div>
      <button type="button" className={button.quiet} onClick={onOpen}>
        Open my list
      </button>
    </Panel>
  );
}
