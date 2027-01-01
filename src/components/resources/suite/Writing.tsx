"use client";

import { Check, ChevronDown, Loader2, PenLine, TriangleAlert } from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { saveWritingAction } from "@/app/(dashboard)/student/resources/suite-actions";
import { hasMaths } from "@/lib/resources/written-maths";
import { isBlank, NOTE, placeKey, type Said, SAID_WORDS, SAIDS, WRITING_MAX } from "@/lib/resources/writing";

import { MathKeys } from "../MathKeys";
import { afterPress } from "../press";
import { Rich } from "../Rich";
import { useWritten, Written } from "../Written";
import { ListContext } from "./list-context";

/**
 * Writing inside a Concept Room. The words are kept as the student types: nothing to press, and nothing lost
 * when they move on. Ours then opens beside theirs, and they say how close they came.
 */

/** The part of the room being written in. Null outside a room: no box is shown. `back`: opened from My list, to see their words beside ours. */
export const PartContext = createContext<{ topic: string; title: string; section: string; part: string; back: boolean } | null>(null);

/** What was asked, for the list: its words only, with no picture and no word to press. */
function asWords(html: string): string {
  const box = document.createElement("template");
  box.innerHTML = html;
  box.content.querySelectorAll(".rs-diagram").forEach((el) => el.remove());
  box.content.querySelectorAll("button").forEach((el) => el.replaceWith(...el.childNodes));
  return box.innerHTML;
}

const WAIT = 1200;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** One place's writing: what is in the box, and whether it is safe yet. */
function useWriting(place: string, ask: string | null) {
  const list = useContext(ListContext);
  const at = useContext(PartContext);
  const ref = at ? placeKey(at.topic, at.section, place) : "";
  const item = list?.writing?.get(ref);
  const [text, setText] = useState(item?.text ?? "");
  const [state, setState] = useState<"kept" | "typing" | "saving" | "failed">(item?.unsaved ? "failed" : "kept");
  const [error, setError] = useState<string | null>(null);
  const now = useRef({ text: item?.text ?? "", said: item?.said ?? null, dirty: !!item?.unsaved });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turn = useRef(0);

  const save = async () => {
    if (timer.current) clearTimeout(timer.current);
    if (!list || !at || !now.current.dirty) return;
    const { text: words, said } = now.current;
    const mine = ++turn.current;
    now.current.dirty = false;
    const next = { ref, topic: at.topic, title: at.title, section: at.section, part: at.part, ask: ask && asWords(ask), text: words.trim() ? words : "", said, at: new Date().toISOString() };
    // Kept on this page at once, so it is still here after a look at another topic, even with no connection.
    list.write(ref, { ...next, unsaved: true });
    setState("saving");
    const res = await saveWritingAction(list.slug, at.topic, at.section, place, { text: words, said }).catch(() => ({ ok: false as const, error: "No connection just now." }));
    // Something newer is already on its way: that answer will count.
    if (mine !== turn.current) return;
    if (!res.ok) {
      now.current.dirty = true;
      setError(res.error);
      return setState("failed");
    }
    setError(null);
    list.write(ref, isBlank(next) ? null : next);
    // Typed on while this was being saved: the next save is already set.
    if (!now.current.dirty) setState("kept");
  };
  const latest = useRef(save);
  useEffect(() => {
    latest.current = save;
  });
  // Leaving the topic, hiding the page or closing it: what was typed goes first.
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === "hidden") void latest.current();
    };
    const close = (e: BeforeUnloadEvent) => {
      if (now.current.dirty) e.preventDefault();
    };
    const online = () => void latest.current();
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("beforeunload", close);
    window.addEventListener("online", online);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("beforeunload", close);
      window.removeEventListener("online", online);
      void latest.current();
    };
  }, []);

  return {
    on: !!list?.writing && !!at,
    text,
    said: item?.said ?? null,
    at: item?.at ?? null,
    state,
    error,
    save: () => void save(),
    type: (words: string) => {
      setText(words);
      now.current = { ...now.current, text: words, dirty: true };
      setState("typing");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void latest.current(), WAIT);
    },
    say: (said: Said | null) => {
      now.current = { ...now.current, said, dirty: true };
      void save();
    },
  };
}
type Pen = ReturnType<typeof useWriting>;

function Status({ pen }: { pen: Pen }) {
  if (pen.state === "failed")
    return (
      <span role="alert" className="text-sm font-semibold text-[#b42318]">
        <TriangleAlert aria-hidden className="mr-1 inline size-3.5" />
        {`Not saved yet. ${pen.error ?? "No connection just now."} Your words are still here. `}
        <button type="button" onClick={pen.save} className="underline underline-offset-2">
          Try again
        </button>
      </span>
    );
  if (pen.state === "typing" || pen.state === "saving")
    return (
      <span className="flex items-center gap-1.5 text-sm text-[#5d6b85]">
        <Loader2 aria-hidden className="size-3.5 animate-spin" /> Saving
      </span>
    );
  return pen.at && pen.text.trim() ? (
    <span className="flex items-center gap-1.5 text-sm font-semibold text-[#0f7a6e]">
      <Check aria-hidden className="size-3.5" /> {`Saved ${day(pen.at)}`}
    </span>
  ) : null;
}

/**
 * The lined box, its maths keys while it is in use, and whether the words are safe. Maths is drawn under the box as it
 * is typed, and in the box itself once they have left it; the words they typed stay as they are, one press away.
 */
