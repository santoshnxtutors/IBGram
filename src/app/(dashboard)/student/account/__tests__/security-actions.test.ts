// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Devices and the data download are keyed to the session's user, never to an
 * id from the form: another account's session id matches nothing, and another
 * account's rows never reach the file.
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

/** Enough of Prisma's `where` for the flat filters these actions use. */
function matches(row: Row, where: Where | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, want]) => {
    if (key === "OR") return (want as Where[]).some((part) => matches(row, part));
    if (want !== null && typeof want === "object" && !(want instanceof Date)) {
      const op = want as { in?: unknown[]; gte?: Date };
      if (op.in) return op.in.includes(row[key]);
      if (op.gte) return (row[key] as Date) >= op.gte;
      return true;
    }
    return row[key] === want;
  });
}

const h = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, getServerUser: vi.fn() }));

const model = (name: string) => ({
  findMany: vi.fn(async ({ where }: { where?: Where } = {}) => (h.tables[name] ?? []).filter((r) => matches(r, where))),
  findUnique: vi.fn(async ({ where }: { where: Where }) => (h.tables[name] ?? []).find((r) => matches(r, where)) ?? null),
  updateMany: vi.fn(async ({ where, data }: { where: Where; data: Row }) => {
    const hit = (h.tables[name] ?? []).filter((r) => matches(r, where));
    hit.forEach((r) => Object.assign(r, data));
    return { count: hit.length };
  }),
});

const db = vi.hoisted(() => ({}) as Record<string, unknown>);

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

for (const name of [
  "user",
  "studentProfile",
  "teachingSession",
  "demoBooking",
  "attendance",
  "homework",
  "homeworkSubmission",
  "payment",
  "invoice",
  "tuitionPackage",
  "message",
  "familyMember",
  "consentRecord",
  "notification",
  "notificationPreference",
  "session",
  "tutorReview",
  "lessonNote",
  "resourceLink",
]) {
  db[name] = model(name);
}

const { revokeStudentDevice, signOutEverywhere, downloadMyStudentData } = await import("../security-actions");

const ME = "user-me";
const OTHER = "user-other";

beforeEach(() => {
  h.getServerUser.mockResolvedValue({ id: ME });
  h.tables = {
    session: [
      { id: "s-mine", userId: ME, revokedAt: null, userAgent: "mine-agent" },
      { id: "s-theirs", userId: OTHER, revokedAt: null, userAgent: "OTHER-SECRET-agent" },
    ],
    user: [
      { id: ME, email: "me@example.com" },
      { id: OTHER, email: "OTHER-SECRET@example.com" },
    ],
    teachingSession: [
      { id: "c-mine", studentId: ME, subject: "Maths" },
      { id: "c-theirs", studentId: OTHER, subject: "OTHER-SECRET-subject" },
    ],
    message: [
      { senderId: ME, body: "my words", deletedAt: null },
      { senderId: OTHER, body: "OTHER-SECRET words", deletedAt: null },
    ],
    payment: [
      { studentId: ME, payerUserId: null, orderId: "order_mine" },
      { studentId: OTHER, payerUserId: OTHER, orderId: "OTHER-SECRET-order" },
    ],
    lessonNote: [
      { sessionId: "c-mine", topicsCovered: "fractions", sharedWithParent: true },
      { sessionId: "c-mine", topicsCovered: "UNSHARED-SECRET-topic", sharedWithParent: false },
      { sessionId: "c-theirs", topicsCovered: "OTHER-SECRET-topic", sharedWithParent: true },
    ],
    notification: [
      { userId: ME, title: "mine" },
      { userId: OTHER, title: "OTHER-SECRET-alert" },
    ],
  };
});

describe("revokeStudentDevice", () => {
  it("cannot sign out another account's session", async () => {
    const form = new FormData();
    form.set("sessionId", "s-theirs");
    const answer = await revokeStudentDevice(form);
    expect(answer.ok).toBe(false);
    expect(h.tables.session.find((r) => r.id === "s-theirs")?.revokedAt).toBeNull();
  });

  it("signs out the viewer's own session", async () => {
    const form = new FormData();
    form.set("sessionId", "s-mine");
    expect((await revokeStudentDevice(form)).ok).toBe(true);
    expect(h.tables.session.find((r) => r.id === "s-mine")?.revokedAt).toBeInstanceOf(Date);
  });

  it("refuses a signed-out caller", async () => {
    h.getServerUser.mockResolvedValue(null);
    const form = new FormData();
    form.set("sessionId", "s-mine");
    expect((await revokeStudentDevice(form)).ok).toBe(false);
  });
});

describe("signOutEverywhere", () => {
  it("revokes only the viewer's sessions", async () => {
    expect((await signOutEverywhere()).ok).toBe(true);
    expect(h.tables.session.find((r) => r.id === "s-mine")?.revokedAt).toBeInstanceOf(Date);
    expect(h.tables.session.find((r) => r.id === "s-theirs")?.revokedAt).toBeNull();
  });
});

describe("downloadMyStudentData", () => {
  it("contains the viewer's rows and none of another account's", async () => {
    const answer = await downloadMyStudentData();
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.message).not.toContain("OTHER-SECRET");
    const file = JSON.parse(answer.message);
    expect(file.profile.account.email).toBe("me@example.com");
    expect(file.classes.classes).toHaveLength(1);
    expect(file.progress.lessonNotes).toEqual([expect.objectContaining({ sessionId: "c-mine", topicsCovered: "fractions" })]);
    expect(file.messages).toHaveLength(1);
    expect(Object.keys(file)).toEqual(
      expect.arrayContaining(["profile", "classes", "attendance", "progress", "money", "messages", "family", "consents", "notifications", "signins", "reviews", "resources", "excluded"]),
    );
  });
});
