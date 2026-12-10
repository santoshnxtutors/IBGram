import { notFound } from "next/navigation";
import { AdminShell } from "../../../_components/AdminShell";
import { AdminPageHeader } from "../../../_components/AdminPrimitives";
import { AdminTutorEditor } from "../../../_components/AdminForms";
import { TutorReviewsAdmin } from "../../../_components/TutorReviewsAdmin";
import { getTutors } from "../../../_lib/admin-data";
import { prisma } from "@/lib/db";
import { requireCapability } from "../../../_lib/access";
import { loadTutorEditorExtras } from "../../_lib/tutor-editor-extras";
import { TutorFeesPanel, TutorLoginPanel, TutorPrimaryCityPanel } from "../../_components/TutorEditorPanels";

export const dynamic = "force-dynamic";

/**
 * Gated, at last.
 *
 * This page enforced nothing beyond "is signed in". `AdminShell` calls
 * `requireAdminSession`, which authenticates and redirects — it reads no
 * capability — and it is a CHILD of the returned JSX, so every query on the
 * page had already run by the time it rendered. An under-privileged staff
 * member who typed the URL got the full page; the rail hiding the link was the
 * only thing standing in the way, and hiding is a courtesy, never the boundary.
 *
 * The write path was looser than the read path: /admin/tutors/[id] gates on tutors.edit, its own edit screen did not.
 */
export default async function AdminTutorEdit({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireCapability("tutors.edit");
  // The rate is finance. Without money.rates it is not loaded, its fields are
  // not drawn and the Fees panel is not on the page at all.
  const rates = viewer.capabilities.has("money.rates");

  const { id } = await params;
  // Matched on the slug as well as the id. `AdminTutorEditor` redirects to
  // `/admin/tutors/<slug>/edit` after creating a tutor, so an id-only lookup
  // sent an operator who had just added somebody straight to a 404.
  const tutor = (await getTutors({ rates })).find((item) => item.id === id || item.slug === id);
  if (!tutor) notFound();

  // Loaded separately from `getTutors`, which flattens the rate through
  // `Number()` and returns only the primary city's name. The editor needs the
  // exact decimal and the real flag.
  const extras = await loadTutorEditorExtras(tutor.slug || tutor.id, { rates }).catch(() => null);
  const nowIso = new Date().toISOString();

  let reviews: Awaited<ReturnType<typeof prisma.tutorReview.findMany>> = [];
  try {
    reviews = await prisma.tutorReview.findMany({
      where: { tutorId: tutor.id },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
      take: 200,
    });
  } catch {
    reviews = [];
  }
  const serialised = reviews.map((r) => ({
    id: r.id,
    authorName: r.authorName,
    authorRole: r.authorRole,
    location: r.location,
    rating: r.rating,
    quote: r.quote,
    curriculum: r.curriculum,
    status: r.status,
    featured: r.featured,
    sortOrder: r.sortOrder,
    updatedAt: r.updatedAt.toISOString(),
  }));

  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Tutor editor" title={tutor.name} description="Edit tutor profile, verification, curriculum and location matching fields." />
      <AdminTutorEditor tutor={tutor} rates={rates} />

      {extras && (
        <>
          {extras.fees && (
            <TutorFeesPanel
              tutorKey={extras.slug || extras.tutorId}
              rate={extras.fees.hourlyRate}
              currency={extras.fees.currency}
              nowIso={nowIso}
            />
          )}
          <TutorPrimaryCityPanel
            tutorKey={extras.slug || extras.tutorId}
            locations={extras.locations}
            locationsReady={extras.locationsReady}
          />
          <TutorLoginPanel
            tutorKey={extras.slug || extras.tutorId}
            tutorName={extras.name}
            login={extras.login}
          />
        </>
      )}

      <TutorReviewsAdmin tutorLookupKey={tutor.slug || tutor.id} items={serialised} />
    </AdminShell>
  );
}
