"use client";

/**
 * "More filters" (designstudent.md §7): the facets that are not on show, in a
 * sheet.
 *
 * Unlike the booking sheet, this dialog is never unmounted. It sits inside the
 * GET form, so its fields are part of every search: closing the sheet keeps
 * what was picked, and "Show tutors" under the visible filters sends it too.
 * `showModal()` gives the focus trap, Escape and the inert page behind it.
 */
import { useRef, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";

import {
  SHEET_CARD,
  SHEET_CARD_LEAVING,
  SHEET_CARD_STYLE,
  SHEET_DIALOG,
  SHEET_DIALOG_LEAVING,
  studentButton,
  useSheetExit,
} from "@/components/student";
import { cn } from "@/lib/utils";

export function MoreFilters({
  set,
  className,
  children,
}: {
  /** How many of the facets inside are narrowing the list right now. */
  set: number;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Where the press began. A drag from a field out onto the backdrop must not close the sheet.
  const pressedBackdrop = useRef(false);
  const close = () => ref.current?.close();
  // Escape, the backdrop and Close play the 120ms exit; "Show tutors" does not wait.
  const { leaving, leave } = useSheetExit(close);

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => ref.current?.showModal()}
        {...studentButton("ghost", className)}
      >
        <SlidersHorizontal aria-hidden className="size-4 shrink-0" />
        More filters
        {set > 0 && (
          <span
            className="ac-num grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[length:var(--ac-text-xs)] font-bold"
            style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" }}
          >
            {set}
            <span className="sr-only"> set</span>
          </span>
        )}
      </button>

      <dialog
        ref={ref}
        aria-labelledby="more-filters-title"
        onPointerDown={(event) => {
          pressedBackdrop.current = event.target === event.currentTarget;
        }}
        onClick={(event) => {
          if (pressedBackdrop.current && event.target === event.currentTarget) leave();
        }}
        onCancel={(event) => {
          event.preventDefault();
          leave();
        }}
        className={cn(SHEET_DIALOG, "sm:max-w-2xl", leaving && SHEET_DIALOG_LEAVING)}
      >
        <div className={cn(SHEET_CARD, leaving && SHEET_CARD_LEAVING)} style={SHEET_CARD_STYLE}>
          <div className="flex items-start justify-between gap-3">
            <h2
              id="more-filters-title"
              className="st-display text-[1.375rem] font-bold leading-tight"
              style={{ color: "var(--ac-navy-900)" }}
            >
              More filters
            </h2>
            <button type="button" onClick={() => leave()} {...studentButton("ghost", "shrink-0 px-3")}>
              Close
            </button>
          </div>

          <div className="mt-5 grid min-w-0 gap-4 sm:grid-cols-2">{children}</div>

          <div className="mt-6 border-t border-[var(--ac-line)] pt-4">
            {/* Closed first: the search navigates in place, and an open modal would outlive it. */}
            <button type="submit" onClick={close} {...studentButton("primary", "w-full sm:w-auto")}>
              Show tutors
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
