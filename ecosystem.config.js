// PM2 ecosystem config for CloudPanel VPS deployment
// Used by: deploy/remote-deploy.sh (run by .github/workflows/deploy.yml)
// Server path: /home/ibgram/htdocs/www.ibgram.com/releases/<id>/ecosystem.config.js
//
// Ports are NOT hardcoded. They are read from environment variables so the
// CloudPanel "App Port" can change without editing this file:
//   APP_PORT      -> Next.js production port  (CloudPanel App Port, default 3005)
//   BACKEND_PORT  -> Express backend port     (default 4000)
// Local `npm run dev` is unaffected — it still uses Next.js default port 3000.

const APP_PORT = process.env.APP_PORT || "3005";
const BACKEND_PORT = process.env.BACKEND_PORT || "4000";

// Each deploy unpacks into its own releases/<id> folder and remote-deploy.sh
// starts PM2 from there with RELEASE_DIR set. Started by hand: this file's folder.
const RELEASE_DIR = process.env.RELEASE_DIR || __dirname;

// remote-deploy.sh starts the same apps under other names: "-standby" for the
// health check before a switch, "-2" for the second slot of DEPLOY_SLOTS=2.
const NAME_SUFFIX = process.env.PM2_NAME_SUFFIX || "";

// PM2 evaluates this file in the deploy shell, where the GitHub Actions deploy
// step has exported every runtime secret (DATABASE_URL, ADMIN_*, JWT_*, etc.).
// Spreading process.env guarantees the running Next.js + backend processes get
// those values — instead of relying on `pm2 --update-env` to propagate them,
// which was leaving DATABASE_URL unset at runtime and causing 500s.
const sharedEnv = { ...process.env };

// Heap budget for the Next.js server.
// Measured 2026-10-15 by importing the five content stores in a bare node
// process: india-cities +209MB, generated-pages +112MB, gurgaon-keywords +59MB,
// mumbai-seo +23MB, gurgaon-seo +14MB => 424MB heap / 542MB RSS before Next.js,
// React, Prisma or a single rendered response exist. The old 768M PM2 ceiling
// left ~226MB for all of that, so a crawl killed the process every few hundred
// requests. Re-measure with tmp/gsc-fix/heap-probe.mts after adding a store.
// Defaults suit a 4GB VPS; override with env vars if the box differs.
//   NEXT_HEAP_MB        -> V8 old-space cap (soft limit, triggers GC)
//   NEXT_MAX_MEMORY     -> PM2 RSS cap      (hard limit, triggers restart)
// Both are PER INSTANCE: NEXT_INSTANCES x NEXT_MAX_MEMORY must fit in RAM next
// to Postgres (same box) and the backend, or PM2 restarts become OOM kills.
// 2048/2560M was sized in October before the UAE and Saudi content and the
// admin console existed: on 7 Dec 2026 the server died at startup with "heap
// out of memory" under that cap. The content stores alone are ~413 MB of
// source, several GB once parsed.
const NEXT_HEAP_MB = process.env.NEXT_HEAP_MB || "5120";
const NEXT_MAX_MEMORY = process.env.NEXT_MAX_MEMORY || "5632M";

const count = (value) => Math.max(1, Number.parseInt(value || "1", 10) || 1);

// How many Next.js processes to run, on consecutive ports APP_PORT,
// APP_PORT+1, ... so nginx can balance them (deploy/nginx/ibgram.conf).
// Each is its own fork-mode app — see the FORK note below for why not cluster.
//
// Default 1. Before raising it, know what is per-process today:
//   - chat "online"/"typing" (src/lib/chat/presence.ts) is an in-memory map, so
//     two people on different instances never see each other's presence;
//   - revalidatePath/revalidateTag clear only the instance that ran them (Next
//     16 keeps the tags manifest in process memory), so other instances serve
//     the old copy of an ISR page until its own revalidate window (1h-24h)
//     lapses — an admin edit or a hidden tutor shows up unevenly;
//   - the admin login rate limit (admin-auth.ts) counts per instance.
// Postgres: each instance opens up to PRISMA_CONNECTION_LIMIT connections
// (src/lib/db.ts), and the server allows max_connections = 100 in total.
// docs/scaling.md has the full budget.
const NEXT_INSTANCES = count(process.env.NEXT_INSTANCES);

