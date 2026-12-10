import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Accepting a parent invite is the one write that turns a link into access to
 * a child's record, and the token in that link is the whole credential. So the
 * action is tested against the database it actually relies on — a claim that
 * is a conditional `updateMany` — rather than against the pure rules alone,
 * which `family-invite-state.test.ts` already pins.
 *
 * What has to hold, and the bug each case stands in for:
 *
 *   1. **A dead link stays dead.** Expired, withdrawn or already used, the
 *      action refuses before it writes anything.
 *   2. **One link, one membership, even under a race.** Two tabs (or two
 *      people holding a forwarded link) both read the invite as pending; only
 *      `acceptedAt: null` in the WHERE of the claim makes the second one lose.
 *      Read-then-write would hand both of them a membership.
 *   3. **The database has the last word on expiry.** `expiresAt > now` sits in
 *      the claim itself, so a link that dies between the read and the write
 *      is refused by the one check a later edit cannot skip.
 *   4. **The membership carries what the student chose.** The permissions on
 *      the invite land on the `FamilyMember`, re-sanitised on the way.
 *   5. **No second row for a parent already in the household.** Two active
 *      rows give `permissions` two answers, and the loader would pick
 *      whichever it found first.
 *   6. **Not into a household with another student.** A parent's place is one
 *      row for the whole household, so the link would decide for a student who
 *      never sent it. Checked at accept time: a sibling may join after the
 *      link was sent.
 */

const NOW = Date.UTC(2026, 2, 15, 9, 30);
const DAY = 24 * 60 * 60_000;

type InviteRow = {
  id: string;
  token: string;
  familyId: string;
  studentId: string;
  invitedByUserId: string;
  channel: string;
  to: string;
  permissions: unknown;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  acceptedByUserId: string | null;
};

type MemberRow = {
  id: string;
  familyId: string;
  userId: string;
  role: string;
  isPrimary: boolean;
  joinedAt: Date;
  leftAt: Date | null;
  permissions: unknown;
};

/** The two tables the action touches, as rows. The mocks below read and write
 *  these, so a test asserts on what ended up stored, not on which call ran. */
const store = vi.hoisted(() => ({
  invite: null as unknown as InviteRow,
  members: [] as MemberRow[],
}));

const db = vi.hoisted(() => ({
  parentInvite: { findUnique: vi.fn(), updateMany: vi.fn() },
  user: { findUnique: vi.fn() },
  familyMember: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), create: vi.fn() },
  // The household's advisory lock; by default nothing else is waiting on it.
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
}));

const h = vi.hoisted(() => ({ getServerUser: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/student/payments", () => ({
  // Restated rather than imported, because the module it lives in is mocked.
  // Codes only, never a message.
  isMissingSchema: (error: unknown) => (error as { code?: string } | null)?.code === "P2021",
}));

const { acceptParentInvite } = await import("../actions");

function pendingInvite(over: Partial<InviteRow> = {}): InviteRow {
  return {
    id: "inv_1",
    token: "tok_live",
    familyId: "fam_A",
    studentId: "stu_1",
    invitedByUserId: "stu_1",
    channel: "email",
    to: "dad@example.com",
    permissions: { chat: true },
    createdAt: new Date(NOW - DAY),
    expiresAt: new Date(NOW + 6 * DAY),
    acceptedAt: null,
    revokedAt: null,
    acceptedByUserId: null,
    ...over,
  };
}

function form(token = "tok_live", extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.set("token", token);
  for (const [key, value] of Object.entries(extra)) data.set(key, value);
  return data;
}

