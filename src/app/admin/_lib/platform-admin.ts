import "server-only";

import { z } from "zod";

import { prisma } from "@/lib/db";
import { AGENT_SECRET_HEADER, type AgentReadOp } from "@/lib/platform/agent-auth";
import {
  parsePm2Log,
  summariseAccessLog,
  type AccessSummary,
  type Pm2Entry,
} from "@/lib/platform/log-parser";

/**
 * What the platform console reads, and how it degrades when it cannot.
 *
 * Three rules shape this file:
 *
 *   1. **Everything here is read-only.** `DATABASE_URL` is the live production
 *      database. There is no `pg_terminate_backend`, no `ALTER`, no write of
 *      any kind — the console reports on the box, it does not operate it.
 *      `scripts/db-conns.cjs` holds the one tool that can kill a session, and
 *      it is run by hand with an explicit flag.
 *   2. **Postgres has 100 connection slots and local orphans have starved a
 *      deploy before**, so this adds none: it uses the app's existing Prisma
 *      client, asks one question in one round trip, and the page does not poll.
 *      A console that opened its own pool to watch the pool would be the
 *      funniest possible outage.
 *   3. **An absent agent is a sentence, not an error.** The VPS agent is
 *      installed by hand and is not deployable from here, so every surface it
 *      feeds degrades to "agent not reachable" with the reason attached.
 */

/** Anything that can be missing, and why — rendered as a sentence, never a 500. */
export type Degraded = { ok: false; reason: string };
export type Loaded<T> = { ok: true } & T;
export type Maybe<T> = Loaded<T> | Degraded;

function degraded(reason: string): Degraded {
  return { ok: false, reason };
}

/* ------------------------------------------------------------------ agent */

const AGENT_TIMEOUT_MS = 2500;

/**
 * The agent's envelope. Validated rather than trusted: this arrives over a
 * socket, and a half-upgraded agent answering an older shape should degrade to
 * a sentence rather than throw inside a render.
 *
 * Every rule carries its own message — the bundled zod renders "Invalid input"
 * for any rule that does not.
 */
const agentEnvelope = z.object({
  ok: z.literal(true, { message: "The agent did not report success." }),
  op: z.string({ message: "The agent did not name the operation it answered." }),
  generatedAt: z.string({ message: "The agent did not stamp its answer." }),
  data: z.unknown(),
});

function agentConfig(): { url: string; secret: string } | null {
  const secret = process.env.PLATFORM_AGENT_SECRET?.trim();
  if (!secret) return null;
  return { url: process.env.PLATFORM_AGENT_URL?.trim() || "http://127.0.0.1:4310", secret };
}

/**
 * Ask the agent one question.
 *
 * Short timeout on purpose: a hung agent must not hold a page render open.
 */
