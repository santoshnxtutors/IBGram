// @vitest-environment node
/**
 * Breakout rooms: the naming, the split, the timer, the recall — and the one
 * that matters most, **token scope**.
 *
 * `livekit-server-sdk` is a Node library. Under this repo's default jsdom
 * environment its signing path resolves a browser build and `toJwt()` fails
 * with "payload must be an instance of Uint8Array", so this file runs where
 * the code runs.
 *
 * The provider is mocked only to remove the network: `issueToken` is the REAL
 * signing path, because a token is the only thing that actually decides who
 * gets into which room. `tokens.test.ts` asserts a token for room A must not
 * admit anybody to room B; the breakout feature multiplies the number of rooms
 * by four, so the same rule is asserted here against a derived name.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PRO } from "@/lib/tutor/subscription";

import {
  BREAKOUTS_CLOSED,
  DEFAULT_BREAKOUT_MINUTES,
  MAX_BREAKOUT_MINUTES,
  MAX_GROUPS,
  MIN_BREAKOUT_MINUTES,
  MIN_GROUPS,
  MIN_PARTICIPANTS_FOR_BREAKOUTS,
  breakoutEndsAt,
  breakoutRoomId,
  canOfferBreakouts,
  clampGroups,
  clampMinutes,
  foldBreakouts,
  formatRemaining,
  isBreakoutIndex,
  planAssignments,
  remainingSeconds,
  viewFor,
} from "../breakout";
import { providerRoomName } from "../provider";
import { claimsFor, type JoinGrant, tokenIsUsable } from "../tokens";

const ENV = {
  LIVEKIT_URL: "wss://ibgram-test.livekit.cloud",
  LIVEKIT_API_KEY: "APItestkey123",
  LIVEKIT_API_SECRET: "a-secret-long-enough-to-sign-with-0123456789",
};
Object.assign(process.env, ENV);

const hoisted = vi.hoisted(() => ({ ended: [] as string[] }));

/**
 * The provider, minus the network.
 *
 * `ensureRoom` would POST to LiveKit's REST API. `issueToken` would not — it
 * signs locally — so it is kept exactly as it is. A stubbed `issueToken` would
 * turn the scope test below into a test of the stub.
 */
// Admission is its own gate with its own tests (admission.test.ts); every seat here is in.
vi.mock("@/lib/studio/admission", () => ({ admittedTo: vi.fn(async () => true) }));
vi.mock("@/lib/studio/provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../provider")>();
  return {
    ...actual,
    getProvider: () => {
      const real = actual.getProvider(ENV);
      return {
        ensureRoom: async (roomId: string) => ({
          providerRoomId: actual.providerRoomName(roomId),
        }),
        issueToken: real.issueToken,
        removeParticipant: async () => undefined,
        endRoom: async (providerRoomId: string) => {
          hoisted.ended.push(providerRoomId);
        },
      };
    },
  };
});

type Row = { id: string; roomId: string; kind: string; payload: unknown; at: Date };

const db = {
  user: null as { id: string } | null,
  participants: [] as Array<{ roomId: string; userId: string; role: string; invisible: boolean; removed?: boolean }>,
  events: [] as Row[],
  roomStatus: "live",
};

/**
 * "Now", to the whole second — NOT a fixed calendar instant.
 *
 * This was `new Date("2026-11-14T10:00:00.000Z").getTime()`, and it rotted the
 * same day it was written: breakout tokens are minted through the real
 * `issueToken`, which measures a claim's life against `Date.now()`. Once the
 * wall clock passed 10:00 every token here was born expired and seven tests
 * failed with "This join link has expired".
 *
 * Truncated to the second so it is stable across the whole run.
 */
const BASE = Math.floor(Date.now() / 1000) * 1000;
let sequence = 0;

function record(data: { roomId: string; kind: string; payload?: unknown }) {
  sequence += 1;
  db.events.push({
    id: `event-${sequence}`,
    roomId: data.roomId,
    kind: data.kind,
    payload: data.payload ?? {},
    // A distinct, increasing timestamp: `breakoutStateOf` reads newest-first
    // and reverses, so two events in the same millisecond could fold in
    // either order and the test would be flaky rather than wrong.
    at: new Date(BASE + sequence * 1_000),
  });
}

