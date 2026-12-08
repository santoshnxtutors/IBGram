// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Item 28: the student record's own controls. Pause and resume move
 * User.status (sign-in refuses anything but active), the reset link goes out
 * through the backend's reset flow, and the profile edit keeps a masked phone
 * the viewer never saw.
 */

type Student = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  status: string;
  deletedAt: Date | null;
  staffMember: { id: string } | null;
  roles: Array<{ role: { name: string } }>;
  tutorProfile: { id: string } | null;
  deletionScheduledFor?: Date | null;
};

const h = vi.hoisted(() => {
  class AccessDeniedError extends Error {}
  const state = {
    student: null as unknown as Student,
    profile: { curriculum: "IB", grade: "DP1", school: "Pathways", city: "Gurgaon", goals: null } as Record<string, unknown> | null,
    recentTokens: 0,
    inScope: 1,
    scopes: [] as unknown[],
    audits: [] as Array<Record<string, unknown>>,
    writes: [] as Array<{ model: string; method: string; args: Record<string, unknown> }>,
    updateCount: 1,
  };
  const record = (model: string, method: string, result: (args: Record<string, unknown>) => unknown) =>
    vi.fn(async (args: Record<string, unknown>) => {
      state.writes.push({ model, method, args });
      return result(args);
    });
  const tx = {
    user: { updateMany: record("user", "updateMany", () => ({ count: state.updateCount })) },
    session: { updateMany: record("session", "updateMany", () => ({ count: 2 })) },
    refreshToken: { updateMany: record("refreshToken", "updateMany", () => ({ count: 1 })) },
    studentProfile: { update: record("studentProfile", "update", () => ({ id: "sp-1" })) },
  };
  return {
    state,
    tx,
    AccessDeniedError,
    requireConfirmed: vi.fn(async (_capability: string, reason: string) => {
      if (reason.trim().length < 8) throw new AccessDeniedError("no-reason");
      return { staffId: "staff-1", userId: "user-staff", username: "asha", level: "support", ip: "203.0.113.9", scopes: state.scopes };
    }),
    requireCapability: vi.fn(async () => ({ staffId: "staff-1", userId: "user-staff", username: "asha", level: "support", ip: null, scopes: state.scopes })),
    fetch: vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(null, { status: 202 })),
  };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async (args: { select: Record<string, unknown> }) =>
        "deletionScheduledFor" in args.select && Object.keys(args.select).length === 1
          ? { deletionScheduledFor: h.state.student.deletionScheduledFor ?? null }
          : h.state.student,
      ),
    },
    studentProfile: {
      count: vi.fn(async () => h.state.inScope),
      findUnique: vi.fn(async () => h.state.profile),
    },
    passwordResetToken: { count: vi.fn(async () => h.state.recentTokens) },
  },
}));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: async () => true, columnReady: async () => true }));
vi.mock("@/lib/backend-proxy", () => ({ backendUrl: () => "http://backend.test" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/app/admin/_lib/access", () => ({
  AccessDeniedError: h.AccessDeniedError,
  requireConfirmed: h.requireConfirmed,
  requireCapability: h.requireCapability,
}));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: vi.fn(async (_ctx: unknown, input: Record<string, unknown> & { run: (client: unknown) => Promise<unknown> }) => {
    const result = await input.run(h.tx);
    h.state.audits.push(input);
    return result;
  }),
}));

const { pauseStudentAction, resumeStudentAction, sendStudentPasswordResetAction, updateStudentProfileAction } = await import(
  "../[id]/actions"
);

const REASON = "Parent asked us to pause the account by phone.";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const writes = (model: string) => h.state.writes.filter((write) => write.model === model);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", h.fetch);
  h.fetch.mockResolvedValue(new Response(null, { status: 202 }));
  h.state.student = {
    id: "u-1",
    email: "arjun@example.com",
    firstName: "Arjun",
    lastName: "Menon",
    status: "active",
    deletedAt: null,
    staffMember: null,
    roles: [{ role: { name: "viewer" } }],
    tutorProfile: null,
    deletionScheduledFor: null,
  };
  h.state.profile = { curriculum: "IB", grade: "DP1", school: "Pathways", city: "Gurgaon", goals: null };
  h.state.recentTokens = 0;
  h.state.inScope = 1;
  h.state.scopes = [];
  h.state.audits = [];
  h.state.writes = [];
  h.state.updateCount = 1;
});

