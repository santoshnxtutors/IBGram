"use client";

import { Highlighter as Pen, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { type Highlight, HIGHLIGHTS_MAX, type Hue, HUE_LOOK, HUES, paint, wipe } from "@/lib/resources/highlights";

import { afterPress } from "../press";

/**
 * The highlighter: select words in a question and pick a colour; tap a highlight to change or remove it.
 * The browser paints the colours itself (CSS Custom Highlights), so the question's HTML and its maths are
 * never touched. A browser without them simply has no highlighter.
 */

const canPaint = () => typeof CSS !== "undefined" && "highlights" in CSS && typeof window.Highlight !== "undefined";
const never = () => () => undefined;

/* ── Places in a block's text ──────────────────────────────────────── */

const blocksOf = (card: Element) => [...card.querySelectorAll<HTMLElement>("[data-hl]")];

/** A formula is coloured whole: half a fraction means nothing. */
function wholeFormulas(range: Range, block: Element): Range {
  const out = range.cloneRange();
  const formula = (n: Node) => {
    const el = (n instanceof Element ? n : n.parentElement)?.closest(".katex") ?? null;
    return el && block.contains(el) ? el : null;
  };
  const first = formula(range.startContainer);
  const last = formula(range.endContainer);
  if (first) out.setStartBefore(first);
  if (last) out.setEndAfter(last);
  return out;
}

type Place = Pick<Highlight, "block" | "from" | "to" | "of">;

function placeIn(block: HTMLElement, range: Range): Place | null {
  if (!range.intersectsNode(block)) return null;
  const inside = document.createRange();
  inside.selectNodeContents(block);
  if (range.compareBoundaryPoints(Range.START_TO_START, inside) > 0) inside.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, inside) < 0) inside.setEnd(range.endContainer, range.endOffset);
  const whole = wholeFormulas(inside, block);
  const before = document.createRange();
  before.selectNodeContents(block);
  before.setEnd(whole.startContainer, whole.startOffset);
  const text = whole.toString();
  const from = before.toString().length + (text.length - text.trimStart().length);
  const to = from + text.trim().length;
  return from < to ? { block: block.dataset.hl!, from, to, of: block.textContent?.length ?? 0 } : null;
}

function rangeAt(block: HTMLElement, h: Highlight): Range | null {
  if ((block.textContent?.length ?? 0) !== h.of) return null;
  const range = document.createRange();
  const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let done = 0;
  let begun = false;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const end = done + (n.nodeValue?.length ?? 0);
    if (!begun && h.from < end) {
      range.setStart(n, h.from - done);
      begun = true;
    }
    if (h.to <= end) {
      range.setEnd(n, h.to - done);
      return range;
    }
    done = end;
  }
  return null;
}

/* ── One listener for every card on the page ───────────────────────── */

/** `tapped`: opened on a highlight, with nothing selected. */
type Seen = { places: Place[]; box: DOMRect; tapped?: true } | null;
const cards = new Map<Element, (seen: Seen) => void>();
let stopListening: (() => void) | null = null;

function look(range: Range | null) {
  const at = range?.commonAncestorContainer;
  const card = (at instanceof Element ? at : at?.parentElement)?.closest("article") ?? null;
  cards.forEach((tell, el) => {
    if (el !== card || !range) return tell(null);
    const places = blocksOf(el).flatMap((b) => placeIn(b, range) ?? []);
    tell(places.length ? { places, box: range.getBoundingClientRect() } : null);
  });
}

function listen() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let callOff: (() => void) | undefined;
  const chosen = () => {
    const s = document.getSelection();
    return s && !s.isCollapsed && s.rangeCount > 0 ? s.getRangeAt(0) : null;
  };
  // Waits for the end of a drag, and for the handles on a phone to settle.
  const changed = () => {
    clearTimeout(timer);
    callOff?.();
    timer = setTimeout(() => (callOff = afterPress(() => look(chosen()))), 180);
  };
  document.addEventListener("selectionchange", changed);
  return () => {
    clearTimeout(timer);
    callOff?.();
    document.removeEventListener("selectionchange", changed);
  };
}

function watch(card: Element, tell: (seen: Seen) => void) {
  cards.set(card, tell);
  stopListening ??= listen();
  return () => {
    cards.delete(card);
    if (cards.size === 0) {
      stopListening?.();
      stopListening = null;
    }
  };
}

/** The browser's own list of ranges for a colour, shared by every card. */
function layer(hue: Hue) {
  const name = `rs-hl-${hue}`;
  const found = CSS.highlights.get(name);
  if (found) return found;
  const made = new window.Highlight();
  CSS.highlights.set(name, made);
  return made;
}

/* ── On a card ─────────────────────────────────────────────────────── */

