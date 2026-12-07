import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The weekly digest pass.
 *
 * It runs every five minutes for a week and is meant to send each person one
 * email, so nearly everything that can go wrong with it is a count: somebody
 * who never asked gets it, somebody gets it twice, or one bad row means nobody
 * gets it. Each describe below is one of those.
 *
 * The real composers and the real template module run against a mocked
 * database. `sendGuardedEmail` is mocked because it has its own suite and what
 * matters here is whether, and what, the pass asks it to send.
 */

const db = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  outboundMessage: { findMany: vi.fn(), count: vi.fn() },
  siteSetting: { updateMany: vi.fn(), create: vi.fn() },
  emailTemplate: { findFirst: vi.fn() },
  teachingSession: { findMany: vi.fn(), count: vi.fn() },
  attendance: { findMany: vi.fn() },
  homeworkSubmission: { findMany: vi.fn(), count: vi.fn() },
  homework: { findMany: vi.fn() },
  payout: { findMany: vi.fn() },
  demoRequest: { count: vi.fn() },
  eventLog: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const send = vi.hoisted(() => ({ sendGuardedEmail: vi.fn() }));
vi.mock("../send", () => ({
  SENT_STATUSES: ["sent", "bounced", "complained"],
  sendGuardedEmail: send.sendGuardedEmail,
}));

const { sendWeeklyDigests } = await import("../digest");

/** Monday 30 November 2026, 9:00 AM in India. */
const NOW = new Date("2026-11-30T03:30:00.000Z");
/** Monday 00:00 IST, which is Sunday 18:30 UTC. */
const WEEK_START = new Date("2026-11-29T18:30:00.000Z");

type Row = { id: string; email: string; firstName: string | null; lastName: string | null };

const student = (id: string, email: string): Row & { studentProfile: null } => ({
  id,
  email,
  firstName: "Aarav",
  lastName: "Shah",
  studentProfile: null,
});

const state = {
  students: [] as Array<Row & { studentProfile: { contactTimezone: string | null } | null }>,
  tutors: [] as Array<Row & { tutorProfile: { id: string; displayName: string } | null }>,
};

const later = () => ({ now: NOW, deadline: Date.now() + 60_000 });
const sent = () => send.sendGuardedEmail.mock.calls.map((call) => call[0] as Record<string, string>);

beforeEach(() => {
  vi.clearAllMocks();
  state.students = [student("s1", "aarav@example.com")];
  state.tutors = [];

  db.user.findMany.mockImplementation(async (args: { where: { accountType?: string } }) =>
    args.where.accountType === "tutor" ? state.tutors : state.students,
  );
  db.outboundMessage.findMany.mockResolvedValue([]);
  db.outboundMessage.count.mockResolvedValue(0);
  db.siteSetting.updateMany.mockResolvedValue({ count: 1 });
  db.siteSetting.create.mockResolvedValue({ id: "lease" });
  db.emailTemplate.findFirst.mockResolvedValue(null);
  db.teachingSession.findMany.mockResolvedValue([]);
  db.teachingSession.count.mockResolvedValue(0);
  db.attendance.findMany.mockResolvedValue([]);
  db.homeworkSubmission.findMany.mockResolvedValue([]);
  db.homeworkSubmission.count.mockResolvedValue(0);
  db.homework.findMany.mockResolvedValue([]);
  db.payout.findMany.mockResolvedValue([]);
  db.demoRequest.count.mockResolvedValue(0);
  db.eventLog.findMany.mockResolvedValue([]);
  send.sendGuardedEmail.mockResolvedValue({ ok: true, messageId: "m1", status: "sent" });
});

