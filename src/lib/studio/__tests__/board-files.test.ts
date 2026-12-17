// @vitest-environment node
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/data/transform";
import { describe, expect, it } from "vitest";

import { isBoardFileId, isBoardFileSrc, isClassFileSrc, layoutPages } from "@/lib/studio/board-files";

/**
 * Pictures on the board: which addresses a screen will fetch with its own
 * cookies, and where the pages of an imported PDF land.
 */

const STORED = "/api/media/studio-board/cm4q2session01/m4k2x1-9f3e2d1c-0f1e2d3c4b5a69788796a5b4c3d2e1f0a9b8c7d6.png";

describe("isBoardFileSrc", () => {
  it("takes a file stored for a class's board", () => {
    expect(isBoardFileSrc(STORED)).toBe(true);
    expect(isBoardFileSrc("/api/media/studio-board/9b1c2d3e-4f5a-6b7c-8d9e-0f1a2b3c4d5e/m4k2x1-9f3e2d1c-page_1.jpeg")).toBe(true);
  });

  it.each([
    ["another site", "https://evil.example/api/media/studio-board/s1/a.png"],
    ["a protocol-relative address", "//evil.example/api/media/studio-board/s1/a.png"],
    ["our own site, written out in full", "https://www.ibgram.com/api/media/studio-board/s1/a.png"],
    ["another private root", "/api/media/chat/s1/a.png"],
    ["somewhere else on the site", "/studio/s1/board/"],
    ["a climb out of the root", "/api/media/studio-board/../chat/a.png"],
    ["a climb out of the class", "/api/media/studio-board/s1/../../chat/a.png"],
    ["a climb, percent-encoded", "/api/media/studio-board/s1/%2e%2e%2fchat%2fa.png"],
    ["a backslash", "/api/media/studio-board/s1\\..\\a.png"],
    ["a hidden file", "/api/media/studio-board/s1/.env"],
    ["two dots inside a name", "/api/media/studio-board/s1/a..png"],
    ["a third segment", "/api/media/studio-board/s1/x/a.png"],
    ["no class", "/api/media/studio-board//a.png"],
    ["no name", "/api/media/studio-board/s1/"],
    ["a query", "/api/media/studio-board/s1/a.png?x=1"],
    ["a fragment", "/api/media/studio-board/s1/a.png#x"],
    ["a trailing newline", `${STORED}\n`],
    ["a data URL", "data:image/png;base64,AAAA"],
    ["a script", "javascript:alert(1)"],
    ["nothing", ""],
  ])("refuses %s", (_, src) => {
    expect(isBoardFileSrc(src)).toBe(false);
  });

  it("refuses what is not a string", () => {
    for (const src of [undefined, null, 42, { toString: () => STORED }, [STORED]]) expect(isBoardFileSrc(src)).toBe(false);
  });
});

describe("isClassFileSrc", () => {
  it("takes only a file stored for this class, not one a template or a paste brought from another", () => {
    expect(isClassFileSrc(STORED, "cm4q2session01")).toBe(true);
    expect(isClassFileSrc(STORED, "cm4q2session0")).toBe(false);
    expect(isClassFileSrc(STORED, "other-class")).toBe(false);
    expect(isClassFileSrc("/api/media/studio-board/cm4q2session01/../x/a.png", "cm4q2session01")).toBe(false);
    expect(isClassFileSrc(undefined, "cm4q2session01")).toBe(false);
  });
});

describe("isBoardFileId", () => {
  it("takes Excalidraw's ids and uuids, and nothing that could climb or run long", () => {
    expect(isBoardFileId("0f1e2d3c4b5a69788796a5b4c3d2e1f0a9b8c7d6")).toBe(true);
    expect(isBoardFileId("9b1c2d3e-4f5a-6b7c-8d9e-0f1a2b3c4d5e")).toBe(true);
    for (const id of ["short", "a".repeat(81), "has a space", "../../etc/x", "", 42, null]) {
      expect(isBoardFileId(id)).toBe(false);
    }
  });
});

describe("layoutPages", () => {
  const pages = [
    // An A4 worksheet, a 16:9 slide, and a square page that was drawn narrower.
    { fileId: "page-a-0001", src: "/api/media/studio-board/s1/a.jpeg", width: 1600, height: 2263 },
    { fileId: "page-b-0002", src: "/api/media/studio-board/s1/b.jpeg", width: 1600, height: 900 },
    { fileId: "page-c-0003", src: "/api/media/studio-board/s1/c.jpeg", width: 800, height: 800 },
  ];
  const image = (fileId: string, src: string, y: number, height: number) => ({
    type: "image",
    fileId,
    x: 0,
    y,
    width: 1000,
    height,
    locked: true,
    status: "saved",
    customData: { src },
  });

  it("puts each page at the top left of a board page of its own, a thousand units across", () => {
    expect(layoutPages(pages, "pages")).toEqual([
      image("page-a-0001", pages[0]!.src, 0, 1414),
      image("page-b-0002", pages[1]!.src, 0, 563),
      image("page-c-0003", pages[2]!.src, 0, 1000),
    ]);
  });

  it("stacks the pages down one long page, a gap between each", () => {
    expect(layoutPages(pages, "scroll")).toEqual([
      image("page-a-0001", pages[0]!.src, 0, 1414),
      image("page-b-0002", pages[1]!.src, 1414 + 40, 563),
      image("page-c-0003", pages[2]!.src, 1414 + 40 + 563 + 40, 1000),
    ]);
  });

  it("is what Excalidraw's convertToExcalidrawElements takes", () => {
    // A compile-time check as much as a run-time one: a shape Excalidraw would not take fails the type check.
    const skeletons: ExcalidrawElementSkeleton[] = layoutPages(pages, "scroll");
    expect(skeletons).toHaveLength(3);
    expect(layoutPages([], "pages")).toEqual([]);
  });
});
