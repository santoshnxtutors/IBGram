import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Add a person: the page offers only what addPersonAction would accept, and
 * the form asks for a role unless the level is L0, fixes an L2's new person
 * under the L2, and previews what the role gives at the chosen level.
 */

const h = vi.hoisted(() => ({ add: vi.fn() }));

const EXECUTIVE = [
  "people.view", "leads.view", "leads.manage", "sessions.manage", "attendance.manage", "content.edit", "convos.view", "convos.send",
] as const;

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  // An L2 on team reach, holding the Manager-ish set plus access.manage and people.add.
  requireCapability: vi.fn(async () => ({
    staffId: "s-meera",
    username: "meera",
    level: "manager",
    capabilities: new Set([...EXECUTIVE, "access.manage", "people.add"]),
    reach: { mode: "team", staffIds: [], teamIds: [] },
  })),
}));
vi.mock("@/app/admin/_lib/roles", () => ({
  listRoles: vi.fn(async () => ({
    ready: true,
    roles: [
      { id: "role_executive", name: "Executive", description: null, capabilities: [...EXECUTIVE], archivedAt: null, containsFinance: false },
      { id: "role_senior_admin", name: "Senior Admin", description: null, capabilities: [...EXECUTIVE, "people.edit"], archivedAt: null, containsFinance: false },
      { id: "role_finance", name: "Finance & Accounts", description: null, capabilities: ["people.view", "money.view"], archivedAt: null, containsFinance: true },
    ],
  })),
}));
vi.mock("@/app/admin/_lib/staff", () => ({
  listStaff: vi.fn(async () => [
    { staffId: "s-omar", firstName: "Omar", lastName: null, username: "omar", level: "owner", status: "active" },
    { staffId: "s-meera", firstName: "Meera", lastName: "Iyer", username: "meera", level: "manager", status: "active" },
  ]),
}));
vi.mock("@/app/admin/_lib/staff-actions", () => ({ addPersonAction: h.add }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { default: AddPersonPage } = await import("../add/page");
const { AddPersonForm } = await import("../add/AddPersonForm");

afterEach(() => {
  cleanup();
  h.add.mockReset();
});

/** The control a visible label names, in a server-rendered document. */
function control(doc: Document, label: string): HTMLElement | null {
  const tag = [...doc.querySelectorAll("label")].find((l) => l.textContent === label);
  return tag ? doc.getElementById(tag.getAttribute("for")!) : null;
}
const options = (select: HTMLElement | null) => [...(select?.querySelectorAll("option") ?? [])].map((o) => o.textContent);

describe("the add-person page for an L2", () => {
  it("offers only L3, only roles within the L2's own access, no wider reach, and fixes the manager", async () => {
    const doc = new DOMParser().parseFromString(renderToString((await AddPersonPage()) as React.ReactElement), "text/html");

    expect(options(control(doc, "Level"))).toEqual(["L3 · Executive"]);
    // Senior Admin holds more than this L2 does; finance is an L0's to give.
    expect(options(control(doc, "Role"))).toEqual(["Pick a role", "Executive"]);
    expect(options(control(doc, "Record reach"))).toEqual(["Their team's records", "Only records assigned to them"]);
    // Says why the lists are short, without naming a finance role to someone who cannot see money.
    expect(doc.body.textContent).toContain("Not offered: Senior Admin. Each includes access you cannot give.");
    expect(doc.body.textContent).not.toContain("Finance & Accounts");
    expect(doc.body.textContent).toContain("as wide as your own");

    const reportsTo = control(doc, "Reports to") as HTMLInputElement;
    expect(reportsTo.tagName).toBe("INPUT");
    expect(reportsTo.hasAttribute("readonly")).toBe(true);
    expect(reportsTo.getAttribute("value")).toBe("Meera Iyer (you)");
  });
});

const ROLES = [
  { id: "role_executive", name: "Executive", description: "Works their own leads.", capabilities: [...EXECUTIVE] },
  { id: "role_ops", name: "Ops", description: null, capabilities: ["people.view", "settings.manage"] as const },
];
const MANAGERS = [
  { staffId: "s-omar", name: "Omar", level: "owner" as const },
  { staffId: "s-bina", name: "Bina", level: "lead" as const },
  { staffId: "s-chen", name: "Chen", level: "operator" as const },
];

function renderForm(overrides: Partial<React.ComponentProps<typeof AddPersonForm>> = {}) {
  render(
    <AddPersonForm
      levels={["owner", "lead", "manager", "operator"]}
      roles={ROLES.map((r) => ({ ...r, capabilities: [...r.capabilities] }))}
      reaches={["all", "team", "own"]}
      managers={MANAGERS}
      fixedManager={null}
      suggestedPassword="amber-cedar-1234"
      {...overrides}
    />,
  );
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "new@ibgram.com" } });
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: "newbie" } });
}

