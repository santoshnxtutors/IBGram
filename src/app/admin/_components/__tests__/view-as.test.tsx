import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Capability } from "../../_lib/capabilities";
import { ViewAs } from "../ViewAs";

/** Who is offered View-as on a record page. The start route re-checks all of it. */

const viewer = (level: string, ...caps: Capability[]) => ({ level, capabilities: new Set<Capability>(caps) }) as never;
const render = (ctx: Parameters<typeof ViewAs>[0]["ctx"]) =>
  renderToString(<ViewAs ctx={ctx} userId="u-1" label="Asha Rao" returnTo="/admin/students/sp-1/" />).replace(/<!-- -->/g, "");

describe("ViewAs", () => {
  it("offers nothing without a staff context, below lead, or without the capability", () => {
    expect(render(null)).toBe("");
    expect(render(viewer("manager", "impersonate"))).toBe("");
    expect(render(viewer("lead"))).toBe("");
    // The student and tutor screens show fees, so the server refuses without money.view.
    expect(render(viewer("lead", "impersonate"))).toBe("");
  });

  it("offers View-as to an owner or lead holding impersonate, and Act-as only with the second grant", () => {
    const readOnly = render(viewer("lead", "impersonate", "money.view"));
    expect(readOnly).toContain("View as Asha");
    expect(readOnly).not.toContain("Act as");

    expect(render(viewer("owner", "impersonate", "impersonate.write", "money.view"))).toContain("Act as…");
  });
});
