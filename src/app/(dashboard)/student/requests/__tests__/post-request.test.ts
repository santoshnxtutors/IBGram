import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

/**
 * The only writer of `StudentRequest`.
 *
 * Before it, the tutor's request feed was empty by construction and no
 * proposal could exist. The failures worth a test are the ones that would
 * still LOOK like a working form — a request posted, a success message shown,
 * and no tutor ever seeing it:
 *
 *   1. **The slug is a tutor's own, not one the form derived.** Three writers
 *      slug `TutorSubject` three different ways, and live slugs carry
 *      parentheses and colons. A request is only matchable if its slug is
 *      byte-for-byte one a reachable tutor has, so it is re-read from that row.
 *   2. **Mode and urgency are the feed's own sets.** `requestFeed` drops a row
 *      outside them without a word; a value it would drop is refused here,
 *      with a sentence, instead of being stored for nobody.
 *   3. **Nothing a tutor reads before acceptance can carry a phone.** The
 *      grade and the area are shown to every matching tutor while the family
 *      is still masked.
 *   4. **The student is the session's**, and closing is scoped the same way: an
 *      id from the form cannot reach another family's request.
 *   5. **"Posted" names who actually sees it.** The number comes from the
 *      feed's own matcher, and a request nobody's feed would show is refused
 *      with a way forward instead of being stored under a success message.
 */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const db = {
  tutor: { findMany: vi.fn() },
  tutorSubject: { findFirst: vi.fn() },
  tutorLocation: { findFirst: vi.fn() },
  studentRequest: { findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  tutorProposal: { updateMany: vi.fn() },
  $transaction: vi.fn(),
};

/** What `REACHABLE_TUTOR` asks for: a tutor whose feed exists and is not empty by rule. */
const REACHABLE = {
  verified: true,
  deletedAt: null,
  status: "active",
  approved: true,
  acceptingStudents: true,
  owner: { is: { accountType: "tutor" } },
};

const ONLINE_AND_HOME = {
  citySlug: "gurugram",
  onlineTutoringAvailable: true,
  homeTutoringAvailable: true,
  hybridTutoringAvailable: false,
};

/** A tutor as `audienceOf` selects one: by default, one the request below reaches. */
function tutor(over: Record<string, unknown> = {}) {
  return {
    id: "t-1",
    verified: true,
    status: "active",
    approved: true,
    acceptingStudents: true,
    subjects: [{ subjectSlug: "english-(second-language)", curriculum: "IGCSE" }],
    curriculums: [],
    locations: [ONLINE_AND_HOME],
    ...over,
  };
}
const h = { getServerUser: vi.fn() };

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));

const { postStudentRequest, closeStudentRequest } = await import("../actions");
// The real sets, not copies: the point of point 2 is that these ARE the reader's.
const { MODES, URGENCIES } = await import("@/app/(dashboard)/tutor/_lib/t2-data");

function form(over: Record<string, string> = {}): FormData {
  const data = new FormData();
  const fields: Record<string, string> = {
    curriculum: "IGCSE",
    subjectSlug: "english-(second-language)",
    grade: "IGCSE Grade 10",
    mode: "online",
    urgency: "this-week",
    budgetBand: "",
    citySlug: "",
    areaName: "",
    ...over,
  };
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

/** The `data` of the one row a test wrote. */
const written = () => db.studentRequest.create.mock.calls[0]![0].data as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({
    id: "u-s-1",
    email: "aarav@example.com",
    firstName: "Aarav",
    lastName: "Sharma",
    accountType: "student",
  });
  db.tutorSubject.findFirst.mockResolvedValue({
    subjectSlug: "english-(second-language)",
    subjectName: "English (Second Language)",
  });
  db.tutorLocation.findFirst.mockResolvedValue({ citySlug: "gurugram", cityName: "Gurugram" });
  db.tutor.findMany.mockResolvedValue([tutor()]);
  db.studentRequest.findFirst.mockResolvedValue(null);
  db.studentRequest.create.mockResolvedValue({ id: "r-1" });
  db.studentRequest.updateMany.mockResolvedValue({ count: 1 });
  db.tutorProposal.updateMany.mockResolvedValue({ count: 2 });
  // The interactive form: the callback runs against the same mocks.
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
});

describe("postStudentRequest — who may post", () => {
  it("refuses a signed-out caller before it reads anything", async () => {
    h.getServerUser.mockResolvedValue(null);

    const reply = await postStudentRequest(form());

    expect(reply.ok).toBe(false);
    expect(db.tutorSubject.findFirst).not.toHaveBeenCalled();
  });

  it("refuses a tutor account, which the layout's redirect does not cover", async () => {
    // A server action is an endpoint of its own. A tutor's request would put
    // a tutor's initial in other tutors' feeds as if they were a family.
    h.getServerUser.mockResolvedValue({ id: "u-t-1", email: "t@example.com", accountType: "tutor" });

    const reply = await postStudentRequest(form());

    expect(reply.ok).toBe(false);
    expect(db.studentRequest.create).not.toHaveBeenCalled();
  });
});

