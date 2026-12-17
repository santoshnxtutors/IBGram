"use client";

import { type KeyboardEvent, type MutableRefObject, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Grid3x3, Square } from "lucide-react";

import type { BoardElement, BoardView } from "@/lib/studio/board";
import { PAPER_COLOURS, type Paper, type PaperColour, isDarkPaper } from "@/lib/studio/pages";

/**
 * The tutor's pen box: a pen in one click, the ink, how wide it writes, and
 * the paper under it.
 *
 * Excalidraw's own panel is generic: a highlighter and back was six settings,
 * changed mid-sentence. Here a pen is one click, and it is the pen the tutor
 * last held in this browser.
 *
 * The paper is the open page's, and every screen in the room shows it. Only
 * the tutor changes it, from here; the board applies it on every screen.
 */

/** Excalidraw's three settings for what is drawn next. Its own panel changes them too, for shapes and text. */
export type Ink = { currentItemStrokeColor: string; currentItemStrokeWidth: number; currentItemOpacity: number };

/** The slice of Excalidraw's API the pen box uses. The board's is wider. */
export type PenApi = {
  getAppState: () => BoardView & { selectedElementIds?: Readonly<Record<string, true>> };
  getSceneElementsIncludingDeleted: () => readonly BoardElement[];
  updateScene: (scene: {
    elements?: readonly BoardElement[];
    appState?: Ink;
    captureUpdate: "IMMEDIATELY" | "NEVER";
  }) => void;
  setActiveTool: (tool: { type: "freedraw" }) => void;
};

/** The pen in hand, and the ink it goes back to after the highlighter. */
type Pen = { colour: string; width: number; opacity: number; ink: string };

/** Excalidraw's own black, which the board drew in before it had a pen box. */
const BLACK = "#1e1e1e";
const WHITE = "#ffffff";

export const INKS = [
  { name: "Black", colour: BLACK },
  { name: "Blue", colour: "#1971c2" },
  { name: "Red", colour: "#e03131" },
  { name: "Green", colour: "#2f9e44" },
  { name: "Orange", colour: "#e8590c" },
  { name: "Purple", colour: "#7048e8" },
  { name: "White", colour: WHITE },
] as const;

export const PENS = [
  { name: "Fine", width: 1 },
  { name: "Pen", width: 2 },
  { name: "Marker", width: 4 },
  { name: "Thick", width: 6 },
] as const;

/** Wide, and a third as strong, so the working under it still reads. */
export const HIGHLIGHTER = { colour: "#fcc419", width: 8, opacity: 35 };

const PAPER_NAMES: Record<PaperColour, string> = {
  white: "White",
  cream: "Cream",
  blue: "Light blue",
  green: "Blackboard",
  black: "Black",
};

export const PEN_KEY = "ibgram.studio.pen";

/** Excalidraw's own first pen, so a browser with nothing remembered draws as the board always has. */
const FIRST: Pen = { colour: BLACK, width: 2, opacity: 100, ink: BLACK };

/** The pen this browser last held. Storage throws in a private window, and what it holds may not be ours. */
function recalled(): Pen {
  try {
    const kept = JSON.parse(localStorage.getItem(PEN_KEY) ?? "null") as Partial<Pen> | null;
    const colour = (value: unknown) => typeof value === "string" && /^#[0-9a-f]{3,8}$/i.test(value);
    const within = (value: unknown, low: number, high: number) => typeof value === "number" && value >= low && value <= high;
    if (kept && colour(kept.colour) && colour(kept.ink) && within(kept.width, 1, 12) && within(kept.opacity, 0, 100)) {
      return { colour: kept.colour!, ink: kept.ink!, width: kept.width!, opacity: kept.opacity! };
    }
  } catch {
    // Nothing kept, or nothing readable: the first pen.
  }
  return FIRST;
}

/**
 * Black ink turns white on a dark page, and white turns black on a light one.
 * Any other ink was chosen, and stays. Nothing already drawn changes colour.
 */
