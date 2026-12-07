import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  BankKeyError,
  bankDetailsProblem,
  decryptAccountNumber,
  encryptAccountNumber,
  maskAccount,
  matchesStoredAccount,
  normaliseAccountNumber,
  readKey,
} from "../bank-details";

const KEY = randomBytes(32);
const OTHER_KEY = randomBytes(32);

const good = {
  accountName: "Priya Sharma",
  accountNumber: "50100123456789",
  ifsc: "HDFC0001234",
  bankName: "HDFC Bank",
};

describe("bankDetailsProblem", () => {
  it("passes a real set of details", () => {
    expect(bankDetailsProblem(good)).toBeNull();
  });

  it("accepts a number typed with spaces and hyphens", () => {
    expect(bankDetailsProblem({ ...good, accountNumber: "5010 0123-456789" })).toBeNull();
  });

  it("lowercases an IFSC without complaining", () => {
    expect(bankDetailsProblem({ ...good, ifsc: "hdfc0001234" })).toBeNull();
  });

  it.each([
    ["an empty name", { accountName: "" }, /account holder/i],
    ["an empty number", { accountNumber: "" }, /account number/i],
    ["letters in the number", { accountNumber: "50100ABC456789" }, /digits only/i],
    ["a number that is too short", { accountNumber: "12345" }, /too short/i],
    ["a number that is too long", { accountNumber: "1234567890123456789" }, /too long/i],
    ["an empty IFSC", { ifsc: "" }, /IFSC/i],
    ["an IFSC of the wrong shape", { ifsc: "HDFC1001234" }, /11 characters/i],
  ])("refuses %s, in words", (_label, patch, expected) => {
    const problem = bankDetailsProblem({ ...good, ...patch });
    expect(problem).toMatch(expected);
    // Rule 7: the bundled Zod renders "Invalid input" for any rule without an
    // explicit message, and that sentence under a bank field is where a tutor
    // stops and emails support instead.
    expect(problem).not.toBe("Invalid input");
  });
});

describe("maskAccount", () => {
  it("shows only the last four of a normal account", () => {
    expect(maskAccount("50100123456789")).toBe("••••••••6789");
  });

  it("shows only TWO of a short account, so the mask is still a mask", () => {
    // Four of a six-digit number is most of it.
    expect(maskAccount("123456")).toBe("••••56");
    expect(maskAccount("123456")).not.toContain("3456");
  });

  it("never prints the number it was given", () => {
    for (const number of ["50100123456789", "123456", "1234567890"]) {
      expect(maskAccount(number)).not.toContain(number);
    }
  });

  it("masks the spaced form the same as the plain one", () => {
    expect(maskAccount("5010 0123 456789")).toBe(maskAccount("50100123456789"));
  });
});

describe("readKey", () => {
  it("takes 64 hex characters", () => {
    expect(readKey(KEY.toString("hex"))).toHaveLength(32);
  });

  it("takes base64 of 32 bytes", () => {
    expect(readKey(KEY.toString("base64"))).toHaveLength(32);
  });

  it("refuses to run without a key rather than storing the number in the clear", () => {
    expect(() => readKey(undefined)).toThrow(BankKeyError);
    expect(() => readKey("")).toThrow(/BANK_DETAILS_KEY/);
  });

  it("refuses a key of the wrong length", () => {
    expect(() => readKey("abcd")).toThrow(/32 bytes/);
  });
});

describe("encrypt / decrypt", () => {
  it("round-trips the normalised number", () => {
    const blob = encryptAccountNumber("5010 0123-456789", KEY);
    expect(decryptAccountNumber(blob, KEY)).toBe("50100123456789");
  });

  it("never stores the number in a readable form", () => {
    const blob = encryptAccountNumber(good.accountNumber, KEY);
    expect(blob).not.toContain(good.accountNumber);
    expect(Buffer.from(blob.split(":")[3]!, "base64").toString("utf8")).not.toContain("5010");
  });

  it("gives a different ciphertext every time, so two tutors with one bank do not match", () => {
    expect(encryptAccountNumber(good.accountNumber, KEY)).not.toBe(encryptAccountNumber(good.accountNumber, KEY));
  });

  it("THROWS on the wrong key instead of returning a different account number", () => {
    const blob = encryptAccountNumber(good.accountNumber, KEY);
    expect(() => decryptAccountNumber(blob, OTHER_KEY)).toThrow();
  });

  it("THROWS on an edited ciphertext — this is why it is GCM and not CBC", () => {
    const [v, iv, tag, body] = encryptAccountNumber(good.accountNumber, KEY).split(":");
    const edited = Buffer.from(body!, "base64");
    edited[0] ^= 0xff;
    expect(() => decryptAccountNumber([v, iv, tag, edited.toString("base64")].join(":"), KEY)).toThrow();
  });

  it("refuses a blob it does not recognise", () => {
    expect(() => decryptAccountNumber("nonsense", KEY)).toThrow(BankKeyError);
    expect(() => decryptAccountNumber("v2:a:b:c", KEY)).toThrow(BankKeyError);
  });
});

describe("matchesStoredAccount", () => {
  it("recognises a re-type of the same account", () => {
    const blob = encryptAccountNumber(good.accountNumber, KEY);
    expect(matchesStoredAccount(blob, "5010 0123 456789", KEY)).toBe(true);
  });

  it("says no to a different account", () => {
    const blob = encryptAccountNumber(good.accountNumber, KEY);
    expect(matchesStoredAccount(blob, "50100123456780", KEY)).toBe(false);
  });

  it("says no — rather than throwing — when the key is wrong", () => {
    const blob = encryptAccountNumber(good.accountNumber, KEY);
    expect(matchesStoredAccount(blob, good.accountNumber, OTHER_KEY)).toBe(false);
  });

  it("says no to a prefix, where a length-blind compare would say yes", () => {
    const blob = encryptAccountNumber("50100123456789", KEY);
    expect(matchesStoredAccount(blob, "5010", KEY)).toBe(false);
  });
});

describe("normaliseAccountNumber", () => {
  it("strips only spaces and hyphens", () => {
    expect(normaliseAccountNumber(" 5010-0123 456789 ")).toBe("50100123456789");
  });
});
