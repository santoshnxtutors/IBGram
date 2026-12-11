import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { Prisma } from "@prisma/client";

/**
 * "Ask for a tutor", RENDERED.
 *
 * The action's tests prove what a post writes. These ask whether the page a
 * family actually opens offers the right things to post — because the
 * failure here is silent: a form whose subject list came from anywhere but
 * the tutors' own rows posts requests that match nobody, and the page still
 * says "Posted".
 *
 * Prisma and the session are mocked; `loadRequestDesk` runs for real.
 */
const db = vi.hoisted(() => ({
  user: vi.fn(),
  requests: vi.fn(),
  subjects: vi.fn(),
  locations: vi.fn(),
  profile: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/student/requests",
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {
    throw new Error("redirect");
  },
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: db.user }));
vi.mock("@/lib/db", () => {
  const prisma = {
    studentRequest: { findMany: db.requests },
    tutorSubject: { findMany: db.subjects },
    tutorLocation: { findMany: db.locations },
    studentProfile: { findUnique: db.profile },
  };
  return { prisma, default: prisma };
});

const Page = (await import("../page")).default;

const NOW = Date.now();
const DAY = 24 * 60 * 60_000;

function request(over: Record<string, unknown> = {}) {
  return {
    id: "r-1",
    subjectName: "Physics HL",
    curriculum: "IB",
    grade: "IB DP Year 1 (Grade 11)",
    mode: "online",
    cityName: null,
    areaName: null,
    urgency: "this-week",
    budgetBand: null,
    status: "open",
    closeReason: null,
    createdAt: new Date(NOW - 2 * DAY),
    _count: { proposals: 0 },
    ...over,
  };
}

/** React writes `<!-- -->` between adjacent text children. */
async function markup(): Promise<string> {
  return renderToStaticMarkup(await Page()).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  vi.clearAllMocks();
  db.user.mockResolvedValue({ id: "u-s-1", email: "aarav@example.com", accountType: "student" });
  db.requests.mockResolvedValue([]);
  db.subjects.mockResolvedValue([
    { tutorId: "t-1", curriculum: "IGCSE", subjectSlug: "english-(second-language)", subjectName: "English (Second Language)" },
    { tutorId: "t-2", curriculum: "IGCSE", subjectSlug: "english-(second-language)", subjectName: "English (Second Language)" },
    // The same tutor at a second level is still one tutor.
    { tutorId: "t-2", curriculum: "IGCSE", subjectSlug: "english-(second-language)", subjectName: "English (Second Language)" },
    { tutorId: "t-3", curriculum: "IB", subjectSlug: "physics-hl", subjectName: "Physics HL" },
  ]);
  db.locations.mockResolvedValue([{ tutorId: "t-1", citySlug: "gurugram", cityName: "Gurugram" }]);
  db.profile.mockResolvedValue({
    curriculum: "IGCSE",
    grade: "IGCSE Grade 10",
    learningModes: ["online"],
    city: "Gurugram",
  });
});

