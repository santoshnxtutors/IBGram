/**
 * The platform console — §5.6.
 *
 * One box, two processes. This reads pm2, nginx, Postgres, SES's own send log,
 * the TLS certificates and the GitHub Actions history. `DATABASE_URL` is the
 * live production database; every query behind this page is a SELECT. The one
 * write is an owner pausing, resuming or running a scheduled job — a server
 * action with a written reason and an audit row (./actions.ts).
 *
 * It does not poll. Postgres has 100 connection slots and local orphans have
 * starved a deploy before, so a console that refreshed itself every few seconds
 * would be spending the resource it exists to protect. Reload to re-read.
 *
 * Deliberately not here: a log aggregator. Decision 7 is explicit — "Tail, grep
 * and pg_stat_statements cover it in a few hundred lines." Everything shown is
 * a tail or a count, and that is the ceiling.
 */
import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { can, requireCapability } from "../_lib/access";
import { loadPlatformSnapshot, primaryApp } from "../_lib/platform-admin";
import { MetricRail, type Metric } from "../_ui/page-shell";
import { Timestamp } from "../_ui/marks";
import {
  AlertsPanel,
  AwsPanel,
  CertificatePanel,
  Degradable,
  DeployTable,
  DiskPanel,
  EmailPanel,
  JobsTable,
  LogPanel,
  PlatformSection,
  PostgresDetailPanel,
  PostgresPanel,
  ProcessList,
  QueueSummary,
  ScheduleTable,
  TrafficPanel,
} from "./sections";

export const dynamic = "force-dynamic";
export const metadata = { title: "Platform | IB Gram Admin" };

