"use client";

import { type ReactNode, useId, useState } from "react";

/**
 * The console's form controls (adminplan §4.8, Forms and Feedback).
 *
 * Native elements wherever the platform has one — a date input, a file input,
 * a fieldset — so keyboard, screen-reader and mobile behaviour come from the
 * browser rather than from code here. Every control has a visible label tied
 * to it, and an error is announced and linked with aria-describedby.
 */

const LABEL_STYLE = { fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" } as const;
const HINT_STYLE = { fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" } as const;
export const INPUT_CLASS = "w-full rounded-[var(--ac-radius-sm)] border px-3 py-2";
export const INPUT_STYLE = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
} as const;

/** What a `Field` hands its control so the label, hint and error are wired to it. */
export type ControlProps = { id: string; "aria-describedby"?: string; "aria-invalid"?: true };

/** An error under a control: announced, and red rather than orange (orange is never text). */
export function InlineError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="mt-1 font-semibold" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
      {children}
    </p>
  );
}

/** A label, the control, a hint and an error — the control comes from `children`. */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: (control: ControlProps) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block font-semibold" style={LABEL_STYLE}>
        {label}
      </label>
      {children({ id, "aria-describedby": describedBy, ...(error ? { "aria-invalid": true as const } : {}) })}
      {hint && (
        <p id={hintId} style={HINT_STYLE}>
          {hint}
        </p>
      )}
      {error && <InlineError id={errorId}>{error}</InlineError>}
    </div>
  );
}

/** Related controls under one legend, e.g. the two ends of a date range. */
export function FieldGroup({ legend, hint, children }: { legend: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-2 rounded-[var(--ac-radius)] border px-3 pt-1 pb-3" style={{ borderColor: "var(--ac-line)" }}>
      <legend className="px-1 font-semibold" style={LABEL_STYLE}>
        {legend}
      </legend>
      {hint && <p style={HINT_STYLE}>{hint}</p>}
      {children}
    </fieldset>
  );
}

