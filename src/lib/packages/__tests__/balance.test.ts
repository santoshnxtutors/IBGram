import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  LOW_BALANCE_SESSIONS,
  expiredPackageWhere,
  isExhausted,
  isExpired,
  isLowBalance,
  lowBalanceNotification,
  packageValue,
  remainingSessions,
  statusAfterDelivery,
} from "../balance";

/**
 * What is left on a package.
 *
 * Four failures these assertions exist to stop, each of which has a cost
 * somebody outside the building pays:
 *
 *   1. **A negative balance.** An over-consumed row read as `-1` lets a
 *      booking screen subtract a deficit, so the next top-up quietly pays off
 *      a bug instead of buying sessions.
 *   2. **Zero counted as "low".** A parent whose package ran out in March
 *      being told every month that they have a couple of sessions left.
 *   3. **A float package value.** 1,250.10 x 3 is 3750.2999999999997 in
 *      IEEE-754, which stores a paisa light and unbalances the sale group.
 *   4. **A sweep that is not idempotent.** The expiry guard must be in the
 *      `where`, so a second run matches nothing rather than re-expiring rows.
 */

const pkg = (sessionsTotal: number, sessionsUsed: number, status = "active") => ({
  sessionsTotal,
  sessionsUsed,
  status,
});

describe("remainingSessions", () => {
  it("counts what is left", () => {
    expect(remainingSessions(pkg(10, 3))).toBe(7);
  });

  it("clamps an over-consumed row at zero rather than reporting a deficit", () => {
    // Should be impossible — the increment is guarded on sessionsUsed <
    // sessionsTotal in its `where` — but a row written before that guard
    // existed must read as "nothing left", not as -2.
    expect(remainingSessions(pkg(10, 12))).toBe(0);
  });

  it("is exhausted at exactly the total", () => {
    expect(isExhausted(pkg(10, 10))).toBe(true);
    expect(isExhausted(pkg(10, 9))).toBe(false);
  });
});

describe("isLowBalance", () => {
  it("fires at the spec's threshold and not before", () => {
    expect(LOW_BALANCE_SESSIONS).toBe(2);
    expect(isLowBalance(pkg(10, 7))).toBe(false); // 3 left
    expect(isLowBalance(pkg(10, 8))).toBe(true); //  2 left
    expect(isLowBalance(pkg(10, 9))).toBe(true); //  1 left
  });

  it("does not call an exhausted package low", () => {
    // Zero left is a different message ("buy more") and a different row state.
    expect(isLowBalance(pkg(10, 10))).toBe(false);
  });

  it("ignores packages that are no longer active", () => {
    expect(isLowBalance(pkg(10, 9, "expired"))).toBe(false);
    expect(isLowBalance(pkg(10, 9, "transferred"))).toBe(false);
  });

  it("answers without a status, for a row selected without one", () => {
    expect(isLowBalance({ sessionsTotal: 4, sessionsUsed: 3 })).toBe(true);
  });
});

describe("statusAfterDelivery", () => {
  it("exhausts on the last session, in the same write as the increment", () => {
    expect(statusAfterDelivery(pkg(10, 9))).toBe("exhausted");
    expect(statusAfterDelivery(pkg(10, 8))).toBe("active");
  });

  it("exhausts a zero-session package immediately", () => {
    expect(statusAfterDelivery(pkg(0, 0))).toBe("exhausted");
  });
});

describe("expiry", () => {
  const now = new Date("2026-11-11T10:00:00Z");

  it("expires on a date in the past, never on a null", () => {
    expect(isExpired({ expiresAt: new Date("2026-11-10T10:00:00Z") }, now)).toBe(true);
    expect(isExpired({ expiresAt: new Date("2026-11-12T10:00:00Z") }, now)).toBe(false);
    expect(isExpired({ expiresAt: null }, now)).toBe(false);
  });

  it("puts the idempotence guard in the where, not around the call", () => {
    // `status: "active"` is what makes a second sweep in the same second a
    // no-op: the first one moved the rows out of active, so the second
    // matches nothing. An `if (pkg.status === "active")` in the caller would
    // let two sweeps both pass the check and both write.
    expect(expiredPackageWhere(now)).toEqual({
      status: "active",
      expiresAt: { not: null, lt: now },
    });
  });
});

describe("packageValue", () => {
  it("is exact where a float is not", () => {
    // 1250.10 x 3 = 3750.30 by hand. In IEEE-754, 1250.1 * 3 is
    // 3750.2999999999997, which rounds to 3750.30 only by luck of the scale
    // and is one paisa light at other rates.
    expect(packageValue("1250.10", 3).toFixed(2)).toBe("3750.30");
    expect(packageValue(new Prisma.Decimal("1250.10"), 3).equals(new Prisma.Decimal("3750.30"))).toBe(true);
  });

  it("computes a plain package by hand", () => {
    // 2,500.00 x 12 = 30,000.00
    expect(packageValue("2500.00", 12).toFixed(2)).toBe("30000.00");
  });

  it("is zero for zero sessions", () => {
    expect(packageValue("2500.00", 0).toFixed(2)).toBe("0.00");
  });

  it("refuses a fractional or negative session count", () => {
    expect(() => packageValue("2500.00", 2.5)).toThrow(RangeError);
    expect(() => packageValue("2500.00", -1)).toThrow(RangeError);
  });
});

describe("lowBalanceNotification", () => {
  it("keys on the package so it is raised once, not once per page view", () => {
    const draft = lowBalanceNotification({
      id: "pkg-1",
      sessionsTotal: 10,
      sessionsUsed: 8,
      studentName: "Priya Shah",
      subject: "Physics HL",
    });

    // kind + subjectType + subjectId is the natural key `notify` de-duplicates
    // on. Keyed on the package, a second raise for the same package is
    // suppressed; keyed on the session it would nag on every delivery.
    expect(draft.kind).toBe("package.low_balance");
    expect(draft.subjectType).toBe("TuitionPackage");
    expect(draft.subjectId).toBe("pkg-1");
    expect(draft.title).toBe("Priya Shah has 2 sessions left");
    expect(draft.href).toBe("/admin/packages?focus=pkg-1");
    // Urgent is reserved for notices allowed to break a digest.
    expect(draft.priority).toBe("normal");
  });

  it("reads as a sentence with one session left and no name", () => {
    const draft = lowBalanceNotification({ id: "pkg-2", sessionsTotal: 4, sessionsUsed: 3 });
    expect(draft.title).toBe("A student has 1 session left");
  });
});
