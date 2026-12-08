import Link from "next/link";

import {
  appLogHref,
  appLogParams,
  LOG_LEVEL_FILTERS,
  parseAppLogQuery,
  permalinkHref,
  SEARCH_MAX_LENGTH,
  TAIL_SIZES,
  type AppLogEntry,
  type AppLogQuery,
} from "@/lib/platform/app-log";
import { pm2Apps } from "@/lib/platform/log-file";
import { AdminEmptyState } from "../../_components/AdminPrimitives";
import { can, requireCapability } from "../../_lib/access";
import { EXPORT_APPROVAL_THRESHOLD } from "../../_lib/audit";
import { loadAppLogView, type AppLogView } from "../../_lib/platform-admin";
import { Panel } from "../../_ui/page-shell";
import { formatBytes } from "../../platform/sections";
import { LogsFrame, recordLogView } from "../_chrome";
import { AppLogDownload } from "./AppLogDownload";
import { AutoRefresh } from "./AutoRefresh";

export const dynamic = "force-dynamic";
export const metadata = { title: "App logs | IB Gram Admin" };

/** How often a followed log re-reads its tail. */
const FOLLOW_SECONDS = 15;

const LEVEL_LABEL: Record<(typeof LOG_LEVEL_FILTERS)[number], string> = {
  all: "Everything",
  warn: "Warnings and errors",
  error: "Errors only",
};

const LEVEL_COLOUR = { error: "var(--ac-danger)", warn: "var(--ac-warn)", info: "var(--ac-ink-3)" } as const;

const FIELD =
  "min-w-0 rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 text-[length:var(--ac-text-sm)]";
const FIELD_STYLE = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };
const BUTTON =
  "rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold";
const BUTTON_STYLE = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-navy-500)" };

/** "YYYY-MM-DD HH:mm:ss" to what a datetime-local input holds. */
function asInputValue(stamp: string): string {
  return stamp ? stamp.replace(" ", "T") : "";
}

/**
 * The pm2 logs, readable and searchable.
 *
 * Every pm2 app's out and error streams, the last 2 MB of each, redacted before
 * anything else happens to them. Filters are a GET form so a view is a URL; an
 * entry's permalink is a byte offset into the file; following re-reads the
 * tail on a timer. There is no log store behind this — it is the file as it is.
 */
export default async function AppLogsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("logs.view");

  const apps = pm2Apps();
  const query = parseAppLogQuery(await searchParams, apps);
  const trail = `/admin/logs/app/?${appLogParams(query).toString()}`;

  const [result, mayExport] = await Promise.all([
    loadAppLogView(query),
    can("data.export"),
    // The search term is part of what was read, so it is recorded with the view.
    recordLogView(trail, { type: "pm2-log", id: `${query.app}:${query.stream}` }, query.follow && query.at == null),
  ]);

  const permalink = query.at != null;

  return (
    <LogsFrame
      active="/admin/logs/app/"
      title="App logs"
      description="pm2's out and error streams for each app on the box: search, filter by level and time, link to one entry, follow the tail. Secrets and addresses are redacted before anything is shown or searched."
      print={false}
      actions={
        <>
          {!permalink && (
            <Link href={appLogHref(query, { follow: !query.follow })} className={BUTTON} style={BUTTON_STYLE}>
              {query.follow ? "Stop following" : "Follow"}
            </Link>
          )}
          {mayExport && result.ok && result.view.entries.length > 0 && !result.view.searchError && (
            <AppLogDownload
              cap={EXPORT_APPROVAL_THRESHOLD}
              input={{
                app: query.app,
                stream: query.stream,
                level: query.level,
                mode: query.mode,
                q: query.q,
                from: query.from,
                to: query.to,
                at: query.at,
              }}
            />
          )}
        </>
      }
    >
      {query.follow && !permalink && <AutoRefresh seconds={FOLLOW_SECONDS} />}

      <FilterForm query={query} apps={apps} />

      {query.follow && !permalink && (
        <p role="status" className="mb-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
          Following: the tail is re-read every {FOLLOW_SECONDS} seconds while this tab is visible.
        </p>
      )}

      {permalink && (
        <p className="mb-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
          One entry and the lines around it, filters set aside.{" "}
          <Link href={appLogHref(query)} className="underline" style={{ color: "var(--ac-navy-500)" }}>
            Back to the tail
          </Link>
        </p>
      )}

      {!result.ok ? (
        <AdminEmptyState title="This log cannot be read here" detail={result.reason} />
      ) : (
        <Results view={result.view} query={query} />
      )}
    </LogsFrame>
  );
}

