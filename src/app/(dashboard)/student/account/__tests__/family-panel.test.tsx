import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import type { Household, HouseholdMember } from "@/lib/student/account-loader";

/**
 * Only the student invites a parent: `householdFor` in the account actions
 * refuses someone who is in the household only as a parent. The panel must not
 * offer that person a form whose every submit is refused.
 */

vi.mock("../_components/invite-parent", () => ({
  InviteParentForm: () => <p>invite form</p>,
  PendingInvites: () => <p>pending invites</p>,
  ParentControls: ({ parentId }: { parentId: string }) => <p>controls for {parentId}</p>,
}));

const { FamilyPanel } = await import("../_components/family-panel");

const member = (
  userId: string,
  role: string,
  isYou: boolean,
  state: HouseholdMember["state"] = "active",
): HouseholdMember => ({
  userId,
  name: userId,
  avatarUrl: null,
  role,
  isPrimary: role === "student",
  state,
  isYou,
  grants: [],
});

function household(viewerRole: "student" | "parent", otherStudents: readonly string[] = []): Household {
  return {
    familyId: "fam-1",
    familyName: "Mehta household",
    members: [
      member("stu-1", "student", viewerRole === "student"),
      member("par-1", "parent", viewerRole === "parent"),
      ...otherStudents.map((id) => member(id, "student", false)),
    ],
  };
}

function panel(viewerRole: "student" | "parent", otherStudents: readonly string[] = []) {
  show(household(viewerRole, otherStudents));
}

function show(home: Household) {
  render(
    <FamilyPanel
      migrated
      invitesMigrated
      households={[home]}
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

  // The parent would see the other student too, so the action refuses it.
  it("is not offered in a household with a second student, which says to message us instead", () => {
    panel("student", ["stu-2"]);
    expect(screen.queryByText("Invite another parent")).toBeNull();
    expect(screen.queryByText("invite form")).toBeNull();
    expect(screen.getByText(/only we can add or remove a parent/)).toBeTruthy();
    // An invite sent before stays listed, so it can still be withdrawn.
    expect(screen.getByText("pending invites")).toBeTruthy();
  });

  it("says to message us in a shared household with no parent linked yet", () => {
    show({
      familyId: "fam-1",
      familyName: "Mehta household",
      members: [member("stu-1", "student", true), member("stu-2", "student", false)],
    });
    expect(screen.queryByText("Invite another parent")).toBeNull();
    expect(screen.getByText(/only we can add or remove a parent/)).toBeTruthy();
  });
});

describe("the hint that a parent's row has the controls", () => {
  it("shows when a row has them", () => {
    panel("student");
    expect(screen.getByText(/from their row above/)).toBeTruthy();
  });

  it("is not shown in a household holding only the student, as the first invite leaves it", () => {
    show({ familyId: "fam-1", familyName: "Mehta household", members: [member("stu-1", "student", true)] });
    expect(screen.queryByText(/from their row above/)).toBeNull();
    expect(screen.getByText("Invite another parent")).toBeTruthy();
  });

  it("is not shown once the only parent has left", () => {
    show({
      familyId: "fam-1",
      familyName: "Mehta household",
      members: [member("stu-1", "student", true), member("par-1", "parent", false, "ended")],
    });
    expect(screen.queryByText(/controls for/)).toBeNull();
    expect(screen.queryByText(/from their row above/)).toBeNull();
  });
});

describe("managing a linked parent (S6)", () => {
  it("gives the student controls on the parent's row, and none on their own", () => {
    panel("student");
    expect(screen.getByText("controls for par-1")).toBeTruthy();
    expect(screen.queryByText("controls for stu-1")).toBeNull();
  });

  it("gives a parent no controls over themselves or the student", () => {
    panel("parent");
    expect(screen.queryByText(/controls for/)).toBeNull();
  });

  // The parent's one row covers every student in the household, and the
  // actions refuse a change from one of them, so none is offered.
  it("gives no controls in a household with a second student, and says who changes it", () => {
    panel("student", ["stu-2"]);
    expect(screen.queryByText(/controls for/)).toBeNull();
    expect(screen.getByText(/linked to every student in this household/)).toBeTruthy();
    expect(screen.queryByText(/from their row above/)).toBeNull();
  });
});
