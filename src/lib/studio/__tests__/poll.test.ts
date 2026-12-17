import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coalesce, reloadIfDeployed, startPoll } from "../poll";

/**
 * How the classroom asks the server again.
 *
 * Next runs a tab's server actions one at a time, so a poll on a fixed
 * interval that outran a slow server queued itself up behind itself — and the
 * hand raise and the reconnect token queued behind that. These pin the three
 * properties that stop it: one request at a time, slower after a failure, and
 * a single reload (never a loop) when a deploy has retired the page's actions.
 */

/** What Next throws for an action id the server no longer has. */
function staleAction(): Error {
  const error = new Error('Server Action "7f3a" was not found on the server.');
  error.name = "UnrecognizedActionError";
  return error;
}

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("startPoll", () => {
  it("never starts a request while the last one is still out", async () => {
    let calls = 0;
    const stop = startPoll(() => {
      calls += 1;
      return new Promise(() => {}); // a server that never answers
    }, 1_000);

    await vi.advanceTimersByTimeAsync(60_000);
    stop();

    expect(calls).toBe(1);
  });

  it("doubles the wait after each failure, up to the ceiling, and resets on success", async () => {
    const at: number[] = [];
    let fail = true;
    const stop = startPoll(async () => {
      at.push(Date.now());
      if (fail) throw new Error("busy");
    }, 1_000, 4_000);

    const start = Date.now();
    await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000 + 4_000);
    expect(at.map((t) => t - start)).toEqual([1_000, 3_000, 7_000, 11_000]);

    fail = false;
    await vi.advanceTimersByTimeAsync(4_000 + 1_000);
    stop();
    expect(at.map((t) => t - start).slice(-2)).toEqual([15_000, 16_000]);
  });

  it("skips its runs while the tab is hidden, and runs again once it is looked at", async () => {
    // A class left open in a background tab asked the server all lesson for nobody.
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    let calls = 0;
    const stop = startPoll(async () => {
      calls += 1;
    }, 1_000);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(0);

    hidden.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(1_000);
    stop();
    expect(calls).toBe(1);
  });

  it("runs a skipped one as soon as the tab is looked at again, not a whole wait later", async () => {
    // A tutor back from presenting in another tab, with a student knocking at the door.
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    let calls = 0;
    const stop = startPoll(async () => {
      calls += 1;
    }, 10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(0);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);

    // On its ordinary pace from there, and a look with nothing skipped asks nothing.
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);

    const off = vi.spyOn(document, "removeEventListener");
    stop();
    expect(off).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  });

  it("stops for good once the page is from an older build", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    let calls = 0;
    startPoll(async () => {
      calls += 1;
      throw staleAction();
    }, 1_000);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(calls).toBe(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("reloadIfDeployed", () => {
  it("reloads once for a retired action, and not again while that reload is recent", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });

    expect(reloadIfDeployed(staleAction())).toBe(true);
    // The new build still does not know the id: a second reload would loop.
    expect(reloadIfDeployed(staleAction())).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 6 * 60_000);
    reloadIfDeployed(staleAction());
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("leaves every other failure to the caller", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });

    expect(reloadIfDeployed(new TypeError("Failed to fetch"))).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("coalesce", () => {
  it("folds calls made while one is running into a single run after it", async () => {
    const release: Array<() => void> = [];
    let runs = 0;
    const read = coalesce(async () => {
      runs += 1;
      await new Promise<void>((resolve) => release.push(resolve));
    });

    void read();
    void read();
    void read();
    expect(runs).toBe(1);

    release.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toBe(2);

    release.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toBe(2);
  });
});
