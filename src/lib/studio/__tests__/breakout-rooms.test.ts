import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Ending a class closes every group it could have split into, and leaves the
 * media server alone when it never split, which is nearly every class.
 *
 * The two failures are not equal. Four calls nobody needed cost a moment; a
 * group left talking after End is children in a room with no tutor. So a check
 * that cannot answer closes the rooms.
 */

const db = vi.hoisted(() => ({
  events: [] as Array<{ roomId: string; kind: string }>,
  down: false,
}));
const endRoom = vi.hoisted(() => vi.fn<(name: string) => Promise<void>>(async () => undefined));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioEvent: {
      findFirst: vi.fn(async ({ where }: { where: { roomId: string; kind: string } }) => {
        if (db.down) throw new Error("connection reset");
        return db.events.find((row) => row.roomId === where.roomId && row.kind === where.kind) ?? null;
      }),
    },
  },
}));
vi.mock("../provider", () => ({
  getProvider: () => ({ endRoom }),
  providerRoomName: (roomId: string) => `ibgram-${roomId}`,
}));

const { endBreakoutRooms } = await import("../breakout-rooms");

const EVERY_GROUP = ["ibgram-room-1-b1", "ibgram-room-1-b2", "ibgram-room-1-b3", "ibgram-room-1-b4"];
const closed = () => endRoom.mock.calls.map(([name]) => name);

beforeEach(() => {
  db.events = [];
  db.down = false;
  endRoom.mockClear();
});

describe("endBreakoutRooms", () => {
  it("asks the media server nothing when this class never split", async () => {
    db.events = [
      { roomId: "room-1", kind: "join" },
      { roomId: "room-2", kind: "breakout.open" },
    ];
    await endBreakoutRooms("room-1");
    expect(closed()).toEqual([]);
  });

  it("closes every group of a class that did, recalled or not", async () => {
    db.events = [
      { roomId: "room-1", kind: "breakout.open" },
      { roomId: "room-1", kind: "breakout.recall" },
    ];
    await endBreakoutRooms("room-1");
    expect(closed()).toEqual(EVERY_GROUP);
  });

  it("still closes them when it cannot tell whether the class split", async () => {
    db.down = true;
    await endBreakoutRooms("room-1");
    expect(closed()).toEqual(EVERY_GROUP);
  });
});