const accept = (data = form()) => acceptParentInvite(null, data);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);

  store.invite = pendingInvite();
  store.members = [
    {
      id: "fm_student",
      familyId: "fam_A",
      userId: "stu_1",
      role: "student",
      isPrimary: true,
      joinedAt: new Date(NOW - 30 * DAY),
      leftAt: null,
      permissions: null,
    },
  ];

  h.getServerUser.mockResolvedValue({ id: "par_1", email: "dad@example.com" });
  db.user.findUnique.mockResolvedValue({ id: "par_1", email: "dad@example.com", studentProfile: null });

  // A copy, as a SELECT returns one: what the action read must not change
  // under it when the stored row does.
  db.parentInvite.findUnique.mockImplementation(async ({ where }: { where: { token: string } }) =>
    where.token === store.invite.token ? { ...store.invite } : null,
  );

  // A conditional UPDATE, honouring exactly the conditions the action puts in
  // its WHERE, so dropping one from the action makes these tests fail.
  db.parentInvite.updateMany.mockImplementation(
    async ({ where, data }: { where: Record<string, unknown>; data: Partial<InviteRow> }) => {
      const row = store.invite;
      const gt = (where.expiresAt as { gt?: Date } | undefined)?.gt;
      const open =
        where.id === row.id &&
        (!("acceptedAt" in where) || row.acceptedAt === null) &&
        (!("revokedAt" in where) || row.revokedAt === null) &&
        (gt === undefined || row.expiresAt.getTime() > gt.getTime());
      if (!open) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
  );

  db.familyMember.findFirst.mockImplementation(
    async ({ where }: { where: { familyId: string; userId: string; leftAt?: null } }) =>
      store.members.find(
        (m) =>
          m.familyId === where.familyId &&
          m.userId === where.userId &&
          (!("leftAt" in where) || m.leftAt === null),
      ) ?? null,
  );
  db.familyMember.findMany.mockImplementation(async ({ where }: { where: { familyId: string; leftAt?: null } }) =>
    store.members
      .filter((m) => m.familyId === where.familyId && (!("leftAt" in where) || m.leftAt === null))
      .map((m) => ({ ...m })),
  );
  db.familyMember.create.mockImplementation(async ({ data }: { data: Omit<MemberRow, "id" | "leftAt"> }) => {
    const row: MemberRow = { id: "fm_new", leftAt: null, ...data };
    store.members.push(row);
    return row;
  });
  db.familyMember.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Partial<MemberRow> }) => {
      const row = store.members.find((m) => m.id === where.id)!;
      Object.assign(row, data);
      return row;
    },
  );

  db.$transaction.mockImplementation(async (run: (tx: typeof db) => Promise<unknown>) => run(db));
});

afterEach(() => {
  vi.useRealTimers();
});

const parents = () => store.members.filter((m) => m.userId === "par_1");

