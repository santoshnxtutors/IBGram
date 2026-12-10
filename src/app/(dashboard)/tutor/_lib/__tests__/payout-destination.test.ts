import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Where a tutor's money goes.
 *
 * The UPI id was written in the clear, the bank account and UPI id could be
 * changed with no record of who did it, and nobody was told. Anyone holding a
 * tutor's login could redirect the next payout and the tutor would find out
 * when it did not arrive.
 *
 *   1. A UPI id is stored AES-256-GCM, like the account number, and read back
 *      only as a mask. Older plaintext rows still read, and are re-stored
 *      encrypted on the next save.
 *   2. A change of method, UPI id or bank account writes an AuditLog row in the
 *      same transaction (masks only) and alerts the tutor in-app and by email.
 */

vi.mock("server-only", () => ({}));

const KEY = "11".repeat(32);

const h = vi.hoisted(() => ({
  tutorRow: null as Record<string, unknown> | null,
  bankBefore: null as Record<string, unknown> | null,
  raw: [] as unknown[][],
  audits: [] as Array<Record<string, unknown>>,
  alert: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db", () => {
  const executeRaw = vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    h.raw.push(values);
    return 1;
  });
  const tx = {
    $executeRaw: executeRaw,
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        h.audits.push(data);
        return { id: `audit-${h.audits.length}` };
      }),
    },
    tutorBankAccount: { findUnique: vi.fn(async () => h.bankBefore) },
  };
  const prisma = {
    ...tx,
    tutor: {
      findUnique: vi.fn(async () => h.tutorRow),
      findFirst: vi.fn(async () => ({ id: "t-1", userId: "u-1", currency: "INR" })),
    },
    $transaction: vi.fn(async (work: (t: typeof tx) => Promise<unknown>) => work(tx)),
  };
  return { prisma };
});
vi.mock("../payout-alert", () => ({ alertPayoutChange: h.alert }));
vi.mock("../t4-data", () => ({
  currentTutor: async () => ({ tutorId: "t-1", displayName: "Vikram", currency: "INR" }),
  isMissingSchema: () => false,
  sessionIdFromTxn: () => null,
  earningsFor: vi.fn(),
  ledgerWindow: vi.fn(),
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => ({ id: "u-1", accountType: "tutor" }) }));

const { savePayoutPreferencesAction } = await import("../t4-actions");
const { saveBankDetails } = await import("../t1-actions");
const { decryptAccountNumber, encryptSecret, maskUpiId, readKey, readStoredUpi } = await import("../bank-details");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
/** The UPI value the UPDATE wrote: [method, minimum, upi, tutorId]. */
const storedUpi = () => h.raw.at(-1)?.[2];

beforeEach(() => {
  process.env.BANK_DETAILS_KEY = KEY;
  h.tutorRow = { userId: "u-1", payoutMethod: "bank", payoutUpiId: null };
  h.bankBefore = null;
  h.raw = [];
  h.audits = [];
  h.alert.mockReset();
});

