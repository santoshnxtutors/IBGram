import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RuleBuilder } from "../RulesClient";

/**
 * A condition row has to fit a phone.
 *
 * Field, test, value and × were four fixed-minimum tracks of one grid — 470px
 * with the gaps — inside a box 276px wide at a 360px viewport, so /admin/rules/
 * scrolled 152px sideways. jsdom does no layout, so this pins the structure
 * that fixes it rather than pixels (e2e/admin-render.spec.ts measures those):
 * the inputs share their own auto-fit grid whose minimum is clamped to the box,
 * and the × sits beside that grid instead of in a fixed track of its own.
 */

// The server actions pull Prisma in; rendering never calls them.
vi.mock("@/app/admin/_lib/rule-actions", () => ({
  createRuleAction: vi.fn(),
  deleteRuleAction: vi.fn(),
  seedStarterRulesAction: vi.fn(),
  setKillSwitchAction: vi.fn(),
  setRuleDryRunAction: vi.fn(),
  setRuleEnabledAction: vi.fn(),
  testRuleAction: vi.fn(),
  updateRuleAction: vi.fn(),
}));

describe("the rule builder's condition row", () => {
  it("groups field, test and value in a grid that can narrow to a phone, with the × beside it", () => {
    render(<RuleBuilder rules={[]} staff={[]} showMoney={false} />);

    const remove = screen.getByRole("button", { name: "Remove this test" });
    const row = remove.parentElement!;
    const inputs = within(row).getByLabelText("Field").parentElement!;

    // The inputs are their own group, not three tracks of the row's grid.
    expect(inputs).not.toBe(row);
    expect(inputs.parentElement).toBe(row);
    expect(within(inputs).getByLabelText("Test")).toBeInTheDocument();
    expect(within(inputs).getByLabelText("Value")).toBeInTheDocument();
    expect(within(inputs).queryByRole("button", { name: "Remove this test" })).toBeNull();

    // Columns wrap to fit, and one column may be as narrow as the box itself.
    expect(inputs.style.gridTemplateColumns).toMatch(
      /^repeat\(auto-(fit|fill), minmax\(min\(100%, [^)]+\), 1fr\)\)$/,
    );
    // The row itself declares no fixed tracks that could out-measure a phone.
    expect(row.style.display).toBe("flex");
    expect(row.style.gridTemplateColumns).toBe("");
  });
});

describe("the rule builder's field suggestions", () => {
  // A lead's `value` is money: suggesting it to someone without money.view
  // offers them a condition the server will refuse.
  const suggested = (container: HTMLElement) =>
    [...container.querySelectorAll("datalist#fields-Lead option")].map((option) => option.getAttribute("value"));

  it("leaves money fields out without money.view", () => {
    const { container } = render(<RuleBuilder rules={[]} staff={[]} showMoney={false} />);
    expect(suggested(container)).toContain("stage");
    expect(suggested(container)).not.toContain("value");
  });

  it("offers them with money.view", () => {
    const { container } = render(<RuleBuilder rules={[]} staff={[]} showMoney />);
    expect(suggested(container)).toContain("value");
  });
});

describe("the rule builder's people pickers", () => {
  it("searches staff, and keeps the blank choice pickable where it means something", () => {
    render(
      <RuleBuilder
        rules={[]}
        staff={[
          { id: "s-asha", label: "Asha Rao" },
          { id: "s-ravi", label: "Ravi Kumar" },
        ]}
        showMoney={false}
      />,
    );
    fireEvent.change(screen.getByLabelText("Action 1"), { target: { value: "create-job" } });

    const trigger = screen.getByRole("button", { name: "Assign to" });
    expect(trigger).toHaveTextContent("Nobody yet");

    fireEvent.click(trigger);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "rav" } });
    fireEvent.click(screen.getByRole("option", { name: "Ravi Kumar" }));
    expect(trigger).toHaveTextContent("Ravi Kumar");

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("option", { name: "Nobody yet" }));
    expect(trigger).toHaveTextContent("Nobody yet");
  });
});
