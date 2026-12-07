import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The new-device sign-in alert.
 *
 * Two kinds of failure are covered here, and neither one is visible in
 * development:
 *
 *   - **It fires when it should not.** The check runs on a server render, not
 *     at the moment the backend writes the session row, so a missing freshness
 *     window would read every long-standing session as a new device and email
 *     the whole user base on the first render after a deploy. Browser updates
 *     and a changing IP address are the same hazard at a smaller scale: both
 *     happen constantly, and an alert that fires on them is one people filter.
 *   - **It fires at the wrong people.** `resolveAudience` narrows to named
 *     users only when the payload names some. A dispatch without a user id
 *     turns a rule for the `student` audience into one email to every student
 *     on the platform, and this event is `transactional`, so neither the
 *     per-recipient ceiling nor the kill switch would hold it back.
 *
 * The decision is a pure function of a user-agent and some rows for that
 * reason — the boundaries can be checked with no database at all — and the
 * dispatch is checked separately against a stubbed one.
 */

import { describeDevice, newDeviceSignIn, SIGN_IN_GRACE_MS, type DeviceSession } from "../new-device";
import { alertOnNewDevice } from "../server";

const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const CHROME_WINDOWS_NEWER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
const EDGE_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

const NOW = new Date("2026-11-30T09:00:00.000Z");

function session(overrides: Partial<DeviceSession> = {}): DeviceSession {
  return {
    id: "sess_current",
    userAgent: CHROME_WINDOWS,
    createdAt: new Date(NOW.getTime() - 5_000),
    ...overrides,
  };
}

describe("describing a device", () => {
  it("is the platform and the browser, matching the device list's wording", () => {
    // The signed-in device list shows exactly these two facts. An alert that
    // describes a device differently from the list the person then opens is an
    // alert they cannot act on.
    expect(describeDevice(CHROME_WINDOWS)).toBe("Windows · Chrome");
    expect(describeDevice(SAFARI_IPHONE)).toBe("iPhone or iPad · Safari");
  });

  it("does not file Edge as Chrome", () => {
    // Edge's user-agent contains the word Chrome, so the order of the patterns
    // is load-bearing. Getting this wrong is a silent wrong answer: every Edge
    // sign-in would merge with the user's Chrome device and never alert.
    expect(describeDevice(EDGE_WINDOWS)).toBe("Windows · Edge");
  });

  it("says so rather than guessing when there is no user-agent", () => {
    expect(describeDevice(null)).toBe("Unknown device");
    expect(describeDevice("   ")).toBe("Unknown device");
  });
});

