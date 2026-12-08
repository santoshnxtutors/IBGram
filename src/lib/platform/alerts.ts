import "server-only";

import {
  loadCertificates,
  loadDeploys,
  loadDisk,
  loadEmailHealth,
  loadPostgres,
  loadProcesses,
  loadWebTraffic,
} from "@/app/admin/_lib/platform-admin";
import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { dispatchEvent } from "@/lib/notifications/event";
import { raiseNotification } from "@/lib/notify";

import {
  ALERT_KINDS,
  ALERT_LABELS,
  ALERT_THRESHOLDS,
  evaluateAlerts,
  openKeyOf,
  type AlertKind,
  type AlertReadings,
  type FiringAlert,
} from "./alert-rules";
import { pm2Apps } from "./log-file";

/**
 * The platform alert sweep: read the box, open what is failing, resolve what
 * has recovered, tell an owner about anything new.
 *
 * Safe every five minutes and never throws. Each reading degrades to "not
 * evaluated" on its own, so a dead agent costs the disk and process checks and
 * nothing else — and an alert whose reading is missing is left open rather
 * than resolved, because "could not look" is not "healthy". Dedupe is the
 * unique index on `openKey`: two overlapping ticks cannot open one alert twice.
 */

export const ALERTS_HREF = "/admin/platform/#alerts";
const OPEN_SCAN_CAP = 200;
const DAY_MS = 24 * 3_600_000;
/**
 * A condition that clears and comes back inside this window is the same
 * incident: the new row is recorded, the owners are not paged again. Without
 * it, connections hovering at 80 page everybody every five minutes.
 */
export const RENOTIFY_AFTER_MS = DAY_MS;

/**
 * The app processes, slot suffixes included (`ibgram-nextjs-2`,
 * `ibgram-backend-standby`). Not `ibgram-tick`: pm2 restarts that one-shot
 * every five minutes by design, and this sweep runs inside it, so to the
 * restart-loop rule it would always look like a crash loop.
 */
export function isAppProcess(name: string | null, apps: readonly string[] = pm2Apps()): boolean {
  return name != null && apps.some((app) => name === app || name.startsWith(`${app}-`));
}

export type AlertSweepResult = {
  opened: number;
  updated: number;
  resolved: number;
  /** Kinds whose reading was unavailable this pass: neither raised nor resolved. */
  unreadable: AlertKind[];
  errors: string[];
  skipped?: string;
};

/** Every reading the rules need, each null when it could not be had. */
export async function gatherAlertReadings(now: Date): Promise<AlertReadings> {
  const since = new Date(now.getTime() - DAY_MS);
  const stuckBefore = new Date(now.getTime() - ALERT_THRESHOLDS.emailStuckMinutes * 60_000);

  const [postgres, processes, traffic, email, disk, certificates, deploys, webhooks, emailQueue] = await Promise.all([
    loadPostgres(),
    loadProcesses(),
    loadWebTraffic(),
    loadEmailHealth(now),
    loadDisk(),
    loadCertificates(now),
    loadDeploys(),
    // A failed row is a signed delivery whose handler threw; a replay that
    // works sets it back to "received", which is what resolves the alert. Age
    // alone does not: one nobody has replayed keeps it open.
    // ponytail: a replayed row still "failed" drops out after a day, because a
    // replay with nothing to apply leaves that status behind too.
    prisma.integrationEvent
      .groupBy({
        by: ["source"],
        where: { direction: "in", status: "failed", OR: [{ replayCount: 0 }, { createdAt: { gte: since } }] },
        _count: { _all: true },
      })
      .then((rows) => rows.map((row) => ({ source: row.source, failed: row._count._all })))
      .catch(() => null),
    // In flight only (`error` null). A row the hourly cap held is also
    // "queued", with the guard's reason in `error`, and drainQueuedEmails
    // sends it later: waiting is its job, not a crash.
    prisma.outboundMessage
      .count({ where: { channel: "email", status: "queued", error: null, createdAt: { gte: since, lt: stuckBefore } } })
      .then((stuck) => ({ stuck }))
      .catch(() => null),
  ]);

  const finished = deploys.ok ? deploys.runs.find((run) => run.status === "completed") : undefined;

  return {
    postgres: postgres.ok
      ? { serverTotal: postgres.stats.serverTotal, maxConnections: postgres.stats.maxConnections }
      : null,
    processes: processes.ok ? processes.processes.filter((row) => isAppProcess(row.name)) : null,
    traffic: traffic.ok ? { parsed: traffic.parsed, fiveXx: traffic.statusClasses["5xx"] } : null,
    email: email.ok ? { sent: email.email.sent, bounced: email.email.bounced, complained: email.email.complained } : null,
    disk: disk.ok ? { disk: disk.disk } : null,
    certificates: certificates.ok ? certificates.certificates : null,
    deploy: deploys.ok
      ? { run: finished ? { id: finished.id, conclusion: finished.conclusion, sha: finished.sha, url: finished.url } : null }
      : null,
    webhooks,
    emailQueue,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "P2002");
}

