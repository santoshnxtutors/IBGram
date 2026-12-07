import { describe, expect, it } from "vitest";

import {
  CAPABILITIES,
  CAPABILITY_LABELS,
  LEVEL_RANK,
  STAFF_LEVELS,
  effectiveCapabilities,
  isCapability,
  isGrantActive,
  levelCapabilities,
  outranks,
  requiresReason,
} from "../capabilities";

describe("the capability catalogue", () => {
  it("has no duplicates", () => {
    expect(new Set(CAPABILITIES).size).toBe(CAPABILITIES.length);
  });

  it("labels every capability, so the access review is readable", () => {
    for (const capability of CAPABILITIES) {
      expect(CAPABILITY_LABELS[capability], `${capability} has no label`).toBeTruthy();
    }
    expect(Object.keys(CAPABILITY_LABELS).sort()).toEqual([...CAPABILITIES].sort());
  });

  it("recognises only known capabilities", () => {
    expect(isCapability("money.approve")).toBe(true);
    expect(isCapability("money.approve ")).toBe(false);
    expect(isCapability("MONEY.APPROVE")).toBe(false);
    expect(isCapability("__proto__")).toBe(false);
    expect(isCapability("")).toBe(false);
  });
});

describe("levels", () => {
  it("gives owner everything", () => {
    expect(levelCapabilities("owner").size).toBe(CAPABILITIES.length);
  });

  it("never gives a junior level more than a senior one", () => {
    const ordered = [...STAFF_LEVELS].sort((a, b) => LEVEL_RANK[a] - LEVEL_RANK[b]);
    for (let i = 1; i < ordered.length; i += 1) {
      const senior = levelCapabilities(ordered[i - 1]!);
      const junior = levelCapabilities(ordered[i]!);
      for (const capability of junior) {
        expect(senior.has(capability), `${ordered[i]} has ${capability} but ${ordered[i - 1]} does not`).toBe(true);
      }
    }
  });

  it("withholds the dangerous capabilities below owner", () => {
    for (const level of ["lead", "manager", "operator", "viewer"] as const) {
      const caps = levelCapabilities(level);
      expect(caps.has("access.manage"), `${level} must not manage access`).toBe(false);
      expect(caps.has("money.approve"), `${level} must not approve money`).toBe(false);
      expect(caps.has("impersonate"), `${level} must not impersonate`).toBe(false);
      expect(caps.has("integrations.manage"), `${level} must not manage integrations`).toBe(false);
      expect(caps.has("pii.reveal"), `${level} must not reveal PII by level alone`).toBe(false);
    }
  });

  it("gives viewer read-only capabilities only", () => {
    for (const capability of levelCapabilities("viewer")) {
      expect(capability.endsWith(".view"), `${capability} is not read-only`).toBe(true);
    }
  });
});

describe("grants", () => {
  it("adds a capability the level does not confer", () => {
    expect(effectiveCapabilities("operator", [{ capability: "pii.reveal" }]).has("pii.reveal")).toBe(true);
  });

  it("ignores an expired grant", () => {
    const now = new Date("2026-11-09T00:00:00Z");
    const caps = effectiveCapabilities("operator", [{ capability: "pii.reveal", expiresAt: "2026-11-08T23:59:59Z" }], now);
    expect(caps.has("pii.reveal")).toBe(false);
  });

  it("honours a grant that has not expired yet", () => {
    const now = new Date("2026-11-09T00:00:00Z");
    const caps = effectiveCapabilities("operator", [{ capability: "pii.reveal", expiresAt: "2026-11-10T00:00:00Z" }], now);
    expect(caps.has("pii.reveal")).toBe(true);
  });

  it("treats an unparseable expiry as expired rather than permanent", () => {
    expect(isGrantActive({ capability: "x", expiresAt: "not-a-date" })).toBe(false);
  });

  it("ignores an unknown capability string, so a stale row cannot widen access", () => {
    const caps = effectiveCapabilities("viewer", [
      { capability: "money.approve_all" },
      { capability: "__proto__" },
      { capability: "" },
    ]);
    expect(caps.has("money.approve")).toBe(false);
    expect(caps.size).toBe(levelCapabilities("viewer").size);
  });
});

describe("outranks", () => {
  it("lets owner act on everyone", () => {
    for (const level of STAFF_LEVELS) expect(outranks("owner", level)).toBe(true);
  });

  it("refuses a peer at the same level", () => {
    for (const level of ["lead", "manager", "operator", "viewer"] as const) {
      expect(outranks(level, level)).toBe(false);
    }
  });

  it("refuses acting upward", () => {
    expect(outranks("manager", "lead")).toBe(false);
    expect(outranks("viewer", "owner")).toBe(false);
  });

  it("allows acting downward", () => {
    expect(outranks("lead", "manager")).toBe(true);
    expect(outranks("manager", "operator")).toBe(true);
  });
});

describe("reason-gated capabilities", () => {
  it("covers every money, access and privacy action", () => {
    for (const capability of [
      "access.manage", "pii.reveal", "money.approve", "payments.record",
      "payouts.manage", "leads.refund", "impersonate", "data.export",
    ] as const) {
      expect(requiresReason(capability), `${capability} should need a reason`).toBe(true);
    }
  });

  it("does not demand a reason for ordinary work", () => {
    expect(requiresReason("leads.manage")).toBe(false);
    expect(requiresReason("content.edit")).toBe(false);
  });
});
