#!/usr/bin/env node
/**
 * The platform agent. One file, bare `node`, no dependencies, 127.0.0.1 only.
 *
 * It exists because the things worth watching on this box - pm2's logs, nginx's
 * logs, the TLS certificate, disk - live on the filesystem of the production
 * server, and the Next app has no business reading them directly. Decision 7 of
 * the plan is explicit: "The VPS agent, not a log aggregator. One box, two
 * processes. Tail, grep and pg_stat_statements cover it in a few hundred lines."
 * This is those lines. It is not a log pipeline and must not become one.
 *
 * It is read-only by construction, not by convention:
 *
 *   - every request goes through `authorizeAgentRequest` from
 *     `src/lib/platform/agent-policy.mjs` - the same function the test suite
 *     exercises, imported, not copied;
 *   - there is no write primitive in this file. No writeFile, no unlink, no
 *     mkdir, no shell. `src/lib/platform/__tests__/agent-auth.test.ts` reads
 *     this source and fails if one appears;
 *   - the two child processes it does run have fixed argv and no shell, and
 *     nothing from the request reaches them;
 *   - no path from the request reaches the filesystem. A log request names an
 *     app from a configured list and a stream from an enum; the path is built
 *     here, so there is no traversal to defend against.
 *
 * Install: see scripts/platform/README.md.
 */
