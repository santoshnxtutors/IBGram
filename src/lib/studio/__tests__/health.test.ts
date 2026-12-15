/**
 * @vitest-environment node
 *
 * `livekit-server-sdk` is a Node library and this file mocks it. Under the
 * repo's default jsdom environment the SDK resolves its browser build and
 * anything touching it fails with "payload must be an instance of Uint8Array"
 * — a runtime mismatch, not a bug in the code under test.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The platform console's view of the media plane.
 *
 * Two properties are worth more than the arithmetic here, and both are the
 * kind that pass review and then take a page down:
 *
 *   1. **Nothing throws.** This panel renders inside the one page an operator
 *      opens *because* something is wrong. LiveKit unreachable, no credentials,
 *      Studio tables unmigrated, a room that will not answer — every one has to
 *      come back as a sentence. A health panel that 500s the console is worse
 *      than no health panel, and the failure is invisible until the outage.
 *
 *   2. **`connectionGrade` never becomes a tutor score.** The column measures
 *      somebody's ISP. There is no per-person figure in the shaped output and
 *      no tutor in the query, and the last test in this file reads the source
 *      to keep it that way — because the natural "improvement" to a health
 *      panel is a worst-offenders list, and that one is a person's livelihood.
 *
 * The counting tests exist because "0" and "could not read" are opposite facts
 * that render identically if a null is coerced somewhere.
 */

const lk = vi.hoisted(() => ({
  make: null as null | ((host: string, key: string, secret: string) => unknown),
  built: [] as Array<{ host: string; key: string; secret: string }>,
}));

const db = vi.hoisted(() => ({
  groupBy: null as null | ((args: unknown) => Promise<unknown>),
  aggregate: null as null | ((args: unknown) => Promise<unknown>),
  count: null as null | ((args: unknown) => Promise<unknown>),
  calls: [] as unknown[],
}));

vi.mock("livekit-server-sdk", () => ({
  RoomServiceClient: class {
    constructor(host: string, key: string, secret: string) {
      lk.built.push({ host, key, secret });
      if (!lk.make) throw new Error("no fake client configured for this test");
      Object.assign(this, lk.make(host, key, secret));
    }
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: {
      groupBy: vi.fn(async (args: unknown) => {
        db.calls.push(args);
        if (!db.groupBy) throw new Error("no groupBy fake configured for this test");
        return db.groupBy(args);
      }),
      aggregate: vi.fn(async (args: unknown) => {
        if (!db.aggregate) throw new Error("no aggregate fake configured for this test");
        return db.aggregate(args);
      }),
      count: vi.fn(async (args: unknown) => {
        if (!db.count) throw new Error("no count fake configured for this test");
        return db.count(args);
      }),
    },
  },
}));

import {
  GRADE_WINDOW_HOURS,
  LOSSY_PERCENT,
  MEDIA_TIMEOUT_MS,
  loadGradeHealth,
  loadMediaHealth,
  loadNetworkHealth,
  loadStudioHealth,
  readMediaHealth,
  shapeGrades,
  shapeNetwork,
  type MediaClient,
  type RoomInfo,
} from "../health";

/* ------------------------------------------------------------------ fixtures */

const ENV = {
  LIVEKIT_URL: "wss://ibgram-test.livekit.cloud",
  LIVEKIT_API_KEY: "APItestkey123",
  LIVEKIT_API_SECRET: "a-secret-long-enough-to-sign-with-0123456789",
};

function room(partial: Partial<RoomInfo> & { name: string }): RoomInfo {
  return {
    numParticipants: 0,
    numPublishers: 0,
    activeRecording: false,
    creationTime: BigInt(1_700_000_000),
    maxParticipants: 5,
    ...partial,
  };
}

/** A fake SFU. Two methods, no account, no protobuf. */
function fakeClient(
  rooms: RoomInfo[],
  participants: Record<string, Array<{ state: number }> | Error> = {},
): MediaClient & { listed: string[] } {
  const listed: string[] = [];
  return {
    listed,
    async listRooms() {
      return rooms;
    },
    async listParticipants(name: string) {
      listed.push(name);
      const answer = participants[name];
      if (answer instanceof Error) throw answer;
      return answer ?? [];
    },
  };
}

