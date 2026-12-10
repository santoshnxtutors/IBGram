import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CAPABILITIES, CAPABILITY_MODULES, FINANCE_CAPABILITIES } from "@/app/admin/_lib/capabilities";
import type { ActionResult } from "@/app/admin/_lib/staff-actions";

/** The role editor: grouped, labelled permissions, and every change behind a reason. */

type Action = (form: FormData) => Promise<ActionResult>;

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const { RoleEditor } = await import("../RoleEditor");

const ok = (message: string) => vi.fn<Action>(async () => ({ ok: true, message }));
const values = (container: HTMLElement) =>
  within(container)
    .getAllByRole("checkbox")
    .map((box) => (box as HTMLInputElement).value);

function editSupport(save: Action, memberCount = 3) {
  render(
    <RoleEditor
      name="Support Executive"
      description="Answers the inbox."
      capabilities={["convos.view", "convos.send"]}
      save={save}
      role={{ id: "role_support", memberCount, archived: false, archive: ok("Role archived."), restore: ok("Role restored.") }}
    />,
  );
}

/** Type a reason into the open dialog and press its confirm button. */
function confirmWith(reason: string, button: string) {
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole("button", { name: button }));
  return dialog;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("RoleEditor", () => {
  it("groups every permission by module, sets finance apart for Super Admins only, and labels every box", () => {
    editSupport(ok("Saved."));

    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(CAPABILITIES.length);
    for (const box of boxes) expect(box).toHaveAccessibleName();

    for (const group of CAPABILITY_MODULES) {
      expect(values(screen.getByRole("group", { name: group.label }))).toEqual([...group.capabilities]);
    }
    const finance = screen.getByRole("group", { name: /Super Admin grants only/ });
    expect(values(finance).sort()).toEqual([...FINANCE_CAPABILITIES].sort());
    expect(finance.parentElement?.contains(screen.getByRole("group", { name: "Messages" }))).toBe(false);
  });

  it("says who a save affects, then saves the ticked permissions in order with the reason", async () => {
    const save = ok("Saved permissions.");
    editSupport(save);

    const saveButton = screen.getByRole("button", { name: "Save role" });
    expect(saveButton).toBeDisabled();
    expect(screen.getByText(/3 people hold this role; their access changes on their next click\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Manage macros" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Read conversations" }));
    fireEvent.click(saveButton);
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "3 people hold this role; their access changes on their next click.",
    );
    confirmWith("Support now owns the macros", "Save role");

    expect(await screen.findByRole("status")).toHaveTextContent("Saved permissions.");
    const form = save.mock.calls[0]![0];
    expect(form.get("roleId")).toBe("role_support");
    expect(form.get("name")).toBe("Support Executive");
    expect(form.getAll("capability")).toEqual(["convos.send", "macros.manage"]);
    expect(form.get("reason")).toBe("Support now owns the macros");
    expect(router.refresh).toHaveBeenCalled();
  });

  it("keeps the dialog open with the server's refusal", async () => {
    editSupport(vi.fn<Action>(async () => ({ ok: false, error: "Another role already has that name." })));

    fireEvent.change(screen.getByRole("textbox", { name: "Role name" }), { target: { value: "Manager" } });
    fireEvent.click(screen.getByRole("button", { name: "Save role" }));
    const dialog = confirmWith("Renaming to match the org chart", "Save role");

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Another role already has that name.");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("creates a role once it has a name, then opens the new role's page", async () => {
    const save = vi.fn<Action>(async () => ({ ok: true, message: "Created the Night desk role.", roleId: "role_night" }));
    render(<RoleEditor capabilities={["leads.view"]} save={save} />);

    const create = screen.getByRole("button", { name: "Create role" });
    expect(create).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Archive|Restore/ })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Role name" }), { target: { value: "Night desk" } });
    fireEvent.click(create);
    confirmWith("Overnight enquiries need their own desk", "Create role");

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/admin/system/roles/role_night"));
    const form = save.mock.calls[0]![0];
    expect(form.get("roleId")).toBeNull();
    expect(form.get("name")).toBe("Night desk");
    expect(form.getAll("capability")).toEqual(["leads.view"]);
  });

  it("falls back to the list when a create returns no id", async () => {
    render(<RoleEditor capabilities={["leads.view"]} save={ok("Created the Night desk role.")} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Role name" }), { target: { value: "Night desk" } });
    fireEvent.click(screen.getByRole("button", { name: "Create role" }));
    confirmWith("Overnight enquiries need their own desk", "Create role");

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/admin/system/roles"));
  });

  it("archives a role nobody holds, sending only its id and the reason", async () => {
    const archive = ok("Role archived.");
    render(
      <RoleEditor
        name="Old desk"
        capabilities={["leads.view"]}
        save={ok("Saved.")}
        role={{ id: "role_old", memberCount: 0, archived: false, archive, restore: ok("Role restored.") }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Archive role" }));
    confirmWith("Nobody has used this desk since June", "Archive role");

    expect(await screen.findByRole("status")).toHaveTextContent("Role archived.");
    const form = archive.mock.calls[0]![0];
    expect(form.get("roleId")).toBe("role_old");
    expect(form.get("reason")).toBe("Nobody has used this desk since June");
    expect(form.getAll("capability")).toEqual([]);
  });
});
