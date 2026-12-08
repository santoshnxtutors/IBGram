/**
 * Which platform conditions are alerts, decided from readings alone.
 *
 * Pure: the sweep in `alerts.ts` gathers the readings (each one null when it
 * could not be read) and this decides. Two outputs, and the second matters as
 * much as the first: what is firing, and which kinds were actually evaluated.
 * An alert may only auto-resolve when its kind was read and found healthy —
 * "the agent is down, so disk is fine" is exactly the wrong conclusion.
 */

export const ALERT_KINDS = [
  "pg_connections",
  "pm2_restart_loop",
  "http_5xx",
  "ses_reputation",
  "disk_full",
  "tls_expiry",
  "deploy_failed",
  "webhook_failed",
  "email_queue_stuck",
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export type AlertSeverity = "warn" | "critical";

export const ALERT_LABELS: Record<AlertKind, string> = {
  pg_connections: "Postgres connections",
  pm2_restart_loop: "Restart loop",
  http_5xx: "5xx rate",
  ses_reputation: "SES reputation",
  disk_full: "Disk space",
  tls_expiry: "TLS certificate",
  deploy_failed: "Deploy",
  webhook_failed: "Inbound webhooks",
  email_queue_stuck: "Email queue",
};

/** Every threshold in one place, so the page can print the number it alerts on. */
export const ALERT_THRESHOLDS = {
  /** The plan's line: above 80 of the 100 slots. Critical at 90. */
  pgConnections: 80,
  pgConnectionsCritical: 90,
  /** Share of parsed requests in the access-log tail; ignored under 50 requests. */
  fiveXxPercent: 5,
  fiveXxCriticalPercent: 10,
  fiveXxMinRequests: 50,
  /** SES reviews an account at 5% bounces / 0.1% complaints. Warn at 80% of that. */
  bounceWarnPercent: 4,
  bounceCriticalPercent: 5,
  complaintWarnPercent: 0.08,
  complaintCriticalPercent: 0.1,
  sesMinDelivered: 20,
  diskPercent: 85,
  diskCriticalPercent: 95,
  tlsDays: 14,
  tlsCriticalDays: 3,
  /** An email row still "queued" this long after it was written: the send crashed mid-flight. */
  emailStuckMinutes: 15,
  emailStuckCount: 5,
} as const;

export type FiringAlert = {
  kind: AlertKind;
  key: string;
  severity: AlertSeverity;
  message: string;
  meta: Record<string, string | number | boolean | null>;
};

export type AlertReadings = {
  postgres: { serverTotal: number; maxConnections: number } | null;
  processes: Array<{ name: string | null; looping: boolean; restarts: number; unstableRestarts: number }> | null;
  traffic: { parsed: number; fiveXx: number } | null;
  email: { sent: number; bounced: number; complained: number } | null;
  /** Null when unreadable; `{ disk: null }` when the agent answered but found no mount. */
  disk: { disk: { mount: string; usedPercent: number } | null } | null;
  certificates: Array<{ domain: string; daysLeft: number | null; error: string | null }> | null;
  /** The newest finished deploy run, or `{ run: null }` when there is none yet. */
  deploy: { run: { id: number; conclusion: string | null; sha: string; url: string } | null } | null;
  /** Failed inbound deliveries, per source: every unreplayed one, plus the last 24 hours'. */
  webhooks: Array<{ source: string; failed: number }> | null;
  emailQueue: { stuck: number } | null;
};

export type AlertEvaluation = {
  firing: FiringAlert[];
  evaluated: Set<AlertKind>;
  /** More than `MAX_FIRING` fired. Nothing may auto-resolve on a pass that did not see everything. */
  truncated: boolean;
};

/** `kind:key` — the dedupe key, and the value of `PlatformAlert.openKey` while open. */
export function openKeyOf(alert: { kind: string; key: string }): string {
  return `${alert.kind}:${alert.key}`;
}

function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 10000) / 100 : 0;
}

/** Hard ceiling on what one evaluation can raise: a box with 400 failing domains is one problem, not 400. */
export const MAX_FIRING = 50;

