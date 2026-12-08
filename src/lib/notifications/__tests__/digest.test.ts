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
  teachingSession: { findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
  attendance: { findMany: vi.fn() },
  homeworkSubmission: { findMany: vi.fn(), count: vi.fn() },
  homework: { findMany: vi.fn() },
  payout: { findMany: vi.fn() },
  demoRequest: { count: vi.fn() },
  eventLog: { findMany: vi.fn() },
  notificationRule: { findMany: vi.fn() },
  staffMember: { findMany: vi.fn() },
  notification: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const send = vi.hoisted(() => ({ sendGuardedEmail: vi.fn(), readHourlyCap: vi.fn() }));
vi.mock("../send", () => ({
  SENT_STATUSES: ["sent", "bounced", "complained"],
  sendGuardedEmail: send.sendGuardedEmail,
  // The digest's headroom is half the cap in force, which an operator may set.
  readHourlyCap: send.readHourlyCap,
}));

const { sendWeeklyDigests, sweepStaffDigest, STAFF_DIGEST_KEY } = await import("../digest");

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
  db.teachingSession.groupBy.mockResolvedValue([]);
  db.notificationRule.findMany.mockResolvedValue([]);
  db.staffMember.findMany.mockResolvedValue([]);
  db.notification.findMany.mockResolvedValue([]);
  send.sendGuardedEmail.mockResolvedValue({ ok: true, messageId: "m1", status: "sent" });
  send.readHourlyCap.mockResolvedValue(500);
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

describe("the configured cap", () => {
  it("leaves half of the cap an operator set, not half of the default", async () => {
    // 250 sent this hour stops a digest under the default 500, but not under
    // a cap raised to 1,000: the headroom follows the cap in force.
    send.readHourlyCap.mockResolvedValue(1000);
    db.outboundMessage.count.mockResolvedValue(250);

    const pass = await sendWeeklyDigests(later());

    expect(pass.sent).toBe(1);
  });
});

describe("the tutors' reschedule backlog", () => {
  const tutor = (userId: string, email: string, tutorId: string) => ({
    id: userId,
    email,
    firstName: "Meera",
    lastName: "Rao",
    tutorProfile: { id: tutorId, displayName: "Dr Meera Rao" },
  });

  it("reads the platform's week of asks once for the whole pass, not once per tutor", async () => {
    state.students = [];
    state.tutors = [tutor("u-t1", "meera@example.com", "t1"), tutor("u-t2", "ravi@example.com", "t2")];
    db.eventLog.findMany.mockResolvedValue([{ subjectId: "c1" }, { subjectId: "c2" }, { subjectId: "c1" }]);
    db.teachingSession.groupBy.mockResolvedValue([{ tutorId: "t2", _count: { _all: 2 } }]);

    await sendWeeklyDigests(later());

    expect(db.eventLog.findMany).toHaveBeenCalledTimes(1);
    expect(db.teachingSession.groupBy).toHaveBeenCalledTimes(1);
    expect(db.teachingSession.groupBy.mock.calls[0]![0].where.id).toEqual({ in: ["c1", "c2"] });

    const byAddress = new Map(sent().map((mail) => [mail.to, mail.text]));
    expect(byAddress.get("ravi@example.com")).toContain("2 classes students asked to move are still at their old time");
    expect(byAddress.get("meera@example.com")).not.toContain("asked to move");
  });
});

describe("the staff digest", () => {
  const member = (id: string, email: string, level = "agent") => ({
    id,
    level,
    user: { email, firstName: "Kavya", lastName: "Iyer" },
  });

  beforeEach(() => {
    db.notificationRule.findMany.mockResolvedValue([{ eventType: "lead.created", audience: "staff", audienceRef: "" }]);
    db.staffMember.findMany.mockResolvedValue([member("st1", "kavya@example.com")]);
    db.notification.findMany.mockResolvedValue([
      { staffId: "st1", kind: "lead.created", title: "New lead: Riya, IB DP Maths" },
      { staffId: "st1", kind: "lead.created", title: "New lead: Kabir, IGCSE Physics" },
    ]);
  });

  it("emails each covered staff member last week's unread notices, linking to the inbox", async () => {
    const pass = await sweepStaffDigest(NOW);

    expect(pass).toEqual({ due: 1, sent: 1, refused: 0, failed: 0 });
    const [mail] = sent();
    expect(mail).toMatchObject({ to: "kavya@example.com", templateKey: STAFF_DIGEST_KEY, eventType: "digest.weekly" });
    expect(mail!.text).toContain("New lead: Riya, IB DP Maths");
    expect(mail!.text).toContain("New lead: Kabir, IGCSE Physics");
    expect(mail!.text).toContain("/admin/inbox");

    // Only live digest rules count, and only last week's unread rows of their kinds.
    expect(db.notificationRule.findMany.mock.calls[0]![0].where).toMatchObject({
      enabled: true,
      dryRun: false,
      channels: { has: "digest" },
    });
    const where = db.notification.findMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({ staffId: { in: ["st1"] }, readAt: null, kind: { in: ["lead.created"] } });
    expect(where.createdAt.lt).toEqual(WEEK_START);
  });

  it("does nothing at all when no staff rule uses the digest", async () => {
    db.notificationRule.findMany.mockResolvedValue([]);

    expect(await sweepStaffDigest(NOW)).toEqual({ due: 0, sent: 0, refused: 0, failed: 0 });
    expect(db.staffMember.findMany).not.toHaveBeenCalled();
    expect(send.sendGuardedEmail).not.toHaveBeenCalled();
  });

  it("sends once a week: whoever was already tried this week is skipped", async () => {
    db.outboundMessage.findMany.mockResolvedValue([{ toRef: "kavya@example.com" }]);

    const pass = await sweepStaffDigest(NOW);

    expect(pass.sent).toBe(0);
    expect(db.notification.findMany).not.toHaveBeenCalled();
    const where = db.outboundMessage.findMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({ templateKey: STAFF_DIGEST_KEY, createdAt: { gte: WEEK_START } });
  });

  it("gives a role rule's notices only to staff at that level", async () => {
    db.notificationRule.findMany.mockResolvedValue([{ eventType: "payment.failed", audience: "role", audienceRef: "finance" }]);
    db.staffMember.findMany.mockResolvedValue([
      member("st1", "kavya@example.com", "agent"),
      member("st2", "dev@example.com", "finance"),
    ]);
    db.notification.findMany.mockResolvedValue([
      { staffId: "st1", kind: "payment.failed", title: "Payment failed: INV-1" },
      { staffId: "st2", kind: "payment.failed", title: "Payment failed: INV-1" },
    ]);

    await sweepStaffDigest(NOW);

    expect(sent().map((mail) => mail.to)).toEqual(["dev@example.com"]);
  });

  it("emails nobody whose notices were all read, and takes no lease", async () => {
    db.notification.findMany.mockResolvedValue([]);

    expect(await sweepStaffDigest(NOW)).toMatchObject({ due: 0, sent: 0 });
    expect(db.siteSetting.updateMany).not.toHaveBeenCalled();
  });

  it("leaves the list to a pass that already holds the lease", async () => {
    db.siteSetting.updateMany.mockResolvedValue({ count: 0 });
    db.siteSetting.create.mockRejectedValue(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));

    await sweepStaffDigest(NOW);

    expect(send.sendGuardedEmail).not.toHaveBeenCalled();
  });

  it("never throws when its tables cannot be read", async () => {
    db.notificationRule.findMany.mockRejectedValue(new Error("connection reset"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const pass = await sweepStaffDigest(NOW);
    quiet.mockRestore();

    expect(pass.failed).toBe(1);
  });
});
