import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * A reset link is a live credential for an hour. The page must take the token
 * off the address bar the moment it has read it, so it is not in the history
 * entry, a later Referer, or the URL analytics reports; and it must still be the
 * token the form sends.
 */

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

const { ResetPasswordForm, tokenFromLocation } = await import("../ResetPasswordForm");

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(Response.json({ success: true, data: { reset: true } }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function submit(password: string) {
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Update password" }));
  await screen.findByText("Password updated");
  return JSON.parse(String(fetchMock.mock.calls[0][1].body)) as { token: string; newPassword: string };
}

describe("ResetPasswordForm", () => {
  it("reads the token from the fragment, wipes it from the URL, and still sends it", async () => {
    window.history.replaceState(null, "", "/reset-password/#token=Tok_en-123");

    render(<ResetPasswordForm />);

    await screen.findByText("Choose a new password");
    await waitFor(() => expect(window.location.href).toBe(`${window.location.origin}/reset-password/`));
    expect(await submit("N3w-Passw0rd!")).toEqual({ token: "Tok_en-123", newPassword: "N3w-Passw0rd!" });
  });

  it("still accepts a link mailed with the token in the query, and wipes that too", async () => {
    window.history.replaceState(null, "", "/reset-password/?token=old-style");

    render(<ResetPasswordForm />);

    await screen.findByText("Choose a new password");
    await waitFor(() => expect(window.location.search).toBe(""));
    expect((await submit("N3w-Passw0rd!")).token).toBe("old-style");
  });

  it("says the link is not valid when it has no token", async () => {
    window.history.replaceState(null, "", "/reset-password/");

    render(<ResetPasswordForm />);

    expect(await screen.findByText("Link not valid")).toBeInTheDocument();
  });
});

describe("tokenFromLocation", () => {
  it("prefers the fragment, falls back to the query, and is empty on the server", () => {
    expect(tokenFromLocation({ hash: "#token=a%2Bb", search: "?token=old" })).toBe("a+b");
    expect(tokenFromLocation({ hash: "", search: "?token=old" })).toBe("old");
    expect(tokenFromLocation({ hash: "#other=1", search: "" })).toBe("");
    expect(tokenFromLocation(undefined)).toBe("");
  });
});