const txStub = { studioEvent: { create: vi.fn(async (args: { data: never }) => record(args.data)) } };

vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: { findUnique: vi.fn(async () => ({ status: db.roomStatus })) },
    studioParticipant: {
      findUnique: vi.fn(async (args: { where: { roomId_userId: { roomId: string; userId: string } } }) => {
        const { roomId, userId } = args.where.roomId_userId;
        return db.participants.find((p) => p.roomId === roomId && p.userId === userId) ?? null;
      }),
      findMany: vi.fn(async () => db.participants),
    },
    studioEvent: {
      findMany: vi.fn(async (args: { where: { kind?: { in?: string[] } } }) => {
        const kinds = args.where.kind?.in ?? [];
        return db.events
          .filter((row) => kinds.includes(row.kind))
          .sort((a, b) => b.at.getTime() - a.at.getTime());
      }),
      create: vi.fn(async (args: { data: never }) => record(args.data)),
    },
    $transaction: vi.fn(async (fn: (tx: typeof txStub) => Promise<unknown>) => fn(txStub)),
  },
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => db.user) }));

/**
 * This suite is not about billing — so the caller is simply on Pro.
 *
 * `paper-actions.ts` / `ops-actions.ts` now ask `loadEntitlement` whether the
 * tutor may see a markscheme or open a breakout. Without this mock that loader
 * reads `prisma.tutorSubscription`, which the stub below does not implement,
 * fails closed to the FREE plan exactly as designed, and every action under
 * test refuses — turning a correct paywall into seven mystery failures in a
 * file that has nothing to say about payment.
 *
 * Mocked at the loader rather than by adding a subscription row to the prisma
 * stub, so this file states its assumption in one line instead of hiding it in
 * fixture data. The paywall itself is covered by
 * `src/lib/tutor/__tests__/gates.test.ts`.
 */
vi.mock("@/app/(dashboard)/tutor/_lib/subscription-data", () => ({
  loadEntitlement: async () => ({
    plan: "pro",
    definition: PRO,
    source: "paid",
    renewsOn: null,
    inGrace: false,
    endingAt: null,
  }),
  loadSubscriptionRow: async () => null,
  countTemplates: async () => 0,
  countResources: async () => 0,
}));

/**
 * …and a tutor scope to hand it, because `planOf()` asks for one FIRST.
 *
 * `tutorScope()` reads `getServerUser()` and then `prisma.tutor.findFirst`.
 * Neither this file's user fixture (no `accountType`) nor its prisma stub (no
 * `tutor` delegate) satisfies it, so it returns null, `planOf` falls back to
 * the free plan and the entitlement mock above is never consulted. Mocking the
 * loader alone looks right and does nothing — the refusal happens one call
 * earlier.
 */
vi.mock("@/app/(dashboard)/tutor/_lib/t3-data", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  tutorScope: async () => ({
    tutorId: "tutor-1",
    userId: "tutor-user",
    displayName: "Sandbox Tutor",
    timezone: "Asia/Kolkata",
    currency: "INR",
    hourlyRate: "2500.00",
  }),
}));

const {
  breakoutStateAction,
  joinBreakoutAction,
  openBreakoutsAction,
  recallBreakoutsAction,
} = await import("@/app/(dashboard)/studio/[sessionId]/ops-actions");

function decode(jwt: string): { sub?: string; video?: { room?: string; canPublish?: boolean; roomAdmin?: boolean } } {
  const [, body] = jwt.split(".");
  if (!body) throw new Error("not a JWT");
  return JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
}

/** A tutor and two students: the smallest class a breakout means anything in. */
function groupClass() {
  db.participants = [
    { roomId: "room-1", userId: "tutor-1", role: "tutor", invisible: false },
    { roomId: "room-1", userId: "student-1", role: "student", invisible: false },
    { roomId: "room-1", userId: "student-2", role: "student", invisible: false },
  ];
}

