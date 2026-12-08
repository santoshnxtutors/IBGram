// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// platform-admin.ts holds the Prisma client; the log viewer never touches it.
vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));

import { parseAppLogQuery } from "@/lib/platform/app-log";
import { loadAppLogView } from "../platform-admin";

const LOG = [
  "2026-12-08 10:00:00: booted on port 3000",
  "2026-12-08 10:05:00: Warning: slow query 1200ms",
  "2026-12-08 10:10:00: Error: payment failed for priya@example.com password=hunter22",
  "    at pay (/srv/app/pay.js:10:5)",
  "2026-12-08 10:15:00: Error: timeout calling razorpay",
].join("\n");

describe("loadAppLogView", () => {
  let dir: string;
  const saved = { dir: process.env.PLATFORM_PM2_LOG_DIR, apps: process.env.PLATFORM_PM2_APPS };
  const query = (params: Record<string, string>) => parseAppLogQuery({ app: "web", ...params }, ["web"]);

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "pm2-logs-"));
    writeFileSync(path.join(dir, "web-out.log"), `${LOG}\n`);
    process.env.PLATFORM_PM2_LOG_DIR = dir;
    process.env.PLATFORM_PM2_APPS = "web";
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const [key, value] of [
      ["PLATFORM_PM2_LOG_DIR", saved.dir],
      ["PLATFORM_PM2_APPS", saved.apps],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("reads, redacts and returns newest first, with stacks attached", async () => {
    const result = await loadAppLogView(query({ stream: "out" }));
    if (!result.ok) throw new Error(result.reason);
    const { view } = result;
    expect(view.scanned).toBe(4);
    expect(view.entries.map((entry) => entry.stamp)).toEqual([
      "2026-12-08 10:15:00",
      "2026-12-08 10:10:00",
      "2026-12-08 10:05:00",
      "2026-12-08 10:00:00",
    ]);
    const payment = view.entries[1]!;
    expect(payment.message).toBe("Error: payment failed for p***@example.com password=[redacted]");
    expect(payment.stack).toEqual(["    at pay (/srv/app/pay.js:10:5)"]);
  });

  it("filters by level, time and text together", async () => {
    const result = await loadAppLogView(
      query({ stream: "out", level: "error", from: "2026-12-08 10:12:00", q: "razorpay" }),
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.view.entries.map((entry) => entry.message)).toEqual(["Error: timeout calling razorpay"]);
    expect(result.view.matched).toBe(1);
  });

  it("never matches a secret, because the search runs after redaction", async () => {
    for (const mode of ["text", "regex"]) {
      const result = await loadAppLogView(query({ stream: "out", q: "hunter22", mode }));
      if (!result.ok) throw new Error(result.reason);
      expect(result.view.entries).toEqual([]);
    }
  });

  it("runs a safe pattern and refuses a dangerous one with a sentence, showing nothing", async () => {
    const safe = await loadAppLogView(query({ stream: "out", q: "^error: (payment|timeout)", mode: "regex" }));
    if (!safe.ok) throw new Error(safe.reason);
    expect(safe.view.entries).toHaveLength(2);

    const refused = await loadAppLogView(query({ stream: "out", q: "(a+)+$", mode: "regex" }));
    if (!refused.ok) throw new Error(refused.reason);
    expect(refused.view.entries).toEqual([]);
    expect(refused.view.searchError).toMatch(/exponential/);
  });

  it("shows the window around a permalinked entry and ignores the filters", async () => {
    const tail = await loadAppLogView(query({ stream: "out" }));
    if (!tail.ok) throw new Error(tail.reason);
    const target = tail.view.entries[2]!;

    const around = await loadAppLogView(query({ stream: "out", at: String(target.offset), q: "nothing-matches" }));
    if (!around.ok) throw new Error(around.reason);
    expect(around.view.entries.some((entry) => entry.offset === target.offset)).toBe(true);
    expect(around.view.entries).toHaveLength(4);

    const gone = await loadAppLogView(query({ stream: "out", at: "999999" }));
    if (!gone.ok) throw new Error(gone.reason);
    expect(gone.view.missingAt).toBe(true);
  });

  it("keeps the linked entry in view when the window holds more short lines than the page shows", async () => {
    const lines = Array.from({ length: 3000 }, (_, index) => `2026-12-08 10:00:00: GET /api/ping ${String(index).padStart(4, "0")} 200`);
    writeFileSync(path.join(dir, "busy-out.log"), `${lines.join("\n")}\n`);
    process.env.PLATFORM_PM2_APPS = "web,busy";
    try {
      // Byte offset of line 1000: ~16 KB of context before it, ~48 KB (over a thousand lines) after.
      const target = Buffer.byteLength(`${lines.slice(0, 1000).join("\n")}\n`);
      const result = await loadAppLogView(parseAppLogQuery({ app: "busy", stream: "out", at: String(target) }, ["web", "busy"]));
      if (!result.ok) throw new Error(result.reason);
      expect(result.view.entries).toHaveLength(500);
      expect(result.view.entries.find((entry) => entry.offset === target)?.message).toBe("GET /api/ping 1000 200");
    } finally {
      process.env.PLATFORM_PM2_APPS = "web";
    }
  });

  it("degrades to a sentence when the file is not there (local dev)", async () => {
    const result = await loadAppLogView(query({ stream: "error" }));
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reason).toMatch(/no log file at .*web-error\.log.*pm2 is not running/);
  });
});