describe("who it reaches", () => {
  it("asks the database only for active people who chose the digest", async () => {
    // The filter is the whole consent model: a person with no preference
    // row, or one without "digest" in it, must never be loaded. Asserted on
    // the query because nothing downstream could catch its absence.
    await sendWeeklyDigests(later());

    expect(db.user.findMany).toHaveBeenCalledTimes(2);
    for (const [args] of db.user.findMany.mock.calls) {
      expect(args.where).toMatchObject({
        deletedAt: null,
        status: "active",
        notificationPrefs: { some: { channels: { has: "digest" } } },
      });
    }
    // Staff accounts have a null account type too; they are not students.
    const studentQuery = db.user.findMany.mock.calls.find(([args]) => args.where.accountType !== "tutor")![0];
    expect(studentQuery.where.staffMember).toEqual({ is: null });
  });

  it("sends nothing, and takes no lease, when nobody is due", async () => {
    state.students = [];
    const pass = await sendWeeklyDigests(later());

    expect(pass).toMatchObject({ due: 0, sent: 0 });
    expect(db.siteSetting.updateMany).not.toHaveBeenCalled();
    expect(send.sendGuardedEmail).not.toHaveBeenCalled();
  });
});

describe("once a week", () => {
  it("skips whoever was already tried since Monday 00:00 India time, whatever the case of their address", async () => {
    state.students = [student("s1", "Aarav@Example.com"), student("s2", "priya@example.com")];
    db.outboundMessage.findMany.mockResolvedValue([{ templateKey: "student.digest", toRef: "aarav@example.com" }]);

    const pass = await sendWeeklyDigests(later());

    expect(pass.due).toBe(1);
    expect(sent().map((mail) => mail.to)).toEqual(["priya@example.com"]);

    const where = db.outboundMessage.findMany.mock.calls[0]![0].where;
    expect(where.createdAt).toEqual({ gte: WEEK_START });
    expect(where.templateKey).toEqual({ in: ["student.digest", "tutor.digest"] });
    // Throttled is the one refusal that clears on its own within the hour,
    // so it is the one that does not use up the week.
    expect(where.status).toEqual({ not: "throttled" });
  });

  it("leaves the list to a pass that already holds the lease", async () => {
    // Two schedulers firing in the same second would otherwise load the same
    // list and walk it in the same order: every family emailed twice.
    db.siteSetting.updateMany.mockResolvedValue({ count: 0 });
    db.siteSetting.create.mockRejectedValue(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));

    const pass = await sendWeeklyDigests(later());

    expect(send.sendGuardedEmail).not.toHaveBeenCalled();
    expect(pass.notes.join(" ")).toMatch(/another tick/i);
  });

  it("takes the lease on the very first run, when its row does not exist yet", async () => {
    db.siteSetting.updateMany.mockResolvedValue({ count: 0 });

    await sendWeeklyDigests(later());

    expect(db.siteSetting.create).toHaveBeenCalledTimes(1);
    expect(send.sendGuardedEmail).toHaveBeenCalledTimes(1);
  });
});

