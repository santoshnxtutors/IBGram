import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * A reply to a review appears under it on the public profile.
 *
 * Tutors could post one from /tutor/reviews, and were told it "does not appear
 * on your public page yet": the loader never read `replyBody` and the card
 * never rendered it. The loader reads only published reviews, so a reply is
 * visible exactly where its review is.
 */

vi.mock("server-only", () => ({}));
const rows = vi.hoisted(() => ({ value: [] as Array<Record<string, unknown>>, where: null as unknown }));
vi.mock("@/lib/db", () => ({
  prisma: {
    tutorReview: {
      findMany: vi.fn(async ({ where }: { where: unknown }) => {
        rows.where = where;
        return rows.value;
      }),
    },
  },
}));
vi.mock("@/lib/cache/cached-query", () => ({
  cachedQuery: (fn: () => unknown) => fn,
  TAGGED_DATA_REVALIDATE: 60,
}));

const { getTutorReviewsForPublic } = await import("@/lib/cms/public-reviews");
const { TutorReviewsCarousel } = await import("../TutorReviewsCarousel");

const row = (over: Record<string, unknown> = {}) => ({
  id: "r-1",
  authorName: "Meera",
  authorRole: "Parent",
  location: "Gurugram",
  rating: 5,
  quote: "Clear and patient.",
  replyBody: null,
  ...over,
});

describe("review replies on the public profile", () => {
  it("loads the reply with published reviews only", async () => {
    rows.value = [row({ replyBody: "  Thank you, Meera — Aarav did the work.  " }), row({ id: "r-2" })];

    const reviews = await getTutorReviewsForPublic("t-1");

    expect(rows.where).toEqual({ tutorId: "t-1", status: "published" });
    expect(reviews?.map((r) => r.reply)).toEqual(["Thank you, Meera — Aarav did the work.", null]);
  });

  it("renders it under the review, and nothing where there is none", () => {
    const html = renderToStaticMarkup(
      <TutorReviewsCarousel
        tutorFirstName="Priya"
        reviews={[
          { id: "r-1", name: "Meera", role: "Parent", location: "Gurugram", rating: 5, text: "Clear.", reply: "Thank you!" },
          { id: "r-2", name: "Dev", role: null, location: "", rating: 4, text: "Good.", reply: null },
        ]}
      />,
    );

    expect(html).toContain("Thank you!");
    expect(html.match(/>Reply</g)).toHaveLength(1);
  });
});
