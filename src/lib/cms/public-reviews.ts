import "server-only";
import { prisma } from "@/lib/db";
import { CACHE_TAGS, tutorTag } from "@/lib/cache/cache-tags";
import { cachedQuery, TAGGED_DATA_REVALIDATE } from "@/lib/cache/cached-query";

export type PublicReview = {
  id: string;
  name: string;
  role: string | null;
  location: string;
  rating: number;
  text: string;
};

export type PublicSuccessStory = {
  id: string;
  name: string;
  subject: string;
  focus: string;
  outcome: string;
  nextStep: string;
  accent: string;
  image: string;
  imageAlt: string;
};

export type PublicTutorReview = {
  id: string;
  name: string;
  role: string | null;
  location: string;
  rating: number;
  text: string;
  /** The public reply under the review (tutor's or operations'), or null. */
  reply?: string | null;
};

function normaliseImageUrl(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("/uploads/")) return `/api/media/${trimmed.slice("/uploads/".length)}`;
  if (trimmed.startsWith("uploads/")) return `/api/media/${trimmed.slice("uploads/".length)}`;
  if (trimmed.startsWith("/")) return trimmed;
  return `/${trimmed}`;
}

/**
 * Homepage "Stories from families using IB Gram" — pulls published Testimonials
 * (kind=review) marked `useOnHomepage`. Returns null if DB unreachable so the
 * frontend can fall back to its static seed array.
 */
const getCachedHomepageReviews = cachedQuery(
  async (): Promise<PublicReview[] | null> => {
    const rows = await prisma.testimonial.findMany({
      where: {
        status: "published",
        useOnHomepage: true,
        kind: "review",
      },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
      take: 24,
    });
    if (rows.length === 0) return null;
    return rows.map((row) => ({
      id: row.id,
      name: row.authorName,
      role: row.authorRole,
      location: row.location ?? "",
      rating: row.rating ?? 5,
      text: row.quote,
    }));
  },
  ["public-homepage-reviews"],
  { tags: [CACHE_TAGS.testimonials], revalidate: TAGGED_DATA_REVALIDATE },
  null,
);

/**
 * The cache layer can hand back a restored value that is no longer a real array, which then
 * breaks any consumer that spreads it. Callers get an array or null, never anything else.
 */
export async function getPublicHomepageReviews(): Promise<PublicReview[] | null> {
  const rows = await getCachedHomepageReviews();
  if (Array.isArray(rows)) return rows.length > 0 ? rows : null;
  return rows ? (Object.values(rows) as PublicReview[]) : null;
}

/**
 * Homepage "Our Student Success Stories" — pulls published SuccessStory rows.
 * Returns null if DB unreachable so the frontend can fall back to its static seed array.
 */
export const getPublicSuccessStories = cachedQuery(
  async (): Promise<PublicSuccessStory[] | null> => {
    const rows = await prisma.successStory.findMany({
      where: { status: "published" },
      include: { imageAsset: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
      take: 24,
    });
    if (rows.length === 0) return null;
    return rows.map((row) => ({
      id: row.id,
      name: row.studentName,
      subject: row.subject ?? "",
      focus: row.focus ?? "Student story",
      outcome: row.outcome ?? "",
      nextStep: row.nextStep ?? "",
      accent: row.accentClass ?? "text-primary border-primary/20 bg-primary/10",
      image: normaliseImageUrl(row.imageAsset?.url ?? null),
      imageAlt: `Success story for ${row.studentName}`,
    }));
  },
  ["public-success-stories"],
  { tags: [CACHE_TAGS.successStories], revalidate: TAGGED_DATA_REVALIDATE },
  null,
);

/**
 * Per-tutor reviews carousel — published TutorReview rows for one tutor id.
 * Returns [] if none, null if the DB is unreachable (not cached).
 */
export function getTutorReviewsForPublic(tutorId: string): Promise<PublicTutorReview[] | null> {
  return cachedQuery(
    async (): Promise<PublicTutorReview[] | null> => {
      const rows = await prisma.tutorReview.findMany({
        where: { tutorId, status: "published" },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
      });
      return rows.map((row) => ({
        id: row.id,
        name: row.authorName,
        role: row.authorRole,
        location: row.location ?? "",
        rating: row.rating,
        text: row.quote,
        // Only published reviews reach here, so a reply shows only where its review does.
        reply: row.replyBody?.trim() || null,
      }));
    },
    [`public-tutor-reviews-${tutorId}`],
    { tags: [`cms:tutor-reviews:${tutorId}`, tutorTag(tutorId)], revalidate: TAGGED_DATA_REVALIDATE },
    null,
  )();
}
