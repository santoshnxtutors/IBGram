import { describe, expect, it } from "vitest";

import { containsPii, maskEmail, maskField, maskName, maskPhone, maskRecord, maskRef } from "../masking";

/** The rule every case below enforces: never leak more than the last few chars. */
function leaksMoreThan(masked: string, original: string, allowed: number): boolean {
  const visible = masked.replace(/[•\s+@.]/g, "");
  const source = original.replace(/[\s+@.]/g, "");
  // Count how many consecutive source characters survive in the masked output.
  let longest = 0;
  for (let i = 0; i < source.length; i += 1) {
    for (let j = i + 1; j <= source.length; j += 1) {
      const chunk = source.slice(i, j);
      if (chunk.length > longest && visible.includes(chunk)) longest = chunk.length;
    }
  }
  return longest > allowed;
}

describe("maskPhone", () => {
  it("keeps only the last three digits", () => {
    const masked = maskPhone("+91 98765 43210");
    expect(masked).toContain("210");
    expect(masked).not.toContain("98765");
    expect(masked).toMatch(/•/);
  });

  it("masks a bare ten-digit number", () => {
    const masked = maskPhone("9876543210");
    expect(masked).toContain("210");
    expect(masked).not.toContain("9876543");
  });

  it("never leaks more than 3 consecutive digits", () => {
    for (const input of ["+91 98765 43210", "9876543210", "+1-555-010-9999", "00447700900123"]) {
      expect(leaksMoreThan(maskPhone(input), input, 3), `${input} leaked`).toBe(false);
    }
  });

  it("handles empty and junk without throwing", () => {
    expect(maskPhone(null)).toBe("—");
    expect(maskPhone(undefined)).toBe("—");
    expect(maskPhone("")).toBe("—");
    expect(maskPhone("   ")).toBe("—");
    expect(() => maskPhone("n/a")).not.toThrow();
  });

  it("masks a very short number entirely", () => {
    expect(maskPhone("12")).not.toContain("12");
  });
});

describe("maskEmail", () => {
  it("keeps the first character and the domain", () => {
    expect(maskEmail("priya.menon@gmail.com")).toBe("p••••••@gmail.com");
  });

  it("never leaks the local part", () => {
    const masked = maskEmail("margaret.achieng@mpesafoundationacademy.ac.ke");
    expect(masked).not.toContain("margaret");
    expect(masked).not.toContain("achieng");
    expect(masked).toContain("@mpesafoundationacademy.ac.ke");
  });

  it("handles a single-character local part", () => {
    expect(maskEmail("a@b.com")).toBe("a•@b.com");
  });

  it("masks a value that is not an address", () => {
    const masked = maskEmail("not-an-email");
    expect(masked).not.toBe("not-an-email");
    expect(masked.startsWith("n")).toBe(true);
  });

  it("handles a plus-addressed mailbox", () => {
    const masked = maskEmail("priya+tutors@gmail.com");
    expect(masked).not.toContain("tutors");
    expect(masked).toContain("@gmail.com");
  });

  it("uses the LAST @, so an address inside the local part cannot escape", () => {
    expect(maskEmail("a@b@real.com")).toContain("@real.com");
  });

  it("handles empty and null", () => {
    expect(maskEmail(null)).toBe("—");
    expect(maskEmail("")).toBe("—");
  });
});

describe("maskName", () => {
  it("keeps the first name and initialises the rest", () => {
    expect(maskName("Priya Menon")).toBe("Priya M.");
    expect(maskName("Ajay Kumar Vatsyayan")).toBe("Ajay K. V.");
  });

  it("passes a single name through", () => {
    expect(maskName("Priya")).toBe("Priya");
  });

  it("handles extra whitespace", () => {
    expect(maskName("  Priya   Menon  ")).toBe("Priya M.");
  });

  it("handles empty", () => {
    expect(maskName(null)).toBe("—");
    expect(maskName("   ")).toBe("—");
  });
});

describe("maskRef", () => {
  it("keeps the last four characters", () => {
    expect(maskRef("order_PkL29aZqT4")).toContain("ZqT4");
    expect(maskRef("order_PkL29aZqT4")).not.toContain("PkL29");
  });

  it("masks a short ref entirely", () => {
    expect(maskRef("ab")).not.toContain("ab");
  });
});

describe("maskField", () => {
  it("passes the real value through only when revealed", () => {
    expect(maskField("email", "priya@gmail.com", true)).toBe("priya@gmail.com");
    expect(maskField("email", "priya@gmail.com", false)).not.toContain("priya@");
  });

  it("defaults to masked when the flag is omitted", () => {
    expect(maskField("phone", "9876543210")).not.toContain("9876543");
  });
});

describe("maskRecord", () => {
  it("masks by field name, since an export builder cannot be trusted to remember", () => {
    const masked = maskRecord({
      customerName: "Priya Menon",
      customerEmail: "priya@gmail.com",
      customerPhone: "9876543210",
      amount: 4800,
      note: "paid in full",
    });
    expect(masked.customerName).toBe("Priya M.");
    expect(masked.customerEmail).not.toContain("priya@");
    expect(masked.customerPhone).not.toContain("9876543");
    expect(masked.amount).toBe(4800);
    expect(masked.note).toBe("paid in full");
  });

  it("redacts anything that looks like a secret", () => {
    const masked = maskRecord({
      passwordHash: "$2b$10$abcdef",
      apiKey: "sk-live-123",
      sessionToken: "eyJhbGci",
      authorization: "Bearer x",
    });
    for (const value of Object.values(masked)) expect(value).toBe("[redacted]");
  });

  it("leaves non-strings alone", () => {
    const masked = maskRecord({ count: 3, ok: true, when: null });
    expect(masked).toEqual({ count: 3, ok: true, when: null });
  });
});

describe("containsPii", () => {
  it("spots personal columns in an export", () => {
    expect(containsPii(["id", "customerEmail", "amount"])).toBe(true);
    expect(containsPii(["id", "phone"])).toBe(true);
    expect(containsPii(["studentName"])).toBe(true);
  });

  it("is false for an anonymous column set", () => {
    expect(containsPii(["id", "amount", "status", "createdAt"])).toBe(false);
  });
});