export default async function AdminPlatformPage() {
  await requireCapability("platform.view");

  const [snapshot, mayReadLogs] = await Promise.all([loadPlatformSnapshot(), can("logs.view")]);
  const app = primaryApp();

  // A metric with nothing behind it reads as an em dash, never as a zero. "0
  // connections" and "could not reach Postgres" are opposite facts and must
  // not share a tile.
  const metrics: Metric[] = [
    {
      label: "Open alerts",
      value: snapshot.alerts.ok ? snapshot.alerts.open.length : "—",
      href: "#alerts",
    },
    {
      label: "Postgres conns",
      value: snapshot.postgres.ok ? `${snapshot.postgres.stats.total} / ${snapshot.postgres.stats.maxConnections}` : "—",
    },
    {
      label: "Processes online",
      value: snapshot.processes.ok
        ? `${snapshot.processes.processes.filter((row) => row.status === "online").length} / ${snapshot.processes.processes.length}`
        : "—",
    },
    {
      label: "5xx in tail",
      value: snapshot.traffic.ok ? snapshot.traffic.statusClasses["5xx"] : "—",
    },
    {
      label: "Disk used",
      value: snapshot.disk.ok && snapshot.disk.disk ? `${snapshot.disk.disk.usedPercent}%` : "—",
    },
    {
      label: "Bounce rate 24h",
      value: snapshot.email.ok && snapshot.email.email.bouncePercent != null ? `${snapshot.email.email.bouncePercent}%` : "—",
    },
    {
      label: "TLS expiry",
      value: (() => {
        if (!snapshot.certificates.ok) return "—";
        const days = snapshot.certificates.certificates
          .map((cert) => cert.daysLeft)
          .filter((value): value is number => value != null);
        return days.length ? `${Math.min(...days)} days` : "—";
      })(),
    },
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Observability"
        title="Platform"
        description="One CloudPanel VPS, two pm2 processes, one Postgres. Everything on this page is read — no restart, no terminate — except pausing or running a scheduled job, which takes a written reason. Reload to re-read — nothing here polls."
      />

      <MetricRail metrics={metrics} />

      {!snapshot.agentConfigured && (
        <div className="mb-6">
          <AdminEmptyState
            title="The VPS agent is not configured in this environment"
            detail="Process health, logs, disk and TLS come from a small read-only agent that runs on the production box and is installed by hand. Postgres, email and deploy history below do not need it. Install: scripts/platform/README.md."
          />
        </div>
      )}

      <div id="alerts" className="scroll-mt-24">
        <PlatformSection label="Alerts">
          <Degradable result={snapshot.alerts} title="Alerts are not available">
            {(data) => <AlertsPanel open={data.open} recent={data.recent} cap={data.cap} />}
          </Degradable>
        </PlatformSection>
      </div>

      <PlatformSection label="Processes">
        <Degradable result={snapshot.processes} title="Process health is not available">
          {(data) => <ProcessList processes={data.processes} />}
        </Degradable>
      </PlatformSection>

      <PlatformSection
        label="Postgres"
        note="The 100-connection ceiling is the single limit that has taken this site down. Read-only queries against pg_stat_activity, pg_settings, pg_locks, pg_stat_user_tables and pg_stat_statements (when installed), three round trips on the pool the app already holds."
      >
        <Degradable result={snapshot.postgres} title="Postgres statistics are not available">
          {(data) => <PostgresPanel stats={data.stats} />}
        </Degradable>
        <Degradable result={snapshot.postgresDetail} title="Query, table and lock statistics are not available">
          {(data) => <PostgresDetailPanel detail={data.detail} />}
        </Degradable>
      </PlatformSection>

      <PlatformSection label="Web traffic">
        <Degradable result={snapshot.traffic} title="The nginx access log is not available">
          {(data) => <TrafficPanel traffic={data} />}
        </Degradable>
      </PlatformSection>

      <PlatformSection label="Web errors">
        <Degradable result={snapshot.nginxErrors} title="The nginx error log is not available">
          {(data) => (
            <LogPanel
              log={data}
              emptyDetail="nginx has logged no error in this tail. A 502 here usually lines up with a pm2 restart above."
            />
          )}
        </Degradable>
      </PlatformSection>

      <PlatformSection
        label={`App errors — ${app}`}
        note={
          mayReadLogs ? (
            <>
              The newest errors only. Every app, both streams, search, time range and a live tail are in{" "}
              <Link href={`/admin/logs/app/?app=${encodeURIComponent(app)}`} className="underline" style={{ color: "var(--ac-navy-500)" }}>
                App logs
              </Link>
              .
            </>
          ) : undefined
        }
      >
        <Degradable result={snapshot.appErrors} title="The application error log is not available">
          {(data) => (
            <LogPanel log={data} emptyDetail={`${app} has written nothing to its error stream in this tail.`} />
          )}
        </Degradable>
      </PlatformSection>

      <PlatformSection label="Disk">
        <Degradable result={snapshot.disk} title="Disk usage is not available">
          {(data) => <DiskPanel disk={data.disk} />}
        </Degradable>
      </PlatformSection>

      <PlatformSection label="Certificates">
        <Degradable result={snapshot.certificates} title="TLS expiry is not available">
          {(data) => <CertificatePanel certificates={data.certificates} />}
        </Degradable>
      </PlatformSection>

      <PlatformSection label="Email">
        <Degradable result={snapshot.email} title="Email health is not available">
          {(data) => <EmailPanel email={data.email} />}
        </Degradable>
      </PlatformSection>

      <PlatformSection label="AWS usage">
        <Degradable result={snapshot.aws} title="AWS usage is not available">
          {(data) => <AwsPanel aws={data.aws} />}
        </Degradable>
      </PlatformSection>

      <PlatformSection label="Deploys">
        <Degradable result={snapshot.deploys} title="Deploy history is not available">
          {(data) => <DeployTable runs={data.runs} repo={data.repo} cap={data.cap} />}
        </Degradable>
      </PlatformSection>

      <PlatformSection label="Scheduled work">
        <Degradable result={snapshot.jobs} title="The tick's jobs are not available">
          {(data) => <JobsTable jobs={data.jobs} recorded={data.recorded} tickMinutes={data.tickMinutes} />}
        </Degradable>
        <div className="mt-3">
          <Degradable result={snapshot.queues} title="Queues are not available">
            {(data) => <QueueSummary queues={data.queues} />}
          </Degradable>
        </div>
        <div className="mt-3">
          <Degradable result={snapshot.scheduled} title="Scheduled reports are not available">
            {(data) => <ScheduleTable jobs={data.jobs} total={data.total} cap={data.cap} />}
          </Degradable>
        </div>
      </PlatformSection>

      <p className="mt-6 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        Read at <Timestamp value={snapshot.generatedAt} />.
      </p>
    </AdminShell>
  );
}
