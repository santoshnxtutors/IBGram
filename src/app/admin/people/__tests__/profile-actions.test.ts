// @vitest-environment node
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The People & access profile actions: manager, job title and photo, pause and
 * resume, and the emailed sign-in link. Each is gated, refuses a peer or a
 * senior, and audits; the link is stored so only the console can redeem it.
 */

type Staff = {
  id: string;
  userId: string;
  level: string;
  status: string;
  jobTitle: string | null;
  reportsToId: string | null;
  photoUrl: string | null;
  user: { email: string };
};

const h = vi.hoisted(() => ({
  actor: { staffId: "s-owner", username: "owner", level: "owner" },
  staff: new Map<string, Staff>(),
  denied: null as null | "missing-capability" | "no-reason",
  audits: [] as Array<{ action: string; reason?: string; before?: unknown; after?: unknown }>,
  ctx: null as null | { staffId: string; userId: string; level: string; capabilities: Set<string>; reach: { kind: string } },
  prefs: [] as Array<{ eventType: string }>,
  tx: {
    notificationPreference: { deleteMany: vi.fn(async () => ({ count: 0 })), createMany: vi.fn(async () => ({ count: 0 })) },
    staffMember: { update: vi.fn(async () => ({ id: "x" })) },
    session: { updateMany: vi.fn(async () => ({ count: 2 })) },
    passwordResetToken: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async () => ({ id: "t-1" })),
    },
  },
  recentLinks: 0,
  voided: vi.fn(async () => ({ count: 1 })),
  sendMailRaw: vi.fn(async () => true),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    staffMember: {
      findUnique: async ({ where }: { where: { id: string } }) => h.staff.get(where.id) ?? null,
      findMany: async () => [...h.staff.values()],
    },
    passwordResetToken: { count: async () => h.recentLinks, updateMany: h.voided },
    notificationPreference: { findMany: async () => h.prefs },
  },
}));
vi.mock("@/lib/mail", () => ({
  emailLayout: (heading: string, body: string) => `${heading}${body}`,
  sendMailRaw: h.sendMailRaw,
}));
vi.mock("../../_lib/access", () => {
  class AccessDeniedError extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`Access denied: ${capability} (${reason})`);
    }
  }
  return {
    AccessDeniedError,
    getStaffContext: async () => h.ctx,
    requireConfirmed: async (capability: string, reason: string) => {
      if (h.denied) throw new AccessDeniedError(capability, h.denied);
      if ((reason ?? "").trim().length < 8) throw new AccessDeniedError(capability, "no-reason");
      return h.actor;
    },
  };
});
vi.mock("../../_lib/audit", () => ({
  mutateAs: async (_ctx: unknown, input: { action: string; reason?: string; before?: unknown; after?: unknown; run: (tx: unknown) => Promise<unknown> }) => {
    const result = await input.run(h.tx);
    h.audits.push({ action: input.action, reason: input.reason, before: input.before, after: input.after });
    return result;
  },
}));

const { saveAlertEmailsAction, sendSignInLinkAction, setPausedAction, updateProfileAction } = await import(
  "../[staffId]/profile-actions"
);
const { signInTokenHash } = await import("../set-password/token");
const { SELF_EDIT_REFUSAL } = await import("../../_lib/access-rules");

function person(id: string, overrides: Partial<Staff> = {}): Staff {
  return {
    id,
    userId: `u-${id}`,
    level: "operator",
    status: "active",
    jobTitle: null,
    reportsToId: null,
    photoUrl: null,
    user: { email: `${id}@ibgram.com` },
    ...overrides,
  };
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({ reason: "Team change agreed in standup", ...fields })) data.set(key, value);
  return data;
}

const profile = (staffId: string, fields: Partial<Record<"jobTitle" | "reportsToId" | "photoUrl", string>> = {}) =>
  form({ staffId, jobTitle: "", reportsToId: "", photoUrl: "", ...fields });

beforeEach(() => {
  process.env.ADMIN_SESSION_SECRET = "test-secret-for-sign-in-links";
  h.actor = { staffId: "s-owner", username: "owner", level: "owner" };
  h.denied = null;
  h.audits.length = 0;
  h.recentLinks = 0;
  h.staff = new Map([
    ["s-owner", person("s-owner", { level: "owner" })],
    ["s-lead", person("s-lead", { level: "lead" })],
    ["s-asha", person("s-asha", { reportsToId: "s-lead" })],
    ["s-ravi", person("s-ravi", { reportsToId: "s-asha" })],
    ["s-gone", person("s-gone", { status: "offboarded" })],
  ]);
  vi.clearAllMocks();
  h.sendMailRaw.mockResolvedValue(true);
});

