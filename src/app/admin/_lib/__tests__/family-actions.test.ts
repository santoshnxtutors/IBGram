// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The families screen's server actions: what the operator reads after each
 * one. The rules themselves are families.test.ts's; this is the sentence.
 */

const h = vi.hoisted(() => ({ addMember: vi.fn(), setParentPermissions: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../access", () => ({
  AccessDeniedError: class AccessDeniedError extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`Access denied: ${capability} (${reason})`);
    }
  },
  isMissingTableError: () => false,
}));
vi.mock("../audit", () => ({ AuditRequiredError: class AuditRequiredError extends Error {} }));
vi.mock("../families", () => ({
  FamilyError: class FamilyError extends Error {},
  addMember: h.addMember,
  setParentPermissions: h.setParentPermissions,
}));

const { addFamilyMemberAction, setParentPermissionsAction } = await import("../family-actions");
const { AccessDeniedError } = await import("../access");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("addFamilyMemberAction", () => {
  const add = () => addFamilyMemberAction({ familyId: "fam-1", email: "diya@example.com", role: "student" });
  const added = (permissionsOffFor: string[]) =>
    h.addMember.mockResolvedValue({ memberId: "m-9", label: "Diya Menon", familyName: "Menon household", permissionsOffFor });

  it("says whose chat the new student switched off, and where to turn it back on", async () => {
    added(["Priya Menon"]);

    expect(await add()).toEqual({
      ok: true,
      message:
        "Diya Menon is now in Menon household. Chat with tutors is now off for Priya Menon: it lets a parent read the messages every student in the family exchanges with their tutors, and write to those tutors, so it would have opened Diya Menon's messages too. You can turn it back on from their row.",
    });
  });

  it("names every parent it switched off", async () => {
    added(["Priya Menon", "Raj Menon"]);

    const reply = await add();

    expect(reply.ok && reply.message).toContain("is now off for Priya Menon and Raj Menon:");
    expect(reply.ok && reply.message).toContain("from their rows.");
  });

  it("says nothing about chat when nothing was switched off", async () => {
    added([]);

    expect(await add()).toEqual({ ok: true, message: "Diya Menon is now in Menon household." });
  });
});

describe("setParentPermissionsAction", () => {
  const input = { familyId: "fam-1", memberId: "m-2", permissions: { chat: true }, reason: "Both students asked us by email." };

  it("passes the setting and the reason through, and names every student it covers", async () => {
    h.setParentPermissions.mockResolvedValue({
      label: "Priya Menon",
      familyName: "Menon household",
      granted: ["chat"],
      students: ["Aarav Menon", "Diya Menon"],
    });

    expect(await setParentPermissionsAction(input)).toEqual({
      ok: true,
      message: "Chat with tutors is now on for Priya Menon, for every student in Menon household (Aarav Menon and Diya Menon).",
    });
    expect(h.setParentPermissions).toHaveBeenCalledWith(input);
  });

  it("says off when it was switched off", async () => {
    h.setParentPermissions.mockResolvedValue({ label: "Priya Menon", familyName: "Menon household", granted: [], students: ["Aarav Menon"] });

    const reply = await setParentPermissionsAction({ ...input, permissions: { chat: false } });

    expect(reply).toEqual({ ok: true, message: "Chat with tutors is now off for Priya Menon, for every student in Menon household (Aarav Menon)." });
  });

  it("asks for a reason, and refuses somebody without access, as a sentence", async () => {
    h.setParentPermissions.mockImplementationOnce(async () => {
      throw new AccessDeniedError("families.manage" as never, "no-reason");
    });
    expect(await setParentPermissionsAction({ ...input, reason: "" })).toEqual({
      ok: false,
      error: "Write a reason of at least 8 characters before confirming.",
    });

    h.setParentPermissions.mockImplementationOnce(async () => {
      throw Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    });
    expect(await setParentPermissionsAction(input)).toEqual({ ok: false, error: "You do not have access to do that." });
  });
});
