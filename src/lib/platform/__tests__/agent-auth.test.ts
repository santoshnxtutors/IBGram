import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  AGENT_MIN_SECRET_LENGTH,
  AGENT_READ_OPS,
  AGENT_SECRET_HEADER,
  authorizeAgentRequest,
  constantTimeEqual,
  isAgentReadOp,
} from "../agent-auth";

const SECRET = "a".repeat(40);

function ask(overrides: Partial<Parameters<typeof authorizeAgentRequest>[0]> = {}) {
  return authorizeAgentRequest({
    method: "GET",
    op: "health",
    secret: SECRET,
    expectedSecret: SECRET,
    ...overrides,
  });
}

describe("authorizeAgentRequest", () => {
  it("allows a read op with the right secret", () => {
    expect(ask()).toEqual({ ok: true, op: "health", method: "GET" });
  });

  it("refuses a request with no secret at all", () => {
    expect(ask({ secret: null })).toMatchObject({ ok: false, status: 404, reason: "bad-secret" });
    expect(ask({ secret: "" })).toMatchObject({ ok: false, reason: "bad-secret" });
  });

  it("refuses a wrong secret, including a prefix of the right one", () => {
    expect(ask({ secret: "b".repeat(40) })).toMatchObject({ ok: false, reason: "bad-secret" });
    expect(ask({ secret: SECRET.slice(0, 39) })).toMatchObject({ ok: false, reason: "bad-secret" });
    expect(ask({ secret: `${SECRET}x` })).toMatchObject({ ok: false, reason: "bad-secret" });
  });

  it("serves nothing when the agent itself has no usable secret", () => {
    // An unconfigured agent is closed, not open. "Open until configured" is how
    // a loopback service becomes a remote shell the first time a proxy widens.
    for (const expectedSecret of [undefined, null, "", "   ", "short"]) {
      expect(ask({ expectedSecret, secret: String(expectedSecret ?? "") })).toMatchObject({
        ok: false,
        status: 404,
        reason: "agent-not-configured",
      });
    }
    expect(ask({ expectedSecret: "x".repeat(AGENT_MIN_SECRET_LENGTH - 1) })).toMatchObject({
      reason: "agent-not-configured",
    });
  });

  it("refuses every non-read method even when the secret is correct", () => {
    // The point of the agent: holding the secret does not buy a write.
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "", "GETX", null]) {
      expect(ask({ method })).toMatchObject({ ok: false, status: 405, reason: "not-read-only" });
    }
  });

  it("allows GET and HEAD, case-insensitively", () => {
    expect(ask({ method: "head" })).toMatchObject({ ok: true, method: "HEAD" });
    expect(ask({ method: "get" })).toMatchObject({ ok: true, method: "GET" });
  });

  it("refuses an operation that is not on the read list", () => {
    for (const op of ["restart", "pm2-restart", "../etc/passwd", "", "HEALTH", null]) {
      expect(ask({ op })).toMatchObject({ ok: false, status: 404, reason: "unknown-op" });
    }
  });

  it("allows every op it advertises, and nothing else", () => {
    for (const op of AGENT_READ_OPS) {
      expect(ask({ op })).toMatchObject({ ok: true, op });
    }
    expect(AGENT_READ_OPS).toEqual(["health", "processes", "app-log", "nginx-access", "nginx-error", "tls", "disk"]);
  });

  it("survives junk input instead of throwing", () => {
    expect(() => authorizeAgentRequest(undefined as never)).not.toThrow();
    expect(authorizeAgentRequest({ method: 1 as never, op: {} as never, secret: [] as never, expectedSecret: SECRET }))
      .toMatchObject({ ok: false });
  });
});

describe("constantTimeEqual", () => {
  it("matches equal strings and nothing else", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual(undefined as never, "abc")).toBe(false);
  });
});

describe("isAgentReadOp", () => {
  it("narrows only the advertised ops", () => {
    expect(isAgentReadOp("disk")).toBe(true);
    expect(isAgentReadOp("restart")).toBe(false);
    expect(isAgentReadOp(42)).toBe(false);
  });
});

describe("the agent script is read-only by construction", () => {
  const source = readFileSync(resolve(process.cwd(), "scripts/platform/agent.mjs"), "utf8");
  // Scan the code, not the prose. The file's own header documents what it does
  // not contain, and a scanner that reads comments fails on its own docstring.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

  it("enforces the shared policy rather than a copy of it", () => {
    expect(source).toContain("agent-policy.mjs");
    expect(source).toContain("authorizeAgentRequest");
    expect(source).toContain("AGENT_SECRET_HEADER");
    expect(AGENT_SECRET_HEADER).toBe("x-ibgram-agent-secret");
  });

  it("binds to loopback only", () => {
    expect(source).toContain('server.listen(PORT, "127.0.0.1"');
  });

  it.each([
    ["writeFile", /\bwriteFile\b/],
    ["appendFile", /\bappendFile\b/],
    ["createWriteStream", /\bcreateWriteStream\b/],
    ["unlink", /\bunlink\b/],
    ["rmdir or rm", /\b(rmdir|rmSync|\brm\()/],
    ["mkdir", /\bmkdir\b/],
    ["rename", /\brename\b/],
    ["truncate", /\btruncate\b/],
    ["chmod or chown", /\bch(mod|own)\b/],
    ["a shell", /\bexec\s*\(|\bexecSync\b|\bspawn(Sync)?\s*\(|shell\s*:\s*true/],
    ["a process kill", /\bpg_terminate_backend\b|process\.kill|\bkill\s*\(/],
  ])("contains no %s", (_label, pattern) => {
    expect(code).not.toMatch(pattern);
  });
});
