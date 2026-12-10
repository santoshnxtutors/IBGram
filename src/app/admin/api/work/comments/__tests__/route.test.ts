// @vitest-environment node
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * POST /admin/api/work/comments: a comment, or proof, on a work item.
 *
 *   1. **Proof is private.** It is written under storage/private/work-proof,
 *      with an extension from the declared type's allow-list — never from the
 *      uploader's filename, because the documents route serves by extension.
 *   2. **Only items the person may touch.** Their own, ones they handed on,
 *      unassigned ones, or anybody's for a supervisor; everything else is the
 *      same 404 as a missing item.
 *   3. **No orphan files.** A row that fails to save takes its file with it.
 *   4. **Before the migration it refuses in words** and stores nothing.
 */

const h = vi.hoisted(() => ({
  requireAdminRequest: vi.fn(),
  requireCapabilityForApi: vi.fn(),
  mutateAs: vi.fn(),
  tableReady: vi.fn(),
  findUnique: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  unlink: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({ mkdir: h.mkdir, writeFile: h.writeFile, unlink: h.unlink }));
vi.mock("@/lib/documents/private-root", () => ({ PRIVATE_ROOT: "/srv/private" }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: h.tableReady }));
vi.mock("@/lib/db", () => ({ prisma: { workItem: { findUnique: h.findUnique, count: h.count } } }));
vi.mock("@/lib/cache/revalidation", () => ({
  jsonNoStore: (data: unknown, init?: ResponseInit) => Response.json(data, init),
}));
vi.mock("../../../../_lib/admin-auth", () => ({ requireAdminRequest: h.requireAdminRequest }));
vi.mock("../../../../_lib/access", () => ({
  requireCapabilityForApi: h.requireCapabilityForApi,
  isResponse: (value: unknown) => value instanceof Response,
}));
vi.mock("../../../../_lib/audit", () => ({ mutateAs: h.mutateAs }));

const { POST } = await import("../route");

function staff(overrides: Record<string, unknown> = {}) {
  return { staffId: "me", username: "asha", scopes: [], capabilities: new Set(["leads.manage"]), ...overrides };
}

function send(fields: Record<string, string>, file?: File) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  if (file) form.set("file", file);
  return POST(new Request("http://localhost/admin/api/work/comments/", { method: "POST", body: form }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireAdminRequest.mockReturnValue({ userId: "staff-user" });
  h.requireCapabilityForApi.mockResolvedValue(staff());
  h.tableReady.mockResolvedValue(true);
  h.findUnique.mockResolvedValue({ id: "w-1", assigneeId: "me", handedFromId: null });
  h.create.mockResolvedValue({ id: "c-1" });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run({ workComment: { create: h.create } }),
  );
  h.mkdir.mockResolvedValue(undefined);
  h.writeFile.mockResolvedValue(undefined);
  h.unlink.mockResolvedValue(undefined);
});