async function askAgent(op: AgentReadOp, params: Record<string, string> = {}): Promise<Maybe<{ data: unknown }>> {
  const config = agentConfig();
  if (!config) {
    return degraded(
      "The VPS agent is not configured here. Set PLATFORM_AGENT_SECRET (and PLATFORM_AGENT_URL if it is not on the default port) — see scripts/platform/README.md.",
    );
  }

  try {
    const url = new URL(op, `${config.url.replace(/\/+$/, "")}/`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

    const response = await fetch(url, {
      headers: { [AGENT_SECRET_HEADER]: config.secret },
      cache: "no-store",
      signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
    });

    if (!response.ok) {
      return degraded(
        response.status === 404
          ? "The agent refused the request. Its shared secret does not match the one configured here."
          : `The agent answered ${response.status}.`,
      );
    }

    const parsed = agentEnvelope.safeParse(await response.json());
    if (!parsed.success) {
      return degraded(`The agent answered in an unexpected shape: ${parsed.error.issues[0]?.message ?? "unknown"}.`);
    }
    return { ok: true, data: parsed.data.data };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return degraded(
      `Agent not reachable at ${config.url} (${message}). It runs on the VPS only; install it with scripts/platform/README.md.`,
    );
  }
}

/** A per-op failure the agent reports in-band, so one dead surface is one sentence. */
const agentError = z.object({ error: z.string({ message: "The agent reported a failure with no message." }) });

/* -------------------------------------------------------------- processes */

const processesShape = z.object({
  processes: z.array(
    z.object({
      name: z.string({ message: "A process has no name." }).nullable(),
      pid: z.number({ message: "A process pid is not a number." }).nullable(),
      status: z.string({ message: "A process status is not text." }).nullable(),
      restarts: z.number({ message: "A restart count is not a number." }).default(0),
      unstableRestarts: z.number({ message: "An unstable-restart count is not a number." }).default(0),
      uptimeMs: z.number({ message: "An uptime is not a number." }).nullable(),
      cpu: z.number({ message: "A CPU reading is not a number." }).nullable(),
      memoryBytes: z.number({ message: "A memory reading is not a number." }).nullable(),
    }),
    { message: "The agent did not return a list of processes." },
  ),
});

export type ProcessRow = z.infer<typeof processesShape>["processes"][number] & {
  /** pm2 counts an unstable restart when a process dies inside its grace window. */
  looping: boolean;
};

export async function loadProcesses(): Promise<Maybe<{ processes: ProcessRow[] }>> {
  const answer = await askAgent("processes");
  if (!answer.ok) return answer;

  const failure = agentError.safeParse(answer.data);
  if (failure.success) return degraded(`pm2 could not be read: ${failure.data.error}`);

  const parsed = processesShape.safeParse(answer.data);
  if (!parsed.success) return degraded("The agent's process list did not parse.");

  return {
    ok: true,
    processes: parsed.data.processes.map((row) => ({
      ...row,
      // A restart loop is the signal; a total restart count is just history.
      looping: row.unstableRestarts > 0 || (row.uptimeMs != null && row.uptimeMs < 120_000 && row.restarts > 3),
    })),
  };
}

/* ------------------------------------------------------------------- logs */

const tailShape = z.object({
  file: z.string({ message: "The agent did not name the file it tailed." }),
  lines: z.array(z.string({ message: "A log line is not text." }), { message: "The agent returned no lines array." }),
  truncated: z.boolean({ message: "The agent did not say whether the tail was cut." }).default(false),
  bytes: z.number({ message: "The file size is not a number." }).default(0),
});

async function tail(op: AgentReadOp, params: Record<string, string>): Promise<Maybe<z.infer<typeof tailShape>>> {
  const answer = await askAgent(op, params);
  if (!answer.ok) return answer;

  const failure = agentError.safeParse(answer.data);
  if (failure.success) return degraded(failure.data.error);

  const parsed = tailShape.safeParse(answer.data);
  if (!parsed.success) return degraded("The agent's log tail did not parse.");
  return { ok: true, ...parsed.data };
}

export const NGINX_TAIL_LINES = 1000;
export const APP_TAIL_LINES = 400;

export type WebTraffic = AccessSummary & { file: string; truncated: boolean };

export async function loadWebTraffic(): Promise<Maybe<WebTraffic>> {
  const answer = await tail("nginx-access", { lines: String(NGINX_TAIL_LINES) });
  if (!answer.ok) return answer;
  return { ok: true, file: answer.file, truncated: answer.truncated, ...summariseAccessLog(answer.lines) };
}

export type AppLog = { file: string; truncated: boolean; entries: Pm2Entry[]; shown: number; cap: number };

const APP_LOG_CAP = 40;

/**
 * Any error stream, newest first.
 *
 * nginx's error log is not pm2's format, but the shape this parser recovers -
 * a stamped first line plus indented continuations - is the shape both write,
 * and the alternative is a second parser for the sake of one regex.
 */
async function errorLog(op: AgentReadOp, params: Record<string, string>): Promise<Maybe<AppLog>> {
  const answer = await tail(op, { ...params, lines: String(APP_TAIL_LINES) });
  if (!answer.ok) return answer;

  const entries = parsePm2Log(answer.lines.join("\n"), "error");
  return {
    ok: true,
    file: answer.file,
    truncated: answer.truncated,
    entries: entries.slice(-APP_LOG_CAP).reverse(),
    shown: Math.min(entries.length, APP_LOG_CAP),
    cap: APP_LOG_CAP,
  };
}

/** The error stream of the app process: the one log worth putting on a console. */
export function loadAppErrors(app: string): Promise<Maybe<AppLog>> {
  return errorLog("app-log", { app, stream: "error" });
}

export function loadNginxErrors(): Promise<Maybe<AppLog>> {
  return errorLog("nginx-error", {});
}

/* ------------------------------------------------------------- disk & TLS */

const diskShape = z.object({
  disk: z
    .object({
      mount: z.string({ message: "The mount point is not text." }),
      totalBytes: z.number({ message: "The disk total is not a number." }),
      usedBytes: z.number({ message: "The disk usage is not a number." }),
      usedPercent: z.number({ message: "The disk percentage is not a number." }),
    })
    .nullable(),
});

export type Disk = NonNullable<z.infer<typeof diskShape>["disk"]>;

export async function loadDisk(): Promise<Maybe<{ disk: Disk | null }>> {
  const answer = await askAgent("disk");
  if (!answer.ok) return answer;
  const parsed = diskShape.safeParse(answer.data);
  if (!parsed.success) return degraded("The agent could not read disk usage.");
  return { ok: true, disk: parsed.data.disk };
}

const tlsShape = z.object({
  certificates: z.array(
    z.object({
      domain: z.string({ message: "A certificate has no domain." }),
      subject: z.string({ message: "A certificate subject is not text." }).nullable(),
      expiresAt: z.string({ message: "A certificate expiry is not text." }).nullable(),
      error: z.string({ message: "A certificate error is not text." }).nullable(),
    }),
    { message: "The agent returned no certificate list." },
  ),
});

export type Certificate = { domain: string; expiresAt: Date | null; daysLeft: number | null; error: string | null };

export async function loadCertificates(now: Date = new Date()): Promise<Maybe<{ certificates: Certificate[] }>> {
  const answer = await askAgent("tls");
  if (!answer.ok) return answer;
  const parsed = tlsShape.safeParse(answer.data);
  if (!parsed.success) return degraded("The agent's certificate list did not parse.");

  return {
    ok: true,
    certificates: parsed.data.certificates.map((row) => {
      const expiresAt = row.expiresAt ? new Date(row.expiresAt) : null;
      const valid = expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null;
      return {
        domain: row.domain,
        expiresAt: valid,
        daysLeft: valid ? Math.floor((valid.getTime() - now.getTime()) / 86_400_000) : null,
        error: row.error,
      };
    }),
  };
}

/* --------------------------------------------------------------- postgres */

/**
 * The connection ceiling. Hard-coded as the documented value and compared
 * against what the server actually reports, because a console that silently
 * used a different number than the one in everybody's head would be worse than
 * no console. `scripts/db-conns.cjs` reads the same `max_connections`.
 */
export const DOCUMENTED_MAX_CONNECTIONS = 100;
/** The plan's alert line: connections above 80 of the 100. */
export const CONNECTION_ALERT_AT = 80;

export type PostgresStats = {
  maxConnections: number;
  serverTotal: number;
  total: number;
  active: number;
  idle: number;
  idleInTransaction: number;
  longestTxnSeconds: number | null;
  indexHitPercent: number | null;
  databaseSize: string;
  database: string;
  schema: string;
  serverVersion: string;
};

type PostgresRow = {
  maxConnections: number | null;
  serverTotal: number | null;
  total: number | null;
  active: number | null;
  idle: number | null;
  idleInTransaction: number | null;
  longestTxnSeconds: number | null;
  indexHitPercent: number | null;
  databaseSize: string | null;
  database: string | null;
  schema: string | null;
  serverVersion: string | null;
};

/**
 * One round trip, every value a SELECT.
 *
 * `pg_stat_activity` and `pg_settings` are readable by an ordinary role. A
 * non-superuser sees other backends' rows with their query text nulled, which
 * is why this counts states rather than reporting queries — the counts are
 * what the 100-slot ceiling is about, and they are accurate without elevation.
 */
export async function loadPostgres(): Promise<Maybe<{ stats: PostgresStats }>> {
  try {
    const rows = await prisma.$queryRaw<PostgresRow[]>`
      SELECT
        (SELECT setting::int FROM pg_settings WHERE name = 'max_connections')           AS "maxConnections",
        (SELECT count(*)::int FROM pg_stat_activity)                                    AS "serverTotal",
        count(*)::int                                                                   AS "total",
        (count(*) FILTER (WHERE state = 'active'))::int                                 AS "active",
        (count(*) FILTER (WHERE state = 'idle'))::int                                   AS "idle",
        (count(*) FILTER (WHERE state = 'idle in transaction'))::int                    AS "idleInTransaction",
        (SELECT max(extract(epoch FROM now() - xact_start))::int
           FROM pg_stat_activity
          WHERE datname = current_database() AND xact_start IS NOT NULL)                AS "longestTxnSeconds",
        (SELECT (round(100.0 * sum(idx_blks_hit) / nullif(sum(idx_blks_hit + idx_blks_read), 0), 2))::float8
           FROM pg_statio_user_indexes)                                                 AS "indexHitPercent",
        pg_size_pretty(pg_database_size(current_database()))                            AS "databaseSize",
        current_database()                                                              AS "database",
        current_schema()                                                                AS "schema",
        (SELECT setting FROM pg_settings WHERE name = 'server_version')                 AS "serverVersion"
      FROM pg_stat_activity
      WHERE datname = current_database()
    `;

    const row = rows[0];
    if (!row) return degraded("Postgres returned no statistics.");

    return {
      ok: true,
      stats: {
        maxConnections: row.maxConnections ?? DOCUMENTED_MAX_CONNECTIONS,
        serverTotal: row.serverTotal ?? 0,
        total: row.total ?? 0,
        active: row.active ?? 0,
        idle: row.idle ?? 0,
        idleInTransaction: row.idleInTransaction ?? 0,
        longestTxnSeconds: row.longestTxnSeconds,
        indexHitPercent: row.indexHitPercent,
        databaseSize: row.databaseSize ?? "unknown",
        database: row.database ?? "unknown",
        schema: row.schema ?? "unknown",
        serverVersion: row.serverVersion ?? "unknown",
      },
    };
  } catch (error) {
    return degraded(describeDatabaseFailure(error, "Postgres statistics could not be read"));
  }
}

/* ------------------------------------------------------------------ email */

/** SES suspends a sender above these. Shown next to the live numbers. */
export const SES_BOUNCE_LIMIT = 5;
export const SES_COMPLAINT_LIMIT = 0.1;

export type EmailHealth = {
  windowHours: number;
  sent: number;
  bounced: number;
  complained: number;
  failed: number;
  suppressedSends: number;
  bouncePercent: number | null;
  complaintPercent: number | null;
  activeSuppressions: number;
  /** SES's own quota, when somebody has typed it in. There is no AWS SDK here. */
  dailyQuota: number | null;
};

const EMAIL_WINDOW_HOURS = 24;

export async function loadEmailHealth(now: Date = new Date()): Promise<Maybe<{ email: EmailHealth }>> {
  const since = new Date(now.getTime() - EMAIL_WINDOW_HOURS * 3_600_000);
  try {
    const [byStatus, activeSuppressions] = await Promise.all([
      prisma.outboundMessage.groupBy({
        by: ["status"],
        where: { channel: "email", createdAt: { gte: since } },
        _count: { _all: true },
      }),
      prisma.emailSuppression.count({ where: { releasedAt: null } }),
    ]);

    const count = (status: string) =>
      byStatus.find((row) => row.status === status)?._count._all ?? 0;

    const sent = count("sent");
    const bounced = count("bounced");
    const complained = count("complained");
    // The denominator is what SES saw, which is deliveries plus the two
    // reputation events — not everything the row table holds. A throttled or
    // dry-run message never reached SES and must not dilute the rate.
    const delivered = sent + bounced + complained;

    const quota = Number(process.env.SES_DAILY_QUOTA ?? "");

    return {
      ok: true,
      email: {
        windowHours: EMAIL_WINDOW_HOURS,
        sent,
        bounced,
        complained,
        failed: count("failed"),
        suppressedSends: count("suppressed") + count("throttled"),
        bouncePercent: delivered > 0 ? Math.round((bounced / delivered) * 10000) / 100 : null,
        complaintPercent: delivered > 0 ? Math.round((complained / delivered) * 10000) / 100 : null,
        activeSuppressions,
        dailyQuota: Number.isFinite(quota) && quota > 0 ? quota : null,
      },
    };
  } catch (error) {
    return degraded(describeDatabaseFailure(error, "Email health could not be read"));
  }
}

/* -------------------------------------------------------- scheduled work */

export type ScheduledJob = {
  id: string;
  name: string;
  cadence: string;
  active: boolean;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  lastError: string | null;
};

export const SCHEDULED_CAP = 25;

export async function loadScheduledWork(): Promise<Maybe<{ jobs: ScheduledJob[]; total: number; cap: number }>> {
  try {
    const [rows, total] = await Promise.all([
      prisma.scheduledReport.findMany({
        orderBy: [{ active: "desc" }, { nextRunAt: "asc" }],
        take: SCHEDULED_CAP,
        select: {
          id: true,
          name: true,
          cadence: true,
          active: true,
          lastRunAt: true,
          nextRunAt: true,
          lastError: true,
        },
      }),
      prisma.scheduledReport.count(),
    ]);
    return { ok: true, jobs: rows, total, cap: SCHEDULED_CAP };
  } catch (error) {
    return degraded(describeDatabaseFailure(error, "Scheduled work could not be read"));
  }
}

/* ----------------------------------------------------------------- deploys */

const workflowRuns = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number({ message: "A run has no numeric id." }),
      name: z.string({ message: "A run has no name." }).nullable().default(null),
      status: z.string({ message: "A run has no status." }).nullable().default(null),
      conclusion: z.string({ message: "A run conclusion is not text." }).nullable().default(null),
      head_sha: z.string({ message: "A run has no commit sha." }),
      head_branch: z.string({ message: "A run branch is not text." }).nullable().default(null),
      run_started_at: z.string({ message: "A run start time is not text." }).nullable().default(null),
      updated_at: z.string({ message: "A run update time is not text." }).nullable().default(null),
      html_url: z.string({ message: "A run has no URL." }),
      actor: z
        .object({ login: z.string({ message: "An actor login is not text." }) })
        .nullable()
        .default(null),
    }),
    { message: "GitHub returned no workflow_runs array." },
  ),
});