const submitForm = () => fireEvent.submit(screen.getByRole("button", { name: "Review and add" }).closest("form")!);

async function confirm(): Promise<FormData> {
  h.add.mockResolvedValue({ ok: true, message: "Added." });
  fireEvent.change(screen.getByLabelText(/Why are you doing this/), { target: { value: "New hire for admissions" } });
  fireEvent.click(screen.getByRole("button", { name: "Add person" }));
  await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
  return h.add.mock.calls[0]![0] as FormData;
}

describe("AddPersonForm", () => {
  it("asks for a role unless the level is L0", async () => {
    renderForm();
    submitForm();
    expect(screen.getByRole("alert").textContent).toBe("Pick a role: it decides what they can do.");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.change(screen.getByLabelText("Level"), { target: { value: "owner" } });
    expect(screen.queryByLabelText("Role")).toBeNull();
    expect(screen.queryByLabelText("Record reach")).toBeNull();
    submitForm();
    expect(screen.getByRole("dialog").textContent).toContain("Give newbie L0 · Super Admin");

    const sent = await confirm();
    expect(sent.get("level")).toBe("owner");
    expect(sent.get("roleId")).toBeNull();
    expect(sent.get("dataReach")).toBeNull();
  });

  it("sends the role and the level's default reach, and offers only managers who outrank the level", async () => {
    renderForm();
    expect(options(screen.getByLabelText("Reports to"))).toEqual(["Nobody yet", "Omar · L0 · Super Admin", "Bina · L1 · Senior Admin"]);
    expect(screen.getByLabelText<HTMLSelectElement>("Record reach").value).toBe("own");

    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "role_executive" } });
    fireEvent.change(screen.getByLabelText("Reports to"), { target: { value: "s-bina" } });
    // Bina (L1) cannot manage an L1, so choosing L1 drops her.
    fireEvent.change(screen.getByLabelText("Level"), { target: { value: "lead" } });
    expect(screen.getByLabelText<HTMLSelectElement>("Reports to").value).toBe("");
    expect(screen.getByLabelText<HTMLSelectElement>("Record reach").value).toBe("all");

    submitForm();
    const sent = await confirm();
    expect(sent.get("roleId")).toBe("role_executive");
    expect(sent.get("dataReach")).toBe("all");
    expect(sent.get("reportsToId")).toBe("");
  });

  it("fixes an L2's new person under the L2 and sends no manager of its own", async () => {
    renderForm({ levels: ["operator"], reaches: ["team", "own"], fixedManager: { staffId: "s-meera", name: "Meera Iyer" } });
    const reportsTo = screen.getByLabelText<HTMLInputElement>("Reports to");
    expect(reportsTo.tagName).toBe("INPUT");
    expect(reportsTo.readOnly).toBe(true);
    expect(reportsTo.value).toBe("Meera Iyer (you)");

    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "role_executive" } });
    submitForm();
    const sent = await confirm();
    expect(sent.get("reportsToId")).toBeNull();
    expect(sent.get("roleId")).toBe("role_executive");
    expect(sent.get("dataReach")).toBe("own");
    // The next person added must not be handed the password just used.
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("First password").value).toMatch(/^[a-z]+-[a-z]+-\d{4}$/),
    );
    expect(screen.getByLabelText<HTMLInputElement>("First password").value).not.toBe("amber-cedar-1234");
  });

  it("previews the role by module and strikes what the level's ceiling clips", () => {
    renderForm();
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "role_ops" } });
    expect(screen.getByText("See people")).toBeInTheDocument();
    expect(screen.getByText("Change settings").tagName).toBe("S");
    expect(screen.getByText(/above L3, not given/)).toBeInTheDocument();
    expect(screen.getByText(/1 of this role's permissions is above what L3 · Executive may hold/)).toBeInTheDocument();
  });

  it("hides role and reach before roles exist, and says so", async () => {
    renderForm({ roles: null });
    expect(screen.queryByLabelText("Role")).toBeNull();
    expect(screen.queryByLabelText("Record reach")).toBeNull();
    expect(screen.getByText(/Roles are not set up on this database yet/)).toBeInTheDocument();

    submitForm();
    // The level's default role stands in: the Executive set for an L3.
    expect(screen.getByRole("dialog").textContent).toContain(`${EXECUTIVE.length} permissions`);
    const sent = await confirm();
    expect(sent.get("roleId")).toBeNull();
  });
});
