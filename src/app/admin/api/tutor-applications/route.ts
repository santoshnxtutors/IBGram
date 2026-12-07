import type { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { canSeeContactDetails, isResponse, requireCapabilityForApi } from "../../_lib/access";
import { maskEmail, maskPhone } from "../../_lib/masking";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("people.view");
  if (isResponse(ctx)) return ctx;

  const [pending, catalogWithoutLogin] = await Promise.all([
    // Self-service tutor profiles awaiting (or past) review.
    prisma.tutor.findMany({
      where: { deletedAt: null, userId: { not: null } },
      orderBy: [{ approved: "asc" }, { updatedAt: "desc" }],
      take: 300,
      select: {
        id: true,
        displayName: true,
        slug: true,
        headline: true,
        bio: true,
        about: true,
        experienceYears: true,
        phone: true,
        email: true,
        status: true,
        approved: true,
        updatedAt: true,
        owner: { select: { id: true, email: true, subjects: true } },
      },
    }),
    // Legacy catalog tutors that have no login yet (admin provisions email).
    prisma.tutor.findMany({
      where: { deletedAt: null, userId: null },
      orderBy: [{ displayName: "asc" }],
      take: 500,
      select: { id: true, displayName: true, slug: true, email: true, status: true, approved: true },
    }),
  ]);

  // Masked below lead, as /admin/tutor-applications renders them: people.view
  // is a viewer baseline, and this JSON must not be the unmasked side door.
  const contact = await canSeeContactDetails();
  const email = (value: string | null) => (contact || !value ? value : maskEmail(value));
  const phone = (value: string | null) => (contact || !value ? value : maskPhone(value));

  return jsonNoStore({
    pending: pending.map((t) => ({
      id: t.id,
      displayName: t.displayName,
      slug: t.slug,
      headline: t.headline,
      bio: t.bio,
      about: t.about,
      experienceYears: t.experienceYears,
      phone: phone(t.phone),
      email: email(t.email ?? t.owner?.email ?? null),
      subjects: t.owner?.subjects ?? [],
      status: t.status,
      approved: t.approved,
      updatedAt: t.updatedAt,
    })),
    catalogWithoutLogin: catalogWithoutLogin.map((t) => ({ ...t, email: email(t.email) })),
  });
}
