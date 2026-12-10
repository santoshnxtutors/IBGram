import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Families: the four properties the console cannot show you.
 *
 *   1. Leaving a family sets `leftAt`. The row stays, so the current roster
 *      shrinks while the history does not — this is what keeps a payment made
 *      during a past membership explainable.
 *   2. Exactly one primary contact. Promotion demotes the incumbent in the same
 *      transaction, and a departed member cannot hold it.
 *   3. A consent record carries the exact statement that was shown. Consent to
 *      wording nobody kept is not consent you can demonstrate later.
 *   4. Withdrawing consent sets `revokedAt`. Nothing is ever deleted, and the
 *      first withdrawal's date is never rewritten.
 *
 * The real audit spine runs: `mutate()` writes its row inside the same
 * transaction as the change, so every spec here also asserts that a change
 * without an audit row is impossible rather than merely discouraged.
 */

/* -------------------------------------------------------------------------- */
/* In-memory database                                                         */
/* -------------------------------------------------------------------------- */

type Row = Record<string, unknown> & { id: string };

const db = {
  family: [] as Row[],
  familyMember: [] as Row[],
  consentRecord: [] as Row[],
  user: [] as Row[],
  auditLog: [] as Row[],
};

/**
 * While set, reads made outside a transaction (the checks before a write)
 * answer from this copy of the database: see `raced`.
 */
let staleDb: typeof db | null = null;
const rowsOf = (table: keyof typeof db) => (staleDb && txDepth === 0 ? staleDb : db)[table];

/** Advisory locks taken, by the statement and its key. */
const locks: string[] = [];

/** Deletes are the thing these specs forbid, so every one is recorded. */
const deletes: string[] = [];
let nextId = 1;
const id = (prefix: string) => `${prefix}-${nextId++}`;

/** The signed-in staff member's level; "viewer" holds people.view and not families.manage. */
let staffLevel = "owner";
/** False on a database without `FamilyMember.permissions`, a later migration (student/001) than the table. */
let permissionsColumn = true;

/** Postgres's answer to a statement naming the column the database does not have. */
function refuseMissingColumn(
  table: string,
  args: { select?: Record<string, unknown>; data?: Record<string, unknown> } = {},
): void {
  if (permissionsColumn) return;
  const memberSelect =
    table === "family" ? (args.select?.members as { select?: Record<string, unknown> } | undefined)?.select : args.select;
  const names = (fields: Record<string, unknown> | undefined) => Boolean(fields && "permissions" in fields);
  if ((table === "family" || table === "familyMember") && (names(memberSelect) || (table === "familyMember" && names(args.data)))) {
    throw Object.assign(new Error("The column `FamilyMember.permissions` does not exist."), { code: "P2022" });
  }
}

function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    if (key === "OR") {
      const clauses = condition as Array<Record<string, unknown>>;
      if (!clauses.some((clause) => matches(row, clause))) return false;
      continue;
    }
    const value = row[key];
    if (condition === null) {
      if (value !== null && value !== undefined) return false;
      continue;
    }
    if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
      const spec = condition as Record<string, unknown>;
      if ("equals" in spec) {
        // A JSON filter; `AnyNull` is a value never set.
        const wanted = spec.equals === Prisma.AnyNull ? null : spec.equals;
        if (JSON.stringify(value ?? null) !== JSON.stringify(wanted)) return false;
        continue;
      }
      if ("in" in spec) {
        if (!(spec.in as unknown[]).includes(value)) return false;
        continue;
      }
      if ("contains" in spec) {
        const needle = String(spec.contains).toLowerCase();
        if (!String(value ?? "").toLowerCase().includes(needle)) return false;
        continue;
      }
      if ("not" in spec) {
        if (value === spec.not) return false;
        continue;
      }
      if ("some" in spec) continue; // only used by familiesForUser, not exercised here
      continue;
    }
    if (value !== condition) return false;
  }
  return true;
}

/** Relations the code actually reads, hydrated on the way out. */
function hydrate(table: keyof typeof db, row: Row): Row {
  if (table === "family") {
    const members = db.familyMember
      .filter((member) => member.familyId === row.id)
      .sort((a, b) => Number(a.joinedAt) - Number(b.joinedAt))
      .map((member) => hydrate("familyMember", member));
    return { ...row, members };
  }
  if (table === "familyMember") {
    return { ...row, user: db.user.find((user) => user.id === row.userId) ?? null };
  }
  return row;
}

function delegate(table: keyof typeof db) {
  type Args = { where?: Record<string, unknown>; select?: Record<string, unknown> };
  return {
    findMany: async (args: Args & { take?: number } = {}) => {
      refuseMissingColumn(table, args);
      return rowsOf(table)
        .filter((row) => matches(row, args.where))
        .slice(0, args.take ?? undefined)
        .map((row) => hydrate(table, row));
    },
    findFirst: async (args: Args = {}) => {
      refuseMissingColumn(table, args);
      const row = rowsOf(table).find((candidate) => matches(candidate, args.where));
      return row ? hydrate(table, row) : null;
    },
    findUnique: async (args: Args & { where: Record<string, unknown> }) => {
      refuseMissingColumn(table, args);
      const row = rowsOf(table).find((candidate) => matches(candidate, args.where));
      return row ? hydrate(table, row) : null;
    },
    count: async (args: { where?: Record<string, unknown> } = {}) =>
      rowsOf(table).filter((row) => matches(row, args.where)).length,
    create: async (args: { data: Record<string, unknown> }) => {
      // User.email and User.username are unique: Postgres refuses a second one.
      if (table === "user" && db.user.some((row) => row.email === args.data.email || row.username === args.data.username)) {
        throw Object.assign(new Error("Unique constraint failed on the fields: (`email`)"), { code: "P2002" });
      }
      const row: Row = { id: id(table), createdAt: new Date(), updatedAt: new Date(), ...args.data } as Row;
      // Prisma applies schema defaults; the ones this code relies on.
      if (table === "familyMember") {
        row.joinedAt ??= new Date();
        row.leftAt ??= null;
        row.isPrimary ??= false;
      }
      if (table === "family") row.primaryContactId ??= null;
      if (table === "consentRecord") row.revokedAt ??= null;
      db[table].push(row);
      return hydrate(table, row);
    },
    update: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const row = db[table].find((candidate) => matches(candidate, args.where));
      if (!row) throw Object.assign(new Error("Record to update not found."), { code: "P2025" });
      Object.assign(row, args.data, { updatedAt: new Date() });
      return hydrate(table, row);
    },
    updateMany: async (args: { where?: Record<string, unknown>; data: Record<string, unknown> }) => {
      refuseMissingColumn(table, args);
      const rows = db[table].filter((row) => matches(row, args.where));
      for (const row of rows) Object.assign(row, args.data);
      return { count: rows.length };
    },
    delete: async () => {
      deletes.push(table);
      throw new Error(`${table}.delete must never be called — membership and consent are dated, not deleted.`);
    },
    deleteMany: async () => {
      deletes.push(table);
      throw new Error(`${table}.deleteMany must never be called.`);
    },
  };
}

