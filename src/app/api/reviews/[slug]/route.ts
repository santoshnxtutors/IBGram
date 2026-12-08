import { z } from "zod";
import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { clientIp } from "@/lib/client-ip";
import { sharedLimit } from "@/lib/rate-limit-shared";
import { submitInvitedReview } from "@/lib/reviews/requests";

export const dynamic = "force-dynamic";

/** Anonymous and moderated: five reviews an hour per address keeps a script from flooding the queue. */
const tooManyReviews = sharedLimit("reviews", 5, 60 * 60_000);

const submission = z.object({
  authorName: z.string().trim().min(2, "Please write your name.").max(120, "That name is too long."),
  authorRole: z.string().trim().max(120, "That role is too long.").optional().default(""),
  location: z.string().trim().max(120, "That city name is too long.").optional().default(""),
  curriculum: z.enum(["IB", "IGCSE", "BOTH"]).optional().nullable(),
  rating: z.coerce.number().int("Pick a rating.").min(1, "Pick a rating.").max(5, "Ratings go from 1 to 5 stars."),
  quote: z.string().trim().min(20, "Please write at least a couple of sentences.").max(2000, "Please keep the review under 2000 characters."),
  /** The invitation token from `?t=`, when the review came from a review request. */
  token: z
    .string({ message: "That review link is not valid." })
    .trim()
    .min(20, "That review link is not valid.")
    .max(128, "That review link is not valid.")
    .optional()
    .nullable(),
});

async function findTutor(slug: string) {
  return prisma.tutor.findFirst({
    where: { deletedAt: null, OR: [{ slug }, { id: slug }] },
    select: { id: true, slug: true, displayName: true, headline: true, avatarUrl: true, verified: true },
  });
}

/** Public: who this review link belongs to, so the form can show the tutor. */
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const tutor = await findTutor(slug);
  if (!tutor) return jsonNoStore({ error: "That review link is not valid." }, { status: 404 });

  const agg = await prisma.tutorReview.aggregate({
    where: { tutorId: tutor.id, status: "published" },
    _avg: { rating: true },
    _count: { _all: true },
  });

  return jsonNoStore({
    tutor,
    rating: agg._count._all ? Number((agg._avg.rating ?? 0).toFixed(1)) : null,
    count: agg._count._all,
  });
}

/**
 * Public review submission from the tutor's shared link / QR code. Lands as
 * "review" (pending) so the IB Gram team moderates it before it goes public.
 */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const tutor = await findTutor(slug);
  if (!tutor) return jsonNoStore({ error: "That review link is not valid." }, { status: 404 });

  const parsed = submission.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Please check the form." }, { status: 400 });
  const input = parsed.data;

  // Cheap double-submit / spam guard: the same words for the same tutor land once.
  const duplicate = await prisma.tutorReview.findFirst({
    where: { tutorId: tutor.id, quote: input.quote },
    select: { id: true },
  });
  if (duplicate) return jsonNoStore({ ok: true, duplicate: true });

  if (await tooManyReviews(clientIp(request.headers))) {
    return jsonNoStore(
      { error: "Too many reviews from this connection. Please try again in an hour." },
      { status: 429 },
    );
  }

  /**
   * Through its invitation: attributed to the invited student and anchored to
   * the class, and the link is spent. A bad link is refused in words rather
   * than quietly filed as anonymous, because the family believes it is verified.
   */
  if (input.token) {
    const filed = await submitInvitedReview({
      token: input.token,
      tutorId: tutor.id,
      now: new Date(),
      review: {
        authorName: input.authorName,
        authorRole: input.authorRole || null,
        location: input.location || null,
        curriculum: input.curriculum ?? null,
        rating: input.rating,
        quote: input.quote,
      },
    });
    return filed.ok ? jsonNoStore({ ok: true }) : jsonNoStore({ error: filed.error }, { status: filed.status });
  }

  /**
   * Who wrote it, when they are signed in.
   *
   * Without this no review could be traced back to the student who left it, so
   * the "Rate your class" prompt on their Home could never clear: it asks
   * whether THIS student has reviewed THIS tutor, and every review answered
   * "nobody". Anonymous reviews stay allowed — a parent may review from the
   * public page without an account — and simply carry no author.
   */
  const author = await getServerUser().catch(() => null);

  await prisma.tutorReview.create({
    data: {
      tutorId: tutor.id,
      authorUserId: author?.id ?? null,
      authorName: input.authorName,
      authorRole: input.authorRole || null,
      location: input.location || null,
      curriculum: input.curriculum ?? null,
      rating: input.rating,
      quote: input.quote,
      status: "review",
    },
  });

  // No cache is cleared here: nothing is public until a moderator publishes it,
  // and the publish paths revalidate. Clearing it on every anonymous POST let a
  // script keep expiring one tutor's cached profile.

  return jsonNoStore({ ok: true });
}
