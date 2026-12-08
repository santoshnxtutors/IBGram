import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The sign-in link's token: from the fragment, or the query of an older email. */

vi.mock("../set-password/actions", () => ({ setStaffPasswordAction: vi.fn() }));

const { SetPasswordForm } = await import("../set-password/SetPasswordForm");

const PATH = "/admin/people/set-password/";
const field = () => document.querySelector<HTMLInputElement>('input[name="token"]');

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("SetPasswordForm", () => {
  it.each(["#token=Tok_en-123", "?token=Tok_en-123"])("takes the token from %s and clears the address bar", (suffix) => {
    window.history.replaceState(null, "", PATH + suffix);
    render(<SetPasswordForm />);
    expect(field()?.value).toBe("Tok_en-123");
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(PATH);
  });

  it("says the link is incomplete when it carries no token", () => {
    window.history.replaceState(null, "", PATH);
    render(<SetPasswordForm />);
    expect(screen.getByRole("alert").textContent).toContain("This link is incomplete");
    expect(field()).toBeNull();
  });
});