describe("what one person costs the rest", () => {
  it("carries on past a person whose week could not be read", async () => {
    state.students = [student("s1", "aarav@example.com"), student("s2", "priya@example.com")];
    db.teachingSession.findMany.mockImplementation(async (args: { where: { studentId?: string } }) => {
      if (args.where.studentId === "s1") throw new Error("connection reset");
      return [];
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const pass = await sendWeeklyDigests(later());
    quiet.mockRestore();

    expect(pass).toMatchObject({ due: 2, sent: 1, failed: 1 });
    expect(sent().map((mail) => mail.to)).toEqual(["priya@example.com"]);
  });

  it("stops at a missing table instead of failing everybody one by one", async () => {
    state.students = [student("s1", "aarav@example.com"), student("s2", "priya@example.com")];
    db.homework.findMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("The table `Homework` does not exist", {
        code: "P2021",
        clientVersion: "6.19.3",
      }),
    );

    const pass = await sendWeeklyDigests(later());

    expect(pass).toMatchObject({ sent: 0, failed: 1 });
    expect(pass.notes.join(" ")).toMatch(/not on this environment/);
    expect(send.sendGuardedEmail).not.toHaveBeenCalled();
  });

  it("counts a refusal from the volume guard as refused, not sent", async () => {
    send.sendGuardedEmail.mockResolvedValue({ ok: false, messageId: "m1", status: "suppressed", refusal: "suppressed" });
    expect(await sendWeeklyDigests(later())).toMatchObject({ sent: 0, refused: 1 });
  });
});

describe("the tick's budget", () => {
  it("does nothing at all once the tick's deadline has passed", async () => {
    const pass = await sendWeeklyDigests({ now: NOW, deadline: Date.now() - 1 });

    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(pass.notes.join(" ")).toMatch(/next one/);
  });

  it("leaves half the hourly cap for receipts and password resets", async () => {
    // The global cap queues EVERY email past it, transactional included. A
    // digest batch must never be what spends it.
    db.outboundMessage.count.mockResolvedValue(250);

    const pass = await sendWeeklyDigests(later());

    expect(send.sendGuardedEmail).not.toHaveBeenCalled();
    expect(pass.notes.join(" ")).toMatch(/transactional/);
  });
});

describe("what it sends", () => {
  it("sends the student's real week under the student key, as non-transactional mail", async () => {
    db.teachingSession.findMany.mockImplementation(async (args: { where: { status?: string } }) =>
      args.where.status === "scheduled"
        ? [{ subject: "IB DP Physics HL", scheduledAt: new Date("2026-12-02T11:00:00.000Z"), tutor: { displayName: "Dr Meera Rao" } }]
        : [],
    );

    await sendWeeklyDigests(later());

    const [mail] = sent();
    expect(mail).toMatchObject({ to: "aarav@example.com", templateKey: "student.digest", eventType: "digest.weekly" });
    expect(mail!.subject).toBe("Your IB Gram week — 30 November 2026");
    expect(mail!.text).toContain("No classes last week.");
    expect(mail!.text).toContain("Coming up: IB DP Physics HL with Dr Meera Rao — Wed, 2 Dec 2026, 4:30 PM IST.");
  });

  it("sends a tutor the tutor digest", async () => {
    state.students = [];
    state.tutors = [
      {
        id: "u-t1",
        email: "meera@example.com",
        firstName: "Meera",
        lastName: "Rao",
        tutorProfile: { id: "t1", displayName: "Dr Meera Rao" },
      },
    ];

    await sendWeeklyDigests(later());

    const [mail] = sent();
    expect(mail).toMatchObject({ to: "meera@example.com", templateKey: "tutor.digest" });
    expect(mail!.text).toMatch(/^Hi Meera,/);
    expect(mail!.text).toContain("You taught no classes in the last seven days.");
    // Scoped to this tutor's own classes, never the platform's.
    expect(db.teachingSession.findMany.mock.calls[0]![0].where.tutorId).toBe("t1");
  });

  it("uses an enabled template row, with the HTML copy escaped and the text copy not", async () => {
    // The sender fills placeholders verbatim, so the escaping has to have
    // happened before: a tutor-typed subject is HTML in one body and plain
    // text in the other.
    db.emailTemplate.findFirst.mockResolvedValue({
      subject: "Week of {{weekOf}}",
      bodyHtml: "<p>{{summaryHtml}}</p>",
      bodyText: "{{summary}}",
    });
    db.teachingSession.findMany.mockImplementation(async (args: { where: { status?: string } }) =>
      args.where.status === "scheduled"
        ? [{ subject: "Maths & <Physics>", scheduledAt: new Date("2026-12-02T11:00:00.000Z"), tutor: { displayName: "Dr Meera Rao" } }]
        : [],
    );

    await sendWeeklyDigests(later());

    const [mail] = sent();
    expect(mail!.subject).toBe("Week of 30 November 2026");
    expect(mail!.html).toContain("Maths &amp; &lt;Physics&gt;");
    expect(mail!.html).not.toContain("<Physics>");
    expect(mail!.text).toContain("Maths & <Physics>");
  });
});
