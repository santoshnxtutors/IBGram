import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The server path from "somebody pressed Join" to a token — and, mostly, to a
 * refusal.
 *
 * `tokens.test.ts` covers *deciding* who may enter. This covers the wiring
 * around that decision, where three properties can be lost without any of the
 * pure tests noticing:
 *
 *   1. **Refusals disclose nothing.** `decideJoin` checks identity before time
 *      precisely so that probing a session id teaches a stranger nothing. That
 *      is thrown away the moment this layer answers "no such class"
 *      differently from "not your class" — and the natural implementation,
 *      `if (!room) return notFound()`, does exactly that.
 *
 *   2. **A rejoin is one attendance.** The participant row carries `joinedAt`,
 *      `leftAt` and `rejoinCount`, and they are the attendance record. A
 *      second row, or a reset `joinedAt`, turns a student with flaky wifi into
 *      a different story — and one of those stories is a refund conversation.
 *
 *   3. **Provisioning grants nothing.** The room is created by whoever arrives
 *      first, including a stranger. That is only safe because provisioning
 *      writes rows for the class's own tutor and student and nobody else.
 */

const db = {
  room: null as Record<string, unknown> | null,
  session: null as Record<string, unknown> | null,
  participants: [] as Array<Record<string, unknown>>,
  events: [] as Array<Record<string, unknown>>,
  createdParticipants: [] as Array<Record<string, unknown>>,
  accessLogs: [] as Array<Record<string, unknown>>,
  /**
   * Lobby knocks and admits, as `StudioEvent` rows.
   *
   * Empty by default, which means NOT admitted — the safe answer, and the one
   * a test that says nothing about the lobby should get.
   */
  lobbyEvents: [] as Array<Record<string, unknown>>,
  /** The joining user's name row; null when the lookup finds nobody. */
  user: null as { firstName: string | null; lastName: string | null } | null,
  roomUpdates: [] as Array<Record<string, unknown>>,
  participantUpdates: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
  sessionUpdates: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
};

const tx = {
  studioRoom: {
    update: vi.fn(async (args: { data: Record<string, unknown> }) => {
      db.roomUpdates.push(args.data);
      // `endStudio` reads the session back to stamp the class's end.
      return { sessionId: "sess-1", ...args.data };
    }),
  },
  teachingSession: {
    updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      db.sessionUpdates.push(args);
      return { count: 1 };
    }),
  },
  studioParticipant: {
    updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      db.participantUpdates.push(args);
      // `joinedAt: null` matches only a participant who has never arrived.
      const first = "joinedAt" in args.where && args.where.joinedAt === null;
      const target = db.participants.find((p) => p.userId === args.where.userId);
      if (!target) return { count: 0 };
      const matches = first ? target.joinedAt == null : target.joinedAt != null;
      if (!matches) return { count: 0 };
      Object.assign(target, args.data);
      return { count: 1 };
    }),
  },
  studioEvent: {
    create: vi.fn(async (args: { data: Record<string, unknown> }) => {
      db.events.push(args.data);
      return args.data;
    }),
  },
};

vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: {
      findUnique: vi.fn(async () => db.room),
      // The overdue sweep's candidates. Its `where` is not evaluated here; the
      // per-room window check in `endOverdueStudioRooms` is what is under test.
      findMany: vi.fn(async () => (db.room ? [db.room] : [])),
      upsert: vi.fn(async () => ({ id: "room-1" })),
      // The join's batch transaction builds its writes on the client itself.
      update: tx.studioRoom.update,
    },
    teachingSession: {
      findUnique: vi.fn(async () => db.session),
      updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        db.sessionUpdates.push(args);
        return { count: 1 };
      }),
    },
    user: { findUnique: vi.fn(async () => db.user) },
    studioParticipant: {
      createMany: vi.fn(async (args: { data: Array<Record<string, unknown>> }) => {
        db.createdParticipants.push(...args.data);
        return { count: args.data.length };
      }),
      updateMany: tx.studioParticipant.updateMany,
    },
    /**
     * The lobby's own rows. `joinStudio` reads them for a role that has to
     * wait, so the waiting room is enforced in the TOKEN rather than in the UI
     * — a student is refused until the tutor admits them.
     *
     * Defaults to whatever `db.lobbyEvents` holds, which is empty, so a test
     * that says nothing about the lobby gets the safe answer: not admitted.
     * Tests that need a student IN the room push an admit record.
     */
    studioEvent: {
      findMany: vi.fn(async () => db.lobbyEvents),
      create: tx.studioEvent.create,
    },
    accessLog: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        db.accessLogs.push(args.data);
        return args.data;
      }),
    },
    // Both forms: an interactive one gets the transaction client, and a batch
    // has already run its writes in order by the time it is handed over.
    $transaction: vi.fn(async (work: unknown) =>
      Array.isArray(work) ? Promise.all(work) : (work as (client: typeof tx) => Promise<unknown>)(tx),
    ),
  },
}));