const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of Object.keys(ENV)) saved[key] = process.env[key];
  lk.make = null;
  lk.built.length = 0;
  db.groupBy = null;
  db.aggregate = null;
  db.count = null;
  db.calls.length = 0;
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.useRealTimers();
});

/* --------------------------------------------------------------- the SFU read */

describe("readMediaHealth", () => {
  it("counts only rooms carrying our prefix", async () => {
    /**
     * A LiveKit project can be shared with a staging deploy or a spike, which
     * is exactly why `providerRoomName` prefixes ours. Counting a stranger's
     * room as a live class is a health panel reporting on the wrong system —
     * and it reads as healthy, which is the dangerous direction.
     */
    const client = fakeClient([
      room({ name: "ibgram-r1", numParticipants: 2, numPublishers: 2 }),
      room({ name: "some-other-app-room", numParticipants: 9, numPublishers: 9 }),
    ]);

    const health = await readMediaHealth(client, ENV.LIVEKIT_URL);

    expect(health.liveRooms).toBe(1);
    expect(health.participants).toBe(2);
    expect(health.rooms.map((r) => r.roomId)).toEqual(["r1"]);
  });

  it("separates a live room from one the SFU is holding open empty", async () => {
    // `ensureRoom` sets a 10-minute emptyTimeout, so a finished class lingers.
    // Reading those as live would overstate the platform every single evening.
    const client = fakeClient([
      room({ name: "ibgram-a", numParticipants: 3, numPublishers: 2 }),
      room({ name: "ibgram-b", numParticipants: 0 }),
      room({ name: "ibgram-c", numParticipants: 0 }),
    ]);

    const health = await readMediaHealth(client, ENV.LIVEKIT_URL);

    expect(health.liveRooms).toBe(1);
    expect(health.idleRooms).toBe(2);
    expect(health.participants).toBe(3);
    expect(health.publishers).toBe(2);
  });

  it("reports an empty project as zeroes rather than as a failure", async () => {
    const health = await readMediaHealth(fakeClient([]), ENV.LIVEKIT_URL);

    expect(health.ok).toBe(true);
    expect(health.liveRooms).toBe(0);
    expect(health.idleRooms).toBe(0);
    expect(health.rooms).toEqual([]);
    expect(health.settling).toBe(0);
    expect(health.unprobed).toBe(0);
  });

  it("flags a room the SFU says is recording", async () => {
    /**
     * §5.7.8 is "nothing is recorded" and the token sets `recorder: false`, so
     * a non-zero count here is not a statistic — it is a finding. The panel
     * exists partly to catch the day that stops being true.
     */
    const client = fakeClient([
      room({ name: "ibgram-a", numParticipants: 2, activeRecording: true }),
      room({ name: "ibgram-b", numParticipants: 2 }),
    ]);

    const health = await readMediaHealth(client, ENV.LIVEKIT_URL);

    expect(health.recordingRooms).toBe(1);
    expect(health.rooms.find((r) => r.roomId === "a")?.recording).toBe(true);
  });

  it("counts participants that are connected but not yet carrying media", async () => {
    // State 0/1 is a negotiation that has not completed — what a blocked UDP
    // path looks like from the server side, and the nearest honest signal to
    // the "relay share" the plan asked for.
    const client = fakeClient(
      [room({ name: "ibgram-a", numParticipants: 3, numPublishers: 1 })],
      { "ibgram-a": [{ state: 2 }, { state: 0 }, { state: 1 }] },
    );

    const health = await readMediaHealth(client, ENV.LIVEKIT_URL);

    expect(health.settling).toBe(2);
    expect(health.rooms[0].settling).toBe(2);
  });

  it("probes the busiest rooms first and says how many it skipped", async () => {
    const rooms = [
      room({ name: "ibgram-quiet", numParticipants: 1 }),
      room({ name: "ibgram-busy", numParticipants: 4 }),
      room({ name: "ibgram-middling", numParticipants: 2 }),
    ];
    const client = fakeClient(rooms, {
      "ibgram-busy": [{ state: 0 }],
      "ibgram-middling": [{ state: 2 }],
      "ibgram-quiet": [{ state: 0 }],
    });

    const health = await readMediaHealth(client, ENV.LIVEKIT_URL, { probeCap: 2 });

    expect(client.listed.sort()).toEqual(["ibgram-busy", "ibgram-middling"]);
    expect(health.unprobed).toBe(1);
    // A room that was not read reports null, never 0: "not read" and "nobody
    // settling" are opposite facts and must not share a cell.
    expect(health.rooms.find((r) => r.roomId === "quiet")?.settling).toBeNull();
    expect(health.probeCap).toBe(2);
  });

  it("survives one room refusing to answer", async () => {
    const client = fakeClient(
      [
        room({ name: "ibgram-a", numParticipants: 2 }),
        room({ name: "ibgram-b", numParticipants: 2 }),
      ],
      { "ibgram-a": new Error("room closed mid-read"), "ibgram-b": [{ state: 0 }] },
    );

    const health = await readMediaHealth(client, ENV.LIVEKIT_URL);

    expect(health.liveRooms).toBe(2);
    expect(health.rooms.find((r) => r.roomId === "a")?.settling).toBeNull();
    expect(health.rooms.find((r) => r.roomId === "b")?.settling).toBe(1);
    expect(health.unprobed).toBe(1);
  });

  it("caps the listed rooms without capping the counts", async () => {
    const rooms = Array.from({ length: 5 }, (_, i) =>
      room({ name: `ibgram-r${i}`, numParticipants: 1 }),
    );

    const health = await readMediaHealth(rooms.length ? fakeClient(rooms) : fakeClient([]), ENV.LIVEKIT_URL, {
      displayCap: 2,
      probeCap: 0,
    });

    expect(health.rooms).toHaveLength(2);
    expect(health.liveRooms).toBe(5);
    expect(health.participants).toBe(5);
  });

  it("turns the wire's bigint creation time into a date, and zero into null", async () => {
    const client = fakeClient([
      room({ name: "ibgram-a", creationTime: BigInt(1_700_000_000) }),
      room({ name: "ibgram-b", creationTime: 0 }),
    ]);

    const health = await readMediaHealth(client, ENV.LIVEKIT_URL);

    expect(health.rooms.find((r) => r.roomId === "a")?.openedAt?.toISOString()).toBe(
      new Date(1_700_000_000_000).toISOString(),
    );
    expect(health.rooms.find((r) => r.roomId === "b")?.openedAt).toBeNull();
  });
});

