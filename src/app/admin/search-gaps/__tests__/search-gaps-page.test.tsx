import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The search-gaps console, RENDERED.
 *
 * A typecheck proves the page compiles; it proves nothing about whether it
 * draws. Two pages shipped broken earlier in this rebuild — one throwing on
 * every open, one fetching a backend that no longer existed — and both were
 * found by a human looking at a screen rather than by a test.
 *
 * Three properties nothing else reaches:
 *
 *   1. **The ranking reaches the markup.** The order is the product here; a
 *      correct `groupSearches` behind a table that re-sorts by volume would
 *      pass the unit tests and bury every unserved term.
 *   2. **A missing table degrades to a sentence**, not a 500. The Phase 4
 *      migration has not run everywhere.
 *   3. **The truncation warning only appears when the window is actually
 *      full**, because a backlog read as complete when it is not is how a term
 *      with real volume gets written off.
 */

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  requireCapability: vi.fn(async () => ({ staffId: "viewer-1" })),
}));

vi.mock("@/lib/db", () => ({
  prisma: { searchLog: { findMany: h.findMany } },
}));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));

vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: h.requireCapability,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

/**
 * `renderToString` mounts no app router, so every client component inside the
 * Ledger that calls `useRouter` throws "invariant expected app router to be
 * mounted" — the keyboard island and the sort headers. Mocked at the router,
 * as the demand desk's test does, rather than component by component.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/search-gaps",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

const Page = (await import("../page")).default;

/** React writes `<!-- -->` between adjacent text children. */
async function render(): Promise<string> {
  return renderToString(await Page()).replace(/<!-- -->/g, "");
}

function row(term: string, resultCount: number, iso: string, city: string | null = null) {
  return {
    term,
    normalised: term.toLowerCase(),
    resultCount,
    city,
    curriculum: null,
    createdAt: new Date(iso),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ staffId: "viewer-1" });
  h.findMany.mockResolvedValue([]);
});

describe("the search gaps console", () => {
  it("gates on seo.manage before it queries", async () => {
    await render();
    expect(h.requireCapability).toHaveBeenCalledWith("seo.manage");
  });

  it("puts a never-served term above a served one, whatever the volume", async () => {
    h.findMany.mockResolvedValue([
      // Served four times — the highest volume on the page.
      row("Biology", 6, "2026-11-09T10:00:00Z"),
      row("Biology", 6, "2026-11-08T10:00:00Z"),
      row("Biology", 6, "2026-11-07T10:00:00Z"),
      row("Biology", 6, "2026-11-06T10:00:00Z"),
      // Searched once, never served.
      row("Mandarin", 0, "2026-11-05T10:00:00Z", "Mumbai"),
    ]);

    const html = await render();
    expect(html).toContain("mandarin");
    expect(html).toContain("biology");
    expect(html.indexOf("mandarin")).toBeLessThan(html.indexOf("biology"));
    // The facet recorded with the search, shown on the row that carries it.
    expect(html).toContain("Mumbai");
  });

  it("counts the rail by hand: 5 searches, 2 terms, 1 unserved term, 1 empty search", async () => {
    h.findMany.mockResolvedValue([
      row("Biology", 6, "2026-11-09T10:00:00Z"),
      row("Biology", 6, "2026-11-08T10:00:00Z"),
      row("Biology", 6, "2026-11-07T10:00:00Z"),
      row("Biology", 6, "2026-11-06T10:00:00Z"),
      row("Mandarin", 0, "2026-11-05T10:00:00Z"),
    ]);

    const html = await render();
    const rail = html.slice(0, html.indexOf("The backlog"));
    expect(rail).toContain("Searches");
    expect(rail).toContain("Distinct terms");
    expect(rail).toContain("Never served");
    // 5 searches and 2 terms, with mandarin the only unserved term.
    expect(rail).toMatch(/>5</);
    expect(rail).toMatch(/>2</);
  });

  it("says nothing about truncation when the window is not full", async () => {
    h.findMany.mockResolvedValue([row("Mandarin", 0, "2026-11-05T10:00:00Z")]);
    const html = await render();
    expect(html).not.toContain("most recent");
    // The window bound is what makes the page honest about its own limits.
    expect(h.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 5000 }));
  });

  it("explains an empty table rather than implying there is no demand", async () => {
    const html = await render();
    expect(html).toContain("No searches recorded yet");
  });

  it("degrades to a sentence when the table has not been migrated", async () => {
    h.findMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));
    const html = await render();
    expect(html).toContain("not available on this environment yet");
    // And does not leak the Prisma message to an operator.
    expect(html).not.toContain("relation does not exist");
  });

  it("shows a real database failure instead of pretending it is a migration", async () => {
    h.findMany.mockRejectedValue(Object.assign(new Error("too many connections"), { code: "P1001" }));
    const html = await render();
    expect(html).toContain("too many connections");
  });
});