const issueToken = vi.fn(async () => "signed.jwt.value");
const ensureRoom = vi.fn(async () => ({ providerRoomId: "ibgram-room-1" }));
const endRoom = vi.fn(async () => undefined);

vi.mock("../provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../provider")>();
  return {
    ...actual,
    providerStatus: () => ({ configured: true as const, url: "wss://test.livekit.cloud" }),
    getProvider: () => ({
      ensureRoom,
      issueToken,
      removeParticipant: vi.fn(),
      endRoom,
    }),
  };
});

const { endOverdueStudioRooms, joinStudio } = await import("../join");

/** 10:00 on the day. Classes below are scheduled relative to this. */
const NOW = new Date("2026-11-14T10:00:00.000Z");

/**
 * A class, with the student already admitted.
 *
 * The waiting room is enforced in the token, so a student who has not been let
 * in is refused before any of the time, role or room rules are reached. The
 * tests below are about those rules, so the default here is the state they
 * assume: the lesson is under way and the tutor has opened the door.
 *
 * Pass `{ admitted: false }` to test the lobby itself.
 */
function classAt(offsetMinutes: number, overrides: Record<string, unknown> = {}) {
  const scheduledAt = new Date(NOW.getTime() + offsetMinutes * 60_000);
  const admitted = overrides.admitted !== false;
  db.lobbyEvents = admitted
    ? [
        { kind: "lobby.knock", actorUserId: "student-1", at: new Date(NOW.getTime() - 120_000), payload: {} },
        {
          kind: "lobby.admit",
          actorUserId: "tutor-1",
          at: new Date(NOW.getTime() - 60_000),
          payload: { userId: "student-1" },
        },
      ]
    : [{ kind: "lobby.knock", actorUserId: "student-1", at: new Date(NOW.getTime() - 120_000), payload: {} }];
  db.session = {
    id: "sess-1",
    status: "scheduled",
    studentId: "student-1",
    tutor: { userId: "tutor-1" },
  };
  db.participants = [
    { userId: "tutor-1", role: "tutor", invisible: false, leftAt: null, joinedAt: null },
    { userId: "student-1", role: "student", invisible: false, leftAt: null, joinedAt: null },
  ];
  db.room = {
    id: "room-1",
    status: "scheduled",
    providerRoomId: null,
    session: { scheduledAt, durationMinutes: 60, status: "scheduled" },
    participants: db.participants,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.events = [];
  db.createdParticipants = [];
  db.accessLogs = [];
  db.lobbyEvents = [];
  db.roomUpdates = [];
  db.participantUpdates = [];
  db.sessionUpdates = [];
  db.room = null;
  db.session = null;
  db.participants = [];
  db.user = null;
});

