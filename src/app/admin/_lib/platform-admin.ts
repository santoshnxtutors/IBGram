import "server-only";

import { z } from "zod";

import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { loadIntegration } from "@/lib/integrations/store";
import { AGENT_SECRET_HEADER, type AgentReadOp } from "@/lib/platform/agent-auth";
import { readS3Usage, readSesAccount, sesRegionOf, type S3Usage, type SesAccount } from "@/lib/platform/aws";
import {
  filterByLevel,
  filterByTime,
  redactEntry,
  redactLogText,
  regexRefusal,
  searchableText,
  textMatches,
  type AppLogEntry,
  type AppLogQuery,
} from "@/lib/platform/app-log";
import { pm2Apps, pm2LogFile, readAround, readTail, TAIL_BYTE_CAP, type LogRead } from "@/lib/platform/log-file";
import {
  parsePm2Lines,
  parsePm2Log,
  summariseAccessLog,
  type AccessSummary,
  type Pm2Entry,
} from "@/lib/platform/log-parser";
import { nextTickAt, PLATFORM_JOBS, TICK_MINUTES } from "@/lib/platform/jobs";
import { regexMatchIndexes } from "@/lib/platform/regex-worker";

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

  // Redacted like the app log viewer: nginx quotes the request line, reset tokens and all.
  const entries = parsePm2Log(answer.lines.join("\n"), "error").map((entry) => ({
    ...entry,
    message: redactLogText(entry.message),
    stack: entry.stack.map(redactLogText),
  }));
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

/* --------------------------------------------------------- app log viewer */

export type AppLogView = {
  file: string;
  size: number;
  /** Older bytes exist before the window that was read. */
  truncated: boolean;
  byteCap: number;
  /** Entries in the window, before any filter. */
  scanned: number;
  /** Entries left once the filters ran. */
  matched: number;
  /** Newest first, at most the cap. */
  entries: AppLogEntry[];
  /** A permalink that points past the end of the file: pm2 rotated or flushed it. */
  missingAt: boolean;
  /** A search that was refused or stopped. Nothing is shown rather than everything. */
  searchError: string | null;
};

/** An fs failure as a sentence, matched by its code. */
export function describeLogFailure(error: unknown, file: string): string {
  const code = errorCode(error);
  if (code === "ENOENT") {
    return `There is no log file at ${file}. On a development machine pm2 is not running, so there is nothing to read; on the server, check the app name and PLATFORM_PM2_LOG_DIR.`;
  }
  if (code === "EACCES" || code === "EPERM") {
    return `The app is not allowed to read ${file}. It has to run as the user that owns pm2's log directory, or PLATFORM_PM2_LOG_DIR has to point at a directory it can read.`;
  }
  return `${file} could not be read (${code ?? "unknown error"}: ${error instanceof Error ? error.message : String(error)}).`;
}

/**
 * One pm2 log, read from disk, redacted, then filtered.
 *
 * Redaction comes before the search on purpose — see `app-log.ts`. A permalink
 * (`query.at`) shows the window around one entry exactly as it is, filters
 * ignored, because the point of a permalink is the context.
 */
