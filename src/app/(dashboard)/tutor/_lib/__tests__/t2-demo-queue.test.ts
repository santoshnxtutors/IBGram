import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TutorContext } from "../t2-data";

/**
 * The tutor's demo desk, and a student that tutor blocked.
 *
 * The backend books no demo across a block. It writes the request as a
 * `DemoRequest` with no booking, for the admin desk, which is exactly the
 * shape of the `unbooked` asks this desk also lists, subject and notes
 * included. Without a filter here, the block would only move the blocked
 * student's words from one list on the page to the next one down.
 */

const db = {
  demoBooking: { findMany: vi.fn() },
  demoRequest: { findMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn() }));

const { demoQueue } = await import("../t2-data");

/** Two different ids on purpose: `UserBlock` keys on the User, `DemoRequest` on the Tutor row. */
const CTX = { tutorId: "tutor-row-1", userId: "tutor-user-1" } as TutorContext;

beforeEach(() => {
  vi.clearAllMocks();
  db.demoBooking.findMany.mockResolvedValue([]);
  db.demoRequest.findMany.mockResolvedValue([]);
});

describe("demoQueue: asks with no booking", () => {
  it("leaves out every ask from a student this tutor blocked, matched on the tutor's User id", async () => {
    await demoQueue(CTX);

    expect(db.demoRequest.findMany.mock.calls[0]![0].where).toMatchObject({
      tutorId: "tutor-row-1",
      demoBookingId: null,
      student: { blocksReceived: { none: { blockerId: "tutor-user-1" } } },
    });
  });
});