async function activeOwners(): Promise<string[]> {
  try {
    const rows = await prisma.staffMember.findMany({
      where: { status: "active", level: "owner" },
      orderBy: { createdAt: "asc" },
      take: 25,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  } catch {
    return [];
  }
}

/**
 * Tell people about a newly opened alert.
 *
 * The spine first, so rules can route it anywhere — email, other staff. Then
 * every active owner in-app under the same kind and subject, which
 * `raiseNotification` dedupes against whatever the spine already wrote: an
 * alert no rule happens to route is still an alert somebody hears. Each kind
 * names its event literally so the catalogue's `wired` flag can be checked.
 */
async function announce(id: string, alert: FiringAlert): Promise<string | null> {
  const title = `${alert.severity === "critical" ? "Critical" : "Warning"}: ${ALERT_LABELS[alert.kind]}`;
  const payload = { title, body: alert.message, href: ALERTS_HREF, kind: alert.kind, key: alert.key, severity: alert.severity };

  let kind: string;
  switch (alert.kind) {
    case "pg_connections":
      kind = "db.connections_high";
      await dispatchEvent({ type: "db.connections_high", subjectType: "PlatformAlert", subjectId: id, payload });
      break;
    case "deploy_failed":
      kind = "deploy.failed";
      await dispatchEvent({ type: "deploy.failed", subjectType: "PlatformAlert", subjectId: id, payload });
      break;
    case "webhook_failed":
      kind = "webhook.failed";
      await dispatchEvent({ type: "webhook.failed", subjectType: "PlatformAlert", subjectId: id, payload });
      break;
    case "email_queue_stuck":
      kind = "queue.failed";
      await dispatchEvent({ type: "queue.failed", subjectType: "PlatformAlert", subjectId: id, payload });
      break;
    default:
      kind = "platform.alert";
      await dispatchEvent({ type: "platform.alert", subjectType: "PlatformAlert", subjectId: id, payload });
  }

  const raised = await raiseNotification(
    {
      kind,
      title,
      body: alert.message,
      href: ALERTS_HREF,
      priority: alert.severity === "critical" ? "urgent" : "normal",
      subjectType: "PlatformAlert",
      subjectId: id,
    },
    await activeOwners(),
  );
  return raised.error;
}

export async function sweepPlatformAlerts(now: Date = new Date()): Promise<AlertSweepResult> {
  const result: AlertSweepResult = { opened: 0, updated: 0, resolved: 0, unreadable: [], errors: [] };

  try {
    if (!(await tableReady("PlatformAlert"))) {
      return { ...result, skipped: "The PlatformAlert table does not exist yet: migration 090 has not been applied." };
    }

    const readings = await gatherAlertReadings(now);
    const { firing, evaluated, truncated } = evaluateAlerts(readings);
    result.unreadable = ALERT_KINDS.filter((kind) => !evaluated.has(kind));

    const open = await prisma.platformAlert.findMany({
      where: { resolvedAt: null },
      orderBy: { createdAt: "asc" },
      take: OPEN_SCAN_CAP,
      select: { id: true, kind: true, openKey: true, severity: true, meta: true },
    });
    const openByKey = new Map(open.map((row) => [row.openKey ?? "", row]));
    const firingKeys = new Set(firing.map(openKeyOf));

    for (const alert of firing) {
      const openKey = openKeyOf(alert);
      const existing = openByKey.get(openKey);
      try {
        if (existing) {
          // Warn that has become critical is told again, once per alert: the
          // flag in `meta` stops a reading hovering on the line paging each tick.
          const wasEscalated = (existing.meta as { escalated?: boolean } | null)?.escalated === true;
          const escalates = !wasEscalated && existing.severity === "warn" && alert.severity === "critical";
          await prisma.platformAlert.update({
            where: { id: existing.id },
            data: {
              lastSeenAt: now,
              message: alert.message,
              severity: alert.severity,
              meta: wasEscalated || escalates ? { ...alert.meta, escalated: true } : alert.meta,
            },
            select: { id: true },
          });
          result.updated += 1;
          if (escalates) {
            // Its own subject, or the notice already sent for the warning dedupes this one away.
            const notified = await announce(`${existing.id}:critical`, alert);
            if (notified) result.errors.push(`${openKey}: escalated, but ${notified}`);
          }
          continue;
        }
        const created = await prisma.platformAlert.create({
          data: {
            kind: alert.kind,
            key: alert.key,
            severity: alert.severity,
            message: alert.message,
            meta: alert.meta,
            openKey,
            lastSeenAt: now,
            createdAt: now,
          },
          select: { id: true },
        });
        result.opened += 1;
        const flapping = await prisma.platformAlert.findFirst({
          where: {
            kind: alert.kind,
            key: alert.key,
            id: { not: created.id },
            createdAt: { gte: new Date(now.getTime() - RENOTIFY_AFTER_MS) },
          },
          select: { id: true },
        });
        if (flapping) continue;
        const notified = await announce(created.id, alert);
        if (notified) result.errors.push(`${openKey}: opened, but ${notified}`);
      } catch (error) {
        // Another tick opened it between the read and the write: the index did its job.
        if (isUniqueViolation(error)) continue;
        result.errors.push(`${openKey}: ${describe(error)}`);
      }
    }

    // A pass that could not see everything resolves nothing.
    if (!truncated) {
      for (const row of open) {
        if (!evaluated.has(row.kind as AlertKind) || firingKeys.has(row.openKey ?? "")) continue;
        try {
          await prisma.platformAlert.update({
            where: { id: row.id },
            data: { resolvedAt: now, openKey: null },
            select: { id: true },
          });
          result.resolved += 1;
        } catch (error) {
          result.errors.push(`${row.openKey ?? row.id}: could not resolve: ${describe(error)}`);
        }
      }
    }
  } catch (error) {
    result.errors.push(describe(error));
  }

  if (result.errors.length) console.error("[platform-alerts]", result.errors.join(" | "));
  return result;
}