function signIn(userId: string) {
  db.user = { id: userId };
}

beforeEach(() => {
  db.user = null;
  db.participants = [];
  db.events = [];
  db.roomStatus = "live";
  sequence = 0;
  hoisted.ended.length = 0;
});

/* ------------------------------------------------------------------ naming */

describe("the room name", () => {
  it("is the parent's name with the group on the end — one scheme, not two", () => {
    const id = breakoutRoomId("room-abc", 1);
    expect(id).toBe("room-abc-b1");
    expect(providerRoomName(id!)).toBe("ibgram-room-abc-b1");
    // Exactly `providerRoomName(parent) + "-b1"`, so there is no second
    // spelling that a reconnect could land on.
    expect(providerRoomName(id!)).toBe(`${providerRoomName("room-abc")}-b1`);
  });

  it("is a function of the parent and the group, so a reconnect lands in the same place", () => {
    expect(breakoutRoomId("room-abc", 2)).toBe(breakoutRoomId("room-abc", 2));
    expect(breakoutRoomId("room-abc", 2)).not.toBe(breakoutRoomId("room-abc", 3));
  });

  it("refuses an index that is not a group, rather than inventing a room", () => {
    for (const index of [0, -1, MAX_GROUPS + 1, 1.5, NaN]) {
      expect(breakoutRoomId("room-abc", index)).toBeNull();
    }
    expect(breakoutRoomId("", 1)).toBeNull();
    expect(isBreakoutIndex("1")).toBe(false);
    expect(isBreakoutIndex(1)).toBe(true);
  });
});

/* ------------------------------------------------------------- token scope */

describe("token scope", () => {
  const grantFor = (roomId: string): JoinGrant => ({
    roomId,
    userId: "student-1",
    role: "student",
    ttlSeconds: 300,
    canPublish: true,
    canModerate: false,
    invisible: false,
  });

  it("mints a breakout token the main room will NOT accept", async () => {
    /**
     * The rule this file exists for.
     *
     * A breakout multiplies the rooms in a class by four. If a breakout token
     * were accepted on the parent room, a student sent to group 2 would hold a
     * key to the lesson they were just taken out of — and, since the name is
     * derived, to anybody else's group too. LiveKit binds a token to one room
     * name, and the derived name is a different name. That is the whole
     * mechanism; there is no check of ours to get wrong.
     */
    const id = breakoutRoomId("room-1", 2)!;
    const grant = grantFor(id);
    const claims = claimsFor(grant, new Date(BASE));
    const { getProvider } = await import("@/lib/studio/provider");
    const payload = decode(await getProvider().issueToken(grant, claims));

    expect(payload.video?.room).toBe("ibgram-room-1-b2");
    expect(payload.video?.room).not.toBe(providerRoomName("room-1"));

    // And our own pre-flight check agrees, so an expired or misrouted token
    // is refused with a sentence rather than an opaque provider error.
    expect(tokenIsUsable(claims, id, new Date(BASE))).toBe(true);
    expect(tokenIsUsable(claims, "room-1", new Date(BASE))).toBe(false);
    expect(tokenIsUsable(claims, breakoutRoomId("room-1", 1)!, new Date(BASE))).toBe(false);
  });

  it("mints a main-room token no breakout will accept either", async () => {
    const grant = grantFor("room-1");
    const claims = claimsFor(grant, new Date(BASE));
    const { getProvider } = await import("@/lib/studio/provider");
    const payload = decode(await getProvider().issueToken(grant, claims));

    expect(payload.video?.room).toBe("ibgram-room-1");
    expect(tokenIsUsable(claims, breakoutRoomId("room-1", 1)!, new Date(BASE))).toBe(false);
  });
});

/* ------------------------------------------------------------------- rules */

