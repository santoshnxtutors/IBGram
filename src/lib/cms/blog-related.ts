/**
 * Picks the posts most relevant to a page by shared words between the page's
 * own text (path, keyword) and each post's slug and tags. Pure, so a landing
 * page can rank the cached card list without another query.
 *
 * ponytail: word overlap, not semantics. Good enough to route "IB chemistry in
 * Dubai" pages to chemistry posts; swap for embeddings if it ever misroutes.
 */
const STOP = new Set(["uae", "ib", "igcse", "and", "the", "for", "in", "of", "to", "a", "tutor", "tutors", "guide", "home", "online", "best", "near", "me"]);

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
}

export function rankRelatedPosts<T extends { slug: string; tags: string[]; title: string }>(
  posts: T[],
  pageText: string,
  take: number,
): T[] {
  const want = words(pageText);
  return posts
    .map((p, i) => {
      const have = words(`${p.slug} ${p.tags.join(" ")} ${p.title}`);
      let score = 0;
      for (const w of want) if (have.has(w)) score++;
      return { p, score, i };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, take)
    .map((x) => x.p);
}
