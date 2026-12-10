import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encryptSecret } from "@/app/(dashboard)/tutor/_lib/bank-details";

/**
 * Tutors' UPI ids are now stored encrypted (the payout-details change). Admin
 * reads them in two places — the payee panel and the reveal — and before this
 * both would have shown the ciphertext as if it were the id.
 */

const db = vi.hoisted(() => ({ upi: null as string | null }));

vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: {
      findUnique: vi.fn(async () => ({ currency: "INR", payoutMethod: "upi", payoutUpiId: db.upi, payoutMinimum: null })),
    },
    tutorBankAccount: { findUnique: vi.fn(async () => null) },
  },
}));

const { destinationProblem, loadPayee, loadPayeeSecret } = await import("../payout-payee");

const key = randomBytes(32);
const original = process.env.BANK_DETAILS_KEY;

beforeEach(() => {
  process.env.BANK_DETAILS_KEY = key.toString("hex");
});
afterEach(() => {
  process.env.BANK_DETAILS_KEY = original;
});

describe("an encrypted UPI id", () => {
  it("is read back as the id the tutor typed, in the panel and in the reveal", async () => {
    db.upi = encryptSecret("priya.menon@okhdfc", key);

    const payee = await loadPayee("t-1");
    expect(payee.upiId).toBe("priya.menon@okhdfc");
    expect(destinationProblem("upi", payee)).toBeNull();
    expect((await loadPayeeSecret("t-1")).upiId).toBe("priya.menon@okhdfc");
  });

  it("still reads an older plain-text id", async () => {
    db.upi = "old.id@oksbi";
    expect((await loadPayee("t-1")).upiId).toBe("old.id@oksbi");
  });

  it("is never shown as ciphertext when this server holds the wrong key — it says why instead", async () => {
    db.upi = encryptSecret("priya.menon@okhdfc", randomBytes(32));

    const payee = await loadPayee("t-1");
    expect(payee.upiId).toBeNull();
    expect(destinationProblem("upi", payee)).toMatch(/BANK_DETAILS_KEY/);
    await expect(loadPayeeSecret("t-1")).rejects.toThrow();
  });
});
