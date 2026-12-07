import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  InvoiceNumberError,
  MAX_ATTEMPTS,
  invoiceNumber,
  invoiceNumberPrefix,
  invoiceYear,
  isNumberTaken,
  withNumber,
} from "../numbering";

/**
 * Invoice numbering, and the race it is built around.
 *
 * The property under test is not "the format is right" — that is one line. It
 * is that **two concurrent creates cannot collide**, and that the loop which
 * guarantees it does not also swallow a real failure. Three ways this goes
 * wrong, all of them tested here:
 *
 *   1. A pre-read maximum. Two operators read 122, both write 123, one gets a
 *      unique-violation error page. Hence the retry, driven by what the
 *      database says rather than by what we read a moment earlier.
 *   2. A retry that fires on the wrong error. A missing foreign key retried
 *      ten times reports a numbering problem that was never the problem, and
 *      the real error never reaches the operator.
 *   3. A loop with no bound, spinning while somebody watches a button.
 */

/** Prisma's unique-violation, as the client actually throws it. */
function taken(target: string[] | string | undefined = ["number"]) {
  return Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta: { target } });
}

describe("the format", () => {
  it("is INV-<year>-<six digits>", () => {
    expect(invoiceNumber(2026, 123)).toBe("INV-2026-000123");
    expect(invoiceNumber(2026, 1)).toBe("INV-2026-000001");
    expect(invoiceNumber(2026, 999999)).toBe("INV-2026-999999");
    expect(invoiceNumberPrefix(2026)).toBe("INV-2026-");
  });

  it("refuses a malformed number rather than producing one", () => {
    // `INV-2026-NaN` is accepted by the unique index exactly once and then
    // collides forever, which looks like a numbering outage.
    expect(() => invoiceNumber(2026, Number.NaN)).toThrow(InvoiceNumberError);
    expect(() => invoiceNumber(2026, 0)).toThrow(InvoiceNumberError);
    expect(() => invoiceNumber(2026, 1.5)).toThrow(InvoiceNumberError);
    expect(() => invoiceNumber(26, 1)).toThrow(InvoiceNumberError);
  });

  it("files a just-past-midnight IST invoice under the Indian year, not the UTC one", () => {
    // 2026-12-31T19:00:00Z is 2027-01-01 00:30 IST. getUTCFullYear() would
    // file it under 2026 — one row in the wrong year's numbering run.
    expect(invoiceYear(new Date("2026-12-31T19:00:00Z"))).toBe(2027);
    expect(invoiceYear(new Date("2026-06-01T00:00:00Z"))).toBe(2026);
  });
});

describe("isNumberTaken", () => {
  it("says yes only to a unique violation on the number", () => {
    expect(isNumberTaken(taken())).toBe(true);
    expect(isNumberTaken(taken("Invoice_number_key"))).toBe(true);
    // No target: Invoice has one unique column, so P2002 can only be that.
    expect(isNumberTaken(taken(undefined))).toBe(true);
  });

  it("says no to every other failure", () => {
    expect(isNumberTaken(Object.assign(new Error("fk"), { code: "P2003" }))).toBe(false);
    expect(isNumberTaken(Object.assign(new Error("missing"), { code: "P2021" }))).toBe(false);
    expect(isNumberTaken(taken(["studentId"]))).toBe(false);
    expect(isNumberTaken(new Error("Unique constraint failed"))).toBe(false);
    expect(isNumberTaken(null)).toBe(false);
  });
});

describe("withNumber — the collision path", () => {
  it("uses the hint when nothing is taken", async () => {
    const attempt = vi.fn(async (number: string) => ({ number }));
    await expect(withNumber({ year: 2026, startSequence: 123 }, attempt)).resolves.toEqual({
      number: "INV-2026-000123",
    });
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("advances past a number another writer took, and reports the one that stuck", async () => {
    // The race: our count said 123, but two other creates landed first. The
    // database refuses 000123 and 000124; 000125 is ours.
    const attempt = vi
      .fn<(number: string) => Promise<{ number: string }>>()
      .mockRejectedValueOnce(taken())
      .mockRejectedValueOnce(taken())
      .mockImplementation(async (number) => ({ number }));

    await expect(withNumber({ year: 2026, startSequence: 123 }, attempt)).resolves.toEqual({
      number: "INV-2026-000125",
    });
    expect(attempt.mock.calls.map(([n]) => n)).toEqual([
      "INV-2026-000123",
      "INV-2026-000124",
      "INV-2026-000125",
    ]);
  });

  it("re-throws anything that is not a collision, untouched and immediately", async () => {
    const real = Object.assign(new Error("Foreign key constraint failed"), { code: "P2003" });
    const attempt = vi.fn(async () => {
      throw real;
    });

    await expect(withNumber({ year: 2026, startSequence: 1 }, attempt)).rejects.toBe(real);
    // Once. Retrying a genuine failure would burn the attempt budget and then
    // report a numbering problem instead of the broken foreign key.
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("gives up after a bounded number of attempts rather than spinning", async () => {
    const attempt = vi.fn(async () => {
      throw taken();
    });

    await expect(withNumber({ year: 2026, startSequence: 1, attempts: 3 }, attempt)).rejects.toThrow(
      /INV-2026-000001 to INV-2026-000003/,
    );
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(MAX_ATTEMPTS).toBe(10);
  });

  it("treats a nonsense hint as 1 rather than refusing to invoice", async () => {
    // A failed count read returning 0, or a filter that matched nothing,
    // should cost one extra attempt — not block the invoice.
    const attempt = vi.fn(async (number: string) => ({ number }));
    await expect(withNumber({ year: 2026, startSequence: 0 }, attempt)).resolves.toEqual({
      number: "INV-2026-000001",
    });
  });
});