const forPaper = (pen: Pen, dark: boolean): Pen => {
  const swap = (colour: string) => (dark && colour === BLACK ? WHITE : !dark && colour === WHITE ? BLACK : colour);
  return { ...pen, colour: swap(pen.colour), ink: swap(pen.ink) };
};

const inkOf = (pen: Pen): Ink => ({
  currentItemStrokeColor: pen.colour,
  currentItemStrokeWidth: pen.width,
  currentItemOpacity: pen.opacity,
});

const nonce = () => Math.floor(Math.random() * 2 ** 31);

/** What the pen box never restyles: Excalidraw's elements with no ink of their own. */
const NO_INK: ReadonlySet<unknown> = new Set(["image", "frame", "magicframe", "embeddable", "iframe"]);

const STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** The arrow keys move through a group and choose as they go, as radio buttons do. */
function arrows(event: KeyboardEvent<HTMLElement>) {
  const step = STEPS[event.key];
  if (!step) return;
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const next = radios[(radios.indexOf(event.target as HTMLElement) + step + radios.length) % radios.length];
  event.preventDefault();
  next?.focus();
  next?.click();
}

function Choices({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <p id={id} className="text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
        {label}
      </p>
      <div role="radiogroup" aria-labelledby={id} onKeyDown={arrows} className="flex flex-wrap gap-1.5">
        {children}
      </div>
    </div>
  );
}

/** One choice in a group: the chosen one takes the Tab stop, or the first when none is chosen. */
const radio = (checked: boolean, index: number, group: readonly boolean[]) => ({
  type: "button" as const,
  role: "radio",
  "aria-checked": checked,
  tabIndex: checked || (index === 0 && !group.includes(true)) ? 0 : -1,
});

const option =
  "inline-flex min-h-11 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-sm)]";