export async function loadAppLogView(query: AppLogQuery, cap: number = query.tail): Promise<Maybe<{ view: AppLogView }>> {
  const file = pm2LogFile(query.app, query.stream);
  if (!file) {
    return degraded(
      `"${query.app}" is not one of the pm2 apps this console reads. The list is PLATFORM_PM2_APPS: ${pm2Apps().join(", ")}.`,
    );
  }

  let read: LogRead | null;
  try {
    read = query.at != null ? await readAround(file, query.at) : await readTail(file);
  } catch (error) {
    return degraded(describeLogFailure(error, file));
  }

  const base = { file, byteCap: TAIL_BYTE_CAP, searchError: null };
  if (!read) {
    return {
      ok: true,
      view: { ...base, size: 0, truncated: false, scanned: 0, matched: 0, entries: [], missingAt: true },
    };
  }

  const parsed = parsePm2Lines(read.lines, query.stream === "error" ? "error" : "info").map(redactEntry);
  const shape = { ...base, size: read.size, truncated: read.start > 0, scanned: parsed.length, missingAt: false };

  if (query.at != null) {
    // Centred on the linked entry, not the newest `cap` of the window: 48 KB
    // after it is more than `cap` short lines, and that slice would leave the
    // entry itself out. The entry holding byte `at` is the last one starting at or before it.
    const at = query.at;
    const next = parsed.findIndex((entry) => entry.offset > at);
    const index = next === -1 ? parsed.length - 1 : Math.max(0, next - 1);
    const from = Math.max(0, Math.min(index - Math.floor(cap / 4), parsed.length - cap));
    return { ok: true, view: { ...shape, matched: parsed.length, entries: parsed.slice(from, from + cap).reverse() } };
  }

  let kept = filterByTime(filterByLevel(parsed, query.level), query.from, query.to);
  let searchError: string | null = null;

  if (query.q && query.mode === "regex") {
    const refusal = regexRefusal(query.q);
    const run = refusal ? null : await regexMatchIndexes(query.q, kept.map(searchableText));
    if (run?.ok) {
      const hits = new Set(run.hits);
      kept = kept.filter((_, index) => hits.has(index));
    } else {
      searchError = refusal ?? (run && !run.ok ? run.reason : "The search did not run.");
      kept = [];
    }
  } else if (query.q) {
    kept = textMatches(kept, query.q);
  }

  return {
    ok: true,
    view: { ...shape, searchError, matched: kept.length, entries: kept.slice(-cap).reverse() },
  };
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

/* ------------------------------------------------- postgres: the deep end */

export type SlowQuery = { query: string; calls: number; totalMs: number; meanMs: number; rows: number };
export type DeadTupleRow = { table: string; live: number; dead: number; deadPercent: number | null; lastAutovacuum: Date | null };
export type BlockedBackend = { pid: number; blockedBy: number[]; seconds: number | null };
export type LongTransaction = { pid: number; state: string | null; seconds: number; application: string | null };

export type StatementsReading =
  | { ok: true; schema: string; rows: SlowQuery[] }
  | { ok: false; reason: string; howTo: string[] };

export type PostgresDetail = {
  statements: StatementsReading;
  deadTuples: DeadTupleRow[];
  waitingLocks: number;
  blocked: BlockedBackend[];
  longTransactions: LongTransaction[];
};

export const SLOW_QUERY_CAP = 10;
export const DEAD_TUPLE_CAP = 10;
/** A transaction open longer than this is listed. Prisma's own interactive transactions time out at 5 s. */
export const LONG_TXN_SECONDS = 30;
const QUERY_TEXT_CAP = 300;

/** How to switch it on, in the order it has to happen. Shown instead of a failure. */
export const PG_STAT_STATEMENTS_HOW_TO = [
  "As a superuser, add pg_stat_statements to shared_preload_libraries in postgresql.conf (ALTER SYSTEM SET shared_preload_libraries = 'pg_stat_statements' keeps the change out of hand-edited files).",
  "Restart Postgres — the library only loads at start-up. Plan it: every app connection drops.",
  "In this database, run CREATE EXTENSION IF NOT EXISTS pg_stat_statements; then reload this page.",
];

type DetailRow = {
  statementsSchema: string | null;
  waitingLocks: number | null;
  deadTuples: Array<{ table: string; live: number; dead: number; lastAutovacuum: string | null }> | null;
  blocked: Array<{ pid: number; blockedBy: number[] | null; seconds: number | null }> | null;
  longTransactions: Array<{ pid: number; state: string | null; seconds: number; application: string | null }> | null;
};

type StatementRow = { query: string | null; calls: number | null; totalMs: number | null; meanMs: number | null; rows: number | null };

/**
 * The top of pg_stat_statements by total time, in the schema the extension
 * was installed into. Missing extension and missing preload are both answered
 * with how to enable it, not with an error.
 */
async function readStatements(schema: string | null): Promise<StatementsReading> {
  if (!schema) {
    return { ok: false, reason: "The pg_stat_statements extension is not installed in this database.", howTo: PG_STAT_STATEMENTS_HOW_TO };
  }
  // The schema name comes from pg_namespace, not from a request, and is still
  // checked before it is spliced in: an identifier cannot be a bind parameter.
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) {
    return { ok: false, reason: `pg_stat_statements is installed in a schema this page will not name ("${schema}").`, howTo: PG_STAT_STATEMENTS_HOW_TO };
  }

  const sql = (total: string, mean: string) => `
    SELECT query,
           calls::float8   AS "calls",
           ${total}::float8 AS "totalMs",
           ${mean}::float8  AS "meanMs",
           rows::float8    AS "rows"
      FROM "${schema}".pg_stat_statements
     WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
     ORDER BY ${total} DESC
     LIMIT ${SLOW_QUERY_CAP}`;

  let rows: StatementRow[];
  try {
    rows = await prisma.$queryRawUnsafe<StatementRow[]>(sql("total_exec_time", "mean_exec_time"));
  } catch (error) {
    const code = errorCode(error);
    if (code === "42703") {
      // Postgres 12 and older name the columns total_time / mean_time.
      try {
        rows = await prisma.$queryRawUnsafe<StatementRow[]>(sql("total_time", "mean_time"));
      } catch (retry) {
        return { ok: false, reason: describeDatabaseFailure(retry, "pg_stat_statements could not be read"), howTo: PG_STAT_STATEMENTS_HOW_TO };
      }
    } else if (code === "55000") {
      return {
        ok: false,
        reason: "The extension is installed but the library is not preloaded, so it has nothing to report.",
        howTo: PG_STAT_STATEMENTS_HOW_TO,
      };
    } else {
      return { ok: false, reason: describeDatabaseFailure(error, "pg_stat_statements could not be read"), howTo: PG_STAT_STATEMENTS_HOW_TO };
    }
  }

  return {
    ok: true,
    schema,
    rows: rows.map((row) => {
      // Constants are already $1 placeholders in pg_stat_statements; redaction
      // is the second belt for a literal that was never parameterised.
      const text = redactLogText((row.query ?? "").replace(/\s+/g, " ").trim());
      return {
        query: text.length > QUERY_TEXT_CAP ? `${text.slice(0, QUERY_TEXT_CAP)}…` : text,
        calls: row.calls ?? 0,
        totalMs: Math.round(row.totalMs ?? 0),
        meanMs: Math.round((row.meanMs ?? 0) * 100) / 100,
        rows: row.rows ?? 0,
      };
    }),
  };
}

