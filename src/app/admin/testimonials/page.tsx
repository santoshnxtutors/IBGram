import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader, AdminCard, AdminEmptyState } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { TestimonialsClient } from "./TestimonialsClient";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function AdminTestimonialsPage() {
  // reviews.moderate, because that is what /admin/api/testimonials enforces on
  // every write: gating the page on the broader content.edit would open the
  // queue to an operator whose every save the API then refuses.
  await requireCapability("reviews.moderate");
  let items: Awaited<ReturnType<typeof prisma.testimonial.findMany>> = [];
  let dbError: string | null = null;
  try {
    items = await prisma.testimonial.findMany({ where: { kind: "review" }, orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }], take: 200 });
  } catch (err) {
    dbError = err instanceof Error ? err.message : String(err);
  }

  const serialised = items.map((item) => ({
    id: item.id,
    kind: item.kind,
    authorName: item.authorName,
    authorRole: item.authorRole,
    location: item.location,
    rating: item.rating,
    quote: item.quote,
    curriculum: item.curriculum,
    status: item.status,
    useOnHomepage: item.useOnHomepage,
    featured: item.featured,
    sortOrder: item.sortOrder,
    updatedAt: item.updatedAt.toISOString(),
  }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Content"
        title="Parent & Student Reviews"
        description="Short reviews shown on the homepage 'Stories from families' grid. Success stories are managed separately under Success Stories."
      />
      <AdminCard>
        {dbError ? <AdminEmptyState title="Database not reachable" detail={dbError} /> : <TestimonialsClient items={serialised} />}
      </AdminCard>
    </AdminShell>
  );
}
