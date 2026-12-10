// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The guardian-email confirmation behind the demo sheet: pending until the
 * guardian presses confirm on a single-use, expiring link; never a grant that
 * clears a paid booking.
 */

type Row = {
  id: string;
  userId: string;
  createdAt: Date;
  confirmedAt: Date | null;
  revokedAt: Date | null;
  confirmTokenHash: string | null;
  grantedByUserId?: string | null;
};

const h = vi.hoisted(() => ({ rows: [] as Row[], sendGuardedEmail: vi.fn(), audit: vi.fn(), lock: vi.fn() }));

const db = vi.hoisted(() => {
  const consentRecord = {
    count: vi.fn(),
    create: vi.fn(async ({ data }: { data: Partial<Row> }) => {
      const row = { id: `c${h.rows.length + 1}`, confirmedAt: null, revokedAt: null, ...data } as Row;
      h.rows.push(row);
      return row;
    }),
    findFirst: vi.fn(async ({ where }: { where: { confirmTokenHash: string } }) =>
      h.rows.find((row) => row.confirmTokenHash === where.confirmTokenHash) ?? null,
    ),
    updateMany: vi.fn(
      async ({ where, data }: { where: { id: string; createdAt: { gt: Date } }; data: { confirmedAt: Date } }) => {
        const row = h.rows.find(
          (r) => r.id === where.id && r.confirmedAt === null && r.revokedAt === null && r.createdAt > where.createdAt.gt,
        );
        if (!row) return { count: 0 };
        row.confirmedAt = data.confirmedAt;
        return { count: 1 };
      },
    ),
  };
  // `pg_advisory_xact_lock` as Postgres runs it: a second caller waits until
  // the holder's transaction ends.
  let held: Promise<void> = Promise.resolve();
  return {
    consentRecord,
    $transaction: vi.fn(async (run: (client: unknown) => unknown) => {
      let release = () => {};
      const tx = {
        consentRecord,
        auditLog: { create: h.audit },
        $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
          h.lock(sql.join("?"), ...values);
          const previous = held;
          held = new Promise<void>((resolve) => {
            release = resolve;
          });
          await previous;
          return 1;
        },
      };
      try {
        return await run(tx);
      } finally {
        release();
      }
    }),
  };
});

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: h.sendGuardedEmail }));

const {
  confirmGuardianConsent,
  guardianCapReached,
  guardianLinkFor,
  guardianTokenHash,
  recordGuardianRequest,
  requestGuardianConsent,
} = await import("../guardian-consent");
const { consentState } = await import("../privacy");

const NOW = new Date("2026-12-09T10:00:00.000Z");
const DAY = 24 * 60 * 60_000;
const origin = { ipAddress: "9.9.9.9", userAgent: "Safari" };

/** Request one, and hand back the token the email carried. */
async function requested(at = NOW): Promise<string> {
  await requestGuardianConsent({ studentId: "stu_1", studentName: "Asha", guardianEmail: "mum@example.com", now: at });
  const text = (h.sendGuardedEmail.mock.calls.at(-1)?.[0] as { text: string }).text;
  return decodeURIComponent(/\/family\/consent\/([^/\s]+)\//.exec(text)![1]!);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.rows = [];
  db.consentRecord.count.mockResolvedValue(0);
  h.sendGuardedEmail.mockResolvedValue({ ok: true });
});

