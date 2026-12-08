import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The rail (gap 20): groups fold and stay folded, a folded group still shows
 * the page you are on, the desktop rail folds to a 56px icon strip whose icons
 * open their items, and action counts show on items and groups.
 */

const nav = vi.hoisted(() => ({ pathname: "/admin/leads" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { AdminRail, groupWaiting } from "../AdminNav";

const HELD = ["people.view", "leads.view", "leads.manage", "convos.view"];

function groupButton(name: RegExp) {
  return screen.getByRole("button", { name });
}

beforeEach(() => {
  nav.pathname = "/admin/leads";
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-ac-rail");
});

describe("AdminRail groups", () => {
  it("folds a group, remembers it, and still shows the page you are on", () => {
    const first = render(<AdminRail held={HELD} />);
    const demand = groupButton(/^demand/i);
    expect(demand).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Demand desk" })).toBeInTheDocument();

    fireEvent.click(demand);

    expect(demand).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Demand desk" })).not.toBeInTheDocument();
    // The current page survives the fold.
    expect(screen.getByRole("link", { name: "Leads & messages" })).toHaveAttribute("aria-current", "page");

    // A new page load reads the fold back.
    first.unmount();
    render(<AdminRail held={HELD} />);
    expect(groupButton(/^demand/i)).toHaveAttribute("aria-expanded", "false");
  });

  it("shows waiting counts on the item and summed on its group", () => {
    render(
      <AdminRail
        held={HELD}
        counts={{ "/admin/inbox": { count: 3, label: "unread" }, "/admin/work": { count: 2, label: "open" } }}
      />,
    );
    expect(screen.getByRole("link", { name: "Inbox 3 unread" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "My work today 2 open" })).toBeInTheDocument();
    expect(groupButton(/^today 5 waiting$/i)).toBeInTheDocument();
  });

  it("never offers the icon strip in the mobile sheet", () => {
    window.localStorage.setItem("ibgram.admin.rail", JSON.stringify({ compact: true, collapsed: [] }));
    render(<AdminRail held={HELD} />);
    expect(screen.queryByRole("button", { name: /collapse rail|expand the rail/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Demand desk" })).toBeInTheDocument();
  });
});

describe("AdminRail icon strip", () => {
  it("collapses to icons and opens a group's items beside the strip", () => {
    render(<AdminRail held={HELD} collapsible counts={{ "/admin/leads": { count: 4, label: "new" } }} />);
    fireEvent.click(screen.getByRole("button", { name: "Collapse rail" }));

    expect(document.documentElement.getAttribute("data-ac-rail")).toBe("compact");
    expect(screen.queryByRole("link", { name: /Demand desk/ })).not.toBeInTheDocument();

    const demand = screen.getByRole("button", { name: "Demand, 4 waiting, current section" });
    expect(demand).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(demand);

    expect(demand).toHaveAttribute("aria-expanded", "true");
    const flyout = screen.getByRole("region", { name: "Demand" });
    expect(within(flyout).getByRole("link", { name: "Leads & messages 4 new" })).toHaveAttribute("aria-current", "page");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Demand" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expand the rail" }));
    expect(document.documentElement.getAttribute("data-ac-rail")).toBe("full");
    expect(screen.getByRole("link", { name: "Demand desk" })).toBeInTheDocument();
  });
});

describe("groupWaiting", () => {
  it("sums what is waiting across a group's items", () => {
    expect(
      groupWaiting([{ href: "/a" }, { href: "/b" }, { href: "/c" }], {
        "/a": { count: 2, label: "new" },
        "/c": { count: 5, label: "open" },
      }),
    ).toBe(7);
  });
});
