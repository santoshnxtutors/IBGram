// @vitest-environment node
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Creating a tutor creates the login they sign in with, in the same
 * transaction. It used to be an optional second request, so a tutor could be
 * published with no way to sign in.
 */

const h = vi.hoisted(() => ({
  writes: [] as Array<{ model: string; method: string; data: Record<string, unknown> }>,
  sendGuardedEmail: vi.fn(async () => ({ ok: true })),
}));

const tx = {
  user: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      h.writes.push({ model: "user", method: "create", data });
      return { id: "u-new" };
    },
  },
  tutor: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      h.writes.push({ model: "tutor", method: "create", data });
      return { id: "t-new", slug: data.slug, displayName: data.displayName };
    },
  },
  tutorProfile: { create: async () => ({}) },
  tutorSubject: { createMany: async () => ({}) },
  tutorCurriculum: { createMany: async () => ({}) },
  tutorLocation: { createMany: async () => ({}) },
};

vi.mock("../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ username: "manager" }) }));
vi.mock("../../../_lib/access", () => ({
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({ staffId: "s-m", level: "manager", capabilities: new Set(["tutors.edit"]) }),
}));
vi.mock("../../../_lib/audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (client: unknown) => Promise<unknown> }) => input.run(tx),
}));
vi.mock("../../../_lib/admin-data", () => ({ getTutors: async () => [] }));
vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: { findUnique: async () => null },
    user: { findFirst: async () => null, findUnique: async () => null },
  },
}));
vi.mock("@/lib/cms/resolve-city", () => ({
  resolveCityForTutor: async () => ({ id: "c-1", name: "Mumbai", slug: "mumbai" }),
  unknownCityMessage: async () => "unknown",
}));
vi.mock("@/lib/cache/affected-paths", () => ({ getAffectedPathsForTutor: () => ({ paths: [], tags: [] }) }));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: () => [],
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.sendGuardedEmail }));
vi.mock("@/lib/emails", () => ({ tutorCredentialsEmail: () => ({ subject: "s", html: "h", text: "t" }) }));
vi.mock("@ibgram/authentication", () => ({
  hashPassword: async () => "argon2-hash",
  validatePasswordPolicy: (password: string) => ({ valid: password.length >= 10, errors: ["Too short."], warnings: [] }),
}));

const { POST } = await import("../route");

const create = (body: Record<string, unknown>) =>
  POST(
    new Request("http://localhost/admin/api/tutors/", {
      method: "POST",
      body: JSON.stringify({ displayName: "Asha Rao", primaryCitySlug: "mumbai", ...body }),
    }) as unknown as NextRequest,
  );

const login = { loginEmail: "Asha.Rao@Example.com", loginPassword: "Kq7#mVt2xLp9" };

beforeEach(() => {
  h.writes.length = 0;
  h.sendGuardedEmail.mockClear();
});

describe("POST /admin/api/tutors", () => {
  it("refuses a tutor without login details, and writes nothing", async () => {
    const response = await create({});
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/login email is required/);
    expect(h.writes).toEqual([]);
  });

  it("creates the login and links it to the tutor in the same transaction, then emails it", async () => {
    const response = await create(login);
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(201);
    expect(await response.json()).toMatchObject({ login: { email: "asha.rao@example.com", emailed: true } });

    expect(h.writes.map((write) => `${write.model}.${write.method}`)).toEqual(["user.create", "tutor.create"]);
    expect(h.writes[0].data).toMatchObject({ email: "asha.rao@example.com", accountType: "tutor", passwordHash: "argon2-hash" });
    expect(h.writes[1].data).toMatchObject({ userId: "u-new", email: "asha.rao@example.com" });
    expect(h.sendGuardedEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "asha.rao@example.com" }));
  });

  it("refuses a rate of zero: blank is how 'no rate yet' is said", async () => {
    const response = await create({ ...login, hourlyRate: 0 });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/more than zero/);
    expect(h.writes).toEqual([]);
  });

  it("refuses a rate or a currency from somebody without money.rates, and writes nothing", async () => {
    for (const extra of [{ hourlyRate: 1500 }, { currency: "USD" }]) {
      h.writes.length = 0;
      const response = await create({ ...login, ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(403);
      expect((await response.json()).error).toMatch(/finance access/i);
      expect(h.writes).toEqual([]);
    }
  });
});