const optionStyle = (on: boolean) =>
  on
    ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-50)", color: "var(--ac-navy-700)", fontWeight: 600 }
    : { borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

type Props = {
  api: PenApi | null;
  /** The open page's paper. */
  paper: Paper;
  /** The tutor's choice of paper for the open page, for the whole room. */
  onPaper: (paper: Paper) => void;
  /** Filled here; the board hands it what Excalidraw reports, so the chip shows what its own panel set. */
  syncRef: MutableRefObject<((ink: Partial<Ink>) => void) | null>;
};

export function PenMenu({ api, paper, onPaper, syncRef }: Props) {
  const dark = isDarkPaper(paper.colour);
  const [pen, setPen] = useState(() => forPaper(recalled(), dark));

  // The ink follows the page as it opens or changes, in this same render: React's
  // "adjusting state when a prop changes", not an effect that renders twice.
  const [onDark, setOnDark] = useState(dark);
  if (dark !== onDark) {
    setOnDark(dark);
    setPen((held) => forPaper(held, dark));
  }

  useEffect(() => {
    try {
      localStorage.setItem(PEN_KEY, JSON.stringify(pen));
    } catch {
      // Still this lesson's pen; the next one starts with the first.
    }
  }, [pen]);

  /** What Excalidraw was last told, so its own report of it is not news. */
  const told = useRef<Pen | null>(null);
  useEffect(() => {
    if (!api) return;
    told.current = pen;
    api.updateScene({ appState: inkOf(pen), captureUpdate: "NEVER" });
  }, [api, pen]);

  // Heard only once the pen above has gone on: Excalidraw's first report is its own
  // defaults, and taking that as the tutor's change would replace the remembered pen.
  useEffect(() => {
    if (!api) return;
    syncRef.current = ({ currentItemStrokeColor: colour, currentItemStrokeWidth: width, currentItemOpacity: opacity }) => {
      const now = told.current;
      if (!now || typeof colour !== "string" || typeof width !== "number" || typeof opacity !== "number") return;
      if (colour === now.colour && width === now.width && opacity === now.opacity) return;
      told.current = { ...now, colour, width, opacity };
      setPen((held) => ({ colour, width, opacity, ink: opacity === 100 ? colour : held.ink }));
    };
    return () => {
      syncRef.current = null;
    };
  }, [api, syncRef]);

  /** For the next strokes and, in one step Undo takes back, for any that are selected. */
  const choose = (next: Pen, restyle: Record<string, string | number>, takePen = false) => {
    if (api) {
      const selected: Readonly<Record<string, true>> = api.getAppState().selectedElementIds ?? {};
      const elements = api.getSceneElementsIncludingDeleted();
      // Strokes, shapes and text. A picture stays selected once it is put down, and the highlighter faded it for the class.
      const inked = (element: BoardElement) => selected[element.id] && !element.isDeleted && !NO_INK.has(element.type);
      if (elements.some(inked)) {
        // A new version of each, which is what the board sends the class.
        api.updateScene({
          elements: elements.map((element) =>
            inked(element)
              ? { ...element, ...restyle, version: element.version + 1, versionNonce: nonce(), updated: Date.now() }
              : element,
          ),
          captureUpdate: "IMMEDIATELY",
        });
      }
      if (takePen) api.setActiveTool({ type: "freedraw" });
    }
    setPen(next);
  };

  // A pen keeps its ink; after the highlighter, that is the ink before it.
  const pickPen = (width: number) => {
    const colour = pen.opacity === 100 ? pen.colour : pen.ink;
    choose({ colour, width, opacity: 100, ink: colour }, { strokeWidth: width, opacity: 100 }, true);
  };
  const pickHighlighter = () =>
    choose(
      { ...pen, ...HIGHLIGHTER },
      { strokeColor: HIGHLIGHTER.colour, strokeWidth: HIGHLIGHTER.width, opacity: HIGHLIGHTER.opacity },
      true,
    );
  const pickInk = (colour: string) => choose({ ...pen, colour, opacity: 100, ink: colour }, { strokeColor: colour });
  const pickWidth = (width: number) => choose({ ...pen, width }, { strokeWidth: width });

  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const dialogId = useId();
  const widthId = useId();
  const captionId = useId();

  useEffect(() => {
    if (!open) return;
    // In at the pen in hand, so the arrow keys start from there.
    dialog.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')?.focus();
    // Before the board takes the press: a stroke started outside the box closes it and still draws.
    const away = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    // Here and no further: the classroom's own Escape leaves the full board.
    event.stopPropagation();
    setOpen(false);
    chip.current?.focus();
  };

  const highlighting = pen.colour === HIGHLIGHTER.colour && pen.opacity < 100;
  const pens = [...PENS.map(({ width }) => !highlighting && pen.opacity === 100 && pen.width === width), highlighting];
  const inks = INKS.map(({ colour }) => pen.opacity === 100 && pen.colour === colour);
  const styles = [paper.style === "plain", paper.style === "graph"];
  const colours = (Object.keys(PAPER_COLOURS) as PaperColour[]).map((colour) => colour === paper.colour);
  const inkName = highlighting
    ? "highlighter"
    : `${INKS.find(({ colour }) => colour === pen.colour)?.name.toLowerCase() ?? "own colour"} ink`;

  return (
    <div ref={box} className="relative shrink-0" onKeyDown={onKeyDown}>
      <button
        ref={chip}
        type="button"
        onClick={() => setOpen((on) => !on)}
        aria-label={`Pen: ${inkName}, width ${pen.width}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        title="Pen, ink and paper"
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold"
        style={
          open
            ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }
            : { borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
        }
      >
        <span
          aria-hidden
          className="size-3.5 shrink-0 rounded-full border"
          style={{ background: pen.colour, opacity: pen.opacity / 100, borderColor: "var(--ac-line-strong)" }}
        />
        Pen
        <span aria-hidden className="ac-num" style={{ color: "var(--ac-ink-3)" }}>
          {pen.width}
        </span>
        <ChevronDown aria-hidden size={14} />
      </button>

      {open && (
        <div
          ref={dialog}
          id={dialogId}
          role="dialog"
          aria-label="Pen, ink and paper"
          className="absolute right-0 top-full z-30 mt-1 flex max-h-[min(70vh,calc(100dvh-14rem))] w-[min(23rem,calc(100vw-1.5rem))] flex-col gap-3 overflow-y-auto rounded-[var(--ac-radius)] border p-3 shadow-xl"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
        >
          <Choices label="Pens">
            {PENS.map(({ name, width }, index) => (
              <button
                key={name}
                {...radio(pens[index]!, index, pens)}
                onClick={() => pickPen(width)}
                className={option}
                style={optionStyle(pens[index]!)}
              >
                <span aria-hidden className="w-4 rounded-full" style={{ height: width, background: "currentColor" }} />
                {name}
              </button>
            ))}
            <button
              {...radio(highlighting, PENS.length, pens)}
              onClick={pickHighlighter}
              className={option}
              style={optionStyle(highlighting)}
            >
              <span aria-hidden className="w-4 rounded-sm" style={{ height: HIGHLIGHTER.width, background: HIGHLIGHTER.colour }} />
              Highlighter
            </button>
          </Choices>

          <Choices label="Ink">
            {INKS.map(({ name, colour }, index) => (
              <button
                key={name}
                {...radio(inks[index]!, index, inks)}
                onClick={() => pickInk(colour)}
                aria-label={name}
                title={name}
                className="inline-flex size-11 items-center justify-center rounded-full border"
                style={{
                  background: colour,
                  borderColor: "var(--ac-line-strong)",
                  ...(inks[index] ? { outline: "2px solid var(--ac-navy-500)", outlineOffset: 2 } : {}),
                }}
              >
                {inks[index] && <Check aria-hidden size={16} style={{ color: colour === WHITE ? BLACK : WHITE }} />}
              </button>
            ))}
          </Choices>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
              <label htmlFor={widthId}>Width</label>
              <span aria-hidden className="ac-num">
                {pen.width}
              </span>
            </div>
            <input
              id={widthId}
              type="range"
              min={1}
              max={12}
              step={1}
              value={pen.width}
              onChange={(event) => pickWidth(Number(event.target.value))}
              aria-describedby={captionId}
              className="min-h-11 w-full"
              style={{ accentColor: "var(--ac-navy-500)" }}
            />
            <p id={captionId} className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              Changes the next strokes, and any you have selected
            </p>
          </div>

          <div className="flex flex-col gap-3 border-t pt-3" style={{ borderColor: "var(--ac-line)" }}>
            <Choices label="Paper">
              {(["plain", "graph"] as const).map((style, index) => (
                <button
                  key={style}
                  {...radio(styles[index]!, index, styles)}
                  onClick={() => onPaper({ ...paper, style })}
                  className={option}
                  style={optionStyle(styles[index]!)}
                >
                  {style === "plain" ? <Square aria-hidden size={16} /> : <Grid3x3 aria-hidden size={16} />}
                  {style === "plain" ? "Plain" : "Graph paper"}
                </button>
              ))}
            </Choices>
            <Choices label="Page colour">
              {(Object.keys(PAPER_COLOURS) as PaperColour[]).map((colour, index) => (
                <button
                  key={colour}
                  {...radio(colours[index]!, index, colours)}
                  onClick={() => onPaper({ ...paper, colour })}
                  className={option}
                  style={optionStyle(colours[index]!)}
                >
                  <span
                    aria-hidden
                    className="size-4 shrink-0 rounded-full border"
                    style={{ background: PAPER_COLOURS[colour], borderColor: "var(--ac-line-strong)" }}
                  />
                  {PAPER_NAMES[colour]}
                </button>
              ))}
            </Choices>
            <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              The whole class sees this page&apos;s paper. On a dark page, black ink turns white.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