describe("deciding that a sign-in is from a new device", () => {
  it("alerts on a device with no earlier sign-in, and names the session row", () => {
    const answer = newDeviceSignIn({ userAgent: CHROME_WINDOWS, sessions: [session()], now: NOW });

    expect(answer?.device).toBe("Windows · Chrome");
    // The session id is what makes the alert idempotent: it is the key the
    // `EventLog` row is written under, so one sign-in alerts once however many
    // times a page re-renders inside the grace window.
    expect(answer?.sessionId).toBe("sess_current");
  });

  it("stays silent when the account has signed in from this device before", () => {
    const answer = newDeviceSignIn({
      userAgent: CHROME_WINDOWS,
      sessions: [
        session(),
        session({ id: "sess_old", createdAt: new Date("2026-05-01T09:00:00.000Z") }),
      ],
      now: NOW,
    });

    expect(answer).toBeNull();
  });

  it("counts a signed-out device as one the account has used", () => {
    // The caller passes revoked and expired rows deliberately. A laptop signed
    // out last month is still a laptop this account owns, and treating those
    // rows as absent would alert somebody every time they came back to it.
    const answer = newDeviceSignIn({
      userAgent: CHROME_WINDOWS,
      sessions: [session(), session({ id: "sess_revoked", createdAt: new Date("2026-01-02T09:00:00.000Z") })],
      now: NOW,
    });

    expect(answer).toBeNull();
  });

  it("does not treat a browser update as a new device", () => {
    // Chrome ships a major version every few weeks. Comparing whole
    // user-agent strings would email every user on the platform roughly
    // monthly, which is how an alert stops being read.
    const answer = newDeviceSignIn({
      userAgent: CHROME_WINDOWS_NEWER,
      sessions: [
        session({ id: "sess_new", userAgent: CHROME_WINDOWS_NEWER }),
        session({ id: "sess_old", userAgent: CHROME_WINDOWS, createdAt: new Date("2026-09-01T09:00:00.000Z") }),
      ],
      now: NOW,
    });

    expect(answer).toBeNull();
  });

  it("alerts on a genuinely different device even though one is known", () => {
    const answer = newDeviceSignIn({
      userAgent: SAFARI_IPHONE,
      sessions: [
        session({ id: "sess_phone", userAgent: SAFARI_IPHONE }),
        session({ id: "sess_laptop", userAgent: CHROME_WINDOWS, createdAt: new Date("2026-09-01T09:00:00.000Z") }),
      ],
      now: NOW,
    });

    expect(answer?.sessionId).toBe("sess_phone");
    expect(answer?.device).toBe("iPhone or iPad · Safari");
  });

  it("stays silent on a session established before the grace window", () => {
    // This is the case that would email everybody at once. The check runs on a
    // render, so on the first render after this code ships every existing
    // session looks like a device with no earlier sign-in. Only the window
    // separates "signed in a moment ago" from "has been signed in for weeks".
    const stale = session({ createdAt: new Date(NOW.getTime() - SIGN_IN_GRACE_MS - 1_000) });

    expect(newDeviceSignIn({ userAgent: CHROME_WINDOWS, sessions: [stale], now: NOW })).toBeNull();
  });

  it("still alerts at the edge of the grace window", () => {
    const edge = session({ createdAt: new Date(NOW.getTime() - SIGN_IN_GRACE_MS) });

    expect(newDeviceSignIn({ userAgent: CHROME_WINDOWS, sessions: [edge], now: NOW })?.sessionId).toBe("sess_current");
  });

  it("stays silent when the request carries no user-agent", () => {
    // Two devices that cannot be told apart are not evidence of a new one.
    expect(newDeviceSignIn({ userAgent: null, sessions: [session()], now: NOW })).toBeNull();
  });

  it("ignores stored rows with no user-agent instead of matching them to anything", () => {
    // One blank row would otherwise silence the alert for every browser the
    // parser cannot name, since both would describe as "Unknown device".
    const unknown = "Mozilla/5.0 (compatible; SomeNewThing/1.0)";
    const answer = newDeviceSignIn({
      userAgent: unknown,
      sessions: [session({ id: "sess_odd", userAgent: unknown }), session({ id: "sess_blank", userAgent: null })],
      now: NOW,
    });

    expect(answer?.sessionId).toBe("sess_odd");
  });

  it("stays silent when no session row matches the device in hand", () => {
    // There would be nothing to key the alert on, so it would be re-sent on
    // every render for as long as the window lasted.
    const answer = newDeviceSignIn({
      userAgent: SAFARI_IPHONE,
      sessions: [session({ userAgent: CHROME_WINDOWS })],
      now: NOW,
    });

    expect(answer).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* The dispatch                                                               */
/* -------------------------------------------------------------------------- */

const db = vi.hoisted(() => ({
  session: { findMany: vi.fn() },
  eventLog: { findFirst: vi.fn() },
}));
// Typed with a parameter so the assertions below can read what was passed:
// a zero-argument `vi.fn` makes `mock.calls[0][0]` a type error rather than a
// value, and `toHaveBeenCalledWith` an arity error.
const pipeline = vi.hoisted(() => ({
  recordEvent: vi.fn<(input: unknown) => Promise<{ id: string }>>(async () => ({ id: "log_1" })),
  dispatchEvent: vi.fn<(event: unknown) => Promise<unknown>>(async () => ({ emails: 1, error: null })),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/notifications/event", () => pipeline);
vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ toString: () => "" }),
}));

describe("raising the event", () => {
  // `alertOnNewDevice` reads the real clock, and the fixtures are pinned to
  // NOW: without this every test here went silent 15 minutes after NOW.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    pipeline.recordEvent.mockResolvedValue({ id: "log_1" });
    db.eventLog.findFirst.mockResolvedValue(null);
    db.session.findMany.mockResolvedValue([session()]);
  });
  afterEach(() => vi.useRealTimers());

  it("names the signed-in user in the payload", async () => {
    await alertOnNewDevice({
      userId: "user_named",
      accountType: "student",
      userAgent: CHROME_WINDOWS,
      ipAddress: "49.36.1.1",
    });

    // The single most expensive mistake available here. `resolveAudience`
    // narrows to named users only when the payload names some, so a dispatch
    // without an id makes a rule for the `student` audience email every
    // student on the platform — and this event is transactional, so the
    // ceilings and the kill switch would not stop it.
    const dispatched = pipeline.dispatchEvent.mock.calls[0]?.[0] as { payload: Record<string, string> };
    expect(dispatched.payload.userId).toBe("user_named");
    expect(dispatched.payload.device).toBe("Windows · Chrome");
    expect(dispatched.payload.body).toContain("49.36.1.1");
  });

  it("keys the event to the session row so the same sign-in alerts once", async () => {
    await alertOnNewDevice({
      userId: "user_keyed",
      accountType: "student",
      userAgent: CHROME_WINDOWS,
      ipAddress: null,
    });

    expect(pipeline.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "auth.new_device", subjectType: "Session", subjectId: "sess_current" }),
    );
  });

  it("sends nothing when this session has already been reported", async () => {
    // Without this the alert would go again on the next render inside the
    // grace window, and again after every deploy, because the in-process memo
    // is a cost optimisation and not a record of what was sent.
    db.eventLog.findFirst.mockResolvedValue({ id: "log_existing" });

    await alertOnNewDevice({
      userId: "user_repeat",
      accountType: "tutor",
      userAgent: CHROME_WINDOWS,
      ipAddress: null,
    });

    expect(pipeline.dispatchEvent).not.toHaveBeenCalled();
  });

  it("links tutors at their device list and nobody else at a page that does not exist", async () => {
    await alertOnNewDevice({ userId: "user_t", accountType: "tutor", userAgent: CHROME_WINDOWS, ipAddress: null });
    const toTutor = pipeline.dispatchEvent.mock.calls[0]?.[0] as { payload: Record<string, string> };
    expect(toTutor.payload.href).toBe("/tutor/policy");

    pipeline.dispatchEvent.mockClear();
    await alertOnNewDevice({ userId: "user_s", accountType: "student", userAgent: CHROME_WINDOWS, ipAddress: null });
    const toStudent = pipeline.dispatchEvent.mock.calls[0]?.[0] as { payload: Record<string, string> };
    expect(toStudent.payload.href).toBeUndefined();
  });

  it("swallows a database failure rather than breaking the page it renders on", async () => {
    // This runs inside somebody's dashboard render. A page must not fail
    // because the notification leg did.
    db.session.findMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      alertOnNewDevice({ userId: "user_broken", accountType: "tutor", userAgent: CHROME_WINDOWS, ipAddress: null }),
    ).resolves.toBeUndefined();
    expect(pipeline.dispatchEvent).not.toHaveBeenCalled();

    quiet.mockRestore();
  });
});