/** Audit rows written by `mutate()` while a transaction was open. */
let txDepth = 0;
const auditedInsideTx: boolean[] = [];
/** Transactions opened, so a test can tell a refusal inside one from a check before it. */
let transactions = 0;
/** The latest transaction's statements in order, "lock" for the advisory lock: the lock has to come first. */
const txTrail: string[] = [];

/** The client a transaction hands its callback, noting each statement in `txTrail`. */
function traced<C extends object>(client: C): C {
  const note = (name: string, call: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
    txTrail.push(name);
    return call(...args);
  };
  return new Proxy(client, {
    get(target, table: string) {
      const value = (target as Record<string, unknown>)[table];
      if (typeof value === "function") return note("lock", value as (...args: unknown[]) => unknown);
      const methods = value as Record<string, (...args: unknown[]) => unknown>;
      return new Proxy(methods, { get: (_, method: string) => note(`${table}.${method}`, methods[method]!) });
    },
  });
}

vi.mock("@/lib/db", () => {
  const delegates = {
    family: delegate("family"),
    familyMember: delegate("familyMember"),
    consentRecord: delegate("consentRecord"),
    user: {
      ...delegate("user"),
      // access.ts resolves the signed-in staff member through `user.findFirst`
      // (by username) selecting `staffMember`; families.ts uses the same
      // delegate to look up an account by address and never selects it.
      findFirst: async (args: { where?: Record<string, unknown>; select?: Record<string, unknown> } = {}) => {
        if (args.select && "staffMember" in args.select) {
          return {
            id: "staff-user",
            username: "asha",
            email: "asha@ibgram.com",
            staffMember: { id: "staff-1", level: staffLevel, status: "active", grants: [], scopes: [] },
          };
        }
        const row = rowsOf("user").find((candidate) => matches(candidate, args.where));
        return row ? hydrate("user", row) : null;
      },
    },
    // `pg_advisory_xact_lock`: only recorded, as these specs run one transaction at a time.
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      locks.push(`${strings.join("?")} ${values.join(" ")}`);
      return 1;
    },
    auditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        auditedInsideTx.push(txDepth > 0);
        const row: Row = { id: id("audit"), createdAt: new Date(), ...args.data } as Row;
        db.auditLog.push(row);
        return row;
      },
    },
  };

  return {
    prisma: {
      ...delegates,
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
        transactions += 1;
        txDepth += 1;
        // A snapshot, so a thrown callback can be shown to have rolled back.
        const snapshot = JSON.stringify({
          family: db.family,
          familyMember: db.familyMember,
          consentRecord: db.consentRecord,
        });
        txTrail.length = 0;
        try {
          return await fn(traced(delegates));
        } catch (error) {
          const restored = JSON.parse(snapshot) as typeof db;
          db.family = restored.family.map(reviveDates);
          db.familyMember = restored.familyMember.map(reviveDates);
          db.consentRecord = restored.consentRecord.map(reviveDates);
          throw error;
        } finally {
          txDepth -= 1;
        }
      },
    },
  };
});

/** JSON round-trips Dates to strings; the code compares them as Dates. */
function reviveDates(row: Row): Row {
  const out: Row = { ...row };
  for (const key of ["createdAt", "updatedAt", "joinedAt", "leftAt", "revokedAt"]) {
    const value = out[key];
    if (typeof value === "string") out[key] = new Date(value);
  }
  return out;
}

vi.mock("../admin-auth", () => ({
  getAdminSession: vi.fn(async () => ({
    username: "asha",
    email: "asha@ibgram.com",
    role: "owner",
    permissions: [],
    issuedAt: 1,
    expiresAt: 9_999_999_999_999,
  })),
}));

/** No SMTP in a unit test; `inviteParent` runs only for its audit row. */
vi.mock("@/lib/mail", () => ({
  emailLayout: (heading: string, body: string) => `${heading}${body}`,
}));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/email-templates/send", () => ({ sendTemplatedEmail: vi.fn(async () => ({ ok: true })) }));

import {
  FamilyError,
  addMember,
  createFamily,
  currentRoster,
  endMembership,
  familiesForUser,
  formerMembers,
  inviteParent,
  listConsents,
  listFamilies,
  loadFamily,
  primaryContactOf,
  recordConsent,
  revokeConsent,
  roleLabel,
  setParentPermissions,
  setPrimaryContact,
} from "../families";

const REASON = "Parent asked us to split the household — ticket 4120.";

function seedUser(email: string, firstName: string): string {
  const row: Row = {
    id: id("user"),
    email,
    username: email.split("@")[0]!,
    firstName,
    lastName: "Menon",
    status: "active",
    deletedAt: null,
  } as Row;
  db.user.push(row);
  return row.id;
}

beforeEach(() => {
  db.family = [];
  db.familyMember = [];
  db.consentRecord = [];
  db.user = [];
  db.auditLog = [];
  deletes.length = 0;
  auditedInsideTx.length = 0;
  locks.length = 0;
  staleDb = null;
  nextId = 1;
  staffLevel = "owner";
  permissionsColumn = true;
});

/* -------------------------------------------------------------------------- */

