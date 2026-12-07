import { describe, expect, it } from "vitest";

import {
  DEFAULT_BUSINESS_HOURS,
  DUE_SOON_MINUTES,
  addBusinessMinutes,
  dueAt,
  escalationTarget,
  newlyBreached,
  slaSpine,
  slaView,
  type BusinessHours,
  type SlaPolicyInput,
} from "../sla";

/**
 * The SLA clock.
 *
 * The business-hours arithmetic is the whole risk here. Counting wall-clock
 * minutes across a Friday evening marks a lead breached before anyone was
 * meant to look at it, and a console that is permanently red is a console
 * whose red means nothing — strictly worse than having no SLA.
 *
 * Every expectation below is a date worked out by hand, not a second run of
 * the implementation. Asserting `addBusinessMinutes(...)` against a locally
 * recomputed `addBusinessMinutes(...)` would pass whatever the function did.
 *
 * Dates are constructed without a timezone suffix so they are local time,
 * matching `getHours()`/`getDay()` inside the module. The suite therefore
 * behaves the same on a machine in IST and one in UTC.
 */

/** Mon–Fri, 09:00–17:00. Simple numbers so the arithmetic stays checkable. */
const NINE_TO_FIVE: BusinessHours = {
  startHour: 9,
  endHour: 17,
  workingDays: [1, 2, 3, 4, 5],
};

function policy(overrides: Partial<SlaPolicyInput> = {}): SlaPolicyInput {
  return {
    id: "p1",
    stage: "new",
    minutes: 60,
    businessHoursOnly: true,
    escalateToId: null,
    enabled: true,
    ...overrides,
  };
}

describe("addBusinessMinutes", () => {
  it("stays inside one working day when there is room", () => {
    // Wednesday 11 Nov 2026 is a Wednesday. 10:00 + 90m = 11:30.
    const out = addBusinessMinutes(new Date("2026-11-11T10:00:00"), 90, NINE_TO_FIVE);
    expect(out).toEqual(new Date("2026-11-11T11:30:00"));
  });

  it("starts the clock at opening for a lead that arrived overnight", () => {
    // 07:00 Wednesday is before the 09:00 open, so a 30-minute policy is due
    // at 09:30 — not 07:30, when nobody was working.
    const out = addBusinessMinutes(new Date("2026-11-11T07:00:00"), 30, NINE_TO_FIVE);
    expect(out).toEqual(new Date("2026-11-11T09:30:00"));
  });

  it("rolls past closing into the next morning", () => {
    // 16:30 Wednesday with 60m: 30m left today, 30m carried to Thursday 09:00.
    const out = addBusinessMinutes(new Date("2026-11-11T16:30:00"), 60, NINE_TO_FIVE);
    expect(out).toEqual(new Date("2026-11-12T09:30:00"));
  });

  it("does not run the clock over a weekend", () => {
    // THE case. Friday 13 Nov 2026 at 16:00, 120 minutes.
    // 60m left Friday, 60m remaining -> Monday 16 Nov 09:00 + 60m = 10:00.
    const out = addBusinessMinutes(new Date("2026-11-13T16:00:00"), 120, NINE_TO_FIVE);
    expect(out.getDay()).toBe(1); // Monday
    expect(out).toEqual(new Date("2026-11-16T10:00:00"));
  });

  it("moves a Saturday arrival to Monday opening", () => {
    const out = addBusinessMinutes(new Date("2026-11-14T11:00:00"), 30, NINE_TO_FIVE);
    expect(out).toEqual(new Date("2026-11-16T09:30:00"));
  });

  it("spans several whole days", () => {
    // Monday 09:00 + 20 working hours = 1200m. 8h Mon, 8h Tue, 4h Wed -> 13:00.
    const out = addBusinessMinutes(new Date("2026-11-16T09:00:00"), 1200, NINE_TO_FIVE);
    expect(out).toEqual(new Date("2026-11-18T13:00:00"));
  });

  it("lands exactly on closing rather than rolling a full day", () => {
    // 16:00 + 60m is 17:00, the last instant of the day. Rolling this to the
    // next morning would quietly give the operator an extra night.
    const out = addBusinessMinutes(new Date("2026-11-11T16:00:00"), 60, NINE_TO_FIVE);
    expect(out).toEqual(new Date("2026-11-11T17:00:00"));
  });

  it("returns the start for a non-positive duration", () => {
    const from = new Date("2026-11-11T10:00:00");
    expect(addBusinessMinutes(from, 0, NINE_TO_FIVE)).toEqual(from);
    expect(addBusinessMinutes(from, -30, NINE_TO_FIVE)).toEqual(from);
  });

  it("returns the start rather than hanging when no day is a working day", () => {
    // A misconfigured policy must not spin: the loop would otherwise never
    // find capacity and only the guard would stop it.
    const from = new Date("2026-11-11T10:00:00");
    const out = addBusinessMinutes(from, 60, { startHour: 9, endHour: 17, workingDays: [] });
    expect(out).toEqual(from);
  });

  it("returns the start when the window has no width", () => {
    const from = new Date("2026-11-11T10:00:00");
    const out = addBusinessMinutes(from, 60, { startHour: 9, endHour: 9, workingDays: [1, 2, 3, 4, 5] });
    expect(out).toEqual(from);
  });

  it("includes Saturday under the shipped default", () => {
    // Parents enquire at the weekend; an enquiry parked until Monday is lost.
    // Saturday 14 Nov, 10:00 + 60m stays on Saturday under the real config.
    const out = addBusinessMinutes(new Date("2026-11-14T10:00:00"), 60, DEFAULT_BUSINESS_HOURS);
    expect(out).toEqual(new Date("2026-11-14T11:00:00"));
    expect(DEFAULT_BUSINESS_HOURS.workingDays).toContain(6);
    expect(DEFAULT_BUSINESS_HOURS.workingDays).not.toContain(0);
  });
});

