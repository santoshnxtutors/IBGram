import { describe, expect, it } from "vitest";

import { SURFACES, SURFACE_KEYS, getSurface, heldSortKeys } from "../surfaces";
import { parseFilters, toPrismaWhere, filtersTouchPii } from "../../_ui/ledger-filters";
import { parseMultiSort } from "../../_ui/ledger-state";

/**
 * The surface allow-list is the boundary between a URL and the database.
 *
 * Everything the ledger does with user input — filtering, sorting, exporting —
 * is constrained by these definitions, so the properties worth asserting are
 * the negative ones: that a key nobody published cannot reach `where`, that an
 * unsortable column cannot reach `orderBy`, and that the lookup itself cannot
 * be walked into `Object.prototype`.
 */

describe("getSurface", () => {
  it("returns a definition for every published surface", () => {
    expect(SURFACE_KEYS.length).toBeGreaterThan(0);
    for (const key of SURFACE_KEYS) {
      expect(getSurface(key)?.key).toBe(key);
    }
  });

  it("returns null for an unknown surface", () => {
    expect(getSurface("payments-secret")).toBeNull();
    expect(getSurface("")).toBeNull();
    expect(getSurface(undefined)).toBeNull();
    expect(getSurface(null)).toBeNull();
  });

  it("cannot be walked into the prototype", () => {
    // A plain SURFACES[key] read returns Object.prototype for "__proto__",
    // which is truthy — so `if (surface)` would carry on with the prototype
    // object as though it were a surface definition.
    for (const hostile of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(getSurface(hostile)).toBeNull();
    }
  });
});

describe("every surface definition is internally consistent", () => {
  it("declares unique filter keys", () => {
    for (const surface of Object.values(SURFACES)) {
      const keys = surface.filterFields.map((field) => field.key);
      expect(new Set(keys).size, `${surface.key} has duplicate filter keys`).toBe(keys.length);
    }
  });

  it("only lists sortable keys that are real columns, never a relation path", () => {
    for (const surface of Object.values(SURFACES)) {
      for (const key of surface.sortableKeys) {
        expect(key, `${surface.key}.${key} must not be a dotted path`).not.toContain(".");
      }
    }
  });

  it("only offers grouping by a column it can also sort by", () => {
    // Grouping is implemented by forcing the key to the front of orderBy, so a
    // groupable-but-not-sortable column would be refused by parseGroup and the
    // menu entry would silently do nothing when clicked.
    for (const surface of Object.values(SURFACES)) {
      for (const key of surface.groupableKeys) {
        expect(surface.sortableKeys, `${surface.key}.${key} must be sortable`).toContain(key);
      }
    }
  });

  it("never offers grouping by a free-text or timestamp column", () => {
    // One band per row is a worse table, not a summarised one.
    for (const surface of Object.values(SURFACES)) {
      for (const key of surface.groupableKeys) {
        expect(key, `${surface.key}.${key}`).not.toMatch(/name|email|phone|At$/i);
      }
    }
  });

  it("marks contact columns as PII so exports gate on them", () => {
    for (const surface of Object.values(SURFACES)) {
      for (const field of surface.filterFields) {
        if (/email|phone/i.test(field.key)) {
          expect(field.pii, `${surface.key}.${field.key} should be marked pii`).toBe(true);
        }
      }
      for (const column of surface.exportColumns) {
        if (/email|phone/i.test(column.key)) {
          expect(column.pii, `${surface.key} export ${column.key} should be marked pii`).toBe(true);
        }
      }
    }
  });
});

describe("filters compiled through a real surface", () => {
  const leads = getSurface("leads")!;

  it("compiles a published field", () => {
    const where = toPrismaWhere(parseFilters("status:is:new"), leads.filterFields);
    expect(where).toEqual({ AND: [{ status: "new" }] });
  });

  it("refuses a column the surface never published", () => {
    // The whole point: `ipAddress` and `adminNotes` are real columns on
    // ContactLead but are not in filterFields, so a crafted URL must not reach
    // them. Asserted as "produces no clause at all", not merely "is ignored".
    const where = toPrismaWhere(
      parseFilters("ipAddress:contains:10.~adminNotes:contains:secret"),
      leads.filterFields,
    );
    expect(where).toEqual({});
    expect(JSON.stringify(where)).not.toContain("ipAddress");
    expect(JSON.stringify(where)).not.toContain("adminNotes");
  });

  it("keeps the valid half of a part-hostile filter string", () => {
    const where = toPrismaWhere(
      parseFilters("ipAddress:contains:10.~status:is:closed"),
      leads.filterFields,
    );
    expect(where).toEqual({ AND: [{ status: "closed" }] });
  });

  it("refuses an enum value that is not a declared option", () => {
    const where = toPrismaWhere(parseFilters("status:is:deleted"), leads.filterFields);
    expect(where).toEqual({});
  });

  it("nests a relation path, so people.email filters through the user row", () => {
    const people = getSurface("people")!;
    const where = toPrismaWhere(parseFilters("email:contains:asha"), people.filterFields);
    expect(where).toEqual({
      AND: [{ user: { email: { contains: "asha", mode: "insensitive" } } }],
    });
  });

  it("flags a PII filter for the export gate", () => {
    expect(filtersTouchPii(parseFilters("status:is:new"), leads.filterFields)).toBe(false);
    expect(filtersTouchPii(parseFilters("phone:contains:98765"), leads.filterFields)).toBe(true);
  });
});

