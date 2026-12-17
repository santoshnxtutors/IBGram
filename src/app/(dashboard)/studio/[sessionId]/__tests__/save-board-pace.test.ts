import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BoardElement } from "@/lib/studio/board";

import { boardSaver } from "../save-board";

/**
 * The tutor's saves at the server's pace (`board/route.ts`): a new row at
 * most a second after the last write, unless it is a last save, its own row
 * again after the board's pace or a second for a last save.
 *
 * A PDF's forty new pages take forty seconds to keep. What is written on the
 * open page, End class and a closing tab used to wait behind all of them.
 */

type Post = { page: string; still: string | null; final: boolean; keepalive: boolean; at: number; status: number };

/** How long a request takes each way. */
const TRIP_MS = 50;

let posts: Post[];

beforeEach(() => {
  vi.useFakeTimers();
  posts = [];
  let wrote = Number.NEGATIVE_INFINITY;
  const rows = new Map<string, number>();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    await new Promise((resolve) => setTimeout(resolve, TRIP_MS));
    const query = new URL(url, "http://localhost").searchParams;
    const still = query.get("still");
    const final = query.get("final") === "1";
    const now = Date.now();
    const since = now - (still ? rows.get(still)! : wrote);
    const paced = still !== null || !final;
    const status = paced && since < (still && !final ? 15_000 : 1_000) ? 429 : 200;
    posts.push({ page: query.get("page")!, still, final, keepalive: init?.keepalive === true, at: now, status });
    const id = still ?? `row-${rows.size + 1}`;
    if (status === 200) {
      rows.set(id, now);
      wrote = now;
    }
    await new Promise((resolve) => setTimeout(resolve, TRIP_MS));
    return { ok: status === 200, status, json: async () => ({ still: id }) };
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stroke = (id: string): BoardElement => ({ id, version: 1, versionNonce: 1 });
const pdf = (count: number) => Array.from({ length: count }, (_, index) => `pdf-${index + 1}`);

/** A tutor whose open page is kept already, with a PDF's pages just made after it. */
async function importing(count: number) {
  const board = new Map<string, BoardElement[]>(pdf(count).map((page) => [page, [stroke(`${page}-picture`)]]));
  board.set("page-1", [stroke("question")]);
  const saver = boardSaver({ sessionId: "class-1", elementsOf: (page) => board.get(page) ?? [], onTooFull: vi.fn() });
  void saver.save("page-1");
  await vi.advanceTimersByTimeAsync(200);
  saver.keepEach(pdf(count));
  // What the tutor writes next, on the open page.
  const write = (id: string) => board.get("page-1")!.push(stroke(id));
  return { saver, write };
}

describe("a PDF's pages, kept", () => {
  it("a second apart, none refused, and a closing tab's last save of the open page goes at once", async () => {
    const { saver, write } = await importing(40);
    await vi.advanceTimersByTimeAsync(5_000);
    const before = posts.length;
    expect(before).toBeGreaterThan(3);

    write("answer");
    void saver.save("page-1", true);
    await vi.advanceTimersByTimeAsync(2 * TRIP_MS + 50);
    expect(posts.slice(before).map(({ page }) => page)).toContain("page-1");

    await vi.advanceTimersByTimeAsync(60_000);
    expect(posts.filter(({ page }) => page !== "page-1").map(({ page }) => page)).toEqual(pdf(40));
    expect(posts.filter(({ status }) => status !== 200)).toEqual([]);
  });

  it("for End class: the open page at once, then every page not kept yet, together, well inside its six seconds", async () => {
    const { saver, write } = await importing(40);
    await vi.advanceTimersByTimeAsync(2_500);
    const before = posts.length;

    write("answer");
    const flushed = saver.flush("page-1");
    await vi.advanceTimersByTimeAsync(2 * TRIP_MS + 50);
    expect(posts[before]).toMatchObject({ page: "page-1", final: true, keepalive: true, status: 200 });
    // One more trip, not a second a page: End class closes the door after six.
    await vi.advanceTimersByTimeAsync(2 * TRIP_MS + 50);
    await flushed;
    expect(posts.filter(({ page }) => page.startsWith("pdf-")).map(({ page }) => page)).toEqual(pdf(40));
    expect(posts.slice(before).every(({ final }) => final)).toBe(true);
    expect(posts.filter(({ status }) => status !== 200)).toEqual([]);
    // Sent together, so none outlives the tab: the browser gives those 64 KB in all, and refuses past it.
    expect(posts.slice(before + 1).filter(({ keepalive }) => keepalive)).toEqual([]);
  });

  it("stop with the board, leaving no timer behind", async () => {
    const { saver } = await importing(5);
    await vi.advanceTimersByTimeAsync(1_500);
    saver.stop();
    const before = posts.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(posts.length).toBe(before);
    expect(vi.getTimerCount()).toBe(0);
  });
});
