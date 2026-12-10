/**
 * The old shell had no active state at all — you could not tell which page you
 * were on. These lock the replacement's edge cases, especially the prefix trap
 * (/admin/tutor-signups must not light up /admin/tutors).
 */
import { describe, expect, it } from "vitest";

import {
  NAV_GROUPS,
  NAV_ITEMS,
  activeGroupId,
  breadcrumbsFor,
  isNavItemActive,
  normalisePath,
  visibleNavGroups,
} from "../nav";

describe("normalisePath", () => {
  it("drops a trailing slash but keeps the root", () => {
    expect(normalisePath("/admin/tutors/")).toBe("/admin/tutors");
    expect(normalisePath("/admin/tutors")).toBe("/admin/tutors");
    expect(normalisePath("/")).toBe("/");
  });

  it("drops query and hash", () => {
    expect(normalisePath("/admin/tutors?status=pending")).toBe("/admin/tutors");
    expect(normalisePath("/admin/tutors#top")).toBe("/admin/tutors");
  });
});

describe("isNavItemActive", () => {
  const tutors = { label: "Tutors", href: "/admin/tutors" };
  const signups = { label: "Tutor signups", href: "/admin/tutor-signups" };

  it("matches the exact route", () => {
    expect(isNavItemActive(tutors, "/admin/tutors")).toBe(true);
  });

  it("matches a child route", () => {
    expect(isNavItemActive(tutors, "/admin/tutors/abc123/edit")).toBe(true);
    expect(isNavItemActive(tutors, "/admin/tutors/new")).toBe(true);
  });

  it("tolerates a trailing slash", () => {
    expect(isNavItemActive(tutors, "/admin/tutors/")).toBe(true);
  });

  // The bug a naive startsWith() would ship.
  it("does not match a sibling that merely shares a prefix", () => {
    expect(isNavItemActive(tutors, "/admin/tutor-signups")).toBe(false);
    expect(isNavItemActive(tutors, "/admin/tutor-visibility")).toBe(false);
    expect(isNavItemActive(tutors, "/admin/tutor-applications")).toBe(false);
    expect(isNavItemActive(signups, "/admin/tutors")).toBe(false);
  });

  it("honours extra match prefixes", () => {
    const generator = { label: "AI generator", href: "/admin/generator", match: ["/admin/seo-generator"] };
    expect(isNavItemActive(generator, "/admin/seo-generator")).toBe(true);
    expect(isNavItemActive(generator, "/admin/generator")).toBe(true);
  });

  it("only lights Home on /admin itself, never on every admin page", () => {
    const home = { label: "Home", href: "/admin/dashboard", match: ["/admin"] };
    expect(isNavItemActive(home, "/admin")).toBe(true);
    expect(isNavItemActive(home, "/admin/dashboard")).toBe(true);
    expect(isNavItemActive(home, "/admin/tutors")).toBe(false);
    expect(isNavItemActive(home, "/admin/payments")).toBe(false);
  });
});

