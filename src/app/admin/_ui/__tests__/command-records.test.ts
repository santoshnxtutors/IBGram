import { describe, expect, it } from "vitest";

import {
  COMMAND_ACTIONS,
  MAX_GROUP_RESULTS,
  MAX_QUERY_LENGTH,
  RECORD_CAPABILITY,
  allowedActions,
  allowedRecordKinds,
  looksLikeEmail,
  looksLikePhone,
  normalisePhone,
  normaliseQuery,
  rankByLabel,
  scoreRecordMatch,
} from "../command-search";

/**
 * The palette's promise is "paste what you have and find the person". That only
 * holds if every spelling of one phone number collapses to the same thing, and
 * if an exact identifier outranks the dozen people who share a first name.
 *
 * Phones are stored exactly as typed on the public forms, so these spellings
 * are all really in the database.
 */
const SAME_NUMBER = [
  "9876543210",
  "98765 43210",
  "98765-43210",
  "+919876543210",
  "+91 98765 43210",
  "+91-98765-43210",
  "919876543210",
  "09876543210",
  "0 98765 43210",
  "(098765) 43210",
  "+91 (98765) 43210",
  "98765.43210",
];

describe("normalisePhone", () => {
  it("collapses every spelling of one number to the same digits", () => {
    for (const spelling of SAME_NUMBER) {
      expect(normalisePhone(spelling), spelling).toBe("9876543210");
    }
    expect(new Set(SAME_NUMBER.map(normalisePhone)).size).toBe(1);
  });

  it("strips a doubled country code and trunk zero", () => {
    expect(normalisePhone("+91 098765 43210")).toBe("9876543210");
    expect(normalisePhone("0091 98765 43210")).toBe("9876543210");
  });

  it("never shortens a bare ten-digit number", () => {
    // 9188… starts with "91" but is already national length.
    expect(normalisePhone("9188776655")).toBe("9188776655");
    expect(normalisePhone("0123456789")).toBe("0123456789");
  });

  it("is safe on nothing and on text", () => {
    expect(normalisePhone(null)).toBe("");
    expect(normalisePhone(undefined)).toBe("");
    expect(normalisePhone("")).toBe("");
    expect(normalisePhone("Priya Menon")).toBe("");
  });
});

describe("looksLikePhone", () => {
  it("accepts every spelling of a real number", () => {
    for (const spelling of SAME_NUMBER) {
      expect(looksLikePhone(spelling), spelling).toBe(true);
    }
  });

  it("rejects a name that merely contains digits", () => {
    // Otherwise this matches every tutor whose number contains 98765 and no
    // Priya at all.
    expect(looksLikePhone("Priya 98765")).toBe(false);
    expect(looksLikePhone("sector 56")).toBe(false);
  });

  it("rejects a fragment too short to identify anyone", () => {
    expect(looksLikePhone("987")).toBe(false);
    expect(looksLikePhone("2024")).toBe(false);
    expect(looksLikePhone("987654")).toBe(true);
  });
});

describe("looksLikeEmail", () => {
  it("accepts a whole address and a half-typed one", () => {
    expect(looksLikeEmail("priya.menon@gmail.com")).toBe(true);
    expect(looksLikeEmail("priya@")).toBe(true);
    expect(looksLikeEmail("  priya@gmail.com  ")).toBe(true);
  });

  it("rejects a name and a bare domain", () => {
    expect(looksLikeEmail("priya menon")).toBe(false);
    expect(looksLikeEmail("gmail.com")).toBe(false);
    expect(looksLikeEmail("priya menon@gmail.com")).toBe(false);
  });
});

describe("scoreRecordMatch", () => {
  const priya = {
    name: "Priya Menon",
    email: "priya.menon@gmail.com",
    phone: "+91 98765 43210",
  };

  it("finds the person from any spelling of their phone number", () => {
    const scores = SAME_NUMBER.map((spelling) => scoreRecordMatch(spelling, priya));
    for (const [index, score] of scores.entries()) {
      expect(score, SAME_NUMBER[index]).toBe(2000);
    }
  });

  it("finds the person from their email address", () => {
    expect(scoreRecordMatch("priya.menon@gmail.com", priya)).toBeGreaterThan(0);
    expect(scoreRecordMatch("PRIYA.MENON@GMAIL.COM", priya)).toBe(
      scoreRecordMatch("priya.menon@gmail.com", priya),
    );
  });

  it("ranks an exact match above a partial one", () => {
    const exactEmail = scoreRecordMatch("priya.menon@gmail.com", priya);
    const emailPrefix = scoreRecordMatch("priya.menon@gmail.co", priya);
    const emailAnywhere = scoreRecordMatch("menon@gmail", priya);
    expect(exactEmail).toBeGreaterThan(emailPrefix);
    expect(emailPrefix).toBeGreaterThan(emailAnywhere);
    expect(emailAnywhere).toBeGreaterThan(0);

    const exactPhone = scoreRecordMatch("9876543210", priya);
    const partialPhone = scoreRecordMatch("987654", priya);
    expect(exactPhone).toBeGreaterThan(partialPhone);
    expect(partialPhone).toBeGreaterThan(0);

    const exactName = scoreRecordMatch("priya menon", priya);
    const partialName = scoreRecordMatch("menon", priya);
    expect(exactName).toBeGreaterThan(partialName);
    expect(partialName).toBeGreaterThan(0);
  });

  it("puts a pasted identifier above anyone matched by name", () => {
    // Two people called Priya; only one has that number. The one with the
    // number has to come first or the feature is pointless.
    const byNumber = scoreRecordMatch("9876543210", priya);
    const byName = scoreRecordMatch("priya", { name: "Priya Sharma", email: null, phone: null });
    expect(byNumber).toBeGreaterThan(byName);
  });

  it("ranks a name hit above an address that happens to contain the word", () => {
    const named = scoreRecordMatch("priya", { name: "Priya", email: null, phone: null });
    const inAddress = scoreRecordMatch("priya", {
      name: "Rohan Gupta",
      email: "rohan.priya.gupta@example.com",
      phone: null,
    });
    expect(named).toBeGreaterThan(inAddress);
    expect(inAddress).toBeGreaterThan(0);
  });

  it("scores nothing when the query matches no field", () => {
    expect(scoreRecordMatch("zzzqqqxxx", priya)).toBe(0);
  });

  it("does not match a different subscriber", () => {
    expect(scoreRecordMatch("9123400000", priya)).toBe(0);
  });

  it("survives a record with no contact details at all", () => {
    expect(scoreRecordMatch("9876543210", { name: null, email: null, phone: null })).toBe(0);
    expect(scoreRecordMatch("priya", { name: "Priya", email: null, phone: null })).toBeGreaterThan(0);
  });
});

