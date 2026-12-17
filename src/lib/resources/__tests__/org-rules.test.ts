import { describe, expect, it } from "vitest";
import { domainMatches, invitable, isFreeMail, orgInputErrors, planGate, siteDomain, sniffProof } from "../org-rules";

const base = { kind: "school", name: "Green Valley School", country: "India", city: "Gurugram", website: "https://www.gvs.edu.in", officialEmail: "head@gvs.edu.in", role: "Head of Maths" };

describe("who may buy which plan", () => {
  it("Study group needs no proof", () => {
    expect(planGate({ accountType: "student", org: null }, "group")).toEqual({ ok: true });
    expect(planGate({ accountType: null, org: null }, "group")).toEqual({ ok: true });
  });

  it("Tutor plan is for tutor accounts or approved schools, not students", () => {
    expect(planGate({ accountType: "tutor", org: null }, "tutor")).toEqual({ ok: true });
    expect(planGate({ accountType: "student", org: { status: "approved" } }, "tutor")).toEqual({ ok: true });
    expect(planGate({ accountType: "student", org: null }, "tutor").ok).toBe(false);
  });

  it("School plan only after approval, with a way to apply", () => {
    expect(planGate({ accountType: null, org: null }, "school")).toMatchObject({ ok: false, apply: true });
    expect(planGate({ accountType: null, org: { status: "draft" } }, "school")).toMatchObject({ ok: false, apply: true });
    expect(planGate({ accountType: null, org: { status: "pending" } }, "school")).toMatchObject({ ok: false });
    expect(planGate({ accountType: null, org: { status: "pending" } }, "school")).not.toHaveProperty("apply");
    expect(planGate({ accountType: null, org: { status: "rejected" } }, "school")).toMatchObject({ ok: false, apply: true });
    expect(planGate({ accountType: null, org: { status: "approved" } }, "school")).toEqual({ ok: true });
    expect(planGate({ accountType: "tutor", org: { status: "suspended" } }, "tutor").ok).toBe(false);
  });

  it("a study group's buyer takes one of the seats", () => {
    expect(invitable("group", 4)).toBe(3);
    expect(invitable("tutor", 10)).toBe(10);
    expect(invitable("school", 40)).toBe(40);
  });
});

describe("school proof checks", () => {
  it("refuses personal and throwaway emails", () => {
    expect(isFreeMail("head@gmail.com")).toBe(true);
    expect(orgInputErrors({ ...base, officialEmail: "head@gmail.com" }).join()).toMatch(/own email/);
    expect(orgInputErrors({ ...base, officialEmail: "x@mailinator.com" }).join()).toMatch(/own email/);
    expect(orgInputErrors(base)).toEqual([]);
    expect(orgInputErrors({ ...base, kind: "club", name: "x" })).toHaveLength(2);
  });

  it("matches the email domain to the website", () => {
    expect(siteDomain("www.gvs.edu.in/about")).toBe("gvs.edu.in");
    expect(domainMatches("head@gvs.edu.in", "https://www.gvs.edu.in")).toBe(true);
    expect(domainMatches("head@staff.gvs.edu.in", "gvs.edu.in")).toBe(true);
    expect(domainMatches("head@gvs-edu.in", "gvs.edu.in")).toBe(false);
    expect(domainMatches("head@gmail.com", "gmail.com")).toBe(false);
    expect(domainMatches("head@gvs.edu.in", null)).toBe(false);
  });

  it("trusts a proof file's bytes, not its name", () => {
    expect(sniffProof(new TextEncoder().encode("%PDF-1.7"))).toBe("pdf");
    expect(sniffProof(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("png");
    expect(sniffProof(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(sniffProof(new TextEncoder().encode("<html><script>"))).toBeNull();
  });
});
