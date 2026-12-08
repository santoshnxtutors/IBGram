import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { TUTOR_REACH_CACHE_TAG, countWords } from "@/lib/cms/tutor-reach";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";
import { refuseOutOfScope } from "../../../_lib/record-scope";

export const dynamic = "force-dynamic";

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

const faqSchema = z.array(z.object({ question: z.string().min(1), answer: z.string().min(1) }));

const patchSchema = z.object({
  tutorId: z.string().min(1).optional(),
  slug: z.string().min(1).max(200).optional(),
  subject: z.string().min(1).max(120).optional(),
  board: z.string().min(1).max(120).optional(),
  mode: z.string().max(40).optional(),
  city: z.string().max(120).optional().nullable(),
  title: z.string().min(1).max(300).optional(),
  h1: z.string().min(1).max(300).optional(),
  intro: z.string().max(1000).optional().nullable(),
  body: z.string().max(40000).optional(),
  faqs: faqSchema.optional(),
  metaTitle: z.string().max(300).optional().nullable(),
  metaDescription: z.string().max(600).optional().nullable(),
  metaKeywords: z.array(z.string()).optional(),
  status: z.enum(["draft", "review", "published", "archived"]).optional(),
  indexFlag: z.enum(["index", "noindex", "auto"]).optional(),
  publishedAt: z.string().datetime().optional().nullable(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("tutors.edit");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "reachPage", id);
  if (hidden) return hidden;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const { publishedAt, faqs, body, slug, ...rest } = parsed.data;

  // Moving the page to another tutor stays inside the territory too.
  const target = rest.tutorId ? await refuseOutOfScope(ctx, "tutor", rest.tutorId) : null;
  if (target) return target;

  // Reject slug collision with a DIFFERENT page.
  let finalSlug: string | undefined;
  if (slug !== undefined) {
    finalSlug = slugify(slug);
    if (!finalSlug) return jsonNoStore({ error: "Slug cannot be empty." }, { status: 400 });
    const collision = await prisma.tutorReachPage.findFirst({
      where: { slug: finalSlug, NOT: { id } },
      select: { id: true },
    });
    if (collision) {
      return jsonNoStore({ error: `Slug "${finalSlug}" is already used.` }, { status: 409 });
    }
  }

  const updated = await mutateAs(ctx, {
    action: "tutorReachPage.update",
    entityType: "TutorReachPage",
    entityId: id,
    metadata: { fields: Object.keys(parsed.data) },
    run: (tx) =>
      tx.tutorReachPage.update({
        where: { id },
        data: {
          ...rest,
          ...(finalSlug ? { slug: finalSlug } : {}),
          ...(body !== undefined ? { body, wordCount: countWords(body) } : {}),
          ...(faqs !== undefined ? { faqs } : {}),
          ...(publishedAt !== undefined ? { publishedAt: publishedAt ? new Date(publishedAt) : null } : {}),
        },
      }),
  });
  applyRevalidationTargets({ tags: [TUTOR_REACH_CACHE_TAG], paths: [], reason: "tutor reach page changed" });
  return jsonNoStore({ item: updated });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("tutors.edit");
  if (isResponse(ctx)) return ctx;

  const reason = await requireReason(request);
  if (isResponse(reason)) return reason;
  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "reachPage", id);
  if (hidden) return hidden;
  await mutateAs(ctx, {
    action: "tutorReachPage.delete",
    entityType: "TutorReachPage",
    entityId: id,
    reason,
    destructive: true,
    run: (tx) => tx.tutorReachPage.delete({ where: { id } }),
  });
  applyRevalidationTargets({ tags: [TUTOR_REACH_CACHE_TAG], paths: [], reason: "tutor reach page changed" });
  return jsonNoStore({ ok: true });
}