describe("capability filtering", () => {
  it("removes a record group the viewer may not see", () => {
    expect(allowedRecordKinds(["people.view", "leads.view"])).toEqual(["tutor", "student", "lead"]);
    // A tutor manager with no lead access must not find leads by phone.
    expect(allowedRecordKinds(["people.view"])).toEqual(["tutor", "student"]);
    expect(allowedRecordKinds(["leads.view"])).toEqual(["lead"]);
    expect(allowedRecordKinds([])).toEqual([]);
  });

  it("names a real capability for every record group", () => {
    expect(Object.values(RECORD_CAPABILITY)).toContain("people.view");
    expect(RECORD_CAPABILITY.lead).toBe("leads.view");
  });

  it("removes every action the viewer does not hold", () => {
    expect(allowedActions([])).toEqual([]);

    const contentOnly = allowedActions(["content.edit"]);
    expect(contentOnly.length).toBeGreaterThan(0);
    expect(contentOnly.every((action) => action.capability === "content.edit")).toBe(true);
    expect(contentOnly.map((action) => action.id)).not.toContain("record-payment");

    const all = allowedActions(COMMAND_ACTIONS.map((action) => action.capability));
    expect(all).toHaveLength(COMMAND_ACTIONS.length);
  });

  it("never offers a money or access action to a viewer", () => {
    // The viewer baseline in capabilities.ts: people.view, leads.view, convos.view.
    const viewer = allowedActions(["people.view", "leads.view", "convos.view"]);
    const ids = viewer.map((action) => action.id);
    expect(ids).not.toContain("record-payment");
    expect(ids).not.toContain("invite-staff");
    expect(ids).not.toContain("access-review");
  });

  it("gives every action a unique id and a real admin route", () => {
    const ids = COMMAND_ACTIONS.map((action) => action.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const action of COMMAND_ACTIONS) {
      expect(action.href, action.id).toMatch(/^\/admin\//);
      expect(action.label.length, action.id).toBeGreaterThan(3);
    }
  });
});

describe("normaliseQuery", () => {
  /**
   * The palette shows a response only when the query it echoes equals the one
   * in the box. If the two sides truncated differently, a long paste would
   * never match and the list would read "Searching…" for ever — so this has to
   * be idempotent and identical on both sides of the request.
   */
  it("is idempotent, so the echoed query always compares equal", () => {
    const long = `${"a".repeat(MAX_QUERY_LENGTH)}  priya@example.com`;
    const once = normaliseQuery(long);
    expect(once).toHaveLength(MAX_QUERY_LENGTH);
    expect(normaliseQuery(once)).toBe(once);
    // What the client sends is already normalised; the route normalising again
    // must be a no-op even when the cut lands on whitespace.
    const onSpace = normaliseQuery(`${"a".repeat(MAX_QUERY_LENGTH - 1)} tail`);
    expect(normaliseQuery(onSpace)).toBe(onSpace);
  });

  it("trims and survives nothing", () => {
    expect(normaliseQuery("  priya  ")).toBe("priya");
    expect(normaliseQuery(null)).toBe("");
    expect(normaliseQuery(undefined)).toBe("");
  });
});

describe("rankByLabel", () => {
  const items = [
    { label: "Record a payment", keywords: "razorpay invoice", group: "Money" },
    { label: "Post a job", keywords: "vacancy", group: "Demand" },
    { label: "Write a blog post", keywords: "article", group: "Content" },
  ];

  it("ranks the better label first", () => {
    expect(rankByLabel("payment", items)[0]?.label).toBe("Record a payment");
    expect(rankByLabel("razorpay", items)[0]?.label).toBe("Record a payment");
  });

  it("drops non-matches rather than returning everything", () => {
    expect(rankByLabel("qqqzzzxxx", items)).toEqual([]);
  });

  it("lists everything for an empty query", () => {
    // Alphabetical, because every score ties at 1 and the label is the
    // tie-break — the ordering the palette has always shown.
    expect(rankByLabel("", items).map((item) => item.label)).toEqual([
      "Post a job",
      "Record a payment",
      "Write a blog post",
    ]);
  });

  it("honours the group cap", () => {
    expect(rankByLabel("", items, 2)).toHaveLength(2);
    expect(MAX_GROUP_RESULTS).toBe(8);
  });
});
