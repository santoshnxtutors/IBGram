// @vitest-environment node
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `loadMediaLibrary` — gap 92: no unbounded findMany, cursor paging past
 * KEYSET_THRESHOLD rows. Folder counts come back grouped from SQL instead of
 * one row per asset, and the page query switches from OFFSET to a
 * (createdAt, id) cursor once the library is past the threshold.
 */

const h = vi.hoisted(() => ({ findMany: vi.fn(), count: vi.fn(), queryRaw: vi.fn() }));

vi.mock("@/lib/db", () => ({
  prisma: {
    asset: { findMany: h.findMany, count: h.count },
    $queryRaw: h.queryRaw,
    pageBlock: { findMany: async () => [] },
    blogPost: { findMany: async () => [] },
    homepageSection: { findMany: async () => [] },
  },
}));
vi.mock("../access", () => ({ isUnmigratedSchemaError: () => false }));
// Not the real 400 MB search of src: these tests are about paging.
vi.mock("../../media/json-usage", () => ({
  peekJsonUsage: () => null,
  loadJsonUsage: async () => ({ status: "unavailable", reason: "not in tests" }),
  addressesMention: () => false,
}));

const { loadMediaLibrary } = await import("../media-admin");
const { KEYSET_THRESHOLD, encodeCursor } = await import("../../_ui/ledger-state");

const START = Date.UTC(2026, 11, 1);
function asset(index: number, key = `blog/photo-${index}.jpg`) {
  return {
    id: `asset${String(index).padStart(4, "0")}`,
    filename: `photo-${index}.jpg`,
    key,
    url: `/api/media/${key}`,
    provider: "local",
    mimeType: "image/jpeg",
    sizeBytes: 1000,
    width: 800,
    height: 600,
    altText: "A tutor at a whiteboard",
    // Newest first, one minute apart.
    createdAt: new Date(START - index * 60_000),
    _count: {},
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.queryRaw.mockResolvedValue([]);
});

describe("folder counts", () => {
  it("come grouped from SQL, sorted, with private roots dropped — never one row per asset", async () => {
    h.findMany.mockResolvedValue([]);
    h.count.mockResolvedValue(0);
    h.queryRaw.mockResolvedValue([
      { name: "blog", count: 3 },
      { name: "tutor-applications", count: 1 },
      { name: "unfiled", count: 5 },
    ]);

    const library = await loadMediaLibrary({});

    expect(library.folders).toEqual([
      { name: "unfiled", count: 5 },
      { name: "blog", count: 3 },
    ]);
    // The page query only: the old every-key read is gone.
    expect(h.findMany).toHaveBeenCalledTimes(1);
    expect(h.findMany.mock.calls[0]![0]).not.toHaveProperty("select");

    const [strings, ...values] = h.queryRaw.mock.calls[0]! as [TemplateStringsArray, ...unknown[]];
    const query = Prisma.sql(strings, ...values);
    expect(query.sql).toContain("GROUP BY name");
    expect(query.sql).toContain('FROM "Asset"');
    expect(query.values).toEqual(
      expect.arrayContaining(["unfiled", "tutor-applications/%", "%/tutor-applications/%", "job-applications/%"]),
    );
  });
});

describe("paging", () => {
  it("pages by number below the threshold", async () => {
    h.findMany.mockResolvedValue([asset(50), asset(51)]);
    h.count.mockResolvedValue(120);

    const library = await loadMediaLibrary({ page: 2, pageSize: 50 });

    expect(h.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 50, take: 50, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    );
    expect(library.pageState).toEqual({ page: 2, pageSize: 50 });
  });

  it("pages by (createdAt, id) cursor past it, with no OFFSET", async () => {
    const after = asset(49);
    // One extra row: there is another page.
    const rows = Array.from({ length: 51 }, (_, index) => asset(50 + index));
    // The last shown row is a private upload: hidden, but still the cursor.
    rows[49] = asset(99, "tutor-applications/resumes/cv.pdf");
    h.findMany.mockResolvedValue(rows);
    h.count.mockResolvedValue(KEYSET_THRESHOLD + 1);

    const library = await loadMediaLibrary({ pageSize: 50, after: encodeCursor(after.createdAt, after.id) });

    const args = h.findMany.mock.calls[0]![0];
    expect(args).toMatchObject({ skip: 0, take: 51 });
    expect(args.where.AND[1]).toEqual({
      OR: [
        { createdAt: { lt: after.createdAt } },
        { createdAt: after.createdAt, id: { lt: after.id } },
      ],
    });
    expect(library.rows).toHaveLength(49);
    expect(library.privateHidden).toBe(1);
    expect(library.rows.some((row) => row.key.startsWith("tutor-applications/"))).toBe(false);
    expect(library.pageState.keyset).toEqual({
      previous: encodeCursor(rows[0]!.createdAt, rows[0]!.id),
      next: encodeCursor(rows[49]!.createdAt, rows[49]!.id),
    });
  });
});
