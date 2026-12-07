import { describe, expect, it } from "vitest";

import { RETENTION_POLICY, isRetentionKey, retentionCutoff } from "../retention";

describe("retention policy", () => {
  const now = new Date("2026-12-08T00:00:00.000Z");

  it("puts the cutoff exactly keepDays before now", () => {
    expect(retentionCutoff("expiredResetTokens", now).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(retentionCutoff("activityLog", now).getTime()).toBe(now.getTime() - 180 * 86_400_000);
  });

  it("never covers the audit trail or money records", () => {
    const keys = RETENTION_POLICY.map((rule) => rule.key as string);
    for (const forbidden of ["auditLog", "payments", "ledger", "refunds", "messages", "revealLog", "exportLog"]) {
      expect(keys).not.toContain(forbidden);
      expect(isRetentionKey(forbidden)).toBe(false);
    }
  });

  it("rejects prototype keys from a form", () => {
    expect(isRetentionKey("constructor")).toBe(false);
    expect(isRetentionKey("activityLog")).toBe(true);
  });
});