describe("requestGuardianConsent", () => {
  it("writes a pending row holding only the token's hash, and emails the guardian the link", async () => {
    const token = await requested();

    expect(h.rows).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({ userId: "stu_1", kind: "parent-for-minor", confirmTokenHash: guardianTokenHash(token) });
    expect(h.rows[0]!.grantedByUserId).toBeUndefined();
    expect(JSON.stringify(h.rows[0])).not.toContain(token);
    expect(h.sendGuardedEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "mum@example.com", eventType: "user.verification" }));
  });

  it("never clears the paid gate, pending or confirmed", async () => {
    const token = await requested();
    await confirmGuardianConsent(token, origin, NOW);

    const rows = h.rows.map((row) => ({ ...row, kind: "parent-for-minor", granted: true, statement: "s" }));
    expect(consentState(rows, NOW).consents.find((c) => c.kind === "parent-for-minor")?.state).toBe("missing");
  });

  it("reads the five-a-day cap as a count alone, writing and sending nothing", async () => {
    db.consentRecord.count.mockResolvedValue(5);
    expect(await guardianCapReached("stu_1", NOW)).toBe(true);
    db.consentRecord.count.mockResolvedValue(4);
    expect(await guardianCapReached("stu_1", NOW)).toBe(false);

    expect(db.consentRecord.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ userId: "stu_1", createdAt: { gte: new Date(NOW.getTime() - DAY) } }),
    });
    expect(h.rows).toHaveLength(0);
    expect(h.sendGuardedEmail).not.toHaveBeenCalled();
  });

  it("writes through the transaction it is given, under the student's lock, and sends nothing itself", async () => {
    const tx = { $executeRaw: vi.fn(), consentRecord: { count: vi.fn(async () => 4), create: vi.fn() } };
    const token = await recordGuardianRequest(tx as never, { studentId: "stu_1", guardianEmail: "m@x.com", now: NOW });

    // Locked, then counted, then written, all on the caller's transaction.
    const [sql, key] = tx.$executeRaw.mock.calls[0] as [TemplateStringsArray, string];
    expect(sql.join("?")).toBe("SELECT pg_advisory_xact_lock(hashtext(?))");
    expect(key).toBe("guardian-request:stu_1");
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.consentRecord.count.mock.invocationCallOrder[0]!);
    expect(tx.consentRecord.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ userId: "stu_1", createdAt: { gte: new Date(NOW.getTime() - DAY) } }),
    });
    expect(tx.consentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: "stu_1", confirmTokenHash: guardianTokenHash(token!), createdAt: NOW }),
    });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.consentRecord.count).not.toHaveBeenCalled();
    expect(db.consentRecord.create).not.toHaveBeenCalled();
    expect(h.sendGuardedEmail).not.toHaveBeenCalled();
  });

  it("writes nothing and answers null once today's five are used", async () => {
    const tx = { $executeRaw: vi.fn(), consentRecord: { count: vi.fn(async () => 5), create: vi.fn() } };

    expect(await recordGuardianRequest(tx as never, { studentId: "stu_1", guardianEmail: "m@x.com", now: NOW })).toBeNull();
    expect(tx.consentRecord.create).not.toHaveBeenCalled();
  });
});

describe("the daily cap under parallel bookings", () => {
  // Review: the cap was a count, then a separate insert, so two bookings in
  // parallel both read "four today" and the guardian got a sixth email.
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
  const input = { studentId: "stu_1", studentName: "Asha", guardianEmail: "mum@example.com", now: NOW };

  beforeEach(() => {
    // Four requests already today, so one is left.
    h.rows = [1, 2, 3, 4].map((hour) => ({
      id: `old${hour}`,
      userId: "stu_1",
      createdAt: new Date(NOW.getTime() - hour * 60 * 60_000),
      confirmedAt: null,
      revokedAt: null,
      confirmTokenHash: `hash${hour}`,
    }));
    // The statement counts what is there when it starts, and answers a moment
    // later, which is the window two bookings race through.
    db.consentRecord.count.mockImplementation(async ({ where }: { where: { userId: string; createdAt: { gte: Date } } }) => {
      const recent = h.rows.filter(
        (row) => row.userId === where.userId && row.confirmTokenHash !== null && row.createdAt >= where.createdAt.gte,
      ).length;
      await tick();
      return recent;
    });
  });

  it("lets one of two parallel requests through, and emails the guardian once", async () => {
    const results = await Promise.all([requestGuardianConsent(input), requestGuardianConsent(input)]);

    expect(results.filter((sent) => sent === true)).toHaveLength(1);
    expect(results.filter((sent) => sent === null)).toHaveLength(1);
    expect(h.rows).toHaveLength(5);
    expect(h.sendGuardedEmail).toHaveBeenCalledTimes(1);
    expect(h.lock).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtext(?))", "guardian-request:stu_1");
  });

  it("holds when one of the two is a booking's own transaction", async () => {
    // The booked path hands `recordGuardianRequest` its transaction; the
    // request path opens one. Both wait on the same lock.
    const [booked, asked] = await Promise.all([
      db.$transaction((tx) => recordGuardianRequest(tx as never, input)),
      requestGuardianConsent(input),
    ]);

    expect([booked, asked].filter((result) => result === null)).toHaveLength(1);
    expect(h.rows).toHaveLength(5);
    expect(h.lock).toHaveBeenCalledTimes(2);
  });
});

describe("confirmGuardianConsent", () => {
  it("confirms once, with one audit row, and answers a second press the same way without writing again", async () => {
    const token = await requested();

    expect(await guardianLinkFor(token, NOW)).toBe("pending");
    expect(await confirmGuardianConsent(token, origin, NOW)).toBe("confirmed");
    expect(await confirmGuardianConsent(token, origin, new Date(NOW.getTime() + 1000))).toBe("confirmed");

    expect(h.rows[0]!.confirmedAt).toEqual(NOW);
    expect(db.consentRecord.updateMany).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "consent.guardian_confirmed", ipAddress: "9.9.9.9" }),
    });
  });

  it("refuses an expired link and an unknown one without writing", async () => {
    const token = await requested(new Date(NOW.getTime() - 8 * DAY));

    expect(await confirmGuardianConsent(token, origin, NOW)).toBe("expired");
    expect(await confirmGuardianConsent("not-a-token", origin, NOW)).toBe("unknown");
    expect(await confirmGuardianConsent("", origin, NOW)).toBe("unknown");
    expect(db.consentRecord.updateMany).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});
