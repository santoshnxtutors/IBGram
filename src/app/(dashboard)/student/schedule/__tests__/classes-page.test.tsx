import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StudentClass } from "@/lib/student/classes-loader";

/**
 * The Classes page with `?child=`, RENDERED — §S6's "a parent sees their
 * child's classes and attendance", which until now only the Account page could
 * even be asked for.
 *
 * `childView` runs for real; only the reads are replaced. What a render alone
 * can prove is the wiring that would leak if it were wrong: an id the family
 * rules did not list reads no classes at all, a listed child's classes are
 * read under the CHILD's id, and a parent is shown a view with nothing to
 * press — every control on the student's own board acts as the signed-in
 * account and could only fail for anybody else.
 */

const h = vi.hoisted(() => ({
  user: vi.fn(),
  loadChildren: vi.fn(),
  loadStudentClasses: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("redirect");
  },
  usePathname: () => "/student/schedule/",
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.user }));
vi.mock("@/lib/settings/store", () => ({
  activeCancellationPolicy: async () => ({ freeHours: 24, lateFeePercent: 50, consumesSession: false }),
}));
vi.mock("@/lib/db", () => ({ prisma: {}, default: {} }));
vi.mock("@/lib/student/payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/student/payments")>()),
  loadChildren: h.loadChildren,
}));
vi.mock("@/lib/student/home-loader", () => ({ loadAttainment: async () => null }));
vi.mock("@/lib/student/classes-loader", () => ({ loadStudentClasses: h.loadStudentClasses, monthWindow: () => null }));
// The student's own board is interactive and tested on its own. Here it only
// has to be told apart from the parent's view.
vi.mock("../_components/ClassesBoard", () => ({ ClassesBoard: () => <div>the student board</div> }));

const Page = (await import("../page")).default;
const { ChildClasses } = await import("../_components/ChildClasses");

const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 2, 15, 9, 30);

function klass(over: Partial<StudentClass> = {}): StudentClass {
  return {
    id: "ts_1",
    kind: "session",
    studioSessionId: "ts_1",
    subject: "Mathematics AA HL",
    tutorName: "Priya Menon",
    tutorPhotoUrl: null,
    tutorSlug: "priya-menon",
    scheduledAt: new Date(NOW - 10 * DAY),
    durationMinutes: 60,
    status: "completed",
    mode: "online",
    meetLink: null,
    startedAt: null,
    tutorJoinedAt: null,
    hasStudioRoom: true,
    attendance: "present",
    topicsCovered: "Integration by parts",
    homework: "Exercise 4B, questions 1 to 6",
    lessonNoteId: "note_1",
    noteWithheld: false,
    homeworkDoneAt: null,
    reviewed: false,
    sessionValue: "2000",
    currency: "INR",
    packageId: null,
    cancellationFee: null,
    cancellationNote: null,
    ...over,
  };
}

const CLASSES = {
  migrated: true,
  now: NOW,
  classes: [
    klass(),
    klass({
      id: "ts_2",
      studioSessionId: "ts_2",
      status: "scheduled",
      subject: "Physics HL",
      scheduledAt: new Date(NOW + 2 * DAY),
      attendance: null,
      topicsCovered: null,
      homework: null,
      lessonNoteId: null,
    }),
  ],
  attendance: [
    {
      sessionId: "ts_1",
      subject: "Mathematics AA HL",
      scheduledAt: new Date(NOW - 10 * DAY),
      status: "present" as const,
      markedAt: new Date(NOW - 10 * DAY),
    },
  ],
  resources: [],
  homeworkDoubts: [],
};

const AARAV = {
  studentId: "stu_1",
  name: "Aarav Mehta",
  email: "aarav@example.com",
  allowed: ["classes", "attendance", "money"],
};

async function markup(child?: string): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(child ? { child } : {}) });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  vi.clearAllMocks();
  h.user.mockResolvedValue({ id: "par_1", email: "priya.parent@example.com", firstName: "Priya", lastName: "Mehta" });
  h.loadChildren.mockResolvedValue([AARAV]);
  h.loadStudentClasses.mockResolvedValue(CLASSES);
});

afterEach(cleanup);

describe("a parent's view of a child's classes", () => {
  it("refuses an id the family rules did not list, and reads no classes at all", async () => {
    const html = await markup("stu_somebody_else");

    expect(html).toContain("That is not one of your children");
    expect(h.loadStudentClasses).not.toHaveBeenCalled();
    expect(html).not.toContain("the student board");
  });

  it("reads a listed child's classes under the child's id, never the parent's", async () => {
    const html = await markup("stu_1");

    expect(h.loadStudentClasses).toHaveBeenCalledWith("stu_1", null);
    expect(html).toContain("Viewing as parent of");
    expect(html).toContain("Aarav Mehta");
  });

  it("shows the read-only view, not the board whose every control acts as the viewer", async () => {
    const html = await markup("stu_1");

    expect(html).not.toContain("the student board");
    // And the way across to the same child's money, which the rail cannot
    // carry `?child=` to.
    expect(html).toContain('href="/student/payments?child=stu_1"');
  });
});

describe("the viewer's own Classes page", () => {
  it("gives a parent a way in to each child they may see", async () => {
    const html = await markup();

    expect(h.loadStudentClasses).toHaveBeenCalledWith("par_1", null);
    expect(html).toContain("the student board");
    expect(html).toContain('href="/student/schedule?child=stu_1"');
  });

  it("says nothing about children to a student in no household as a parent", async () => {
    h.user.mockResolvedValue({ id: "stu_1", email: "aarav@example.com", firstName: "Aarav", lastName: "Mehta" });
    h.loadChildren.mockResolvedValue([]);

    const html = await markup();

    expect(html).not.toContain("Your children");
    expect(h.loadStudentClasses).toHaveBeenCalledWith("stu_1", null);
  });
});

describe("ChildClasses — the parent's view itself", () => {
  it("lists the timetable, the marks and the shared note, with nothing to press", async () => {
    render(
      <ChildClasses
        childName="Aarav Mehta"
        classes={CLASSES.classes}
        attendance={CLASSES.attendance}
        migrated
        serverNow={NOW}
      />,
    );

    // Times wait for the browser's zone; once it is known, both lists fill.
    expect(await screen.findByText("Physics HL")).toBeTruthy();
    expect(screen.getByText(/Integration by parts/)).toBeTruthy();
    expect(screen.getByText(/Exercise 4B/)).toBeTruthy();
    expect(screen.getAllByText("Attended").length).toBeGreaterThan(0);
    // Join, Reschedule, Mark done and Rate all write as the signed-in
    // account. On a parent's screen each could only fail, so none is drawn.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("says nothing has been marked rather than printing a 0% attendance", () => {
    const html = renderToStaticMarkup(
      <ChildClasses childName="Aarav Mehta" classes={[]} attendance={[]} migrated serverNow={NOW} />,
    );

    expect(html).toContain("Nothing has been marked yet");
    expect(html).not.toContain("0%");
  });
});
