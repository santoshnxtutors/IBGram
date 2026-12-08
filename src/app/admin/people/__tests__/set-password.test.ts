// @vitest-environment node
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The public end of a console sign-in link: the token is the only gate, it
 * works once, and the password it sets is the console's scrypt form.
 */

type TokenRow = {
  id: string;
  userId: string;
  usedAt: Date | null;
  expiresAt: Date;
  user: { deletedAt: Date | null; staffMember: { id: string; status: string } | null };
};

const h = vi.hoisted(() => ({
  ip: "203.0.113.1",
  rows: new Map<string, TokenRow>(),
  claimCount: 1,
  tx: {
    passwordResetToken: { updateMany: vi.fn() },
    user: { update: vi.fn(async () => ({})) },
    session: { updateMany: vi.fn(async () => ({ count: 1 })) },
    refreshToken: { updateMany: vi.fn(async () => ({ count: 0 })) },
    auditLog: { create: vi.fn(async () => ({})) },
  },
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": h.ip, "user-agent": "vitest" }),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    passwordResetToken: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) => h.rows.get(where.tokenHash) ?? null,
    },
    $transaction: async <T>(fn: (tx: typeof h.tx) => Promise<T>) => fn(h.tx),
  },
}));

const { setStaffPasswordAction } = await import("../set-password/actions");
const { signInTokenHash } = await import("../set-password/token");
const { verifyPassword } = await import("../../_lib/password");
const SetPasswordPage = (await import("../set-password/page")).default;

const TOKEN = "k3J9xq0bW2vZ7tLmN4pR8sYc1dFgHjKl5aQeUiOo6yT";
const PASSWORD = "correct horse battery";
let ipSeq = 0;

function submit(fields: Partial<Record<"token" | "password" | "confirm", string>> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ token: TOKEN, password: PASSWORD, confirm: PASSWORD, ...fields })) {
    data.set(key, value);
  }
  return setStaffPasswordAction(null, data);
}

function seed(overrides: Partial<TokenRow> = {}, status = "active") {
  h.rows.set(signInTokenHash(TOKEN), {
    id: "t-1",
    userId: "u-asha",
    usedAt: null,
    expiresAt: new Date(Date.now() + 3_600_000),
    user: { deletedAt: null, staffMember: { id: "s-asha", status } },
    ...overrides,
  });
}

beforeEach(() => {
  process.env.ADMIN_SESSION_SECRET = "test-secret-for-sign-in-links";
  // A fresh address per test, so the per-IP limit only bites where a test means it to.
  h.ip = `203.0.113.${++ipSeq}`;
  h.rows.clear();
  vi.clearAllMocks();
  h.tx.passwordResetToken.updateMany.mockImplementation(async () => ({ count: h.claimCount }));
  h.claimCount = 1;
});

describe("setStaffPasswordAction", () => {
  it("sets an scrypt password the console accepts, uses the link up, ends sessions and audits", async () => {
    seed();
    expect(await submit()).toEqual({ ok: true, message: "Your password is set. Sign in with it now." });

    const update = h.tx.user.update.mock.calls[0]![0] as unknown as { where: { id: string }; data: { passwordHash: string } };
    expect(update.where).toEqual({ id: "u-asha" });
    expect(verifyPassword(PASSWORD, update.data.passwordHash)).toBe(true);
    expect(h.tx.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { id: "t-1", usedAt: null, expiresAt: { gt: expect.any(Date) } },
      data: { usedAt: expect.any(Date) },
    });
    expect(h.tx.session.updateMany).toHaveBeenCalledWith({ where: { userId: "u-asha", revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(h.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: "u-asha", action: "staff.password.set", entityId: "s-asha" }),
    });
  });

  it("refuses an expired, used, unknown or tampered link, and a paused person's", async () => {
    seed({ expiresAt: new Date(Date.now() - 1) });
    expect(await submit()).toMatchObject({ ok: false, message: expect.stringMatching(/expired or was already used/) });

    seed({ usedAt: new Date() });
    expect(await submit()).toMatchObject({ ok: false });

    seed({}, "paused");
    expect(await submit()).toMatchObject({ ok: false });

    seed();
    expect(await submit({ token: `${TOKEN.slice(0, -1)}X` })).toMatchObject({ ok: false });
    expect(h.tx.user.update).not.toHaveBeenCalled();
  });

  it("lets only one of two submissions of the same link through", async () => {
    seed();
    h.claimCount = 0; // another submission claimed it between the read and the write
    expect(await submit()).toMatchObject({ ok: false, message: expect.stringMatching(/already used/) });
    expect(h.tx.user.update).not.toHaveBeenCalled();
  });

  it("checks the password before touching anything", async () => {
    seed();
    expect(await submit({ password: "short", confirm: "short" })).toEqual({ ok: false, message: "Use at least 12 characters." });
    expect(await submit({ confirm: "something else entirely" })).toEqual({
      ok: false,
      message: "The two passwords do not match.",
    });
    expect(h.tx.passwordResetToken.updateMany).not.toHaveBeenCalled();
  });

  it("stops answering one address after ten attempts", async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) await submit({ token: "x".repeat(40) });
    expect(await submit()).toEqual({ ok: false, message: "Too many attempts. Wait 15 minutes, then try again." });
  });
});

describe("the set-password page", () => {
  it("carries the link's token into the form, and reads nothing on render", async () => {
    const html = renderToString(await SetPasswordPage({ searchParams: Promise.resolve({ token: TOKEN }) }));
    expect(html).toContain(`name="token" value="${TOKEN}"`);
    expect(html).toContain('name="password"');
  });

  it("says the link is incomplete when it carries no token", async () => {
    const html = renderToString(await SetPasswordPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("This link is incomplete");
    expect(html).not.toContain('name="password"');
  });
});