/* ----------------------------------------------------------- recorded health */

describe("shapeGrades", () => {
  it("tallies the three recorded grades", () => {
    const health = shapeGrades([
      { connectionGrade: "good", count: 12 },
      { connectionGrade: "fair", count: 3 },
      { connectionGrade: "poor", count: 1 },
    ]);

    expect(health).toMatchObject({ good: 12, fair: 3, poor: 1, unreported: 0, reported: 16, total: 16 });
    expect(health.poorPercent).toBe(6);
    expect(health.windowHours).toBe(GRADE_WINDOW_HOURS);
  });

  it("folds nulls and anything off the allow-list into one unreported bucket", () => {
    /**
     * `reportGradeAction` allow-lists three words, so a fourth value means the
     * data is wrong rather than that there is a fourth quality band. Showing it
     * as its own band would invite a reader to interpret it.
     */
    const health = shapeGrades([
      { connectionGrade: null, count: 4 },
      { connectionGrade: "", count: 1 },
      { connectionGrade: "excellent", count: 2 },
      { connectionGrade: "good", count: 3 },
    ]);

    expect(health.unreported).toBe(7);
    expect(health.good).toBe(3);
    expect(health.reported).toBe(3);
    expect(health.total).toBe(10);
  });

  it("reports no data as null, never as 0% poor", () => {
    const health = shapeGrades([{ connectionGrade: null, count: 9 }]);

    expect(health.reported).toBe(0);
    // The difference between "nobody had a bad connection" and "nobody told
    // us" is the whole value of this panel.
    expect(health.poorPercent).toBeNull();
  });

  it("computes the poor share over what was reported, not over everyone", () => {
    const health = shapeGrades([
      { connectionGrade: "poor", count: 1 },
      { connectionGrade: "good", count: 3 },
      { connectionGrade: null, count: 96 },
    ]);

    // 1 of 4 reported, not 1 of 100 joined.
    expect(health.poorPercent).toBe(25);
  });

  it("tolerates case and whitespace from the column", () => {
    const health = shapeGrades([
      { connectionGrade: " Poor ", count: 2 },
      { connectionGrade: "GOOD", count: 2 },
    ]);

    expect(health.poor).toBe(2);
    expect(health.good).toBe(2);
    expect(health.unreported).toBe(0);
  });

  it("clamps a count that is negative, fractional or not a number", () => {
    const health = shapeGrades([
      { connectionGrade: "good", count: -5 },
      { connectionGrade: "fair", count: 2.7 },
      { connectionGrade: "poor", count: Number.NaN },
    ]);

    expect(health.good).toBe(0);
    expect(health.fair).toBe(2);
    expect(health.poor).toBe(0);
  });

  it("exposes no per-person figure a tutor could be ranked by", () => {
    /**
     * The schema comment is explicit: this measures a tutor's ISP, not their
     * teaching. The safeguard is structural — there is no shape here to build
     * a worst-offenders list out of, so building one needs a new query and a
     * new decision rather than a new column in an existing table.
     */
    const health = shapeGrades([{ connectionGrade: "poor", count: 1 }]);
    const keys = Object.keys(health).sort();

    expect(keys).toEqual(
      ["fair", "good", "ok", "poor", "poorPercent", "reported", "total", "unreported", "windowHours"].sort(),
    );
    for (const key of keys) {
      expect(key.toLowerCase()).not.toContain("tutor");
      expect(key.toLowerCase()).not.toContain("user");
    }
  });
});

