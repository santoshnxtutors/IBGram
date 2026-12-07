/**
 * The platform console's sections.
 *
 * A sibling file because `page.tsx` may only export `default`, `metadata` and
 * `dynamic` — anything else fails `next build` twenty minutes in.
 *
 * Every section takes a `Maybe<T>`: either the data, or the reason it is
 * missing. There is no spinner and no empty box anywhere in here. A surface
 * that cannot be read says, in a sentence, what is not reachable and what to
 * do about it — because on this page "nothing shown" and "nothing wrong" look
 * identical, and that is exactly the confusion a platform console exists to
 * remove.
 */
import type { ReactNode } from "react";

import { AdminEmptyState } from "../_components/AdminPrimitives";
import {
  CONNECTION_ALERT_AT,
  DOCUMENTED_MAX_CONNECTIONS,
  SES_BOUNCE_LIMIT,
  SES_COMPLAINT_LIMIT,
  type AppLog,
  type Certificate,
  type Degraded,
  type DeployRun,
  type Disk,
  type EmailHealth,
  type Maybe,
  type PostgresStats,
  type ProcessRow,
  type ScheduledJob,
  type WebTraffic,
} from "../_lib/platform-admin";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { Panel, Section } from "../_ui/page-shell";
import { StatusDot, Timestamp, TrackMeter, type DotTone } from "../_ui/marks";

type Tone = "info" | "ok" | "warn" | "danger";

/* ---------------------------------------------------------------- helpers */

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function band(value: number, warnAt: number, dangerAt: number): Tone {
  if (value >= dangerAt) return "danger";
  if (value >= warnAt) return "warn";
  return "ok";
}

/** A labelled number with its ceiling drawn underneath. */
function Reading({
  label,
  value,
  detail,
  meter,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  meter?: { value: number; max: number; tone: Tone };
}) {
  return (
    <div className="min-w-0 border-t pt-2" style={{ borderColor: "var(--ac-line)" }}>
      <p className="ac-section truncate">{label}</p>
      <p className="ac-num mt-1 text-[length:var(--ac-text-base)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        {value}
      </p>
      {meter && <TrackMeter value={meter.value} max={meter.max} tone={meter.tone} className="mt-1.5" />}
      {detail && (
        <p className="mt-1 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
          {detail}
        </p>
      )}
    </div>
  );
}

/**
 * The one place a missing surface is rendered.
 *
 * Takes the whole `Maybe`, so there is no way to render a section without
 * having dealt with its failure — the degraded branch is not optional.
 */
export function Degradable<T>({
  result,
  title,
  children,
}: {
  result: Maybe<T>;
  title: string;
  children: (data: T & { ok: true }) => ReactNode;
}) {
  if (!result.ok) return <AdminEmptyState title={title} detail={(result as Degraded).reason} />;
  return <>{children(result)}</>;
}

/** A capped list must say it is capped. */
function CapNote({ children }: { children: ReactNode }) {
  return (
    <p className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
      {children}
    </p>
  );
}

/* -------------------------------------------------------------- processes */

const PM2_TONE: Record<string, DotTone> = {
  online: "ok",
  launching: "info",
  stopping: "warn",
  stopped: "danger",
  errored: "danger",
};

export function ProcessList({ processes }: { processes: ProcessRow[] }) {
  if (!processes.length) {
    return (
      <AdminEmptyState
        title="pm2 is running no processes"
        detail="The agent reached pm2 and pm2 reported an empty list. On this box that means the app is down, not that the list is empty."
      />
    );
  }

  return (
    <ul
      className="overflow-hidden rounded-[var(--ac-radius)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      {processes.map((row) => (
        <li
          key={`${row.name ?? "unnamed"}-${row.pid ?? 0}`}
          className="flex flex-col gap-2 border-t p-3 first:border-t-0 sm:flex-row sm:items-center sm:justify-between"
          style={{ borderColor: "var(--ac-line)" }}
        >
          <div className="min-w-0">
            <p className="truncate text-[length:var(--ac-text-base)] font-semibold" style={{ color: "var(--ac-ink)" }}>
              {row.name ?? "unnamed"}
            </p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              <StatusDot tone={PM2_TONE[row.status ?? ""] ?? "idle"} label={row.status ?? "unknown"} />
              <span className="ac-num">pid {row.pid ?? "—"}</span>
              <span className="ac-num">up {formatDuration(row.uptimeMs)}</span>
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--ac-text-xs)]">
            <span className="ac-num" style={{ color: "var(--ac-ink-2)" }}>
              {row.cpu ?? 0}% CPU
            </span>
            <span className="ac-num" style={{ color: "var(--ac-ink-2)" }}>
              {formatBytes(row.memoryBytes)}
            </span>
            <span
              className="ac-num font-semibold"
              style={{ color: row.looping ? "var(--ac-danger)" : "var(--ac-ink-2)" }}
            >
              {row.restarts} restarts
            </span>
            {row.looping && (
              <span className="text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-danger)" }}>
                restart loop
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/* --------------------------------------------------------------- postgres */