describe("currentRoster", () => {
  const base = { isPrimary: false };

  it("excludes a member who has left and keeps them in history", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const members = [
      { ...base, id: "a", leftAt: null },
      { ...base, id: "b", leftAt: new Date("2026-01-15T00:00:00Z") },
    ];

    expect(currentRoster(members, now).map((m) => m.id)).toEqual(["a"]);
    expect(formerMembers(members, now).map((m) => m.id)).toEqual(["b"]);
    // The source array is untouched: history is the same rows, not a copy that
    // can drift from the roster.
    expect(members).toHaveLength(2);
  });

  it("keeps a membership whose end date is still in the future", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const members = [{ ...base, id: "a", leftAt: new Date("2026-09-01T00:00:00Z") }];
    expect(currentRoster(members, now)).toHaveLength(1);
    expect(formerMembers(members, now)).toHaveLength(0);
  });

  it("reads an ISO string leftAt, which is what a client component receives", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const members = [
      { ...base, id: "a", leftAt: "2026-01-15T00:00:00.000Z" },
      { ...base, id: "b", leftAt: null },
    ];
    expect(currentRoster(members, now).map((m) => m.id)).toEqual(["b"]);
  });

  it("never reports a departed member as the primary contact", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const members = [
      { id: "gone", isPrimary: true, leftAt: new Date("2026-02-01T00:00:00Z") },
      { id: "here", isPrimary: false, leftAt: null },
    ];
    expect(primaryContactOf(members, now)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */

describe("membership", () => {
  it("ends a membership by dating it, and never deletes the row", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    const added = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });

    const result = await endMembership({ familyId: family.id, memberId: added.memberId, reason: REASON });

    expect(result.label).toBe("Priya Menon");
    expect(db.familyMember).toHaveLength(1);
    expect(db.familyMember[0]!.leftAt).toBeInstanceOf(Date);
    expect(deletes).toEqual([]);

    const loaded = await loadFamily(family.id);
    expect(loaded!.current).toHaveLength(0);
    expect(loaded!.former).toHaveLength(1);
    expect(loaded!.members).toHaveLength(1);
  });

  it("refuses to re-date a membership that already ended", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    const added = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });
    await endMembership({ familyId: family.id, memberId: added.memberId, reason: REASON });
    const firstLeftAt = db.familyMember[0]!.leftAt;

    await expect(
      endMembership({ familyId: family.id, memberId: added.memberId, reason: REASON }),
    ).rejects.toThrow(FamilyError);
    expect(db.familyMember[0]!.leftAt).toBe(firstLeftAt);
  });

  it("refuses an end with no written reason, and changes nothing", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    const added = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });

    await expect(endMembership({ familyId: family.id, memberId: added.memberId, reason: "bye" })).rejects.toThrow();
    expect(db.familyMember[0]!.leftAt).toBeNull();
  });

  it("lets a former member rejoin as a new, separately dated row", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    const first = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });
    await endMembership({ familyId: family.id, memberId: first.memberId, reason: REASON });

    const second = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });

    expect(second.memberId).not.toBe(first.memberId);
    expect(db.familyMember).toHaveLength(2);
    const loaded = await loadFamily(family.id);
    expect(loaded!.current).toHaveLength(1);
    expect(loaded!.former).toHaveLength(1);
  });

  it("refuses to add somebody who is already in the family", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });

    await expect(
      addMember({ familyId: family.id, email: "priya@example.com", role: "parent" }),
    ).rejects.toThrow(/already in this family/);
  });

  it("refuses an address with no account rather than inventing one", async () => {
    const family = await createFamily({ name: "Menon household" });
    await expect(
      addMember({ familyId: family.id, email: "nobody@example.com", role: "parent" }),
    ).rejects.toThrow(/No account uses/);
    expect(db.user).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- */

describe("a student joining a household with linked parents", () => {
  /**
   * A parent's grant is one row for the whole household, so chat Aarav switched
   * on while he was the only student would open Diya's tutor chats to Priya the
   * moment the office added Diya — and Diya was never asked.
   */
  async function household() {
    const family = await createFamily({ name: "Menon household" });
    for (const [email, name] of [["aarav@example.com", "Aarav"], ["priya@example.com", "Priya"], ["raj@example.com", "Raj"], ["diya@example.com", "Diya"]]) {
      seedUser(email!, name!);
    }
    await addMember({ familyId: family.id, email: "aarav@example.com", role: "student" });
    const priya = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });
    const raj = await addMember({ familyId: family.id, email: "raj@example.com", role: "guardian" });
    const member = (memberId: string) => db.familyMember.find((row) => row.id === memberId)!;
    member(priya.memberId).permissions = { chat: true };
    return { family, priya: member(priya.memberId), raj: member(raj.memberId) };
  }

  it("switches off chat a parent held, in the same transaction, and names it on the audit row", async () => {
    const { family, priya, raj } = await household();

    const diya = await addMember({ familyId: family.id, email: "diya@example.com", role: "student" });

    expect(diya.permissionsOffFor).toEqual(["Priya Menon"]);
    expect(priya.permissions).toEqual({});
    // Raj never held anything beyond the defaults, so his row is not touched.
    expect(raj.permissions).toBeUndefined();
    const row = db.auditLog.filter((candidate) => candidate.action === "family.member.add").at(-1)!;
    expect(row.afterJson).toMatchObject({
      role: "student",
      memberId: diya.memberId,
      permissionsSwitchedOff: [{ memberId: priya.id, label: "Priya Menon", scopes: ["chat"] }],
    });
    expect(auditedInsideTx.every(Boolean)).toBe(true);
  });

  it("leaves a parent's grant alone when the one joining is not a student", async () => {
    const { family, priya } = await household();

    const added = await addMember({ familyId: family.id, email: "diya@example.com", role: "guardian" });

    expect(added.permissionsOffFor).toEqual([]);
    expect(priya.permissions).toEqual({ chat: true });
  });

  it("keeps the grant when the add rolls back", async () => {
    const { family, priya } = await household();
    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: { auditLog: { create: (args: unknown) => Promise<unknown> } };
    };
    const original = prisma.auditLog.create;
    prisma.auditLog.create = async () => {
      throw new Error("connection terminated");
    };

    await expect(addMember({ familyId: family.id, email: "diya@example.com", role: "student" })).rejects.toThrow(
      /connection terminated/,
    );
    prisma.auditLog.create = original;

    expect(db.familyMember.find((row) => row.id === priya.id)!.permissions).toEqual({ chat: true });
    expect(db.familyMember.some((row) => row.userId === db.user.find((u) => u.email === "diya@example.com")!.id)).toBe(false);
  });

  // A record's audit trail reads rows by the person's account id (student-360.ts).
  it("files the add on the joining account, and names a switch-off only when there was one", async () => {
    const { family } = await household();
    const userId = (email: string) => db.user.find((u) => u.email === email)!.id;
    seedUser("kabir@example.com", "Kabir");

    await addMember({ familyId: family.id, email: "diya@example.com", role: "student" });
    await addMember({ familyId: family.id, email: "kabir@example.com", role: "guardian" });

    const [diya, kabir] = db.auditLog.filter((row) => row.action === "family.member.add").slice(-2);
    expect(diya).toMatchObject({ entityType: "User", entityId: userId("diya@example.com") });
    expect(diya!.afterJson).toHaveProperty("permissionsSwitchedOff");
    // The trail lists the keys that changed; an empty list there read as a switch-off.
    expect(kabir).toMatchObject({ entityType: "User", entityId: userId("kabir@example.com") });
    expect(kabir!.afterJson).not.toHaveProperty("permissionsSwitchedOff");
  });

  it("adds a student on a database without FamilyMember.permissions, with no grant to switch off", async () => {
    const { family } = await household();
    permissionsColumn = false;

    const diya = await addMember({ familyId: family.id, email: "diya@example.com", role: "student" });

    expect(diya.permissionsOffFor).toEqual([]);
    expect(db.familyMember.some((row) => row.id === diya.memberId)).toBe(true);
  });

  it("does not skip the switch-off when the column check fails for another reason", async () => {
    const { family, priya } = await household();
    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: { familyMember: { findFirst: (args: unknown) => Promise<unknown> } };
    };
    const original = prisma.familyMember.findFirst;
    prisma.familyMember.findFirst = async (args) => {
      if ((args as { select?: Record<string, unknown> }).select?.permissions) throw new Error("connection terminated");
      return original(args);
    };

    await expect(addMember({ familyId: family.id, email: "diya@example.com", role: "student" })).rejects.toThrow(
      /connection terminated/,
    );
    prisma.familyMember.findFirst = original;

    expect(priya.permissions).toEqual({ chat: true });
    expect(db.familyMember.some((row) => row.userId === db.user.find((u) => u.email === "diya@example.com")!.id)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */

describe("a parent's chat, set from the console", () => {
  /** Aarav and Diya are students. Priya's chat went off when Diya joined. */
  async function household() {
    const family = await createFamily({ name: "Menon household" });
    for (const [email, name] of [["aarav@example.com", "Aarav"], ["priya@example.com", "Priya"], ["diya@example.com", "Diya"]]) {
      seedUser(email!, name!);
    }
    await addMember({ familyId: family.id, email: "aarav@example.com", role: "student" });
    const added = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });
    const priya = db.familyMember.find((row) => row.id === added.memberId)!;
    priya.permissions = { chat: true };
    await addMember({ familyId: family.id, email: "diya@example.com", role: "student" });
    return { family, priya };
  }
  const changes = () => db.auditLog.filter((row) => row.action === "family.parent_permissions_changed");

  it("turns it back on for every student, filed on the parent's own record with the reason", async () => {
    const { family, priya } = await household();
    expect(priya.permissions).toEqual({});

    const result = await setParentPermissions({
      familyId: family.id,
      memberId: priya.id,
      // Only the optional scopes survive, as on the student's own control.
      permissions: { chat: true, money: false, admin: true },
      reason: REASON,
    });

    expect(result).toEqual({
      label: "Priya Menon",
      familyName: "Menon household",
      granted: ["chat"],
      students: ["Aarav Menon", "Diya Menon"],
    });
    expect(priya.permissions).toEqual({ chat: true });
    const [row] = changes();
    expect(row).toMatchObject({
      entityType: "User",
      entityId: priya.userId,
      beforeJson: { permissions: {} },
      afterJson: { permissions: { chat: true } },
    });
    expect(row!.metadata).toMatchObject({ reason: REASON, familyId: family.id, memberId: priya.id });
    expect(auditedInsideTx.every(Boolean)).toBe(true);

    await setParentPermissions({ familyId: family.id, memberId: priya.id, permissions: { chat: false }, reason: REASON });
    expect(priya.permissions).toEqual({});
    expect(changes()).toHaveLength(2);
  });

  it("refuses without a written reason, and changes nothing", async () => {
    const { family, priya } = await household();

    await expect(
      setParentPermissions({ familyId: family.id, memberId: priya.id, permissions: { chat: true }, reason: "pls" }),
    ).rejects.toMatchObject({ reason: "no-reason" });
    expect(priya.permissions).toEqual({});
    expect(changes()).toHaveLength(0);
  });

  it("is not there for somebody without families.manage", async () => {
    const { family, priya } = await household();
    staffLevel = "viewer";

    await expect(
      setParentPermissions({ familyId: family.id, memberId: priya.id, permissions: { chat: true }, reason: REASON }),
    ).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    expect(priya.permissions).toEqual({});
    expect(changes()).toHaveLength(0);
  });

  it("refuses a student's row, a member of another family, a member who left, and a setting already held", async () => {
    const { family, priya } = await household();
    const aarav = db.familyMember.find((row) => row.role === "student")!;
    const other = await createFamily({ name: "Shah household" });
    const set = (familyId: string, memberId: string, chat = true) =>
      setParentPermissions({ familyId, memberId, permissions: { chat }, reason: REASON });

    await expect(set(family.id, aarav.id)).rejects.toThrow(/Only a parent or guardian has these settings/);
    await expect(set(other.id, priya.id)).rejects.toThrow(/not in this family/);
    await expect(set(family.id, priya.id, false)).rejects.toThrow(/already has that setting/);
    await endMembership({ familyId: family.id, memberId: priya.id, reason: REASON });
    await expect(set(family.id, priya.id)).rejects.toThrow(/has left this family/);

    expect(aarav.permissions).toBeUndefined();
    expect(priya.permissions).toEqual({});
    expect(changes()).toHaveLength(0);
  });
});

describe("a parent's grant on the open family", () => {
  async function household() {
    const family = await createFamily({ name: "Menon household" });
    for (const [email, name] of [["priya@example.com", "Priya"], ["raj@example.com", "Raj"], ["aarav@example.com", "Aarav"]]) {
      seedUser(email!, name!);
    }
    const priya = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });
    await addMember({ familyId: family.id, email: "raj@example.com", role: "guardian" });
    await addMember({ familyId: family.id, email: "aarav@example.com", role: "student" });
    db.familyMember.find((row) => row.id === priya.memberId)!.permissions = { chat: true, money: true };
    return family;
  }

  it("is read for the family the console has open, as the student's controls read it", async () => {
    const family = await household();

    const loaded = await loadFamily(family.id);

    expect(Object.fromEntries(loaded!.current.map((member) => [member.label, member.grants]))).toEqual({
      "Priya Menon": ["chat"],
      "Raj Menon": [],
      "Aarav Menon": [],
    });
    // The list views never show it, so they do not read it.
    expect((await listFamilies()).rows[0]!.members.every((member) => member.grants === null)).toBe(true);
  });

  it("is left unread on a database without the column, and the family still opens", async () => {
    const family = await household();
    permissionsColumn = false;

    const loaded = await loadFamily(family.id);

    expect(loaded!.current.map((member) => member.grants)).toEqual([null, null, null]);
  });
});