describe("dueAt", () => {
  it("counts wall-clock minutes when business hours are off", () => {
    const out = dueAt(policy({ businessHoursOnly: false, minutes: 120 }), new Date("2026-11-13T22:00:00"), NINE_TO_FIVE);
    expect(out).toEqual(new Date("2026-11-14T00:00:00"));
  });

  it("uses business hours when they are on", () => {
    const out = dueAt(policy({ minutes: 120 }), new Date("2026-11-13T16:00:00"), NINE_TO_FIVE);
    expect(out).toEqual(new Date("2026-11-16T10:00:00"));
  });

  it("gives no deadline when there is no policy", () => {
    // No policy means no clock, which the console shows as "no clock" rather
    // than as "on time" — a lead with no SLA is not a lead doing well.
    expect(dueAt(null, new Date("2026-11-11T10:00:00"))).toBeNull();
    expect(dueAt(undefined, new Date("2026-11-11T10:00:00"))).toBeNull();
  });

  it("gives no deadline for a disabled or zero-minute policy", () => {
    expect(dueAt(policy({ enabled: false }), new Date("2026-11-11T10:00:00"))).toBeNull();
    expect(dueAt(policy({ minutes: 0 }), new Date("2026-11-11T10:00:00"))).toBeNull();
    expect(dueAt(policy({ minutes: -5 }), new Date("2026-11-11T10:00:00"))).toBeNull();
  });
});

