import "server-only";
import { prisma } from "@/lib/db";
import { cachedQuery, TAGGED_DATA_REVALIDATE } from "@/lib/cache/cached-query";

export const PUBLIC_FAQS_CACHE_TAG = "cms:public-faqs";

export type PublicFaq = {
  question: string;
  answer: string;
};

export const getPublicHomepageFaqs = cachedQuery(
  async (): Promise<PublicFaq[] | null> => {
    const rows = await prisma.faqItem.findMany({
      where: {
        status: "published",
        OR: [
          { category: { in: ["homepage", "home", "general"] } },
          { pageId: { in: ["/", "home", "homepage"] } },
        ],
      },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      take: 12,
    });
    if (!rows.length) return null;
    return rows.map((row) => ({ question: row.question, answer: row.answer }));
  },
  ["public-homepage-faqs"],
  { tags: [PUBLIC_FAQS_CACHE_TAG], revalidate: TAGGED_DATA_REVALIDATE },
  null,
);