/* -------------------------------------------------------------------------- */

describe("primary contact", () => {
  it("holds exactly one primary across a promotion", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    seedUser("raj@example.com", "Raj");

    const priya = await addMember({
      familyId: family.id,
      email: "priya@example.com",
      role: "parent",
      makePrimary: true,
    });
    const raj = await addMember({ familyId: family.id, email: "raj@example.com", role: "parent" });

    const afterFirst = await loadFamily(family.id);
    expect(afterFirst!.current.filter((m) => m.isPrimary)).toHaveLength(1);
    expect(afterFirst!.payer!.label).toBe("Priya Menon");
    expect(afterFirst!.primaryOutOfSync).toBe(false);

    await setPrimaryContact({ familyId: family.id, memberId: raj.memberId });

    const afterMove = await loadFamily(family.id);
    expect(afterMove!.current.filter((m) => m.isPrimary)).toHaveLength(1);
    expect(afterMove!.payer!.label).toBe("Raj Menon");
    expect(afterMove!.primaryOutOfSync).toBe(false);
    // The demoted member is still in the family, just not paying.
    expect(afterMove!.current.find((m) => m.id === priya.memberId)!.isPrimary).toBe(false);
  });

  it("keeps the denormalised Family.primaryContactId in step with the flags", async () => {
    const family = await createFamily({ name: "Menon household" });
    const priyaId = seedUser("priya@example.com", "Priya");
    await addMember({ familyId: family.id, email: "priya@example.com", role: "parent", makePrimary: true });

    expect(db.family[0]!.primaryContactId).toBe(priyaId);
  });

  it("adding a second primary demotes the first rather than making two", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    seedUser("raj@example.com", "Raj");

    await addMember({ familyId: family.id, email: "priya@example.com", role: "parent", makePrimary: true });
    await addMember({ familyId: family.id, email: "raj@example.com", role: "guardian", makePrimary: true });

    const loaded = await loadFamily(family.id);
    expect(loaded!.current.filter((m) => m.isPrimary)).toHaveLength(1);
    expect(loaded!.payer!.label).toBe("Raj Menon");
  });

  it("clears the payer when the primary leaves, rather than leaving an absent one", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    const priya = await addMember({
      familyId: family.id,
      email: "priya@example.com",
      role: "parent",
      makePrimary: true,
    });

    await endMembership({ familyId: family.id, memberId: priya.memberId, reason: REASON });

    const loaded = await loadFamily(family.id);
    expect(loaded!.payer).toBeNull();
    expect(loaded!.primaryOutOfSync).toBe(false);
    expect(db.family[0]!.primaryContactId).toBeNull();
  });

  it("clears the payer pointer a merge left on the old account when the flagged payer leaves", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    const priya = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent", makePrimary: true });
    // A student merge moves the membership and leaves the pointer on the merged-away account.
    db.family[0]!.primaryContactId = "usr_merged_away";

    await endMembership({ familyId: family.id, memberId: priya.memberId, reason: REASON });

    expect(db.family[0]!.primaryContactId).toBeNull();
    expect((await loadFamily(family.id))!.primaryOutOfSync).toBe(false);
  });

  it("refuses to make a departed member the primary contact", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    const priya = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });
    await endMembership({ familyId: family.id, memberId: priya.memberId, reason: REASON });

    await expect(setPrimaryContact({ familyId: family.id, memberId: priya.memberId })).rejects.toThrow(
      /has left this family/,
    );
  });

  it("refuses a member id belonging to a different family", async () => {
    const one = await createFamily({ name: "Menon household" });
    const two = await createFamily({ name: "Shah household" });
    seedUser("priya@example.com", "Priya");
    const priya = await addMember({ familyId: one.id, email: "priya@example.com", role: "parent" });

    await expect(setPrimaryContact({ familyId: two.id, memberId: priya.memberId })).rejects.toThrow(
      /not in this family/,
    );
  });
});

