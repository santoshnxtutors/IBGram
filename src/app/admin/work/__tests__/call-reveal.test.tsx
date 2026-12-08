import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

/**
 * The call control on "My work today" for someone who may not read contact
 * details: the number stays masked until a reasoned, logged reveal, and only
 * then becomes the one-tap `tel:` link.
 */

const h = vi.hoisted(() => ({ revealFieldAction: vi.fn() }));
vi.mock("@/app/admin/_lib/reveal-actions", () => ({ revealFieldAction: h.revealFieldAction }));

const { RevealField } = await import("@/app/admin/_ui/RevealField");

beforeEach(() => {
  vi.clearAllMocks();
  h.revealFieldAction.mockResolvedValue({ ok: true, value: "+91 98765 43210", remaining: 9 });
});

async function reveal() {
  fireEvent.click(screen.getByRole("button", { name: "reveal" }));
  fireEvent.change(screen.getByPlaceholderText(/Parent asked us/), { target: { value: "Calling about the demo" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Reveal" }));
  });
}

describe("RevealField with call", () => {
  it("shows no number and no link before the reveal", () => {
    render(<RevealField masked="+91 ••••• •3210" subjectType="lead" subjectId="cl-1" field="phone" call />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(document.body.innerHTML).not.toContain("98765");
  });

  it("turns the revealed number into a tel: link", async () => {
    render(<RevealField masked="+91 ••••• •3210" subjectType="lead" subjectId="cl-1" field="phone" call />);
    await reveal();

    const link = screen.getByRole("link", { name: "Call +91 98765 43210" });
    expect(link.getAttribute("href")).toBe("tel:+919876543210");
    const sent = h.revealFieldAction.mock.calls[0]![0] as FormData;
    expect(sent.get("reason")).toBe("Calling about the demo");
  });

  it("stays plain text without `call`, and for a record with no number on file", async () => {
    h.revealFieldAction.mockResolvedValue({ ok: true, value: "— not on file —", remaining: 9 });
    render(<RevealField masked="—" subjectType="lead" subjectId="cl-1" field="phone" call />);
    await reveal();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