describe("the waiting room actually holds the door", () => {
  /**
   * Before this gate existed the lobby was decorative. A student who opened
   * the link was connected to the SFU with `canPublish` BEFORE the tutor
   * admitted them: they could see the tutor, hear the tutor and unmute, while
   * their own screen said "Waiting to come in".
   *
   * In a product with children in it, that is the worst shape of wrong — the
   * reassurance without the protection. Enforced in the TOKEN, because a UI
   * condition is declined by devtools.
   */
  it("refuses a student who has knocked but not been admitted", async () => {
    classAt(0, { admitted: false });
    const result = await joinStudio("sess-1", "student-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("waiting-for-admission");
  });

  it("issues no token at all while they wait — not a muted one", async () => {
    // A token with `canPublish: false` would still put them in the room,
    // hearing the lesson. Waiting means outside.
    classAt(0, { admitted: false });
    const result = await joinStudio("sess-1", "student-1", NOW);
    expect(result.ok).toBe(false);
    expect(issueToken).not.toHaveBeenCalled();
  });

  it("says so in words that do not read as an error", async () => {
    // This is the ordinary first thirty seconds of every lesson, not a fault.
    // Asserted on what `joinStudio` actually RETURNS, so the wiring from
    // reason to sentence is covered and not just the sentence.
    classAt(0, { admitted: false });
    const result = await joinStudio("sess-1", "student-1", NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/tutor/i);
    expect(result.message).not.toMatch(/error|failed|denied|cannot/i);
  });

  it("hands the waiting page the room id, because it has to knock", async () => {
    /**
     * The waiting room is not a dead end: it knocks so the tutor's queue
     * shows the student, and polls so being admitted actually lets them in.
     * Both calls need the room id, and the page must not look it up itself —
     * a second path to the same row is a second place to get the guard wrong.
     *
     * Safe for this refusal alone: this person already holds a participant
     * row for this class, so the id tells them nothing they did not have.
     */
    classAt(0, { admitted: false });
    const result = await joinStudio("sess-1", "student-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("waiting-for-admission");
    expect(result.roomId).toBe(db.room?.id);
  });

  it("leaks the room id on NO other refusal", async () => {
    /**
     * The non-disclosure rule, and the reason the id is threaded through
     * `refuse()` rather than spread onto every refusal.
     *
     * A stranger probing session ids must get byte-identical answers whether
     * or not the class exists. One refusal that carries a room id and one
     * that does not turns this route into an oracle: try an id, see whether
     * the shape changes, learn that a class exists and who is in it.
     */
    classAt(0, { admitted: false });
    const stranger = await joinStudio("sess-1", "someone-else", NOW);
    expect(stranger.ok).toBe(false);
    if (stranger.ok) return;
    expect(stranger.roomId).toBeUndefined();

    const missing = await joinStudio("sess-nope", "someone-else", NOW);
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.roomId).toBeUndefined();

    // And byte-identical otherwise, which is the property that matters.
    expect(stranger.reason).toBe(missing.reason);
    expect(stranger.message).toBe(missing.message);
  });

  it("does not carry a room id past the end of the class", async () => {
    // `too-late` is final. A student who missed it has no door to wait at,
    // and nothing should imply one is about to open.
    classAt(-240, { admitted: false });
    const result = await joinStudio("sess-1", "student-1", NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.roomId).toBeUndefined();
  });

  it("lets them in the moment the tutor admits", async () => {
    classAt(0);
    const result = await joinStudio("sess-1", "student-1", NOW);
    expect(result.ok).toBe(true);
  });

  it("never makes the TUTOR wait for themselves", async () => {
    // The tutor opens the room; there is nobody to admit them.
    classAt(0, { admitted: false });
    const result = await joinStudio("sess-1", "tutor-1", NOW);
    expect(result.ok).toBe(true);
  });

  it("keeps a student in after a reconnect, without a second admission", async () => {
    // The admit record survives, so a dropped connection does not put them
    // back on the doorstep mid-lesson.
    classAt(0);
    await joinStudio("sess-1", "student-1", NOW);
    const again = await joinStudio("sess-1", "student-1", new Date(NOW.getTime() + 90_000));
    expect(again.ok).toBe(true);
  });
});

describe("admitting somebody", () => {
  it("issues a token for a participant inside the window", async () => {
    classAt(0);
    const result = await joinStudio("sess-1", "student-1", NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.token).toBe("signed.jwt.value");
    expect(result.url).toBe("wss://test.livekit.cloud");
    expect(result.role).toBe("student");
    expect(result.canPublish).toBe(true);
    // A student never moderates, however the room is configured.
    expect(result.canModerate).toBe(false);
  });

  it("marks the room live and stamps the arrival once", async () => {
    classAt(0);
    await joinStudio("sess-1", "student-1", NOW);

    expect(db.roomUpdates[0]).toMatchObject({ status: "live", providerRoomId: "ibgram-room-1" });
    expect(db.events.some((event) => event.kind === "join")).toBe(true);
  });

  it("records what was granted, not merely that somebody joined", async () => {
    /**
     * The event stream is what replaces recording (§5.7.8). "Who could see
     * this lesson, and could they speak?" has to be answerable months later,
     * and the token that knew is gone in five minutes.
     */
    classAt(0);
    await joinStudio("sess-1", "tutor-1", NOW);

    const join = db.events.find((event) => event.kind === "join");
    expect(join?.payload).toMatchObject({
      role: "tutor",
      canPublish: true,
      canModerate: true,
      invisible: false,
    });
  });
});

describe("refusals disclose nothing", () => {
  it("gives a stranger the same answer as a class that does not exist", async () => {
    classAt(0);
    const stranger = await joinStudio("sess-1", "someone-else", NOW);

    db.room = null;
    db.session = null;
    const missing = await joinStudio("sess-nope", "someone-else", NOW);

    expect(stranger.ok).toBe(false);
    expect(missing.ok).toBe(false);
    if (stranger.ok || missing.ok) return;

    // Identical wording AND identical reason: a different `reason` string is
    // just as much of an oracle as a different sentence.
    expect(missing.message).toBe(stranger.message);
    expect(missing.reason).toBe(stranger.reason);
  });

  it("never mints a token for somebody it refused", async () => {
    classAt(0);
    await joinStudio("sess-1", "someone-else", NOW);
    expect(issueToken).not.toHaveBeenCalled();
    expect(ensureRoom).not.toHaveBeenCalled();
  });

  it("refuses an early arrival, and says the link still works", async () => {
    // Doors open ten minutes before; this is an hour early.
    classAt(60);
    const result = await joinStudio("sess-1", "student-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("too-early");
    expect(result.message).toMatch(/do not need a new link/i);
  });

  it("lets somebody in ten minutes early, because that is when doors open", async () => {
    classAt(10);
    expect((await joinStudio("sess-1", "student-1", NOW)).ok).toBe(true);
  });

  it("refuses a class that was cancelled after its room was provisioned", async () => {
    // The room still says `scheduled` and the clock is inside the window: only
    // the session knows the lesson was called off.
    classAt(0);
    db.session!.status = "cancelled";
    // The room is read with its session, so that is where a join learns it.
    (db.room!.session as Record<string, unknown>).status = "cancelled";
    const result = await joinStudio("sess-1", "tutor-1", NOW);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("not-a-participant");
    expect(issueToken).not.toHaveBeenCalled();
  });

  it("refuses after the room has ended, whatever the clock says", async () => {
    classAt(0, { status: "ended" });
    const result = await joinStudio("sess-1", "student-1", NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("room-ended");
  });

  it("lets somebody who left rejoin the lesson they paid for", async () => {
    /**
     * This asserted a refusal, and the refusal was the bug: `leaveStudio` sets
     * `leftAt` on every exit, so pressing "Leave" was a permanent lockout
     * from a paid class. Removal now carries its own flag.
     */
    classAt(0);
    db.participants[1]!.leftAt = new Date(NOW.getTime() - 60_000);
    const result = await joinStudio("sess-1", "student-1", NOW);

    expect(result.ok).toBe(true);
  });
});

describe("a rejoin is the same attendance", () => {
  it("stamps joinedAt on the first arrival and does not bump rejoinCount", async () => {
    classAt(0);
    await joinStudio("sess-1", "student-1", NOW);

    const stamped = db.participantUpdates.find((update) => update.where.joinedAt === null);
    expect(stamped?.data).toMatchObject({ joinedAt: NOW });
    // Both conditional updates are sent; the row is what says which one wrote.
    // Run the other way round, the rejoin would match the `joinedAt` the first
    // arrival had just set, and count this as a rejoin.
    expect(db.participants[1]!.joinedAt).toBe(NOW);
    expect(db.participants[1]!.rejoinCount, "a first arrival must not count as a rejoin").toBeUndefined();
  });

  it("increments rejoinCount on a later arrival and leaves joinedAt alone", async () => {
    classAt(0);
    const firstArrival = new Date(NOW.getTime() - 5 * 60_000);
    db.participants[1]!.joinedAt = firstArrival;

    await joinStudio("sess-1", "student-1", NOW);

    const bumped = db.participantUpdates.find((update) => "rejoinCount" in update.data);
    expect(bumped?.data).toMatchObject({ rejoinCount: { increment: 1 } });
    // Back in the room is not "left". Keeping the old leftAt marked a returning
    // student absent, and meant their real final departure was never stamped.
    expect(bumped?.data).toMatchObject({ leftAt: null });
    // Moving the start time would turn a 60-minute lesson into a 5-minute one
    // in the record that attendance is derived from.
    expect(db.participants[1]!.joinedAt).toBe(firstArrival);
  });

  it("never writes a second participant row for the same person", async () => {
    classAt(0);
    await joinStudio("sess-1", "student-1", NOW);
    await joinStudio("sess-1", "student-1", NOW);

    // Provisioning uses skipDuplicates, so the pair may be offered twice — but
    // never a third identity, and never a duplicate of one person.
    const studentRows = db.createdParticipants.filter((row) => row.userId === "student-1");
    expect(new Set(studentRows.map((row) => row.role)).size).toBeLessThanOrEqual(1);
  });
});

describe("an invisible observer", () => {
  beforeEach(() => {
    classAt(0);
    db.participants.push({
      userId: "staff-1",
      role: "staff",
      invisible: true,
      leftAt: null,
      joinedAt: null,
    });
  });

  it("cannot publish, and cannot moderate", async () => {
    const result = await joinStudio("sess-1", "staff-1", NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.canPublish).toBe(false);
    // Staff observe. An invisible presence able to end a lesson is a much
    // larger power than the one being granted.
    expect(result.canModerate).toBe(false);
  });

  it("is logged where reads are logged", async () => {
    /**
     * Invisible to the room, never invisible to the audit — the same
     * obligation as reading somebody's conversation, and the reason the
     * capability is grantable at all.
     */
    await joinStudio("sess-1", "staff-1", NOW);

    expect(db.accessLogs).toHaveLength(1);
    expect(db.accessLogs[0]).toMatchObject({
      userId: "staff-1",
      kind: "thread.read",
      outcome: "ok",
    });
  });

  it("does not write an access log for an ordinary participant", async () => {
    // Otherwise the reveal log fills with every student joining their own
    // class, and the rows that matter are buried.
    await joinStudio("sess-1", "student-1", NOW);
    expect(db.accessLogs).toHaveLength(0);
  });
});

describe("before the migration is applied", () => {
  it("refuses politely instead of 500ing the classroom page", async () => {
    /**
     * The failure mode this guard exists for, and one this console has shipped
     * before: a query against a table the migration has not created throws
     * P2021, which becomes a blank error screen — for a student whose lesson
     * starts in two minutes, caused by an operational step nobody told them
     * about.
     *
     * Matched by Prisma's code, never by its message. A raw query against a
     * missing relation arrives as P2010 with the SQLSTATE in `meta.code`, so
     * both shapes are covered.
     */
    classAt(0);
    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: { studioRoom: { findUnique: ReturnType<typeof vi.fn> } };
    };
    // The room read is the first query a join makes.
    prisma.studioRoom.findUnique.mockRejectedValueOnce(
      Object.assign(new Error("relation does not exist"), { code: "P2021" }),
    );

    const result = await joinStudio("sess-1", "student-1", NOW);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("not-migrated");
      expect(result.message).toMatch(/nothing is wrong with your booking/i);
    }
  });

  it("still throws on a real database failure, which is not a migration problem", async () => {
    // Reporting an outage as "not set up yet" sends the on-call person to the
    // wrong system entirely.
    classAt(0);
    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: { studioRoom: { findUnique: ReturnType<typeof vi.fn> } };
    };
    prisma.studioRoom.findUnique.mockRejectedValueOnce(
      Object.assign(new Error("connection refused"), { code: "P1001" }),
    );

    await expect(joinStudio("sess-1", "student-1", NOW)).rejects.toThrow(/connection refused/);
  });

  it("still refuses politely when it is provisioning that finds no table", async () => {
    // A first arrival — no room yet — reaches `ensureStudioRoom`, whose upsert
    // is then the first statement to meet the missing table.
    classAt(0);
    db.room = null;
    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: { studioRoom: { upsert: ReturnType<typeof vi.fn> } };
    };
    prisma.studioRoom.upsert.mockRejectedValueOnce(Object.assign(new Error("relation does not exist"), { code: "P2021" }));

    const result = await joinStudio("sess-1", "student-1", NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("not-migrated");
  });
});