export function Highlighter({ highlights, onChange }: { highlights: readonly Highlight[]; onChange: (next: Highlight[]) => void }) {
  const can = useSyncExternalStore(never, canPaint, () => false);
  const root = useRef<HTMLSpanElement | null>(null);
  const [seen, setSeen] = useState<Seen>(null);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const card = can && root.current?.closest("article");
    if (!card) return;
    const blocks = new Map(blocksOf(card).map((b) => [b.dataset.hl, b]));
    const painted = highlights.flatMap((h) => {
      const block = blocks.get(h.block);
      const range = block && rangeAt(block, h);
      return range ? [{ on: layer(h.hue), range }] : [];
    });
    painted.forEach(({ on, range }) => on.add(range));
    return () => painted.forEach(({ on, range }) => on.delete(range));
  }, [can, highlights]);

  useEffect(() => {
    const card = can && root.current?.closest("article");
    if (!card) return;
    // The tap itself moves the caret; "nothing is selected" must not close what the tap has just opened.
    const unwatch = watch(card, (next) => setSeen((was) => next ?? (was?.tapped ? was : null)));
    // A tap on a highlight opens it, as a selection of its words would.
    const tap = (e: MouseEvent) => {
      const block = (e.target as Element).closest<HTMLElement>("[data-hl]");
      if (!block || !document.getSelection()?.isCollapsed) return;
      for (const h of highlights) {
        const range = h.block === block.dataset.hl ? rangeAt(block, h) : null;
        const box = range && [...range.getClientRects()].find((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
        if (box) return setSeen({ places: [h], box, tapped: true });
      }
      setSeen(null);
    };
    (card as HTMLElement).addEventListener("click", tap);
    return () => {
      unwatch();
      (card as HTMLElement).removeEventListener("click", tap);
    };
  }, [can, highlights]);

  useEffect(() => {
    if (!seen) return;
    const close = () => setSeen(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    const away = (e: PointerEvent) => !root.current?.closest("article")?.contains(e.target as Node) && close();
    document.addEventListener("pointerdown", away);
    window.addEventListener("scroll", close, { passive: true, capture: true });
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("scroll", close, { capture: true });
      document.removeEventListener("keydown", key);
    };
  }, [seen]);

  if (!can) return null;
  const done = (next: Highlight[]) => {
    onChange(next);
    document.getSelection()?.removeAllRanges();
    setSeen(null);
  };
  const covered = !!seen && seen.places.some((p) => wipe(highlights, p).length !== highlights.length || highlights.some((h) => h.block === p.block && h.from < p.to && h.to > p.from));
  const full = highlights.length >= HIGHLIGHTS_MAX;
  const width = covered ? 330 : 290;
  return (
    <span ref={root} className="contents">
      <button type="button" aria-expanded={help} onClick={() => setHelp(!help)} className="inline-flex items-center gap-1 font-semibold text-[#1c47a8] hover:underline">
        <Pen aria-hidden className="size-3.5" /> Highlight
      </button>
      {highlights.length > 0 && (
        <button type="button" onClick={() => done([])} className="font-semibold text-[#41506b] hover:underline">
          {`Clear ${highlights.length} ${highlights.length === 1 ? "highlight" : "highlights"}`}
        </button>
      )}
      {help && (
        <span className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 text-[#41506b]">
          Select words in the question, then pick a colour. Tap a highlight to change or remove it.
          {HUES.map((hue) => (
            <span key={hue} className="rounded px-1.5 text-[#0b1530]" style={{ background: HUE_LOOK[hue].fill }}>
              {HUE_LOOK[hue].label}
            </span>
          ))}
        </span>
      )}
      {seen && (
        <span
          role="group"
          aria-label="Highlight these words"
          // Pressing a colour must not drop the selection first.
          onMouseDown={(e) => e.preventDefault()}
          className="fixed z-50 flex items-center gap-1 rounded-xl border border-[#cbd5e3] bg-white p-1.5 text-sm shadow-[0_18px_40px_-18px_rgba(11,21,48,.55)]"
          style={{
            left: Math.max(8, Math.min(seen.box.left, document.documentElement.clientWidth - width - 8)),
            // Under the words, where a phone's own menu is not; above them at the foot of the screen.
            top: seen.box.bottom + 64 > window.innerHeight ? seen.box.top - 56 : seen.box.bottom + 10,
          }}
        >
          {full ? (
            <span className="px-2 py-1 text-[#41506b]">{`${HIGHLIGHTS_MAX} is the most for one question.`}</span>
          ) : (
            HUES.map((hue) => (
              <button key={hue} type="button" onClick={() => done(seen.places.reduce<Highlight[]>((all, p) => paint(all, { block: p.block, from: p.from, to: p.to, of: p.of, hue }), [...highlights]))} className="rounded-lg px-2.5 py-1.5 font-semibold text-[#0b1530] hover:ring-2 hover:ring-[#1c47a8]" style={{ background: HUE_LOOK[hue].fill }}>
                {HUE_LOOK[hue].label}
              </button>
            ))
          )}
          {covered && (
            <button type="button" aria-label="Remove highlight" onClick={() => done(seen.places.reduce<Highlight[]>((all, p) => wipe(all, p), [...highlights]))} className="grid size-8 place-items-center rounded-lg text-[#41506b] hover:bg-[#f4f8fe]">
              <X aria-hidden className="size-4" />
            </button>
          )}
        </span>
      )}
    </span>
  );
}