/* -------------------------------------------------------- degrading, not throwing */

describe("loadMediaHealth", () => {
  it("says which credentials are missing instead of throwing", async () => {
    for (const key of Object.keys(ENV)) delete process.env[key];

    const health = await loadMediaHealth();

    expect(health.ok).toBe(false);
    if (health.ok) throw new Error("unreachable");
    expect(health.reason).toContain("LIVEKIT_URL");
    // No client is built when there is nothing to build it from.
    expect(lk.built).toHaveLength(0);
  });

  it("degrades to a sentence when the SFU cannot be reached", async () => {
    Object.assign(process.env, ENV);
    lk.make = () => ({
      listRooms: async () => {
        throw new Error("getaddrinfo ENOTFOUND ibgram-test.livekit.cloud");
      },
      listParticipants: async () => [],
    });

    const health = await loadMediaHealth();

    expect(health.ok).toBe(false);
    if (health.ok) throw new Error("unreachable");
    expect(health.reason).toContain("ENOTFOUND");
    expect(health.reason).toContain(ENV.LIVEKIT_URL);
  });

  it("talks https to the REST API while clients connect over wss", async () => {
    Object.assign(process.env, ENV);
    lk.make = () => fakeClient([]);

    await loadMediaHealth();

    expect(lk.built[0].host).toBe("https://ibgram-test.livekit.cloud");
    expect(lk.built[0].secret).toBe(ENV.LIVEKIT_API_SECRET);
  });

  it("gives up after the timeout rather than holding the page open", async () => {
    Object.assign(process.env, ENV);
    // A hung third party, which is the realistic failure: not a refusal, a
    // socket that never answers. The page render must not wait on it.
    lk.make = () => ({
      listRooms: () => new Promise(() => {}),
      listParticipants: async () => [],
    });

    /**
     * A REAL 2.5s wait, deliberately, rather than a faked clock.
     *
     * `loadMediaHealth` imports `livekit-server-sdk` lazily, so its
     * `setTimeout` does not exist until that import settles — and resolving a
     * module through the test runner needs event-loop turns a frozen clock
     * does not grant. Faking the clock deadlocks the two: the advance moves
     * past the deadline while no timer exists, the timer is then scheduled
     * against the advanced clock, and the test hangs for its full budget and
     * reports as a timeout instead of a failure.
     *
     * One real 2.5s wait in the suite is the cheaper trade, and it measures
     * the thing the panel actually depends on — wall-clock patience.
     */
    const started = Date.now();
    const health = await loadMediaHealth();
    const waited = Date.now() - started;

    expect(health.ok).toBe(false);
    if (health.ok) throw new Error("unreachable");
    expect(health.reason).toContain(`${MEDIA_TIMEOUT_MS}ms`);

    // It must give up ON the budget, not merely eventually: a timeout that
    // fires at 30s is the hang this guards against, wearing a nicer sentence.
    expect(waited).toBeGreaterThanOrEqual(MEDIA_TIMEOUT_MS - 100);
    expect(waited).toBeLessThan(MEDIA_TIMEOUT_MS + 2_000);
  }, 10_000);
});

