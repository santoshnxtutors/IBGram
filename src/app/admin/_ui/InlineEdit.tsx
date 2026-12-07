"use client";

import { useEffect, useId, useRef, useState } from "react";

import { editInlineAction, type InlineEditResult } from "../_lib/inline-edit-actions";

/**
 * One editable cell.
 *
 * Reads as plain text until it is activated, because a table of 50 dropdowns is
 * unreadable and because most visits to a row are to read it, not change it.
 * The resting state is a button, so a click, Enter and Space all open the editor
 * with no key handling of our own, and the cell is a tab stop that announces
 * itself rather than a div that only answers to a mouse.
 *
 * The save is optimistic: the new value shows at once and is put back, with the
 * reason the server gave, if the server refuses. A cell that silently reverted
 * would look exactly like a click that never registered, so the operator would
 * try again instead of reading the refusal.
 */

type Option = { value: string; label: string };

/** Only what both a <select> and an <input> keydown give us. */
type KeyLike = { key: string; preventDefault: () => void; stopPropagation: () => void };

export function InlineEdit({
  editKey,
  id,
  value,
  options,
  label,
  type,
}: {
  /** A key from the inline-edit registry. Everything else is read server-side. */
  editKey: string;
  id: string;
  value: string;
  options?: Option[];
  label: string;
  type?: "enum" | "text";
}) {
  const kind = type ?? (options ? "enum" : "text");

  const [current, setCurrent] = useState(value);
  const [draft, setDraft] = useState(value);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const buttonRef = useRef<HTMLButtonElement | null>(null);
  /**
   * The value last sent to the server, read and written synchronously.
   *
   * State alone is not enough: Enter commits and then unmounts the control,
   * whose blur handler also commits — and both handlers close over the same
   * render, so both would see the old `current` and send the same change twice,
   * writing two audit rows for one edit.
   */
  const sentRef = useRef(value);
  /** Set while closing, so a blur fired by the unmount cannot undo an Escape. */
  const closingRef = useRef(false);
  /** Only set when the editor was opened, so the effect never steals focus on mount. */
  const refocusRef = useRef(false);

  const statusId = useId();

  useEffect(() => {
    if (editing || !refocusRef.current) return;
    refocusRef.current = false;
    buttonRef.current?.focus();
  }, [editing]);

  function activate() {
    // One save in flight at a time, so two responses cannot land out of order
    // and leave the cell showing the earlier of two edits.
    if (busy) return;
    setDraft(current);
    setError(null);
    setSaved(false);
    refocusRef.current = true;
    closingRef.current = false;
    setEditing(true);
  }

  function cancel() {
    setDraft(current);
    setError(null);
    closingRef.current = true;
    setEditing(false);
  }

  async function commit(next: string) {
    const candidate = kind === "text" ? next.trim() : next;
    closingRef.current = true;
    setEditing(false);
    if (candidate === sentRef.current) return;

    const previous = sentRef.current;
    sentRef.current = candidate;
    setCurrent(candidate);
    setDraft(candidate);
    setError(null);
    setSaved(false);
    setBusy(true);

    const data = new FormData();
    data.set("key", editKey);
    data.set("id", id);
    data.set("value", candidate);

    let result: InlineEditResult;
    try {
      result = await editInlineAction(data);
    } catch {
      result = { ok: false, error: "That did not save — the connection dropped. Nothing was changed." };
    }

    setBusy(false);

    if (!result.ok) {
      sentRef.current = previous;
      setCurrent(previous);
      setDraft(previous);
      setError(result.error);
      return;
    }

    // Settle on what was stored, not on what was typed: text comes back trimmed.
    sentRef.current = result.value;
    setCurrent(result.value);
    setDraft(result.value);
    setSaved(true);
  }

  function handleKey(event: KeyLike, typed: string) {
    if (event.key === "Enter") {
      event.preventDefault();
      // The row is a link and the table has its own key handling; neither
      // should see a keystroke meant for this editor.
      event.stopPropagation();
      void commit(typed);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }

  function handleBlur(typed: string) {
    if (closingRef.current) {
      closingRef.current = false;
      return;
    }
    void commit(typed);
  }

  const live = error ?? (saved ? `${label} saved.` : null);

  if (editing) {
    return (
      <span className="inline-flex max-w-full items-center">
        {kind === "enum" ? (
          <select
            autoFocus
            aria-label={label}
            value={draft}
            style={controlStyle}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => handleKey(event, event.currentTarget.value)}
            onBlur={(event) => handleBlur(event.currentTarget.value)}
            // The editor sits inside a row that navigates on click.
            onClick={(event) => event.stopPropagation()}
          >
            {(options ?? []).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            autoFocus
            type="text"
            aria-label={label}
            value={draft}
            style={controlStyle}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => handleKey(event, event.currentTarget.value)}
            onBlur={(event) => handleBlur(event.currentTarget.value)}
            onClick={(event) => event.stopPropagation()}
          />
        )}
      </span>
    );
  }

  const shown =
    kind === "enum" ? (options?.find((option) => option.value === current)?.label ?? current) : current;

  return (
    <span className="inline-flex max-w-full flex-col items-start gap-0.5">
      <button
        ref={buttonRef}
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          activate();
        }}
        aria-busy={busy || undefined}
        aria-describedby={error ? statusId : undefined}
        title={`Edit ${label}`}
        style={{
          font: "inherit",
          textAlign: "left",
          maxWidth: "100%",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          cursor: busy ? "progress" : "pointer",
          color: "var(--ac-ink)",
          // A standing hint that the cell is editable. Hover alone would hide
          // it from touch and from anyone not already looking for it.
          borderBottom: "1px dashed var(--ac-line-strong)",
          // Dimmed, not disabled: a disabled button loses focus mid-save and
          // strands the keyboard.
          opacity: busy ? 0.55 : 1,
        }}
      >
        {shown === "" ? "—" : shown}
      </button>

      {/* One live region for both outcomes. The error is shown, because a
          reverted value with no explanation reads as a click that missed; a
          success is announced but not repeated 50 times down the column — the
          changed value is the visual confirmation. */}
      <span
        id={statusId}
        role="status"
        aria-live="polite"
        className={error ? undefined : "sr-only"}
        style={error ? { fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" } : undefined}
      >
        {live}
      </span>
    </span>
  );
}

const controlStyle: React.CSSProperties = {
  font: "inherit",
  fontSize: "var(--ac-text-sm)",
  color: "var(--ac-ink)",
  background: "var(--ac-surface)",
  border: "1px solid var(--ac-line-strong)",
  borderRadius: "var(--ac-radius-sm)",
  padding: "2px 6px",
  maxWidth: "100%",
};
