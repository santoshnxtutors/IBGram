import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The page a guardian's emailed link opens, rendered.
 *
 * The email says the student "asked for" a free demo: on the request path no
 * demo is booked yet, and the tutor may still decline. The page must not tell
 * the guardian otherwise one click later.
 */
const guardianLinkFor = vi.hoisted(() => vi.fn());

vi.mock("@/lib/student/guardian-consent", () => ({ guardianLinkFor }));
vi.mock("../actions", () => ({ confirmGuardianConsentAction: async () => undefined }));

const Page = (await import("../page")).default;

describe("the guardian consent page", () => {
  it("says the student asked for a free demo, not that one was booked", async () => {
    guardianLinkFor.mockResolvedValue("pending");

    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ token: "tok-1" }) }));

    expect(html).toContain("A student under 18 asked for a free demo class and named you as their parent or guardian.");
    expect(html).not.toMatch(/booked/i);
    expect(guardianLinkFor).toHaveBeenCalledWith("tok-1", expect.any(Date));
  });
});
