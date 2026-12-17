import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Wire, person } from "./fake-class";

/**
 * "Mute students": the single mute, for every seat but a tutor's.
 *
 * The mute is a real power over another person and happens at the SFU, so
 * these run the real server action against a fake SFU and a fake database:
 * who is muted, who never is, what the record keeps, and the number the tutor
 * is told. The rule itself (`mayMute`) has its own tests in moderation.test.
 */

type Track = { sid: string; source: number; muted: boolean };
type Live = { identity: string; tracks: Track[] };

const MIC = 2;
const CAMERA = 1;

const db = vi.hoisted(() => ({
  caller: null as { userId: string; role: string; invisible: boolean } | null,
  seats: [] as { userId: string; role: string }[],
  rows: [] as { roomId: string; actorUserId: string; kind: string; payload: unknown }[],
}));
const sfu = vi.hoisted(() => ({
  people: [] as Live[],
  down: false,
  lists: 0,
  gets: 0,
  mute: vi.fn(async (_room: string, _identity: string, _sid: string, _muted: boolean) => ({})),
}));

vi.mock("@/lib/studio/seat", () => ({ participantOf: vi.fn(async () => db.caller) }));
vi.mock("@/lib/studio/provider", () => ({
  readProviderConfig: () => ({ url: "wss://sfu.test", apiKey: "key", apiSecret: "secret" }),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: { findUnique: vi.fn(async () => ({ providerRoomId: "lk-room-1" })) },
    studioParticipant: {
      // As the SQL would: one seat by id, or every seat whose role is not the one excluded.
      findMany: vi.fn(async ({ where }: { where: { userId?: string; role?: { not: string } } }) =>
        db.seats.filter((seat) => (where.userId ? seat.userId === where.userId : seat.role !== where.role?.not)),
      ),
    },
    studioEvent: {
      create: vi.fn(async ({ data }: { data: (typeof db.rows)[number] }) => {
        db.rows.push(data);
      }),
    },
  },
}));
vi.mock("livekit-server-sdk", () => ({
  TrackSource: { CAMERA: 1, MICROPHONE: 2 },
  RoomServiceClient: class {
    listParticipants = async () => {
      sfu.lists += 1;
      if (sfu.down) throw new Error("unreachable");
      return sfu.people;
    };
    getParticipant = async (_room: string, identity: string) => {
      sfu.gets += 1;
      if (sfu.down) throw new Error("unreachable");
      const one = sfu.people.find((live) => live.identity === identity);
      if (!one) throw new Error("participant not found");
      return one;
    };
    mutePublishedTrack = sfu.mute;
  },
}));
vi.mock("../actions", () => ({ recordChannelAction: vi.fn(), classroomSignalsAction: vi.fn(async () => []) }));

const { muteParticipantAction, muteStudentsAction } = await import("../poll-actions");
const { HandQueue } = await import("../HandQueue");

const live = (identity: string, mic: "on" | "off" | "none" = "on"): Live => ({
  identity,
  tracks: [
    { sid: `${identity}-cam`, source: CAMERA, muted: false },
    ...(mic === "none" ? [] : [{ sid: `${identity}-mic`, source: MIC, muted: mic === "off" }]),
  ],
});
const mutedWho = () => sfu.mute.mock.calls.map(([room, identity, sid]) => [room, identity, sid]);

beforeEach(() => {
  db.caller = { userId: "tutor-1", role: "tutor", invisible: false };
  db.seats = [
    { userId: "tutor-1", role: "tutor" },
    { userId: "tutor-2", role: "tutor" },
    { userId: "student-1", role: "student" },
    { userId: "student-2", role: "student" },
    { userId: "parent-1", role: "parent" },
  ];
  db.rows = [];
  sfu.people = ["tutor-1", "tutor-2", "student-1", "student-2", "parent-1"].map((identity) => live(identity));
  sfu.down = false;
  sfu.lists = 0;
  sfu.gets = 0;
  sfu.mute.mockClear();
});

afterEach(cleanup);

