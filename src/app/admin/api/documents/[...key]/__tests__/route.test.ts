import { beforeEach, describe, expect, it, vi } from "vitest";

/** A work item's proof files follow the item's record reach. */

const inTerritory = vi.fn();
const readDocument = vi.fn();

vi.mock("../../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ username: "x" }) }));
vi.mock("../../../../_lib/access", () => ({
  requireCapabilityForApi: async () => ({ staffId: "s1", scopes: [], reach: { mode: "own", staffIds: ["s1"], teamIds: [] } }),
  isResponse: (value: unknown) => value instanceof Response,
}));
vi.mock("../../../../_lib/documents", () => ({
  findVerificationByKey: async () => null,
  readDocument: (key: string) => readDocument(key),
  recordDocumentView: async () => undefined,
}));
vi.mock("../../../../_lib/record-scope", () => ({
  inTerritory: (...args: unknown[]) => inTerritory(...args),
}));

const { GET } = await import("../route");

const get = (key: string) =>
  GET({ nextUrl: new URL("http://x/") } as never, { params: Promise.resolve({ key: key.split("/") }) });

beforeEach(() => {
  inTerritory.mockReset();
  readDocument.mockReset().mockResolvedValue({
    body: Buffer.from("pdf"),
    mimeType: "application/pdf",
    filename: "proof.pdf",
    sizeBytes: 3,
  });
});

describe("GET /admin/api/documents/work-proof/<item>/…", () => {
  it("is a 404, read from nowhere, when the work item is outside the viewer's reach", async () => {
    inTerritory.mockResolvedValue(false);
    const response = await get("work-proof/item-1/a.pdf");
    expect(response.status).toBe(404);
    expect(inTerritory).toHaveBeenCalledWith(expect.objectContaining({ staffId: "s1" }), "workItem", "item-1");
    expect(readDocument).not.toHaveBeenCalled();
  });

  it("serves the file when the item is within reach", async () => {
    inTerritory.mockResolvedValue(true);
    expect((await get("work-proof/item-1/a.pdf")).status).toBe(200);
  });

  it("does not consult work reach for other documents", async () => {
    expect((await get("resumes/abc.pdf")).status).toBe(200);
    expect(inTerritory).not.toHaveBeenCalled();
  });
});