describe("acceptParentInvite — a dead link stays dead", () => {
  it("refuses an expired link, including one at the exact moment it expires", async () => {
    // The deadline is the first moment the link is dead. A passwordless
    // credential rounds against itself.
    store.invite = pendingInvite({ expiresAt: new Date(NOW) });

    expect(await accept()).toEqual({ ok: false, message: expect.stringContaining("expired") });
    expect(db.parentInvite.updateMany).not.toHaveBeenCalled();
    expect(parents()).toEqual([]);
  });

  it("refuses a link the student withdrew", async () => {
    store.invite = pendingInvite({ revokedAt: new Date(NOW - 60_000) });

    expect(await accept()).toEqual({ ok: false, message: expect.stringContaining("withdrawn") });
    expect(db.parentInvite.updateMany).not.toHaveBeenCalled();
    expect(parents()).toEqual([]);
  });

  it("refuses a link that was already used, and points its holder at signing in", async () => {
    store.invite = pendingInvite({ acceptedAt: new Date(NOW - DAY), acceptedByUserId: "par_1" });

    expect(await accept()).toEqual({ ok: false, message: expect.stringContaining("already been used") });
    expect(db.parentInvite.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a token that is not one of ours", async () => {
    expect(await accept(form("tok_guess"))).toEqual({
      ok: false,
      message: expect.stringContaining("not one of ours"),
    });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("checks the address on the account, never one the form claims", async () => {
    // The address is the second factor behind the token. A field the browser
    // controls is not a factor, so a forwarded link stays useless to whoever
    // it was forwarded to, however the form is filled in.
    db.user.findUnique.mockResolvedValue({ id: "par_1", email: "stranger@example.com", studentProfile: null });

    const result = await accept(form("tok_live", { email: "dad@example.com" }));

    expect(result).toEqual({ ok: false, message: expect.stringContaining("different email address") });
    expect(parents()).toEqual([]);
  });

  it("does not read the invite for somebody who is not signed in", async () => {
    h.getServerUser.mockResolvedValue(null);

    expect(await accept()).toEqual({ ok: false, message: "Please sign in again." });
    expect(db.parentInvite.findUnique).not.toHaveBeenCalled();
  });
});

describe("acceptParentInvite — one link, one membership", () => {
  it("lets exactly one of two racing accepts through", async () => {
    // Both reads finish before either claim starts, which is the interleaving
    // that breaks read-then-write: both see a pending link and both pass the
    // pure rules. The count the claim returns is all that separates them.
    let release!: () => void;
    const bothRead = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    db.parentInvite.findUnique.mockImplementation(async () => {
      const snapshot = { ...store.invite };
      reads += 1;
      if (reads === 2) release();
      await bothRead;
      return snapshot;
    });

    const results = await Promise.all([accept(), accept()]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, message: expect.stringContaining("already been used") },
    ]);
    expect(parents()).toHaveLength(1);
    expect(store.invite.acceptedByUserId).toBe("par_1");
  });

  it("puts every condition that makes a token spendable in the claim itself", async () => {
    await accept();

    expect(db.parentInvite.updateMany.mock.calls[0]![0].where).toEqual({
      id: "inv_1",
      acceptedAt: null,
      revokedAt: null,
      expiresAt: { gt: new Date(NOW) },
    });
  });

  it("refuses a link that expires between the read and the claim", async () => {
    // What the action read was live; what the database holds by the time of
    // the claim is not. Only the expiry in the WHERE can see that.
    db.parentInvite.findUnique.mockImplementation(async () => {
      const snapshot = { ...store.invite };
      store.invite.expiresAt = new Date(NOW - 1);
      return snapshot;
    });

    expect(await accept()).toMatchObject({ ok: false });
    expect(store.invite.acceptedAt).toBeNull();
    expect(parents()).toEqual([]);
  });
});

describe("acceptParentInvite — what the membership says", () => {
  it("writes the parent into the household with the permissions the invite carried", async () => {
    const result = await accept();

    expect(result.ok).toBe(true);
    expect(parents()).toEqual([
      expect.objectContaining({
        familyId: "fam_A",
        userId: "par_1",
        role: "parent",
        // A student invites a viewer, never a co-owner of the household.
        isPrimary: false,
        joinedAt: new Date(NOW),
        permissions: { chat: true },
      }),
    ]);
    expect(store.invite).toMatchObject({ acceptedAt: new Date(NOW), acceptedByUserId: "par_1" });
  });

  it("keeps only real optional grants from a stored invite", async () => {
    // The row sat in a table for days. `money: false` would be a lie a
    // settings screen could render, and `"true"` or an unknown key is not a
    // consent. This is the last point before the grant goes live.
    store.invite = pendingInvite({ permissions: { chat: "true", money: false, admin: true } });

    await accept();

    expect(parents()[0]!.permissions).toEqual({});
  });

  it("updates a parent already in the household instead of adding a second row", async () => {
    store.members.push({
      id: "fm_dad",
      familyId: "fam_A",
      userId: "par_1",
      role: "guardian",
      isPrimary: false,
      joinedAt: new Date(NOW - 10 * DAY),
      leftAt: null,
      permissions: {},
    });

    expect((await accept()).ok).toBe(true);

    expect(db.familyMember.create).not.toHaveBeenCalled();
    // The newer invite is the more recent statement of what the student wants
    // shared, so its grants win.
    expect(parents()).toEqual([
      expect.objectContaining({ id: "fm_dad", role: "parent", permissions: { chat: true } }),
    ]);
  });

  it("gives a parent who left and came back a new dated row, leaving the old one as history", async () => {
    // Memberships are dated rather than deleted, so a payment made while
    // somebody was in the family stays explainable. Reviving the ended row
    // would rewrite when they left.
    const left: MemberRow = {
      id: "fm_dad_before",
      familyId: "fam_A",
      userId: "par_1",
      role: "parent",
      isPrimary: false,
      joinedAt: new Date(NOW - 90 * DAY),
      leftAt: new Date(NOW - 60 * DAY),
      permissions: {},
    };
    store.members.push({ ...left });

    expect((await accept()).ok).toBe(true);

    expect(parents()).toHaveLength(2);
    expect(parents()[0]).toEqual(left);
    expect(parents()[1]).toMatchObject({ leftAt: null, permissions: { chat: true } });
  });
});

describe("acceptParentInvite — a household with another student", () => {
  beforeEach(() => {
    // Joined an hour ago, a day after the link was sent.
    store.members.push({
      id: "fm_sibling",
      familyId: "fam_A",
      userId: "stu_2",
      role: "Student",
      isPrimary: false,
      joinedAt: new Date(NOW - 60 * 60_000),
      leftAt: null,
      permissions: null,
    });
  });

  it("refuses a link sent before the sibling joined, and leaves it unspent", async () => {
    expect(await accept()).toEqual({ ok: false, message: expect.stringContaining("more than one student") });

    expect(store.invite.acceptedAt).toBeNull();
    expect(parents()).toEqual([]);
  });

  it("does not let a re-invite widen what a parent already there sees", async () => {
    store.members.push({
      id: "fm_dad",
      familyId: "fam_A",
      userId: "par_1",
      role: "parent",
      isPrimary: false,
      joinedAt: new Date(NOW - 10 * DAY),
      leftAt: null,
      permissions: {},
    });

    expect((await accept()).ok).toBe(false);

    expect(db.familyMember.update).not.toHaveBeenCalled();
    expect(parents()).toEqual([expect.objectContaining({ id: "fm_dad", permissions: {} })]);
  });

  it("lets the link through once that student has left", async () => {
    store.members.find((m) => m.id === "fm_sibling")!.leftAt = new Date(NOW - 60_000);

    expect((await accept()).ok).toBe(true);
    expect(parents()).toEqual([expect.objectContaining({ permissions: { chat: true } })]);
  });
});

/**
 * The office adding somebody to the same household at the same moment. The
 * console's `addMember` holds the household's advisory lock to its commit, so
 * the accept waits on that lock and reads what it committed. Here the lock's
 * mock is where that commit lands: a read before the lock would miss it.
 */
describe("acceptParentInvite — the office changing the household at the same moment", () => {
  const officeAdds = (row: Omit<MemberRow, "familyId" | "isPrimary" | "joinedAt" | "leftAt" | "permissions">) =>
    db.$executeRaw.mockImplementationOnce(async () => {
      store.members.push({ familyId: "fam_A", isPrimary: false, joinedAt: new Date(NOW), leftAt: null, permissions: {}, ...row });
      return 1;
    });

  it("waits on the household's lock, then updates the place the office just gave this account", async () => {
    officeAdds({ id: "fm_by_office", userId: "par_1", role: "parent" });

    expect((await accept()).ok).toBe(true);

    expect(db.$executeRaw.mock.calls[0]!.slice(1)).toEqual(["family:fam_A"]);
    expect(db.familyMember.create).not.toHaveBeenCalled();
    expect(parents()).toEqual([expect.objectContaining({ id: "fm_by_office", leftAt: null, permissions: { chat: true } })]);
  });

  it("refuses, with the link unspent, when the office adds a student while it waits", async () => {
    officeAdds({ id: "fm_sibling", userId: "stu_2", role: "student" });

    expect(await accept()).toEqual({ ok: false, message: expect.stringContaining("more than one student") });

    expect(store.invite.acceptedAt).toBeNull();
    expect(parents()).toEqual([]);
  });
});