describe("slaView", () => {
  const due = new Date("2026-11-11T12:00:00");
  const base = { slaDueAt: due, firstResponseAt: null, slaBreachedAt: null, closedAt: null };

  it("reads ok with time to spare", () => {
    const view = slaView(base, new Date("2026-11-11T11:00:00"));
    expect(view.state).toBe("ok");
    expect(view.minutesRemaining).toBe(60);
  });

  it("warns before it breaks", () => {
    const view = slaView(base, new Date("2026-11-11T11:50:00"));
    expect(view.state).toBe("due-soon");
    expect(view.minutesRemaining).toBe(10);
  });

  it("treats the warning threshold as inclusive", () => {
    const view = slaView(base, new Date(due.getTime() - DUE_SOON_MINUTES * 60_000));
    expect(view.state).toBe("due-soon");
  });

  it("breaches the moment the deadline passes", () => {
    expect(slaView(base, new Date("2026-11-11T12:00:00")).state).toBe("breached");
    expect(slaView(base, new Date("2026-11-11T12:00:01")).state).toBe("breached");
  });

  it("stops the clock on first response, permanently", () => {
    // An SLA measures time to FIRST RESPONSE. A lead answered inside the
    // window must not turn red later just because nobody closed it.
    const answered = { ...base, firstResponseAt: new Date("2026-11-11T11:00:00") };
    const view = slaView(answered, new Date("2026-11-20T09:00:00"));
    expect(view.state).toBe("stopped");
  });

  it("stops the clock on close", () => {
    const closed = { ...base, closedAt: new Date("2026-11-11T11:30:00") };
    expect(slaView(closed, new Date("2026-11-20T09:00:00")).state).toBe("stopped");
  });

  it("keeps a stamped breach breached even if the deadline later moves", () => {
    // The escalation already fired; it cannot be unfired by editing a policy.
    const stamped = { ...base, slaBreachedAt: new Date("2026-11-11T12:00:00"), slaDueAt: new Date("2030-01-01T09:00:00") };
    expect(slaView(stamped, new Date("2026-11-11T12:30:00")).state).toBe("breached");
  });

  it("reads as no clock when there is no deadline", () => {
    const view = slaView({ ...base, slaDueAt: null }, new Date("2026-11-11T12:30:00"));
    expect(view.state).toBe("none");
    expect(view.minutesRemaining).toBeNull();
  });

  it("prefers a stopped clock over an unstamped overdue one", () => {
    const answeredLate = { ...base, firstResponseAt: new Date("2026-11-11T13:00:00") };
    expect(slaView(answeredLate, new Date("2026-11-11T14:00:00")).state).toBe("stopped");
  });
});

describe("slaSpine", () => {
  it("paints a breach orange-to-red and a warning as attention", () => {
    // The spec asks for the breach to stamp the spine; danger is the strongest
    // tone the ledger has.
    expect(slaSpine("breached")).toBe("danger");
    expect(slaSpine("due-soon")).toBe("attention");
    expect(slaSpine("stopped")).toBe("done");
    expect(slaSpine("ok")).toBe("idle");
    expect(slaSpine("none")).toBe("idle");
  });
});

describe("escalationTarget", () => {
  it("prefers the policy's named target", () => {
    expect(escalationTarget(policy({ escalateToId: "lead-1" }), { ownerTeamLeadId: "lead-2" })).toBe("lead-1");
  });

  it("falls back to the owner's team lead", () => {
    expect(escalationTarget(policy(), { ownerTeamLeadId: "lead-2" })).toBe("lead-2");
  });

  it("returns null when neither exists, so the caller must widen", () => {
    // Null is "nobody specific" and the caller notifies every lead. Silently
    // dropping the escalation is how a breach goes unnoticed.
    expect(escalationTarget(policy(), {})).toBeNull();
    expect(escalationTarget(null, {})).toBeNull();
  });
});

describe("newlyBreached", () => {
  const now = new Date("2026-11-11T12:00:00");
  const overdue = { id: "a", slaDueAt: new Date("2026-11-11T11:00:00"), firstResponseAt: null, slaBreachedAt: null, closedAt: null };

  it("finds an overdue lead that has not been stamped", () => {
    expect(newlyBreached([overdue], now).map((l) => l.id)).toEqual(["a"]);
  });

  it("is idempotent — an already stamped lead is not returned again", () => {
    // Running the sweep twice must not escalate twice.
    const stamped = { ...overdue, slaBreachedAt: new Date("2026-11-11T11:05:00") };
    expect(newlyBreached([stamped], now)).toEqual([]);
  });

  it("ignores answered and closed leads", () => {
    expect(newlyBreached([{ ...overdue, firstResponseAt: new Date("2026-11-11T10:30:00") }], now)).toEqual([]);
    expect(newlyBreached([{ ...overdue, closedAt: new Date("2026-11-11T10:30:00") }], now)).toEqual([]);
  });

  it("ignores a lead with no deadline", () => {
    expect(newlyBreached([{ ...overdue, slaDueAt: null }], now)).toEqual([]);
  });

  it("does not breach a lead that is merely due soon", () => {
    const soon = { ...overdue, slaDueAt: new Date("2026-11-11T12:10:00") };
    expect(newlyBreached([soon], now)).toEqual([]);
  });

  it("breaches exactly on the deadline, not a tick after", () => {
    const exact = { ...overdue, slaDueAt: now };
    expect(newlyBreached([exact], now).map((l) => l.id)).toEqual(["a"]);
  });
});
