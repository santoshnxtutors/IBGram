"use client";

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A sheet's two layers: docked to the bottom on a phone, centred above.
 *
 * §10 motion: it slides up over 220ms and leaves over 120ms; under reduced
 * motion it only fades. The entry fill is `backwards`, not `both`, so once it
 * has played the exit classes below are free to move the card again. The
 * backdrop's colour and easing are literals: `::backdrop` does not inherit the
 * theme's custom properties in every browser the site supports.
 */
export const SHEET_DIALOG =
  "m-0 mt-auto max-h-[92dvh] w-full max-w-full border-0 bg-transparent p-0 backdrop:bg-[rgba(11,21,48,0.55)] backdrop:animate-[st-fade_220ms_ease-out_backwards] backdrop:transition-opacity backdrop:duration-120 sm:m-auto sm:max-w-md";
export const SHEET_CARD =
  "max-h-[92dvh] overflow-y-auto rounded-t-[var(--ac-radius)] px-5 pt-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] animate-[st-sheet_220ms_var(--st-ease)_backwards] transition-[opacity,translate] duration-120 motion-reduce:animate-[st-fade_220ms_var(--st-ease)_backwards] sm:rounded-[var(--ac-radius)] sm:p-6";
export const SHEET_CARD_STYLE = {
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  boxShadow: "var(--st-shadow-sheet)",
} as const;

/** The exit: 120ms, by the transitions SHEET_DIALOG and SHEET_CARD already carry. */
export const SHEET_OUT_MS = 120;
export const SHEET_DIALOG_LEAVING = "backdrop:opacity-0";
export const SHEET_CARD_LEAVING = "translate-y-4 opacity-0 motion-reduce:translate-y-0";

/**
 * The exit: `leave()` plays it, then calls `onClose`; `leave(then)` calls
 * `then` instead (CancelSheet's "done"). It resets afterwards, for a dialog
 * that is closed rather than unmounted (More filters). Call it as
 * `() => leave()` from a click, or the event would be taken for `then`.
 */
export function useSheetExit(onClose: () => void) {
  const [leaving, setLeaving] = useState(false);
  const leave = useCallback(
    (then: () => void = onClose) => {
      setLeaving(true);
      setTimeout(() => {
        then();
        setLeaving(false);
      }, SHEET_OUT_MS);
    },
    [onClose],
  );
  return { leaving, leave };
}

/**
 * A modal sheet: a native `<dialog>` shown with `showModal()`, which gives the
 * focus trap, Escape and the inert page behind it for free.
 *
 * Mounted only while open, so opening is the mount and closing is the parent
 * unmounting it. `close()` in the cleanup is what hands focus back to the
 * button that opened it. Escape and a tap on the backdrop call `onClose`;
 * Escape does not shut the dialog itself, so an owner that plays the exit
 * (`useSheetExit`: `leaving`, then unmount 120ms later) gets to.
 *
 * `[data-autofocus]` names the control to start on: React's `autoFocus` fires
 * before `showModal()`, while the dialog is still closed, so it would land on
 * nothing and the browser would pick the first control instead.
 */
export function Sheet({
  labelledBy,
  onClose,
  leaving = false,
  className,
  children,
}: {
  labelledBy: string;
  onClose: () => void;
  /** Plays the 120ms exit. The owner unmounts the sheet once it has run. */
  leaving?: boolean;
  /** For the dialog box, e.g. a wider `sm:max-w-*`. */
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Where the press began. A drag that starts in a field and ends on the
  // backdrop also clicks the dialog itself, and must not throw away the form.
  const pressedBackdrop = useRef(false);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) {
      // jsdom has no showModal; a real browser always does.
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === "function") dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // The cleanup ends in `close`, and so does a second Escape, which a
      // browser may refuse to let a page cancel. StrictMode's dev remount
      // reopens the dialog before that event lands, so only a dialog that is
      // still shut counts as closed.
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      // The card fills the dialog box, so a press that lands on the box
      // itself landed on the backdrop.
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget) onClose();
      }}
      className={cn(SHEET_DIALOG, leaving && SHEET_DIALOG_LEAVING, className)}
    >
      <div className={cn(SHEET_CARD, leaving && SHEET_CARD_LEAVING)} style={SHEET_CARD_STYLE}>
        {children}
      </div>
    </dialog>
  );
}
