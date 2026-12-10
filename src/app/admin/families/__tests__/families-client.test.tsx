import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A parent's chat with tutors, from the family panel. The grant is one row for
 * the whole household, so the control on a parent's row has to say it covers
 * every student, and it goes through the reason dialog like the other changes.
 */

const h = vi.hoisted(() => ({ setChat: vi.fn() }));

vi.mock("@/app/admin/_lib/family-actions", () => ({
  addFamilyMemberAction: vi.fn(),
  createFamilyAction: vi.fn(),
  inviteParentAction: vi.fn(),
  recordConsentAction: vi.fn(),
  removeFamilyMemberAction: vi.fn(),
  revokeConsentAction: vi.fn(),
  setParentPermissionsAction: h.setChat,
  setPrimaryContactAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { FamilyDetail } = await import("../FamiliesClient");

afterEach(() => {
  cleanup();
  h.setChat.mockReset();
});

const ROLES = [
  { value: "parent", label: "Parent" },
  { value: "student", label: "Student" },
  { value: "guardian", label: "Guardian" },
];
const member = (id: string, label: string, role: string, grants: string[] | null) => ({
  id,
  userId: `u-${id}`,
  role,
  isPrimary: false,
  joinedAt: new Date("2026-01-01"),
  leftAt: null,
  label,
  email: null,
  accountStatus: "active",
  grants,
});
const priya = member("m1", "Priya Menon", "parent", ["chat"]);
const raj = member("m2", "Raj Menon", "guardian", []);
const aarav = member("m3", "Aarav Menon", "student", []);
const diya = member("m4", "Diya Menon", "student", []);

function panel(current: ReturnType<typeof member>[], mayManage = true) {
  return render(
    <FamilyDetail
      family={{ id: "f1", name: "Menon household", notes: null, current, former: [], payer: null, primaryOutOfSync: false }}
      consents={[]}
      mayManage={mayManage}
      closeHref="/admin/families"
      roleOptions={ROLES}
      consentOptions={[]}
    />,
  );
}

/** The roster row; the name is also an option in the consent form's picker. */
const row = (name: string) => screen.getAllByText(name).map((element) => element.closest("li")).find(Boolean)!;

describe("a parent's chat on the family panel", () => {
  it("is on each parent's and guardian's row, saying it covers every student in the family", () => {
    panel([priya, raj, aarav]);

    expect(within(row("Priya Menon")).getByRole("button", { name: "Turn chat off for every student in this family" })).toBeInTheDocument();
    expect(within(row("Priya Menon")).getByText(/chat with tutors on/)).toBeInTheDocument();
    expect(within(row("Raj Menon")).getByRole("button", { name: "Turn chat on for every student in this family" })).toBeInTheDocument();
    expect(within(row("Raj Menon")).getByText(/chat with tutors off/)).toBeInTheDocument();
    // A student has no grant to set.
    expect(within(row("Aarav Menon")).queryByRole("button", { name: /Turn chat/ })).toBeNull();
  });

  it("is not offered when the grant was not read, or to somebody without families.manage", () => {
    panel([{ ...priya, grants: null }, aarav]);
    expect(screen.queryByRole("button", { name: /Turn chat/ })).toBeNull();
    expect(screen.queryByText(/chat with tutors/)).toBeNull();
    cleanup();

    panel([priya, aarav], false);
    expect(screen.queryByRole("button", { name: /Turn chat/ })).toBeNull();
  });

  it("asks for a reason, names the students it covers, and sends the new setting", async () => {
    h.setChat.mockResolvedValue({ ok: true, message: "Chat with tutors is now off for Priya Menon." });
    panel([priya, aarav, diya]);

    fireEvent.click(screen.getByRole("button", { name: "Turn chat off for every student in this family" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Turn chat with tutors off for Priya Menon")).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      "This one setting covers every student in Menon household (Aarav Menon, Diya Menon). With it off, Priya Menon can no longer read their messages with tutors or write to those tutors.",
    );
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Both students asked us on the phone." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn chat off" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.setChat).toHaveBeenCalledWith({
      familyId: "f1",
      memberId: "m1",
      permissions: { chat: false },
      reason: "Both students asked us on the phone.",
    });
    expect(screen.getByRole("status")).toHaveTextContent("Chat with tutors is now off for Priya Menon.");
  });

  // The grant also opens every listed student's tutor threads to the parent
  // (src/lib/parent/portal.ts), which is what a sibling joining switches it off for.
  it("says that turning it on lets the parent read each student's messages with tutors, not only write to them", () => {
    panel([raj, aarav, diya]);

    fireEvent.click(screen.getByRole("button", { name: "Turn chat on for every student in this family" }));

    expect(screen.getByRole("dialog")).toHaveTextContent(
      "This one setting covers every student in Menon household (Aarav Menon, Diya Menon). With it on, Raj Menon can read the messages each of them exchanges with their tutors, and write to those tutors.",
    );
  });
});

describe("recording a parent's consent for a minor", () => {
  // `role` is free text: an import writes "Student", and the server reads it the same way.
  it("offers a child whose role was stored as \"Student\"", () => {
    const imported = member("m5", "Kabir Menon", "Student", []);
    render(
      <FamilyDetail
        family={{ id: "f1", name: "Menon household", notes: null, current: [priya, imported], former: [], payer: null, primaryOutOfSync: false }}
        consents={[]}
        mayManage
        closeHref="/admin/families"
        roleOptions={ROLES}
        consentOptions={[{ value: "parent-for-minor", label: "Parent for a minor" }]}
      />,
    );

    const picker = screen.getByRole("combobox", { name: "Which student it is for" });
    expect(within(picker).getByRole("option", { name: "Kabir Menon" })).toBeInTheDocument();
    expect(screen.queryByText(/Nobody in this family is a student yet/)).toBeNull();
  });
});
