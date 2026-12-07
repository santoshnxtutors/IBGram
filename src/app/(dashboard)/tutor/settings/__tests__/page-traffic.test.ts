import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Google search strip beside "See your public page as a visitor".
 *
 * The property is the whole site and the credential can read all of it, so
 * the only thing standing between one tutor and another tutor's numbers is
 * how this action scopes the question. Every case below is one way that
 * scoping, or the honesty of what comes back, can come apart:
 *
 *   1. **The page comes from the session.** The slug is read off the signed-in
 *      tutor's own row; nobody who is not a tutor gets a Search Console call
 *      at all, because there is no page of theirs to ask about.
 *   2. **The request names one page** — the canonical URL the profile
 *      declares, over the last 28 days of settled data.
 *   3. **Other pages are never summed**, even when the response contains them.
 *      The fixture includes a slug that merely STARTS with this tutor's, which
 *      is the row a prefix match would wrongly let through.
 *   4. **A failure is not a zero.** "Search Console could not be asked" must
 *      not reach the tutor as "your page got no traffic".
 *   5. **No impressions has no position.** Position 0 would read as the top
 *      result, so the empty answer carries no figures at all.
 */

const db = { tutor: { findFirst: vi.fn() } };
const auth = { getServerUser: vi.fn() };
const gsc = { searchAnalytics: vi.fn() };

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: auth.getServerUser }));
vi.mock("@/lib/gsc/client", () => ({ searchAnalytics: gsc.searchAnalytics }));

const { loadMyPageTraffic } = await import("../page-traffic");

const OWN = "https://www.ibgram.com/tutor-profile/asha-verma/";
const row = (page: string, clicks: number, impressions: number, position: number) => ({
  keys: [page],
  clicks,
  impressions,
  ctr: impressions ? clicks / impressions : 0,
  position,
});
const ok = (data: unknown[]) => ({ ok: true, data, fetchedAt: "2026-11-30T12:00:00.000Z", cached: false });

beforeEach(() => {
  vi.clearAllMocks();
  // Only Date is faked: the window is computed from "now", and a test whose
  // expected dates move every day is a test nobody can read.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
  auth.getServerUser.mockResolvedValue({ id: "user-1", accountType: "tutor" });
  db.tutor.findFirst.mockResolvedValue({ slug: "asha-verma" });
  gsc.searchAnalytics.mockResolvedValue(ok([]));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("loadMyPageTraffic", () => {
  it("asks nothing of Search Console for someone who is not a tutor", async () => {
    auth.getServerUser.mockResolvedValueOnce(null);
    expect(await loadMyPageTraffic()).toEqual({ state: "unavailable" });

    auth.getServerUser.mockResolvedValueOnce({ id: "user-2", accountType: "student" });
    expect(await loadMyPageTraffic()).toEqual({ state: "unavailable" });

    // A tutor login with no tutor row has no public page either.
    db.tutor.findFirst.mockResolvedValueOnce(null);
    expect(await loadMyPageTraffic()).toEqual({ state: "unavailable" });

    expect(gsc.searchAnalytics).not.toHaveBeenCalled();
  });

  it("reads the slug off the session's own tutor row and asks about that one page", async () => {
    await loadMyPageTraffic();

    expect(db.tutor.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", deletedAt: null } }),
    );
    expect(gsc.searchAnalytics).toHaveBeenCalledTimes(1);
    const [query] = gsc.searchAnalytics.mock.calls[0]!;
    expect(query).toMatchObject({
      // 28 settled days: three days of Search Console lag, both ends inclusive.
      startDate: "2026-10-31",
      endDate: "2026-11-27",
      dimensions: ["page"],
      dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "equals", expression: OWN }] }],
    });
  });

  it("sums only this tutor's page, whatever else the response carries", async () => {
    // As if the request filter had been dropped: the whole property comes back.
    gsc.searchAnalytics.mockResolvedValueOnce(
      ok([
        row("https://www.ibgram.com/tutor-profile/someone-else/", 900, 40_000, 3),
        row("https://www.ibgram.com/tutor-profile/asha-verma-2/", 50, 2_000, 8),
        row(OWN, 12, 480, 9.25),
        row("https://www.ibgram.com/ib-tutors/gurgaon/", 300, 9_000, 5),
      ]),
    );

    expect(await loadMyPageTraffic()).toEqual({
      state: "ok",
      rangeLabel: "31 Oct – 27 Nov 2026",
      impressions: 480,
      clicks: 12,
      position: 9.25,
    });
  });

  it("reports a Search Console failure as unavailable, never as zero traffic", async () => {
    gsc.searchAnalytics.mockResolvedValueOnce({
      ok: false,
      reason: "rate-limited",
      message: "Search Console is rate-limiting this property.",
      fetchedAt: "2026-11-30T12:00:00.000Z",
    });

    expect(await loadMyPageTraffic()).toEqual({ state: "unavailable" });
  });

  it("answers 'not shown yet' with no figures when Google never showed the page", async () => {
    const result = await loadMyPageTraffic();

    expect(result).toEqual({ state: "none", rangeLabel: "31 Oct – 27 Nov 2026" });
    expect(result).not.toHaveProperty("position");
  });
});
