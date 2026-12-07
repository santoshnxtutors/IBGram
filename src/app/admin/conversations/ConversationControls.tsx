"use client";

import { useState, useTransition } from "react";
import Link from "next/link";

import {
  SLA_BREACH_MINUTES,
  SLA_DUE_MINUTES,
  THREAD_KINDS,
  THREAD_KIND_LABELS,
  type SlaBand,
} from "@/lib/threads/types";

import {
  joinThreadAction,
  observeThreadAction,
  openSupportThreadAction,
  type ThreadActionResult,
} from "../_lib/thread-actions";
import type { PersonOption, ThreadFilters } from "../_lib/threads";
import { REPORT_QUEUE_PATH } from "./message-reports";

/**
 * The inbox's controls.
 *
 * One client file rather than three, because the filter bar and the people
 * search are plain GET forms that happen to live next to two buttons that are
 * not — splitting them would mean three files to say the same thing.
 *
 * Both actions return `{ ok }` or `{ error }` and never throw, so a refusal
 * ("that conversation is closed", "you are already in it") lands in the row
 * instead of arriving as an opaque server-action digest.
 */

const CONTROL: React.CSSProperties = {
  height: "26px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 8px",
  cursor: "pointer",
};

const FIELD: React.CSSProperties = {
  height: "32px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-xs)",
  padding: "0 8px",
  minWidth: "9rem",
};

/* -------------------------------------------------------------------------- */
/* SLA badge                                                                  */
/* -------------------------------------------------------------------------- */

const BAND_STYLE: Record<SlaBand, { fg: string; bg: string; border: string; label: string }> = {
  fresh: { fg: "var(--ac-ok)", bg: "var(--ac-ok-50)", border: "var(--ac-green-600)", label: "In time" },
  due: { fg: "var(--ac-warn)", bg: "var(--ac-warn-50)", border: "var(--ac-orange-500)", label: "Due" },
  breached: { fg: "var(--ac-danger)", bg: "var(--ac-danger-50)", border: "var(--ac-danger)", label: "Breached" },
};

function hours(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const whole = Math.floor(minutes / 60);
  if (whole < 48) return `${whole}h`;
  return `${Math.floor(whole / 24)}d`;
}

/**
 * The band comes from `slaBand()` in the contract, computed on the server.
 * This only paints it — so the colour, the filter and the notification rule
 * cannot disagree about whether a thread is late.
 */