/* -------------------------------------------------------------------------- */

describe("consent", () => {
  const STATEMENT =
    "I agree that IB Gram may record my child's online classes and keep the recording for 90 days.";

  it("records the statement verbatim, with its kind and who it belongs to", async () => {
    const family = await createFamily({ name: "Menon household" });
    const result = await recordConsent({ familyId: family.id, kind: "recording", statement: STATEMENT });

    expect(result.label).toBe("Class recording");
    expect(db.consentRecord).toHaveLength(1);
    const row = db.consentRecord[0]!;
    expect(row.statement).toBe(STATEMENT);
    expect(row.kind).toBe("recording");
    expect(row.granted).toBe(true);
    expect(row.familyId).toBe(family.id);
    expect(row.revokedAt).toBeNull();
  });

  it("files the record on the consent it created, the id each member's record reads it by", async () => {
    const family = await createFamily({ name: "Menon household" });
    const consent = await recordConsent({ familyId: family.id, kind: "recording", statement: STATEMENT });

    expect(db.auditLog.find((row) => row.action === "consent.record")).toMatchObject({
      entityType: "ConsentRecord",
      entityId: consent.id,
    });
  });

  it("does not record the operator's IP as the consenting person's", async () => {
    const family = await createFamily({ name: "Menon household" });
    await recordConsent({ familyId: family.id, kind: "marketing", statement: STATEMENT });

    // Asserting an absence on purpose: the only address available to a staff
    // member recording consent by phone is their own, and storing it would
    // claim the parent was sitting at the operator's desk.
    expect(db.consentRecord[0]!.ipAddress).toBeNull();
    expect(db.consentRecord[0]!.userAgent).toBeNull();
  });

  it("records a refusal as a row, not as the absence of one", async () => {
    const family = await createFamily({ name: "Menon household" });
    await recordConsent({
      familyId: family.id,
      kind: "marketing",
      statement: STATEMENT,
      granted: false,
    });
    expect(db.consentRecord[0]!.granted).toBe(false);
  });

  it("refuses a kind it does not know, so a crafted value cannot be stored", async () => {
    const family = await createFamily({ name: "Menon household" });
    await expect(
      recordConsent({ familyId: family.id, kind: "__proto__", statement: STATEMENT }),
    ).rejects.toThrow(FamilyError);
    await expect(
      recordConsent({ familyId: family.id, kind: "anything-goes", statement: STATEMENT }),
    ).rejects.toThrow(FamilyError);
    expect(db.consentRecord).toHaveLength(0);
  });

  it("refuses a statement too short to be the wording anyone agreed to", async () => {
    const family = await createFamily({ name: "Menon household" });
    await expect(
      recordConsent({ familyId: family.id, kind: "marketing", statement: "ok" }),
    ).rejects.toThrow(FamilyError);
    expect(db.consentRecord).toHaveLength(0);
  });

  it("refuses a record that belongs to nobody", async () => {
    await expect(recordConsent({ kind: "marketing", statement: STATEMENT })).rejects.toThrow(
      /family or a person/,
    );
  });

  it("revokes by dating the row, never by deleting it", async () => {
    const family = await createFamily({ name: "Menon household" });
    const consent = await recordConsent({ familyId: family.id, kind: "recording", statement: STATEMENT });

    const result = await revokeConsent({ consentId: consent.id, reason: REASON });

    expect(db.consentRecord).toHaveLength(1);
    expect(db.consentRecord[0]!.revokedAt).toBeInstanceOf(Date);
    expect(db.consentRecord[0]!.statement).toBe(STATEMENT);
    // `granted` is NOT flipped: it is what was agreed at the time, and
    // rewriting it would erase the fact that consent was once given.
    expect(db.consentRecord[0]!.granted).toBe(true);
    expect(result.revokedAt).toBeInstanceOf(Date);
    expect(deletes).toEqual([]);
  });

  it("keeps the first withdrawal date when revoked twice", async () => {
    const family = await createFamily({ name: "Menon household" });
    const consent = await recordConsent({ familyId: family.id, kind: "recording", statement: STATEMENT });
    await revokeConsent({ consentId: consent.id, reason: REASON });
    const first = db.consentRecord[0]!.revokedAt;

    await expect(revokeConsent({ consentId: consent.id, reason: REASON })).rejects.toThrow(
      /already withdrawn/,
    );
    expect(db.consentRecord[0]!.revokedAt).toBe(first);
  });

  it("refuses to withdraw a refusal, which has nothing to take back", async () => {
    const family = await createFamily({ name: "Menon household" });
    const consent = await recordConsent({
      familyId: family.id,
      kind: "marketing",
      statement: STATEMENT,
      granted: false,
    });

    await expect(revokeConsent({ consentId: consent.id, reason: REASON })).rejects.toThrow(
      /refusal, not a consent/,
    );
    // Dating a refusal as "revoked" would read as the refusal having been taken
    // back, which is the opposite of what happened.
    expect(db.consentRecord[0]!.revokedAt).toBeNull();
    expect(db.consentRecord[0]!.granted).toBe(false);
  });

  it("refuses a withdrawal with no written reason", async () => {
    const family = await createFamily({ name: "Menon household" });
    const consent = await recordConsent({ familyId: family.id, kind: "recording", statement: STATEMENT });

    await expect(revokeConsent({ consentId: consent.id, reason: "no" })).rejects.toThrow();
    expect(db.consentRecord[0]!.revokedAt).toBeNull();
  });

  it("labels a parental grant that does not clear paid bookings, and never sends the token hash", async () => {
    // Review: every one of these read "given", guardian-email requests nobody
    // confirmed included, while checkout refused them as missing.
    const family = await createFamily({ name: "Menon household" });
    const child = seedUser("aarav@example.com", "Aarav");
    await addMember({ familyId: family.id, email: "aarav@example.com", role: "student" });
    const base = { userId: child, kind: "parent-for-minor", granted: true, statement: STATEMENT, createdAt: new Date(), revokedAt: null };
    db.consentRecord.push(
      { ...base, id: "c-parent", grantedByUserId: "user-parent", confirmTokenHash: null, confirmedAt: null },
      { ...base, id: "c-tick", grantedByUserId: null, confirmTokenHash: null, confirmedAt: null },
      { ...base, id: "c-pending", grantedByUserId: null, confirmTokenHash: "hash-secret-1", confirmedAt: null },
      { ...base, id: "c-confirmed", grantedByUserId: null, confirmTokenHash: "hash-secret-2", confirmedAt: new Date() },
    );

    const consents = await listConsents(family.id);

    expect(Object.fromEntries(consents.map((c) => [c.id, c.label]))).toEqual({
      "c-parent": "Parent consent for a minor",
      "c-tick": "Parent consent for a minor (no parent or staff on record; does not clear paid bookings)",
      "c-pending": "Parent consent for a minor (guardian email, not confirmed; does not clear paid bookings)",
      "c-confirmed": "Parent consent for a minor (guardian email, confirmed; does not clear paid bookings)",
    });
    expect(JSON.stringify(consents)).not.toContain("hash-secret");
  });

  /** A household of a student and a parent, and a staff account to record with. */
  async function studentAndParent() {
    const family = await createFamily({ name: "Menon household" });
    const child = seedUser("aarav@example.com", "Aarav");
    const parent = seedUser("priya@example.com", "Priya");
    await addMember({ familyId: family.id, email: "aarav@example.com", role: "student" });
    await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });
    db.user.push({
      id: "user-staff", email: "asha@ibgram.com", username: "asha", firstName: "Asha", lastName: "Nair",
      status: "active", deletedAt: null, staffMember: { id: "staff-9" },
    } as Row);
    const base = { familyId: family.id, kind: "parent-for-minor", granted: true, statement: STATEMENT, createdAt: new Date(), revokedAt: null, confirmTokenHash: null, confirmedAt: null };
    return { family, child, parent, base };
  }

  it("names who put a consent on record, and the student it is for, apart", async () => {
    // Review: a linked parent's grant is written on the CHILD's record, and the
    // row read "given by <child>" — the child credited with the parent's grant.
    const { family, child, parent, base } = await studentAndParent();
    db.consentRecord.push(
      { ...base, id: "c-parent", userId: child, grantedByUserId: parent },
      { ...base, id: "c-staff", userId: child, grantedByUserId: "user-staff" },
      { ...base, id: "c-owner", userId: child, grantedByUserId: "env:owner" },
      { ...base, id: "c-gone", userId: child, grantedByUserId: "user-erased" },
      { ...base, id: "c-none", kind: "marketing", userId: child, grantedByUserId: null },
    );

    const byId = new Map((await listConsents(family.id)).map((c) => [c.id, c]));

    expect(byId.get("c-parent")).toMatchObject({ subject: "Aarav Menon", grantedBy: "Priya Menon" });
    expect(byId.get("c-staff")!.grantedBy).toBe("the office (Asha Nair)");
    expect(byId.get("c-owner")!.grantedBy).toBe("the office (owner)");
    expect(byId.get("c-gone")!.grantedBy).toBe("a deleted account");
    expect(byId.get("c-none")!.grantedBy).toBeNull();
  });

  it("notes that checkout never reads a parent's agreement recorded for the family or a parent", async () => {
    const { family, child, parent, base } = await studentAndParent();
    db.consentRecord.push(
      { ...base, id: "c-family", userId: null, grantedByUserId: "user-staff" },
      { ...base, id: "c-on-parent", userId: parent, grantedByUserId: "user-staff" },
      { ...base, id: "c-on-child", userId: child, grantedByUserId: "user-staff" },
      { ...base, id: "c-marketing", kind: "marketing", userId: null, grantedByUserId: "user-staff" },
    );

    const byId = new Map((await listConsents(family.id)).map((c) => [c.id, c]));

    const unread = "Parent consent for a minor (not recorded for a student, so checkout never reads it)";
    expect(byId.get("c-family")).toMatchObject({ label: unread, subject: "the family as a whole" });
    expect(byId.get("c-on-parent")).toMatchObject({ label: unread, subject: "Priya Menon" });
    expect(byId.get("c-on-child")!.label).toBe("Parent consent for a minor");
    expect(byId.get("c-marketing")!.label).toBe("Marketing messages");
  });

  it("records a parent's agreement for a minor only for a student in the family", async () => {
    const { family, child, parent } = await studentAndParent();
    const other = await createFamily({ name: "Shah household" });
    const stranger = seedUser("kabir@example.com", "Kabir");
    await addMember({ familyId: other.id, email: "kabir@example.com", role: "student" });
    const refusal = /Pick the student this parent consent is for\. Checkout reads it only from the student's own record/;

    // The form's old default, a parent, and a student of another household.
    await expect(recordConsent({ familyId: family.id, kind: "parent-for-minor", statement: STATEMENT })).rejects.toThrow(refusal);
    await expect(
      recordConsent({ familyId: family.id, userId: parent, kind: "parent-for-minor", statement: STATEMENT }),
    ).rejects.toThrow(refusal);
    await expect(
      recordConsent({ familyId: family.id, userId: stranger, kind: "parent-for-minor", statement: STATEMENT }),
    ).rejects.toThrow(refusal);
    expect(db.consentRecord).toHaveLength(0);

    await recordConsent({ familyId: family.id, userId: child, kind: "parent-for-minor", statement: STATEMENT });
    expect(db.consentRecord).toHaveLength(1);
    expect(db.consentRecord[0]).toMatchObject({ userId: child, familyId: family.id, kind: "parent-for-minor" });
    // Other kinds may still be recorded for the household as a whole.
    await recordConsent({ familyId: family.id, kind: "recording", statement: STATEMENT });
    expect(db.consentRecord).toHaveLength(2);
  });

  it("reads a child an import stored as \"Student\" as a student", async () => {
    const { family, child } = await studentAndParent();
    db.familyMember.find((row) => row.userId === child)!.role = " Student";

    const consent = await recordConsent({ familyId: family.id, userId: child, kind: "parent-for-minor", statement: STATEMENT });

    expect(db.consentRecord).toHaveLength(1);
    // Read back on the child's record, as checkout reads it, with no "not recorded for a student" note.
    const [listed] = await listConsents(family.id);
    expect(listed).toMatchObject({ id: consent.id, label: "Parent consent for a minor", subject: "Aarav Menon" });
    expect(roleLabel(" Student")).toBe("Student");
    expect(roleLabel("PARENT")).toBe("Parent");
  });
});

