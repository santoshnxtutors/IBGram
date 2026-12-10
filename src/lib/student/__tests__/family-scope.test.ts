import { describe, expect, it } from "vitest";

import {
  acceptInvite,
  childSwitcher,
  inviteParent,
  membershipState,
  normaliseRole,
  parentCanSee,
  parentScope,
  sameRecipient,
  sanitiseParentPermissions,
  PARENT_INVITE_TTL_MS,
  PARENT_ROLES,
  PARENT_SCOPES,
  type FamilyMemberRow,
  type FamilyRow,
  type ParentInvite,
} from "@/lib/student/family";

const NOW = Date.UTC(2026, 2, 15, 9, 30); // 2026-03-15T09:30Z
const DAY = 24 * 60 * 60_000;

const student = { userId: "stu_1", familyId: "fam_A" };

function parentRow(over: Partial<FamilyMemberRow> = {}): FamilyMemberRow {
  return { familyId: "fam_A", userId: "par_1", role: "parent", joinedAt: NOW - 30 * DAY, leftAt: null, ...over };
}

/** Collapse a scope result to the reason a denial carried, so a test can
 *  assert the *reason* and not just the refusal — the wrong reason on screen
 *  sends a parent to the wrong place. */
function reason(scope: ReturnType<typeof parentScope>): string | null {
  const first = scope.verdicts[0];
  return first && !first.allowed ? first.reason : null;
}

