import { afterEach, expect, it, vi } from "vitest";

import { FETCH_MS, NOT_FETCHED, photoPicture } from "../board-picture";

/** A chat photo's fetch, timed. Drawing it is put-on-board.test.tsx's. */

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("gives up on a chat photo that never arrives, so the classroom's next picture is not refused for the lesson", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));

  const said = expect(photoPicture("/api/media/chat/thread-1/photo.jpg")).rejects.toThrow(NOT_FETCHED);
  await vi.advanceTimersByTimeAsync(FETCH_MS - 1);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);

  await said;
  expect(vi.getTimerCount()).toBe(0);
});

it("leaves no timer behind once the fetch is answered", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false }) as Response));

  await expect(photoPicture("/api/media/chat/thread-1/gone.jpg")).rejects.toThrow(NOT_FETCHED);
  expect(vi.getTimerCount()).toBe(0);
});
