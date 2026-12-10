/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /api/tutor/documents/?id= — a tutor opens a document they sent. Only
 * their own (the lookup is scoped to their tutor id), and only once the view
 * is logged: a view that cannot be logged is not served.
 */

const h = vi.hoisted(() => ({
  user: { id: "user-1", accountType: "tutor" } as { id: string; accountType: string } | null,
  findVerification: vi.fn(),
  logView: vi.fn(),
  readDocument: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => h.user }));
vi.mock("@/lib/db", () => {
  const prisma = {
    tutor: { findFirst: async () => ({ id: "tutor-1" }) },
    tutorVerification: { findFirst: h.findVerification },
    activityLog: { create: h.logView },
  };
  return { prisma, default: prisma };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/app/admin/_lib/admin-auth", () => ({ getAdminSession: vi.fn(async () => null) }));
vi.mock("@/lib/documents/private-documents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/private-documents")>()),
  readDocument: h.readDocument,
}));

const { GET } = await import("../route");

const open = (id = "ver-1") => GET(new Request(`http://localhost/api/tutor/documents/?id=${id}`, { headers: { "x-real-ip": "203.0.113.9" } }));

beforeEach(() => {
  h.user = { id: "user-1", accountType: "tutor" };
  h.findVerification.mockReset().mockResolvedValue({ storageKey: "tutor-verifications/tutor-1/1-a.pdf", filename: "My \"degree\".pdf" });
  h.logView.mockReset().mockResolvedValue({});
  h.readDocument.mockReset().mockResolvedValue({ body: Buffer.from("%PDF-1"), mimeType: "application/pdf", filename: "1-a.pdf", sizeBytes: 6 });
});

describe("a tutor opening their own document", () => {
  it("serves it privately, after logging the view", async () => {
    const response = await open();

    expect(h.findVerification).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "ver-1", tutorId: "tutor-1" } }));
    expect(h.logView).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: "user-1", entityType: "PrivateDocument", entityId: "tutor-verifications/tutor-1/1-a.pdf", ipAddress: "203.0.113.9" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toBe('inline; filename="My degree.pdf"');
    expect(await response.text()).toBe("%PDF-1");
  });

  it("answers someone else's id exactly like a missing one, and logs nothing", async () => {
    h.findVerification.mockResolvedValue(null);
    const response = await open("ver-other");
    expect(response.status).toBe(404);
    expect(h.readDocument).not.toHaveBeenCalled();
    expect(h.logView).not.toHaveBeenCalled();
  });

  it("serves nothing when the view cannot be logged", async () => {
    h.logView.mockRejectedValue(new Error("db down"));
    expect((await open()).status).toBe(404);
  });

  it("refuses a signed-out request and a non-tutor account", async () => {
    h.user = null;
    expect((await open()).status).toBe(401);
    h.user = { id: "user-2", accountType: "student" };
    expect((await open()).status).toBe(404);
    expect(h.findVerification).not.toHaveBeenCalled();
  });
});