describe("parentScope", () => {
  it("promotes classes, attendance and money, and withholds chat until permitted", () => {
    const scope = parentScope(student, parentRow(), null, NOW);
    expect(scope.allowed).toEqual(["classes", "attendance", "money"]);
    expect(scope.verdicts.find((v) => v.scope === "money")).toEqual({
      scope: "money",
      allowed: true,
      basis: "always",
    });
    expect(scope.verdicts.find((v) => v.scope === "chat")).toEqual({
      scope: "chat",
      allowed: false,
      reason: "not-permitted",
    });
  });

  it("grants chat on the student's permission, marked as permitted rather than always", () => {
    const scope = parentScope(student, parentRow(), { chat: true }, NOW);
    expect(scope.allowed).toContain("chat");
    expect(scope.verdicts.find((v) => v.scope === "chat")).toEqual({
      scope: "chat",
      allowed: true,
      basis: "permitted",
    });
  });

  it("revoking chat takes effect on the very next check", () => {
    const granted = parentScope(student, parentRow(), { chat: true }, NOW);
    expect(parentCanSee(granted, "chat")).toBe(true);
    const revoked = parentScope(student, parentRow(), {}, NOW);
    expect(parentCanSee(revoked, "chat")).toBe(false);
    expect(revoked.allowed).not.toContain("chat");
  });

  it("refuses everything to a parent of a different child", () => {
    const other = parentRow({ familyId: "fam_B", userId: "par_other" });
    const scope = parentScope(student, other, { chat: true }, NOW);
    expect(scope.allowed).toEqual([]);
    expect(reason(scope)).toBe("not-a-family-member");
    // The permission map said yes. Household identity is checked first, so it
    // never gets a vote.
    expect(parentCanSee(scope, "money")).toBe(false);
  });

  it("refuses everything when the child is in no household", () => {
    const scope = parentScope({ userId: "stu_1", familyId: null }, parentRow(), { chat: true }, NOW);
    expect(scope.familyId).toBeNull();
    expect(scope.allowed).toEqual([]);
    expect(reason(scope)).toBe("student-not-in-family");
  });

  it.each([["student"], ["uncle"], [""], ["   "]])("refuses the role %j", (role) => {
    const scope = parentScope(student, parentRow({ role }), { chat: true }, NOW);
    expect(scope.allowed).toEqual([]);
    expect(reason(scope)).toBe("not-a-parent");
  });

  it.each([["Parent"], [" guardian "], ["GUARDIAN"]])("accepts the role %j", (role) => {
    expect(parentScope(student, parentRow({ role }), null, NOW).allowed).toContain("money");
  });

  it("refuses the student's own id arriving down the parent path", () => {
    const scope = parentScope(student, parentRow({ userId: "stu_1" }), null, NOW);
    expect(reason(scope)).toBe("is-the-student");
  });

  describe("membership dates", () => {
    it("treats leftAt exactly at now as ended, not as one last tick of access", () => {
      const scope = parentScope(student, parentRow({ leftAt: NOW }), { chat: true }, NOW);
      expect(scope.allowed).toEqual([]);
      expect(reason(scope)).toBe("membership-ended");
    });

    it("keeps access for the millisecond before leftAt", () => {
      expect(parentScope(student, parentRow({ leftAt: NOW + 1 }), null, NOW).allowed).toContain("money");
    });

    it("treats joinedAt exactly at now as active, so accepting an invite works in the same request", () => {
      expect(parentScope(student, parentRow({ joinedAt: NOW }), null, NOW).allowed).toContain("classes");
    });

    it("refuses a membership that starts in the future", () => {
      const scope = parentScope(student, parentRow({ joinedAt: NOW + 1 }), null, NOW);
      expect(reason(scope)).toBe("membership-not-started");
    });

    it.each([
      ["leftAt", parentRow({ leftAt: "not-a-date" })],
      ["joinedAt", parentRow({ joinedAt: "nonsense" })],
    ])("refuses when %s cannot be read", (_label, member) => {
      const scope = parentScope(student, member, { chat: true }, NOW);
      expect(scope.allowed).toEqual([]);
      expect(reason(scope)).toBe("membership-unreadable");
    });

    it("reads Date, ISO string and epoch number alike", () => {
      const iso = new Date(NOW - DAY).toISOString();
      const asDate = parentScope(student, parentRow({ joinedAt: new Date(NOW - DAY) }), null, new Date(NOW));
      const asIso = parentScope(student, parentRow({ joinedAt: iso }), null, iso);
      expect(asDate.allowed).toEqual(asIso.allowed);
      expect(membershipState({ joinedAt: iso, leftAt: null }, NOW)).toBe("active");
    });
  });

  describe("deny by default", () => {
    it("ignores a truthy-but-not-true permission value", () => {
      for (const value of ["true", 1, {}, [], "yes"]) {
        const scope = parentScope(student, parentRow(), { chat: value }, NOW);
        expect(scope.allowed).not.toContain("chat");
      }
    });

    it("ignores an unknown permission key entirely", () => {
      const scope = parentScope(student, parentRow(), { progress: true, "*": true, admin: true }, NOW);
      expect(scope.allowed).toEqual(["classes", "attendance", "money"]);
      expect(parentCanSee(scope, "progress")).toBe(false);
      expect(parentCanSee(scope, "*")).toBe(false);
    });

    it("cannot be used to switch a promoted scope off", () => {
      const scope = parentScope(student, parentRow(), { money: false, attendance: false }, NOW);
      expect(scope.allowed).toContain("money");
      expect(scope.allowed).toContain("attendance");
    });

    it("drops promoted and unknown keys when storing a permission map", () => {
      expect(sanitiseParentPermissions({ chat: true, money: true, progress: true })).toEqual({ chat: true });
      expect(sanitiseParentPermissions(null)).toEqual({});
      expect(sanitiseParentPermissions({ chat: false })).toEqual({});
    });

    it("returns a verdict for every known scope, allowed or not", () => {
      const scope = parentScope(student, parentRow(), { chat: true }, NOW);
      expect(scope.verdicts.map((v) => v.scope)).toEqual([...PARENT_SCOPES]);
    });

    it("refuses a scope name that is not one of ours", () => {
      const scope = parentScope(student, parentRow(), { chat: true }, NOW);
      for (const key of ["", "MONEY", "money ", "__proto__", "constructor"]) {
        expect(parentCanSee(scope, key)).toBe(false);
      }
    });
  });
});