describe("muteStudentsAction", () => {
  it("mutes every seat's microphone but the tutors', asking the SFU once, and says how many", async () => {
    expect(await muteStudentsAction({ roomId: "room-1" })).toBe(3);

    expect(mutedWho()).toEqual([
      ["lk-room-1", "student-1", "student-1-mic"],
      ["lk-room-1", "student-2", "student-2-mic"],
      ["lk-room-1", "parent-1", "parent-1-mic"],
    ]);
    expect([sfu.lists, sfu.gets]).toEqual([1, 0]);
    // A row for each seat really muted, as the single mute keeps.
    expect(db.rows).toEqual(
      ["student-1", "student-2", "parent-1"].map((target) => ({
        roomId: "room-1",
        actorUserId: "tutor-1",
        kind: "moderation.mute",
        payload: { target, role: target.split("-")[0] },
      })),
    );
  });

  it("skips a tutor even when the room's rows hand one over", async () => {
    // The rule is checked against each row, not left to the query.
    const { prisma } = await import("@/lib/db");
    vi.mocked(prisma.studioParticipant.findMany).mockResolvedValueOnce(db.seats as never);

    expect(await muteStudentsAction({ roomId: "room-1" })).toBe(3);
    expect(mutedWho().map(([, identity]) => identity)).not.toContain("tutor-2");
    expect(mutedWho().map(([, identity]) => identity)).not.toContain("tutor-1");
  });

  it("counts only the seats it muted: not one already muted, one with no microphone, or one that has gone", async () => {
    sfu.people = [live("student-1"), live("student-2", "off"), live("parent-1", "none")];
    db.seats.push({ userId: "student-3", role: "student" });

    expect(await muteStudentsAction({ roomId: "room-1" })).toBe(1);
    expect(mutedWho()).toEqual([["lk-room-1", "student-1", "student-1-mic"]]);
    expect(db.rows).toHaveLength(1);
  });

  it("is the tutor's only", async () => {
    for (const caller of [
      { userId: "student-1", role: "student", invisible: false },
      { userId: "staff-1", role: "tutor", invisible: true },
      null,
    ]) {
      db.caller = caller;
      expect(await muteStudentsAction({ roomId: "room-1" })).toBeNull();
    }
    expect(sfu.mute).not.toHaveBeenCalled();
    expect(db.rows).toEqual([]);
  });

  it("answers that it could not ask, not that none needed muting, when the SFU cannot be reached", async () => {
    sfu.down = true;
    expect(await muteStudentsAction({ roomId: "room-1" })).toBeNull();
    expect(db.rows).toEqual([]);
  });
});

describe("muteParticipantAction, the single mute it is built on", () => {
  it("mutes the one seat named, asking the SFU about that seat alone", async () => {
    expect(await muteParticipantAction({ roomId: "room-1", identity: "student-2" })).toBe(1);
    expect(mutedWho()).toEqual([["lk-room-1", "student-2", "student-2-mic"]]);
    expect([sfu.lists, sfu.gets]).toEqual([0, 1]);
  });

  it("never mutes a tutor", async () => {
    expect(await muteParticipantAction({ roomId: "room-1", identity: "tutor-2" })).toBe(0);
    expect(sfu.mute).not.toHaveBeenCalled();
  });
});

describe("the Mute students button", () => {
  it("mutes the class and says how many, for the tutor only", async () => {
    const wire = new Wire();
    const room = wire.join(person("tutor"));
    render(
      <HandQueue
        room={room as never}
        roomId="room-1"
        role="tutor"
        canModerate
        participants={[{ identity: "student-1", name: "Asha", isLocal: false, muted: false }]}
        spotlight={null}
        onSpotlight={() => {}}
      />,
    );

    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Mute students" })));
    expect(await screen.findByRole("status")).toHaveTextContent("Muted 3 people. They can unmute themselves.");
  });

  it("says the class could not be reached, never that nobody needed muting, when the SFU does not answer", async () => {
    sfu.down = true;
    const wire = new Wire();
    const room = wire.join(person("tutor"));
    render(
      <HandQueue
        room={room as never}
        roomId="room-1"
        role="tutor"
        canModerate
        participants={[{ identity: "student-1", name: "Asha", isLocal: false, muted: false }]}
        spotlight={null}
        onSpotlight={() => {}}
      />,
    );

    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Mute students" })));
    expect(await screen.findByRole("status")).toHaveTextContent("Could not reach the class to mute it. Try again.");
  });

  it("is not offered to a student", async () => {
    const wire = new Wire();
    const room = wire.join(person("student"));
    render(
      <HandQueue
        room={room as never}
        roomId="room-1"
        role="student"
        canModerate={false}
        participants={[{ identity: "student-2", name: "Ben", isLocal: false, muted: false }]}
        spotlight={null}
        onSpotlight={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: "Mute students" })).toBeNull();
  });
});
