import { readFileSync } from "node:fs";
import path from "node:path";

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The server actions pull Prisma in; rendering never calls them.
vi.mock("../actions", () => ({
  createCommissionRuleAction: vi.fn(),
  previewCommissionAction: vi.fn(),
  toggleCommissionRuleAction: vi.fn(),
}));

const { CommissionForms } = await import("../CommissionForms");

/**
 * Commission is finance. The page was gated on automation.manage while every
 * write needed money.approve, so an automation manager read every rate and was
 * offered forms that could only fail. Now: reading is money.view, and the write
 * forms are drawn only for someone holding money.approve.
 */

const props = {
  scopes: [{ value: "global", label: "Everyone", detail: "" }],
  appliesTo: [{ value: "tuition", label: "Tuition" }],
  rules: [{ id: "rule-1", label: "100 — Everyone @ 20.00%", enabled: true }],
};

describe("/admin/system/commission", () => {
  it("is a money.view page", () => {
    const source = readFileSync(path.join(process.cwd(), "src/app/admin/system/commission/page.tsx"), "utf8");
    expect(source).toContain('requireCapability("money.view")');
    expect(source).not.toContain('requireCapability("automation.manage")');
  });

  it("draws only the preview for someone who cannot approve money", () => {
    render(<CommissionForms mayEdit={false} {...props} />);
    expect(screen.getByRole("heading", { name: "What rate would this earn?" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Add a rule" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Turn a rule off" })).toBeNull();
  });

  it("draws the write forms with money.approve", () => {
    render(<CommissionForms mayEdit {...props} />);
    expect(screen.getAllByRole("heading", { name: "Add a rule" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("heading", { name: "Turn a rule off" }).length).toBeGreaterThan(0);
  });
});