import { createServer } from "node:http";
import { open, readFile, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { X509Certificate } from "node:crypto";
import os from "node:os";
import path from "node:path";

import {
  AGENT_MIN_SECRET_LENGTH,
  AGENT_SECRET_HEADER,
  authorizeAgentRequest,
} from "../../src/lib/platform/agent-policy.mjs";

const run = promisify(execFile);

const PORT = Number(process.env.PLATFORM_AGENT_PORT || 4310);
const SECRET = (process.env.PLATFORM_AGENT_SECRET || "").trim();
const PM2_LOG_DIR = process.env.PLATFORM_PM2_LOG_DIR || path.join(os.homedir(), ".pm2", "logs");
const APPS = (process.env.PLATFORM_PM2_APPS || "ibgram-nextjs,ibgram-backend")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
const NGINX_ACCESS_LOG = process.env.PLATFORM_NGINX_ACCESS_LOG || "/home/ibgram/logs/nginx/access.log";
const NGINX_ERROR_LOG = process.env.PLATFORM_NGINX_ERROR_LOG || "/home/ibgram/logs/nginx/error.log";
/** `domain=/etc/letsencrypt/live/domain/fullchain.pem,...` */
const TLS_CERTS = (process.env.PLATFORM_TLS_CERTS || "")
  .split(",")
  .map((pair) => pair.trim())
  .filter(Boolean)
  .map((pair) => {
    const at = pair.indexOf("=");
    return at === -1 ? null : { domain: pair.slice(0, at).trim(), file: pair.slice(at + 1).trim() };
  })
  .filter(Boolean);

/** Hard ceilings. A tail is a tail; the console is not a log store. */
const MAX_LINES = 2000;
const MAX_BYTES = 4 * 1024 * 1024;
const EXEC_TIMEOUT_MS = 5000;

/**
 * The last `lines` lines of a file, without shelling out and without reading
 * the file.
 *
 * A pm2 log on a busy box is hundreds of megabytes; `readFile` on one is how
 * an observability tool takes down the thing it is observing. This seeks to
 * the end, reads a bounded window, and drops the leading partial line.
 */
async function tailFile(file, lines) {
  const wanted = Math.min(Math.max(Number(lines) || 200, 1), MAX_LINES);
  let handle;
  try {
    const info = await stat(file);
    const length = Math.min(info.size, MAX_BYTES);
    const start = info.size - length;
    handle = await open(file, "r");
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    const text = buffer.toString("utf8");
    const all = text.split(/\r?\n/);
    // The first line is a fragment whenever the window did not start at byte 0.
    if (start > 0 && all.length > 1) all.shift();
    const kept = all.filter((line) => line.length > 0).slice(-wanted);
    return { file, lines: kept, truncated: info.size > length || all.length > kept.length, bytes: info.size };
  } finally {
    await handle?.close();
  }
}

function logPathFor(app, stream) {
  // `app` must be one of the configured names and `stream` one of two literals,
  // so nothing from the request is interpolated into a path.
  if (!APPS.includes(app)) return null;
  if (stream !== "out" && stream !== "error") return null;
  return path.join(PM2_LOG_DIR, `${app}-${stream}.log`);
}

async function readProcesses() {
  // Fixed argv, no shell, bounded time. `jlist` is pm2's read-only dump.
  const { stdout } = await run("pm2", ["jlist"], { timeout: EXEC_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 });
  const parsed = JSON.parse(stdout);
  if (!Array.isArray(parsed)) return [];
  return parsed.map((entry) => ({
    name: entry?.name ?? null,
    pid: entry?.pid ?? null,
    status: entry?.pm2_env?.status ?? null,
    restarts: entry?.pm2_env?.restart_time ?? 0,
    unstableRestarts: entry?.pm2_env?.unstable_restarts ?? 0,
    uptimeMs: entry?.pm2_env?.pm_uptime ? Date.now() - entry.pm2_env.pm_uptime : null,
    cpu: entry?.monit?.cpu ?? null,
    memoryBytes: entry?.monit?.memory ?? null,
    execMode: entry?.pm2_env?.exec_mode ?? null,
    instances: entry?.pm2_env?.instances ?? null,
  }));
}

async function readDisk() {
  // -P for the portable single-line format, -k for kibibytes. Fixed argv.
  const { stdout } = await run("df", ["-Pk", "/"], { timeout: EXEC_TIMEOUT_MS });
  const row = stdout.trim().split(/\r?\n/).at(-1) ?? "";
  const cells = row.split(/\s+/);
  const totalKb = Number(cells[1]);
  const usedKb = Number(cells[2]);
  if (!Number.isFinite(totalKb) || !Number.isFinite(usedKb) || totalKb <= 0) return null;
  return {
    mount: cells[5] ?? "/",
    totalBytes: totalKb * 1024,
    usedBytes: usedKb * 1024,
    usedPercent: Math.round((usedKb / totalKb) * 1000) / 10,
  };
}

async function readTls() {
  const out = [];
  for (const cert of TLS_CERTS) {
    try {
      const pem = await readFile(cert.file, "utf8");
      const parsed = new X509Certificate(pem);
      const expiresAt = new Date(parsed.validTo);
      out.push({
        domain: cert.domain,
        subject: parsed.subject ?? null,
        expiresAt: Number.isNaN(expiresAt.getTime()) ? null : expiresAt.toISOString(),
        error: null,
      });
    } catch (error) {
      // One unreadable certificate must not hide the others.
      out.push({ domain: cert.domain, subject: null, expiresAt: null, error: String(error?.message ?? error) });
    }
  }
  return out;
}

async function handle(op, params) {
  switch (op) {
    case "health":
      return {
        hostname: os.hostname(),
        node: process.version,
        uptimeSeconds: Math.round(os.uptime()),
        loadAverage: os.loadavg(),
        totalMemoryBytes: os.totalmem(),
        freeMemoryBytes: os.freemem(),
        apps: APPS,
        pm2LogDir: PM2_LOG_DIR,
      };
    case "processes":
      return { processes: await readProcesses() };
    case "app-log": {
      const file = logPathFor(params.get("app") ?? APPS[0], params.get("stream") ?? "out");
      if (!file) return { error: "Unknown app or stream.", lines: [] };
      return tailFile(file, params.get("lines"));
    }
    case "nginx-access":
      return tailFile(NGINX_ACCESS_LOG, params.get("lines"));
    case "nginx-error":
      return tailFile(NGINX_ERROR_LOG, params.get("lines"));
    case "tls":
      return { certificates: await readTls() };
    case "disk":
      return { disk: await readDisk() };
    /* c8 ignore next 2 -- unreachable: the policy allow-list is the switch's domain. */
    default:
      return { error: "Not found." };
  }
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

if (SECRET.length < AGENT_MIN_SECRET_LENGTH) {
  console.error(
    `platform-agent: refusing to start. PLATFORM_AGENT_SECRET must be at least ${AGENT_MIN_SECRET_LENGTH} characters.`,
  );
  process.exit(1);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const decision = authorizeAgentRequest({
    method: req.method,
    op: url.pathname.replace(/^\/+|\/+$/g, ""),
    secret: req.headers[AGENT_SECRET_HEADER],
    expectedSecret: SECRET,
  });

  if (!decision.ok) {
    send(res, decision.status, { ok: false, error: decision.detail, reason: decision.reason });
    return;
  }

  try {
    const data = await handle(decision.op, url.searchParams);
    send(res, 200, { ok: true, op: decision.op, generatedAt: new Date().toISOString(), data });
  } catch (error) {
    // The console degrades on a failed op; it must not degrade on a dead agent,
    // so one broken surface answers 200-with-an-error rather than killing the
    // process or returning a 500 that reads as "agent unreachable".
    send(res, 200, {
      ok: true,
      op: decision.op,
      generatedAt: new Date().toISOString(),
      data: { error: String(error?.message ?? error) },
    });
  }
});

// Loopback only. Not a default that a config edit can widen: the bind address
// is a literal, and nginx must never be given a location block for this port.
server.listen(PORT, "127.0.0.1", () => {
  console.log(`platform-agent listening on 127.0.0.1:${PORT} (read-only)`);
});
