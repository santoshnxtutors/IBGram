import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TutorContext } from "../t2-data";

/**
 * The tutor's proposal row, and the one moment it carries the family.
 *
 * A booked proposal used to tell the tutor "Booked" and nothing else: the
 * family's name, email and phone reached them only as prose in a
 * `DemoRequest` note on a different screen. `proposalsSent` now carries them
 * on the row itself — and on no other row, because before booking the family
 * is masked everywhere a tutor looks:
 *
 *   1. **Booked, and only booked.** A sent, viewed, replied or declined pitch
 *      carries no contact, even if a future edit to the SQL lets the columns
 *      through. The SQL's `CASE` is the first lock and `contactOf` the second.
 *   2. **The phone is the profile's.** `User` has no phone column; the booking
 *      note quotes `StudentProfile.phone`, and the row must name the same one.
 *   3. **A family with no name is still reachable.** The name falls back to the
 *      email, exactly as the booking note does.
 */

const db = { $queryRaw: vi.fn() };

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn() }));

const { proposalsSent } = await import("../t2-data");

const CTX = { tutorId: "t-1" } as TutorContext;
const PAST = new Date("2026-11-20T10:00:00Z");

type Row = Record<string, unknown>;

/** A row as `myProposals` selects it, contact columns filled in. */
function row(over: Row = {}): Row {
  return {
    id: "p-1",
    requestId: "r-1",
    tutorId: "t-1",
    state: "booked",
    declineReason: null,
    pitch: "I would start with the IA criteria, since that is where most of the marks are.",
    rate: "1200.00",
    currency: "INR",
    slots: [PAST],
    sentAt: PAST,
    viewedAt: PAST,
    repliedAt: null,
    closedAt: PAST,
    subjectName: "Physics HL",
    grade: "IB DP Year 1 (Grade 11)",
    areaName: "DLF Phase 5",
    contactFirstName: "Aarav",
    contactLastName: "Sharma",
    contactEmail: "aarav@example.com",
    contactPhone: "+91 98100 00000",
    ...over,
  };
}

async function views(rows: Row[]) {
  db.$queryRaw.mockResolvedValue(rows);
  const sent = await proposalsSent(CTX);
  if (sent.state !== "ready") throw new Error("expected a ready view");
  return sent.proposals;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("proposalsSent — the family's contact", () => {
  it("puts the family's name, email and phone on a booked proposal", async () => {
    const [view] = await views([row()]);

    expect(view!.contact).toEqual({
      name: "Aarav Sharma",
      email: "aarav@example.com",
      phone: "+91 98100 00000",
    });
  });

  it("carries no contact on any pitch the family has not booked, whatever the query returned", async () => {
    // Point 1. The rows below arrive WITH contact columns — what an edit that
    // dropped the SQL's CASE would hand back — and still reveal nothing.
    const rows = ["sent", "viewed", "replied", "declined", "withdrawn", "expired"].map((state, index) =>
      row({ id: `p-${index}`, state, declineReason: state === "declined" ? "The rate is more than we can pay" : null }),
    );

    for (const view of await views(rows)) {
      expect(view.contact).toBeNull();
    }
  });

  it("asks the database for the contact only on booked rows", async () => {
    // The first lock, checked where it lives: the email and the phone are not
    // selected at all for a pitch that is still masked.
    await views([]);

    const sql = (db.$queryRaw.mock.calls[0]![0] as readonly string[]).join("?");
    expect(sql).toMatch(/CASE WHEN p\."state" = 'booked' THEN u\."email" END/);
    expect(sql).toMatch(/CASE WHEN p\."state" = 'booked' THEN sp\."phone" END/);
    // Point 2: `User` has no phone, so the phone must come off the profile.
    expect(sql).toContain('LEFT JOIN "StudentProfile" sp ON sp."userId" = r."studentId"');
  });

  it("names a family with no name by their email, as the booking note does", async () => {
    // Point 3.
    const [view] = await views([row({ contactFirstName: null, contactLastName: null })]);

    expect(view!.contact?.name).toBe("aarav@example.com");
  });

  it("keeps a booked family with no phone reachable by email", async () => {
    // No `StudentProfile` row is a real account — an admin-created one may
    // have none. A missing phone is not a reason to hide the email.
    const [view] = await views([row({ contactPhone: null })]);

    expect(view!.contact).toEqual({ name: "Aarav Sharma", email: "aarav@example.com", phone: "" });
  });

  it("shows nothing when the request behind a booked pitch is gone", async () => {
    // `StudentRequest` cascades with the account. The LEFT JOIN then has no
    // family to name, and an empty contact panel would read as a broken page.
    const [view] = await views([
      row({ subjectName: null, contactFirstName: null, contactLastName: null, contactEmail: null, contactPhone: null }),
    ]);

    expect(view!.contact).toBeNull();
    expect(view!.subjectName).toBe("Request withdrawn");
  });
});
