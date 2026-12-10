import { describe, expect, it } from "vitest";

import { compareLiveToMain, releaseCommit } from "../deploy-gap";

/** Trimmed copies of GitHub's REST answers; only the fields the board reads. */
const commit = (sha: string, message: string, date = "2026-12-09T10:00:00Z") => ({
  sha,
  commit: { message, committer: { date }, author: { date } },
});

const HEAD = commit("fbdc9801111111111111111111111111111111aa", "Complete student modules\n\nLong body.");

/** `commits?sha=main`: newest first. */
const MAIN = [
  HEAD,
  commit("6e45cd6222222222222222222222222222222222", "Show 100 rows", "2026-12-08T10:00:00Z"),
  commit("acbf826333333333333333333333333333333333", "Name the fields", "2026-12-07T10:00:00Z"),
];

/** `compare/{live}...main?page=2`: counts only, no commits or files on page 2. */
const compare = (status: string, ahead: number, behind: number) => ({
  status,
  ahead_by: ahead,
  behind_by: behind,
  total_commits: ahead,
  commits: [],
});

describe("releaseCommit", () => {
  it("reads the sha from a deploy release folder", () => {
    expect(releaseCommit("/home/ibgram/htdocs/releases/fbdc980-12345678901-1")).toBe("fbdc980");
    expect(releaseCommit("/srv/releases/FBDC980-1-2/")).toBe("fbdc980");
  });

  it("returns null for a dev checkout or the pre-release layout", () => {
    expect(releaseCommit("e:\\NX Tutor\\Real IBGram\\IB Gram")).toBeNull();
    expect(releaseCommit("/home/ibgram/htdocs/www.ibgram.com")).toBeNull();
    expect(releaseCommit("/srv/releases/current")).toBeNull();
    expect(releaseCommit(undefined)).toBeNull();
  });
});

describe("compareLiveToMain", () => {
  it("says up to date when GitHub reports the two identical", () => {
    const gap = compareLiveToMain({ live: "fbdc980", commits: MAIN, compare: compare("identical", 0, 0) });
    expect(gap.state).toBe("up-to-date");
    expect(gap.notLiveTotal).toBe(0);
    expect(gap.verdict).toContain("Live is up to date");
    expect(gap.main?.title).toBe("Complete student modules");
  });

  it("lists the commits on main that are not live, newest first", () => {
    const gap = compareLiveToMain({ live: "acbf826", commits: MAIN, compare: compare("ahead", 2, 0) });
    expect(gap.state).toBe("behind");
    expect(gap.notLiveTotal).toBe(2);
    expect(gap.notLive.map((row) => row.title)).toEqual(["Complete student modules", "Show 100 rows"]);
    expect(gap.verdict).toMatch(/^2 commits on main are not live/);
  });

  it("keeps the true count when GitHub lists fewer commits than are missing", () => {
    const gap = compareLiveToMain({ live: "0000001", commits: MAIN, compare: compare("ahead", 300, 0) });
    expect(gap.notLiveTotal).toBe(300);
    expect(gap.notLive).toHaveLength(3);
  });

  it("uses the singular for one commit", () => {
    const gap = compareLiveToMain({ live: "6e45cd6", commits: MAIN, compare: compare("ahead", 1, 0) });
    expect(gap.verdict).toMatch(/^1 commit on main is not live/);
    expect(gap.notLive.map((row) => row.sha.slice(0, 7))).toEqual(["fbdc980"]);
  });

  it("reports a live release that main does not contain", () => {
    expect(compareLiveToMain({ live: "abc1234", commits: MAIN, compare: compare("behind", 0, 3) }).state).toBe("ahead");
    const diverged = compareLiveToMain({ live: "abc1234", commits: MAIN, compare: compare("diverged", 2, 1) });
    expect(diverged.state).toBe("diverged");
    expect(diverged.notLiveTotal).toBe(2);
    expect(diverged.liveOnly).toBe(1);
  });

  it("renders could-not-check, never up to date, when GitHub fails", () => {
    for (const input of [
      { live: "fbdc980", commits: null, compare: null },
      { live: "fbdc980", commits: MAIN, compare: null },
      { live: "fbdc980", commits: MAIN, compare: { message: "API rate limit exceeded" } },
      { live: "fbdc980", commits: { message: "Not Found" }, compare: compare("identical", 0, 0) },
      { live: "fbdc980", commits: [], compare: compare("identical", 0, 0) },
    ]) {
      const gap = compareLiveToMain(input);
      expect(gap.state).toBe("unchecked");
      expect(gap.verdict).toContain("Could not check GitHub");
    }
  });

  it("says the live commit is unknown off the VPS, but still shows main", () => {
    const gap = compareLiveToMain({ live: null, commits: MAIN, compare: null });
    expect(gap.state).toBe("live-unknown");
    expect(gap.main?.sha).toBe(HEAD.sha);
  });
});