describe("relation-path filters on the tutors surface", () => {
  // These restore the subject/city/area search the tutors page had before it
  // moved onto the ledger. The risk with a dotted path is that it compiles to
  // a shape Prisma rejects at runtime but TypeScript never sees, so the shape
  // is asserted exactly.
  const tutors = getSurface("tutors")!;

  it("nests a to-many subject filter under `some`", () => {
    const where = toPrismaWhere(parseFilters("subject:contains:Physics"), tutors.filterFields);
    expect(where).toEqual({
      AND: [{ subjects: { some: { subjectName: { contains: "Physics", mode: "insensitive" } } } }],
    });
  });

  it("nests city, area and nearby school under the locations relation", () => {
    expect(toPrismaWhere(parseFilters("city:is:Gurugram"), tutors.filterFields)).toEqual({
      AND: [{ locations: { some: { cityName: "Gurugram" } } }],
    });
    expect(toPrismaWhere(parseFilters("school:contains:DPS"), tutors.filterFields)).toEqual({
      AND: [{ locations: { some: { nearbySchoolName: { contains: "DPS", mode: "insensitive" } } } }],
    });
  });

  it("restricts curriculum to the enum's real values", () => {
    expect(toPrismaWhere(parseFilters("curriculum:is:IB"), tutors.filterFields)).toEqual({
      AND: [{ curriculums: { some: { curriculum: "IB" } } }],
    });
    // "A-Level" is not a Curriculum, so it must not reach the query.
    expect(toPrismaWhere(parseFilters("curriculum:is:A-Level"), tutors.filterFields)).toEqual({});
  });

  it("combines a relation filter with a scalar one", () => {
    const where = toPrismaWhere(
      parseFilters("subject:contains:Maths~status:is:active"),
      tutors.filterFields,
    );
    expect(where).toEqual({
      AND: [
        { subjects: { some: { subjectName: { contains: "Maths", mode: "insensitive" } } } },
        { status: "active" },
      ],
    });
  });

  it("never offers sorting by a to-many relation", () => {
    // Prisma cannot order by a to-many, so a sort arrow on one would move and
    // change nothing.
    for (const key of ["subject", "city", "area", "school", "curriculum"]) {
      expect(tutors.sortableKeys).not.toContain(key);
      expect(tutors.groupableKeys).not.toContain(key);
    }
  });
});

describe("sort compiled through a real surface", () => {
  it("accepts a published sort key", () => {
    const leads = getSurface("leads")!;
    expect(parseMultiSort({ sort: "-createdAt" }, leads.sortableKeys)).toEqual([
      { key: "createdAt", direction: "desc" },
    ]);
  });

  it("refuses a column that exists but is not sortable", () => {
    const leads = getSurface("leads")!;
    // `message` and `ipAddress` are columns on ContactLead; neither is offered.
    expect(parseMultiSort({ sort: "message" }, leads.sortableKeys)).toEqual([]);
    expect(parseMultiSort({ sort: "ipAddress" }, leads.sortableKeys)).toEqual([]);
  });
});

describe("money fields sit behind finance capabilities", () => {
  const capabilityOf = (surface: string, key: string) =>
    SURFACES[surface]!.filterFields.find((field) => field.key === key)?.capability;

  it("marks the tutor rate money.rates, and a lead's value and a payment's amount money.view", () => {
    expect(capabilityOf("tutors", "hourlyRate")).toBe("money.rates");
    expect(capabilityOf("demand", "value")).toBe("money.view");
    expect(capabilityOf("payments", "amount")).toBe("money.view");
  });

  it("drops a sort on a money column the viewer does not hold, and keeps it for one who does", () => {
    const demand = SURFACES.demand!;
    expect(heldSortKeys(demand, new Set(["leads.view"]))).not.toContain("value");
    expect(heldSortKeys(demand, new Set(["leads.view", "money.view"]))).toContain("value");
    expect(heldSortKeys(demand, new Set())).toContain("createdAt");
  });
});