describe("savePayoutPreferencesAction", () => {
  it("stores a new UPI id encrypted, audits it by mask, and alerts the tutor", async () => {
    const result = await savePayoutPreferencesAction(null, form({ method: "upi", minimum: "", upiId: "vikram.m@okhdfc" }));

    expect(result.ok).toBe(true);
    const stored = String(storedUpi());
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain("vikram");
    expect(decryptAccountNumber(stored, readKey(KEY))).toBe("vikram.m@okhdfc");

    expect(h.audits).toEqual([
      expect.objectContaining({
        actorId: "u-1",
        action: "tutor.payout_destination_changed",
        entityId: "t-1",
        beforeJson: { method: "bank", upi: null },
        afterJson: { method: "upi", upi: "vi••••••@okhdfc" },
      }),
    ]);
    expect(JSON.stringify(h.audits)).not.toContain("vikram.m");
    expect(h.alert).toHaveBeenCalledWith(expect.objectContaining({ userId: "u-1", auditId: "audit-1" }));
  });

  it("keeps the id on file when the field is left empty, and raises nothing when nothing moved", async () => {
    const blob = encryptSecret("vikram.m@okhdfc", readKey(KEY));
    h.tutorRow = { userId: "u-1", payoutMethod: "upi", payoutUpiId: blob };

    const result = await savePayoutPreferencesAction(null, form({ method: "upi", minimum: "2000", upiId: "" }));

    expect(result.ok).toBe(true);
    expect(decryptAccountNumber(String(storedUpi()), readKey(KEY))).toBe("vikram.m@okhdfc");
    expect(h.audits).toEqual([]);
    expect(h.alert).not.toHaveBeenCalled();
  });

  it("reads an older plaintext row and re-stores it encrypted", async () => {
    h.tutorRow = { userId: "u-1", payoutMethod: "upi", payoutUpiId: "vikram.m@okhdfc" };

    await savePayoutPreferencesAction(null, form({ method: "upi", minimum: "", upiId: "vikram.m@okhdfc" }));

    expect(String(storedUpi())).toMatch(/^v1:/);
    // The same id typed again is not a change.
    expect(h.audits).toEqual([]);
  });

  it("audits a switch of method alone", async () => {
    h.tutorRow = { userId: "u-1", payoutMethod: "upi", payoutUpiId: "vikram.m@okhdfc" };

    await savePayoutPreferencesAction(null, form({ method: "bank", minimum: "", upiId: "" }));

    expect(h.audits).toEqual([expect.objectContaining({ beforeJson: expect.objectContaining({ method: "upi" }), afterJson: expect.objectContaining({ method: "bank" }) })]);
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("refuses to store a UPI id in the clear when the server has no key", async () => {
    delete process.env.BANK_DETAILS_KEY;

    const result = await savePayoutPreferencesAction(null, form({ method: "upi", minimum: "", upiId: "vikram.m@okhdfc" }));

    expect(result).toEqual({ ok: false, error: expect.stringContaining("BANK_DETAILS_KEY") });
    expect(h.raw).toEqual([]);
  });
});

describe("saveBankDetails", () => {
  it("audits the change by mask in the same transaction and alerts the tutor", async () => {
    h.bankBefore = { accountName: "Vikram Mehta", accountMask: "••••••••1111", ifsc: "HDFC0001234" };

    const result = await saveBankDetails({
      accountName: "Vikram Mehta",
      accountNumber: "123456789012",
      ifsc: "icic0004321",
      bankName: "ICICI",
    });

    expect(result.ok).toBe(true);
    expect(h.audits).toEqual([
      expect.objectContaining({
        actorId: "u-1",
        action: "tutor.bank_details_changed",
        beforeJson: h.bankBefore,
        afterJson: { accountName: "Vikram Mehta", accountMask: "••••••••9012", ifsc: "ICIC0004321" },
      }),
    ]);
    expect(JSON.stringify(h.audits)).not.toContain("123456789012");
    expect(h.alert).toHaveBeenCalledWith(expect.objectContaining({ userId: "u-1", auditId: "audit-1" }));
  });
});

describe("readStoredUpi and maskUpiId", () => {
  it("reads plaintext without a key and a blob only with one", () => {
    const key = readKey(KEY);
    expect(readStoredUpi("asha@ybl", null)).toBe("asha@ybl");
    expect(readStoredUpi(encryptSecret("asha@ybl", key), key)).toBe("asha@ybl");
    expect(() => readStoredUpi(encryptSecret("asha@ybl", key), null)).toThrow(/BANK_DETAILS_KEY/);
    expect(readStoredUpi("  ", key)).toBeNull();
  });

  it("keeps the handle and hides the name", () => {
    expect(maskUpiId("vikram.m@okhdfc")).toBe("vi••••••@okhdfc");
    expect(maskUpiId("asha@ybl")).toBe("••••@ybl");
  });
});
