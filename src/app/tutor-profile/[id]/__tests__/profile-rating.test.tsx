import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { JsonLd } from "@/components/seo-city/JsonLd";
import { TutorDecisionPanel } from "@/components/tutor-profile/TutorDecisionPanel";
import { allTutors } from "@/lib/tutor-data";

import type { TutorPricing } from "../pricing";

/**
 * `Tutor.rating` is a number an operator types; `reviews` counts the published
 * reviews. The profile paired them: in its JSON-LD as an `aggregateRating`
 * (with `offers`, against the spec's "the SEO structured data stays exactly as
 * it is"), and on screen as "4.9 from 0 reviews".
 */

const tutor = { ...allTutors[0]!, id: "tut-1", slug: "priya-menon", rating: 4.9, reviews: 0 };

const pricing: TutorPricing = {
  bookable: true,
  plans: [
    {
      id: "starter",
      name: "4 lessons",
      summary: "A month of weekly lessons.",
      sessions: 4,
      validDays: 45,
      total: "INR 10,000.00",
      totalAmount: "10000.00",
      perSession: "INR 2,500.00",
    },
  ],
  hourlyRate: "INR 2,500.00",
  currency: "INR",
  unavailableReason: null,
  usd: null,
};

const h = vi.hoisted(() => ({ dbDown: false }));

vi.mock("@/lib/cms/public-tutors", () => ({
  getPublicTutor: vi.fn(async (idOrSlug: string) => {
    if (h.dbDown) throw new Error("connection refused");
    return idOrSlug === "priya-menon" || idOrSlug === "tut-1" ? tutor : null;
  }),
  // An old slug that starts with a public tutor's name is sent to their live profile.
  findRenamedTutorSlug: vi.fn(async (requested: string) => (requested.startsWith("priya-menon-") ? "priya-menon" : null)),
}));
// One published review, so the old graph's gate on a review count was open.
vi.mock("@/lib/cms/public-reviews", () => ({ getTutorReviewsForPublic: vi.fn(async () => [{ id: "r-1" }]) }));
vi.mock("@/lib/cms/tutor-reach", () => ({ getTutorReachPagesForTutor: vi.fn(async () => []) }));
vi.mock("../pricing", () => ({ loadTutorPricing: vi.fn(async () => pricing) }));
vi.mock("@/components/tutor-profile/TutorProfileDetails", () => ({ TutorProfileDetails: () => null }));
vi.mock("@/components/booking/BookDemoModal", () => ({ BookDemoModal: () => null }));
vi.mock("@/lib/auth/useCurrentUser", () => ({ useCurrentUser: () => ({ user: null }) }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  notFound: () => {
    throw new Error("notFound");
  },
  permanentRedirect: () => {
    throw new Error("redirect");
  },
}));

const { default: TutorProfilePage } = await import("../page");

describe("a tutor with a typed 4.9", () => {
  it("puts no aggregateRating and no offers in the profile's structured data", async () => {
    const tree = (await TutorProfilePage({ params: Promise.resolve({ id: "priya-menon" }) })) as ReactElement<{
      children: ReactNode;
    }>;
    const jsonLd = Children.toArray(tree.props.children).find(
      (child): child is ReactElement<{ data: { "@graph": Array<Record<string, unknown>> } }> =>
        isValidElement(child) && child.type === JsonLd,
    );
    const service = jsonLd?.props.data["@graph"].find((node) => node["@type"] === "Service");

    expect(service).toBeDefined();
    expect(service).not.toHaveProperty("aggregateRating");
    expect(service).not.toHaveProperty("offers");
  });

  it("takes the review count from the published reviews it shows, not the separately cached tutor row", async () => {
    const tree = (await TutorProfilePage({ params: Promise.resolve({ id: "priya-menon" }) })) as ReactElement<{
      children: ReactNode;
    }>;
    const panel = Children.toArray(tree.props.children).find(
      (child): child is ReactElement<{ tutor: { reviews: number } }> =>
        isValidElement(child) && child.type === TutorDecisionPanel,
    );
    expect(panel?.props.tutor.reviews).toBe(1);
  });

  it("shows no rating on the profile when no published review stands behind it", () => {
    const html = renderToStaticMarkup(
      <TutorDecisionPanel tutor={tutor} pricing={pricing} checkoutBase="/payment/?tutor=priya-menon" />,
    );

    expect(html).not.toContain("from 0 reviews");
    expect(html).not.toContain(">Rating<");
  });
});

describe("the profile as a cached (ISR) page", () => {
  it("is not force-dynamic, so it can be served from the cache", async () => {
    const page = await import("../page");
    expect(page).not.toHaveProperty("dynamic", "force-dynamic");
    expect(page.generateStaticParams()).toEqual([]);
  });

  it("fails when the database is down, instead of caching a 404 for a real tutor", async () => {
    h.dbDown = true;
    try {
      await expect(TutorProfilePage({ params: Promise.resolve({ id: "priya-menon" }) })).rejects.toThrow(
        "connection refused",
      );
    } finally {
      h.dbDown = false;
    }
  });

  it("answers 404 only for a tutor that is not public", async () => {
    await expect(TutorProfilePage({ params: Promise.resolve({ id: "nobody" }) })).rejects.toThrow("notFound");
  });

  it("redirects a renamed slug to the live profile instead of answering 404", async () => {
    await expect(
      TutorProfilePage({ params: Promise.resolve({ id: "priya-menon-ib-maths-tutor" }) }),
    ).rejects.toThrow("redirect");
  });
});