export function PostgresPanel({ stats }: { stats: PostgresStats }) {
  const ceiling = stats.maxConnections;
  const tone = band(stats.total, CONNECTION_ALERT_AT * 0.6, CONNECTION_ALERT_AT);
  const drift = ceiling !== DOCUMENTED_MAX_CONNECTIONS;

  return (
    <Panel>
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <Reading
          label="This database"
          value={`${stats.total} of ${ceiling}`}
          meter={{ value: stats.total, max: ceiling, tone }}
          detail={
            stats.total >= CONNECTION_ALERT_AT
              ? `Above the ${CONNECTION_ALERT_AT}-connection alert line. A deploy has died here before.`
              : `Alert line is ${CONNECTION_ALERT_AT}.`
          }
        />
        <Reading
          label="Whole server"
          value={`${stats.serverTotal} of ${ceiling}`}
          meter={{ value: stats.serverTotal, max: ceiling, tone: band(stats.serverTotal, ceiling * 0.6, CONNECTION_ALERT_AT) }}
          detail="Other databases share this Postgres. The ceiling is per server, not per database."
        />
        <Reading
          label="Idle in transaction"
          value={stats.idleInTransaction}
          detail={
            stats.idleInTransaction > 0
              ? "Holding locks and a slot. These are the ones that starve a deploy."
              : "None holding locks."
          }
        />
        <Reading
          label="Longest transaction"
          value={stats.longestTxnSeconds == null ? "none open" : formatDuration(stats.longestTxnSeconds * 1000)}
        />
        <Reading label="Active / idle" value={`${stats.active} / ${stats.idle}`} />
        <Reading
          label="Index hit rate"
          value={stats.indexHitPercent == null ? "—" : `${stats.indexHitPercent}%`}
          meter={
            stats.indexHitPercent == null
              ? undefined
              : { value: stats.indexHitPercent, max: 100, tone: stats.indexHitPercent >= 99 ? "ok" : "warn" }
          }
          detail="Below 99% means a hot query is reading from disk."
        />
        <Reading label="Database size" value={stats.databaseSize} detail={`${stats.database} · schema ${stats.schema}`} />
        <Reading label="Server version" value={stats.serverVersion} />
      </div>

      {drift && (
        <p className="mt-3 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-orange-600)" }}>
          This server reports max_connections = {ceiling}, not the {DOCUMENTED_MAX_CONNECTIONS} the runbook assumes.
          The bars above use the reported figure.
        </p>
      )}
      <CapNote>
        Every figure here is a <code>SELECT</code>. Nothing on this page can terminate a backend or change a setting —
        that lives in <code>scripts/db-conns.cjs --kill</code>, run by hand.
      </CapNote>
    </Panel>
  );
}

/* ---------------------------------------------------------- web and disk */

