import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Raising a notification.
 *
 * Three failures this module exists to prevent, and they are all silent:
 *
 *   1. **The same event notified twice.** A duplicate escalation teaches
 *      people to ignore the inbox, which costs us the next real one. The
 *      natural key is `staffId` + `kind` + `subjectType` + `subjectId`, and it
 *      is enforced here because Postgres has no unique index on it.
 *   2. **An escalation with nobody to send it to.** A null target is not
 *      "nobody" — it fans out to every lead. A target who has been offboarded
 *      is the same silent drop, so it fans out too.
 *   3. **A notification failure taking the caller down.** The breach sweep
 *      stamps first and announces second; nothing here may throw.
 */

const db = vi.hoisted(() => ({
  notification: { findMany: vi.fn(), createMany: vi.fn() },
  staffMember: { findFirst: vi.fn(), findMany: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const {
  ESCALATION_FANOUT_LIMIT,
  breachNotification,
  escalationRecipients,
  leadRecordHref,
  notificationKey,
  pendingRecipients,
  raiseNotification,
} = await import("../index");

const BREACH = {
  kind: "lead.sla_breached",
  subjectType: "Lead",
  subjectId: "lead-1",
};

function existing(staffId: string) {
  return { staffId, ...BREACH };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.notification.findMany.mockResolvedValue([]);
  db.notification.createMany.mockResolvedValue({ count: 1 });
  db.staffMember.findFirst.mockResolvedValue({ id: "team-lead" });
  db.staffMember.findMany.mockResolvedValue([{ id: "lead-a" }, { id: "lead-b" }]);
});

describe("notificationKey", () => {
  it("is the same for the same person and the same event", () => {
    expect(notificationKey(existing("asha"))).toBe(notificationKey(existing("asha")));
  });

  it("differs per recipient, so a fan-out is not treated as a duplicate", () => {
    expect(notificationKey(existing("asha"))).not.toBe(notificationKey(existing("ben")));
  });

  it("differs per subject, so two breached leads are two notices", () => {
    expect(notificationKey({ staffId: "asha", ...BREACH, subjectId: "lead-2" })).not.toBe(
      notificationKey(existing("asha")),
    );
  });

  it("cannot be collided by moving a separator between its parts", () => {
    // With a printable separator these two would join to the same string, and
    // one real notification would be suppressed by an unrelated one.
    expect(notificationKey({ staffId: "a", kind: "b:c", subjectType: "Lead", subjectId: "1" })).not.toBe(
      notificationKey({ staffId: "a:b", kind: "c", subjectType: "Lead", subjectId: "1" }),
    );
  });

  it("treats a missing subject as empty rather than as the word null", () => {
    expect(notificationKey({ staffId: "a", kind: "k", subjectType: null, subjectId: null })).toBe(
      ["a", "k", "", ""].join("\u0000"),
    );
  });
});

describe("pendingRecipients", () => {
  it("keeps everybody nobody has told yet, in order", () => {
    expect(pendingRecipients(["asha", "ben"], BREACH, [])).toEqual(["asha", "ben"]);
  });

  it("drops the one who already has this notice", () => {
    expect(pendingRecipients(["asha", "ben"], BREACH, [existing("ben")])).toEqual(["asha"]);
  });

  it("de-duplicates the recipient list itself", () => {
    // A policy can name the person who is also the owner's team lead, and two
    // team memberships resolve the same person twice. One raise, one row.
    expect(pendingRecipients(["asha", "asha", "ben"], BREACH, [])).toEqual(["asha", "ben"]);
  });

  it("ignores an existing notice for a different event", () => {
    const other = { staffId: "asha", kind: "work.assigned", subjectType: "Job", subjectId: "job-9" };
    expect(pendingRecipients(["asha"], BREACH, [other])).toEqual(["asha"]);
  });

  it("drops an empty recipient rather than writing a row with no owner", () => {
    expect(pendingRecipients(["", "asha"], BREACH, [])).toEqual(["asha"]);
  });
});

describe("leadRecordHref", () => {
  it("opens the enquiry itself, not the whole demand desk", () => {
    expect(leadRecordHref({ id: "lead-1", sourceType: "ContactLead", sourceId: "cl-9" })).toBe("/admin/leads/?inspect=cl-9");
    expect(leadRecordHref({ id: "lead-1", sourceType: "JobApplication", sourceId: "job-3" })).toBe("/admin/job-applications/");
    expect(leadRecordHref({ id: "lead-1", sourceType: "DemoRequest", sourceId: "d-1" })).toBe("/admin/demand?focus=lead-1");
    expect(leadRecordHref({ id: "lead-1" })).toBe("/admin/demand?focus=lead-1");
  });

  it("sends a breach on a contact-form lead to that enquiry", () => {
    expect(breachNotification({ leadId: "lead-1", dueAt: null, sourceType: "ContactLead", sourceId: "cl-9" }).href).toBe(
      "/admin/leads/?inspect=cl-9",
    );
  });
});

describe("breachNotification", () => {
  it("says what happened, when, and where to go", () => {
    expect(breachNotification({ leadId: "lead-1", dueAt: new Date("2026-11-11T14:30:00Z") })).toEqual({
      kind: "lead.sla_breached",
      title: "A lead went unanswered past its SLA",
      body:
        "The reply deadline passed at 2026-11-11 14:30 UTC and nobody has answered. " +
        "Answer it, or hand it to somebody who can.",
      href: "/admin/demand?focus=lead-1",
      priority: "urgent",
      subjectType: "Lead",
      subjectId: "lead-1",
    });
  });

  it("uses the same kind as the audit action that stamps the breach", () => {
    // The schema's own example. They must match or the inbox and the audit
    // trail describe the same event under two names.
    expect(breachNotification({ leadId: "x", dueAt: null }).kind).toBe("lead.sla_breached");
  });

  it("is urgent, because a breach is already late", () => {
    expect(breachNotification({ leadId: "x", dueAt: null }).priority).toBe("urgent");
  });

  it("still reads as a sentence with no deadline on the row", () => {
    const body = breachNotification({ leadId: "x", dueAt: null }).body;
    expect(body).toBe(
      "Nobody has answered this lead and its reply deadline has passed. " +
        "Answer it, or hand it to somebody who can.",
    );
  });
});

describe("escalationRecipients", () => {
  it("sends to the named target alone when they are still active", async () => {
    db.staffMember.findFirst.mockResolvedValue({ id: "team-lead" });
    await expect(escalationRecipients("team-lead")).resolves.toEqual(["team-lead"]);
    expect(db.staffMember.findFirst.mock.calls[0]![0].where).toEqual({
      id: "team-lead",
      status: "active",
    });
    expect(db.staffMember.findMany).not.toHaveBeenCalled();
  });

  it("fans out to every lead when the policy names nobody", async () => {
    await expect(escalationRecipients(null)).resolves.toEqual(["lead-a", "lead-b"]);
    expect(db.staffMember.findFirst).not.toHaveBeenCalled();
    expect(db.staffMember.findMany.mock.calls[0]![0].where).toEqual({
      status: "active",
      level: { in: ["lead", "owner"] },
    });
    expect(db.staffMember.findMany.mock.calls[0]![0].take).toBe(ESCALATION_FANOUT_LIMIT);
  });

  it("fans out when the named target has been offboarded", async () => {
    // The whole point: an escalation parked with somebody who has stopped
    // signing in is the same lost breach as no escalation at all.
    db.staffMember.findFirst.mockResolvedValue(null);
    await expect(escalationRecipients("gone")).resolves.toEqual(["lead-a", "lead-b"]);
  });

  it("never writes to the cutover owner's env: id, which has no staff row", async () => {
    await expect(escalationRecipients("env:owner")).resolves.toEqual(["lead-a", "lead-b"]);
    expect(db.staffMember.findFirst).not.toHaveBeenCalled();
  });

  it("returns nobody rather than throwing when the staff table cannot be read", async () => {
    db.staffMember.findMany.mockRejectedValue(Object.assign(new Error("relation"), { code: "P2021" }));
    await expect(escalationRecipients(null)).resolves.toEqual([]);
  });
});

describe("raiseNotification", () => {
  const draft = breachNotification({ leadId: "lead-1", dueAt: new Date("2026-11-11T14:30:00Z") });

  it("writes one row per recipient", async () => {
    db.notification.createMany.mockResolvedValue({ count: 2 });
    const result = await raiseNotification(draft, ["asha", "ben"]);

    expect(result).toEqual({ created: 2, duplicates: 0, error: null });
    expect(db.notification.createMany.mock.calls[0]![0].data).toEqual([
      { staffId: "asha", ...draft },
      { staffId: "ben", ...draft },
    ]);
  });

  it("looks the event up by its natural key, not by its wording", async () => {
    await raiseNotification(draft, ["asha"]);
    expect(db.notification.findMany.mock.calls[0]![0].where).toEqual({
      staffId: { in: ["asha"] },
      kind: "lead.sla_breached",
      subjectType: "Lead",
      subjectId: "lead-1",
    });
  });

  it("writes nothing the second time the same breach is raised", async () => {
    db.notification.findMany.mockResolvedValue([existing("asha")]);
    const result = await raiseNotification(draft, ["asha"]);

    expect(result).toEqual({ created: 0, duplicates: 1, error: null });
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });

  it("tells the people who are missing it without re-telling the rest", async () => {
    db.notification.findMany.mockResolvedValue([existing("asha")]);
    db.notification.createMany.mockResolvedValue({ count: 1 });
    const result = await raiseNotification(draft, ["asha", "ben"]);

    expect(result).toEqual({ created: 1, duplicates: 1, error: null });
    expect(db.notification.createMany.mock.calls[0]![0].data).toEqual([{ staffId: "ben", ...draft }]);
  });

  it("writes one row when the same person is named twice", async () => {
    db.notification.createMany.mockResolvedValue({ count: 1 });
    await raiseNotification(draft, ["asha", "asha"]);
    expect(db.notification.createMany.mock.calls[0]![0].data).toEqual([{ staffId: "asha", ...draft }]);
  });

  it("reports having nobody to tell instead of quietly succeeding", async () => {
    const result = await raiseNotification(draft, []);
    expect(result).toEqual({
      created: 0,
      duplicates: 0,
      error: "No recipient for lead.sla_breached.",
    });
    expect(db.notification.findMany).not.toHaveBeenCalled();
  });

  it("skips an env: id, which has no staff row to hang a notification on", async () => {
    const result = await raiseNotification(draft, ["env:owner"]);
    expect(result.created).toBe(0);
    expect(result.error).toMatch(/No recipient/);
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });

  it("returns the failure instead of throwing it at the caller", async () => {
    // The breach is already stamped by the time this runs. A throw here would
    // abandon every remaining lead in the sweep.
    db.notification.createMany.mockRejectedValue(new Error("connection terminated"));
    await expect(raiseNotification(draft, ["asha"])).resolves.toEqual({
      created: 0,
      duplicates: 0,
      error: "connection terminated",
    });
  });

  it("degrades the same way when the table has not been migrated", async () => {
    db.notification.findMany.mockRejectedValue(
      Object.assign(new Error("relation \"Notification\" does not exist"), { code: "P2021" }),
    );
    const result = await raiseNotification(draft, ["asha"]);
    expect(result.created).toBe(0);
    expect(result.error).toMatch(/does not exist/);
  });
});
