import { beforeAll, describe, expect, it, vi } from "vitest";

// `server-only` throws outside a server component; the repo's existing admin
// specs stub it the same way.
vi.mock("server-only", () => ({}));
vi.stubEnv("ADMIN_SESSION_SECRET", "test-secret-for-impersonation-specs");

import { createHmac } from "node:crypto";
import { verifyTicket, type ImpersonationTicket } from "../impersonation";

function makeTicket(overrides: Partial<ImpersonationTicket> = {}): ImpersonationTicket {
  const now = 1_762_000_000_000;
  return {
    actorUserId: "actor-1",
    actorUsername: "owner",
    targetUserId: "target-1",
    targetLabel: "priya",
    canWrite: false,
    issuedAt: now,
    expiresAt: now + 30 * 60_000,
    nonce: "nonce-1",
    ...overrides,
  };
}

function signWith(ticket: ImpersonationTicket, secret: string): string {
  const payload = Buffer.from(JSON.stringify(ticket), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

const SECRET = "test-secret-for-impersonation-specs";

describe("impersonation ticket verification", () => {
  let future: ImpersonationTicket;

  beforeAll(() => {
    future = makeTicket({ expiresAt: Date.now() + 10 * 60_000, issuedAt: Date.now() });
  });

  it("accepts a correctly signed, unexpired ticket", () => {
    expect(verifyTicket(signWith(future, SECRET))).toMatchObject({ targetUserId: "target-1" });
  });

  /** The attack this exists to stop: forging a ticket for another account. */
  it("rejects a ticket signed with the wrong secret", () => {
    expect(verifyTicket(signWith(future, "attacker-secret"))).toBeNull();
  });

  it("rejects a tampered payload", () => {
    const token = signWith(future, SECRET);
    const [payload, signature] = token.split(".");
    const decoded = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8"));
    decoded.targetUserId = "someone-else";
    decoded.canWrite = true;
    const forged = Buffer.from(JSON.stringify(decoded), "utf8").toString("base64url");
    expect(verifyTicket(`${forged}.${signature}`)).toBeNull();
  });

  it("rejects an expired ticket even when the signature is valid", () => {
    const expired = makeTicket({ expiresAt: Date.now() - 1000 });
    expect(verifyTicket(signWith(expired, SECRET))).toBeNull();
  });

  it("rejects malformed input without throwing", () => {
    for (const bad of [undefined, "", "no-dot", "a.b.c.d", "....", "x."]) {
      expect(() => verifyTicket(bad as string | undefined)).not.toThrow();
      expect(verifyTicket(bad as string | undefined)).toBeNull();
    }
  });

  it("rejects a ticket missing its subject fields", () => {
    const broken = { ...makeTicket(), targetUserId: "" } as ImpersonationTicket;
    expect(verifyTicket(signWith(broken, SECRET))).toBeNull();
  });

  it("defaults canWrite to false on a round trip", () => {
    const ticket = verifyTicket(signWith(future, SECRET));
    expect(ticket?.canWrite).toBe(false);
  });
});
