# The platform agent

A read-only reader for the things the admin console cannot see from inside the
Next process: pm2's state and logs, nginx's logs, disk, and the TLS
certificates. One file, bare `node`, no dependencies, bound to `127.0.0.1`.

It is **not deployable from this repository**. The deploy ships the file, but
starting it, giving it a secret and pointing it at the right logs is a one-time
manual step on the VPS. Until that is done, `/admin/platform` says *"the VPS
agent is not configured"* and still shows Postgres, email and deploy history,
which do not need it.

## Why it exists at all

§10 decision 7: *"The VPS agent, not a log aggregator. One box, two processes.
Tail, grep and `pg_stat_statements` cover it in a few hundred lines."* This is
those lines. Do not grow it into a pipeline; if there is ever more than one box,
revisit the decision instead of extending this.

## Read-only by construction

- Every request is authorised by `src/lib/platform/agent-policy.mjs` — the same
  function the test suite exercises, imported rather than copied.
- A request with no shared secret, or the wrong one, gets `404`.
- Anything but `GET`/`HEAD` gets `405`, **even with a valid secret**.
- There is no write primitive in `agent.mjs`: no `writeFile`, no `unlink`, no
  `mkdir`, no shell. `src/lib/platform/__tests__/agent-auth.test.ts` reads the
  source and fails if one appears.
- The two child processes it runs (`pm2 jlist`, `df -Pk /`) have fixed argv and
  no shell. Nothing from the request reaches them.
- No path from a request reaches the filesystem. A log request names an app from
  the configured list and a stream from a two-value enum; the path is built on
  the server, so there is no traversal to defend against.

## Install

```bash
cd /home/ibgram/htdocs/www.ibgram.com

# 1. A secret, at least 24 characters. The agent refuses to start with less.
openssl rand -hex 24

# 2. Start it under the same pm2 that runs the app.
PLATFORM_AGENT_SECRET=<the secret> \
PLATFORM_AGENT_PORT=4310 \
PLATFORM_NGINX_ACCESS_LOG=/home/ibgram/logs/nginx/access.log \
PLATFORM_NGINX_ERROR_LOG=/home/ibgram/logs/nginx/error.log \
PLATFORM_TLS_CERTS=www.ibgram.com=/etc/letsencrypt/live/www.ibgram.com/fullchain.pem \
  pm2 start scripts/platform/agent.mjs --name ibgram-platform-agent

pm2 save
```

Then put the **same secret** in the app's `.env` and restart the app:

```ini
PLATFORM_AGENT_SECRET=<the same secret>
PLATFORM_AGENT_URL=http://127.0.0.1:4310
```

Check it:

```bash
curl -s -H "x-ibgram-agent-secret: <the secret>" http://127.0.0.1:4310/health
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4310/health          # 404
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  -H "x-ibgram-agent-secret: <the secret>" http://127.0.0.1:4310/health        # 405
```

## nginx

**Do not give this port a `location` block.** It is reached over loopback by the
Next process on the same box and must never be routable from the internet. The
bind address in `agent.mjs` is the literal `127.0.0.1` for the same reason.

## Environment

| Variable | Where | Default | Meaning |
|---|---|---|---|
| `PLATFORM_AGENT_SECRET` | agent **and** app | — | Shared secret, 24 characters minimum. Without it the agent refuses to start and the app shows "not configured". |
| `PLATFORM_AGENT_PORT` | agent | `4310` | Loopback port. |
| `PLATFORM_AGENT_URL` | app | `http://127.0.0.1:4310` | Where the app looks for the agent. |
| `PLATFORM_PM2_APPS` | agent and app | `ibgram-nextjs,ibgram-backend` | The apps whose logs may be read. A name not on this list has no readable path. |
| `PLATFORM_PM2_LOG_DIR` | agent | `~/.pm2/logs` | Where pm2 writes. |
| `PLATFORM_NGINX_ACCESS_LOG` | agent | `/home/ibgram/logs/nginx/access.log` | |
| `PLATFORM_NGINX_ERROR_LOG` | agent | `/home/ibgram/logs/nginx/error.log` | |
| `PLATFORM_TLS_CERTS` | agent | — | `domain=/path/fullchain.pem`, comma separated. |
| `PLATFORM_GITHUB_TOKEN` | app | — | Fine-grained token, read-only Actions scope. Without it the deploy table says so. |
| `PLATFORM_GITHUB_REPO` | app | `santoshnxtutors/IBGram` | |
| `PLATFORM_DEPLOY_WORKFLOW` | app | `deploy.yml` | |
| `SES_DAILY_QUOTA` | app | — | Typed from the SES console. There is no AWS SDK in this app, so the live quota cannot be fetched; the 24h send count is measured from this app's own send log either way. |

## Operations

| Op | Returns |
|---|---|
| `GET /health` | hostname, node version, uptime, load average, memory |
| `GET /processes` | `pm2 jlist`, reduced to status, restarts, uptime, CPU, memory |
| `GET /app-log?app=&stream=out\|error&lines=` | tail of a pm2 log |
| `GET /nginx-access?lines=` | tail of the nginx access log |
| `GET /nginx-error?lines=` | tail of the nginx error log |
| `GET /tls` | expiry per configured certificate |
| `GET /disk` | `df -Pk /` |

A tail is capped at 2,000 lines and 4 MB and is read by seeking to the end of
the file, never by reading it — a pm2 log on a busy box is large enough that
reading one is how an observability tool takes down the thing it observes.

A failing operation answers `200` with `{"data":{"error":"..."}}` so one dead
surface is one sentence on the page rather than "agent unreachable" across all
of them.
