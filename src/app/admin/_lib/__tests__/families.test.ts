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

/** Deletes are the thing these specs forbid, so every one is recorded. */
const deletes: string[] = [];
let nextId = 1;
const id = (prefix: string) => `${prefix}-${nextId++}`;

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
  return {
    findMany: async (args: { where?: Record<string, unknown>; take?: number } = {}) =>
      db[table]
        .filter((row) => matches(row, args.where))
        .slice(0, args.take ?? undefined)
        .map((row) => hydrate(table, row)),
    findFirst: async (args: { where?: Record<string, unknown> } = {}) => {
      const row = db[table].find((candidate) => matches(candidate, args.where));
      return row ? hydrate(table, row) : null;
    },
    findUnique: async (args: { where: Record<string, unknown> }) => {
      const row = db[table].find((candidate) => matches(candidate, args.where));
      return row ? hydrate(table, row) : null;
    },
    count: async (args: { where?: Record<string, unknown> } = {}) =>
      db[table].filter((row) => matches(row, args.where)).length,
    create: async (args: { data: Record<string, unknown> }) => {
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
            staffMember: { id: "staff-1", level: "owner", status: "active", grants: [], scopes: [] },
          };
        }
        const row = db.user.find((candidate) => matches(candidate, args.where));
        return row ? hydrate("user", row) : null;
      },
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
        txDepth += 1;
        // A snapshot, so a thrown callback can be shown to have rolled back.
        const snapshot = JSON.stringify({
          family: db.family,
          familyMember: db.familyMember,
          consentRecord: db.consentRecord,
        });
        try {
          return await fn(delegates);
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

/** No SMTP in a unit test; `inviteParent` is not exercised here either way. */
vi.mock("@/lib/mail", () => ({
  emailLayout: (heading: string, body: string) => `${heading}${body}`,
}));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn(async () => ({ ok: true })) }));

import {
  FamilyError,
  addMember,
  createFamily,
  currentRoster,
  endMembership,
  familiesForUser,
  formerMembers,
  listFamilies,
  loadFamily,
  primaryContactOf,
  recordConsent,
  revokeConsent,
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
  nextId = 1;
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