describe("the top of the hour, when everybody joins at once", () => {
  /**
   * Every join used to provision the room again (a session read and two
   * writes) and ask LiveKit to create it again (an API call), however many
   * times the class had already been joined. Both are first-join work.
   */
  it("provisions nothing when the room and this person's seat already exist", async () => {
    classAt(0);
    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: {
        studioRoom: { upsert: ReturnType<typeof vi.fn> };
        studioParticipant: { createMany: ReturnType<typeof vi.fn> };
      };
    };

    expect((await joinStudio("sess-1", "student-1", NOW)).ok).toBe(true);
    expect(prisma.studioRoom.upsert).not.toHaveBeenCalled();
    expect(prisma.studioParticipant.createMany).not.toHaveBeenCalled();
  });

  it("asks LiveKit for the room on the class's first join, and never again", async () => {
    classAt(0);
    await joinStudio("sess-1", "tutor-1", NOW);
    expect(ensureRoom).toHaveBeenCalledTimes(1);

    // What the first join recorded.
    db.room = { ...db.room!, status: "live", providerRoomId: "ibgram-room-1" };
    db.roomUpdates = [];
    const again = await joinStudio("sess-1", "student-1", NOW);

    expect(again.ok).toBe(true);
    expect(ensureRoom).toHaveBeenCalledTimes(1);
    // A live room with its provider id has nothing for this join to change.
    expect(db.roomUpdates).toEqual([]);
  });
});