/** An on/off setting that applies at once. A checkbox is the right control inside a form that is saved later. */
export function Toggle({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="min-w-0">
        <span id={`${id}-label`} className="block font-semibold" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
          {label}
        </span>
        {description && (
          <span id={`${id}-description`} className="block" style={HINT_STYLE}>
            {description}
          </span>
        )}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={description ? `${id}-description` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="inline-flex shrink-0 items-center gap-2 rounded-full border py-0.5 pr-2.5 pl-0.5 font-semibold"
        style={{
          borderColor: checked ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
          background: checked ? "var(--ac-navy-500)" : "var(--ac-surface-2)",
          color: checked ? "var(--ac-surface)" : "var(--ac-ink-2)",
          fontSize: "var(--ac-text-xs)",
        }}
      >
        <span
          aria-hidden
          className="inline-block size-4 rounded-full"
          style={{ background: checked ? "var(--ac-surface)" : "var(--ac-ink-3)" }}
        />
        {/* The word, not just the knob's colour, says which way it is set. */}
        {checked ? "On" : "Off"}
      </button>
    </div>
  );
}

export type ComboboxOption = { value: string; label: string };

/** Options whose label contains what was typed, case-insensitively. */
export function filterOptions<T extends { label: string }>(options: readonly T[], text: string): T[] {
  const needle = text.trim().toLowerCase();
  return needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : [...options];
}

/**
 * A select you can type into (ARIA 1.2 combobox with a listbox popup), for
 * lists too long to scroll: cities, tutors, subjects. Arrow keys move, Enter
 * picks, Escape closes and puts the chosen label back.
 */
export function Combobox({
  label,
  options,
  value,
  onChange,
  hint,
  placeholder,
  name,
}: {
  label: string;
  options: readonly ComboboxOption[];
  value: string | null;
  onChange: (value: string) => void;
  hint?: string;
  placeholder?: string;
  /** Submits the chosen value with a surrounding form. */
  name?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  // null while not typing: the box then shows the chosen option's label.
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const chosen = options.find((option) => option.value === value) ?? null;
  const matches = filterOptions(options, text ?? "");
  const activeIndex = Math.min(active, Math.max(matches.length - 1, 0));
  const optionId = (index: number) => `${id}-option-${index}`;

  function choose(option: ComboboxOption) {
    onChange(option.value);
    setText(null);
    setOpen(false);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (open) setActive(Math.min(activeIndex + 1, matches.length - 1));
      else setOpen(true);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(Math.max(activeIndex - 1, 0));
    } else if (event.key === "Enter" && open && matches[activeIndex]) {
      event.preventDefault();
      choose(matches[activeIndex]);
    } else if (event.key === "Escape") {
      setOpen(false);
      setText(null);
    }
  }

  return (
    <Field label={label} hint={hint}>
      {(control) => (
        <div className="relative">
          <input
            {...control}
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && matches[activeIndex] ? optionId(activeIndex) : undefined}
            autoComplete="off"
            value={text ?? chosen?.label ?? ""}
            placeholder={placeholder}
            onChange={(event) => {
              setText(event.target.value);
              setActive(0);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              setOpen(false);
              setText(null);
            }}
            onKeyDown={onKeyDown}
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          />
          {name && <input type="hidden" name={name} value={value ?? ""} />}
          {open && (
            <ul
              id={listId}
              role="listbox"
              aria-label={label}
              className="absolute z-40 mt-1 max-h-60 w-full overflow-y-auto rounded-[var(--ac-radius-sm)] border py-1"
              style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line-strong)", boxShadow: "var(--ac-shadow-overlay)" }}
            >
              {matches.length === 0 ? (
                <li role="option" aria-selected={false} aria-disabled="true" className="px-3 py-1.5" style={HINT_STYLE}>
                  Nothing matches “{text?.trim()}”
                </li>
              ) : (
                matches.map((option, index) => (
                  <li
                    key={option.value}
                    id={optionId(index)}
                    role="option"
                    aria-selected={option.value === value}
                    // mousedown, not click: a click lands after the input's blur has closed the list.
                    onMouseDown={(event) => {
                      event.preventDefault();
                      choose(option);
                    }}
                    className="cursor-pointer px-3 py-1.5"
                    style={{
                      fontSize: "var(--ac-text-sm)",
                      color: "var(--ac-ink)",
                      background: index === activeIndex ? "var(--ac-azure-50)" : undefined,
                      fontWeight: option.value === value ? 600 : 400,
                    }}
                  >
                    {option.label}
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
      )}
    </Field>
  );
}

/** "2026-12-01" strings compare correctly as text, so no Date is built. */
export function dateRangeError(from: string, to: string): string | null {
  return from && to && from > to ? "The start date is after the end date." : null;
}

/** Two native date inputs under one legend; each end bounds the other. */
export function DateRange({
  legend,
  from,
  to,
  onChange,
  fromName,
  toName,
  min,
  max,
}: {
  legend: string;
  /** "YYYY-MM-DD" or "". */
  from: string;
  to: string;
  onChange: (range: { from: string; to: string }) => void;
  fromName?: string;
  toName?: string;
  min?: string;
  max?: string;
}) {
  const error = dateRangeError(from, to);
  return (
    <FieldGroup legend={legend}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From">
          {(control) => (
            <input
              {...control}
              type="date"
              name={fromName}
              value={from}
              min={min}
              max={to || max}
              onChange={(event) => onChange({ from: event.target.value, to })}
              className={INPUT_CLASS}
              style={INPUT_STYLE}
            />
          )}
        </Field>
        <Field label="To">
          {(control) => (
            <input
              {...control}
              type="date"
              name={toName}
              value={to}
              min={from || min}
              max={max}
              onChange={(event) => onChange({ from, to: event.target.value })}
              className={INPUT_CLASS}
              style={INPUT_STYLE}
            />
          )}
        </Field>
      </div>
      {error && <InlineError>{error}</InlineError>}
    </FieldGroup>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** `.pdf`, `image/*` or `application/pdf`, as an `accept` attribute spells them. */
function accepts(file: { name: string; type: string }, rule: string): boolean {
  const wanted = rule.trim().toLowerCase();
  if (wanted.startsWith(".")) return file.name.toLowerCase().endsWith(wanted);
  if (wanted.endsWith("/*")) return file.type.toLowerCase().startsWith(wanted.slice(0, -1));
  return file.type.toLowerCase() === wanted;
}

/**
 * Why a file cannot be taken, or null. Checked here so the person hears it
 * before an upload starts; the server checks again, since a browser can lie.
 */
export function fileProblem(
  file: { name: string; size: number; type: string },
  { accept, maxBytes }: { accept?: readonly string[]; maxBytes?: number },
): string | null {
  if (maxBytes !== undefined && file.size > maxBytes) {
    return `${file.name} is ${formatBytes(file.size)}; the limit is ${formatBytes(maxBytes)}.`;
  }
  if (accept && accept.length > 0 && !accept.some((rule) => accepts(file, rule))) {
    return `${file.name} is not one of: ${accept.join(", ")}.`;
  }
  return null;
}

/** A file input that also takes a drop. The native input stays visible and focusable. */
export function FileDrop({
  label,
  hint,
  accept,
  maxBytes,
  multiple = false,
  disabled,
  onFiles,
}: {
  label: string;
  hint?: string;
  accept?: readonly string[];
  maxBytes?: number;
  multiple?: boolean;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  function take(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    const chosen = multiple ? files : files.slice(0, 1);
    const refused = chosen.map((file) => fileProblem(file, { accept, maxBytes })).find(Boolean) ?? null;
    setProblem(refused);
    if (!refused) onFiles(chosen);
  }

  return (
    <Field label={label} hint={hint} error={problem}>
      {(control) => (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            if (!disabled) setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            if (!disabled) take(event.dataTransfer.files);
          }}
          className="space-y-2 rounded-[var(--ac-radius)] border border-dashed px-4 py-4"
          style={{
            borderColor: over ? "var(--ac-azure-500)" : "var(--ac-line-strong)",
            background: over ? "var(--ac-azure-50)" : "var(--ac-surface-2)",
          }}
        >
          <input
            {...control}
            type="file"
            accept={accept?.join(",")}
            multiple={multiple}
            disabled={disabled}
            onChange={(event) => {
              take(event.target.files);
              // Cleared so choosing the same file again still fires a change.
              event.target.value = "";
            }}
            className="block w-full"
            style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
          />
          <p style={HINT_STYLE}>or drop {multiple ? "files" : "a file"} here</p>
        </div>
      )}
    </Field>
  );
}

/**
 * "Type DELETE to confirm" — for the actions a reason alone should not unlock
 * (erasure, a bulk delete). Exact match, case included: the point is that it
 * cannot be done on autopilot.
 */
export function ConfirmPhrase({
  phrase,
  value,
  onChange,
  disabled,
  accent = "var(--ac-navy-500)",
}: {
  phrase: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** The confirm button's colour, so the phrase reads as part of the same action. */
  accent?: string;
}) {
  const ok = value === phrase;
  return (
    <label className="block">
      <span className="mb-1 block font-semibold" style={LABEL_STYLE}>
        Type <code style={{ color: accent }}>{phrase}</code> to confirm
      </span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={value.length > 0 && !ok}
        className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 font-mono"
        style={{ ...INPUT_STYLE, borderColor: ok && value ? accent : "var(--ac-line-strong)" }}
      />
    </label>
  );
}
