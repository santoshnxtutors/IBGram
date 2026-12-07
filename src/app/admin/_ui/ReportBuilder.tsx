"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import {
  createReportAction,
  previewReportRunsAction,
  type ReportRunPreview,
} from "../_lib/report-actions";
import { Section } from "./page-shell";

/**
 * Turn a saved view into a report that arrives by email.
 *
 * The form shows the next three send times, recomputed on the server every
 * time a setting changes. That is the whole point of it: "weekly, Monday, 08"
 * is three numbers nobody can hold in their head across a timezone, and the
 * most common scheduling bug is a report that was set up for 8am and arrives
 * at half past one. Reading three real dates back makes that visible before
 * the thing is saved.
 *
 * The times come from the server rather than being worked out here, because
 * `_lib/reports.ts` is `server-only` and a second copy of the schedule maths
 * living in the browser could disagree with the scheduler — a preview that
 * lies is worse than no preview. It also keeps every clock reading on the
 * server, where it cannot cause a hydration mismatch.
 */

export type ReportBuilderProps = {
  savedViewId: string;
  /** Shown in the heading, and seeds the report's name. */
  savedViewName: string;
  /** The surface's /admin path, revalidated after a successful save. */
  surfacePath?: string;
  /**
   * Pre-filled recipients — normally just the signed-in person's address.
   * Resolved on the server: a client component has no session to read.
   */
  defaultRecipients?: readonly string[];
  /**
   * The first preview, computed on the server so the panel does not open with
   * an empty schedule and then fill in a moment later.
   */
  initialRuns?: readonly ReportRunPreview[];
  /** Called after a report is created, so a parent list can refresh itself. */
  onCreated?: (reportId: string) => void;
  className?: string;
};

const CADENCE_OPTIONS = [
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
] as const;

const WEEKDAY_OPTIONS = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 0, label: "Sunday" },
] as const;

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

const MAX_RECIPIENTS = 20;

/** Separators a pasted list of addresses can arrive with. */
const SPLIT = /[,;\s]+/;

/**
 * Validity by the browser's own `type="email"` rule, plus a dotted domain.
 *
 * Rung four of the ladder: the platform already owns this check, so there is
 * no regex here to drift from the authoritative one in `_lib/reports.ts`. The
 * extra dot test is the one place the two rules differ — the browser accepts
 * `asha@localhost`, which is not a mailbox any report can reach.
 *
 * Only ever called from an event handler: `document` does not exist during the
 * server render of a client component.
 */
function emailLooksValid(address: string): boolean {
  const probe = document.createElement("input");
  probe.type = "email";
  probe.value = address;
  if (!probe.checkValidity()) return false;
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}

type MergeResult =
  | { ok: true; recipients: string[]; error: string | null }
  | { ok: false; error: string };

/**
 * Fold one or more typed or pasted addresses into an existing list.
 *
 * Pure, and returns the new list rather than setting state, because the cap
 * and the first bad address have to be known *before* the caller decides
 * whether to carry on — reading them back out of a `setState` updater reports
 * last tick's answer, which is how the cap warning came to never appear.
 */
function mergeRecipients(current: readonly string[], raw: string): MergeResult {
  const merged = [...current];
  let overflowed = false;

  for (const candidate of raw.split(SPLIT).map((entry) => entry.trim()).filter(Boolean)) {
    if (!emailLooksValid(candidate)) {
      return { ok: false, error: `"${candidate}" is not a valid email address.` };
    }
    const address = candidate.toLowerCase();
    if (merged.includes(address)) continue;
    if (merged.length >= MAX_RECIPIENTS) {
      overflowed = true;
      break;
    }
    merged.push(address);
  }

  return {
    ok: true,
    recipients: merged,
    error: overflowed
      ? `A report can go to at most ${MAX_RECIPIENTS} addresses. Use a mailing list for anything wider.`
      : null,
  };
}

