/**
 * The furniture every Search Console board shares.
 *
 * It lives under `performance/` rather than in a folder of its own because
 * this lane owns the seven board directories and nothing between them. The
 * other six import from here; nothing else does.
 *
 * Server components throughout — these boards are links and forms, so they
 * work with JavaScript off and a sorted, filtered view is a URL you can send
 * to somebody.
 */
import type { ReactNode } from "react";
import Link from "next/link";

import { Timestamp } from "../../_ui/marks";
// Types only, and taken from the pure modules rather than from the
// server-only loader, so nothing here can ever pull `server-only` into a
// bundle that is not allowed to have it.
import type { GscFailure } from "@/lib/gsc/client";
import { RANGE_PRESETS, type RangeSelection } from "@/lib/gsc/ranges";
import type { Quota } from "@/lib/gsc/scoring";

export const GSC_BOARDS = [
  { href: "/admin/seo/performance", label: "Performance" },
  { href: "/admin/seo/ctr-opportunities", label: "CTR gaps" },
  { href: "/admin/seo/problem-pages", label: "Problem pages" },
  { href: "/admin/seo/movement", label: "Movement" },
  { href: "/admin/seo/coverage", label: "Coverage" },
  { href: "/admin/seo/inspect", label: "Inspect a URL" },
  { href: "/admin/seo/sitemaps", label: "Sitemaps" },
  { href: "/admin/seo/index-queue", label: "Index queue" },
] as const;