describe("navigation model", () => {
  it("has no duplicate destinations", () => {
    const hrefs = NAV_ITEMS.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("has no duplicate group ids", () => {
    const ids = NAV_GROUPS.map((group) => group.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("points every item at an /admin route", () => {
    for (const item of NAV_ITEMS) {
      expect(item.href.startsWith("/admin"), `${item.label} → ${item.href}`).toBe(true);
    }
  });

  it("resolves exactly one group for a known route", () => {
    expect(activeGroupId("/admin/tutors")).toBe("people");
    expect(activeGroupId("/admin/payments")).toBe("money");
    expect(activeGroupId("/admin/pages/abc/edit")).toBe("content");
    expect(activeGroupId("/admin/nowhere")).toBeNull();
  });

  it("never lets two items claim the same path", () => {
    for (const item of NAV_ITEMS) {
      const claimants = NAV_ITEMS.filter((other) => isNavItemActive(other, item.href));
      expect(claimants.map((c) => c.label), `${item.href} is claimed by more than one item`).toEqual([item.label]);
    }
  });

  it("lets a rail item nested inside another own its own page", () => {
    const claimants = (path: string) => NAV_ITEMS.filter((item) => isNavItemActive(item, path)).map((item) => item.label);
    expect(claimants("/admin/people/hierarchy")).toEqual(["Org chart"]);
    expect(claimants("/admin/people/hierarchy/")).toEqual(["Org chart"]);
    // A person's own page, and adding one, still belong to People & access.
    expect(claimants("/admin/people/clx9h2k1a0000abcd")).toEqual(["People & access"]);
    expect(claimants("/admin/people/add")).toEqual(["People & access"]);
    expect(breadcrumbsFor("/admin/people/hierarchy")).toEqual([{ label: "People" }, { label: "Org chart" }]);
  });

  it("finds the org chart and the roles page by the words people use for levels", () => {
    const find = (href: string) => NAV_ITEMS.find((item) => item.href === href)!;
    expect(find("/admin/people/hierarchy").label).toBe("Org chart");
    expect(find("/admin/system/roles").label).toBe("Roles & levels");
    for (const word of ["hierarchy", "org chart", "levels", "l0", "l1", "l2", "l3", "super admin", "role"]) {
      expect(find("/admin/people/hierarchy").keywords!.toLowerCase()).toContain(word);
      expect(find("/admin/system/roles").keywords!.toLowerCase()).toContain(word);
    }
  });
});

describe("breadcrumbsFor", () => {
  it("names the home page", () => {
    expect(breadcrumbsFor("/admin/dashboard")).toEqual([{ label: "Home" }]);
    expect(breadcrumbsFor("/admin")).toEqual([{ label: "Home" }]);
  });

  it("derives group and destination from the route", () => {
    expect(breadcrumbsFor("/admin/tutors")).toEqual([
      { label: "People" },
      { label: "Tutors" },
    ]);
  });

  it("adds action segments and drops ids", () => {
    expect(breadcrumbsFor("/admin/pages/clx9h2k1a0000abcd/edit")).toEqual([
      { label: "Content" },
      { label: "Pages", href: "/admin/pages" },
      { label: "Edit" },
    ]);
    expect(breadcrumbsFor("/admin/payments/12345")).toEqual([
      { label: "Money" },
      { label: "Payments" },
    ]);
  });

  it("title-cases hyphenated segments", () => {
    expect(breadcrumbsFor("/admin/pages/abc123def456/internal-links")).toEqual([
      { label: "Content" },
      { label: "Pages", href: "/admin/pages" },
      { label: "Internal links" },
    ]);
  });

  it("never leaves the final crumb as a link", () => {
    for (const route of ["/admin/tutors", "/admin/pages/abc123def456/seo", "/admin/settings"]) {
      const crumbs = breadcrumbsFor(route);
      expect(crumbs[crumbs.length - 1]!.href).toBeUndefined();
    }
  });

  it("degrades gracefully on an unknown route", () => {
    expect(breadcrumbsFor("/admin/not-a-real-page")).toEqual([{ label: "Admin" }]);
  });
});

describe("visibleNavGroups", () => {
  it("drops items a viewer cannot open and the groups they empty", () => {
    const groups = visibleNavGroups(new Set(["people.view", "leads.view", "convos.view"]));
    expect(groups.map((g) => g.id)).not.toContain("money");
    for (const item of groups.flatMap((g) => g.items)) {
      expect(!item.capability || ["people.view", "leads.view", "convos.view"].includes(item.capability)).toBe(true);
    }
    // Ungated destinations (Home) stay.
    expect(groups.flatMap((g) => g.items).some((i) => i.href === "/admin/dashboard")).toBe(true);
  });

  it("shows every item to someone holding every capability", () => {
    const all = new Set(NAV_ITEMS.flatMap((i) => (i.capability ? [i.capability] : [])));
    expect(visibleNavGroups(all)).toHaveLength(NAV_GROUPS.length);
  });
});