describe("inviteParent", () => {
  const base = {
    token: "tok_abc",
    familyId: "fam_A",
    studentId: "stu_1",
    invitedByUserId: "stu_1",
    channel: "email" as const,
    to: "  Dad@Example.COM ",
  };

  it("normalises the address and dates the invite seven days out", () => {
    const result = inviteParent(base, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.invite.to).toBe("dad@example.com");
    expect(result.invite.createdAt).toBe(NOW);
    expect(result.invite.expiresAt).toBe(NOW + PARENT_INVITE_TTL_MS);
    expect(PARENT_INVITE_TTL_MS).toBe(7 * DAY);
    expect(result.invite.acceptedAt).toBeNull();
    expect(result.invite.revokedAt).toBeNull();
  });

  it("stores only the permissions a student can actually choose", () => {
    const result = inviteParent({ ...base, permissions: { chat: true, money: true } }, NOW);
    expect(result.ok && result.invite.permissions).toEqual({ chat: true });
  });

  it("keeps a phone as digits and tolerates how people type one", () => {
    const result = inviteParent({ ...base, channel: "phone", to: "+91 98765-43210" }, NOW);
    expect(result.ok && result.invite.to).toBe("919876543210");
  });

  it.each([
    ["dad@example", "bad-recipient"],
    ["dad@@example.com", "bad-recipient"],
    ["", "bad-recipient"],
    ["dad at example dot com", "bad-recipient"],
  ])("refuses the email %j", (to, error) => {
    const result = inviteParent({ ...base, to }, NOW);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toBe(error);
  });

  it.each([["987654321"], ["1234567890123456"], ["abc"]])("refuses the phone %j", (to) => {
    const result = inviteParent({ ...base, channel: "phone", to }, NOW);
    expect(!result.ok && result.error).toBe("bad-recipient");
  });

  it.each([[0], [-1], [Number.POSITIVE_INFINITY], [Number.NaN]])("refuses a ttl of %j", (ttlMs) => {
    const result = inviteParent({ ...base, ttlMs }, NOW);
    expect(!result.ok && result.error).toBe("bad-ttl");
  });

  it("names the missing field rather than failing generically", () => {
    expect(!inviteParent({ ...base, token: " " }, NOW).ok).toBe(true);
    const cases = [
      [{ token: "" }, "missing-token"],
      [{ familyId: "" }, "missing-family"],
      [{ studentId: "" }, "missing-student"],
      [{ invitedByUserId: "" }, "missing-inviter"],
      [{ channel: "whatsapp" as unknown as "email" }, "bad-channel"],
    ] as const;
    for (const [over, error] of cases) {
      const result = inviteParent({ ...base, ...over }, NOW);
      expect(!result.ok && result.error).toBe(error);
    }
  });

  it("refuses an unreadable clock instead of minting a NaN deadline", () => {
    const result = inviteParent(base, "whenever");
    expect(!result.ok && result.error).toBe("bad-clock");
  });
});