/**
 * Slowest statements, dead tuples, waiting locks, blocked backends and long
 * transactions — two round trips, every one a SELECT on a statistics view.
 * No query text from pg_stat_activity: other sessions' SQL can carry values.
 */
export async function loadPostgresDetail(): Promise<Maybe<{ detail: PostgresDetail }>> {
  try {
    const rows = await prisma.$queryRaw<DetailRow[]>`
      SELECT
        (SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
          WHERE e.extname = 'pg_stat_statements')                                            AS "statementsSchema",
        (SELECT count(*)::int FROM pg_locks WHERE NOT granted)                                AS "waitingLocks",
        (SELECT coalesce(json_agg(t), '[]'::json) FROM (
           SELECT relname AS "table", n_live_tup::float8 AS "live", n_dead_tup::float8 AS "dead",
                  greatest(last_autovacuum, last_vacuum) AS "lastAutovacuum"
             FROM pg_stat_user_tables
            WHERE schemaname = current_schema()
            ORDER BY n_dead_tup DESC
            LIMIT ${DEAD_TUPLE_CAP}) t)                                                       AS "deadTuples",
        (SELECT coalesce(json_agg(b), '[]'::json) FROM (
           SELECT pid, pg_blocking_pids(pid) AS "blockedBy",
                  extract(epoch FROM now() - query_start)::int AS "seconds"
             FROM pg_stat_activity
            WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
            LIMIT 10) b)                                                                      AS "blocked",
        (SELECT coalesce(json_agg(l), '[]'::json) FROM (
           SELECT pid, state, extract(epoch FROM now() - xact_start)::int AS "seconds",
                  nullif(application_name, '') AS "application"
             FROM pg_stat_activity
            WHERE datname = current_database() AND xact_start IS NOT NULL AND pid <> pg_backend_pid()
              AND extract(epoch FROM now() - xact_start) > ${LONG_TXN_SECONDS}
            ORDER BY xact_start
            LIMIT 5) l)                                                                       AS "longTransactions"
    `;
    const row = rows[0];
    if (!row) return degraded("Postgres returned no statistics.");

    const statements = await readStatements(row.statementsSchema);

    return {
      ok: true,
      detail: {
        statements,
        waitingLocks: row.waitingLocks ?? 0,
        deadTuples: (row.deadTuples ?? []).map((table) => {
          const total = table.live + table.dead;
          const vacuumed = table.lastAutovacuum ? new Date(table.lastAutovacuum) : null;
          return {
            table: table.table,
            live: table.live,
            dead: table.dead,
            deadPercent: total > 0 ? Math.round((table.dead / total) * 1000) / 10 : null,
            lastAutovacuum: vacuumed && !Number.isNaN(vacuumed.getTime()) ? vacuumed : null,
          };
        }),
        blocked: (row.blocked ?? []).map((backend) => ({
          pid: backend.pid,
          blockedBy: backend.blockedBy ?? [],
          seconds: backend.seconds,
        })),
        longTransactions: row.longTransactions ?? [],
      },
    };
  } catch (error) {
    return degraded(describeDatabaseFailure(error, "Postgres detail could not be read"));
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

/* -------------------------------------------------------------------- AWS */

export type AwsUsage = {
  ses: SesAccount | null;
  sesRegion: string | null;
  sesProblem: string | null;
  s3: S3Usage | null;
  s3Problem: string | null;
};

export const NO_AWS_KEY =
  "No AWS key pair is stored and switched on. Save the Amazon S3 integration with an IAM key that has ses:GetAccount and s3:ListBucket, switch it on, and SES's live quota and the bucket's size appear here.";

/**
 * SES's own quota and the upload bucket's size, from AWS itself. The key is
 * the Amazon S3 integration's: SMTP credentials cannot sign an API call. Each
 * half fails on its own, so a key without ses:GetAccount still shows S3.
 */
export async function loadAwsUsage(): Promise<Maybe<{ aws: AwsUsage }>> {
  let s3: Awaited<ReturnType<typeof loadIntegration>>;
  let ses: Awaited<ReturnType<typeof loadIntegration>>;
  try {
    [s3, ses] = await Promise.all([loadIntegration("s3"), loadIntegration("ses")]);
  } catch (error) {
    return degraded(describeDatabaseFailure(error, "The stored AWS key could not be read"));
  }
  const key = {
    accessKeyId: s3?.secrets.accessKeyId?.trim() ?? "",
    secretAccessKey: s3?.secrets.secretAccessKey?.trim() ?? "",
  };
  if (!s3 || !key.accessKeyId || !key.secretAccessKey) return degraded(NO_AWS_KEY);

  const sesRegion = sesRegionOf(ses?.config.host ?? process.env.SMTP_HOST) ?? s3.config.region ?? null;
  const [sesResult, s3Result] = await Promise.allSettled([
    sesRegion ? readSesAccount(key, sesRegion) : Promise.reject(new Error("No SES region: set the SES integration's SMTP host.")),
    readS3Usage(key, s3.config.bucket ?? "", s3.config.region ?? "", process.env.PLATFORM_S3_USD_PER_GB_MONTH),
  ]);
  const problem = (result: PromiseSettledResult<unknown>) =>
    result.status === "fulfilled" ? null : result.reason instanceof Error ? result.reason.message : String(result.reason);

  return {
    ok: true,
    aws: {
      ses: sesResult.status === "fulfilled" ? sesResult.value : null,
      sesRegion,
      sesProblem: problem(sesResult),
      s3: s3Result.status === "fulfilled" ? s3Result.value : null,
      s3Problem: problem(s3Result),
    },
  };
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

/* ------------------------------------------------------- tick jobs & queues */

export type PlatformJobRow = {
  key: string;
  label: string;
  detail: string;
  href: string | null;
  pausable: boolean;
  runnable: boolean;
  paused: boolean;
  pausedAt: Date | null;
  lastStartedAt: Date | null;
  lastDurationMs: number | null;
  lastStatus: string | null;
  lastError: string | null;
  lastSummary: string | null;
  runCount: number;
  failCount: number;
  /** The next tick, or null while paused. */
  nextRunAt: Date | null;
};

/**
 * Every job the tick runs, with its last recorded run. Before migration 091
 * the registry is still listed — the jobs run either way — with `recorded`
 * false so the page can say why no run is shown.
 */
export async function loadPlatformJobs(
  now: Date = new Date(),
): Promise<Maybe<{ jobs: PlatformJobRow[]; recorded: boolean; tickMinutes: number }>> {
  const recorded = await tableReady("PlatformJob");
  let rows: Array<{
    key: string;
    paused: boolean;
    pausedAt: Date | null;
    lastStartedAt: Date | null;
    lastDurationMs: number | null;
    lastStatus: string | null;
    lastError: string | null;
    lastSummary: string | null;
    runCount: number;
    failCount: number;
  }> = [];

  if (recorded) {
    try {
      rows = await prisma.platformJob.findMany({
        where: { key: { in: PLATFORM_JOBS.map((job) => job.key) } },
        select: {
          key: true,
          paused: true,
          pausedAt: true,
          lastStartedAt: true,
          lastDurationMs: true,
          lastStatus: true,
          lastError: true,
          lastSummary: true,
          runCount: true,
          failCount: true,
        },
      });
    } catch (error) {
      return degraded(describeDatabaseFailure(error, "Job runs could not be read"));
    }
  }

  const byKey = new Map(rows.map((row) => [row.key, row]));
  const next = nextTickAt(now);

  return {
    ok: true,
    recorded,
    tickMinutes: TICK_MINUTES,
    jobs: PLATFORM_JOBS.map((job) => {
      const row = byKey.get(job.key);
      const paused = job.pausable && (row?.paused ?? false);
      return {
        key: job.key,
        label: job.label,
        detail: job.detail,
        href: job.href,
        pausable: job.pausable,
        runnable: job.run != null,
        paused,
        pausedAt: paused ? (row?.pausedAt ?? null) : null,
        lastStartedAt: row?.lastStartedAt ?? null,
        lastDurationMs: row?.lastDurationMs ?? null,
        lastStatus: row?.lastStatus ?? null,
        lastError: row?.lastError ?? null,
        lastSummary: row?.lastSummary ?? null,
        runCount: row?.runCount ?? 0,
        failCount: row?.failCount ?? 0,
        nextRunAt: paused ? null : next,
      };
    }),
  };
}

export type QueueSnapshot = {
  automation: { id: string; rule: string; status: string; startedAt: Date; finishedAt: Date | null } | null;
  generation: {
    id: string;
    jobType: string;
    status: string;
    createdAt: Date;
    startedAt: Date | null;
    completedAt: Date | null;
  } | null;
  /** Generator jobs not yet finished: the queue's depth. */
  generationWaiting: number;
};

/** The newest automation run and page-generation job, and how deep the generator queue is. */
export async function loadQueues(): Promise<Maybe<{ queues: QueueSnapshot }>> {
  try {
    const [automation, generation, generationWaiting] = await Promise.all([
      prisma.automationRun.findFirst({
        orderBy: { startedAt: "desc" },
        select: { id: true, status: true, startedAt: true, finishedAt: true, rule: { select: { name: true } } },
      }),
      prisma.pageGenerationJob.findFirst({
        orderBy: { createdAt: "desc" },
        select: { id: true, jobType: true, status: true, createdAt: true, startedAt: true, completedAt: true },
      }),
      prisma.pageGenerationJob.count({ where: { status: { in: ["pending", "running"] } } }),
    ]);
    return {
      ok: true,
      queues: {
        automation: automation
          ? {
              id: automation.id,
              rule: automation.rule.name,
              status: automation.status,
              startedAt: automation.startedAt,
              finishedAt: automation.finishedAt,
            }
          : null,
        generation,
        generationWaiting,
      },
    };
  } catch (error) {
    return degraded(describeDatabaseFailure(error, "Queues could not be read"));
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

/* ----------------------------------------------------------------- alerts */

export type PlatformAlertRow = {
  id: string;
  kind: string;
  key: string;
  severity: string;
  message: string;
  createdAt: Date;
  lastSeenAt: Date;
  resolvedAt: Date | null;
};

export const ALERT_LIST_CAP = 50;
export const RESOLVED_ALERT_CAP = 10;

const alertSelect = {
  id: true,
  kind: true,
  key: true,
  severity: true,
  message: true,
  createdAt: true,
  lastSeenAt: true,
  resolvedAt: true,
} as const;

/** Open alerts, newest first, and the last few that resolved. Gated on migration 090. */
export async function loadPlatformAlerts(): Promise<
  Maybe<{ open: PlatformAlertRow[]; recent: PlatformAlertRow[]; cap: number }>
> {
  if (!(await tableReady("PlatformAlert"))) {
    return degraded(
      "Alerts need migration 090 (database/migrations/phase15/090-e1-observability-platform-alerts.sql), which has not been applied to this database yet.",
    );
  }
  try {
    const [open, recent] = await Promise.all([
      prisma.platformAlert.findMany({
        where: { resolvedAt: null },
        orderBy: { createdAt: "desc" },
        take: ALERT_LIST_CAP,
        select: alertSelect,
      }),
      prisma.platformAlert.findMany({
        where: { resolvedAt: { not: null } },
        orderBy: { resolvedAt: "desc" },
        take: RESOLVED_ALERT_CAP,
        select: alertSelect,
      }),
    ]);
    return { ok: true, open, recent, cap: ALERT_LIST_CAP };
  } catch (error) {
    return degraded(describeDatabaseFailure(error, "Alerts could not be read"));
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

/**
 * Walks `cause`, because Prisma wraps the driver error that carries the
 * SQLSTATE. A failed raw query arrives as P2010 with Postgres's own code in
 * `meta.code`, and that is the one every caller here branches on.
 */
function errorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    const sqlState = (current as { meta?: { code?: unknown } }).meta?.code;
    if (code === "P2010" && typeof sqlState === "string") return sqlState;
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
  postgresDetail: Awaited<ReturnType<typeof loadPostgresDetail>>;
  traffic: Awaited<ReturnType<typeof loadWebTraffic>>;
  nginxErrors: Awaited<ReturnType<typeof loadNginxErrors>>;
  appErrors: Awaited<ReturnType<typeof loadAppErrors>>;
  disk: Awaited<ReturnType<typeof loadDisk>>;
  certificates: Awaited<ReturnType<typeof loadCertificates>>;
  email: Awaited<ReturnType<typeof loadEmailHealth>>;
  aws: Awaited<ReturnType<typeof loadAwsUsage>>;
  scheduled: Awaited<ReturnType<typeof loadScheduledWork>>;
  jobs: Awaited<ReturnType<typeof loadPlatformJobs>>;
  queues: Awaited<ReturnType<typeof loadQueues>>;
  deploys: Awaited<ReturnType<typeof loadDeploys>>;
  alerts: Awaited<ReturnType<typeof loadPlatformAlerts>>;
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
  const [
    processes,
    postgres,
    postgresDetail,
    traffic,
    nginxErrors,
    appErrors,
    disk,
    certificates,
    email,
    aws,
    scheduled,
    jobs,
    queues,
    deploys,
    alerts,
  ] = await Promise.all([
      loadProcesses(),
      loadPostgres(),
      loadPostgresDetail(),
      loadWebTraffic(),
      loadNginxErrors(),
      loadAppErrors(app),
      loadDisk(),
      loadCertificates(now),
      loadEmailHealth(now),
      loadAwsUsage(),
      loadScheduledWork(),
      loadPlatformJobs(now),
      loadQueues(),
      loadDeploys(),
      loadPlatformAlerts(),
    ]);

  return {
    generatedAt: now,
    apps: pm2Apps(),
    agentConfigured: agentConfig() != null,
    processes,
    postgres,
    postgresDetail,
    traffic,
    nginxErrors,
    appErrors,
    disk,
    certificates,
    email,
    aws,
    scheduled,
    jobs,
    queues,
    deploys,
    alerts,
  };
}