describe("POST /admin/api/work/comments", () => {
  it("adds a comment signed by the session, not by anything in the form", async () => {
    const response = await send({ workItemId: "w-1", body: "Called twice, no answer", authorLabel: "someone" });

    expect(response.status).toBe(200);
    expect(h.create.mock.calls[0]![0].data).toMatchObject({
      workItemId: "w-1",
      authorId: "me",
      authorLabel: "asha",
      body: "Called twice, no answer",
      attachmentKey: null,
    });
    expect(h.mutateAs.mock.calls[0]![1]).toMatchObject({ action: "work.comment", entityType: "WorkItem", entityId: "w-1" });
    expect(h.writeFile).not.toHaveBeenCalled();
  });

  it("stores proof privately, named by its type rather than its filename", async () => {
    const response = await send(
      { workItemId: "w-1", body: "" },
      new File(["png-bytes"], "receipt.html", { type: "image/png" }),
    );

    expect(response.status).toBe(200);
    const data = h.create.mock.calls[0]![0].data;
    expect(data.attachmentKey).toMatch(/^work-proof\/w-1\/\d+-[0-9a-f-]{36}\.png$/);
    expect(data).toMatchObject({ attachmentName: "receipt.html", attachmentType: "image/png", attachmentSize: 9 });
    expect(h.writeFile.mock.calls[0]![0]).toBe(path.join("/srv/private", ...String(data.attachmentKey).split("/")));
    expect(h.mutateAs.mock.calls[0]![1].action).toBe("work.proof");
  });

  it("refuses a type that is not a photo or a PDF, and writes nothing", async () => {
    const response = await send({ workItemId: "w-1", body: "" }, new File(["<b>"], "x.html", { type: "text/html" }));

    expect(response.status).toBe(415);
    expect(h.writeFile).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("refuses a file over 10 MB", async () => {
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "scan.pdf", { type: "application/pdf" });
    const response = await send({ workItemId: "w-1", body: "" }, big);

    expect(response.status).toBe(413);
    expect(h.writeFile).not.toHaveBeenCalled();
  });

  it("refuses an empty comment with no file", async () => {
    const response = await send({ workItemId: "w-1", body: "   " });
    expect(response.status).toBe(400);
    expect(h.findUnique).not.toHaveBeenCalled();
  });

  it("refuses an item id that could escape its folder", async () => {
    const response = await send({ workItemId: "../../etc", body: "hello" });
    expect(response.status).toBe(400);
    expect(h.findUnique).not.toHaveBeenCalled();
  });

  it("answers 404 for a colleague's item, the same as for a missing one", async () => {
    h.findUnique.mockResolvedValue({ id: "w-2", assigneeId: "bala", handedFromId: null });
    const response = await send({ workItemId: "w-2", body: "hello" });

    expect(response.status).toBe(404);
    expect(h.create).not.toHaveBeenCalled();
  });

  it("lets a supervisor comment on anybody's item", async () => {
    h.requireCapabilityForApi.mockResolvedValue(staff({ capabilities: new Set(["leads.manage", "people.edit"]) }));
    h.findUnique.mockResolvedValue({ id: "w-2", assigneeId: "bala", handedFromId: null });

    const response = await send({ workItemId: "w-2", body: "Try the landline" });
    expect(response.status).toBe(200);
  });

  it("removes the stored file when the row cannot be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.create.mockRejectedValue(new Error("deadlock detected"));

    const response = await send(
      { workItemId: "w-1", body: "proof" },
      new File(["%PDF"], "call-log.pdf", { type: "application/pdf" }),
    );

    expect(response.status).toBe(500);
    expect(h.unlink).toHaveBeenCalledWith(h.writeFile.mock.calls[0]![0]);
  });

  it("refuses in words before the migration, and stores nothing", async () => {
    h.tableReady.mockResolvedValue(false);
    const response = await send({ workItemId: "w-1", body: "hello" }, new File(["x"], "a.png", { type: "image/png" }));

    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatch(/migration/);
    expect(h.writeFile).not.toHaveBeenCalled();
  });

  it("keeps the session check and the capability gate", async () => {
    h.requireAdminRequest.mockReturnValue(new Response(null, { status: 401 }));
    expect((await send({ workItemId: "w-1", body: "x" })).status).toBe(401);

    h.requireAdminRequest.mockReturnValue({ userId: "staff-user" });
    h.requireCapabilityForApi.mockResolvedValue(new Response(null, { status: 404 }));
    expect((await send({ workItemId: "w-1", body: "x" })).status).toBe(404);
    expect(h.requireCapabilityForApi).toHaveBeenCalledWith("leads.manage");
  });
});

describe("record reach", () => {
  it("answers 404 for an item outside the commenter's reach, even for a supervisor", async () => {
    h.requireCapabilityForApi.mockResolvedValue(
      staff({
        capabilities: new Set(["leads.manage", "people.edit"]),
        reach: { mode: "team", staffIds: ["me", "mate"], teamIds: ["t-1"] },
      }),
    );
    h.findUnique.mockResolvedValue({ id: "w-1", assigneeId: "stranger", handedFromId: null });
    // The item exists, but not inside the reach.
    h.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    const response = await send({ workItemId: "w-1", body: "Done?" });

    expect(response.status).toBe(404);
    expect(h.count.mock.calls[1]![0].where).toEqual({ AND: [{ id: "w-1" }, { assigneeId: { in: ["me", "mate"] } }] });
    expect(h.mutateAs).not.toHaveBeenCalled();
  });
});