describe("when breakouts are worth offering", () => {
  it("needs three people — a room of two has nothing to break out of", () => {
    expect(MIN_PARTICIPANTS_FOR_BREAKOUTS).toBe(3);
    for (const count of [0, 1, 2]) expect(canOfferBreakouts(count)).toBe(false);
    for (const count of [3, 4, 9]) expect(canOfferBreakouts(count)).toBe(true);
    expect(canOfferBreakouts(NaN)).toBe(false);
  });

  it("clamps the group count and the length instead of refusing a slider", () => {
    expect(clampGroups(3)).toBe(3);
    expect(clampGroups(1)).toBe(MIN_GROUPS);
    expect(clampGroups(99)).toBe(MAX_GROUPS);
    expect(clampGroups("nonsense")).toBe(MIN_GROUPS);
    expect(clampGroups(undefined)).toBe(MIN_GROUPS);

    expect(clampMinutes(10)).toBe(10);
    expect(clampMinutes(0)).toBe(MIN_BREAKOUT_MINUTES);
    expect(clampMinutes(600)).toBe(MAX_BREAKOUT_MINUTES);
    expect(clampMinutes(null)).toBe(DEFAULT_BREAKOUT_MINUTES);
  });
});

describe("the split", () => {
  it("is round robin, so an odd class is 2/2/1 rather than one person alone", () => {
    const plan = planAssignments(["a", "b", "c", "d", "e"], 2);
    expect([...plan.values()]).toEqual([1, 2, 1, 2, 1]);
  });

  it("is deterministic, so reopening after a disconnect gives the same groups", () => {
    const first = planAssignments(["a", "b", "c"], 3);
    const second = planAssignments(["a", "b", "c"], 3);
    expect([...first.entries()]).toEqual([...second.entries()]);
  });

  it("ignores a duplicate or empty id rather than leaving a gap in a group", () => {
    const plan = planAssignments(["a", "a", "", "b"], 2);
    expect([...plan.entries()]).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("is empty for an empty roster", () => {
    expect(planAssignments([], 2).size).toBe(0);
  });
});

describe("the timer", () => {
  it("counts down and stops at zero", () => {
    const now = new Date(BASE);
    const ends = breakoutEndsAt(now, 5);
    expect(remainingSeconds(ends, now)).toBe(300);
    expect(remainingSeconds(ends, new Date(BASE + 299_000))).toBe(1);
    expect(remainingSeconds(ends, new Date(BASE + 600_000))).toBe(0);
    expect(remainingSeconds(null, now)).toBe(0);
  });

  it("reads as a clock, because that is how a tutor glances at it", () => {
    expect(formatRemaining(300)).toBe("5:00");
    expect(formatRemaining(245)).toBe("4:05");
    expect(formatRemaining(9)).toBe("0:09");
    expect(formatRemaining(0)).toBe("0:00");
    expect(formatRemaining(-5)).toBe("0:00");
  });
});

describe("folding the event stream", () => {
  const openEvent = (minutes: number, groups = 2, at = new Date(BASE)) => ({
    kind: "breakout.open",
    payload: { groups, minutes, endsAt: breakoutEndsAt(at, minutes).toISOString() },
    at,
  });

  it("opens, assigns, and reports who is where", () => {
    const state = foldBreakouts(
      [
        openEvent(10),
        {
          kind: "breakout.assign",
          payload: { assignments: { "student-1": 1, "student-2": 2 } },
          at: new Date(BASE + 1_000),
        },
      ],
      new Date(BASE + 2_000),
    );
    expect(state.open).toBe(true);
    expect(state.groups).toBe(2);
    expect(state.assignments.get("student-1")).toBe(1);
    expect(state.assignments.get("student-2")).toBe(2);
  });

  it("closes on a recall", () => {
    const state = foldBreakouts(
      [
        openEvent(10),
        { kind: "breakout.assign", payload: { assignments: { "student-1": 1 } }, at: new Date(BASE + 1_000) },
        { kind: "breakout.recall", payload: {}, at: new Date(BASE + 2_000) },
      ],
      new Date(BASE + 3_000),
    );
    expect(state).toEqual(BREAKOUTS_CLOSED);
  });

  it("closes when the timer runs out, even though no recall was ever written", () => {
    /**
     * The failure with a child on the other end of it: the tutor's tab dies
     * mid-breakout, so the recall never gets written, and without this rule
     * the students sit in an unsupervised side room until the provider's own
     * ten-minute timeout.
     */
    const state = foldBreakouts([openEvent(5)], new Date(BASE + 5 * 60_000 + 1));
    expect(state.open).toBe(false);
  });

  it("ignores an assignment that arrives before anything is open", () => {
    const state = foldBreakouts(
      [{ kind: "breakout.assign", payload: { assignments: { "student-1": 1 } }, at: new Date(BASE) }],
      new Date(BASE + 1_000),
    );
    expect(state).toEqual(BREAKOUTS_CLOSED);
  });

  it("ignores an assignment to a group that does not exist", () => {
    const state = foldBreakouts(
      [
        openEvent(10, 2),
        { kind: "breakout.assign", payload: { assignments: { "student-1": 4 } }, at: new Date(BASE + 1_000) },
      ],
      new Date(BASE + 2_000),
    );
    expect(state.assignments.size).toBe(0);
  });

  it("drops a malformed payload rather than throwing mid-lesson", () => {
    for (const payload of [null, "nope", [], { groups: 2 }, { endsAt: "not a date" }]) {
      expect(() => foldBreakouts([{ kind: "breakout.open", payload, at: new Date(BASE) }], new Date(BASE))).not.toThrow();
    }
    expect(foldBreakouts([{ kind: "breakout.open", payload: null, at: new Date(BASE) }], new Date(BASE)).open).toBe(
      false,
    );
  });

  it("starts a second opening from an empty split", () => {
    const state = foldBreakouts(
      [
        openEvent(10, 2),
        { kind: "breakout.assign", payload: { assignments: { "student-1": 2 } }, at: new Date(BASE + 1_000) },
        openEvent(10, 2, new Date(BASE + 2_000)),
      ],
      new Date(BASE + 3_000),
    );
    expect(state.open).toBe(true);
    expect(state.assignments.size).toBe(0);
  });
});

describe("what each person is told", () => {
  it("tells a student their own group and nothing about anybody else's", () => {
    const state = foldBreakouts(
      [
        {
          kind: "breakout.open",
          payload: { groups: 2, minutes: 5, endsAt: new Date(BASE + 300_000).toISOString() },
          at: new Date(BASE),
        },
        {
          kind: "breakout.assign",
          payload: { assignments: { "student-1": 1, "student-2": 2 } },
          at: new Date(BASE + 1_000),
        },
      ],
      new Date(BASE + 2_000),
    );

    const student = viewFor(state, "student-1", "student");
    expect(student.mine).toBe(1);
    expect(student.assignments).toEqual([]);

    const tutor = viewFor(state, "tutor-1", "tutor");
    expect(tutor.mine).toBeNull();
    expect(tutor.assignments).toHaveLength(2);
    expect(tutor.endsAt).toBe(new Date(BASE + 300_000).toISOString());
  });
});

/* ---------------------------------------------------------- server actions */

describe("only the tutor moves people", () => {
  it("opens breakouts, assigns everybody but the tutor, and starts the clock", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });

    expect(db.events.map((row) => row.kind)).toEqual(["breakout.open", "breakout.assign"]);
    const assign = db.events[1].payload as { assignments: Record<string, number> };
    expect(Object.keys(assign.assignments).sort()).toEqual(["student-1", "student-2"]);
    // The tutor visits groups; they are not put in one.
    expect(assign.assignments["tutor-1"]).toBeUndefined();

    const view = await breakoutStateAction({ roomId: "room-1" });
    expect(view?.open).toBe(true);
    expect(view?.groups).toBe(2);
  });

  it("writes nothing when a student asks for breakouts", async () => {
    groupClass();
    signIn("student-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });
    expect(db.events).toEqual([]);
  });

  it("writes nothing when a stranger asks", async () => {
    groupClass();
    signIn("nobody");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });
    await recallBreakoutsAction({ roomId: "room-1" });
    expect(db.events).toEqual([]);
  });

  it("refuses to split a room of two", async () => {
    db.participants = [
      { roomId: "room-1", userId: "tutor-1", role: "tutor", invisible: false },
      { roomId: "room-1", userId: "student-1", role: "student", invisible: false },
    ];
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });
    expect(db.events).toEqual([]);
  });

  it("recalls everybody, and ends the provider rooms so a frozen tab cannot stay behind", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });
    await recallBreakoutsAction({ roomId: "room-1" });

    expect(db.events.map((row) => row.kind)).toContain("breakout.recall");
    expect(hoisted.ended).toEqual(["ibgram-room-1-b1", "ibgram-room-1-b2"]);
    expect((await breakoutStateAction({ roomId: "room-1" }))?.open).toBe(false);
  });

  it("deals nobody into new groups when pressed again while a split runs, and splits again after a recall", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });
    await openBreakoutsAction({ roomId: "room-1", groups: 3, minutes: 15 });
    expect(db.events.map((row) => row.kind)).toEqual(["breakout.open", "breakout.assign"]);

    await recallBreakoutsAction({ roomId: "room-1" });
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });
    expect(db.events.map((row) => row.kind).slice(2)).toEqual(["breakout.recall", "breakout.open", "breakout.assign"]);
  });

  it("will not let a student recall the class", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });

    signIn("student-1");
    await recallBreakoutsAction({ roomId: "room-1" });
    expect(db.events.map((row) => row.kind)).not.toContain("breakout.recall");
    expect(hoisted.ended).toEqual([]);
  });
});