/* -------------------------------------------------------------------------- */

describe("the audit spine", () => {
  it("writes an audit row inside the same transaction as every change", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    const priya = await addMember({
      familyId: family.id,
      email: "priya@example.com",
      role: "parent",
      makePrimary: true,
    });
    seedUser("raj@example.com", "Raj");
    const raj = await addMember({ familyId: family.id, email: "raj@example.com", role: "parent" });
    await setPrimaryContact({ familyId: family.id, memberId: raj.memberId });
    const consent = await recordConsent({
      familyId: family.id,
      kind: "recording",
      statement: "I agree that IB Gram may record my child's online classes.",
    });
    await revokeConsent({ consentId: consent.id, reason: REASON });
    await endMembership({ familyId: family.id, memberId: priya.memberId, reason: REASON });

    expect(db.auditLog.map((row) => row.action)).toEqual([
      "family.create",
      "family.member.add",
      "family.member.add",
      "family.primary.set",
      "consent.record",
      "consent.revoke",
      "family.member.end",
    ]);
    // Every one of them committed with its change, not after it.
    expect(auditedInsideTx).toHaveLength(7);
    expect(auditedInsideTx.every(Boolean)).toBe(true);
  });

  it("carries the written reason onto the audit row", async () => {
    const family = await createFamily({ name: "Menon household" });
    const consent = await recordConsent({
      familyId: family.id,
      kind: "marketing",
      statement: "I agree to receive course updates by email.",
    });
    await revokeConsent({ consentId: consent.id, reason: REASON });

    const row = db.auditLog.find((candidate) => candidate.action === "consent.revoke")!;
    expect((row.metadata as { reason?: string }).reason).toBe(REASON);
  });

  // A member's record reads a family change by an id (`familyTrail` in
  // student-360.ts): the family's, a member's row, a member's account with this
  // family in the metadata, or one of the family's consents. The time window
  // there is only for consent rows written before they named their consent.
  it("files every family change where each member's record finds it", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    seedUser("aarav@example.com", "Aarav");
    const priya = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });
    await addMember({ familyId: family.id, email: "aarav@example.com", role: "student" });
    await setPrimaryContact({ familyId: family.id, memberId: priya.memberId });
    await setParentPermissions({ familyId: family.id, memberId: priya.memberId, permissions: { chat: true }, reason: REASON });
    await inviteParent({ familyId: family.id, name: "Raj Menon", email: "raj@example.com" });
    const consent = await recordConsent({
      familyId: family.id,
      kind: "recording",
      statement: "I agree that IB Gram may record my child's online classes.",
    });
    await revokeConsent({ consentId: consent.id, reason: REASON });
    await endMembership({ familyId: family.id, memberId: priya.memberId, reason: REASON });

    expect(db.auditLog.map((row) => row.action)).toEqual([
      "family.create",
      "family.member.add",
      "family.member.add",
      "family.primary.set",
      "family.parent_permissions_changed",
      "family.parent.invite",
      "consent.record",
      "consent.revoke",
      "family.member.end",
    ]);
    const members = db.familyMember;
    const consentIds = db.consentRecord.filter((row) => row.familyId === family.id).map((row) => row.id);
    const familyOf = (row: Row) => (row.metadata as { familyId?: unknown } | null)?.familyId;
    const found = (row: Row) =>
      (row.entityType === "Family" && row.entityId === family.id) ||
      (row.entityType === "FamilyMember" && members.some((member) => member.id === row.entityId)) ||
      (members.some((member) => member.userId === row.entityId) && familyOf(row) === family.id) ||
      (row.entityType === "ConsentRecord" && consentIds.includes(row.entityId as string));
    expect(db.auditLog.filter((row) => !found(row)).map((row) => row.action)).toEqual([]);
    // The create is the one write that cannot name the family before it exists.
    expect(db.auditLog.filter((row) => row.action !== "family.create" && familyOf(row) !== family.id)).toEqual([]);
    expect(db.auditLog[0]).toMatchObject({ entityType: "Family", entityId: family.id });
    // An invited parent's own record reads the row by their new account's id.
    const raj = db.user.find((user) => user.email === "raj@example.com")!;
    expect(db.auditLog.find((row) => row.action === "family.parent.invite")).toMatchObject({ entityType: "User", entityId: raj.id });
  });

  it("rolls the change back when the audit insert fails", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    const priya = await addMember({
      familyId: family.id,
      email: "priya@example.com",
      role: "parent",
      makePrimary: true,
    });
    seedUser("raj@example.com", "Raj");
    const raj = await addMember({ familyId: family.id, email: "raj@example.com", role: "parent" });

    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: { auditLog: { create: (args: unknown) => Promise<unknown> } };
    };
    const original = prisma.auditLog.create;
    prisma.auditLog.create = async () => {
      throw new Error("connection terminated");
    };

    await expect(setPrimaryContact({ familyId: family.id, memberId: raj.memberId })).rejects.toThrow(
      /connection terminated/,
    );
    prisma.auditLog.create = original;

    // The demote-and-promote pair must not have survived without its audit row,
    // or the family would have changed payer with nothing to explain it.
    const loaded = await loadFamily(family.id);
    expect(loaded!.payer!.id).toBe(priya.memberId);
    expect(loaded!.current.find((m) => m.id === raj.memberId)!.isPrimary).toBe(false);
  });
});

