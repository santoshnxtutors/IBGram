// @vitest-environment node
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword, hashToken, requireAuth, requirePermission, SESSION_COOKIE_NAME } from "@ibgram/authentication";
import { PERMISSIONS } from "../../../shared/src";

type FakeUser = {
  id: string;
  email: string;
  username: string;
  passwordHash: string;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  accountType?: string | null;
  status: "active" | "suspended";
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  roles: Array<{
    role: {
      id: string;
      name: string;
      description: string | null;
      permissions: Array<{ permission: { name: string } }>;
    };
  }>;
};

function setTestEnv() {
  Object.assign(process.env, {
    NODE_ENV: "test",
    BACKEND_PORT: "4000",
    BACKEND_URL: "http://localhost:4000",
    CORS_ORIGIN: "http://localhost:3000",
    DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/ibgram?schema=public",
    AUTH_SESSION_SECRET: "test-session-secret-with-length",
    JWT_ACCESS_SECRET: "test-access-secret-with-length",
    JWT_REFRESH_SECRET: "test-refresh-secret-with-length",
    SESSION_TTL: "8h",
    ACCESS_TOKEN_TTL: "15m",
    REFRESH_TOKEN_TTL: "30d",
    COOKIE_DOMAIN: "",
    COOKIE_SECURE: "false",
    ADMIN_EMAIL: "admin@ibgram.local",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "ChangeThisPassword1!",
    UPLOAD_PROVIDER: "local",
    LOG_LEVEL: "silent",
    AUTH_RATE_LIMIT_WINDOW_MS: "60000",
    AUTH_RATE_LIMIT_MAX: "2",
    // Pinned so the real .env (loaded by config/env) can never send mail, call Cloudflare or Google.
    SMTP_HOST: "",
    SMTP_USER: "",
    SMTP_PASS: "",
    TURNSTILE_SECRET_KEY: "",
    REGISTER_RATE_LIMIT_MAX: "50",
    GOOGLE_CLIENT_ID: "test-google-client",
    GOOGLE_CLIENT_SECRET: "test-google-secret",
    AUTH_SUCCESS_REDIRECT: "http://localhost:3000/",
    AUTH_FAILURE_REDIRECT: "http://localhost:3000/login?error=oauth_failed",
  });
}