export function TrafficPanel({ traffic }: { traffic: WebTraffic }) {
  const errorRate = traffic.parsed > 0 ? (traffic.statusClasses["5xx"] / traffic.parsed) * 100 : 0;

  return (
    <Panel>
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <Reading
          label="Requests read"
          value={traffic.parsed}
          detail={traffic.perMinute == null ? "Window shorter than a minute." : `${traffic.perMinute} per minute`}
        />
        <Reading label="4xx" value={traffic.statusClasses["4xx"]} />
        <Reading
          label="5xx"
          value={traffic.statusClasses["5xx"]}
          meter={{ value: errorRate, max: 100, tone: band(errorRate, 1, 5) }}
          detail={`${errorRate.toFixed(2)}% of requests read`}
        />
        <Reading
          label="Bot share"
          value={traffic.parsed > 0 ? `${Math.round((traffic.botHits / traffic.parsed) * 100)}%` : "—"}
          detail={`${traffic.botHits} of ${traffic.parsed}`}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="min-w-0">
          <h3 className="ac-section">Busiest paths</h3>
          <ul className="mt-2">
            {traffic.topPaths.map((row) => (
              <li
                key={row.path}
                className="flex items-baseline justify-between gap-3 border-t py-1.5 text-[length:var(--ac-text-sm)]"
                style={{ borderColor: "var(--ac-line)" }}
              >
                <span className="truncate" style={{ color: "var(--ac-ink-2)" }}>
                  {row.path}
                </span>
                <span className="ac-num shrink-0 font-semibold">{row.hits}</span>
              </li>
            ))}
          </ul>
          {!traffic.topPaths.length && (
            <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              No request in this slice parsed as an access line.
            </p>
          )}
        </div>

        <div className="min-w-0">
          <h3 className="ac-section">Slowest paths</h3>
          <ul className="mt-2">
            {traffic.slowestPaths.map((row) => (
              <li
                key={row.path}
                className="flex items-baseline justify-between gap-3 border-t py-1.5 text-[length:var(--ac-text-sm)]"
                style={{ borderColor: "var(--ac-line)" }}
              >
                <span className="truncate" style={{ color: "var(--ac-ink-2)" }}>
                  {row.path}
                </span>
                <span className="ac-num shrink-0 font-semibold">
                  {row.worstMs} ms<span style={{ color: "var(--ac-ink-3)" }}> / {row.meanMs} avg</span>
                </span>
              </li>
            ))}
          </ul>
          {!traffic.slowestPaths.length && (
            <p className="mt-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
              This vhost does not log request time. Add <code>rt=$request_time</code> to its log_format to fill this
              column.
            </p>
          )}
        </div>
      </div>

      {traffic.problems.length > 0 && (
        <div className="mt-4 min-w-0">
          <h3 className="ac-section">Recent 4xx and 5xx</h3>
          <ul className="mt-2">
            {traffic.problems.map((row, index) => (
              <li
                key={`${row.time?.getTime() ?? index}-${row.path}-${index}`}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t py-1.5 text-[length:var(--ac-text-xs)]"
                style={{ borderColor: "var(--ac-line)" }}
              >
                <span
                  className="ac-num font-semibold"
                  style={{ color: row.status >= 500 ? "var(--ac-danger)" : "var(--ac-orange-600)" }}
                >
                  {row.status}
                </span>
                <span className="min-w-0 flex-1 truncate" style={{ color: "var(--ac-ink-2)" }}>
                  {row.path}
                </span>
                <span className="ac-num" style={{ color: "var(--ac-ink-3)" }}>
                  {row.ip}
                </span>
                <Timestamp value={row.time} />
              </li>
            ))}
          </ul>
        </div>
      )}

      <CapNote>
        Read from the last {traffic.lines.toLocaleString()} lines of <code>{traffic.file}</code>
        {traffic.truncated ? " (the file is longer than the tail)" : ""}. {traffic.malformed} line
        {traffic.malformed === 1 ? "" : "s"} did not parse as an access line and {traffic.malformed === 1 ? "was" : "were"}{" "}
        skipped. Lists are capped at the top {traffic.caps.topPaths}; the problem sample at the newest{" "}
        {traffic.caps.problems}.
      </CapNote>
    </Panel>
  );
}

export function DiskPanel({ disk }: { disk: Disk | null }) {
  if (!disk) {
    return (
      <AdminEmptyState
        title="Disk usage not available"
        detail="The agent ran df and could not make sense of the output. On a non-Linux host there is nothing to read."
      />
    );
  }
  return (
    <Panel>
      <Reading
        label={`Disk ${disk.mount}`}
        value={`${disk.usedPercent}% used`}
        meter={{ value: disk.usedPercent, max: 100, tone: band(disk.usedPercent, 70, 85) }}
        detail={`${formatBytes(disk.usedBytes)} of ${formatBytes(disk.totalBytes)} — the alert line is 85%.`}
      />
    </Panel>
  );
}

/* ------------------------------------------------------------------- logs */