describe("pauseStudentAction", () => {
  it("suspends an active student, signs them out everywhere, and audits it with the reason", async () => {
    const result = await pauseStudentAction(form({ userId: "u-1", reason: REASON }));

    expect(result).toMatchObject({ ok: true });
    expect(writes("user")[0]!.args).toEqual({ where: { id: "u-1", deletedAt: null, status: "active" }, data: { status: "suspended" } });
    expect(writes("session")).toHaveLength(1);
    expect(writes("refreshToken")).toHaveLength(1);
    expect(h.state.audits[0]).toMatchObject({ action: "student.pause", entityId: "u-1", reason: REASON, after: { status: "suspended" } });
  });

  it("refuses a staff login, a tutor's login and an already paused account, writing nothing", async () => {
    h.state.student = { ...h.state.student, staffMember: { id: "s-1" } };
    expect(await pauseStudentAction(form({ userId: "u-1", reason: REASON }))).toMatchObject({ ok: false, error: expect.stringMatching(/staff login/) });

    h.state.student = { ...h.state.student, staffMember: null, tutorProfile: { id: "t-1" } };
    expect(await pauseStudentAction(form({ userId: "u-1", reason: REASON }))).toMatchObject({ ok: false, error: expect.stringMatching(/tutor profile/) });

    h.state.student = { ...h.state.student, tutorProfile: null, status: "suspended" };
    expect(await pauseStudentAction(form({ userId: "u-1", reason: REASON }))).toMatchObject({ ok: false, error: expect.stringMatching(/not active/) });

    expect(h.state.writes).toEqual([]);
    expect(h.state.audits).toEqual([]);
  });

  it("refuses a student outside the viewer's territory", async () => {
    h.state.scopes = [{ kind: "city", refId: "mumbai" }];
    h.state.inScope = 0;
    expect(await pauseStudentAction(form({ userId: "u-1", reason: REASON }))).toEqual({ ok: false, error: "That student is outside your territory." });
    expect(h.state.writes).toEqual([]);
  });

  it("needs a reason, and turns a capability 404 into a message", async () => {
    expect(await pauseStudentAction(form({ userId: "u-1", reason: "short" }))).toMatchObject({ ok: false });
    h.requireConfirmed.mockRejectedValueOnce(Object.assign(new Error("nf"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }));
    expect(await pauseStudentAction(form({ userId: "u-1", reason: REASON }))).toEqual({ ok: false, error: "You do not have access to do that." });
  });
});

describe("resumeStudentAction", () => {
  it("makes a paused student active again", async () => {
    h.state.student = { ...h.state.student, status: "suspended" };
    expect(await resumeStudentAction(form({ userId: "u-1", reason: REASON }))).toMatchObject({ ok: true });
    expect(writes("user")[0]!.args).toEqual({
      where: { id: "u-1", deletedAt: null, status: "suspended", deletionScheduledFor: null },
      data: { status: "active" },
    });
  });

  it("leaves a suspension that belongs to a scheduled deletion to the cancel on Pending deletions", async () => {
    h.state.student = { ...h.state.student, status: "suspended", deletionScheduledFor: new Date("2027-01-07T00:00:00Z") };
    const result = await resumeStudentAction(form({ userId: "u-1", reason: REASON }));
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/scheduled for deletion/) });
    expect(h.state.writes).toEqual([]);
  });
});

