import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What a "Test connection" press may do to an integration's status.
 *
 * The store serves every row that is not "disabled", and the live Studio reads
 * its LiveKit credentials from that row before the env vars. So the status is
 * not a label — it decides which credentials production signs with.
 *
 * A failed test used to set status "error" unconditionally. A NEW row starts
 * "disabled", so saving keys with a typo and pressing Test flipped the broken
 * keys from off to served, and every class join failed from the next read.
 * These pin the only transitions a test is allowed to make:
 *
 *   live     + failed test  -> error     (stop trusting what was trusted)
 *   error    + passing test -> live      (recover)
 *   disabled + anything     -> disabled  (only an operator switches a row on)
 */

vi.mock("server-only", () => ({}));

type Status = "disabled" | "live" | "error";
const row = { key: "livekit", status: "disabled" as Status, lastCheckOk: null as boolean | null };
const probe = { ok: false };

/** Apply a write the way Postgres would: only when the WHERE matches. */
function matches(where: { key: string; status?: Status }) {
  return where.key === row.key && (where.status === undefined || where.status === row.status);
}

vi.mock("@/lib/db", () => ({
  prisma: {
    integration: {
      findUnique: vi.fn(async () => ({ config: {}, secretsEncrypted: Buffer.from("x") })),
      update: vi.fn(async ({ where, data }: { where: { key: string }; data: Record<string, unknown> }) => {
        if (matches(where)) Object.assign(row, data);
        return { id: "i-1" };
      }),
      updateMany: vi.fn(
        async ({ where, data }: { where: { key: string; status?: Status }; data: { status: Status } }) => {
          if (!matches(where)) return { count: 0 };
          row.status = data.status;
          return { count: 1 };
        },
      ),
    },
  },
}));

vi.mock("@/lib/integrations/crypto", () => ({
  IntegrationKeyError: class extends Error {},
  readIntegrationKey: () => Buffer.alloc(32),
  decryptSecrets: () => ({ apiSecret: "s" }),
  encryptSecrets: () => Buffer.from(""),
  safeErrorMessage: (e: unknown) => String(e),
  secretHint: () => "",
}));
vi.mock("@/lib/integrations/probe", () => ({
  probeIntegration: vi.fn(async () => ({ ok: probe.ok, message: probe.ok ? "ok" : "bad key", ms: 1 })),
}));
vi.mock("@/lib/integrations/inbox", () => ({ recordOutbound: vi.fn(async () => undefined) }));
vi.mock("@/lib/integrations/providers", () => ({
  PROVIDERS: [{ key: "livekit", name: "LiveKit" }],
  isIntegrationKey: () => true,
  providerDef: () => ({ key: "livekit", name: "LiveKit", fields: [] }),
  missingRequired: () => [],
}));
vi.mock("../access", () => ({
  isMissingTableError: () => false,
  requireCapability: vi.fn(async () => undefined),
  requireConfirmed: vi.fn(async () => undefined),
}));
vi.mock("../audit", () => ({ mutateAs: vi.fn() }));

const { testIntegration } = await import("../integrations-admin");

beforeEach(() => {
  row.status = "disabled";
  row.lastCheckOk = null;
});

describe("a failed Test connection", () => {
  it("never switches ON a row that was off", async () => {
    // The hazard: keys saved with a typo, Test pressed, broken keys now served.
    row.status = "disabled";
    probe.ok = false;
    await testIntegration("livekit");
    expect(row.status, "a failed test turned a disabled credential on").toBe("disabled");
    expect(row.lastCheckOk).toBe(false);
  });

  it("demotes a row that was live", async () => {
    row.status = "live";
    probe.ok = false;
    await testIntegration("livekit");
    expect(row.status).toBe("error");
  });
});

describe("a passing Test connection", () => {
  it("recovers a row out of error", async () => {
    row.status = "error";
    probe.ok = true;
    await testIntegration("livekit");
    expect(row.status).toBe("live");
  });

  it("does not switch on a row an operator turned off", async () => {
    row.status = "disabled";
    probe.ok = true;
    await testIntegration("livekit");
    expect(row.status).toBe("disabled");
    expect(row.lastCheckOk).toBe(true);
  });
});