describe("without a provider", () => {
  it("refuses rather than opening a room with no media", async () => {
    vi.resetModules();
    vi.doMock("../provider", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../provider")>();
      return {
        ...actual,
        providerStatus: () => ({
          configured: false as const,
          missing: ["LIVEKIT_API_KEY"],
          message: "no media provider configured",
        }),
      };
    });
    const { joinStudio: fresh } = await import("../join");
    classAt(0);

    const result = await fresh("sess-1", "student-1", NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("no-provider");
      // The person is told their booking is fine. A room that silently opens
      // with no media is worse: the tutor waits, the family waits, and nothing
      // says why.
      expect(result.message).toMatch(/nothing is wrong with your booking/i);
    }
  });
});

describe("the window holds after people are connected", () => {
  /**
   * The SFU refreshes a connected token by itself, so the window `decideJoin`
   * applies at the door said nothing about somebody who never left. The
   * tick's sweep is what ends an overrunning class.
   */
  it("ends a live room past its window, at the SFU and in the record", async () => {
    // A 60-minute class that started two hours ago: its doors closed at -45m.
    classAt(-120, { status: "live", providerRoomId: "ibgram-room-1" });

    expect(await endOverdueStudioRooms(NOW)).toBe(1);
    expect(endRoom).toHaveBeenCalledWith("ibgram-room-1");
    expect(db.roomUpdates).toContainEqual(expect.objectContaining({ status: "ended" }));
    expect(db.events).toContainEqual(expect.objectContaining({ kind: "moderation.end", actorUserId: null }));
    // The class's own end, once: guarded so a second end cannot move it.
    expect(db.sessionUpdates).toEqual([{ where: { id: "sess-1", endedAt: null }, data: { endedAt: NOW } }]);
  });

  it("leaves a class inside its window alone", async () => {
    classAt(-30, { status: "live", providerRoomId: "ibgram-room-1" });

    expect(await endOverdueStudioRooms(NOW)).toBe(0);
    expect(endRoom).not.toHaveBeenCalled();
    expect(db.roomUpdates).toEqual([]);
  });
});

