// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const revalidatePath = vi.fn();
const revalidateTag = vi.fn();

vi.mock("next/cache", () => ({
  revalidatePath,
  revalidateTag,
}));

const fetchMock = vi.fn(async () => new Response("{}"));

beforeEach(() => {
  // Fresh process state per test: the module keeps its window and limit on globalThis.
  globalThis.__ibgramRevalidation = undefined;
  vi.resetModules();
  revalidatePath.mockClear();
  revalidateTag.mockClear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const listTagCalls = () => revalidateTag.mock.calls.filter(([tag]) => tag === "cms:tutors").length;
const posted = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    headers: (init as RequestInit).headers as Record<string, string>,
    body: JSON.parse(String((init as RequestInit).body)) as { tags: string[]; paths: string[] },
  }));

describe("cache revalidation helpers", () => {
  it("returns no-store JSON responses for admin APIs", async () => {
    const { jsonNoStore } = await import("../revalidation");
    const response = jsonNoStore({ ok: true });

    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(response.headers.get("Pragma")).toBe("no-cache");
    expect(response.headers.get("Expires")).toBe("0");
  });

  it("refreshes paths at once and tags stale-while-revalidate, deduplicated", async () => {
    const { applyRevalidationTargets } = await import("../revalidation");

    const result = applyRevalidationTargets({
      reason: "test",
      paths: ["/", "/", "/blog/test/"],
      tags: ["blog", "blog"],
    });

    expect(result.paths).toEqual(["/", "/blog/test/"]);
    expect(result.tags).toEqual(["blog"]);
    // `{ expire: 0 }` made every page carrying the tag a blocking re-render.
    expect(revalidateTag).toHaveBeenCalledWith("blog", "max");
    expect(revalidateTag).not.toHaveBeenCalledWith("blog", { expire: 0 });
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(revalidatePath).toHaveBeenCalledWith("/blog/test/");
  });
});

describe("relaying to sibling Next instances", () => {
  it("posts every revalidation to the other ports once, with the secret", async () => {
    vi.stubEnv("NEXT_INSTANCE_PORTS", "3005,3006, 3007");
    vi.stubEnv("PORT", "3005");
    vi.stubEnv("REVALIDATION_SECRET", "s3cret");
    const { applyRevalidationTargets, FANOUT_HEADER } = await import("../revalidation");

    applyRevalidationTargets({ reason: "admin edit", paths: ["/tutors/"], tags: ["cms:tutors"] });

    expect(posted().map((call) => call.url)).toEqual([
      "http://127.0.0.1:3006/api/revalidate/",
      "http://127.0.0.1:3007/api/revalidate/",
    ]);
    for (const call of posted()) {
      expect(call.headers["x-revalidation-secret"]).toBe("s3cret");
      expect(call.headers[FANOUT_HEADER]).toBe("1");
      expect(call.body).toMatchObject({ paths: ["/tutors/"], tags: ["cms:tutors"] });
      expect(call.body).not.toHaveProperty("expireNow");
    }
  });

  it("expires a narrow tag at once when asked, here and on every sibling", async () => {
    vi.stubEnv("NEXT_INSTANCE_PORTS", "3005,3006");
    vi.stubEnv("PORT", "3005");
    vi.stubEnv("REVALIDATION_SECRET", "s3cret");
    const { applyRevalidationTargets } = await import("../revalidation");

    applyRevalidationTargets(
      { reason: "review hidden", paths: [], tags: ["cms:tutor-reviews:t-1"] },
      { expireNow: true },
    );

    expect(revalidateTag).toHaveBeenCalledWith("cms:tutor-reviews:t-1", { expire: 0 });
    expect(revalidateTag).not.toHaveBeenCalledWith("cms:tutor-reviews:t-1", "max");
    expect(posted()).toHaveLength(1);
    expect(posted()[0].body).toMatchObject({ tags: ["cms:tutor-reviews:t-1"], expireNow: true });
  });

  it("never relays a relayed revalidation, and stays quiet with one instance or no secret", async () => {
    vi.stubEnv("NEXT_INSTANCE_PORTS", "3005,3006");
    vi.stubEnv("PORT", "3005");
    vi.stubEnv("REVALIDATION_SECRET", "s3cret");
    const { applyRevalidationTargets } = await import("../revalidation");

    applyRevalidationTargets({ reason: "relayed", paths: [], tags: ["blog"] }, { fanOut: false });
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("REVALIDATION_SECRET", "");
    applyRevalidationTargets({ reason: "no secret", paths: [], tags: ["blog"] });
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("REVALIDATION_SECRET", "s3cret");
    vi.stubEnv("NEXT_INSTANCE_PORTS", "3005");
    applyRevalidationTargets({ reason: "single instance", paths: [], tags: ["blog"] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a tutor's own edit", () => {
  const tutor = { id: "t-1", slug: "priya" };

  it("refreshes their own pages, and the site-wide tutor list at most once per window", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PORT", "3005");
    vi.stubEnv("REVALIDATION_SECRET", "s3cret");
    const { revalidateTutorSelfEdit, TUTOR_LIST_COALESCE_MS } = await import("../revalidation");

    revalidateTutorSelfEdit("user-a", tutor);

    expect(revalidatePath).toHaveBeenCalledWith("/tutor-profile/priya/");
    expect(revalidatePath).toHaveBeenCalledWith("/tutor-profile/t-1/");
    expect(revalidateTag).toHaveBeenCalledWith("cms:tutor:t-1", "max");
    expect(listTagCalls()).toBe(1);

    // Many tutors, one window: no further site-wide refresh, one queued send.
    for (const user of ["user-b", "user-c", "user-d"]) revalidateTutorSelfEdit(user, { id: user, slug: user });
    expect(listTagCalls()).toBe(1);
    expect(revalidatePath).toHaveBeenCalledWith("/tutor-profile/user-d/");
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(TUTOR_LIST_COALESCE_MS);
    expect(posted()).toHaveLength(1);
    expect(posted()[0].url).toBe("http://127.0.0.1:3005/api/revalidate/");
    expect(posted()[0].body.tags).toContain("cms:tutors");
  });

  it("refreshes one account's own pages at most once a minute", async () => {
    const { revalidateTutorSelfEdit } = await import("../revalidation");

    revalidateTutorSelfEdit("user-a", tutor);
    revalidatePath.mockClear();
    revalidateTutorSelfEdit("user-a", tutor);

    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("drops the queued send when the team refreshed the list meanwhile", async () => {
    vi.useFakeTimers();
    vi.stubEnv("REVALIDATION_SECRET", "s3cret");
    const { applyRevalidationTargets, revalidateTutorSelfEdit, TUTOR_LIST_COALESCE_MS } = await import("../revalidation");

    revalidateTutorSelfEdit("user-a", tutor);
    revalidateTutorSelfEdit("user-b", { id: "t-2", slug: "ravi" });
    await vi.advanceTimersByTimeAsync(60_000);
    applyRevalidationTargets({ reason: "admin approved a tutor", paths: [], tags: ["cms:tutors"] });
    await vi.advanceTimersByTimeAsync(TUTOR_LIST_COALESCE_MS);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
