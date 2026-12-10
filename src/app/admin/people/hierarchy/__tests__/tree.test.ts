import { describe, expect, it } from "vitest";

import type { StaffLevelName } from "../../../_lib/capabilities";
import { buildOrgTree, roleText, staffName, type OrgNode, type OrgPerson } from "../tree";

function person(staffId: string, level: StaffLevelName, reportsToId: string | null, status = "active"): OrgPerson {
  return { staffId, name: staffId.charAt(0).toUpperCase() + staffId.slice(1), level, reportsToId, status };
}

/** The tree as "id(child,child)" strings, so a whole shape is one assertion. */
function shape(nodes: Array<OrgNode<OrgPerson>>): string[] {
  return nodes.map(({ person: p, reports }) => (reports.length ? `${p.staffId}(${shape(reports).join(",")})` : p.staffId));
}

function count(nodes: Array<OrgNode<OrgPerson>>): number {
  return nodes.reduce((sum, node) => sum + 1 + count(node.reports), 0);
}

describe("buildOrgTree", () => {
  it("puts everyone under their manager, most senior first, then by name", () => {
    const tree = buildOrgTree([
      person("zara", "operator", "meera"),
      person("meera", "manager", "omar"),
      person("amit", "operator", "meera"),
      person("bina", "lead", "omar"),
      person("omar", "owner", null),
      person("chen", "manager", "omar"),
    ]);
    expect(shape(tree)).toEqual(["omar(bina,chen,meera(amit,zara))"]);
  });

  it("makes anyone with no manager a root, and orders the roots the same way", () => {
    expect(shape(buildOrgTree([person("yan", "operator", null), person("ola", "owner", null), person("ben", "operator", null)]))).toEqual([
      "ola",
      "ben",
      "yan",
    ]);
  });

  it("leaves offboarded people out and lifts their reports to the top", () => {
    const tree = buildOrgTree([
      person("omar", "owner", null),
      person("gone", "manager", "omar", "offboarded"),
      person("asha", "operator", "gone"),
    ]);
    expect(shape(tree)).toEqual(["omar", "asha"]);
  });

  it("treats a manager who is not in the list, or is themselves, as no manager", () => {
    expect(shape(buildOrgTree([person("asha", "operator", "nobody"), person("self", "manager", "self")]))).toEqual([
      "self",
      "asha",
    ]);
  });

  it("survives a loop in the data, breaking it at its most senior person, and drops nobody", () => {
    // meera -> asha -> meera, with dev hanging below the loop.
    const people = [
      person("asha", "operator", "meera"),
      person("meera", "manager", "asha"),
      person("dev", "operator", "asha"),
      person("omar", "owner", null),
    ];
    const tree = buildOrgTree(people);
    expect(shape(tree)).toEqual(["omar", "meera(asha(dev))"]);
    expect(count(tree)).toBe(people.length);
  });

  it("survives a three-way loop with nobody outside it", () => {
    const people = [person("a", "operator", "c"), person("b", "lead", "a"), person("c", "manager", "b")];
    const tree = buildOrgTree(people);
    expect(shape(tree)).toEqual(["b(c(a))"]);
    expect(count(tree)).toBe(3);
  });

  it("keeps paused people on the chart", () => {
    expect(shape(buildOrgTree([person("omar", "owner", null), person("asha", "operator", "omar", "paused")]))).toEqual([
      "omar(asha)",
    ]);
  });
});

describe("staffName and roleText", () => {
  it("names a person, falling back to their username", () => {
    expect(staffName({ firstName: "Asha", lastName: "Rao", username: "asha" })).toBe("Asha Rao");
    expect(staffName({ firstName: null, lastName: null, username: "asha" })).toBe("asha");
  });

  it("says what the role column should, in every case", () => {
    expect(roleText({ level: "manager", roleName: "Admissions Executive" })).toBe("Admissions Executive");
    // No role is the standard copied into the code, not the editable role row, so it names no role.
    expect(roleText({ level: "manager", roleName: null })).toBe("Built-in standard for L2");
    expect(roleText({ level: "owner", roleName: null })).toBe("All access");
    expect(roleText({ level: "operator", roleName: null })).toBe("Built-in standard for L3");
  });
});
