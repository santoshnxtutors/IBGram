import { createServer, type Server } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";

/**
 * `tunnel.py` decides whether the database tunnel is alive. Both of its
 * answers have a wrong version that looks right, and this pins them.
 *
 * 1. **Health must not be "is the port open".** ssh binds 5433 the moment it
 *    starts and keeps it bound after the far end dies, so a port check calls
 *    a dead tunnel healthy — then every query hangs until it times out. That
 *    is the precise failure the script was written to end, so it must not be
 *    the thing it tests for. It speaks Postgres instead.
 *
 * 2. **`port_bound` must not be a bind test.** It was, and it was inverted on
 *    Windows for the entire life of the first draft: `SO_REUSEADDR` there
 *    means "bind even if something is actively listening", not "reuse a
 *    TIME_WAIT address", so the bind always succeeded and the function always
 *    said "nothing is listening" — including for the stuck tunnel it exists
 *    to detect. Caught by running it against a socket that was demonstrably
 *    bound.
 *
 * Driven through the real script rather than a reimplementation, because a
 * copy of the logic here would pass while the script stayed broken.
 */

const SCRIPT = path.join(process.cwd(), "tunnel.py");

// tunnel.py is a local-machine helper and is git-ignored, so a clean checkout (CI)
// does not have it. These tests only make sense where it exists.
const describe = existsSync(SCRIPT) ? baseDescribe : baseDescribe.skip;

/**
 * Call one of tunnel.py's functions and get a boolean back.
 *
 * ASYNC, and that is not a style choice. The fake servers below live in this
 * same thread, so their `data` handlers only run when the event loop is free.
 * `spawnSync` blocks it, so Python would connect, send SSLRequest, and wait
 * for a reply that could not be written until Python exited — a deadlock that
 * showed up as "the fake PostgreSQL never answers" and looked like a bug in
 * the probe rather than in the test.
 */
function probe(fn: "postgres_answers" | "port_bound", port: number, timeout = 2): Promise<boolean> {
  const code = [
    "import importlib.util, sys",
    `spec = importlib.util.spec_from_file_location('tunnel', r'${SCRIPT}')`,
    "t = importlib.util.module_from_spec(spec); spec.loader.exec_module(t)",
    fn === "postgres_answers"
      ? `print(t.postgres_answers(port=${port}, timeout=${timeout}))`
      : `print(t.port_bound(port=${port}))`,
  ].join("\n");

  return new Promise((resolve, reject) => {
    const child = spawn("python", ["-I", "-c", code], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.once("error", reject);
    child.once("close", (status) => {
      if (status !== 0) reject(new Error(`tunnel.py probe failed: ${err || out}`));
      else resolve(out.trim().endsWith("True"));
    });
  });
}

/** A socket that accepts a connection and then says nothing: a half-dead tunnel. */
function silentServer(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(() => {
      /* accept, then never write. This is what a stuck forward looks like. */
    });
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

/** A socket that answers SSLRequest the way PostgreSQL does. */
function fakePostgres(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      socket.once("data", () => socket.write(Buffer.from("N")));
    });
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

const SILENT_PORT = 59_971;
const PG_PORT = 59_972;
const CLOSED_PORT = 59_973;

let silent: Server;
let pg: Server;

beforeAll(async () => {
  silent = await silentServer(SILENT_PORT);
  pg = await fakePostgres(PG_PORT);
});

afterAll(() => {
  silent?.close();
  pg?.close();
});

describe("python is available to run the probe", () => {
  it("runs tunnel.py at all", () => {
    const run = spawnSync("python", ["-I", SCRIPT, "--help"], { encoding: "utf8", timeout: 30_000 });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("--check");
  });
});

describe("postgres_answers — health", () => {
  it("is false when nothing is listening", async () => {
    expect(await probe("postgres_answers", CLOSED_PORT, 1)).toBe(false);
  });

  it("is FALSE for a port that accepts and then says nothing", async () => {
    /**
     * The whole point. This is a live ssh forward whose far end has gone: the
     * connect succeeds, so every naive check reports a healthy tunnel.
     */
    expect(await probe("postgres_answers", SILENT_PORT, 2)).toBe(false);
  });

  it("is true when something answers SSLRequest the way PostgreSQL does", async () => {
    expect(await probe("postgres_answers", PG_PORT, 2)).toBe(true);
  });
});

describe("port_bound — is something holding the port", () => {
  it("is false for a closed port", async () => {
    expect(await probe("port_bound", CLOSED_PORT)).toBe(false);
  });

  it("is TRUE for a port held by a socket that never replies", async () => {
    /**
     * The regression. A bind-based implementation returns false here on
     * Windows, which sends the supervisor into a restart loop against a port
     * ssh can never bind — reporting "starting tunnel" forever while nothing
     * works.
     */
    expect(await probe("port_bound", SILENT_PORT)).toBe(true);
  });

  it("is true for a port held by something that does reply", async () => {
    expect(await probe("port_bound", PG_PORT)).toBe(true);
  });
});

describe("the two answers are independent", () => {
  it("can report bound-but-unhealthy, which is the state worth naming", async () => {
    // Neither answer alone describes a stuck tunnel; the pair does, and that
    // pair is what drives the "a previous tunnel is stuck" branch.
    expect(await probe("port_bound", SILENT_PORT)).toBe(true);
    expect(await probe("postgres_answers", SILENT_PORT, 2)).toBe(false);
  });
});