describe("sendStudentPasswordResetAction", () => {
  it("asks the backend's reset flow to mail the student, counted against the staff member's address, then audits", async () => {
    const result = await sendStudentPasswordResetAction(form({ userId: "u-1", reason: REASON }));

    expect(result).toMatchObject({ ok: true });
    const [url, init] = h.fetch.mock.calls[0]!;
    expect(url).toBe("http://backend.test/api/auth/request-password-reset");
    expect(JSON.parse(String(init.body))).toEqual({ usernameOrEmail: "arjun@example.com" });
    expect(init.headers).toMatchObject({ "x-forwarded-for": "203.0.113.9" });
    expect(h.state.audits[0]).toMatchObject({ action: "student.password_reset_sent", reason: REASON });
    // The link never passes through here, so nothing that could hold it is written.
    expect(JSON.stringify(h.state.audits)).not.toMatch(/token/i);
  });

  it("sends nothing inside the cooldown, to a paused account, or when the backend refuses", async () => {
    h.state.recentTokens = 1;
    expect(await sendStudentPasswordResetAction(form({ userId: "u-1", reason: REASON }))).toMatchObject({ ok: false, error: expect.stringMatching(/less than 5 minutes/) });

    h.state.recentTokens = 0;
    h.state.student = { ...h.state.student, status: "suspended" };
    expect(await sendStudentPasswordResetAction(form({ userId: "u-1", reason: REASON }))).toMatchObject({ ok: false, error: expect.stringMatching(/Resume it first/) });
    expect(h.fetch).not.toHaveBeenCalled();

    h.state.student = { ...h.state.student, status: "active" };
    h.fetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
    expect(await sendStudentPasswordResetAction(form({ userId: "u-1", reason: REASON }))).toMatchObject({ ok: false, error: expect.stringMatching(/Too many reset emails/) });

    h.fetch.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await sendStudentPasswordResetAction(form({ userId: "u-1", reason: REASON }))).toMatchObject({ ok: false, error: expect.stringMatching(/not reachable/) });
    expect(h.state.audits).toEqual([]);
  });
});

describe("updateStudentProfileAction", () => {
  const fields = {
    userId: "u-1",
    firstName: "Arjun ",
    lastName: "",
    phone: "",
    curriculum: "IGCSE",
    grade: "Grade 10",
    school: "",
    city: "Gurgaon",
    goals: "Physics 7",
  };

  it("saves the names and profile, keeps the phone when the field is blank, and keeps the number off the audit row", async () => {
    const result = await updateStudentProfileAction(null, form(fields));

    expect(result).toEqual({ ok: true, message: "Saved." });
    expect(writes("user")[0]!.args).toEqual({ where: { id: "u-1", deletedAt: null }, data: { firstName: "Arjun", lastName: null } });
    expect(writes("studentProfile")[0]!.args).toEqual({
      where: { userId: "u-1" },
      data: { curriculum: "IGCSE", grade: "Grade 10", school: null, city: "Gurgaon", goals: "Physics 7" },
      select: { id: true },
    });
    expect(h.state.audits[0]).toMatchObject({ action: "student.profile.update", metadata: { phoneChanged: false } });
  });

  it("writes a new phone when one is typed, without putting it on the audit row", async () => {
    await updateStudentProfileAction(null, form({ ...fields, phone: "+91 98765 43210" }));
    expect(writes("studentProfile")[0]!.args.data).toMatchObject({ phone: "+91 98765 43210" });
    expect(JSON.stringify(h.state.audits)).not.toContain("98765");
    expect(h.state.audits[0]).toMatchObject({ metadata: { phoneChanged: true } });
  });

  it("refuses an invalid curriculum or an empty first name, writing nothing", async () => {
    expect(await updateStudentProfileAction(null, form({ ...fields, curriculum: "AP" }))).toEqual({ ok: false, error: "Choose IB or IGCSE." });
    expect(await updateStudentProfileAction(null, form({ ...fields, firstName: " " }))).toEqual({ ok: false, error: "Give a first name." });
    expect(h.state.writes).toEqual([]);
  });

  it("edits only the name on an account with no student profile", async () => {
    h.state.profile = null;
    expect(await updateStudentProfileAction(null, form({ userId: "u-1", firstName: "Arjun", lastName: "M" }))).toMatchObject({ ok: true });
    expect(writes("user")).toHaveLength(1);
    expect(writes("studentProfile")).toHaveLength(0);
  });
});
