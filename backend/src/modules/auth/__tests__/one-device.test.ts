import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  session: { updateMany: vi.fn() },
}));
const audit = vi.hoisted(() => ({ writeAuditLog: vi.fn() }));

vi.mock("../../../lib/prisma", () => ({ prisma: db }));
vi.mock("../../audit/audit.service", () => audit);
vi.mock("../../../lib/mail", () => ({ sendMail: vi.fn() }));
vi.mock("../../../config/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../../config/env", () => ({ getEnv: () => ({}) }));

import { endOtherStudentSessions } from "../auth.service";

const req = {} as Request;
const session = { id: "new-session", createdAt: new Date("2026-12-18T10:00:00.000Z") };

describe("one device at a time for students", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.session.updateMany.mockResolvedValue({ count: 2 });
  });

  it("ends a student's other live sessions, stamped with the new sign-in time", async () => {
    db.user.findUnique.mockResolvedValue({ accountType: "student" });
    await expect(endOtherStudentSessions("u1", session, req)).resolves.toBe(2);
    expect(db.session.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", revokedAt: null, id: { not: "new-session" } },
      data: { revokedAt: session.createdAt },
    });
    expect(audit.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "session.superseded", entityId: "new-session" }));
  });

  it("leaves tutors and staff signed in on every device", async () => {
    for (const accountType of ["tutor", null]) {
      db.user.findUnique.mockResolvedValue({ accountType });
      await expect(endOtherStudentSessions("u2", session, req)).resolves.toBe(0);
    }
    expect(db.session.updateMany).not.toHaveBeenCalled();
    expect(audit.writeAuditLog).not.toHaveBeenCalled();
  });

  it("writes no audit row when there was nothing to end", async () => {
    db.user.findUnique.mockResolvedValue({ accountType: "student" });
    db.session.updateMany.mockResolvedValue({ count: 0 });
    await expect(endOtherStudentSessions("u3", session, req)).resolves.toBe(0);
    expect(audit.writeAuditLog).not.toHaveBeenCalled();
  });
});