export function SlaBadge({ band, minutes }: { band: SlaBand | null; minutes: number | null }) {
  if (!band || minutes === null) {
    return <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>—</span>;
  }
  const style = BAND_STYLE[band];
  return (
    <span
      title={`Nobody has replied for ${minutes} minutes. Due at ${SLA_DUE_MINUTES / 60}h, breached at ${SLA_BREACH_MINUTES / 60}h.`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "4px",
        whiteSpace: "nowrap",
        borderRadius: "var(--ac-radius-sm)",
        border: `1px solid ${style.border}`,
        background: style.bg,
        color: style.fg,
        fontSize: "var(--ac-text-xs)",
        fontWeight: 600,
        padding: "1px 6px",
      }}
    >
      {style.label}
      <span className="ac-num" style={{ fontWeight: 500 }}>
        {hours(minutes)}
      </span>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Kind, participant, city, SLA band and unanswered age — as GET params.
 *
 * A plain `method="get"` form, so it works with JavaScript off and every
 * filtered view stays a shareable URL. Same contract as `AdminFilterBar` on
 * the CMS screens; written out here because this bar has five fields and a
 * sort, not a search box and chips.
 *
 * It also carries the way to the safety-report queue. The list has no row for
 * a conversation that was never mirrored into a thread, so a report on one is
 * reachable only through the queue, and the queue only through a link.
 */
export function ConversationFilters({
  basePath,
  filters,
}: {
  basePath: string;
  filters: ThreadFilters;
}) {
  const active =
    filters.kind || filters.participant || filters.city || filters.sla || filters.unanswered !== null;

  return (
    <form
      method="get"
      action={basePath}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}
    >
      <select name="kind" defaultValue={filters.kind ?? ""} aria-label="Kind" style={FIELD}>
        <option value="">Every kind</option>
        {THREAD_KINDS.map((kind) => (
          <option key={kind} value={kind}>
            {THREAD_KIND_LABELS[kind]}
          </option>
        ))}
      </select>

      <input
        type="search"
        name="who"
        defaultValue={filters.participant}
        placeholder="Participant name or email"
        aria-label="Participant"
        style={{ ...FIELD, minWidth: "14rem" }}
      />

      <input
        type="search"
        name="city"
        defaultValue={filters.city}
        placeholder="City"
        aria-label="City"
        style={FIELD}
      />

      <select name="sla" defaultValue={filters.sla ?? ""} aria-label="SLA band" style={FIELD}>
        <option value="">Any SLA</option>
        <option value="fresh">In time</option>
        <option value="due">Due</option>
        <option value="breached">Breached</option>
      </select>

      <select
        name="unanswered"
        defaultValue={filters.unanswered === null ? "" : String(filters.unanswered)}
        aria-label="Unanswered for"
        style={FIELD}
      >
        <option value="">Any age</option>
        <option value="60">Unanswered 1h+</option>
        <option value="240">Unanswered 4h+</option>
        <option value="480">Unanswered 8h+</option>
        <option value="1440">Unanswered 24h+</option>
      </select>

      <select name="sort" defaultValue={filters.sort} aria-label="Sort" style={FIELD}>
        <option value="recent">Newest message first</option>
        <option value="waiting">Unanswered longest first</option>
      </select>

      <button type="submit" style={{ ...CONTROL, height: "32px" }}>
        Apply
      </button>
      {active && (
        <Link href={basePath} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
          Clear
        </Link>
      )}
      <Link
        href={REPORT_QUEUE_PATH}
        style={{ marginLeft: "auto", fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-navy-500)" }}
      >
        Safety reports
      </Link>
    </form>
  );
}

/* -------------------------------------------------------------------------- */
/* Row actions                                                                */
/* -------------------------------------------------------------------------- */

export function ThreadRowActions({
  threadId,
  kind,
  status,
  mayJoin,
  href,
}: {
  threadId: string;
  kind: string;
  status: string;
  mayJoin: boolean;
  href: string;
}) {
  const [result, setResult] = useState<ThreadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: (form: FormData) => Promise<ThreadActionResult>) {
    const form = new FormData();
    form.append("threadId", threadId);
    startTransition(async () => setResult(await action(form)));
  }

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      <Link href={href} style={{ ...CONTROL, display: "inline-flex", alignItems: "center" }}>
        Open
      </Link>

      {/* Joining is for a tutoring thread: it posts a visible system line into
          somebody's conversation, which is not a thing to do to a broadcast. */}
      {mayJoin && kind === "tutoring" && status === "active" && (
        <button type="button" style={CONTROL} disabled={pending} onClick={() => run(joinThreadAction)}>
          Join
        </button>
      )}

      <button type="button" style={CONTROL} disabled={pending} onClick={() => run(observeThreadAction)}>
        Observe
      </button>

      {result && (
        <span
          role="status"
          style={{
            fontSize: "var(--ac-text-xs)",
            color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
          }}
        >
          {result.ok ? result.message : result.error}
        </span>
      )}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Support thread opener                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Open a support thread with any student, tutor or parent.
 *
 * The search is a GET param (`?find=`) resolved on the server, so this needs
 * no API route and no debounce — and a found person is a link somebody can
 * send to a colleague.
 */
export function SupportThreadOpener({
  enabled,
  basePath,
  term,
  results,
}: {
  enabled: boolean;
  basePath: string;
  term: string;
  results: PersonOption[];
}) {
  const [result, setResult] = useState<ThreadActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  if (!enabled) return null;

  return (
    <div
      style={{
        marginBottom: "16px",
        padding: "12px",
        borderRadius: "var(--ac-radius)",
        border: "1px solid var(--ac-line)",
        background: "var(--ac-surface-2)",
      }}
    >
      <form
        method="get"
        action={basePath}
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}
      >
        <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
          Open a support thread
        </span>
        <input
          type="search"
          name="find"
          defaultValue={term}
          placeholder="Student, tutor or parent — name or email"
          aria-label="Find a person"
          style={{ ...FIELD, minWidth: "18rem" }}
        />
        <button type="submit" style={{ ...CONTROL, height: "32px" }}>
          Find
        </button>
      </form>

      {term.trim().length >= 2 && results.length === 0 && (
        <p style={{ marginTop: "8px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Nobody matches “{term}”.
        </p>
      )}

      {results.length > 0 && (
        <ul style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "4px" }}>
          {results.map((person) => (
            <li
              key={person.userId}
              style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}
            >
              <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)" }}>
                {person.name}
              </span>
              <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                {person.kind}
                {person.city ? ` · ${person.city}` : ""}
              </span>
              <button
                type="button"
                style={CONTROL}
                disabled={pending}
                onClick={() => {
                  const form = new FormData();
                  form.append("userId", person.userId);
                  startTransition(async () => setResult(await openSupportThreadAction(form)));
                }}
              >
                Open support thread
              </button>
            </li>
          ))}
        </ul>
      )}

      {result && (
        <p
          role="status"
          style={{
            marginTop: "8px",
            fontSize: "var(--ac-text-xs)",
            color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
          }}
        >
          {result.ok ? result.message : result.error}
        </p>
      )}
    </div>
  );
}