describe("joining a breakout", () => {
  it("gives a student a token for the group they were assigned, scoped to it alone", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });

    signIn("student-2");
    const entry = await joinBreakoutAction({ roomId: "room-1" });
    expect(entry).not.toBeNull();
    const payload = decode(entry!.token);
    expect(payload.sub).toBe("student-2");
    expect(payload.video?.room).toBe("ibgram-room-1-b2");
    expect(payload.video?.room).not.toBe(providerRoomName("room-1"));
    expect(entry!.providerRoomId).toBe("ibgram-room-1-b2");
  });

  it("ignores a group a student names for themselves", async () => {
    /**
     * "A student cannot move themselves." The index argument exists for the
     * tutor, who visits groups. A student's group comes from the assignment
     * the tutor wrote, so passing one changes nothing.
     */
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });

    signIn("student-2");
    const entry = await joinBreakoutAction({ roomId: "room-1", index: 1 });
    expect(entry!.providerRoomId).toBe("ibgram-room-1-b2");
  });

  it("lets the tutor visit a group, without a room-admin key in their browser", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });

    const entry = await joinBreakoutAction({ roomId: "room-1", index: 2 });
    expect(entry!.providerRoomId).toBe("ibgram-room-1-b2");
    expect(decode(entry!.token).video?.roomAdmin).toBe(false);
  });

  it("refuses a seat ops removed from the class", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });

    db.participants[2] = { ...db.participants[2]!, removed: true };
    signIn("student-2");
    expect(await joinBreakoutAction({ roomId: "room-1" })).toBeNull();
  });

  it("refuses once the class has ended", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });

    db.roomStatus = "ended";
    signIn("student-2");
    expect(await joinBreakoutAction({ roomId: "room-1" })).toBeNull();
  });

  it("refuses when nothing is open", async () => {
    groupClass();
    signIn("student-1");
    expect(await joinBreakoutAction({ roomId: "room-1" })).toBeNull();
  });

  it("refuses after a recall", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });
    await recallBreakoutsAction({ roomId: "room-1" });

    signIn("student-1");
    expect(await joinBreakoutAction({ roomId: "room-1" })).toBeNull();
  });

  it("refuses somebody who is not in the room", async () => {
    groupClass();
    signIn("tutor-1");
    await openBreakoutsAction({ roomId: "room-1", groups: 2, minutes: 5 });

    signIn("nobody");
    expect(await joinBreakoutAction({ roomId: "room-1" })).toBeNull();
    // A refusal says nothing about the split, not that it is closed: under
    // load the session check refuses people who are in the room, and "closed"
    // called a student in a breakout back.
    expect(await breakoutStateAction({ roomId: "room-1" })).toBeNull();
  });
});