describe("two submits at the same moment", () => {
  /**
   * `second` as if submitted at the same moment as `first`: its checks before
   * the transaction read the database as it stood before `first` ran, and its
   * transaction runs after `first` committed. Returns what `second` threw (null
   * if nothing) and the database as `first` left it.
   */
  async function raced(first: () => Promise<unknown>, second: () => Promise<unknown> = first) {
    const before = structuredClone(db);
    await first();
    const between = structuredClone(db);
    // A later clock, so a date the second one wrote would differ from the first's.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const opened = transactions;
    staleDb = before;
    try {
      const error = await second().then(
        () => null,
        (caught: unknown) => caught,
      );
      // Its checks passed on the old state, so the refusal came from inside the transaction.
      expect(transactions).toBe(opened + 1);
      return { error, between };
    } finally {
      staleDb = null;
    }
  }

  const CHANGED = "That membership changed while you were working on it. Reload and try again.";

  /** Priya pays; Raj is a guardian with no grant set. */
  async function household() {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    seedUser("raj@example.com", "Raj");
    const priya = await addMember({ familyId: family.id, email: "priya@example.com", role: "parent", makePrimary: true });
    const raj = await addMember({ familyId: family.id, email: "raj@example.com", role: "guardian" });
    return { family, priya, raj };
  }

  it("ends a membership once: the second neither re-dates it nor files a row", async () => {
    const { family, raj } = await household();

    const { error, between } = await raced(() => endMembership({ familyId: family.id, memberId: raj.memberId, reason: REASON }));

    expect(error).toBeInstanceOf(FamilyError);
    expect(error).toHaveProperty("message", "Raj Menon already left this family.");
    expect(db).toEqual(between);
  });

  it("withdraws a consent once: the second keeps the first date and files no row", async () => {
    const family = await createFamily({ name: "Menon household" });
    const consent = await recordConsent({
      familyId: family.id,
      kind: "recording",
      statement: "I agree that IB Gram may record my child's online classes.",
    });

    const { error, between } = await raced(() => revokeConsent({ consentId: consent.id, reason: REASON }));

    expect(error).toBeInstanceOf(FamilyError);
    expect(error).toHaveProperty("message", "That consent was already withdrawn — the original date is kept as it is.");
    expect(db).toEqual(between);
  });

  it("moves the primary contact once, and files one row for it", async () => {
    const { family, raj } = await household();

    const { error, between } = await raced(() => setPrimaryContact({ familyId: family.id, memberId: raj.memberId }));

    expect(error).toHaveProperty("message", CHANGED);
    expect(db).toEqual(between);
    expect(db.auditLog.filter((row) => row.action === "family.primary.set")).toHaveLength(1);
  });

  it("does not make somebody the primary contact as they leave", async () => {
    const { family, raj } = await household();

    const { error, between } = await raced(
      () => endMembership({ familyId: family.id, memberId: raj.memberId, reason: REASON }),
      () => setPrimaryContact({ familyId: family.id, memberId: raj.memberId }),
    );

    expect(error).toHaveProperty("message", CHANGED);
    // Priya still pays, and Raj is gone.
    expect(db).toEqual(between);
  });

  it("changes a parent's chat once, from a grant never set, and files one row for it", async () => {
    const { family, raj } = await household();

    const { error, between } = await raced(() =>
      setParentPermissions({ familyId: family.id, memberId: raj.memberId, permissions: { chat: true }, reason: REASON }),
    );

    expect(error).toHaveProperty("message", CHANGED);
    expect(db).toEqual(between);
    expect(db.auditLog.filter((row) => row.action === "family.parent_permissions_changed")).toHaveLength(1);
  });

  it("adds a person once: the second finds them under the family's lock and files no row", async () => {
    const { family } = await household();
    seedUser("aarav@example.com", "Aarav");

    const { error, between } = await raced(() => addMember({ familyId: family.id, email: "aarav@example.com", role: "student" }));

    expect(error).toHaveProperty("message", "Aarav Menon is already in this family.");
    expect(db).toEqual(between);
    expect(locks.at(-1)).toBe(`SELECT pg_advisory_xact_lock(hashtext(?)) family:${family.id}`);
  });

  it("invites a parent once, whether the second click links the account or makes it again", async () => {
    const { family } = await household();
    seedUser("meera@example.com", "Meera");

    // An address with an account is linked, through `addMember`.
    const linked = await raced(() => inviteParent({ familyId: family.id, name: "Meera Menon", email: "meera@example.com" }));
    expect(linked.error).toHaveProperty("message", "Meera Menon is already in this family.");
    expect(db).toEqual(linked.between);

    // A new one: the address is unique on User, so the second account is refused (P2002).
    const created = await raced(() => inviteParent({ familyId: family.id, name: "Kabir Rao", email: "kabir@example.com" }));
    expect(created.error).toMatchObject({ code: "P2002" });
    expect(db).toEqual(created.between);
  });

  /*
   * Two operators at once. These specs run one transaction after the other, so
   * Postgres's half (the second waits on the lock, then reads what the first
   * committed) is not here: what is pinned is that every change to who pays or
   * what a parent sees takes the family's lock before anything else.
   */
  it("takes the family's lock first, in every change to who pays or what a parent sees", async () => {
    const { family, priya, raj } = await household();
    const lockedFirst = () => {
      expect(txTrail[0]).toBe("lock");
      expect(locks.at(-1)).toBe(`SELECT pg_advisory_xact_lock(hashtext(?)) family:${family.id}`);
      locks.length = 0;
    };

    await setPrimaryContact({ familyId: family.id, memberId: raj.memberId });
    lockedFirst();
    await setParentPermissions({ familyId: family.id, memberId: priya.memberId, permissions: { chat: true }, reason: REASON });
    lockedFirst();
    await inviteParent({ familyId: family.id, name: "Kabir Rao", email: "kabir@example.com", makePrimary: true });
    lockedFirst();
    await endMembership({ familyId: family.id, memberId: priya.memberId, reason: REASON });
    lockedFirst();
  });

  it("clears the payer of somebody made primary a moment before they leave", async () => {
    const { family, raj } = await household();
    let ended: { wasPrimary: boolean } | undefined;

    // The end read Raj as not paying; the promotion committed before it ran.
    const { error } = await raced(
      () => setPrimaryContact({ familyId: family.id, memberId: raj.memberId }),
      async () => {
        ended = await endMembership({ familyId: family.id, memberId: raj.memberId, reason: REASON });
      },
    );

    expect(error).toBeNull();
    expect(ended).toMatchObject({ wasPrimary: true });
    expect(db.family[0]!.primaryContactId).toBeNull();
    const loaded = await loadFamily(family.id);
    expect(loaded!.payer).toBeNull();
    expect(loaded!.primaryOutOfSync).toBe(false);
  });

  it("does not open a parent's chat over a student who joined a moment before", async () => {
    const { family, raj } = await household();
    seedUser("aarav@example.com", "Aarav");

    // Raj's grant was never set, so Aarav joining switched nothing off, and the grant guard still matches.
    const { error, between } = await raced(
      () => addMember({ familyId: family.id, email: "aarav@example.com", role: "student" }),
      () => setParentPermissions({ familyId: family.id, memberId: raj.memberId, permissions: { chat: true }, reason: REASON }),
    );

    expect(error).toBeInstanceOf(FamilyError);
    expect(error).toHaveProperty("message", "The household changed while you were working on it. Reload and try again.");
    expect(db).toEqual(between);
  });
});

describe("contact details", () => {
  it("leaves addresses out of the family console's views, which go to a client component", async () => {
    const family = await createFamily({ name: "Menon household" });
    seedUser("priya@example.com", "Priya");
    await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });

    const loaded = await loadFamily(family.id);
    const { rows } = await listFamilies();

    expect(loaded!.members[0]!.email).toBeNull();
    expect(rows[0]!.members[0]!.email).toBeNull();
    expect(JSON.stringify([loaded, rows])).not.toContain("priya@example.com");
  });

  it("keeps the address for the student record, which masks it per viewer", async () => {
    const family = await createFamily({ name: "Menon household" });
    const userId = seedUser("priya@example.com", "Priya");
    await addMember({ familyId: family.id, email: "priya@example.com", role: "parent" });

    const [view] = await familiesForUser(userId);
    expect(view!.members[0]!.email).toBe("priya@example.com");
  });
});
