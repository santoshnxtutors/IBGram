import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: {} }));

const { renderTemplate } = await import("../templates");

/**
 * An admin's template row fills event variables into its HTML. Those variables
 * carry text people typed (a broadcast body, a chat preview, a name), so they
 * must arrive as text — the same rule the built-in emails follow — except for
 * `*Html` variables, which this server built and escaped itself.
 */
describe("a stored template row", () => {
  const row = {
    subject: "News from {{name}}",
    bodyHtml: "<p>{{body}}</p>{{summaryHtml}}",
    bodyText: "",
  };
  const variables = {
    name: "Asha <b>",
    body: '<a href="https://evil.example/">Join the class</a>',
    summaryHtml: "<strong>3 classes</strong>",
  };

  it("escapes typed text in the HTML", async () => {
    const rendered = await renderTemplate("automation.generic", variables, row);
    expect(rendered?.source).toBe("row");
    expect(rendered?.html).not.toContain('<a href="https://evil.example/');
    expect(rendered?.html).toContain("&lt;a href=&quot;https://evil.example/&quot;&gt;Join the class&lt;/a&gt;");
    // The heading the brand shell draws from the subject is HTML too.
    expect(rendered?.html).toContain("News from Asha &lt;b&gt;");
  });

  it("lets server-built *Html variables through as markup", async () => {
    const rendered = await renderTemplate("automation.generic", variables, row);
    expect(rendered?.html).toContain("<strong>3 classes</strong>");
  });

  it("keeps the subject and the plain-text part raw, never showing entities", async () => {
    const rendered = await renderTemplate("automation.generic", variables, row);
    expect(rendered?.subject).toBe("News from Asha <b>");
    expect(rendered?.text).not.toContain("&lt;");
    expect(rendered?.text).toContain("Join the class");
  });
});
