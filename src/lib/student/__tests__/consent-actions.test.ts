import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A parent agreeing on the account page, and what they are shown afterwards.
 *
 * The form posts straight to `recordParentConsent` and holds no state of its
 * own, so its only confirmation is the consent list above it changing to "You
 * agreed". The row was written and nothing re-rendered the page: the box
 * unticked, the list still said the agreement was never given, and parents
 * pressed again, appending a duplicate agreement each time.
 */

const db = vi.hoisted(() => ({ consentRecord: { create: vi.fn() } }));
const h = vi.hoisted(() => ({ getServerUser: vi.fn(), revalidatePath: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath }));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (key: string) => (key === "user-agent" ? "Safari" : null) }),
}));

const { recordParentConsent } = await import("../consent-actions");
const { MINOR_CONSENT_STATEMENT } = await import("../privacy");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({ id: "stu_1", email: "parent@example.com" });
  db.consentRecord.create.mockResolvedValue({ id: "consent_1" });
});

describe("recordParentConsent", () => {
  it("re-renders the account page after the agreement is written, so the list shows it", async () => {
    await recordParentConsent(form({ agreed: "yes" }));

    expect(db.consentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "stu_1",
        kind: "parent-for-minor",
        granted: true,
        statement: MINOR_CONSENT_STATEMENT,
      }),
    });
    expect(h.revalidatePath).toHaveBeenCalledWith("/student/account");
    // After the write: a re-render ahead of it would show the old list again.
    expect(h.revalidatePath.mock.invocationCallOrder[0]).toBeGreaterThan(
      db.consentRecord.create.mock.invocationCallOrder[0]!,
    );
  });

  it("re-renders nothing when the write fails, so the failure stays loud", async () => {
    db.consentRecord.create.mockRejectedValue(new Error("connection lost"));

    await expect(recordParentConsent(form({ agreed: "yes" }))).rejects.toThrow("connection lost");
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });
});
