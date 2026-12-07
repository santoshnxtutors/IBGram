import { describe, expect, it } from "vitest";

/**
 * The volume guard.
 *
 * This file is the gate on the whole notification chunk, because every failure
 * it covers is one that only shows up in production and only shows up late:
 *
 *   - a ceiling that is off by one sends a sixth email to somebody who should
 *     have had five, which nobody notices until SES counts the complaints;
 *   - a kill switch that halts transactional mail locks people out of their
 *     own accounts, so it becomes a switch nobody dares throw — useless at the
 *     exact moment it is needed;
 *   - a suppression list that only binds marketing mail keeps sending receipts
 *     to a mailbox that does not exist, which is the specific behaviour that
 *     put this project in the SES sandbox once already;
 *   - an unknown event type reading as transactional turns a typo in a rule
 *     into an unthrottled send path.
 *
 * The guard is a pure function of numbers for this reason: the boundaries can
 * be checked exhaustively, with no database and no mail server.
 */

import {
  effectiveChannels,
  guard,
  isTransactional,
  GLOBAL_HOURLY,
  GUARD_REFUSAL_STATUS,
  PER_RECIPIENT_DAILY,
  PER_RECIPIENT_HOURLY,
  TRANSACTIONAL_HEADROOM_HOURLY,
  type GuardInput,
} from "../types";

/** A non-transactional event, so the ceilings apply. */
const MARKETING = "demo.requested";
/** A transactional one: exempt from the ceilings and the kill switch. */
const RECEIPT = "payment.succeeded";

function ask(overrides: Partial<GuardInput> = {}): GuardInput {
  return {
    eventType: MARKETING,
    address: "a@example.com",
    killSwitchOn: false,
    suppressed: false,
    sentToThisAddressLastHour: 0,
    sentToThisAddressLastDay: 0,
    sentGloballyLastHour: 0,
    minutesSinceRuleLastSent: null,
    ruleThrottleMinutes: 0,
    ...overrides,
  };
}

describe("the per-recipient hourly ceiling", () => {
  it("is five an hour, checked at the boundary", () => {
    expect(PER_RECIPIENT_HOURLY).toBe(5);

    // Four already sent: the fifth is allowed.
    expect(guard(ask({ sentToThisAddressLastHour: 4 })).allow).toBe(true);

    // Five already sent: the sixth is not. `>=`, not `>`.
    const atLimit = guard(ask({ sentToThisAddressLastHour: 5 }));
    expect(atLimit.allow).toBe(false);
    expect(atLimit.allow === false && atLimit.reason).toBe("per-recipient-hourly");

    // And it stays refused past the limit rather than wrapping.
    const over = guard(ask({ sentToThisAddressLastHour: 6 }));
    expect(over.allow).toBe(false);
    expect(over.allow === false && over.reason).toBe("per-recipient-hourly");
  });

  it("records a throttled message rather than dropping it", () => {
    expect(GUARD_REFUSAL_STATUS["per-recipient-hourly"]).toBe("throttled");
  });

  it("does not apply to transactional mail", () => {
    // A family buying three packages in an hour gets three receipts.
    expect(guard(ask({ eventType: RECEIPT, sentToThisAddressLastHour: 99 })).allow).toBe(true);
  });
});

describe("the per-recipient daily ceiling", () => {
  it("is fifteen a day, checked at the boundary", () => {
    expect(PER_RECIPIENT_DAILY).toBe(15);

    expect(guard(ask({ sentToThisAddressLastDay: 14 })).allow).toBe(true);

    const atLimit = guard(ask({ sentToThisAddressLastDay: 15 }));
    expect(atLimit.allow).toBe(false);
    expect(atLimit.allow === false && atLimit.reason).toBe("per-recipient-daily");

    const over = guard(ask({ sentToThisAddressLastDay: 16 }));
    expect(over.allow).toBe(false);
    expect(over.allow === false && over.reason).toBe("per-recipient-daily");
  });

  it("is reported as the hourly limit when both are crossed", () => {
    // The hourly one is the shorter leash and the more useful explanation.
    const both = guard(ask({ sentToThisAddressLastHour: 9, sentToThisAddressLastDay: 20 }));
    expect(both.allow === false && both.reason).toBe("per-recipient-hourly");
  });

  it("does not apply to transactional mail", () => {
    expect(guard(ask({ eventType: RECEIPT, sentToThisAddressLastDay: 99 })).allow).toBe(true);
  });
});