function Box({ pen, label, placeholder, rows = 2, autoFocus = false }: { pen: Pen; label: string; placeholder: string; rows?: number; autoFocus?: boolean }) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [inUse, setInUse] = useState(false);
  // The keys close, and the words are sent, only when a press is over: both can move what was being pressed.
  const leaving = useRef<(() => void) | null>(null);
  useEffect(() => () => leaving.current?.(), []);
  const written = useWritten(pen.text);
  const drawn = !!written && !inUse;
  return (
    <div
      className="relative"
      onFocus={() => {
        leaving.current?.();
        setInUse(true);
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        leaving.current = afterPress(() => {
          setInUse(false);
          pen.save();
        });
      }}
    >
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-3">
        <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-bold text-[#1c47a8]">
          <PenLine aria-hidden className="size-3.5" /> {label}
        </label>
        <Status pen={pen} />
      </div>
      {drawn && (
        // The box itself is still there for the keyboard and for a screen reader: this is only how it looks.
        <div aria-hidden onClick={() => field.current?.focus()} className="mt-1 max-h-96 cursor-text overflow-y-auto rounded-lg border border-[#c9d8f0] bg-white px-3 py-1.5 text-base leading-7 text-[#0b1530]">
          <Written lines={written} />
        </div>
      )}
      <textarea
        ref={field}
        id={id}
        value={pen.text}
        onChange={(e) => pen.type(e.target.value)}
        rows={rows}
        maxLength={WRITING_MAX}
        autoFocus={autoFocus}
        placeholder={placeholder}
        className={drawn ? "sr-only" : "rs-ruled mt-1 block field-sizing-content max-h-96 w-full rounded-lg border border-[#c9d8f0] bg-white px-3 py-0 text-base leading-7 text-[#0b1530] outline-none placeholder:text-[#6a7894] focus:border-[#1c47a8] focus:ring-2 focus:ring-[#1c47a8]/20"}
        style={drawn ? undefined : { minHeight: `${rows * 1.75 + 0.125}rem`, backgroundAttachment: "local" }}
      />
      {inUse && written && (
        <div aria-hidden className="mt-1.5 rounded-lg bg-[#2f7bff]/[.06] px-3 py-1.5 text-base leading-7 text-[#0b1530]">
          <Written lines={written.filter(hasMaths)} />
        </div>
      )}
      {inUse && <MathKeys field={field} value={pen.text} onChange={pen.type} open preview={false} />}
    </div>
  );
}

/** A box on its own: a first try, a missing step. */
export function Write({ place, ask, label, placeholder, rows }: { place: string; ask: string | null; label: string; placeholder: string; rows?: number }) {
  const pen = useWriting(place, ask);
  return pen.on ? <Box pen={pen} label={label} placeholder={placeholder} rows={rows} /> : null;
}

function HowClose({ pen }: { pen: Pen }) {
  return (
    <div role="group" aria-label="How close were you?" className="mt-3 flex flex-wrap items-center gap-1.5 text-sm">
      <span className="mr-1 font-semibold text-[#0b1530]">How close were you?</span>
      {SAIDS.map((s) => (
        <button
          key={s}
          type="button"
          aria-pressed={pen.said === s}
          onClick={() => pen.say(pen.said === s ? null : s)}
          className={`rounded-full px-3 py-1 font-semibold ${pen.said === s ? SAID_LOOK[s] : "bg-white text-[#41506b] ring-1 ring-[#cbd5e3] hover:bg-[#f4f8fe]"}`}
        >
          {SAID_WORDS[s]}
        </button>
      ))}
    </div>
  );
}

export const SAID_LOOK: Record<Said, string> = { had: "bg-[#0f7a6e]/14 text-[#0a5a51] ring-1 ring-[#0f7a6e]/45", partly: "rs-glass-on", not: "bg-[#f6871f]/16 text-[#8a4504] ring-1 ring-[#b45309]/45" };

/** Their words, then ours: beside each other where there is room, one under the other where there is not. */
export function WriteThenSee({ place, ask, label, placeholder, ours, show, hide = "Hide ours" }: { place: string; ask: string | null; label: string; placeholder: string; ours: string; show: string; hide?: string }) {
  const pen = useWriting(place, ask);
  const [open, setOpen] = useState(!!useContext(PartContext)?.back && !!pen.text);
  return (
    <div className="@container mt-2">
      <div className={`grid gap-3 ${open ? "@xl:grid-cols-2" : ""}`}>
        {pen.on && <Box pen={pen} label={label} placeholder={placeholder} />}
        {open && (
          <div className="min-w-0">
            <p className="flex min-h-6 items-center text-sm font-bold text-[#0f7a6e]">Ours</p>
            <Rich html={ours} className="mt-1 rounded-lg bg-[#eef8f6] px-4 py-3" />
          </div>
        )}
      </div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-2 inline-flex items-center gap-1.5 rounded-lg py-1 font-semibold text-[#1c47a8] hover:underline">
        <ChevronDown aria-hidden className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} /> {open ? hide : show}
      </button>
      {open && pen.on && <HowClose pen={pen} />}
    </div>
  );
}

/** A note of their own under any part: closed until asked for, open once there is one. */
export function OwnNote({ children }: { children?: ReactNode }) {
  const pen = useWriting(NOTE, null);
  // "asked": the student pressed for it, so the cursor goes there.
  const [open, setOpen] = useState<boolean | "asked">(!!pen.text);
  const shown = pen.on && !!open;
  if (!pen.on && !children) return null;
  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-3">
        {children}
        {pen.on && !shown && (
          <button type="button" onClick={() => setOpen("asked")} className="inline-flex items-center gap-1.5 rounded-lg py-1 font-semibold text-[#1c47a8] hover:underline">
            <PenLine aria-hidden className="size-4" /> Write a note here
          </button>
        )}
      </div>
      {shown && (
        <div className="mt-4 rounded-xl bg-[#fffaf0] p-4">
          <Box pen={pen} label="My note" placeholder="What do you want to remember about this part?" autoFocus={open === "asked"} />
        </div>
      )}
    </div>
  );
}
