/**
 * Run the app against the REAL database, through an SSH tunnel.
 *
 *   node scripts/dev-remote.mjs          # checks the tunnel, then starts Next + the backend
 *   node scripts/dev-remote.mjs --check  # just tells you whether the tunnel is up
 *
 * ## Why a tunnel and not a firewall rule
 *
 * Postgres on the VPS is firewalled to specific IP addresses. A home
 * broadband IP is not stable — this machine's changed between two sessions on
 * consecutive days — so every allow-list entry stops working without warning,
 * and the symptom is not "access denied". It is a TCP timeout, which surfaces
 * as "Can't reach database server", as a Google sign-in that fails with
 * `reason=server`, and as a seed script that hangs. All three look like
 * application bugs and none of them is.
 *
 * Port 22 is open. A tunnel rides that, so it keeps working whatever the IP
 * does, and it needs no change on the server.
 *
 * ## Why this script exists rather than an edit to .env
 *
 * `.env` holds the production `DATABASE_URL`, pointing at the VPS's public
 * address. Editing it to say `localhost` would work locally and would be a
 * live-outage-shaped mistake the first time it was committed or deployed.
 *
 * `.env.local` does not work either, and the reason is non-obvious:
 * `backend/src/config/env.ts` loads `.env` FIRST and then `.env.local` with
 * `override: false`, so a `DATABASE_URL` there loses to the one in `.env`.
 *
 * A process-level variable wins over both — dotenv never overwrites an
 * existing `process.env` key — so that is what this sets, for these two child
 * processes only. Nothing on disk changes.
 */
import { spawn } from "node:child_process";
import net from "node:net";
import process from "node:process";

// `.env` is not loaded for a bare `node` script the way it is for `next` —
// without this the script cannot see the production URL it is re-pointing.
import { config } from "dotenv";

config({ path: ".env" });

/** The local end of the tunnel. Deliberately not 5432, so it cannot be confused
 *  with a local Postgres you may also be running. */
const LOCAL_PORT = Number(process.env.TUNNEL_PORT ?? 5433);

const CHECK_ONLY = process.argv.includes("--check");

function reachable(port, host = "127.0.0.1", timeout = 4000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(timeout);
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
  });
}

/** The URL from .env, re-pointed at the local end of the tunnel. */
function tunnelledUrl() {
  const raw = process.env.DATABASE_URL;
  if (!raw) {
    throw new Error(
      "DATABASE_URL is not set. Run this from the repo root so .env is loaded, or export it yourself.",
    );
  }
  const url = new URL(raw);
  url.hostname = "127.0.0.1";
  url.port = String(LOCAL_PORT);
  return { url: url.toString(), host: new URL(raw).hostname, user: url.username, db: url.pathname.slice(1) };
}

async function main() {
  const { url, host, user, db } = tunnelledUrl();

  const up = await reachable(LOCAL_PORT);
  if (!up) {
    console.log(`\nThe tunnel is NOT up on 127.0.0.1:${LOCAL_PORT}.\n`);
    console.log("Open it in a second terminal and leave it running:\n");
    console.log(`  ssh -i ~/.ssh/<your-key>.pem -N -L ${LOCAL_PORT}:localhost:5432 <ssh-user>@${host}\n`);
    console.log("Then run this script again. Notes:");
    console.log("  - `-N` means 'no shell', just the forward. The terminal will look like it has hung.");
    console.log("     That is correct — it is holding the tunnel open.");
    console.log("  - The ssh user is whatever you use to log into that box (often `ubuntu` on AWS).");
    console.log(`  - It forwards to localhost:5432 ON THE SERVER, which is why the firewall is`);
    console.log("     irrelevant: Postgres only ever sees a local connection.\n");
    process.exitCode = 1;
    return;
  }

  console.log(`\nTunnel is up on 127.0.0.1:${LOCAL_PORT} -> ${host}:5432`);
  console.log(`Database: ${db} as ${user}\n`);

  if (CHECK_ONLY) return;

  console.log("Starting the backend (:4000) and Next (:3000) against the REAL database.");
  console.log("Nothing on disk is changed — DATABASE_URL is set for these two processes only.\n");

  const env = { ...process.env, DATABASE_URL: url };
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";

  const children = [
    spawn(npm, ["run", "backend:dev"], { env, stdio: "inherit", shell: process.platform === "win32" }),
    spawn(npm, ["run", "dev"], { env, stdio: "inherit", shell: process.platform === "win32" }),
  ];

  // One Ctrl-C stops both, rather than leaving an orphan holding port 3000 —
  // which is exactly the state that produces "Another next dev server is
  // already running" an hour later.
  const stop = () => {
    for (const child of children) child.kill("SIGINT");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