export function LogPanel({ log, emptyDetail }: { log: AppLog; emptyDetail: string }) {
  if (!log.entries.length) {
    return <AdminEmptyState title="Nothing in this log" detail={emptyDetail} />;
  }

  return (
    <Panel padded={false}>
      <ul>
        {log.entries.map((entry, index) => (
          <li
            key={`${entry.time?.getTime() ?? index}-${index}`}
            className="border-t p-3 first:border-t-0"
            style={{ borderColor: "var(--ac-line)" }}
          >
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span
                className="ac-num text-[length:var(--ac-text-xs)] font-semibold uppercase"
                style={{ color: entry.level === "error" ? "var(--ac-danger)" : entry.level === "warn" ? "var(--ac-orange-600)" : "var(--ac-ink-3)" }}
              >
                {entry.level}
              </span>
              {entry.process && (
                <span className="ac-num text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {entry.process}
                </span>
              )}
              <Timestamp value={entry.time} />
            </p>
            <p
              className="ac-num mt-1 break-words text-[length:var(--ac-text-xs)] leading-5"
              style={{ color: "var(--ac-ink)", whiteSpace: "pre-wrap" }}
            >
              {entry.message}
            </p>
            {entry.stack.length > 0 && (
              <details className="mt-1">
                <summary className="cursor-pointer text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {entry.stack.length} more line{entry.stack.length === 1 ? "" : "s"} of stack
                </summary>
                <pre
                  className="ac-num mt-1 overflow-x-auto text-[length:var(--ac-text-xs)] leading-5"
                  style={{ color: "var(--ac-ink-2)" }}
                >
                  {entry.stack.join("\n")}
                </pre>
              </details>
            )}
          </li>
        ))}
      </ul>
      <div className="border-t px-3 pb-3" style={{ borderColor: "var(--ac-line)" }}>
        <CapNote>
          Newest first, from the last lines of <code>{log.file}</code>. Showing {log.shown}, capped at {log.cap}
          {log.truncated ? "; the file is longer than the tail" : ""}. This is a tail, not a search — there is no log
          store behind it.
        </CapNote>
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------ email */

export function EmailPanel({ email }: { email: EmailHealth }) {
  return (
    <Panel>
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <Reading label={`Sent (${email.windowHours}h)`} value={email.sent} detail={`${email.failed} failed outright`} />
        <Reading
          label="Bounce rate"
          value={email.bouncePercent == null ? "no sends" : `${email.bouncePercent}%`}
          meter={
            email.bouncePercent == null
              ? undefined
              : { value: email.bouncePercent, max: SES_BOUNCE_LIMIT * 2, tone: band(email.bouncePercent, SES_BOUNCE_LIMIT * 0.6, SES_BOUNCE_LIMIT) }
          }
          detail={`${email.bounced} bounced. SES reviews above ${SES_BOUNCE_LIMIT}%.`}
        />
        <Reading
          label="Complaint rate"
          value={email.complaintPercent == null ? "no sends" : `${email.complaintPercent}%`}
          meter={
            email.complaintPercent == null
              ? undefined
              : {
                  value: email.complaintPercent,
                  max: SES_COMPLAINT_LIMIT * 4,
                  tone: band(email.complaintPercent, SES_COMPLAINT_LIMIT / 2, SES_COMPLAINT_LIMIT),
                }
          }
          detail={`${email.complained} complaints. SES reviews above ${SES_COMPLAINT_LIMIT}%.`}
        />
        <Reading
          label="Daily quota"
          value={email.dailyQuota == null ? "not reported" : email.dailyQuota.toLocaleString()}
          detail={
            email.dailyQuota == null
              ? "This app has no AWS SDK, so the live quota cannot be fetched. Set SES_DAILY_QUOTA to the figure in the SES console and it appears here."
              : `${email.sent} of ${email.dailyQuota.toLocaleString()} used in the last ${email.windowHours}h.`
          }
        />
        <Reading
          label="Suppressed addresses"
          value={email.activeSuppressions}
          detail="Hard bounces and complaints, never emailed again until released."
        />
        <Reading
          label="Stopped before sending"
          value={email.suppressedSends}
          detail="Suppressed or throttled by the volume guard. Recorded, not dropped."
        />
      </div>
      <CapNote>
        Counted from this app&rsquo;s own send log over the last {email.windowHours} hours, not from the SES API. The
        rate&rsquo;s denominator is deliveries plus bounces plus complaints — what SES saw — so a throttled message does
        not flatter it.
      </CapNote>
    </Panel>
  );
}

/* -------------------------------------------------------------------- TLS */

export function CertificatePanel({ certificates }: { certificates: Certificate[] }) {
  if (!certificates.length) {
    return (
      <AdminEmptyState
        title="No certificate is being watched"
        detail="Set PLATFORM_TLS_CERTS on the agent to a comma-separated list of domain=/path/to/fullchain.pem and the countdown appears here."
      />
    );
  }

  return (
    <Panel>
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {certificates.map((cert) => (
          <Reading
            key={cert.domain}
            label={cert.domain}
            value={
              cert.error
                ? "unreadable"
                : cert.daysLeft == null
                  ? "unknown"
                  : `${cert.daysLeft} day${cert.daysLeft === 1 ? "" : "s"} left`
            }
            meter={
              cert.daysLeft == null
                ? undefined
                : {
                    value: Math.max(0, 90 - Math.min(cert.daysLeft, 90)),
                    max: 90,
                    tone: cert.daysLeft <= 14 ? "danger" : cert.daysLeft <= 30 ? "warn" : "ok",
                  }
            }
            detail={cert.error ?? (cert.expiresAt ? <Timestamp value={cert.expiresAt} /> : undefined)}
          />
        ))}
      </div>
      <CapNote>Renewal is automatic; 14 days is the line at which it has stopped being automatic.</CapNote>
    </Panel>
  );
}

/* ---------------------------------------------------------------- deploys */

const DEPLOY_TONE: Record<string, DotTone> = {
  success: "ok",
  failure: "danger",
  cancelled: "idle",
  skipped: "idle",
  timed_out: "danger",
};

const deployColumns: Array<LedgerColumn<DeployRun>> = [
  {
    key: "result",
    header: "Result",
    primary: true,
    cell: (run) => (
      <StatusDot tone={run.conclusion ? (DEPLOY_TONE[run.conclusion] ?? "idle") : "info"} label={run.conclusion ?? run.status} />
    ),
  },
  { key: "sha", header: "Commit", cell: (run) => <span className="ac-num">{run.sha}</span> },
  { key: "branch", header: "Branch", hideOnMobile: true, cell: (run) => run.branch ?? "—" },
  { key: "actor", header: "By", hideOnMobile: true, cell: (run) => run.actor ?? "—" },
  { key: "startedAt", header: "Started", cell: (run) => <Timestamp value={run.startedAt} /> },
  {
    key: "duration",
    header: "Took",
    align: "right",
    cell: (run) => <span className="ac-num">{formatDuration(run.durationMs)}</span>,
  },
];

export function DeployTable({ runs, repo, cap }: { runs: DeployRun[]; repo: string; cap: number }) {
  return (
    <>
      <Ledger
        caption={`Deploy runs for ${repo}`}
        columns={deployColumns}
        rows={runs}
        getRowKey={(run) => String(run.id)}
        getRowHref={(run) => run.url}
        getRowState={(run) => (run.conclusion === "failure" ? "danger" : run.conclusion === "success" ? "done" : "active")}
        empty={{
          title: "No deploy has run yet",
          detail: `GitHub reports no runs of this workflow in ${repo}.`,
        }}
      />
      <CapNote>
        The {cap} most recent runs from the GitHub Actions API — older runs are in GitHub, not here. A row links to its
        run.
      </CapNote>
    </>
  );
}

/* --------------------------------------------------------- scheduled work */

const scheduleColumns: Array<LedgerColumn<ScheduledJob>> = [
  {
    key: "name",
    header: "Job",
    primary: true,
    cell: (job) => (
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-semibold">{job.name}</span>
        <StatusDot tone={job.active ? "ok" : "idle"} label={job.active ? "active" : "paused"} />
      </span>
    ),
  },
  { key: "cadence", header: "Cadence", cell: (job) => job.cadence },
  { key: "lastRunAt", header: "Last run", cell: (job) => <Timestamp value={job.lastRunAt} /> },
  { key: "nextRunAt", header: "Next run", cell: (job) => <Timestamp value={job.nextRunAt} /> },
  {
    key: "lastError",
    header: "Last outcome",
    hideOnMobile: true,
    cell: (job) =>
      job.lastError ? (
        <span className="block max-w-[22rem] truncate" style={{ color: "var(--ac-danger)" }} title={job.lastError}>
          {job.lastError}
        </span>
      ) : (
        <span style={{ color: "var(--ac-ink-3)" }}>{job.lastRunAt ? "clean" : "never run"}</span>
      ),
  },
];

export function ScheduleTable({ jobs, total, cap }: { jobs: ScheduledJob[]; total: number; cap: number }) {
  return (
    <>
      <Ledger
        caption="Scheduled work"
        columns={scheduleColumns}
        rows={jobs}
        getRowKey={(job) => job.id}
        getRowState={(job) => (job.lastError ? "danger" : job.active ? "active" : "idle")}
        empty={{
          title: "Nothing is scheduled",
          detail: "No scheduled report exists. Scheduled sends are created from a saved view's report builder.",
        }}
      />
      <CapNote>
        {total > cap
          ? `Showing the first ${cap} of ${total} scheduled jobs, active first. The rest are not on this page.`
          : `All ${total} scheduled job${total === 1 ? "" : "s"}, active first.`}{" "}
        Read-only here: pausing or running a job is done where the job is defined.
      </CapNote>
    </>
  );
}

/* ------------------------------------------------------------------ shell */

export function PlatformSection({
  label,
  children,
  note,
}: {
  label: string;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <Section label={label}>
      {note && (
        <p className="mb-2 text-[length:var(--ac-text-xs)] leading-5" style={{ color: "var(--ac-ink-3)" }}>
          {note}
        </p>
      )}
      {children}
    </Section>
  );
}
