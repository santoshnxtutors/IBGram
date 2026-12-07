import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Signed out at the classroom, and back in the class after signing in.
 *
 * Both sign-in redirects here wrote `/login/?next=…`, and nothing reads
 * `next`: the login page and the sign-in form honour `?returnTo=` alone. So a
 * student whose session lapsed mid-lesson signed in and landed on their
 * dashboard instead of back in the class.
 */

const h = vi.hoisted(() => ({ user: vi.fn(), join: vi.fn() }));

vi.mock("@/lib/auth/server", () => ({ getServerUser: h.user }));
vi.mock("@/lib/studio/join", () => ({ joinStudio: h.join }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
// The page's three screens are client components with LiveKit and the router
// behind them, and a signed-out visitor reaches none of them.
vi.mock("../Classroom", () => ({ Classroom: () => null }));
vi.mock("../Refused", () => ({ Refused: () => null }));
vi.mock("../WaitingRoom", () => ({ WaitingRoom: () => null }));

const StudioPage = (await import("../page")).default;
const { rejoinStudioAction } = await import("../rejoin-actions");

const BACK_TO_CLASS = "redirect:/login/?returnTo=%2Fstudio%2Fts_1%2F";

beforeEach(() => {
  vi.clearAllMocks();
  h.user.mockResolvedValue(null);
});

describe("signing in from the classroom", () => {
  it("brings a visitor who opened the class link back to the class", async () => {
    await expect(StudioPage({ params: Promise.resolve({ sessionId: "ts_1" }) })).rejects.toThrow(BACK_TO_CLASS);
    expect(h.join).not.toHaveBeenCalled();
  });

  it("brings a student whose session lapsed mid-lesson back to the class", async () => {
    await expect(rejoinStudioAction({ sessionId: "ts_1" })).rejects.toThrow(BACK_TO_CLASS);
    expect(h.join).not.toHaveBeenCalled();
  });
});