describe("acceptInvite", () => {
  function invite(over: Partial<ParentInvite> = {}): ParentInvite {
    return {
      token: "tok_abc",
      familyId: "fam_A",
      studentId: "stu_1",
      invitedByUserId: "stu_1",
      channel: "email",
      to: "dad@example.com",
      permissions: { chat: true },
      createdAt: NOW - DAY,
      expiresAt: NOW - DAY + PARENT_INVITE_TTL_MS,
      acceptedAt: null,
      revokedAt: null,
      ...over,
    };
  }

  it("produces the family member row to insert", () => {
    const result = acceptInvite(invite(), { userId: "par_1", email: "Dad@Example.com" }, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.member).toEqual({
      familyId: "fam_A",
      userId: "par_1",
      role: "parent",
      isPrimary: false,
      joinedAt: NOW,
      permissions: { chat: true },
    });
    expect(result.acceptedAt).toBe(NOW);
  });

  it("re-sanitises permissions that were tampered with while stored", () => {
    const stored = invite({ permissions: { chat: true, money: true } as never });
    const result = acceptInvite(stored, { userId: "par_1", email: "dad@example.com" }, NOW);
    expect(result.ok && result.member.permissions).toEqual({ chat: true });
  });

  it("is dead exactly at expiresAt, and alive one millisecond before", () => {
    const i = invite({ expiresAt: NOW });
    const at = acceptInvite(i, { userId: "par_1", email: "dad@example.com" }, NOW);
    expect(!at.ok && at.error).toBe("expired");
    const just = acceptInvite(i, { userId: "par_1", email: "dad@example.com" }, NOW - 1);
    expect(just.ok).toBe(true);
  });

  it("still says already-used when a used invite has also expired", () => {
    const used = invite({ acceptedAt: NOW - 2 * DAY, expiresAt: NOW - DAY });
    const result = acceptInvite(used, { userId: "par_1", email: "dad@example.com" }, NOW);
    expect(!result.ok && result.error).toBe("already-used");
  });

  it("says revoked rather than expired when the student withdrew it", () => {
    const revoked = invite({ revokedAt: NOW - 2 * DAY, expiresAt: NOW - DAY });
    const result = acceptInvite(revoked, { userId: "par_1", email: "dad@example.com" }, NOW);
    expect(!result.ok && result.error).toBe("revoked");
  });

  it("refuses a forwarded link opened by somebody else", () => {
    const result = acceptInvite(invite(), { userId: "par_9", email: "uncle@example.com" }, NOW);
    expect(!result.ok && result.error).toBe("wrong-recipient");
  });

  it("matches a phone invite across the country code", () => {
    const i = invite({ channel: "phone", to: "919876543210" });
    expect(acceptInvite(i, { userId: "par_1", phone: "98765 43210" }, NOW).ok).toBe(true);
    expect(acceptInvite(i, { userId: "par_1", phone: "+91 98765 43210" }, NOW).ok).toBe(true);
    const wrong = acceptInvite(i, { userId: "par_1", phone: "9000000000" }, NOW);
    expect(!wrong.ok && wrong.error).toBe("wrong-recipient");
  });

  it("looks at the channel's own field, not whichever one happens to be filled", () => {
    const i = invite({ channel: "phone", to: "919876543210" });
    const result = acceptInvite(i, { userId: "par_1", email: "dad@example.com" }, NOW);
    expect(!result.ok && result.error).toBe("wrong-recipient");
  });

  it("refuses the child accepting their own parent invite", () => {
    const result = acceptInvite(invite(), { userId: "stu_1", email: "dad@example.com" }, NOW);
    expect(!result.ok && result.error).toBe("is-the-student");
  });

  it("refuses an acceptor with no account and an invite with no deadline", () => {
    const noUser = acceptInvite(invite(), { userId: " ", email: "dad@example.com" }, NOW);
    expect(!noUser.ok && noUser.error).toBe("missing-user");
    const noDeadline = acceptInvite(invite({ expiresAt: Number.NaN }), { userId: "par_1" }, NOW);
    expect(!noDeadline.ok && noDeadline.error).toBe("bad-invite");
  });

  it("matches recipients the same way whichever side asks", () => {
    expect(sameRecipient("email", " A@B.CO ", "a@b.co")).toBe(true);
    expect(sameRecipient("email", "a@b.co", "a@b.com")).toBe(false);
    expect(sameRecipient("phone", "+919876543210", "9876543210")).toBe(true);
    expect(sameRecipient("phone", null, "9876543210")).toBe(false);
  });
});