export function evaluateAlerts(readings: AlertReadings): AlertEvaluation {
  const T = ALERT_THRESHOLDS;
  const firing: FiringAlert[] = [];
  const evaluated = new Set<AlertKind>();

  if (readings.postgres) {
    evaluated.add("pg_connections");
    const { serverTotal, maxConnections } = readings.postgres;
    if (serverTotal > T.pgConnections) {
      firing.push({
        kind: "pg_connections",
        key: "",
        severity: serverTotal >= T.pgConnectionsCritical ? "critical" : "warn",
        message: `Postgres has ${serverTotal} of ${maxConnections} connections open (alert above ${T.pgConnections}).`,
        meta: { serverTotal, maxConnections },
      });
    }
  }

  if (readings.processes) {
    evaluated.add("pm2_restart_loop");
    for (const row of readings.processes) {
      if (!row.looping) continue;
      const name = row.name ?? "unnamed";
      firing.push({
        kind: "pm2_restart_loop",
        key: name,
        severity: "critical",
        message: `pm2 process ${name} is in a restart loop (${row.unstableRestarts} unstable restarts, ${row.restarts} in all).`,
        meta: { restarts: row.restarts, unstableRestarts: row.unstableRestarts },
      });
    }
  }

  if (readings.traffic) {
    evaluated.add("http_5xx");
    const { parsed, fiveXx } = readings.traffic;
    const rate = percent(fiveXx, parsed);
    if (parsed >= T.fiveXxMinRequests && rate >= T.fiveXxPercent) {
      firing.push({
        kind: "http_5xx",
        key: "",
        severity: rate >= T.fiveXxCriticalPercent ? "critical" : "warn",
        message: `${rate}% of the last ${parsed} requests nginx served were 5xx (alert at ${T.fiveXxPercent}%).`,
        meta: { parsed, fiveXx, rate },
      });
    }
  }

  if (readings.email) {
    evaluated.add("ses_reputation");
    const { sent, bounced, complained } = readings.email;
    const delivered = sent + bounced + complained;
    if (delivered >= T.sesMinDelivered) {
      const bounceRate = percent(bounced, delivered);
      const complaintRate = percent(complained, delivered);
      if (bounceRate >= T.bounceWarnPercent) {
        firing.push({
          kind: "ses_reputation",
          key: "bounce",
          severity: bounceRate >= T.bounceCriticalPercent ? "critical" : "warn",
          message: `${bounceRate}% of the last 24 hours' email bounced (SES reviews accounts at ${T.bounceCriticalPercent}%).`,
          meta: { delivered, bounced, rate: bounceRate },
        });
      }
      if (complaintRate >= T.complaintWarnPercent) {
        firing.push({
          kind: "ses_reputation",
          key: "complaint",
          severity: complaintRate >= T.complaintCriticalPercent ? "critical" : "warn",
          message: `${complaintRate}% of the last 24 hours' email drew a complaint (SES reviews accounts at ${T.complaintCriticalPercent}%).`,
          meta: { delivered, complained, rate: complaintRate },
        });
      }
    }
  }

  if (readings.disk) {
    evaluated.add("disk_full");
    const disk = readings.disk.disk;
    if (disk && disk.usedPercent > T.diskPercent) {
      firing.push({
        kind: "disk_full",
        key: disk.mount,
        severity: disk.usedPercent >= T.diskCriticalPercent ? "critical" : "warn",
        message: `Disk ${disk.mount} is ${disk.usedPercent}% full (alert above ${T.diskPercent}%).`,
        meta: { usedPercent: disk.usedPercent },
      });
    }
  }

  if (readings.certificates) {
    evaluated.add("tls_expiry");
    for (const cert of readings.certificates) {
      if (cert.error) {
        firing.push({
          kind: "tls_expiry",
          key: cert.domain,
          severity: "warn",
          message: `The certificate for ${cert.domain} could not be read: ${cert.error}`,
          meta: { daysLeft: null },
        });
      } else if (cert.daysLeft != null && cert.daysLeft <= T.tlsDays) {
        firing.push({
          kind: "tls_expiry",
          key: cert.domain,
          severity: cert.daysLeft <= T.tlsCriticalDays ? "critical" : "warn",
          message:
            cert.daysLeft < 0
              ? `The certificate for ${cert.domain} expired ${-cert.daysLeft} days ago.`
              : `The certificate for ${cert.domain} expires in ${cert.daysLeft} days (alert at ${T.tlsDays}).`,
          meta: { daysLeft: cert.daysLeft },
        });
      }
    }
  }

  if (readings.deploy) {
    evaluated.add("deploy_failed");
    const run = readings.deploy.run;
    if (run && run.conclusion && run.conclusion !== "success" && run.conclusion !== "skipped" && run.conclusion !== "cancelled") {
      firing.push({
        kind: "deploy_failed",
        key: "",
        severity: "critical",
        message: `The latest deploy (${run.sha}) ended "${run.conclusion}". The site is still on the previous release.`,
        meta: { runId: run.id, url: run.url, sha: run.sha },
      });
    }
  }

  if (readings.webhooks) {
    evaluated.add("webhook_failed");
    for (const row of readings.webhooks) {
      if (row.failed <= 0) continue;
      firing.push({
        kind: "webhook_failed",
        key: row.source,
        severity: "critical",
        message: `${row.failed} signed ${row.source} webhook${row.failed === 1 ? "" : "s"} failed and not yet recovered. A payment or bounce may not have been recorded; replay from the webhook inbox.`,
        meta: { failed: row.failed },
      });
    }
  }

  if (readings.emailQueue) {
    evaluated.add("email_queue_stuck");
    const { stuck } = readings.emailQueue;
    if (stuck >= T.emailStuckCount) {
      firing.push({
        kind: "email_queue_stuck",
        key: "",
        severity: "warn",
        message: `${stuck} emails have sat "queued" for over ${T.emailStuckMinutes} minutes: their sends crashed before SES answered.`,
        meta: { stuck },
      });
    }
  }

  return { firing: firing.slice(0, MAX_FIRING), evaluated, truncated: firing.length > MAX_FIRING };
}