describe("postStudentRequest — the row it writes", () => {
  it("stores the tutor's own slug and name, exactly as their row has them", async () => {
    // Point 1. `english-(second-language)` is a real live slug, written by the
    // admin edit form. Any slug function the family side ran would produce
    // `english-second-language`, which matches no tutor and fails silently.
    const reply = await postStudentRequest(form({ subjectSlug: "english-(second-language)" }));

    expect(reply.ok).toBe(true);
    const where = db.tutorSubject.findFirst.mock.calls[0]![0].where;
    expect(where).toEqual({
      tutor: REACHABLE,
      subjectSlug: "english-(second-language)",
      curriculum: { in: ["IGCSE", "BOTH"] },
    });
    expect(written()).toMatchObject({
      studentId: "u-s-1",
      subjectSlug: "english-(second-language)",
      subjectName: "English (Second Language)",
      curriculum: "IGCSE",
      grade: "IGCSE Grade 10",
      mode: "online",
      urgency: "this-week",
    });
  });

  it("takes the subject's name from the tutor's row, never from the form", async () => {
    const data = form();
    data.set("subjectName", "Call me on 98100 00000");

    await postStudentRequest(data);

    expect(written().subjectName).toBe("English (Second Language)");
  });

  it("refuses a subject no reachable tutor teaches, and writes nothing", async () => {
    // Only verified, signed-in tutors who are taking students receive the
    // feed, so a subject taught by none of them is a request posted into a
    // room with nobody in it.
    db.tutorSubject.findFirst.mockResolvedValue(null);

    const reply = await postStudentRequest(form({ subjectSlug: "astrology" }));

    expect(reply).toEqual({
      ok: false,
      error: "Pick a subject from the list — no tutor taking new students teaches that one now.",
    });
    expect(db.studentRequest.create).not.toHaveBeenCalled();
  });

  it("lets an IB family ask for a subject only a BOTH-tagged tutor teaches", async () => {
    // `matchOpenRequests` treats BOTH as a wildcard, so this request reaches
    // that tutor. The form now lists such a subject under IB, and the action
    // must accept what the form offers — and store the family's curriculum,
    // not the tutor's "either".
    db.tutorSubject.findFirst.mockResolvedValue({ subjectSlug: "economics-hl", subjectName: "Economics HL" });
    db.tutor.findMany.mockResolvedValue([tutor({ subjects: [{ subjectSlug: "economics-hl", curriculum: "BOTH" }] })]);

    const reply = await postStudentRequest(form({ curriculum: "IB", subjectSlug: "economics-hl" }));

    expect(reply.ok).toBe(true);
    expect(db.tutorSubject.findFirst.mock.calls[0]![0].where.curriculum).toEqual({ in: ["IB", "BOTH"] });
    expect(written().curriculum).toBe("IB");
  });

  it("asks for the child's own curriculum, never BOTH", async () => {
    // A student studies one. A BOTH request would reach every tutor of the
    // subject in either curriculum, which is not what any family is asking.
    const reply = await postStudentRequest(form({ curriculum: "BOTH" }));

    expect(reply.ok).toBe(false);
    expect(db.tutorSubject.findFirst).not.toHaveBeenCalled();
  });

  it("writes only modes and urgencies the feed keeps", async () => {
    // Point 2, from the writing side: whatever was stored, the reader's own
    // filter would keep it.
    await postStudentRequest(form({ mode: "online", urgency: "immediate" }));

    expect(MODES.has(written().mode as string)).toBe(true);
    expect(URGENCIES.has(written().urgency as string)).toBe(true);
  });

  it("refuses a mode the feed would drop, before reading anything", async () => {
    // The CHECK constraint would refuse it too, as a raw Postgres error. The
    // family gets a sentence instead of a stack trace.
    const reply = await postStudentRequest(form({ mode: "telepathy" }));

    expect(reply.ok).toBe(false);
    expect(db.tutorSubject.findFirst).not.toHaveBeenCalled();
  });

  it("refuses an urgency the feed would drop", async () => {
    const reply = await postStudentRequest(form({ urgency: "yesterday" }));

    expect(reply.ok).toBe(false);
    expect(db.studentRequest.create).not.toHaveBeenCalled();
  });

  it("keeps no city or area on an online request, whatever the form sent", async () => {
    // Matching ignores geography for online, and the column is documented as
    // null for an online-only ask. An area left on one would show tutors a
    // locality that means nothing.
    await postStudentRequest(form({ mode: "online", citySlug: "gurugram", areaName: "DLF Phase 5" }));

    expect(db.tutorLocation.findFirst).not.toHaveBeenCalled();
    expect(written()).toMatchObject({ citySlug: null, cityName: null, areaName: null });
  });

  it("stores the city as a tutor's location names it, for lessons at home", async () => {
    await postStudentRequest(form({ mode: "home", citySlug: "gurugram", areaName: "DLF Phase 5" }));

    expect(db.tutorLocation.findFirst.mock.calls[0]![0].where).toMatchObject({
      citySlug: "gurugram",
      isActive: true,
      tutor: { verified: true, deletedAt: null },
    });
    expect(written()).toMatchObject({
      mode: "home",
      citySlug: "gurugram",
      cityName: "Gurugram",
      areaName: "DLF Phase 5",
    });
  });

  it("asks for a city before reading anything when lessons are at home", async () => {
    // An in-person request with no city matches no tutor at all.
    const reply = await postStudentRequest(form({ mode: "hybrid", citySlug: "" }));

    expect(reply.ok).toBe(false);
    expect(db.tutorSubject.findFirst).not.toHaveBeenCalled();
  });

  it("refuses a city no verified tutor travels to", async () => {
    db.tutorLocation.findFirst.mockResolvedValue(null);

    const reply = await postStudentRequest(form({ mode: "home", citySlug: "hyderabad" }));

    expect(reply.ok).toBe(false);
    expect(db.studentRequest.create).not.toHaveBeenCalled();
  });

  it("refuses a phone number or an email in the area or the grade, however it is written", async () => {
    // Point 3. Both are read by every matching tutor before the family has
    // accepted anyone, which is exactly what the masking is for. The shapes
    // are the ones families here actually type: spaced, run together, with a
    // country code, a landline with its STD code, a Gulf mobile.
    for (const over of [
      { mode: "home", citySlug: "gurugram", areaName: "Sector 56, call 98100 00000" },
      { grade: "Grade 10 aarav@example.com" },
      { grade: "Grade 10, 9810000000" },
      { grade: "Grade 10 +91-98100-00000" },
      { mode: "home", citySlug: "gurugram", areaName: "DLF Phase 5 (0124) 456 7890" },
      { grade: "Year 12, dad on +971 50 123 4567" },
    ]) {
      const reply = await postStudentRequest(form(over));
      expect(reply.ok, JSON.stringify(over)).toBe(false);
    }
    expect(db.studentRequest.create).not.toHaveBeenCalled();
  });

  it("lets ordinary grades and localities through, year ranges included", async () => {
    // The other direction, and the one that broke: a family typing an
    // ordinary grade was told to remove their phone number. The guard counted
    // characters, so "Grade 11 - 12" was a seven-character run; and "Year 12
    // (2026-27)" holds eight digits even counted properly, which is why the
    // year is skipped. A sector or a flat number is not a phone either —
    // refusing "Sector 56" would make the area field unusable in exactly the
    // city most tutors are in.
    for (const over of [
      { mode: "home", citySlug: "gurugram", areaName: "Sector 56", grade: "IB MYP Year 4-5 (Grades 9-10)" },
      { grade: "Grade 11 - 12" },
      { grade: "Year 12 (2026-27)" },
      { grade: "DP1 2025-2026" },
      { grade: "Grades 11-12 (2025-2026)" },
      { mode: "home", citySlug: "gurugram", areaName: "Flat 1204, Tower 3, Sector 56" },
    ]) {
      const reply = await postStudentRequest(form(over));
      expect(reply.ok, JSON.stringify(over)).toBe(true);
    }
  });

  it("stores a listed budget band exactly as the tutor will read it", async () => {
    await postStudentRequest(form({ budgetBand: "₹800 to ₹1,200 an hour" }));

    expect(written().budgetBand).toBe("₹800 to ₹1,200 an hour");
  });

  it("stores no band as null, not as an empty string", async () => {
    // "Not sure yet" is the absence of a band. An empty string is a band whose
    // text is nothing, and every reader would have to know to treat it as
    // missing.
    await postStudentRequest(form({ budgetBand: "" }));

    expect(written().budgetBand).toBeNull();
  });

  it("refuses a budget that is not on the list", async () => {
    // A typed figure is the anchor the band exists to avoid.
    const reply = await postStudentRequest(form({ budgetBand: "1500" }));

    expect(reply.ok).toBe(false);
    expect(db.studentRequest.create).not.toHaveBeenCalled();
  });

  it("refuses a second open request for the same subject", async () => {
    // The same card twice in every matching tutor's feed is two tutors
    // pitching for one family's one need.
    db.studentRequest.findFirst.mockResolvedValue({ id: "r-open" });

    const reply = await postStudentRequest(form());

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.error).toContain("already have an open request for English (Second Language)");
    expect(db.studentRequest.findFirst.mock.calls[0]![0].where).toEqual({
      studentId: "u-s-1",
      status: "open",
      subjectSlug: "english-(second-language)",
      curriculum: "IGCSE",
    });
    expect(db.studentRequest.create).not.toHaveBeenCalled();
  });

  it("says how many tutors can see it, counted by the feed's own matcher", async () => {
    // Point 5. Teaching the subject is not enough: a tutor who only teaches at
    // home never sees an online request, so "verified tutors who teach it can
    // see it" overclaimed. Of these three, two would.
    db.tutor.findMany.mockResolvedValue([
      tutor({ id: "t-1" }),
      tutor({ id: "t-2", locations: [{ ...ONLINE_AND_HOME, onlineTutoringAvailable: false }] }),
      tutor({ id: "t-3" }),
    ]);

    const reply = await postStudentRequest(form({ mode: "online" }));

    expect(reply).toEqual({ ok: true, message: "Posted. 2 tutors can see it now, and proposals arrive on your Tutors page." });
  });

  it("counts only tutors whose feed exists: verified, taking students, signed in as a tutor", async () => {
    // The onboarding scripts make verified profiles with no login. They are
    // shown to families, but `requestFeed` is only ever built for a tutor's
    // own session, so they can never see a request.
    await postStudentRequest(form());

    expect(db.tutor.findMany.mock.calls[0]![0].where).toEqual({
      ...REACHABLE,
      subjects: { some: { subjectSlug: { equals: "english-(second-language)", mode: "insensitive" } } },
    });
  });

  it("refuses, writing nothing, a request no tutor's feed would show, and says what would reach one", async () => {
    // The city list is every subject's, so the city and the subject can each
    // have a tutor without any one tutor having both. Stored, this was a
    // "Posted" for a request nobody would ever see.
    db.tutor.findMany.mockResolvedValue([
      tutor({ locations: [{ ...ONLINE_AND_HOME, citySlug: "noida", onlineTutoringAvailable: false }] }),
    ]);

    const reply = await postStudentRequest(form({ mode: "home", citySlug: "gurugram", areaName: "DLF Phase 5" }));

    expect(reply.ok).toBe(false);
    if (!reply.ok) {
      expect(reply.error).toContain("at home in Gurugram");
      expect(reply.error).toContain("nobody would see this request");
      expect(reply.error).toContain("Ask for online lessons instead");
    }
    expect(db.studentRequest.create).not.toHaveBeenCalled();
  });

  it("says the section is off, rather than throwing, when the table is missing", async () => {
    db.studentRequest.findFirst.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("The table `StudentRequest` does not exist", {
        code: "P2021",
        clientVersion: "6.19.3",
      }),
    );

    const reply = await postStudentRequest(form());

    expect(reply).toEqual({
      ok: false,
      error: "Requests are not switched on here yet — the database migration for them has not run.",
    });
  });
});

