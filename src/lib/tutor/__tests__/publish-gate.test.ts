import type { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";

import { storedProfileVerdict } from "../publish-gate";

/**
 * The server's completeness verdict, from the stored rows, must agree with the
 * editor's live track: same weights, same required fields, same 120-character
 * introduction, levels required on every subject.
 */

// 131 characters: past the 120 an introduction needs.
const INTRO =
  "I have taught IB Physics for nine years, examine for the IB, and help students turn their past-paper mistakes into marks they keep.";

function row(overrides: Record<string, unknown> = {}) {
  return {
    hourlyRate: { toString: () => "2500.00" },
    experienceYears: 9,
    bio: "Physics, made clear.",
    about: INTRO,
    avatarUrl: "/api/media/tutor-photos/asha.jpg",
    profile: { languages: ["English"], education: "MSc Physics", metadata: { teachingModes: ["online"] } },
    subjects: [{ subjectName: "Physics", level: "HL" }],
    curriculums: [{ curriculum: "IB" }],
    locations: [{ onlineTutoringAvailable: true, homeTutoringAvailable: false, hybridTutoringAvailable: false }],
    _count: { assets: 0 },
    ...overrides,
  };
}

const db = (value: unknown) => ({ tutor: { findUnique: async () => value } }) as unknown as Prisma.TransactionClient;

describe("storedProfileVerdict", () => {
  it("passes a complete profile, reading the longer of bio and about as the introduction", async () => {
    const verdict = await storedProfileVerdict(db(row()), "t-1");
    expect(verdict?.canPublish).toBe(true);
    expect(verdict?.percent).toBe(100);
  });

  it("blocks a subject with no level, as the editor does", async () => {
    const verdict = await storedProfileVerdict(db(row({ subjects: [{ subjectName: "Physics", level: null }] })), "t-1");
    expect(verdict?.canPublish).toBe(false);
    expect(verdict?.blocking).toContain("subjects");
  });

  it("counts a level carried in an older subject name, as the editor's track does", async () => {
    const verdict = await storedProfileVerdict(db(row({ subjects: [{ subjectName: "Mathematics AA HL", level: null }] })), "t-1");
    expect(verdict?.fields.find((field) => field.field === "subjects")?.done).toBe(true);
  });

  it("blocks a short introduction and a missing rate", async () => {
    const verdict = await storedProfileVerdict(db(row({ about: "", hourlyRate: null })), "t-1");
    expect(verdict?.blocking).toEqual(expect.arrayContaining(["intro", "rates"]));
  });

  it("reads modes from the location rows when the metadata has none", async () => {
    const verdict = await storedProfileVerdict(
      db(row({ profile: { languages: [], education: null, metadata: null } })),
      "t-1",
    );
    expect(verdict?.fields.find((field) => field.field === "modes")?.done).toBe(true);
  });

  it("answers null for a tutor that does not exist", async () => {
    await expect(storedProfileVerdict(db(null), "missing")).resolves.toBeNull();
  });
});
