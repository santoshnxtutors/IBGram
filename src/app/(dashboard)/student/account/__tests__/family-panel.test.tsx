import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import type { Household } from "@/lib/student/account-loader";

/**
 * Only the student invites a parent: `householdFor` in the account actions
 * refuses someone who is in the household only as a parent. The panel must not
 * offer that person a form whose every submit is refused.
 */

vi.mock("../_components/invite-parent", () => ({
  InviteParentForm: () => <p>invite form</p>,
  PendingInvites: () => null,
}));

const { FamilyPanel } = await import("../_components/family-panel");

function household(viewerRole: "student" | "parent"): Household {
  const member = (userId: string, role: string, isYou: boolean) => ({
    userId,
    name: userId,
    avatarUrl: null,
    role,
    isPrimary: role === "student",
    state: "active" as const,
    isYou,
  });
  return {
    familyId: "fam-1",
    familyName: "Mehta household",
    members: [member("stu-1", "student", viewerRole === "student"), member("par-1", "parent", viewerRole === "parent")],
  };
}

function panel(viewerRole: "student" | "parent") {
  render(
    <FamilyPanel
      migrated
      invitesMigrated
      households={[household(viewerRole)]}
      invites={[]}
      options={[]}
      viewingAs={null}
      scope={null}
      refusedChild={false}
      now={Date.UTC(2026, 11, 2)}
    />,
  );
}

describe("inviting another parent", () => {
  it("is offered to the student", () => {
    panel("student");
    expect(screen.getByText("Invite another parent")).toBeTruthy();
  });

  it("is not offered to a parent, whom the action would refuse", () => {
    panel("parent");
    expect(screen.queryByText("Invite another parent")).toBeNull();
    expect(screen.queryByText("invite form")).toBeNull();
  });
});
