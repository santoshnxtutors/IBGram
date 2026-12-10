// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Withdrawing a parent invite from the families screen. The row is filed where
 * each member's record finds it (student-360.ts reads a member's account with
 * the family in the metadata), and a withdrawal that withdrew nothing leaves
 * no audit row: the real `mutateAs` runs, over a store that commits a
 * transaction's writes only when it does not throw.
 */

type Invite = { id: string; familyId: string; studentId: string; acceptedAt: Date | null; revokedAt: Date | null };

const db = vi.hoisted(() => ({
  invites: [] as Invite[],
  audit: [] as Array<Record<string, unknown>>,
  transactions: 0,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    parentInvite: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const invite = db.invites.find((row) => row.id === where.id);
        return invite ? { id: invite.id, familyId: invite.familyId, studentId: invite.studentId } : null;
      },
    },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      db.transactions += 1;
      const writes: Array<() => void> = [];
      const tx = {
        parentInvite: {
          updateMany: async ({ where, data }: { where: { id: string; acceptedAt: null; revokedAt: null }; data: { revokedAt: Date } }) => {
            const invite = db.invites.find((row) => row.id === where.id && row.acceptedAt === null && row.revokedAt === null);
            if (invite) writes.push(() => Object.assign(invite, data));
            return { count: invite ? 1 : 0 };
          },
        },
        auditLog: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            writes.push(() => db.audit.push(data));
            return data;
          },
        },
      };
      // Committed only when `run` resolves, as Postgres would.
      const result = await run(tx);
      for (const write of writes) write();
      return result;
    },
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../../_lib/access", () => ({
  AccessDeniedError: class AccessDeniedError extends Error {},
  requireConfirmed: async () => ({
    staffId: "staff_1",
    userId: "user_staff",
    username: "asha",
    level: "L2",
    ip: null,
    userAgent: null,
    requestId: null,
  }),
}));

const { revokeParentInviteAction } = await import("../actions");

const REASON = "The parent asked us to send it to a different address.";

function withdraw(inviteId: string) {
  const form = new FormData();
  form.set("inviteId", inviteId);
  form.set("reason", REASON);
  return revokeParentInviteAction(form);
}

beforeEach(() => {
  db.invites = [
    { id: "inv_1", familyId: "fam_1", studentId: "user_aarav", acceptedAt: null, revokedAt: null },
    { id: "inv_2", familyId: "fam_1", studentId: "user_aarav", acceptedAt: new Date("2026-11-01T00:00:00.000Z"), revokedAt: null },
  ];
  db.audit = [];
  db.transactions = 0;
});

describe("revokeParentInviteAction", () => {
  it("files the withdrawal on the student it was about, with the family, so each member's record shows it", async () => {
    expect(await withdraw("inv_1")).toEqual({ ok: true, message: "Invite withdrawn. The link no longer works." });

    expect(db.invites[0]!.revokedAt).toBeInstanceOf(Date);
    expect(db.audit).toHaveLength(1);
    expect(db.audit[0]).toMatchObject({
      action: "family.invite_revoked",
      entityType: "User",
      entityId: "user_aarav",
      metadata: { familyId: "fam_1", inviteId: "inv_1", reason: REASON },
      beforeJson: { revokedAt: null },
      afterJson: { revokedAt: db.invites[0]!.revokedAt!.toISOString() },
    });
  });

  it("refuses a second withdrawal with a sentence, and writes no audit row for it", async () => {
    await withdraw("inv_1");

    expect(await withdraw("inv_1")).toEqual({ ok: false, error: "That invite was already accepted or withdrawn." });
    expect(db.audit.map((row) => row.action)).toEqual(["family.invite_revoked"]);
  });

  it("refuses an invite that was already accepted, with no audit row", async () => {
    expect(await withdraw("inv_2")).toEqual({ ok: false, error: "That invite was already accepted or withdrawn." });
    expect(db.audit).toEqual([]);
    expect(db.invites[1]!.revokedAt).toBeNull();
  });

  it("says so when the invite is gone, and starts no transaction", async () => {
    expect(await withdraw("inv_9")).toEqual({ ok: false, error: "That invite no longer exists. Reload the page." });
    expect(db.transactions).toBe(0);
    expect(db.audit).toEqual([]);
  });
});