/** The strip across the top of every board. Scrolls rather than wrapping on a phone. */
export function GscTabs({ current }: { current: string }) {
  return (
    <nav
      className="ac-scroll -mx-3 mb-4 flex gap-1 overflow-x-auto px-3 sm:mx-0 sm:px-0"
      aria-label="Search Console boards"
    >
      {GSC_BOARDS.map((board) => {
        const active = board.href === current;
        return (
          <Link
            key={board.href}
            href={board.href}
            aria-current={active ? "page" : undefined}
            className="shrink-0 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold whitespace-nowrap"
            style={{
              borderColor: active ? "var(--ac-navy-500)" : "var(--ac-line)",
              background: active ? "var(--ac-navy-50)" : "var(--ac-surface)",
              color: active ? "var(--ac-navy-700)" : "var(--ac-ink-2)",
            }}
          >
            {board.label}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * What went wrong, in a sentence.
 *
 * This is the whole reason the client returns a result instead of throwing.
 * An expired key, a revoked owner grant and a rate limit all look identical
 * from inside an empty table, and "no rows" reads as "this site has no search
 * traffic" — which is the one conclusion that is never true here.
 */
export function GscNotice({
  failure,
  what,
}: {
  /** Only the reason and the sentence: callers rewrite the message for a secondary failure. */
  failure: Pick<GscFailure, "reason" | "message">;
  what: string;
}) {
  // A refused or missing key is red; a rate limit or an outage clears on its
  // own, so it is amber.
  const danger = failure.reason === "unauthorised" || failure.reason === "no-credentials";
  return (
    <div
      role="alert"
      // Read by e2e/admin-search-console.spec.ts: "no credential on this
      // server" is a reason to skip the real-rows check; anything else is not.
      data-gsc-reason={failure.reason}
      className="mb-4 rounded-[var(--ac-radius)] border p-3"
      style={{
        borderColor: danger ? "var(--ac-danger)" : "var(--ac-warn)",
        background: danger ? "var(--ac-danger-50)" : "var(--ac-warn-50)",
      }}
    >
      <p className="text-[length:var(--ac-text-base)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        {what} could not be loaded
      </p>
      <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        {failure.message}
      </p>
    </div>
  );
}

/** A plain sentence where an empty table would otherwise read as a fact. */
export function GscEmpty({ title, detail }: { title: string; detail: string }) {
  return (
    <div
      className="rounded-[var(--ac-radius)] border p-5 text-center"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <p className="text-[length:var(--ac-text-base)] font-medium" style={{ color: "var(--ac-ink)" }}>
        {title}
      </p>
      <p className="mx-auto mt-1 max-w-xl text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        {detail}
      </p>
    </div>
  );
}

/**
 * When this figure was last pulled.
 *
 * Mandatory on every board. The quota is finite so everything here is cached,
 * and a cached number with no timestamp is indistinguishable from a live one
 * — which is how somebody ends up re-reading a figure from before the fix
 * they just shipped.
 */
export function Freshness({
  fetchedAt,
  cached,
  note,
}: {
  fetchedAt: string;
  cached?: boolean;
  note?: string;
}) {
  return (
    <p className="mb-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
      Refreshed <Timestamp value={fetchedAt} />
      {cached ? " · served from cache" : ""}
      {note ? ` · ${note}` : ""}
    </p>
  );
}

/**
 * A capped list has to say it is capped.
 *
 * Shipped the other way here before: a truncated table that reads as complete
 * is how somebody clears a queue that still has rows in it.
 */
export function CapNote({
  shown,
  total,
  what,
  atCeiling = false,
}: {
  shown: number;
  total: number;
  what: string;
  /**
   * The fetch hit its 10,000-row ceiling, so `total` is itself a floor.
   *
   * Without this the note read "Showing the top 200 of 10,000 page rows",
   * which asserts that 10,000 *is* the total — and the totals row above it
   * ("Total clicks") was summed from the same truncated set. With 9,556 SEO
   * pages a page-by-query board reaches the ceiling in ordinary use, so the
   * number an operator reports upward was quietly missing whatever Google had
   * past row 10,000.
   */
  atCeiling?: boolean;
}) {
  if (total <= shown && !atCeiling) return null;
  return (
    <p className="mb-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
      {total > shown ? (
        <>
          Showing the top {shown.toLocaleString("en-IN")} of{" "}
          {atCeiling ? "at least " : ""}
          {total.toLocaleString("en-IN")} {what}. This list is capped, not complete.
        </>
      ) : (
        <>
          Showing {shown.toLocaleString("en-IN")} {what}.
        </>
      )}
      {atCeiling && (
        <>
          {" "}
          Search Console returned more rows than this board requests, so the totals above are a{" "}
          <strong>floor, not a total</strong> — narrow the date range or filter the dimension to get
          exact figures.
        </>
      )}
    </p>
  );
}

/** The day's URL Inspection budget, as a bar and a sentence. */
export function QuotaMeter({ quota, resetsAt }: { quota: Quota; resetsAt?: string }) {
  const tone = quota.exhausted
    ? "var(--ac-danger)"
    : quota.fraction > 0.8
      ? "var(--ac-warn)"
      : "var(--ac-ok)";
  return (
    <div
      className="mb-4 rounded-[var(--ac-radius)] border p-3"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="ac-section">URL Inspection quota today</p>
        <p className="ac-num text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
          {quota.used.toLocaleString("en-IN")} of {quota.limit.toLocaleString("en-IN")} used
        </p>
      </div>
      <div
        className="mt-2 h-1.5 w-full overflow-hidden rounded-full"
        role="meter"
        aria-valuenow={quota.used}
        aria-valuemin={0}
        aria-valuemax={quota.limit}
        aria-label="URL Inspection quota used today"
        style={{ background: "var(--ac-line)" }}
      >
        <div style={{ width: `${Math.min(100, quota.fraction * 100)}%`, height: "100%", background: tone }} />
      </div>
      <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        {quota.exhausted
          ? "Spent. Inspections will fail until it resets at midnight UTC."
          : `${quota.remaining.toLocaleString("en-IN")} left`}
        {resetsAt ? <> · resets <Timestamp value={resetsAt} /></> : null}
      </p>
    </div>
  );
}

/** The outcome of the last form submission, carried back in the query string. */
export function ActionResult({ message, tone }: { message?: string; tone?: string }) {
  if (!message) return null;
  const bad = tone === "bad";
  return (
    <p
      role="status"
      className="mb-4 rounded-[var(--ac-radius)] border p-3 text-[length:var(--ac-text-sm)]"
      style={{
        borderColor: bad ? "var(--ac-danger)" : "var(--ac-ok)",
        background: bad ? "var(--ac-danger-50)" : "var(--ac-ok-50)",
        color: "var(--ac-ink)",
      }}
    >
      {message.slice(0, 300)}
    </p>
  );
}

/** Reads `?msg=` and `?tone=` off a page's searchParams. */
export function resultFrom(params: Record<string, string | string[] | undefined>) {
  const read = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  return { message: read("msg"), tone: read("tone") };
}

/** A button that looks like the console's buttons, for a form submit. */
export function SubmitButton({ children, tone }: { children: ReactNode; tone?: "primary" | "quiet" }) {
  const primary = tone !== "quiet";
  return (
    <button
      type="submit"
      className="shrink-0 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold"
      style={{
        borderColor: primary ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: primary ? "var(--ac-navy-500)" : "var(--ac-surface)",
        color: primary ? "var(--ac-ink-on-fill)" : "var(--ac-navy-500)",
      }}
    >
      {children}
    </button>
  );
}

/** The console's text input, so a form on these boards does not look foreign. */
export function TextField({
  name,
  label,
  placeholder,
  defaultValue,
  required,
  type = "text",
  min,
  max,
}: {
  name: string;
  label: string;
  placeholder?: string;
  defaultValue?: string;
  required?: boolean;
  type?: string;
  min?: string;
  max?: string;
}) {
  return (
    <label className="block min-w-0 flex-1">
      <span className="ac-section mb-1 block">{label}</span>
      <input
        name={name}
        type={type}
        placeholder={placeholder}
        defaultValue={defaultValue}
        required={required}
        min={min}
        max={max}
        className="w-full rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 text-[length:var(--ac-text-sm)]"
        style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
      />
    </label>
  );
}

/** Range and dimension switches, as links. */
export function SwitchRow({
  label,
  options,
}: {
  label: string;
  options: Array<{ href: string; label: string; active: boolean }>;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <span className="ac-section">{label}</span>
      {options.map((option) => (
        <Link
          key={option.href}
          href={option.href}
          aria-current={option.active ? "true" : undefined}
          className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1 text-[length:var(--ac-text-xs)] font-semibold"
          style={{
            borderColor: option.active ? "var(--ac-navy-500)" : "var(--ac-line)",
            background: option.active ? "var(--ac-navy-50)" : "var(--ac-surface)",
            color: option.active ? "var(--ac-navy-700)" : "var(--ac-ink-2)",
          }}
        >
          {option.label}
        </Link>
      ))}
    </div>
  );
}

/**
 * The window switch the boards share: preset links, the comparison as links,
 * and a GET form for custom dates. All of it is the URL, so a chosen window
 * is a link somebody else opens to the same figures.
 *
 * The date inputs carry Search Console's own limits as min/max; the server
 * re-checks them (`parseRangeSelection`) and says what it changed, because
 * min/max is a hint a typed URL ignores.
 */
export function RangeControl({
  action,
  selection,
  keep = {},
  withComparison = true,
}: {
  /** The board's own path, trailing slash included. */
  action: string;
  selection: RangeSelection;
  /** The board's other params, kept across a window change. */
  keep?: Record<string, string | null | undefined>;
  withComparison?: boolean;
}) {
  const kept = Object.entries(keep).filter((entry): entry is [string, string] => Boolean(entry[1]));
  const year = withComparison && selection.comparison === "year";
  const href = (params: Record<string, string>) => `${action}?${new URLSearchParams([...kept, ...Object.entries(params)])}`;
  const windowParams = Object.fromEntries(Object.entries(selection.params).filter(([key]) => key !== "compare"));

  return (
    <div className="mb-3">
      <SwitchRow
        label="Window"
        options={RANGE_PRESETS.map((preset) => ({
          href: href({ range: String(preset), ...(year ? { compare: "year" } : {}) }),
          label: `${preset} days`,
          active: selection.days === preset,
        }))}
      />
      {withComparison && (
        <SwitchRow
          label="Compare with"
          options={[
            { href: href(windowParams), label: "Previous period", active: !year },
            { href: href({ ...windowParams, compare: "year" }), label: "Same dates last year", active: year },
          ]}
        />
      )}
      <form method="get" action={action} className="mb-3 flex flex-wrap items-end gap-2" aria-label="Custom date range">
        {kept.map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {year && <input type="hidden" name="compare" value="year" />}
        <TextField
          name="from"
          label="From"
          type="date"
          required
          defaultValue={selection.range.startDate}
          min={selection.bounds.startDate}
          max={selection.bounds.endDate}
        />
        <TextField
          name="to"
          label="To"
          type="date"
          required
          defaultValue={selection.range.endDate}
          min={selection.bounds.startDate}
          max={selection.bounds.endDate}
        />
        <SubmitButton tone="quiet">Show these dates</SubmitButton>
      </form>
      {selection.note && (
        <p role="status" className="mb-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
          {selection.note}
        </p>
      )}
      {withComparison && selection.comparisonNote && (
        <p className="mb-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-warn)" }}>
          {selection.comparisonNote}
        </p>
      )}
    </div>
  );
}

export const pct = (fraction: number) => `${(fraction * 100).toFixed(2)}%`;
export const num = (value: number) => value.toLocaleString("en-IN");
export const pos = (value: number | null) => (value === null ? "—" : value.toFixed(1));

/** A signed change, coloured by whether it is good news. */
export function Change({ value, invert = false }: { value: number | null; invert?: boolean }) {
  if (value === null || value === 0) {
    return (
      <span className="ac-num" style={{ color: "var(--ac-ink-3)" }}>
        —
      </span>
    );
  }
  const good = invert ? value < 0 : value > 0;
  return (
    <span className="ac-num" style={{ color: good ? "var(--ac-ok)" : "var(--ac-danger)" }}>
      {value > 0 ? "+" : ""}
      {Math.abs(value) < 10 && !Number.isInteger(value) ? value.toFixed(1) : num(Math.round(value))}
    </span>
  );
}