export type DeployRun = {
  id: number;
  status: string;
  conclusion: string | null;
  sha: string;
  branch: string | null;
  actor: string | null;
  startedAt: Date | null;
  durationMs: number | null;
  url: string;
};

export const DEPLOY_CAP = 10;

/**
 * Deploy history straight from the GitHub Actions API.
 *
 * No `DeployRecord` table and no webhook: the history already exists upstream,
 * and a mirror of it would be one more thing to migrate, backfill and keep in
 * step. Unconfigured, this is a sentence rather than an empty table.
 */
export async function loadDeploys(): Promise<Maybe<{ runs: DeployRun[]; repo: string; cap: number }>> {
  const token = process.env.PLATFORM_GITHUB_TOKEN?.trim();
  const repo = process.env.PLATFORM_GITHUB_REPO?.trim() || "santoshnxtutors/IBGram";
  const workflow = process.env.PLATFORM_DEPLOY_WORKFLOW?.trim() || "deploy.yml";

  if (!token) {
    return degraded(
      "Deploy history needs a GitHub token. Set PLATFORM_GITHUB_TOKEN to a fine-grained token with read-only Actions access to this repository.",
    );
  }

  try {
    const response = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?per_page=${DEPLOY_CAP}`,
      {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
      },
    );

    if (!response.ok) {
      return degraded(
        response.status === 404
          ? `GitHub has no workflow "${workflow}" in ${repo}, or the token cannot see it.`
          : `GitHub answered ${response.status}.`,
      );
    }

    const parsed = workflowRuns.safeParse(await response.json());
    if (!parsed.success) return degraded("GitHub answered in an unexpected shape.");

    return {
      ok: true,
      repo,
      cap: DEPLOY_CAP,
      runs: parsed.data.workflow_runs.map((run) => {
        const startedAt = run.run_started_at ? new Date(run.run_started_at) : null;
        const finishedAt = run.updated_at ? new Date(run.updated_at) : null;
        return {
          id: run.id,
          status: run.status ?? "unknown",
          conclusion: run.conclusion,
          sha: run.head_sha.slice(0, 7),
          branch: run.head_branch,
          actor: run.actor?.login ?? null,
          startedAt,
          durationMs:
            startedAt && finishedAt && finishedAt > startedAt ? finishedAt.getTime() - startedAt.getTime() : null,
          url: run.html_url,
        };
      }),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return degraded(`GitHub could not be reached (${message}).`);
  }
}

/* ----------------------------------------------------------------- shared */

/**
 * Turn a Prisma failure into a sentence, matched **by code** so a missing table
 * or column reads as "the migration has not run" rather than as a 500.
 *
 * Never matched on message text: the text changes between Prisma versions, and
 * a predicate that drifts turns a genuine outage into a reassuring sentence.
 */
export function describeDatabaseFailure(error: unknown, prefix: string): string {
  const code = errorCode(error);
  if (code === "P2021" || code === "42P01") {
    return `${prefix}: the table does not exist in this database. The migration has not run here yet.`;
  }
  if (code === "P2022" || code === "42703") {
    return `${prefix}: a column this page reads does not exist yet. The migration has not run here yet.`;
  }
  return `${prefix}: ${error instanceof Error ? error.message : String(error)}`;
}

/** Walks `cause`, because Prisma wraps the driver error that carries the SQLSTATE. */
function errorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    const next = (current as { cause?: unknown }).cause;
    if (next === current) break;
    current = next;
  }
  return null;
}

/* --------------------------------------------------------------- snapshot */

export type PlatformSnapshot = {
  generatedAt: Date;
  apps: string[];
  agentConfigured: boolean;
  processes: Awaited<ReturnType<typeof loadProcesses>>;
  postgres: Awaited<ReturnType<typeof loadPostgres>>;
  traffic: Awaited<ReturnType<typeof loadWebTraffic>>;
  nginxErrors: Awaited<ReturnType<typeof loadNginxErrors>>;
  appErrors: Awaited<ReturnType<typeof loadAppErrors>>;
  disk: Awaited<ReturnType<typeof loadDisk>>;
  certificates: Awaited<ReturnType<typeof loadCertificates>>;
  email: Awaited<ReturnType<typeof loadEmailHealth>>;
  scheduled: Awaited<ReturnType<typeof loadScheduledWork>>;
  deploys: Awaited<ReturnType<typeof loadDeploys>>;
};

/** The app whose error stream the console shows. */
export function primaryApp(): string {
  return (process.env.PLATFORM_PM2_APPS?.split(",")[0] ?? "ibgram-nextjs").trim() || "ibgram-nextjs";
}

/**
 * Everything the page shows, gathered in parallel.
 *
 * `Promise.all` and not `allSettled`: each loader already returns its own
 * failure rather than throwing, so a rejection here would be a bug worth
 * seeing rather than a surface worth hiding.
 */
export async function loadPlatformSnapshot(now: Date = new Date()): Promise<PlatformSnapshot> {
  const app = primaryApp();
  const [processes, postgres, traffic, nginxErrors, appErrors, disk, certificates, email, scheduled, deploys] =
    await Promise.all([
      loadProcesses(),
      loadPostgres(),
      loadWebTraffic(),
      loadNginxErrors(),
      loadAppErrors(app),
      loadDisk(),
      loadCertificates(now),
      loadEmailHealth(now),
      loadScheduledWork(),
      loadDeploys(),
    ]);

  return {
    generatedAt: now,
    apps: (process.env.PLATFORM_PM2_APPS?.split(",") ?? ["ibgram-nextjs", "ibgram-backend"])
      .map((name) => name.trim())
      .filter(Boolean),
    agentConfigured: agentConfig() != null,
    processes,
    postgres,
    traffic,
    nginxErrors,
    appErrors,
    disk,
    certificates,
    email,
    scheduled,
    deploys,
  };
}
