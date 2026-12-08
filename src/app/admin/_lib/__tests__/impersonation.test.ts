import { beforeAll, describe, expect, it, vi } from "vitest";

// `server-only` throws outside a server component; the repo's existing admin
// specs stub it the same way.
vi.mock("server-only", () => ({}));
vi.stubEnv("ADMIN_SESSION_SECRET", "test-secret-for-impersonation-specs");

import { createHmac } from "node:crypto";
import { verifyTicket, type ImpersonationTicket } from "../impersonation";
import { isWriteRequest, ticketCookie, ticketCookiePaths } from "../impersonation-ticket";

function makeTicket(overrides: Partial<ImpersonationTicket> = {}): ImpersonationTicket {
  const now = 1_762_000_000_000;
  return {
    actorUserId: "actor-1",
    actorUsername: "owner",
    actorStaffId: "staff-1",
    actorSessionId: "session-1",
    targetUserId: "target-1",
    targetLabel: "priya",
    targetKind: "student",
    returnTo: "/admin/students/sp-1/",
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

  /** The binding the dashboard checks: without these a ticket names nobody it can verify. */
  it("rejects a signed ticket that is not bound to a staff record and a sign-in", () => {
    for (const unbound of [
      { ...future, actorStaffId: "" },
      { ...future, actorSessionId: "" },
      { ...future, targetKind: "staff" as never },
    ]) {
      expect(verifyTicket(signWith(unbound, SECRET))).toBeNull();
    }
  });

  it("treats a ticket with no expiry as expired, not as eternal", () => {
    const eternal = { ...future, expiresAt: undefined as unknown as number };
    expect(verifyTicket(signWith(eternal, SECRET))).toBeNull();
  });

  it("reads a canWrite that is not exactly true as false", () => {
    const sneaky = { ...future, canWrite: "yes" as unknown as boolean };
    expect(verifyTicket(signWith(sneaky, SECRET))?.canWrite).toBe(false);
  });
});

describe("what a ticket reaches", () => {
  it("sends the cookie to the console and the one dashboard, never to /api or /studio", () => {
    expect(ticketCookiePaths("student")).toEqual(["/admin", "/student"]);
    expect(ticketCookiePaths("tutor")).toEqual(["/admin", "/tutor"]);
    for (const kind of ["student", "tutor"] as const) {
      for (const path of ticketCookiePaths(kind)) {
        expect(["/", "/api", "/studio"]).not.toContain(path);
      }
    }
  });

  it("writes an HttpOnly, SameSite=Strict cookie that a Max-Age of 0 clears", () => {
    expect(ticketCookie("tok.sig", "/student", 1800)).toBe(
      "ibgram_admin_impersonation=tok.sig; Path=/student; Max-Age=1800; HttpOnly; SameSite=Strict",
    );
    expect(ticketCookie("", "/", -5)).toContain("Max-Age=0");
  });
});

describe("isWriteRequest", () => {
  const headersOf = (entries: Record<string, string>) => new Headers(entries);

  it("reads a page render, an RSC navigation and a prefetch as reads", () => {
    expect(isWriteRequest(headersOf({}))).toBe(false);
    expect(isWriteRequest(headersOf({ rsc: "1", "next-router-prefetch": "1" }))).toBe(false);
    expect(isWriteRequest(headersOf({ "content-length": "0" }))).toBe(false);
  });

  it("reads a server action, a form post and anything with a body as a write", () => {
    expect(isWriteRequest(headersOf({ "next-action": "7f3a" }))).toBe(true);
    expect(isWriteRequest(headersOf({ "content-type": "multipart/form-data; boundary=x" }))).toBe(true);
    expect(isWriteRequest(headersOf({ "content-type": "application/x-www-form-urlencoded" }))).toBe(true);
    expect(isWriteRequest(headersOf({ "content-length": "12" }))).toBe(true);
    expect(isWriteRequest(headersOf({ "transfer-encoding": "chunked" }))).toBe(true);
  });
});