describe("loadGradeHealth", () => {
  it("reads the window, excludes invisible observers, and shapes the counts", async () => {
    const now = new Date("2026-03-01T12:00:00.000Z");
    db.groupBy = async () => [
      { connectionGrade: "good", _count: { _all: 5 } },
      { connectionGrade: null, _count: { _all: 2 } },
    ];

    const health = await loadGradeHealth(now);

    expect(health.ok).toBe(true);
    if (!health.ok) throw new Error("unreachable");
    expect(health.good).toBe(5);
    expect(health.unreported).toBe(2);

    const args = db.calls[0] as { where: { invisible: boolean; joinedAt: { gte: Date } } };
    // An ops observer's broadband is not this room's health. Their presence is
    // in the audit log, which is the one place they are never invisible.
    expect(args.where.invisible).toBe(false);
    expect(args.where.joinedAt.gte.toISOString()).toBe(
      new Date(now.getTime() - GRADE_WINDOW_HOURS * 3_600_000).toISOString(),
    );
  });

  it("names the unapplied migration when the Studio tables are absent", async () => {
    /**
     * By code, never by message — Prisma rewords these between releases. This
     * is the branch that stops the panel 500ing the whole platform console on
     * every database where phase11/001 has not run, which is most of them.
     */
    db.groupBy = async () => {
      throw Object.assign(new Error("whatever Prisma says this week"), { code: "P2021" });
    };

    const health = await loadGradeHealth();

    expect(health.ok).toBe(false);
    if (health.ok) throw new Error("unreachable");
    expect(health.reason).toContain("phase11/001-studio.sql");
  });

  it("degrades on a raw SQLSTATE 42P01 too", async () => {
    // A raw query against a missing relation arrives as P2010 with the
    // SQLSTATE in `meta.code`, not as P2021.
    db.groupBy = async () => {
      throw Object.assign(new Error("raw query failed"), { code: "P2010", meta: { code: "42P01" } });
    };

    const health = await loadGradeHealth();

    expect(health.ok).toBe(false);
  });

  it("degrades rather than throws on any other database failure", async () => {
    db.groupBy = async () => {
      throw new Error("too many connections for role");
    };

    const health = await loadGradeHealth();

    expect(health.ok).toBe(false);
    if (health.ok) throw new Error("unreachable");
    expect(health.reason).toContain("too many connections");
  });
});

describe("loadStudioHealth", () => {
  it("keeps one half readable when the other fails", async () => {
    /**
     * The reason these are two `Maybe`s. A console that hides a week of
     * recorded room health because LiveKit was slow for 2.5 seconds has thrown
     * away the half that was still readable — and it does it at the moment
     * somebody is trying to find out what broke.
     */
    for (const key of Object.keys(ENV)) delete process.env[key];
    db.groupBy = async () => [{ connectionGrade: "poor", _count: { _all: 1 } }];

    const health = await loadStudioHealth(new Date("2026-03-01T12:00:00.000Z"));

    expect(health.media.ok).toBe(false);
    expect(health.grades.ok).toBe(true);
    expect(health.generatedAt.toISOString()).toBe("2026-03-01T12:00:00.000Z");
  });

  it("returns both failures without raising either", async () => {
    for (const key of Object.keys(ENV)) delete process.env[key];
    db.groupBy = async () => {
      throw Object.assign(new Error("nope"), { code: "P2021" });
    };

    const health = await loadStudioHealth();

    expect(health.media.ok).toBe(false);
    expect(health.grades.ok).toBe(false);
  });
});