async function buildFakePrisma() {
  const now = new Date();
  const adminPasswordHash = await hashPassword("ValidPass123!");
  const suspendedPasswordHash = await hashPassword("ValidPass123!");
  const sessions: Array<{
    id: string;
    userId: string;
    tokenHash: string;
    ipAddress?: string;
    userAgent?: string;
    expiresAt: Date;
    revokedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const loginAttempts: Array<{ userId: string | null; email: string; reason?: string; ipAddress?: string; createdAt: Date }> = [];
  const auditLogs: Array<Record<string, unknown>> = [];
  type AttemptWhere = { reason?: string; createdAt?: { gt: Date }; ipAddress?: string; OR?: Array<{ email?: string; userId?: string }> };
  const attemptMatches = (attempt: (typeof loginAttempts)[number], where: AttemptWhere) =>
    (where.reason === undefined || attempt.reason === where.reason) &&
    (!where.createdAt || attempt.createdAt > where.createdAt.gt) &&
    (where.ipAddress === undefined || attempt.ipAddress === where.ipAddress) &&
    (!where.OR || where.OR.some((or) => (or.email !== undefined && attempt.email === or.email) || (or.userId !== undefined && attempt.userId === or.userId)));
  type AuditWhere = {
    actorId?: string;
    entityType?: string;
    entityId?: string;
    action?: string | { in: string[] };
    createdAt?: { gt: Date };
    OR?: AuditWhere[];
  };
  const auditMatches = (log: Record<string, unknown>, where: AuditWhere): boolean =>
    (where.actorId === undefined || log.actorId === where.actorId) &&
    (where.entityType === undefined || log.entityType === where.entityType) &&
    (where.entityId === undefined || log.entityId === where.entityId) &&
    (where.action === undefined ||
      (typeof where.action === "string" ? log.action === where.action : where.action.in.includes(log.action as string))) &&
    (!where.createdAt || (log.createdAt as Date) > where.createdAt.gt) &&
    (!where.OR || where.OR.some((branch) => auditMatches(log, branch)));
  const resetTokens: Array<{ userId: string; usedAt: Date | null; createdAt: Date }> = [];

  const superAdminRole = {
    id: "role_super_admin",
    name: "super_admin",
    description: null,
    permissions: PERMISSIONS.map((permission) => ({ permission: { name: permission } })),
  };
  const viewerRole = {
    id: "role_viewer",
    name: "viewer",
    description: null,
    permissions: PERMISSIONS.filter((permission) => permission.endsWith(".read")).map((permission) => ({ permission: { name: permission } })),
  };
  const users: FakeUser[] = [
    {
      id: "user_admin",
      email: "admin@ibgram.local",
      username: "admin",
      passwordHash: adminPasswordHash,
      firstName: "Admin",
      lastName: "User",
      avatarUrl: null,
      status: "active",
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      roles: [{ role: superAdminRole }],
    },
    {
      id: "user_suspended",
      email: "suspended@ibgram.local",
      username: "suspended",
      passwordHash: suspendedPasswordHash,
      firstName: "Suspended",
      lastName: "User",
      avatarUrl: null,
      status: "suspended",
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      roles: [{ role: viewerRole }],
    },
    {
      // Signed up while every public account was granted "viewer"; production still holds those rows.
      id: "user_student",
      email: "student@example.com",
      username: "student",
      passwordHash: adminPasswordHash,
      firstName: "Early",
      lastName: "Signup",
      avatarUrl: null,
      accountType: "student",
      status: "active",
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      roles: [{ role: viewerRole }],
    },
  ];

  const fakePrisma = {
    user: {
      findFirst: vi.fn(async ({ where }: { where: { id?: string; email?: string; OR?: Array<{ email?: string; username?: string }> } }) => {
        if (where.id) return users.find((user) => user.id === where.id && !user.deletedAt) ?? null;
        const email = where.email ?? where.OR?.find((item) => item.email)?.email;
        const username = where.OR?.find((item) => item.username)?.username;
        return users.find((user) => !user.deletedAt && (user.email === email || user.username === username)) ?? null;
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => users.find((user) => user.id === where.id) ?? null),
      create: vi.fn(async ({ data }: { data: Partial<FakeUser> }) => {
        const user = { id: `user_${users.length + 1}`, avatarUrl: null, lastLoginAt: null, createdAt: new Date(), updatedAt: new Date(), deletedAt: null, roles: [], ...data } as FakeUser;
        users.push(user);
        return user;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<FakeUser> }) => {
        const user = users.find((item) => item.id === where.id);
        if (!user) throw new Error("User not found");
        Object.assign(user, data, { updatedAt: new Date() });
        return user;
      }),
    },
    session: {
      create: vi.fn(async ({ data }: { data: { userId: string; tokenHash: string; expiresAt: Date; ipAddress?: string; userAgent?: string } }) => {
        const session = {
          id: `session_${sessions.length + 1}`,
          userId: data.userId,
          tokenHash: data.tokenHash,
          ipAddress: data.ipAddress,
          userAgent: data.userAgent,
          expiresAt: data.expiresAt,
          revokedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        sessions.push(session);
        return session;
      }),
      findUnique: vi.fn(async ({ where }: { where: { tokenHash: string } }) => {
        const session = sessions.find((item) => item.tokenHash === where.tokenHash);
        if (!session) return null;
        const user = users.find((item) => item.id === session.userId);
        return user ? { ...session, user } : null;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: { revokedAt?: Date } }) => {
        const session = sessions.find((item) => item.id === where.id);
        if (!session) throw new Error("Session not found");
        Object.assign(session, data, { updatedAt: new Date() });
        return session;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { userId: string; id?: { not?: string } }; data: { revokedAt: Date } }) => {
        const hit = sessions.filter((item) => item.userId === where.userId && !item.revokedAt && item.id !== where.id?.not);
        hit.forEach((item) => Object.assign(item, data));
        return { count: hit.length };
      }),
    },
    refreshToken: { updateMany: vi.fn(async () => ({ count: 0 })) },
    passwordResetToken: {
      count: vi.fn(async ({ where }: { where: { userId: string; createdAt: { gt: Date } } }) =>
        resetTokens.filter((token) => token.userId === where.userId && !token.usedAt && token.createdAt > where.createdAt.gt).length,
      ),
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async ({ data }: { data: { userId: string } }) => {
        const token = { ...data, usedAt: null, createdAt: new Date() };
        resetTokens.push(token);
        return token;
      }),
    },
    studentProfile: { count: vi.fn(async () => 1) },
    $transaction: vi.fn(async (operations: Array<Promise<unknown>>) => Promise.all(operations)),
    loginAttempt: {
      create: vi.fn(async ({ data }: { data: Omit<(typeof loginAttempts)[number], "createdAt"> }) => {
        const attempt = { ...data, createdAt: new Date() };
        loginAttempts.push(attempt);
        return attempt;
      }),
      count: vi.fn(async ({ where }: { where: AttemptWhere }) => loginAttempts.filter((attempt) => attemptMatches(attempt, where)).length),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const log = { createdAt: new Date(), ...data };
        auditLogs.push(log);
        return { id: `audit_${auditLogs.length}`, ...log };
      }),
      count: vi.fn(async ({ where }: { where: AuditWhere }) => auditLogs.filter((log) => auditMatches(log, where)).length),
      // Newest first, as `orderBy: { createdAt: "desc" }` asks: the last one written.
      findFirst: vi.fn(async ({ where }: { where: AuditWhere }) => auditLogs.filter((log) => auditMatches(log, where)).at(-1) ?? null),
    },
  };

  return { fakePrisma, sessions, auditLogs, resetTokens, loginAttempts };
}

