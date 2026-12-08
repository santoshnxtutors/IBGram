import type { ReactNode } from "react";
import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { getStaffContext } from "../_lib/access";
import { recordActivity } from "../_lib/audit";
import {
  DEFAULT_WINDOW,
  LOG_SURFACES,
  LOG_WINDOWS,
  logFilterHref,
  type LogFilters,
  type LogPage,
  type LogSurfaceKey,
} from "../_lib/logs-admin";

/**
 * The console's chrome: one door strip, one filter bar, one honest banner.
 *
 * Ten surfaces behind one capability. The strip is rendered by every one of
 * them so that arriving on a deep link still shows where you are and what else
 * is here — a log you cannot navigate between is ten pages, not a console.
 */

const DOORS: Array<{ href: string; label: string }> = [
  { href: "/admin/logs/overview/", label: "Overview" },
  { href: "/admin/logs/activity/", label: "Activity" },
  { href: "/admin/logs/sign-ins/", label: "Sign-ins" },
  { href: "/admin/logs/searches/", label: "Searches" },
  { href: "/admin/logs/visits/", label: "Visits" },
  { href: "/admin/logs/staff-work/", label: "Staff work" },
  { href: "/admin/logs/reveals/", label: "Reveals" },
  { href: "/admin/logs/exports/", label: "Exports" },
  { href: "/admin/logs/audit/", label: "Audit" },
  { href: "/admin/logs/automation/", label: "Automation runs" },
  { href: "/admin/logs/app/", label: "App logs" },
];

export function Chip({
  href,
  label,
  active,
  title,
}: {
  href: string;
  label: string;
  active: boolean;
  title?: string;
}) {
  return (
    <Link
      href={href}
      title={title}
      aria-current={active ? "true" : undefined}
      className="rounded-full border px-2.5 py-1 text-[length:var(--ac-text-xs)] font-semibold whitespace-nowrap transition-colors"
      style={{
        borderColor: active ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: active ? "var(--ac-navy-50)" : "var(--ac-surface)",
        color: active ? "var(--ac-navy-700)" : "var(--ac-ink-2)",
      }}
    >
      {label}
    </Link>
  );
}

/**
 * The strip scrolls sideways inside itself rather than widening the page: ten
 * doors do not fit across 360px, and a horizontally scrolling PAGE is the one
 * thing the console's layout rules forbid.
 */
export function DoorStrip({ active }: { active: string }) {
  return (
    <nav aria-label="Logs console" className="-mx-1 mb-4 overflow-x-auto px-1 pb-1">
      <div className="flex items-center gap-1.5">
        {DOORS.map((door) => (
          <Chip key={door.href} href={door.href} label={door.label} active={door.href === active} />
        ))}
      </div>
    </nav>
  );
}

/**
 * The clock, read outside the component.
 *
 * Rendering is pure; `new Date()` inside a server component is a value that
 * changes under you between the render and the stream. The default parameter
 * keeps it testable and keeps the lint rule happy.
 */
function printedOn(now: Date = new Date()): string {
  return now.toISOString().replace("T", " ").slice(0, 16);
}

/**
 * Every logs surface, framed.
 *
 * `print` drops the rail, the bar and every control, leaving the page the
 * browser's own print dialog will produce — a one-page record of what was on
 * screen, with the window it covered stated on it. A print view that quietly
 * printed a different set of rows than the screen showed would be worse than
 * none, so it is the same render with the furniture removed.
 */
export function LogsFrame({
  active,
  title,
  description,
  print,
  printHref,
  actions,
  caption,
  children,
}: {
  active: string;
  title: string;
  description: string;
  print: boolean;
  printHref?: string;
  actions?: ReactNode;
  /** One line under the title in print mode: the filter this page was showing. */
  caption?: string;
  children: ReactNode;
}) {
  if (print) {
    return (
      <div className="min-h-screen px-4 py-6" style={{ background: "var(--ac-surface)", color: "var(--ac-ink)" }}>
        <header className="mb-4 border-b pb-3" style={{ borderColor: "var(--ac-line)" }}>
          <p className="ac-section">IB Gram — logs</p>
          <h1 className="ac-title mt-1">{title}</h1>
          <p className="mt-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
            {caption ? `${caption} · ` : ""}Printed {printedOn()} UTC. Rows are masked exactly as they were on
            screen.
          </p>
        </header>
        {children}
      </div>
    );
  }

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Logs"
        title={title}
        description={description}
        actions={
          <>
            {actions}
            {printHref && (
              <Link
                href={printHref}
                className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold"
                style={{
                  borderColor: "var(--ac-line-strong)",
                  color: "var(--ac-navy-500)",
                  background: "var(--ac-surface)",
                }}
              >
                Print view
              </Link>
            )}
          </>
        }
      />
      <DoorStrip active={active} />
      {children}
    </AdminShell>
  );
}

/**
 * Window, kind and free text — on every surface, because a log console that
 * cannot be filtered is a log console nobody uses.
 *
 * Links rather than a JavaScript control, so a filtered view is a URL somebody
 * can paste into a ticket. The text box is a plain GET form for the same
 * reason: it works with JavaScript off and it leaves the filter in the address
 * bar afterwards.
 */
