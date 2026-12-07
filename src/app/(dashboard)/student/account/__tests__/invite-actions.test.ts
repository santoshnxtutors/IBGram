// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Sending a parent invite: who may, and how often.
 *
 *   1. **Only the student.** The household was "the caller's first active
 *      membership", which for a parent is the child's. So a linked parent
 *      could add another parent, with scopes the child never chose, and the
 *      invite was filed under the parent's id, where the child never saw it.
 *   2. **Five a day.** The email goes out as `user.verification`, which the
 *      guard treats as transactional (no kill switch, no per-recipient cap),
 *      so the form was a relay to any address until the platform's hourly
 *      ceiling queued everybody else's mail.
 */

type Membership = { familyId: string; role: string };
type Invite = { invitedByUserId: string; createdAt: Date };

const h = vi.hoisted(() => ({
  memberships: [] as Membership[],
  invites: [] as Invite[],
  getServerUser: vi.fn(),
  sendGuardedEmail: vi.fn(),
}));

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  familyMember: {
    // `findFirst` is what the household lookup used before: the earliest membership, any role.
    findFirst: vi.fn(async () => h.memberships[0] ?? null),
    findMany: vi.fn(async () => h.memberships),
    create: vi.fn(async ({ data }: { data: Membership }) => void h.memberships.push(data)),
  },
  family: { create: vi.fn(async () => ({ id: "fam-new" })) },
  parentInvite: {
    count: vi.fn(
      async ({ where }: { where: { invitedByUserId: string; createdAt: { gte: Date } } }) =>
        h.invites.filter((i) => i.invitedByUserId === where.invitedByUserId && i.createdAt >= where.createdAt.gte)
          .length,
    ),
    updateMany: vi.fn(async () => ({ count: 0 })),
    create: vi.fn(async ({ data }: { data: { invitedByUserId: string; familyId: string } }) => {
      h.invites.push({ invitedByUserId: data.invitedByUserId, createdAt: new Date() });
      return data;
    }),
  },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.sendGuardedEmail }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/student/parent-invite-email", () => ({
  parentInviteEmail: () => ({ subject: "Asha has given you access", html: "<p>link</p>", text: "link" }),
}));
vi.mock("@/lib/student/payments", () => ({ isMissingSchema: () => false }));

const { sendParentInvite } = await import("../actions");

const invite = (to: string, extra: Record<string, string> = {}) => {
  const form = new FormData();
  form.set("to", to);
  for (const [key, value] of Object.entries(extra)) form.set(key, value);
  return sendParentInvite(null, form);
};

beforeEach(() => {
  vi.clearAllMocks();
  h.memberships = [];
  h.invites = [];
  h.getServerUser.mockResolvedValue({ id: "u-asha" });
  db.user.findUnique.mockResolvedValue({ id: "u-asha", firstName: "Asha", lastName: "Rao" });
  h.sendGuardedEmail.mockResolvedValue({ ok: true });
});

describe("sendParentInvite", () => {
  it("refuses a parent, and attaches nothing to the child's household", async () => {
    h.memberships = [{ familyId: "fam-child", role: "parent" }];

    const result = await invite("someone@example.com", { chat: "on" });

    expect(result).toEqual({ ok: false, message: "Only the student can invite a parent. Message us to add one." });
    expect(db.parentInvite.create).not.toHaveBeenCalled();
    expect(db.family.create).not.toHaveBeenCalled();
    expect(h.sendGuardedEmail).not.toHaveBeenCalled();
  });

  it("still lets the student invite into their own household", async () => {
    h.memberships = [{ familyId: "fam-own", role: "Student" }];

    expect(await invite("mum@example.com")).toMatchObject({ ok: true });
    expect(db.parentInvite.create).toHaveBeenCalledWith({ data: expect.objectContaining({ familyId: "fam-own" }) });
  });

  it("refuses the sixth invite in a day, with no row and no email", async () => {
    for (let n = 1; n <= 5; n += 1) expect(await invite(`parent${n}@example.com`)).toMatchObject({ ok: true });
    db.parentInvite.create.mockClear();
    h.sendGuardedEmail.mockClear();

    const sixth = await invite("parent6@example.com");

    expect(sixth.ok).toBe(false);
    expect(db.parentInvite.create).not.toHaveBeenCalled();
    expect(h.sendGuardedEmail).not.toHaveBeenCalled();
  });

  it("does not count invites from more than a day ago", async () => {
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000);
    h.invites = Array.from({ length: 5 }, () => ({ invitedByUserId: "u-asha", createdAt: yesterday }));

    expect(await invite("dad@example.com")).toMatchObject({ ok: true });
  });
});