describe("network health", () => {
  it("gives the relay share and average loss of the seats that reported, platform-wide", () => {
    const health = shapeNetwork(
      [
        { relayed: true, count: 3 },
        { relayed: false, count: 9 },
      ],
      { reported: 10, average: 1.234, lossy: 2 },
    );
    expect(health).toMatchObject({ pathReported: 12, relayed: 3, relayedPercent: 25, lossReported: 10, averageLossPercent: 1.2, lossy: 2 });
  });

  it("says nothing was reported rather than 0% when no browser has sent a reading", () => {
    const health = shapeNetwork([], { reported: 0, average: null, lossy: 0 });
    expect(health.relayedPercent).toBeNull();
    expect(health.averageLossPercent).toBeNull();
  });

  it("reads visible seats in the window, and counts lossy lines at the threshold", async () => {
    const now = new Date("2026-03-01T12:00:00.000Z");
    const asked: unknown[] = [];
    db.groupBy = async (args) => {
      asked.push(args);
      return [{ relayed: true, _count: { _all: 1 } }, { relayed: false, _count: { _all: 3 } }];
    };
    db.aggregate = async () => ({ _avg: { packetLossPercent: 2.5 }, _count: { packetLossPercent: 4 } });
    db.count = async (args) => {
      asked.push(args);
      return 1;
    };

    const health = await loadNetworkHealth(now);

    expect(health).toMatchObject({ ok: true, relayedPercent: 25, averageLossPercent: 2.5, lossy: 1 });
    const since = new Date(now.getTime() - GRADE_WINDOW_HOURS * 3_600_000);
    expect(asked[0]).toMatchObject({ by: ["relayed"], where: { joinedAt: { gte: since }, invisible: false, relayed: { not: null } } });
    expect(asked[1]).toMatchObject({ where: { invisible: false, packetLossPercent: { gte: LOSSY_PERCENT } } });
  });

  it("names the migration on a database without the columns, and never throws", async () => {
    db.groupBy = async () => {
      throw Object.assign(new Error("column does not exist"), { code: "P2022" });
    };
    db.aggregate = async () => ({ _avg: { packetLossPercent: null }, _count: { packetLossPercent: 0 } });
    db.count = async () => 0;

    const health = await loadNetworkHealth();

    expect(health.ok).toBe(false);
    if (!health.ok) expect(health.reason).toContain("phase15/110");
  });
});

describe("the index behind the window", () => {
  it("is in the schema, and created under the name Prisma gives it", () => {
    /**
     * Every recorded-health read is a window on `joinedAt` with no room or
     * person to narrow it. The names have to agree: if they did not, `prisma db
     * push` would drop the one the migration made and build its own.
     */
    const file = (name: string) => readFileSync(path.join(process.cwd(), "database", name), "utf8");
    const model = /^model StudioParticipant \{[\s\S]*?^\}/m.exec(file("prisma/schema.prisma"))?.[0];
    expect(model).toContain("@@index([joinedAt])");
    expect(file("migrations/phase13/002-studio-participant-joined-at-index.sql")).toMatch(
      /CREATE INDEX IF NOT EXISTS "StudioParticipant_joinedAt_idx"\s+ON "StudioParticipant" \("joinedAt"\);/,
    );
  });
});

describe("the source itself", () => {
  it("never joins room health to a tutor", async () => {
    /**
     * The one rule in this file that a future edit is most likely to break,
     * because "show me which tutors have bad connections" is a reasonable
     * sounding request and the data is right there. It measures their ISP. A
     * grep is a blunt guard, and it is the guard that would have caught it.
     */
    const { readFile } = await import("node:fs/promises");
    const path = new URL("../health.ts", import.meta.url);
    const source = await readFile(path, "utf8");
    const code = source
      .split("\n")
      // Comments discuss the rule at length; only the code is checked.
      .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
      .join("\n");

    expect(code).not.toContain("tutorId");
    expect(code).not.toContain("displayName");
    expect(code).not.toContain('by: ["userId"');
    expect(code).not.toContain("orderBy");
  });
});