export function ReportBuilder({
  savedViewId,
  savedViewName,
  surfacePath,
  defaultRecipients = [],
  initialRuns = [],
  onCreated,
  className,
}: ReportBuilderProps) {
  const fieldId = useId();

  const [name, setName] = useState(() => `${savedViewName} report`.slice(0, 80));
  const [cadence, setCadence] = useState<string>("weekly");
  const [sendHour, setSendHour] = useState(8);
  const [sendWeekday, setSendWeekday] = useState(1);
  const [format, setFormat] = useState<"csv" | "xlsx">("csv");
  const [recipients, setRecipients] = useState<string[]>(() => [...defaultRecipients]);

  const [draft, setDraft] = useState("");
  const [chipError, setChipError] = useState<string | null>(null);

  const [runs, setRuns] = useState<ReportRunPreview[]>(() => [...initialRuns]);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  /**
   * Discards the answer to a superseded request. Switching cadence twice
   * quickly fires two previews, and without this the slower one can land last
   * and show a schedule for settings nobody is looking at any more.
   */
  const previewToken = useRef(0);
  /**
   * The server already computed the opening preview, so the first pass of this
   * effect has nothing to ask for. Without this the panel dims and refetches
   * the instant it opens, for an answer it is already displaying.
   */
  const previewIsFresh = useRef(initialRuns.length > 0);

  useEffect(() => {
    if (previewIsFresh.current) {
      previewIsFresh.current = false;
      return;
    }

    const token = previewToken.current + 1;
    previewToken.current = token;
    let cancelled = false;

    // A short delay so dragging through the hour list is one request, not
    // twenty-four. The schedule is not urgent enough to need every keystroke.
    const timer = window.setTimeout(() => {
      setPreviewing(true);
      previewReportRunsAction({ cadence, sendHour, sendWeekday, count: 3 })
        .then((result) => {
          if (cancelled || previewToken.current !== token) return;
          if (result.ok) {
            setRuns(result.runs);
            setPreviewError(null);
          } else {
            setPreviewError(result.error);
          }
        })
        .catch(() => {
          if (cancelled || previewToken.current !== token) return;
          setPreviewError("Could not work out the next send times.");
        })
        .finally(() => {
          if (cancelled || previewToken.current !== token) return;
          setPreviewing(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cadence, sendHour, sendWeekday]);

  /**
   * Validate and store. Returns the resulting list, or null when the input is
   * unusable and nothing changed — a caller must not carry on past null, or it
   * sends the report to one fewer person than its author typed.
   */
  function applyRecipients(raw: string): string[] | null {
    if (!raw.trim()) {
      setChipError(null);
      return recipients;
    }
    const result = mergeRecipients(recipients, raw);
    if (!result.ok) {
      setChipError(result.error);
      return null;
    }
    setRecipients(result.recipients);
    setChipError(result.error);
    setDraft("");
    return result.recipients;
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;

    // A half-typed address still sitting in the box counts as a recipient.
    const finalRecipients = applyRecipients(draft);
    if (finalRecipients === null) return;

    if (finalRecipients.length === 0) {
      setChipError("Add at least one recipient.");
      return;
    }

    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const result = await createReportAction({
        savedViewId,
        surfacePath,
        name,
        cadence,
        sendHour,
        sendWeekday,
        recipients: finalRecipients,
        format,
      });

      if (!result.ok) {
        setError(result.error);
        return;
      }

      setSaved(result.report.summary);
      onCreated?.(result.report.id);
    } catch {
      setError("The report could not be saved. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const controlStyle = {
    borderColor: "var(--ac-line-strong)",
    background: "var(--ac-surface)",
    color: "var(--ac-ink)",
    fontSize: "var(--ac-text-sm)",
  } as const;

  const labelStyle = {
    color: "var(--ac-ink-2)",
    fontSize: "var(--ac-text-xs)",
  } as const;

  return (
    <form onSubmit={submit} className={className} noValidate>
      <Section label="Schedule">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label htmlFor={`${fieldId}-name`} className="mb-1 block font-semibold" style={labelStyle}>
              Report name
            </label>
            <input
              id={`${fieldId}-name`}
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={controlStyle}
            />
            <p className="mt-1" style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
              Sends whatever <strong style={{ color: "var(--ac-ink-2)" }}>{savedViewName}</strong> shows at the
              time it runs — change the view and the report follows.
            </p>
          </div>

          <div>
            <label htmlFor={`${fieldId}-cadence`} className="mb-1 block font-semibold" style={labelStyle}>
              How often
            </label>
            <select
              id={`${fieldId}-cadence`}
              value={cadence}
              onChange={(event) => setCadence(event.target.value)}
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={controlStyle}
            >
              {CADENCE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={`${fieldId}-hour`} className="mb-1 block font-semibold" style={labelStyle}>
              Time (IST)
            </label>
            <select
              id={`${fieldId}-hour`}
              value={sendHour}
              onChange={(event) => setSendHour(Number(event.target.value))}
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={controlStyle}
            >
              {HOURS.map((hour) => (
                <option key={hour} value={hour}>
                  {String(hour).padStart(2, "0")}:00
                </option>
              ))}
            </select>
          </div>

          {cadence === "weekly" && (
            <div>
              <label htmlFor={`${fieldId}-weekday`} className="mb-1 block font-semibold" style={labelStyle}>
                Day of the week
              </label>
              <select
                id={`${fieldId}-weekday`}
                value={sendWeekday}
                onChange={(event) => setSendWeekday(Number(event.target.value))}
                className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
                style={controlStyle}
              >
                {WEEKDAY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {cadence === "monthly" && (
            <p
              className="self-end rounded-[var(--ac-radius-sm)] px-3 py-2"
              style={{
                background: "var(--ac-surface-2)",
                color: "var(--ac-ink-3)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              A monthly report lands on the day of the month you create it on, and on the last day of any month
              that is too short — the 31st becomes the 28th in February.
            </p>
          )}

          <div>
            <label htmlFor={`${fieldId}-format`} className="mb-1 block font-semibold" style={labelStyle}>
              Attachment
            </label>
            <select
              id={`${fieldId}-format`}
              value={format}
              onChange={(event) => setFormat(event.target.value === "xlsx" ? "xlsx" : "csv")}
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={controlStyle}
            >
              <option value="csv">CSV</option>
              <option value="xlsx">Excel (.xls)</option>
            </select>
          </div>
        </div>
      </Section>

      <Section label="Recipients">
        <div
          className="flex flex-wrap items-center gap-2 rounded-[var(--ac-radius-sm)] border px-2 py-2"
          style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)" }}
        >
          {recipients.map((address) => (
            <span
              key={address}
              className="inline-flex items-center gap-1 rounded-[var(--ac-radius-sm)] px-2 py-1 font-semibold"
              style={{
                background: "var(--ac-navy-50)",
                color: "var(--ac-navy-700)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              {address}
              <button
                type="button"
                onClick={() => {
                  setRecipients((current) => current.filter((entry) => entry !== address));
                  setChipError(null);
                }}
                aria-label={`Remove ${address}`}
                className="leading-none"
                style={{ color: "var(--ac-navy-700)", fontSize: "var(--ac-text-sm)" }}
              >
                &times;
              </button>
            </span>
          ))}

          <input
            id={`${fieldId}-recipient`}
            type="email"
            value={draft}
            placeholder={recipients.length === 0 ? "asha@ibgram.com" : "Add another"}
            aria-label="Add a recipient"
            aria-invalid={chipError ? true : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setChipError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "," || event.key === " ") {
                // Enter would submit the form with a half-typed address sitting
                // in the box, so it commits the chip instead.
                event.preventDefault();
                applyRecipients(draft);
                return;
              }
              if (event.key === "Backspace" && draft === "" && recipients.length > 0) {
                setRecipients((current) => current.slice(0, -1));
              }
            }}
            onBlur={() => applyRecipients(draft)}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              if (!SPLIT.test(text)) return;
              event.preventDefault();
              // Prefixed with whatever was already typed, so pasting after a
              // partial address does not throw the partial away.
              applyRecipients(draft + text);
            }}
            className="min-w-[14rem] flex-1 border-0 bg-transparent px-1 py-1 outline-none"
            style={{ color: "var(--ac-ink)", fontSize: "var(--ac-text-sm)" }}
          />
        </div>

        <p className="mt-1" style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
          {recipients.length} of {MAX_RECIPIENTS} addresses. Personal data is masked in the attachment, because a
          mailbox is outside the console.
        </p>

        {chipError && (
          <p
            role="alert"
            className="mt-2 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
            style={{
              background: "var(--ac-danger-50)",
              color: "var(--ac-danger)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            {chipError}
          </p>
        )}
      </Section>

      <Section label="Next three sends">
        {previewError ? (
          <p
            role="alert"
            className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
            style={{
              background: "var(--ac-danger-50)",
              color: "var(--ac-danger)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            {previewError}
          </p>
        ) : (
          <ol
            className="rounded-[var(--ac-radius-sm)] border"
            style={{
              borderColor: "var(--ac-line)",
              background: "var(--ac-surface-2)",
              opacity: previewing ? 0.55 : 1,
            }}
            aria-busy={previewing}
          >
            {runs.length === 0 ? (
              <li className="px-3 py-2" style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
                Working out the schedule&hellip;
              </li>
            ) : (
              runs.map((run, index) => (
                <li
                  key={run.at}
                  className="flex items-baseline gap-2 px-3 py-2"
                  style={{
                    borderTop: index === 0 ? undefined : "1px solid var(--ac-line)",
                    color: "var(--ac-ink)",
                    fontSize: "var(--ac-text-sm)",
                  }}
                >
                  <span style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>{index + 1}</span>
                  <time dateTime={run.at}>{run.label}</time>
                </li>
              ))
            )}
          </ol>
        )}
      </Section>

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{
            background: "var(--ac-danger-50)",
            color: "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {error}
        </p>
      )}

      {saved && (
        <p
          role="status"
          className="mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2"
          style={{
            background: "var(--ac-ok-50)",
            color: "var(--ac-ok)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          Scheduled. {saved}, to {recipients.length} {recipients.length === 1 ? "address" : "addresses"}.
        </p>
      )}

      <div className="mt-4 flex items-center gap-3">
        <button
          type="submit"
          disabled={busy || (recipients.length === 0 && draft.trim() === "")}
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-bold disabled:opacity-40"
          style={{
            background: "var(--ac-navy-500)",
            color: "var(--ac-ink-on-fill)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {busy ? "Scheduling…" : "Schedule this report"}
        </button>
        <span style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
          Recorded against your name. Pause or delete it at any time.
        </span>
      </div>
    </form>
  );
}