function FilterForm({ query, apps }: { query: AppLogQuery; apps: string[] }) {
  return (
    <form
      method="get"
      action="/admin/logs/app/"
      className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4"
      aria-label="Filter the log"
    >
      <label className="flex flex-col gap-1">
        <span className="ac-section">App</span>
        <select name="app" defaultValue={query.app} className={FIELD} style={FIELD_STYLE}>
          {apps.map((app) => (
            <option key={app} value={app}>
              {app}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="ac-section">Stream</span>
        <select name="stream" defaultValue={query.stream} className={FIELD} style={FIELD_STYLE}>
          <option value="error">error (stderr)</option>
          <option value="out">out (stdout)</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="ac-section">Level</span>
        <select name="level" defaultValue={query.level} className={FIELD} style={FIELD_STYLE}>
          {LOG_LEVEL_FILTERS.map((level) => (
            <option key={level} value={level}>
              {LEVEL_LABEL[level]}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="ac-section">Show the newest</span>
        <select name="tail" defaultValue={String(query.tail)} className={FIELD} style={FIELD_STYLE}>
          {TAIL_SIZES.map((size) => (
            <option key={size} value={size}>
              {size} entries
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 sm:col-span-2">
        <span className="ac-section">Search</span>
        <input
          name="q"
          defaultValue={query.q}
          maxLength={SEARCH_MAX_LENGTH}
          placeholder="Text, or a pattern if Match is set to pattern"
          className={FIELD}
          style={FIELD_STYLE}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="ac-section">Match</span>
        <select name="mode" defaultValue={query.mode} className={FIELD} style={FIELD_STYLE}>
          <option value="text">Text (case-insensitive)</option>
          <option value="regex">Pattern (regular expression)</option>
        </select>
      </label>
      <div className="hidden lg:block" aria-hidden />
      <label className="flex flex-col gap-1">
        <span className="ac-section">From (server clock)</span>
        <input type="datetime-local" step={1} name="from" defaultValue={asInputValue(query.from)} className={FIELD} style={FIELD_STYLE} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="ac-section">To (server clock)</span>
        <input type="datetime-local" step={1} name="to" defaultValue={asInputValue(query.to)} className={FIELD} style={FIELD_STYLE} />
      </label>
      {query.follow && <input type="hidden" name="follow" value="1" />}
      <div className="flex items-end gap-2">
        <button type="submit" className={BUTTON} style={BUTTON_STYLE}>
          Apply
        </button>
        <Link
          href={`/admin/logs/app/?app=${encodeURIComponent(query.app)}`}
          className="text-[length:var(--ac-text-xs)] underline"
          style={{ color: "var(--ac-ink-3)" }}
        >
          Clear
        </Link>
      </div>
    </form>
  );
}

function Results({ view, query }: { view: AppLogView; query: AppLogQuery }) {
  if (view.missingAt) {
    return (
      <AdminEmptyState
        title="That entry is no longer in the file"
        detail="pm2 rotated or flushed this log after the link was made, so the byte it points at no longer holds that entry. The tail shows what the file holds now."
      />
    );
  }

  if (view.searchError) {
    return (
      <p
        role="alert"
        className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)]"
        style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-ink)" }}
      >
        The search did not run, so nothing is shown. {view.searchError}
      </p>
    );
  }

  const note = (
    <p className="px-3 py-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
      Newest first, from <code>{view.file}</code> ({formatBytes(view.size)}).{" "}
      {query.at != null
        ? `The ${view.entries.length} entries around the linked one.`
        : `${view.truncated ? `Only the last ${formatBytes(view.byteCap)} is read; older lines are not searched. ` : ""}${view.scanned} entries read, ${view.matched} match, showing ${view.entries.length}.`}{" "}
      Times are the server&apos;s clock, as pm2 wrote them.
    </p>
  );

  if (!view.entries.length) {
    return (
      <>
        <AdminEmptyState
          title={view.scanned ? "Nothing matches" : "This log is empty"}
          detail={
            view.scanned
              ? "No entry in what was read matches these filters. Widen the time range, lower the level, or clear the search."
              : "pm2 has written nothing to this stream yet, or it was just rotated."
          }
        />
        {note}
      </>
    );
  }

  return (
    <Panel padded={false}>
      {note}
      <ol>
        {view.entries.map((entry) => (
          <EntryRow key={entry.offset} entry={entry} query={query} target={query.at === entry.offset} />
        ))}
      </ol>
    </Panel>
  );
}

function EntryRow({ entry, query, target }: { entry: AppLogEntry; query: AppLogQuery; target: boolean }) {
  return (
    <li
      id={`L${entry.offset}`}
      className="scroll-mt-24 border-t p-3"
      style={{ borderColor: "var(--ac-line)", background: target ? "var(--ac-navy-50)" : undefined }}
      aria-current={target ? "true" : undefined}
    >
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="ac-num text-[length:var(--ac-text-xs)] font-semibold uppercase" style={{ color: LEVEL_COLOUR[entry.level] }}>
          {entry.level}
        </span>
        {entry.process && (
          <span className="ac-num text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            {entry.process}
          </span>
        )}
        <span className="ac-num text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
          {entry.stamp ?? "no time stamp"}
        </span>
        <Link
          href={permalinkHref(query, entry.offset)}
          className="text-[length:var(--ac-text-xs)] underline"
          style={{ color: "var(--ac-navy-500)" }}
        >
          Link to this entry
        </Link>
      </p>
      <p
        className="ac-num mt-1 break-words text-[length:var(--ac-text-xs)] leading-5"
        style={{ color: "var(--ac-ink)", whiteSpace: "pre-wrap" }}
      >
        {entry.message}
      </p>
      {entry.stack.length > 0 && (
        <details className="mt-1" open={target}>
          <summary className="cursor-pointer text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
            {entry.stack.length} more line{entry.stack.length === 1 ? "" : "s"}
          </summary>
          <pre className="ac-num mt-1 overflow-x-auto text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-2)" }}>
            {entry.stack.join("\n")}
          </pre>
        </details>
      )}
    </li>
  );
}