describe("the global ceiling", () => {
  it("queues rather than drops", () => {
    expect(GLOBAL_HOURLY).toBe(500);

    expect(guard(ask({ sentGloballyLastHour: GLOBAL_HOURLY - 1 })).allow).toBe(true);

    const atCap = guard(ask({ sentGloballyLastHour: GLOBAL_HOURLY }));
    expect(atCap.allow).toBe(false);
    expect(atCap.allow === false && atCap.reason).toBe("global-hourly");

    // The status is the whole point: queued, not failed and not dropped.
    expect(GUARD_REFUSAL_STATUS["global-hourly"]).toBe("queued");
  });

  it("leaves a receipt room after other mail has spent the hour", () => {
    // A busy hour of chat nudges filled the cap that receipts were counted
    // against, and every receipt after it was queued and never sent.
    expect(guard(ask({ sentGloballyLastHour: GLOBAL_HOURLY })).allow).toBe(false);
    expect(guard(ask({ eventType: RECEIPT, sentGloballyLastHour: GLOBAL_HOURLY })).allow).toBe(true);
  });

  it("binds transactional mail too, at its own ceiling", () => {
    // Crossing the global cap means something is looping. Exempting receipts
    // outright would let the loop be the thing that sends them.
    const ceiling = GLOBAL_HOURLY + TRANSACTIONAL_HEADROOM_HOURLY;
    expect(guard(ask({ eventType: RECEIPT, sentGloballyLastHour: ceiling - 1 })).allow).toBe(true);
    const atCap = guard(ask({ eventType: RECEIPT, sentGloballyLastHour: ceiling }));
    expect(atCap.allow === false && atCap.reason).toBe("global-hourly");
  });
});

describe("the kill switch", () => {
  it("halts non-transactional email", () => {
    const halted = guard(ask({ killSwitchOn: true }));
    expect(halted.allow).toBe(false);
    expect(halted.allow === false && halted.reason).toBe("kill-switch");
    expect(GUARD_REFUSAL_STATUS["kill-switch"]).toBe("suppressed");
  });

  it("does NOT halt transactional email", () => {
    // Somebody who cannot receive a password reset cannot use the site.
    expect(guard(ask({ eventType: RECEIPT, killSwitchOn: true })).allow).toBe(true);
  });
});

describe("the suppression list", () => {
  it("binds even transactional mail", () => {
    const refused = guard(ask({ eventType: RECEIPT, suppressed: true }));
    expect(refused.allow).toBe(false);
    expect(refused.allow === false && refused.reason).toBe("suppressed");
  });

  it("outranks the kill switch, so the reason names the real cause", () => {
    const refused = guard(ask({ suppressed: true, killSwitchOn: true }));
    expect(refused.allow === false && refused.reason).toBe("suppressed");
  });

  it("is checked after the address itself", () => {
    const refused = guard(ask({ address: "   ", suppressed: true }));
    expect(refused.allow === false && refused.reason).toBe("no-address");
  });
});

