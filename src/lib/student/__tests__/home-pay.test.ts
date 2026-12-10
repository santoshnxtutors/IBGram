/**
 * The `pay` row in the student Home work column (`needsYou`, §4.4).
 *
 * Scoped to payment on purpose: this is the row that held the top rank for
 * months with nothing able to produce it, so what is worth pinning down is not
 * "does needsYou return items" but the four decisions that make the row
 * honest:
 *
 *   1. It outranks everything, because it is the only row that blocks a class.
 *   2. A missing `TuitionPackage` table says nothing, rather than "you have
 *      run out".
 *   3. An `exhausted`-only student still gets asked, even though
 *      `sessionsRemaining` reports `null` for them.
 *   4. A refunded or replaced package does not ask for money.
 */

import { describe, expect, it } from "vitest";

import { PAY_NUDGE_SESSIONS, needsYou } from "@/lib/student/home";

const NOW = Date.parse("2026-03-04T10:00:00Z");

/** The old, pre-widening input: no money of any kind. */
const BARE: Parameters<typeof needsYou>[0] = { requests: [], profile: null, unread: 0, now: NOW };

const pkg = (sessionsTotal: number, sessionsUsed: number, status = "active") => ({
  sessionsTotal,
  sessionsUsed,
  status,
});

const kinds = (input: Parameters<typeof needsYou>[0]) => needsYou(input).map((item) => item.kind);
const pay = (input: Parameters<typeof needsYou>[0]) =>
  needsYou(input).filter((item) => item.kind === "pay");

describe("needsYou — payment", () => {
  it("says nothing when the caller passes no money at all", () => {
    // The shape every caller used before this was wired. It must stay valid and
    // it must not start inventing a payment row from nothing.
    expect(pay({ ...BARE })).toEqual([]);
  });

  it("treats neither an unmigrated package table nor an empty one as 'you have run out'", () => {
    // `null` is "TuitionPackage does not exist on this environment" and `[]` is
    // "it does and they have none". Neither is "you have run out" — a top-up
    // nudge aimed at a student holding twelve sessions is the failure this
    // separation exists to prevent.
    expect(pay({ ...BARE, packages: null })).toEqual([]);
    expect(pay({ ...BARE, packages: [] })).toEqual([]);
  });

  it("asks for a top-up at the threshold and not one session above it", () => {
    expect(pay({ ...BARE, packages: [pkg(10, 10 - PAY_NUDGE_SESSIONS)] })).toHaveLength(1);
    expect(pay({ ...BARE, packages: [pkg(10, 10 - PAY_NUDGE_SESSIONS - 1)] })).toEqual([]);
  });

  it("counts across packages rather than per package", () => {
    // One session left on one package and eight on another is not a student who
    // needs to pay. Asking them anyway teaches them the column lies, which is
    // the cost that falls on every other row in it.
    expect(pay({ ...BARE, packages: [pkg(4, 3), pkg(10, 2)] })).toEqual([]);
  });

  it("still asks a student whose last session was just delivered", () => {
    // `statusAfterDelivery` flips a package to `exhausted` the instant its last
    // session is used, so this student has no ACTIVE package and
    // `sessionsRemaining` returns null for them. They are also the single
    // student most certain to need a top-up.
    const [item] = pay({ ...BARE, packages: [pkg(8, 8, "exhausted")] });
    expect(item?.title).toBe("You have no sessions left");
    expect(item?.href).toBe("/student/payments");
  });

  it("does not ask for money over a package that was refunded or replaced", () => {
    // A cancelled package was refunded, a transferred one was superseded by the
    // package it points at, and an expired one with sessions on it is a support
    // conversation — `week.ts` is explicit that it entitles nobody to a class.
    expect(pay({ ...BARE, packages: [pkg(5, 0, "cancelled")] })).toEqual([]);
    expect(pay({ ...BARE, packages: [pkg(5, 0, "transferred")] })).toEqual([]);
    expect(pay({ ...BARE, packages: [pkg(5, 5, "expired")] })).toEqual([]);
  });

  it("names the number of outstanding invoices, and pluralises it", () => {
    expect(pay({ ...BARE, outstandingInvoices: 1 })[0]?.title).toBe(
      "An invoice is waiting to be paid",
    );
    expect(pay({ ...BARE, outstandingInvoices: 3 })[0]?.title).toBe(
      "3 invoices are waiting to be paid",
    );
  });

  it("treats an absent, negative or non-finite invoice count as nothing to pay", () => {
    // A failed fetch coerced with `?? 0` has rendered a negative count on this
    // page before, and "-2 invoices are waiting" is worse than silence.
    for (const outstandingInvoices of [null, undefined, 0, -2, Number.NaN]) {
      expect(pay({ ...BARE, outstandingInvoices })).toEqual([]);
    }
  });

  it("says Pay now only when the invoice it opens can be paid online", () => {
    const row = (over: Partial<Parameters<typeof needsYou>[0]>) => pay({ ...BARE, outstandingInvoices: 1, ...over })[0];

    expect(row({ invoiceId: "inv_1", invoicePayable: true })?.action).toBe("Pay now");
    // A package, taxed or zero invoice: its page says how to pay, with no Pay now on it.
    expect(row({ invoiceId: "inv_1", invoicePayable: false })?.action).toBe("See how to pay");
    // Not known, or no single invoice to open: never a Pay now the page cannot honour.
    expect(row({ invoiceId: "inv_1" })?.action).toBe("See how to pay");
    expect(row({ invoicePayable: true })?.action).toBe("See how to pay");
  });

  it("keeps a thin package and an unpaid invoice as two separate rows", () => {
    // They are two different asks. Merged into one sentence, a student clears
    // whichever one it names and believes they are done.
    const rows = pay({ ...BARE, packages: [pkg(10, 10)], outstandingInvoices: 1 });
    expect(rows.map((row) => row.id)).toEqual(["pay-sessions", "pay-invoice"]);
  });

  it("sorts payment above every other kind of work", () => {
    // The whole reason RANK.pay is 0: a student can clear the demo, the message,
    // the rating and the profile and still not be able to attend a class.
    expect(
      kinds({
        ...BARE,
        unread: 2,
        packages: [pkg(10, 10)],
        outstandingInvoices: 1,
      }),
    ).toEqual(["pay", "pay", "reply", "profile"]);
  });
});
