import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  INVOICE_KINDS,
  INVOICE_STATUSES,
  invoiceTotal,
  isInvoiceKind,
  isInvoiceStatus,
  isIssuable,
  isVoidable,
} from "../invoice";

/**
 * The invoice vocabulary, and the one sum on an invoice.
 *
 * Small, and here for one reason: the action validates against these lists,
 * the screen builds its filter tabs from them and the printable view labels a
 * row with them. When this console last kept two copies of a status list, one
 * gained a value the other rejected and the filter silently showed nothing.
 */

describe("the vocabulary matches the schema's own comments", () => {
  it("names every kind and status once", () => {
    expect(INVOICE_KINDS).toEqual(["tuition", "package", "adjustment", "payout"]);
    expect(INVOICE_STATUSES).toEqual(["draft", "issued", "paid", "void"]);
    expect(isInvoiceKind("package")).toBe(true);
    expect(isInvoiceKind("Package")).toBe(false);
    expect(isInvoiceStatus("void")).toBe(true);
    expect(isInvoiceStatus("cancelled")).toBe(false);
  });
});

describe("what may happen to an invoice", () => {
  it("issues only a draft", () => {
    // Re-issuing moves `issuedAt` and resets the due date, which is how a
    // customer gets chased over an invoice that is months old.
    expect(isIssuable("draft")).toBe(true);
    expect(isIssuable("issued")).toBe(false);
    expect(isIssuable("paid")).toBe(false);
  });

  it("never voids a paid invoice", () => {
    // Giving that money back is a refund, with its own approval.
    expect(isVoidable("draft")).toBe(true);
    expect(isVoidable("issued")).toBe(true);
    expect(isVoidable("paid")).toBe(false);
    expect(isVoidable("void")).toBe(false);
  });
});

describe("invoiceTotal", () => {
  it("adds tax to a net amount exactly", () => {
    // 2,500.10 + 450.02 = 2,950.12 by hand. In IEEE-754, 2500.1 + 450.02 is
    // 2950.1200000000003, which is where a one-paisa dispute starts.
    expect(invoiceTotal("2500.10", "450.02").toFixed(2)).toBe("2950.12");
    expect(invoiceTotal("30000.00", "0").toFixed(2)).toBe("30000.00");
  });

  it("refuses something that is not an amount rather than totalling NaN", () => {
    expect(() => invoiceTotal("", "0")).toThrow();
  });
});
