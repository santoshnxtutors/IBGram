"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, Search } from "lucide-react";

export type Option = { value: string; label: string; hint?: string; pinned?: boolean };

const trigger =
  "h-12 w-full rounded-xl border border-border bg-background px-4 font-semibold outline-none transition focus:border-primary";
const menu = "border-border bg-card text-foreground";

/** The menu panel on the admin console and the dashboards, which use the `--ac-*` tokens. */
export const AC_MENU = "border-[var(--ac-line)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";
const optionClass = "block w-full px-4 py-2.5 text-left text-sm font-semibold transition hover:bg-primary/10";

/** Viewport coordinates for the open menu. */
export type MenuBox = { left: number; width: number; top?: number; bottom?: number; maxHeight: number };

const GAP = 8;
/** Never let the menu touch the viewport edge. */
const EDGE = 12;
/** Long option labels ("AED - United Arab Emirates Dirham") need room to sit on one line. */
const MIN_WIDTH = 288;
/** Below this there is no point opening downwards — flip instead. */
const COMFORTABLE = 240;
/**
 * Tallest the menu ever gets. Without a cap a flipped menu filled the whole
 * space above the trigger, ran under the sticky site header and hid its own
 * search box. Ten options plus the search field is plenty; the list scrolls.
 */
const MAX_HEIGHT = 360;

/**
 * Where to draw the menu, given the trigger and the viewport.
 *
 * Pure because the alternative is checking it by opening a dropdown and
 * squinting, which is how it shipped clipped in the first place.
 */
export function placeMenu(
  trigger: { top: number; bottom: number; left: number; width: number },
  /** `topInset`: the bottom edge of a sticky header the menu must not slide under. */
  viewport: { width: number; height: number; topInset?: number },
): MenuBox {
  const below = viewport.height - trigger.bottom - GAP - EDGE;
  const above = trigger.top - GAP - EDGE - (viewport.topInset ?? 0);

  // Grow past a narrow trigger for long labels, but never past the viewport.
  const width = Math.min(Math.max(trigger.width, MIN_WIDTH), viewport.width - EDGE * 2);
  // Left-aligned with the trigger, pushed back in if that would overflow.
  const left = Math.min(Math.max(EDGE, trigger.left), Math.max(EDGE, viewport.width - width - EDGE));

  // Downwards is the expected direction; only flip when it is genuinely cramped
  // AND there is more room the other way. Flipping for a few pixels is worse
  // than a slightly short list — the menu jumps about as the page scrolls.
  return below >= COMFORTABLE || below >= above
    ? { left, width, top: trigger.bottom + GAP, maxHeight: Math.min(MAX_HEIGHT, Math.max(120, below)) }
    : { left, width, bottom: viewport.height - trigger.top + GAP, maxHeight: Math.min(MAX_HEIGHT, Math.max(120, above)) };
}

/** Bottom edge of the site's sticky/fixed header, or 0 when there is none on screen. */
function stickyHeaderBottom(): number {
  const header = document.querySelector("header");
  if (!header) return 0;
  const position = getComputedStyle(header).position;
  if (position !== "sticky" && position !== "fixed") return 0;
  return Math.max(0, header.getBoundingClientRect().bottom);
}

/**
 * Dropdown that always opens below its button, with a search box above the list.
 * Unlike a native <select>, whose popup the browser paints light whatever the
 * page says, this is page markup — so it stays readable on the dark admin
 * palette. Secondary text uses opacity, not a colour, so it inherits whichever
 * text colour the caller sets.
 */