describe("closeStudentRequest", () => {
  it("closes only the session's own open request, with the reason it was given", async () => {
    // Point 4. The id is a claim from a browser; the `where` is what stops it
    // naming another family's request.
    const reply = await closeStudentRequest({ requestId: "r-1", outcome: "found-elsewhere" });

    expect(reply.ok).toBe(true);
    expect(db.studentRequest.updateMany.mock.calls[0]![0]).toEqual({
      where: { id: "r-1", studentId: "u-s-1", status: "open" },
      data: { status: "closed", closedAt: expect.any(Date), closeReason: "found-elsewhere" },
    });
  });

  it("expires the pitches still waiting on it, as the state machine allows", async () => {
    // Left alone they sit under "Still in play" on each tutor's screen for a
    // family that has gone. The list is `canTransition`'s, so a booked or
    // declined pitch is never touched.
    await closeStudentRequest({ requestId: "r-1", outcome: "withdrawn" });

    expect(db.tutorProposal.updateMany.mock.calls[0]![0]).toEqual({
      where: { requestId: "r-1", state: { in: ["sent", "viewed", "replied"] } },
      data: { state: "expired", closedAt: expect.any(Date) },
    });
  });

  it("expires nothing when the request was not open, or not this family's", async () => {
    db.studentRequest.updateMany.mockResolvedValue({ count: 0 });

    const reply = await closeStudentRequest({ requestId: "r-someone-else", outcome: "withdrawn" });

    expect(reply.ok).toBe(false);
    expect(db.tutorProposal.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a reason that is not one of the two, before writing", async () => {
    // Found elsewhere and withdrawn are different events — one is a lost deal
    // and one a need that went away — and a blank is neither.
    const reply = await closeStudentRequest({ requestId: "r-1", outcome: "meh" });

    expect(reply.ok).toBe(false);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