export function LogFilterBar({ surface, filters }: { surface: LogSurfaceKey; filters: LogFilters }) {
  const meta = LOG_SURFACES[surface];
  const hasFilter = filters.q !== "" || filters.kind !== "" || filters.window !== DEFAULT_WINDOW;

  return (
    <div className="mb-3 flex flex-col gap-2">
      <div className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-1">
        <span className="ac-section shrink-0">Window</span>
        {LOG_WINDOWS.map((window) => (
          <Chip
            key={window.value}
            href={logFilterHref(surface, filters, { window: window.value })}
            label={window.label}
            active={filters.window === window.value}
          />
        ))}
      </div>

      {meta.kinds.length > 1 && (
        <div className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-1">
          <span className="ac-section shrink-0">{meta.kindLabel}</span>
          {meta.kinds.map((kind) => (
            <Chip
              key={kind.value || "all"}
              href={logFilterHref(surface, filters, { kind: kind.value })}
              label={kind.label}
              active={filters.kind === kind.value}
              title={kind.title}
            />
          ))}
        </div>
      )}

      <form method="get" action={`/admin/logs/${surface}/`} className="flex flex-wrap items-center gap-2">
        {filters.window !== DEFAULT_WINDOW && <input type="hidden" name="window" value={filters.window} />}
        {filters.kind && <input type="hidden" name="kind" value={filters.kind} />}
        <label htmlFor={`q-${surface}`} className="ac-section">
          {meta.searchLabel}
        </label>
        <input
          id={`q-${surface}`}
          name="q"
          defaultValue={filters.q}
          placeholder={meta.searchLabel}
          className="min-w-0 flex-1 rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 text-[length:var(--ac-text-sm)]"
          style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
        />
        <button
          type="submit"
          className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold"
          style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-navy-500)" }}
        >
          Filter
        </button>
        {hasFilter && (
          <Link
            href={`/admin/logs/${surface}/`}
            className="text-[length:var(--ac-text-xs)] underline"
            style={{ color: "var(--ac-ink-3)" }}
          >
            Clear
          </Link>
        )}
      </form>
    </div>
  );
}

/** Thousands separators without `toLocaleString`, whose default locale differs between server and client. */
export function groupDigits(value: number): string {
  return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * What this table is and is not showing.
 *
 * Three facts, in one sentence, because each of them has been got wrong here
 * before: how many rows are on screen, how many match the filter, and how many
 * exist outside the window. A table that is capped says so; an empty window
 * over a full table says that too, instead of reading as an empty table.
 */
export function LogCapBanner({
  surface,
  filters,
  page,
}: {
  surface: LogSurfaceKey;
  filters: LogFilters;
  page: LogPage;
}) {
  const meta = LOG_SURFACES[surface];
  const windowLabel = LOG_WINDOWS.find((entry) => entry.value === filters.window)?.label ?? filters.window;
  const shown = page.rows.length;

  const sentence = filters.before
    ? // Paging back: `matched` counts what lies before the cursor, not the whole filter.
      `${groupDigits(shown)} ${shown === 1 ? "row" : meta.noun} from before the last page${
        page.matched === null ? "" : `, of ${groupDigits(page.matched)} that far back`
      }.`
    : page.capped
      ? `The newest ${groupDigits(shown)} ${meta.noun} of ${
          page.matched === null ? "more than that" : groupDigits(page.matched)
        } matching — page back with Older, or narrow the window or the filter.`
      : // "1 row" rather than a singular built by chopping an "s" off the noun,
        // which turns "searches" into "searche".
        shown === 1
        ? "1 row matches this filter."
        : `${groupDigits(shown)} ${meta.noun} match this filter.`;

  // Visits counts pages while `allTime` counts views, so the two are not in the
  // same unit and subtracting one from the other would print a fiction.
  const outside =
    !filters.before &&
    surface !== "visits" &&
    page.allTime !== null &&
    page.matched !== null &&
    page.allTime > page.matched
      ? ` ${groupDigits(page.allTime - page.matched)} more are outside it.`
      : "";

  const base = logFilterHref(surface, filters);

  return (
    <p
      className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[length:var(--ac-text-xs)]"
      style={{ color: "var(--ac-ink-3)", borderBottom: "1px solid var(--ac-line)" }}
    >
      <span>
        {windowLabel} · {sentence}
        {outside}
      </span>
      {filters.before && (
        <Link href={base} className="font-semibold underline" style={{ color: "var(--ac-navy-500)" }}>
          Newest
        </Link>
      )}
      {page.older && (
        <Link href={withCursor(base, page.older)} className="font-semibold underline" style={{ color: "var(--ac-navy-500)" }}>
          Older {meta.noun}
        </Link>
      )}
    </p>
  );
}

/** A log URL paging back from `token` (a `logCursorToken`). */
export function withCursor(href: string, token: string | null | undefined): string {
  return token ? `${href}${href.includes("?") ? "&" : "?"}before=${encodeURIComponent(token)}` : href;
}

/**
 * When each follower of a log was last recorded.
 * ponytail: per process, so a restart or a second instance records one extra row.
 */
const followed = new Map<string, number>();
const FOLLOW_RECORD_MS = 10 * 60_000;

/**
 * Who read this log.
 *
 * The logs console records its own use, and that is not decoration: a 360°
 * view aggregates everything known about one person, and the only acceptable
 * answer to "who looked at me" is a row somebody can read back. `recordActivity`
 * never throws and never blocks the render.
 */
export async function recordLogView(
  path: string,
  subject?: { type: string; id: string },
  following = false,
): Promise<void> {
  // A followed log re-renders every few seconds; that is one reading, not hundreds.
  if (following) {
    const key = `${(await getStaffContext())?.userId} ${path}`;
    const now = Date.now();
    if (now - (followed.get(key) ?? 0) < FOLLOW_RECORD_MS) return;
    if (followed.size > 500) followed.clear();
    followed.set(key, now);
  }
  await recordActivity({ path, entityType: subject?.type, entityId: subject?.id });
}