describe("the name on the tile", () => {
  /**
   * The name rides in the signed token. The client cannot set its own (that
   * grant would let anybody rename themselves "Tutor"), so without it every
   * tile in the room showed the raw user id.
   */
  it("signs the person's own name into the token", async () => {
    classAt(0);
    db.user = { firstName: "Aarav", lastName: "Sandbox" };
    const result = await joinStudio("sess-1", "student-1", NOW);
    expect(result.ok).toBe(true);
    expect(issueToken).toHaveBeenCalledWith(expect.anything(), expect.anything(), "Aarav Sandbox");
  });

  it("falls back to the role, never to the id, when there is no name", async () => {
    classAt(0);
    db.user = { firstName: null, lastName: "  " };
    await joinStudio("sess-1", "student-1", NOW);
    expect(issueToken).toHaveBeenCalledWith(expect.anything(), expect.anything(), "Student");
  });
});

describe("late start is recorded from the tutor's first join", () => {
  it("stamps the minutes late and the actual start once, guarded so a rejoin cannot rewrite either", async () => {
    // The start time is new (audit item 96): it stayed null for every Studio
    // class. Same compare-and-swap as the minutes late.
    classAt(-7);
    const result = await joinStudio("sess-1", "tutor-1", NOW);

    expect(result.ok).toBe(true);
    expect(db.sessionUpdates).toEqual([
      { where: { id: "sess-1", lateStartMinutes: null }, data: { lateStartMinutes: 7 } },
      { where: { id: "sess-1", startedAt: null }, data: { startedAt: NOW } },
    ]);
  });

  it("does not record a start from a student's arrival", async () => {
    classAt(-3);
    await joinStudio("sess-1", "student-1", NOW);
    expect(db.sessionUpdates).toEqual([]);
  });

  it("still lets the tutor in when the column is not migrated yet", async () => {
    classAt(0);
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.teachingSession.updateMany).mockRejectedValueOnce(
      Object.assign(new Error("column missing"), { code: "P2022" }),
    );
    expect((await joinStudio("sess-1", "tutor-1", NOW)).ok).toBe(true);
  });
});