describe("the request form", () => {
  it("offers a subject as the slug the tutor's row stores, never one it derived", async () => {
    const html = await markup();

    expect(html).toContain('value="english-(second-language)"');
    // Two distinct tutors, though three rows: the count is people, not rows.
    expect(html).toContain("English (Second Language) · 2 tutors");
  });

  it("asks only for subjects with a tutor behind them whose feed exists", async () => {
    await markup();

    // An unverified tutor, a full one and a profile with no tutor login all
    // have an empty feed, so their subjects would be requests nobody sees —
    // and counting them made every "· N tutors" on the form too high.
    expect(db.subjects.mock.calls[0]![0].where).toEqual({
      tutor: {
        verified: true,
        deletedAt: null,
        status: "active",
        approved: true,
        acceptingStudents: true,
        owner: { is: { accountType: "tutor" } },
      },
    });
  });

  it("offers a BOTH-tagged tutor's subject under IB and under IGCSE, never as a curriculum of its own", async () => {
    // Matching treats BOTH as "either". Listing it only under an "IB and
    // IGCSE" choice hid it from every family who picked their child's actual
    // curriculum, though the request would have reached that tutor.
    db.profile.mockResolvedValue({ curriculum: "IB", grade: "IB DP Year 1", learningModes: ["online"], city: "" });
    db.subjects.mockResolvedValue([
      { tutorId: "t-3", curriculum: "IB", subjectSlug: "physics-hl", subjectName: "Physics HL" },
      { tutorId: "t-4", curriculum: "BOTH", subjectSlug: "physics-hl", subjectName: "Physics HL" },
      { tutorId: "t-5", curriculum: "BOTH", subjectSlug: "economics-hl", subjectName: "Economics HL" },
      { tutorId: "t-1", curriculum: "IGCSE", subjectSlug: "english-(second-language)", subjectName: "English (Second Language)" },
    ]);

    const html = await markup();

    // One option per subject, counting people across both tags.
    expect(html).toContain("Physics HL · 2 tutors");
    expect(html).toContain("Economics HL · 1 tutor");
    // Picked IB, so the IGCSE-only subject is not offered.
    expect(html).not.toContain("English (Second Language)");
    expect(html).not.toContain(">IB and IGCSE</option>");
    expect(html).toContain(">IGCSE</option>");
  });

  it("starts from what the family's profile already says", async () => {
    const html = await markup();

    expect(html).toContain('value="IGCSE Grade 10"');
    expect(html).toMatch(/<option value="IGCSE" selected="">IGCSE<\/option>/);
  });

  it("offers lessons at home only where a verified tutor travels", async () => {
    db.locations.mockResolvedValue([]);

    const html = await markup();

    // An in-person request with no city matches nobody, so with no city to
    // offer, offering "At home" is a form that refuses after the tap.
    expect(html).toContain(">Online</option>");
    expect(html).not.toContain(">At home</option>");
    expect(html).not.toContain(">Online or at home</option>");
  });

  it("sends the family to the team instead of a form when no verified tutor has a subject", async () => {
    db.subjects.mockResolvedValue([]);

    const html = await markup();

    expect(html).toContain("No verified tutor is taking requests yet");
    expect(html).toContain('href="/student/messages"');
    expect(html).not.toContain('name="subjectSlug"');
  });
});

describe("the family's own requests", () => {
  it("says there are none in the plan's words, with a button back up to the form", async () => {
    // React writes an apostrophe as &#x27;.
    const html = (await markup()).replace(/&#x27;/g, "'");

    expect(html).toContain("No open requests.");
    expect(html).toContain("Tell us the subject and level, and we'll suggest tutors.");
    expect(html).toContain('id="new-request"');
    expect(html).toMatch(/<a href="#new-request"[^>]*>Ask for a tutor<\/a>/);
  });

  it("says what happened to each one in words", async () => {
    db.requests.mockResolvedValue([
      request({ id: "r-open" }),
      request({ id: "r-booked", status: "matched", closeReason: "booked", _count: { proposals: 3 } }),
      request({ id: "r-gone", status: "closed", closeReason: "found-elsewhere" }),
      // Hand-edited or from a later vocabulary. It reads as closed, never as
      // open: an open-looking row with a close control for a request the feed
      // no longer shows is the lie to avoid.
      request({ id: "r-odd", status: "pondering" }),
    ]);

    const html = await markup();

    expect(html).toContain("Open");
    expect(html).toContain("No proposals yet. Matching tutors can see it now.");
    expect(html).toContain("Booked");
    expect(html).toContain("3 proposals so far.");
    expect(html).toContain('href="/student/tutors"');
    expect(html).toContain("Closed — found elsewhere");
    // One close control, for the one open request.
    expect(html.match(/Close this request/g)).toHaveLength(1);
  });

  it("shows where an in-person request is, and no place for an online one", async () => {
    db.requests.mockResolvedValue([
      request({ id: "r-home", mode: "home", cityName: "Gurugram", areaName: "DLF Phase 5" }),
    ]);

    const html = await markup();

    expect(html).toContain("At home");
    expect(html).toContain("DLF Phase 5, Gurugram");
  });
});

describe("when requests cannot be shown", () => {
  it("says the section is off, with no form, rather than an empty list", async () => {
    db.requests.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("The table `StudentRequest` does not exist", {
        code: "P2021",
        clientVersion: "6.19.3",
      }),
    );

    const html = await markup();

    // The shared NotMigrated wording, in the family's words (designstudent.md §9).
    expect(html).toContain("Requests aren’t available yet");
    // "No open requests" would be a claim about a table nobody could read.
    expect(html).not.toContain("No open requests");
    expect(html).not.toContain('name="subjectSlug"');
  });

  it("keeps throwing when the database is down, rather than saying nothing was asked", async () => {
    db.requests.mockRejectedValue(new Error("connection refused"));

    await expect(markup()).rejects.toThrow("connection refused");
  });
});
