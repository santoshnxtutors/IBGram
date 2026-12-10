import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The shared password form, after its move off the shadcn kit onto the tutor
 * primitives. Both /tutor/settings and /student/account render it with
 * `showDelete={false}`; surface-rules holds the kit and dark: rules, this
 * holds that the form still renders its labelled fields.
 */

vi.mock("@/lib/tutor/profile", () => ({ changePassword: vi.fn(), setPassword: vi.fn() }));
const auth = vi.hoisted(() => ({ passwordSet: true }));
vi.mock("@/lib/auth/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: { email: "a@example.com", accountType: "student", passwordSet: auth.passwordSet }, refresh: vi.fn() }),
}));

const { AccountSettings } = await import("../AccountSettings");

describe("AccountSettings", () => {
  it("renders the change-password form with real labels and no delete flow", () => {
    const html = renderToStaticMarkup(<AccountSettings showDelete={false} />);

    for (const id of ["current", "next", "confirm"]) expect(html).toContain(`for="${id}"`);
    expect(html).toContain("Update password");
    expect(html).not.toContain("Delete account");
    expect(html).toContain("var(--ac-");
  });

  it("asks a Google sign-up to set a password without the current one", () => {
    auth.passwordSet = false;
    const html = renderToStaticMarkup(<AccountSettings showDelete={false} />);

    expect(html).toContain("Set a password");
    expect(html).not.toContain('for="current"');
  });
});