describe("updateProfileAction", () => {
  it("saves job title, manager and photo, with the before and after on the audit row", async () => {
    const result = await updateProfileAction(
      profile("s-ravi", { jobTitle: "Senior counsellor", reportsToId: "s-lead", photoUrl: "/uploads/staff/ravi.jpg" }),
    );

    expect(result).toEqual({ ok: true, message: "Profile saved." });
    expect(h.tx.staffMember.update).toHaveBeenCalledWith({
      where: { id: "s-ravi" },
      data: { jobTitle: "Senior counsellor", reportsToId: "s-lead", photoUrl: "/uploads/staff/ravi.jpg" },
      select: { id: true },
    });
    expect(h.audits).toEqual([
      {
        action: "staff.profile",
        reason: "Team change agreed in standup",
        before: { jobTitle: null, reportsToId: "s-asha", photoUrl: null },
        after: { jobTitle: "Senior counsellor", reportsToId: "s-lead", photoUrl: "/uploads/staff/ravi.jpg" },
      },
    ]);
  });

  it("refuses a manager who already reports to this person, however far down", async () => {
    // Asha manages Ravi, so Ravi cannot become Asha's manager — nor can anyone Ravi manages.
    expect(await updateProfileAction(profile("s-asha", { reportsToId: "s-ravi" }))).toEqual({
      ok: false,
      error: expect.stringMatching(/loop/),
    });
    expect(h.tx.staffMember.update).not.toHaveBeenCalled();
  });

  it("refuses a manager who has left, and nobody manages themselves", async () => {
    expect(await updateProfileAction(profile("s-asha", { reportsToId: "s-gone" }))).toMatchObject({ ok: false });
    expect(await updateProfileAction(profile("s-asha", { reportsToId: "s-asha" }))).toEqual({
      ok: false,
      error: "Nobody can be their own manager.",
    });
  });

  it("refuses a photo address that is not from Media or https", async () => {
    for (const photoUrl of ["javascript:alert(1)", "http://example.com/a.jpg", "//evil.example/a.jpg"]) {
      expect(await updateProfileAction(profile("s-asha", { photoUrl }))).toEqual({
        ok: false,
        error: "Use a photo from Media, or an https:// address.",
      });
    }
  });

  it("refuses a senior, and nobody edits their own profile here", async () => {
    h.actor = { staffId: "s-lead", username: "lead", level: "lead" };
    expect(await updateProfileAction(profile("s-lead", { jobTitle: "Head of everything" }))).toEqual({
      ok: false,
      error: SELF_EDIT_REFUSAL,
    });
    expect(await updateProfileAction(profile("s-owner", { jobTitle: "Head of everything" }))).toEqual({
      ok: false,
      error: "You can only manage people below your own level (L1).",
    });
  });

  it("asks for a reason, and refuses without the capability", async () => {
    expect(await updateProfileAction(form({ staffId: "s-asha", reason: "" }))).toEqual({
      ok: false,
      error: "Write a reason of at least 8 characters before confirming.",
    });
    h.denied = "missing-capability";
    expect(await updateProfileAction(profile("s-asha"))).toEqual({ ok: false, error: "You do not have access to do that." });
  });
});