describe("the per-rule throttle", () => {
  it("is off at zero", () => {
    expect(guard(ask({ ruleThrottleMinutes: 0, minutesSinceRuleLastSent: 0 })).allow).toBe(true);
  });

  it("refuses inside the gap and allows outside it", () => {
    expect(guard(ask({ ruleThrottleMinutes: 60, minutesSinceRuleLastSent: 59 })).allow).toBe(false);
    expect(guard(ask({ ruleThrottleMinutes: 60, minutesSinceRuleLastSent: 60 })).allow).toBe(true);
  });

  it("applies to transactional mail, because somebody set it deliberately", () => {
    const refused = guard(ask({ eventType: RECEIPT, ruleThrottleMinutes: 30, minutesSinceRuleLastSent: 1 }));
    expect(refused.allow === false && refused.reason).toBe("rule-throttle");
  });

  it("allows a rule that has never sent to this address", () => {
    expect(guard(ask({ ruleThrottleMinutes: 60, minutesSinceRuleLastSent: null })).allow).toBe(true);
  });
});

describe("isTransactional", () => {
  it("is false for an unknown event type", () => {
    // Defaulting an unknown event to exempt would turn a typo in a rule into
    // an unthrottled send path, which is the mistake the guard exists for.
    expect(isTransactional("payment.suceeded")).toBe(false);
    expect(isTransactional("")).toBe(false);
    expect(isTransactional("nonsense")).toBe(false);
  });

  it("is true only for the events declared transactional", () => {
    expect(isTransactional("payment.succeeded")).toBe(true);
    expect(isTransactional("user.verification")).toBe(true);
    expect(isTransactional("demo.requested")).toBe(false);
    expect(isTransactional("broadcast.sent")).toBe(false);
  });

  it("means an unknown event type is still subject to the ceilings", () => {
    const refused = guard(ask({ eventType: "payment.suceeded", sentToThisAddressLastHour: 5 }));
    expect(refused.allow === false && refused.reason).toBe("per-recipient-hourly");
  });
});

describe("effectiveChannels", () => {
  const rule = ["inapp", "email"];

  it("follows the rule when the recipient has no preference", () => {
    expect(
      effectiveChannels({ ruleChannels: rule, preferenceChannels: undefined, priority: "normal" }),
    ).toEqual(["inapp", "email"]);
  });

  it("treats a preference that exists as the answer", () => {
    expect(
      effectiveChannels({ ruleChannels: rule, preferenceChannels: ["inapp"], priority: "normal" }),
    ).toEqual(["inapp"]);
  });

  it("treats an empty preference as an opt-out, not as 'no preference'", () => {
    // `undefined` versus `[]` is the load-bearing distinction: reading an
    // explicit opt-out as absent would re-enable email for everybody who had
    // switched it off.
    expect(effectiveChannels({ ruleChannels: rule, preferenceChannels: [], priority: "normal" })).toEqual([]);
  });

  it("drops channel names it does not recognise", () => {
    expect(
      effectiveChannels({ ruleChannels: ["email", "sms", "pigeon"], preferenceChannels: undefined, priority: "normal" }),
    ).toEqual(["email"]);
  });

  it("lets urgent break a digest", () => {
    const channels = effectiveChannels({
      ruleChannels: ["digest"],
      preferenceChannels: undefined,
      priority: "urgent",
    });
    expect(channels).not.toContain("digest");
    expect(channels).toContain("email");
    expect(channels).toContain("inapp");
  });

  it("lets urgent break a digest the recipient chose", () => {
    const channels = effectiveChannels({
      ruleChannels: rule,
      preferenceChannels: ["digest"],
      priority: "urgent",
    });
    expect(channels).not.toContain("digest");
    expect(channels).toContain("email");
  });

  it("does NOT let urgent override an opt-out", () => {
    // Somebody who switched email off did not consent to receiving it when we
    // decide it is important.
    expect(effectiveChannels({ ruleChannels: rule, preferenceChannels: [], priority: "urgent" })).toEqual([]);
  });

  it("leaves a non-digest preference alone when urgent", () => {
    expect(
      effectiveChannels({ ruleChannels: rule, preferenceChannels: ["inapp"], priority: "urgent" }),
    ).toEqual(["inapp"]);
  });
});