// Backend workers. The Express server keeps sessions in Postgres
// (resolveSession), so any worker can serve any request and PM2 cluster mode
// can share BACKEND_PORT. What is per-worker: express-rate-limit's in-memory
// store, so with N workers the login (AUTH_RATE_LIMIT_MAX) and signup
// (REGISTER_RATE_LIMIT_MAX) limits allow up to N times as many attempts per
// IP. Keep 1 unless the nginx limit_req zones are live (they are shared), or
// move the limiter to a shared store. Each worker opens its own Prisma pool of
// BACKEND_PRISMA_CONNECTION_LIMIT connections (deploy default 10).
// Cluster workers start from the PM2 daemon's own environment with this env
// on top, so a secret removed from GitHub can linger until the daemon itself
// restarts (`pm2 kill`, then deploy).
const BACKEND_INSTANCES = count(process.env.BACKEND_INSTANCES);

// Every Next.js port of this set. Each instance gets the whole list as
// NEXT_INSTANCE_PORTS, so an on-demand revalidation can reach all of them.
const NEXT_PORTS = Array.from({ length: NEXT_INSTANCES }, (_, index) => String(Number(APP_PORT) + index));

// Crash handling, both apps. Retry with a growing delay (PM2 caps it at 15 s)
// instead of giving up: with max_restarts 50 and a fixed 2 s delay, an app that
// cannot reach Postgres at boot used up its restarts in about two minutes, and
// PM2 then left it stopped until someone logged in.
const restartPolicy = {
  min_uptime: "30s",
  max_restarts: 1000,
  exp_backoff_restart_delay: 200,
};

// Next.js frontend — CloudPanel Nginx proxies www.ibgram.com -> localhost:APP_PORT
// IMPORTANT (FORK): Next.js must run in FORK mode. In cluster mode the `next`
// CLI does not bind the port, so the app appears "online" but nothing
// listens on APP_PORT (connection refused). More capacity therefore means more
// fork-mode apps on their own ports, not PM2 cluster instances.
const nextApp = (port, index) => {
  return {
    // The first keeps the historic name: PLATFORM_PM2_APPS, the platform agent
    // and `pm2 logs ibgram-nextjs` all look it up by this name.
    name: (index === 0 ? "ibgram-nextjs" : `ibgram-nextjs-${index + 1}`) + NAME_SUFFIX,
    script: "node_modules/next/dist/bin/next",
    // Loopback only: nginx is the one way in, so rate limits, the bot guard in
    // src/proxy.ts and the X-Real-IP it trusts cannot be skipped by hitting the port.
    args: `start --port ${port} --hostname 127.0.0.1`,
    cwd: RELEASE_DIR,
    exec_mode: "fork",
    instances: 1,
    autorestart: true,
    watch: false,
    // The bundle carries ~190MB of generated-page JSON/TS stores (gurgaon-seo,
    // india-cities, generated-pages, gurgaon-keywords, mumbai-seo). A sustained
    // crawl touches enough distinct routes to pull most of that into the heap,
    // so the old 768M ceiling had PM2 SIGKILL the server mid-crawl every few
    // hundred requests. Nginx answered 502 for the whole cold start, which is
    // what Search Console records as "Server error (5xx)" and why Googlebot
    // throttled back to "Crawled/Discovered - currently not indexed".
    // --max-old-space-size is set BELOW max_memory_restart on purpose: V8 then
    // runs a full GC and survives instead of PM2 killing a healthy process.
    max_memory_restart: NEXT_MAX_MEMORY,
    ...restartPolicy,
    // Next stops accepting connections the moment it gets SIGINT, then waits for
    // open requests. The threads SSE streams never finish on their own, so every
    // stop used to sit out the whole timeout with the port already closed: each
    // deploy switch and memory restart was an outage of kill_timeout + boot.
    // 3 s is still plenty for an ordinary request to complete.
    kill_timeout: 3000,
    env: {
      ...sharedEnv,
      NODE_ENV: "production",
      PORT: port,
      NODE_OPTIONS: `--max-old-space-size=${NEXT_HEAP_MB}`,
      NEXT_INSTANCE_PORTS: NEXT_PORTS.join(","),
      // Image resizing (sharp), gzip, file reads and DNS share libuv's pool,
      // 4 threads by default; a cold cache after a deploy queues on it.
      UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || "16",
    },
    // Logs go to PM2's default dir (~/.pm2/logs/), which the SSH/deploy user
    // owns and can write. The previous /home/ibgram/logs/ path was in a
    // different user's home and was not writable, so all logs were lost.
    log_date_format: "YYYY-MM-DD HH:mm:ss",
  };
};