describe("setPausedAction", () => {
  it("pauses: status paused and every session ended, on one audit row", async () => {
    const result = await setPausedAction(form({ staffId: "s-asha", paused: "true" }));

    expect(result.ok).toBe(true);
    expect(h.tx.session.updateMany).toHaveBeenCalledWith({
      where: { userId: "u-s-asha", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(h.tx.staffMember.update).toHaveBeenCalledWith({ where: { id: "s-asha" }, data: { status: "paused" }, select: { id: true } });
    expect(h.audits[0]).toMatchObject({ action: "staff.pause", before: { status: "active" }, after: { status: "paused" } });
  });

  it("resumes a paused person without touching sessions", async () => {
    h.staff.set("s-asha", person("s-asha", { status: "paused" }));
    expect((await setPausedAction(form({ staffId: "s-asha", paused: "false" }))).ok).toBe(true);
    expect(h.tx.session.updateMany).not.toHaveBeenCalled();
    expect(h.audits[0]).toMatchObject({ action: "staff.resume", after: { status: "active" } });
  });

  it("never brings back an offboarded person, and rejects a value that is not pause or resume", async () => {
    expect(await setPausedAction(form({ staffId: "s-gone", paused: "false" }))).toMatchObject({ ok: false });
    expect(await setPausedAction(form({ staffId: "s-asha", paused: "maybe" }))).toEqual({
      ok: false,
      error: "Choose pause or resume.",
    });
    expect(h.audits).toEqual([]);
  });

  it("refuses an owner pausing themselves, which would lock them out with nobody to resume them", async () => {
    expect(await setPausedAction(form({ staffId: "s-owner", paused: "true" }))).toEqual({
      ok: false,
      error: SELF_EDIT_REFUSAL,
    });
    expect(h.tx.session.updateMany).not.toHaveBeenCalled();
    expect(h.audits).toEqual([]);
  });
});

describe("sendSignInLinkAction", () => {
  it("stores a keyed hash the public reset flow cannot redeem, and emails the token itself", async () => {
    const result = await sendSignInLinkAction(form({ staffId: "s-asha" }));
    expect(result.ok).toBe(true);

    const created = h.tx.passwordResetToken.create.mock.calls[0]![0] as unknown as {
      data: { userId: string; tokenHash: string; expiresAt: Date };
    };
    const mail = h.sendMailRaw.mock.calls[0]![0] as unknown as { to: string; text: string; html: string };
    // In the fragment, so no server ever logs it.
    const token = /set-password\/#token=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;

    expect(mail.to).toBe("s-asha@ibgram.com");
    expect(created.data.userId).toBe("u-s-asha");
    expect(created.data.tokenHash).toBe(signInTokenHash(token));
    // What /reset-password would look the token up by:
    expect(created.data.tokenHash).not.toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(h.audits)).not.toContain(token);
    expect(created.data.expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);
    // An older link stops working when a new one is sent.
    expect(h.tx.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { userId: "u-s-asha", usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
  });

  it("refuses within the cooldown, and for someone paused", async () => {
    h.recentLinks = 1;
    expect(await sendSignInLinkAction(form({ staffId: "s-asha" }))).toMatchObject({ ok: false });
    h.recentLinks = 0;
    h.staff.set("s-asha", person("s-asha", { status: "paused" }));
    expect(await sendSignInLinkAction(form({ staffId: "s-asha" }))).toMatchObject({ ok: false });
    expect(h.sendMailRaw).not.toHaveBeenCalled();
  });

  it("voids the link when the email does not go, rather than leaving it to block a retry", async () => {
    h.sendMailRaw.mockResolvedValue(false);
    const result = await sendSignInLinkAction(form({ staffId: "s-asha" }));

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/did not send/) });
    const created = h.tx.passwordResetToken.create.mock.calls[0]![0] as unknown as { data: { tokenHash: string } };
    expect(h.voided).toHaveBeenCalledWith({ where: { tokenHash: created.data.tokenHash }, data: { usedAt: expect.any(Date) } });
  });

  it("refuses a peer or a senior", async () => {
    h.actor = { staffId: "s-lead", username: "lead", level: "lead" };
    expect(await sendSignInLinkAction(form({ staffId: "s-owner" }))).toMatchObject({ ok: false });
    expect(h.sendMailRaw).not.toHaveBeenCalled();
  });
});

describe("saveAlertEmailsAction", () => {
  const ctx = (staffId: string, level: string, capabilities: string[]) => ({
    staffId,
    userId: `u-${staffId}`,
    level,
    capabilities: new Set(capabilities),
    reach: { kind: "all" },
  });
  const alerts = (staffId: string, keys: string[]) => {
    const data = new FormData();
    data.set("staffId", staffId);
    for (const key of keys) data.append("alerts", key);
    return data;
  };

  beforeEach(() => {
    h.prefs = [];
  });

  it("lets anyone switch their own on, keeping only real alerts, replacing what was there", async () => {
    h.ctx = ctx("s-asha", "operator", ["people.view"]);
    h.prefs = [{ eventType: "alert-email:payment.failed" }];

    const result = await saveAlertEmailsAction(alerts("s-asha", ["lead.created", "made.up", "demo.booked", "lead.created"]));

    expect(result).toEqual({ ok: true, message: "Saved. Email is on for: New demo booking, New enquiry." });
    expect(h.tx.notificationPreference.deleteMany).toHaveBeenCalledWith({
      where: { userId: "u-s-asha", eventType: { startsWith: "alert-email:" } },
    });
    expect(h.tx.notificationPreference.createMany).toHaveBeenCalledWith({
      data: [
        { userId: "u-s-asha", eventType: "alert-email:demo.booked", channels: ["email"] },
        { userId: "u-s-asha", eventType: "alert-email:lead.created", channels: ["email"] },
      ],
    });
    expect(h.audits).toEqual([
      { action: "staff.alert_emails", reason: undefined, before: { alerts: ["payment.failed"] }, after: { alerts: ["demo.booked", "lead.created"] } },
    ]);
  });

  it("needs people.edit and the hierarchy to change someone else's", async () => {
    h.ctx = ctx("s-lead", "lead", ["people.view"]);
    expect(await saveAlertEmailsAction(alerts("s-asha", ["lead.created"]))).toMatchObject({
      ok: false,
      error: expect.stringContaining("Edit people permission"),
    });

    // A peer or senior is refused even with people.edit.
    h.ctx = ctx("s-asha", "operator", ["people.view", "people.edit"]);
    expect(await saveAlertEmailsAction(alerts("s-lead", ["lead.created"]))).toMatchObject({ ok: false });
    expect(h.tx.notificationPreference.createMany).not.toHaveBeenCalled();

    h.ctx = ctx("s-owner", "owner", ["people.view", "people.edit"]);
    expect(await saveAlertEmailsAction(alerts("s-asha", ["payment.succeeded"]))).toMatchObject({ ok: true });
  });

  it("says so when nothing changed, and writes nothing", async () => {
    h.ctx = ctx("s-asha", "operator", []);
    h.prefs = [{ eventType: "alert-email:lead.created" }];
    expect(await saveAlertEmailsAction(alerts("s-asha", ["lead.created"]))).toEqual({ ok: true, message: "Nothing changed." });
    expect(h.audits).toEqual([]);
  });
});