export function SearchSelect({
  name,
  label,
  value: controlled,
  defaultValue = "",
  onChange,
  options,
  placeholder = "Select",
  searchPlaceholder,
  className,
  style,
  menuClassName,
  id,
  disabled,
}: {
  /** The form field the choice is posted as. Optional for a picker that only drives `onChange`. */
  name?: string;
  label: string;
  /** Controlled. Leave out and pass `defaultValue` to let the picker hold its own choice, like a native select. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  options: Option[];
  placeholder?: string;
  searchPlaceholder: string;
  /** Trigger button styling; defaults to the public-site field look. */
  className?: string;
  /** Trigger inline style, so a field helper returning `{ className, style }` can be spread on as on a select. */
  style?: CSSProperties;
  /** Panel background/text; override wherever the theme tokens are not in play. */
  menuClassName?: string;
  /** Put on the trigger, so a `<label htmlFor>` names it. */
  id?: string;
  disabled?: boolean;
}) {
  const [own, setOwn] = useState(defaultValue);
  const value = controlled ?? own;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();
  const haystack = (o: Option) => `${o.label} ${o.hint ?? ""}`.toLowerCase();
  const matches = options.filter((o) => !o.pinned && haystack(o).includes(q));
  const pinned = options.filter((o) => o.pinned);
  const selected = options.find((o) => o.value === value);

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  /**
   * Position the open menu in VIEWPORT coordinates.
   *
   * It used to be `absolute`, which meant any ancestor with `overflow-hidden`
   * cut it off — and the cards this control sits in all have it, to clip
   * their own rounded corners. On the tutor profile the currency list was
   * sliced through the middle of an option at the card's bottom edge, with the
   * rest of the currencies unreachable. Nothing in the component was wrong,
   * which is why it survived review: the bug was three parents up.
   *
   * `fixed` is the fix rather than a portal. A fixed element is laid out
   * against the viewport, so an ancestor's `overflow-hidden` does not clip it,
   * and keeping the menu a DOM child of the trigger means the outside-click
   * handler above still works by `contains()` — a portal would have broken
   * that and needed its own.
   *
   * (A fixed element IS trapped by an ancestor with `transform`, `filter` or
   * `contain`, since those become its containing block. None of the shells this
   * renders in use one.)
   *
   * Written straight to the node in a layout effect rather than held in state:
   * it runs before paint, so the menu is never seen at 0,0, and it keeps
   * scrolling free of a React render per frame.
   */
  useLayoutEffect(() => {
    if (!open) return;

    const place = () => {
      const trigger = box.current;
      const el = panel.current;
      if (!trigger || !el) return;

      const r = trigger.getBoundingClientRect();
      const at = placeMenu(r, { width: window.innerWidth, height: window.innerHeight, topInset: stickyHeaderBottom() });

      el.style.left = `${at.left}px`;
      el.style.width = `${at.width}px`;
      el.style.maxHeight = `${at.maxHeight}px`;
      el.style.top = at.top === undefined ? "auto" : `${at.top}px`;
      el.style.bottom = at.bottom === undefined ? "auto" : `${at.bottom}px`;
      el.style.visibility = "visible";
    };

    place();
    // Capture, so it follows a scrolling PANE and not just the window.
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  function pick(next: string) {
    setOwn(next);
    onChange?.(next);
    setOpen(false);
    setQuery("");
  }

  return (
    <div ref={box} className="relative">
      {name && <input type="hidden" name={name} value={value} />}
      <button
        type="button"
        id={id}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        style={style}
        onClick={() => setOpen((isOpen) => !isOpen)}
        className={`${className ?? trigger} flex items-center justify-between gap-2 text-left disabled:cursor-not-allowed disabled:opacity-55`}
      >
        <span className={`truncate ${selected ? "" : "opacity-60"}`} suppressHydrationWarning>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown className={`size-4 shrink-0 transition ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>

      {open && (
        <div
          ref={panel}
          // Hidden for the single frame before the layout effect measures it.
          style={{ position: "fixed", top: 0, left: 0, visibility: "hidden" }}
          className={`z-[60] flex flex-col overflow-hidden rounded-xl border shadow-xl shadow-black/30 ${menuClassName ?? menu}`}
        >
          {/**
            * One field, not a field inside a field.
            *
            * The icon used to sit in a bordered row NEXT to the input, so the
            * shell's `input:focus-visible` ring drew a second, smaller box
            * inside the first the moment this autofocused. Absolute-positioning
            * the icon over a single input means the house focus treatment lands
            * on the thing the tutor is actually typing into.
            */}
          <div className="relative shrink-0 border-b border-current/15 p-2">
            <Search className="pointer-events-none absolute left-5 top-1/2 size-4 -translate-y-1/2 opacity-60" aria-hidden />
            <input
              autoFocus
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Enter picks the first match instead of submitting the form.
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (matches[0]) pick(matches[0].value);
                }
              }}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="h-10 w-full rounded-lg bg-current/5 pl-9 pr-3 text-sm font-semibold text-inherit placeholder:opacity-60 outline-none"
            />
          </div>
          {/* min-h-0 so the list, not the panel, is what scrolls. */}
          <div role="listbox" aria-label={label} className="min-h-0 flex-1 overflow-y-auto py-1">
            {matches.map((o) => (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={o.value === value}
                onClick={() => pick(o.value)}
                className={`${optionClass} ${o.value === value ? "bg-primary/10 text-primary" : ""}`}
              >
                {o.label}
                {o.hint && <span className="block text-xs font-medium opacity-70">{o.hint}</span>}
              </button>
            ))}
            {matches.length === 0 && <p className="px-4 py-3 text-sm opacity-70">No results found</p>}
            {pinned.map((o) => (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={o.value === value}
                onClick={() => pick(o.value)}
                className={`${optionClass} border-t border-current/15 opacity-75`}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
