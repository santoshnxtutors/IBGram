import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

/**
 * A failed Google sign-in lands on `/login?error=oauth_failed&reason=<step>`.
 * The message comes from the URL during render (it used to be set from an
 * effect, a second render the React rules now reject), and clears like any
 * other error once the person does something else.
 */

const search = vi.hoisted(() => ({ value: "" }));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(search.value) }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

const { AuthFlow, oauthFailureMessage } = await import("../AuthFlow");

afterEach(cleanup);

describe("AuthFlow after a failed Google sign-in", () => {
  it("says which step failed, and clears it when the person switches to sign-up", async () => {
    search.value = "error=oauth_failed&reason=server";
    render(<AuthFlow initialAuthType="login" />);

    expect(screen.getByText(/could not finish on our side/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign up" }));
    // Pick a role to come back to the form; the old error must not come with it.
    fireEvent.click(await screen.findByRole("button", { name: /I'm a Student/ }));
    await screen.findByRole("heading", { name: "Create Account" });
    expect(screen.queryByText(/could not finish on our side/)).not.toBeInTheDocument();
  });

  it("shows nothing on an ordinary visit", () => {
    search.value = "returnTo=%2Fstudent%2F";
    render(<AuthFlow initialAuthType="login" />);

    expect(screen.queryByText(/Google sign-in/)).not.toBeInTheDocument();
  });
});

describe("oauthFailureMessage", () => {
  it("falls back to the generic wording for a reason it does not know", () => {
    expect(oauthFailureMessage(new URLSearchParams("error=oauth_failed&reason=state"))).toMatch(/expired/);
    expect(oauthFailureMessage(new URLSearchParams("error=oauth_failed&reason=new_step"))).toBe(
      "Google sign-in did not complete. Please try again.",
    );
    expect(oauthFailureMessage(new URLSearchParams("error=other"))).toBe("");
  });
});