module.exports = {
  apps: [
    ...NEXT_PORTS.map(nextApp),

    // Express backend API — CloudPanel Nginx proxies api.ibgram.com -> localhost:BACKEND_PORT
    {
      name: `ibgram-backend${NAME_SUFFIX}`,
      script: "backend/dist/server.js",
      cwd: RELEASE_DIR,
      // One worker stays in fork mode exactly as before; more share the port.
      exec_mode: BACKEND_INSTANCES > 1 ? "cluster" : "fork",
      instances: BACKEND_INSTANCES,
      autorestart: true,
      watch: false,
      max_memory_restart: "512M",
      ...restartPolicy,
      // The backend waits for open requests before it exits (server.ts), and
      // PM2's default 1.6 s cut off slow ones such as a payment verification.
      // It holds no long-lived connections, so this rarely delays a stop.
      kill_timeout: 15000,
      env: {
        ...sharedEnv,
        NODE_ENV: "production",
        PORT: BACKEND_PORT,
        // What backend/src/config/env.ts actually listens on.
        BACKEND_PORT,
      },
      // Default PM2 log dir (~/.pm2/logs/) — writable by the deploy user.
      log_date_format: "YYYY-MM-DD HH:mm:ss",
    },

    // The scheduler. Nothing else calls /api/automation/tick/, and that tick is
    // what closes overdue Studio rooms and fires scheduled rules. PM2 runs this
    // one-shot every 5 minutes (autorestart off: it exits after each call and
    // cron_restart starts it again). Only the unsuffixed set carries it, so the
    // standby check and slot b never run a second one. The secret stays in the
    // environment: it is not in args, so `pm2 list` and the logs never show it.
    // With DEPLOY_SLOTS=2 the live slot alternates, so it tries APP_PORT, then
    // APP_PORT+1. It reuses PORT = APP_PORT so remote-deploy.sh's wait_up works.
    ...(NAME_SUFFIX === ""
      ? [
          {
            name: "ibgram-tick",
            script: "sh",
            interpreter: "none",
            args: [
              "-c",
              'for p in "$APP_PORT" "$((APP_PORT + 1))"; do curl -fsS --max-time 120 -o /dev/null -X POST -H "Authorization: Bearer $AUTOMATION_TICK_SECRET" "http://127.0.0.1:$p/api/automation/tick/" && exit 0; done; exit 1',
            ],
            cwd: RELEASE_DIR,
            exec_mode: "fork",
            instances: 1,
            autorestart: false,
            cron_restart: "*/5 * * * *",
            watch: false,
            env: { ...sharedEnv, APP_PORT, PORT: APP_PORT },
            log_date_format: "YYYY-MM-DD HH:mm:ss",
          },
        ]
      : []),
  ],
};
