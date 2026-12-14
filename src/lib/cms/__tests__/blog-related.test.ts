import { describe, expect, it } from "vitest";
import { rankRelatedPosts } from "../blog-related";

const posts = [
  { slug: "ib-economics-guide-uae-students", tags: ["uae", "ib-dp", "subject-guide"], title: "IB Economics" },
  { slug: "ib-chemistry-ia-ideas-uae", tags: ["uae", "coursework"], title: "IB Chemistry IA ideas" },
  { slug: "khalifa-city-ib-igcse-family-guide", tags: ["uae", "abu-dhabi"], title: "Khalifa City" },
];

describe("rankRelatedPosts", () => {
  it("puts the subject and place matches first, keeps list order on ties", () => {
    expect(rankRelatedPosts(posts, "/uae/dubai/ib-chemistry-ia-help/ IB chemistry IA help in Dubai", 1)[0].slug).toBe(
      "ib-chemistry-ia-ideas-uae",
    );
    expect(rankRelatedPosts(posts, "/uae/abu-dhabi/khalifa-city/", 1)[0].slug).toBe("khalifa-city-ib-igcse-family-guide");
    expect(rankRelatedPosts(posts, "/uae/nothing-matches/", 3).map((p) => p.slug)).toEqual(posts.map((p) => p.slug));
  });
});