async function createMockedApp() {
  vi.resetModules();
  setTestEnv();
  const store = await buildFakePrisma();
  const sendMail = vi.fn(async () => true);
  const logs: string[] = [];
  vi.doMock("../lib/prisma", () => ({ prisma: store.fakePrisma }));
  vi.doMock("../lib/mail", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/mail")>()), sendMail }));
  vi.doMock("../config/logger", async () => {
    const { default: pino } = await import("pino");
    return { logger: pino({ level: "info" }, { write: (line: string) => logs.push(line) }) };
  });
  const { createApp } = await import("../app");
  return { app: createApp(), ...store, sendMail, logs };
}

describe("auth endpoints", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("logs in active users and creates an HTTP-only session cookie", async () => {
    const { app, sessions, auditLogs } = await createMockedApp();
    const response = await request(app).post("/api/auth/login").send({ usernameOrEmail: "admin", password: "ValidPass123!" });

    expect(response.status).toBe(200);
    expect(response.body.data.user.email).toBe("admin@ibgram.local");
    expect(response.body.data.user.passwordHash).toBeUndefined();
    expect(response.headers["set-cookie"]?.[0]).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(response.headers["set-cookie"]?.[0]).toContain("HttpOnly");
    expect(sessions).toHaveLength(1);
    expect(sessions[0].tokenHash).toHaveLength(64);
    expect(auditLogs.some((log) => log.action === "login.success")).toBe(true);
  });

  it("rejects invalid passwords without revealing account existence", async () => {
    const { app, auditLogs } = await createMockedApp();
    const response = await request(app).post("/api/auth/login").send({ usernameOrEmail: "admin", password: "wrong-password" });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(auditLogs.some((log) => log.action === "login.failure")).toBe(true);
  });

  it("rejects suspended users", async () => {
    const { app } = await createMockedApp();
    const response = await request(app).post("/api/auth/login").send({ usernameOrEmail: "suspended", password: "ValidPass123!" });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("returns /api/auth/me for authenticated sessions", async () => {
    const { app } = await createMockedApp();
    const agent = request.agent(app);

    await agent.post("/api/auth/login").send({ usernameOrEmail: "admin", password: "ValidPass123!" }).expect(200);
    const response = await agent.get("/api/auth/me").expect(200);

    expect(response.body.data.user.userId).toBe("user_admin");
    expect(response.body.data.user.permissions).toContain("pages.publish");
  });

  it("returns 401 from /api/auth/me without a session", async () => {
    const { app } = await createMockedApp();
    const response = await request(app).get("/api/auth/me");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("AUTHENTICATION_REQUIRED");
  });

  it("logout revokes the active session and writes audit", async () => {
    const { app, sessions, auditLogs } = await createMockedApp();
    const agent = request.agent(app);

    await agent.post("/api/auth/login").send({ usernameOrEmail: "admin", password: "ValidPass123!" }).expect(200);
    await agent.post("/api/auth/logout").expect(200);

    expect(sessions[0].revokedAt).toBeInstanceOf(Date);
    expect(auditLogs.some((log) => log.action === "logout")).toBe(true);
    await agent.get("/api/auth/me").expect(401);
  });

  it("rejects expired sessions", async () => {
    const { app, sessions } = await createMockedApp();
    const token = "expired-token";
    sessions.push({
      id: "expired_session",
      userId: "user_admin",
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() - 1000),
      revokedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await request(app).get("/api/auth/me").set("Cookie", [`${SESSION_COOKIE_NAME}=${token}`]).expect(401);
  });

  it("rate-limits repeated login failures", async () => {
    const { app } = await createMockedApp();

    await request(app).post("/api/auth/login").send({ usernameOrEmail: "admin", password: "wrong-password" }).expect(401);
    await request(app).post("/api/auth/login").send({ usernameOrEmail: "admin", password: "wrong-password" }).expect(401);
    await request(app).post("/api/auth/login").send({ usernameOrEmail: "admin", password: "wrong-password" }).expect(429);
  });

  it("gives a public signup no staff role, and serves the user list and audit log to no one", async () => {
    const { app } = await createMockedApp();
    const signup = await request(app).post("/api/auth/register").send({ email: "new@example.com", password: "ValidPass123!", firstName: "New" }).expect(201);

    expect(signup.body.data.user.roles).toEqual([]);
    expect(signup.body.data.user.permissions).toEqual([]);

    const earlySignup = request.agent(app);
    await earlySignup.post("/api/auth/login").send({ usernameOrEmail: "student", password: "ValidPass123!" }).expect(200);
    for (const path of ["/api/users", "/api/users/user_admin", "/api/audit-logs", "/api/roles", "/api/permissions", "/api/dashboard/summary"]) {
      await earlySignup.get(path).expect(404);
    }
  });

  it("retires a password signup's password and sessions the first time Google proves the address", async () => {
    const { app } = await createMockedApp();
    const squatter = request.agent(app);
    await squatter.post("/api/auth/register").send({ email: "owner@example.com", password: "Squatter123!", firstName: "Owner" }).expect(201);

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ access_token: "google-access-token" }))
      .mockResolvedValueOnce(Response.json({ email: "owner@example.com", email_verified: true, given_name: "Owner" }));
    const state = Buffer.from(JSON.stringify({ state: "nonce", role: "student" })).toString("base64url");
    const owner = await request(app).get(`/api/auth/google/callback?state=${state}&code=google-code`).set("Cookie", [`ibgram_google_state=${state}`]);

    expect(owner.headers.location).toBe("http://localhost:3000/student");
    await squatter.get("/api/auth/me").expect(401);
    await request(app).post("/api/auth/login").send({ usernameOrEmail: "owner@example.com", password: "Squatter123!" }).expect(401);
  });

  it("ends the account's other sessions when the password changes", async () => {
    const { app } = await createMockedApp();
    const current = request.agent(app);
    const other = request.agent(app);
    await current.post("/api/auth/login").send({ usernameOrEmail: "admin", password: "ValidPass123!" }).expect(200);
    await other.post("/api/auth/login").send({ usernameOrEmail: "admin", password: "ValidPass123!" }).expect(200);

    await current.post("/api/auth/change-password").send({ currentPassword: "ValidPass123!", newPassword: "N3w-Passw0rd!" }).expect(200);

    await other.get("/api/auth/me").expect(401);
    await current.get("/api/auth/me").expect(200);
  });

  it("limits wrong current passwords on change-password, so a stolen session cannot guess its way in", async () => {
    const { app } = await createMockedApp(); // AUTH_RATE_LIMIT_MAX is 2
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ usernameOrEmail: "admin", password: "ValidPass123!" }).expect(200);
    const change = (currentPassword: string) => agent.post("/api/auth/change-password").send({ currentPassword, newPassword: "N3w-Passw0rd!" });

    await change("guess-number-one").expect(400);
    await change("guess-number-two").expect(400);
    // Even the right one is refused once the budget is spent.
    await change("ValidPass123!").expect(429);
  });

  it("answers a reset request without waiting on SMTP, and mails an account once per cooldown", async () => {
    const { app, sendMail, resetTokens } = await createMockedApp();
    sendMail.mockReturnValue(new Promise<boolean>(() => {})); // an SMTP server that never answers

    await request(app).post("/api/auth/request-password-reset").send({ usernameOrEmail: "admin" }).expect(202);
    await request(app).post("/api/auth/request-password-reset").send({ usernameOrEmail: "admin" }).expect(202);

    expect(resetTokens).toHaveLength(1);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("keeps session tokens out of the request log", async () => {
    const { app, logs } = await createMockedApp();
    // Out in the login's Set-Cookie, back in the logout's Cookie and Authorization.
    const login = await request(app).post("/api/auth/login").send({ usernameOrEmail: "admin", password: "ValidPass123!" }).expect(200);
    const token = String(login.headers["set-cookie"]?.[0]).split(";")[0].slice(`${SESSION_COOKIE_NAME}=`.length);
    await request(app).post("/api/auth/logout").set("Cookie", [`${SESSION_COOKIE_NAME}=${token}`]).set("Authorization", "Bearer bearer-secret").expect(200);

    await vi.waitFor(() => expect(logs.join("")).toContain("/api/auth/logout"));
    const log = logs.join("");
    expect(log).toContain("/api/auth/login");
    expect(log).toContain("[Redacted]");
    expect(log).not.toContain(token);
    expect(log).not.toContain("bearer-secret");
  });

  it("leaves the session check and the health probe out of the request log", async () => {
    const { app, logs } = await createMockedApp();
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ usernameOrEmail: "admin", password: "ValidPass123!" }).expect(200);
    await agent.get("/api/auth/me").expect(200);
    await agent.get("/health").expect(200);
    await agent.post("/api/auth/logout").expect(200);

    await vi.waitFor(() => expect(logs.join("")).toContain("/api/auth/logout"));
    expect(logs.join("")).not.toMatch(/"url":"\/(api\/auth\/me|health)"/);
  });

  it("answers /api/auth/me from the session lookup alone, reading only the columns it returns", async () => {
    const { app, fakePrisma } = await createMockedApp();
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ usernameOrEmail: "student", password: "ValidPass123!" }).expect(200);
    fakePrisma.session.findUnique.mockClear();
    fakePrisma.user.findFirst.mockClear();

    const me = await agent.get("/api/auth/me").expect(200);

    expect(me.body.data.user).toMatchObject({ id: "user_student", firstName: "Early", accountType: "student", roles: ["viewer"] });
    // It used to read the user, roles and permissions a second time after the middleware had.
    expect(fakePrisma.user.findFirst).not.toHaveBeenCalled();
    expect(fakePrisma.session.findUnique).toHaveBeenCalledTimes(1);
    const query = fakePrisma.session.findUnique.mock.calls[0][0] as unknown as { include?: unknown; select: { user: { select: Record<string, unknown> } } };
    expect(query.include).toBeUndefined();
    expect(query.select.user.select.passwordHash).toBeUndefined();
  });

  it("counts only failed sign-ins, and each auth route keeps its own count", async () => {
    const { app } = await createMockedApp(); // AUTH_RATE_LIMIT_MAX is 2

    // A class signing in together: every one of these used to count.
    for (let i = 0; i < 3; i += 1) await request(app).post("/api/auth/login").send({ usernameOrEmail: "admin", password: "ValidPass123!" }).expect(200);
    // Reset requests spend their own budget, not the sign-in one.
    for (let i = 0; i < 2; i += 1) await request(app).post("/api/auth/request-password-reset").send({ usernameOrEmail: "nobody" }).expect(202);
    await request(app).post("/api/auth/request-password-reset").send({ usernameOrEmail: "nobody" }).expect(429);

    await request(app).post("/api/auth/login").send({ usernameOrEmail: "admin", password: "wrong-password" }).expect(401);
  });

  it("keys the sign-in limit on the address nginx saw, not on what the visitor wrote", async () => {
    const { app } = await createMockedApp();
    const fail = (forwardedFor: string) =>
      request(app).post("/api/auth/login").set("X-Forwarded-For", forwardedFor).send({ usernameOrEmail: "admin", password: "wrong-password" });

    // nginx appends the address it saw (with Cloudflare, real_ip makes that the visitor); the rest is the client's own claim.
    await fail("1.1.1.1, 203.0.113.7").expect(401);
    await fail("2.2.2.2, 203.0.113.7").expect(401);
    await fail("3.3.3.3, 203.0.113.7").expect(429);
    // Somebody else behind the same proxy keeps their own budget.
    await fail("198.51.100.9").expect(401);
  });

  it("refuses a form-encoded login, so a cross-site form cannot sign a browser in", async () => {
    const { app } = await createMockedApp();
    const response = await request(app).post("/api/auth/login").type("form").send({ usernameOrEmail: "admin", password: "ValidPass123!" });

    expect(response.status).toBe(400);
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("locks an account after ten wrong passwords from any number of IPs, and answers an address with no account the same way", async () => {
    const { app } = await createMockedApp(); // AUTH_RATE_LIMIT_MAX is 2 per IP, so every try comes from its own IP
    const attempt = (usernameOrEmail: string, password: string, ip: string) =>
      request(app).post("/api/auth/login").set("X-Forwarded-For", ip).send({ usernameOrEmail, password });

    for (let i = 0; i < 10; i += 1) {
      await attempt("admin@ibgram.local", "wrong-password", `198.51.100.${i}`).expect(401);
      await attempt("ghost@example.com", "wrong-password", `203.0.113.${i}`).expect(401);
    }

    // The right password, from an address that never failed: still refused, and no session.
    const owner = await attempt("admin@ibgram.local", "ValidPass123!", "192.0.2.1").expect(429);
    const ghost = await attempt("ghost@example.com", "ValidPass123!", "192.0.2.2").expect(429);
    expect(owner.body.error.code).toBe("TOO_MANY_ATTEMPTS");
    expect(owner.body.error).toEqual(ghost.body.error);
    expect(owner.headers["set-cookie"]).toBeUndefined();

    // Nobody else's account is touched.
    await attempt("student", "ValidPass123!", "192.0.2.3").expect(200);
  });

  it("lifts the account lock once the password has been reset", async () => {
    const { app, auditLogs } = await createMockedApp();
    const signIn = (password: string, ip: string) =>
      request(app).post("/api/auth/login").set("X-Forwarded-For", ip).send({ usernameOrEmail: "admin", password });

    for (let i = 0; i < 10; i += 1) await signIn("wrong-password", `198.51.100.${i}`).expect(401);
    await signIn("ValidPass123!", "192.0.2.1").expect(429);

    // What resetPassword() writes when the emailed link is used.
    auditLogs.push({ actorId: "user_admin", action: "password.reset", createdAt: new Date(Date.now() + 1) });
    await signIn("ValidPass123!", "192.0.2.2").expect(200);
  });

  it("counts failed sign-ins per IP in the database, so the limit holds across workers", async () => {
    const { app, loginAttempts } = await createMockedApp();
    // Two failures another worker saw from this IP (AUTH_RATE_LIMIT_MAX is 2).
    for (const email of ["a@example.com", "b@example.com"]) {
      loginAttempts.push({ userId: null, email, reason: "invalid_credentials", ipAddress: "198.51.100.7", createdAt: new Date() });
    }

    const refused = await request(app).post("/api/auth/login").set("X-Forwarded-For", "198.51.100.7").send({ usernameOrEmail: "admin", password: "ValidPass123!" });
    expect(refused.status).toBe(429);
    await request(app).post("/api/auth/login").set("X-Forwarded-For", "198.51.100.8").send({ usernameOrEmail: "admin", password: "ValidPass123!" }).expect(200);
  });

  it("refuses /set-password to an account that was given its password, and lets a Google sign-up set one once, ending its other sessions", async () => {
    const { app } = await createMockedApp();
    const setPassword = (agent: ReturnType<typeof request.agent>, newPassword: string, ip: string) =>
      agent.post("/api/auth/set-password").set("X-Forwarded-For", ip).send({ newPassword });

    // Made by staff, so no register row: the emailed password is known, and a session alone must not replace it.
    const staffMade = request.agent(app);
    await staffMade.post("/api/auth/login").send({ usernameOrEmail: "student", password: "ValidPass123!" }).expect(200);
    expect((await staffMade.get("/api/auth/me").expect(200)).body.data.user.passwordSet).toBe(true);
    const refused = await setPassword(staffMade, "Taken0ver-Pass!", "198.51.100.1").expect(400);
    expect(refused.body.error.code).toBe("PASSWORD_ALREADY_SET");

    const googleSignIn = async () => {
      vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ access_token: "google-access-token" }))
        .mockResolvedValueOnce(Response.json({ email: "gee@example.com", email_verified: true, given_name: "Gee" }));
      const state = Buffer.from(JSON.stringify({ state: "nonce", role: "student" })).toString("base64url");
      const agent = request.agent(app);
      await agent.get(`/api/auth/google/callback?state=${state}&code=google-code`).set("Cookie", [`ibgram_google_state=${state}`]).expect(302);
      return agent;
    };
    const phone = await googleSignIn();
    const laptop = await googleSignIn();
    expect((await laptop.get("/api/auth/me").expect(200)).body.data.user.passwordSet).toBe(false);

    await setPassword(laptop, "Chosen-Pass123!", "198.51.100.2").expect(200);
    await phone.get("/api/auth/me").expect(401);
    expect((await laptop.get("/api/auth/me").expect(200)).body.data.user.passwordSet).toBe(true);
    await setPassword(laptop, "Another-Pass123!", "198.51.100.3").expect(400);
  });

  it("treats a password chosen from a staff sign-in link as known, even on a Google-made account", async () => {
    const { app, auditLogs } = await createMockedApp();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ access_token: "google-access-token" }))
      .mockResolvedValueOnce(Response.json({ email: "gee@example.com", email_verified: true, given_name: "Gee" }));
    const state = Buffer.from(JSON.stringify({ state: "nonce", role: "student" })).toString("base64url");
    const agent = request.agent(app);
    await agent.get(`/api/auth/google/callback?state=${state}&code=google-code`).set("Cookie", [`ibgram_google_state=${state}`]).expect(302);
    const me = (await agent.get("/api/auth/me").expect(200)).body.data.user as { id: string; passwordSet: boolean };
    expect(me.passwordSet).toBe(false);

    // What admin/people/set-password writes when the emailed link is used.
    auditLogs.push({ actorId: me.id, action: "staff.password.set", createdAt: new Date(Date.now() + 1) });
    expect((await agent.get("/api/auth/me").expect(200)).body.data.user.passwordSet).toBe(true);
    const refused = await agent.post("/api/auth/set-password").set("X-Forwarded-For", "198.51.100.9").send({ newPassword: "Taken0ver-Pass!" }).expect(400);
    expect(refused.body.error.code).toBe("PASSWORD_ALREADY_SET");
  });

  it("treats a password staff reset and emailed as known, even on a Google-made account", async () => {
    const { app, auditLogs } = await createMockedApp();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ access_token: "google-access-token" }))
      .mockResolvedValueOnce(Response.json({ email: "gee@example.com", email_verified: true, given_name: "Gee" }));
    const state = Buffer.from(JSON.stringify({ state: "nonce", role: "student" })).toString("base64url");
    const agent = request.agent(app);
    await agent.get(`/api/auth/google/callback?state=${state}&code=google-code`).set("Cookie", [`ibgram_google_state=${state}`]).expect(302);
    const me = (await agent.get("/api/auth/me").expect(200)).body.data.user as { id: string; passwordSet: boolean };
    expect(me.passwordSet).toBe(false);

    // What admin tutors/[id]/login PATCH writes: the staff member is the actor, the tutor the entity.
    auditLogs.push({ actorId: "user_admin", action: "tutor.login.reset", entityType: "User", entityId: me.id, createdAt: new Date(Date.now() + 1) });
    expect((await agent.get("/api/auth/me").expect(200)).body.data.user.passwordSet).toBe(true);
    const refused = await agent.post("/api/auth/set-password").set("X-Forwarded-For", "198.51.100.10").send({ newPassword: "Taken0ver-Pass!" }).expect(400);
    expect(refused.body.error.code).toBe("PASSWORD_ALREADY_SET");
  });

  it("mails the reset token in the link's fragment, never its query", async () => {
    const { app, sendMail } = await createMockedApp();
    await request(app).post("/api/auth/request-password-reset").send({ usernameOrEmail: "admin" }).expect(202);

    const [message] = sendMail.mock.calls[0] as unknown as [{ text: string; html: string }];
    expect(message.text).toMatch(/\/reset-password\/#token=[\w-]+/);
    expect(`${message.text}${message.html}`).not.toContain("?token=");
  });
});

describe("auth middleware", () => {
  it("requireAuth blocks unauthenticated requests", async () => {
    const app = express();
    app.get("/protected", requireAuth(), (_req, res) => res.json({ ok: true }));

    await request(app).get("/protected").expect(401);
  });

  it("requirePermission allows matching permissions", async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.auth = {
        userId: "user_admin",
        roles: ["super_admin"],
        permissions: [...PERMISSIONS],
      };
      next();
    });
    app.get("/publish", requirePermission("pages.publish"), (_req, res) => res.json({ ok: true }));

    await request(app).get("/publish").expect(200);
  });
});