describe("childSwitcher", () => {
  function member(over: Partial<FamilyMemberRow>): FamilyMemberRow {
    return { familyId: "fam_A", userId: "x", role: "student", joinedAt: NOW - 100 * DAY, leftAt: null, ...over };
  }

  const famA: FamilyRow = {
    id: "fam_A",
    name: "Sharma",
    members: [
      member({ userId: "par_1", role: "parent" }),
      member({ userId: "stu_1", displayName: "Riya", avatarUrl: "/a.png" }),
      member({ userId: "stu_2", displayName: "Arjun" }),
    ],
  };

  const famB: FamilyRow = {
    id: "fam_B",
    name: "Other",
    members: [member({ familyId: "fam_B", userId: "par_2", role: "parent" }), member({ familyId: "fam_B", userId: "stu_9", displayName: "Zara" })],
  };

  it("lists a parent's own children, alphabetically, and nobody else's", () => {
    const options = childSwitcher([famA, famB], { userId: "par_1" }, NOW);
    expect(options.map((o) => o.studentId)).toEqual(["stu_2", "stu_1"]);
    expect(options[0]).toEqual({
      familyId: "fam_A",
      familyName: "Sharma",
      studentId: "stu_2",
      name: "Arjun",
      avatarUrl: null,
    });
    expect(options.map((o) => o.studentId)).not.toContain("stu_9");
  });

  it("gives the parent of another child nothing from this household", () => {
    expect(childSwitcher([famA, famB], { userId: "par_2" }, NOW).map((o) => o.studentId)).toEqual(["stu_9"]);
  });

  it("drops a household the viewer has left", () => {
    const left: FamilyRow = {
      ...famA,
      members: famA.members.map((m) => (m.userId === "par_1" ? { ...m, leftAt: NOW - DAY } : m)),
    };
    expect(childSwitcher([left], { userId: "par_1" }, NOW)).toEqual([]);
  });

  it("drops a child who has left, but keeps the sibling", () => {
    const left: FamilyRow = {
      ...famA,
      members: famA.members.map((m) => (m.userId === "stu_1" ? { ...m, leftAt: NOW } : m)),
    };
    expect(childSwitcher([left], { userId: "par_1" }, NOW).map((o) => o.studentId)).toEqual(["stu_2"]);
  });

  it("never lists the viewer, even when they hold a student row too", () => {
    const both: FamilyRow = {
      ...famA,
      members: [...famA.members, member({ userId: "par_1", displayName: "Dad" })],
    };
    expect(childSwitcher([both], { userId: "par_1" }, NOW).map((o) => o.studentId)).not.toContain("par_1");
  });

  it("shows a child who lives in two households once per household", () => {
    const shared: FamilyRow = {
      id: "fam_C",
      name: "Verma",
      members: [member({ familyId: "fam_C", userId: "par_1", role: "parent" }), member({ familyId: "fam_C", userId: "stu_1", displayName: "Riya" })],
    };
    const options = childSwitcher([famA, shared], { userId: "par_1" }, NOW);
    expect(options.filter((o) => o.studentId === "stu_1").map((o) => o.familyName)).toEqual(["Sharma", "Verma"]);
  });

  it("collapses a duplicated membership row into one option", () => {
    const dup: FamilyRow = {
      ...famA,
      members: [...famA.members, member({ userId: "stu_1", displayName: "Riya" })],
    };
    expect(childSwitcher([dup], { userId: "par_1" }, NOW).filter((o) => o.studentId === "stu_1")).toHaveLength(1);
  });

  it("puts an unnamed child last and reports no name rather than inventing one", () => {
    const unnamed: FamilyRow = {
      ...famA,
      members: [...famA.members, member({ userId: "stu_3", displayName: "   " })],
    };
    const options = childSwitcher([unnamed], { userId: "par_1" }, NOW);
    expect(options[options.length - 1]).toMatchObject({ studentId: "stu_3", name: null });
  });

  it("is empty for a viewer with no id, an empty list, or a non-parent role", () => {
    expect(childSwitcher([famA], { userId: "  " }, NOW)).toEqual([]);
    expect(childSwitcher([], { userId: "par_1" }, NOW)).toEqual([]);
    expect(childSwitcher([famA], { userId: "stu_1" }, NOW)).toEqual([]);
  });
});

/**
 * The role reading every recipient query shares (tutor notices, class events,
 * the parent audience, the console, the library route). `role` is free text,
 * so an imported "Parent" is the same relationship as "parent".
 */
describe("PARENT_ROLES and normaliseRole", () => {
  it("read an imported spelling as the same role, and widen nothing", () => {
    expect(PARENT_ROLES).toEqual(["parent", "guardian"]);
    for (const role of ["parent", "Parent", " parent", "GUARDIAN", "Guardian\t"]) {
      expect(PARENT_ROLES.includes(normaliseRole(role))).toBe(true);
    }
    for (const role of ["grandparent", "student", "tutor", "", null, undefined]) {
      expect(PARENT_ROLES.includes(normaliseRole(role))).toBe(false);
    }
    expect(normaliseRole(" Student ")).toBe("student");
  });
});
