"use server";

import { prisma } from "@/lib/db";
import { importResources } from "@/lib/resources/importer";

import { mutateAs } from "../_lib/audit";
import { MIN_REASON_LENGTH } from "../_lib/capabilities";

import { failed, refresh, staff, type Result } from "./shared";

/**
 * Resources admin: prices and status, imports, and access by hand. Each
 * action checks its own capability (content.edit to edit, content.publish to
 * publish or import, students.edit with a reason to grant or revoke access),
 * writes its audit row in the same transaction, and refreshes the public
 * pages on every instance.
 *
 * `{ ok: true, … }` or `{ ok: false, error }`, never a throw.
 */

export type ProductPatch = {
  id: string;
  status: "draft" | "published";
  priceUsd: number;
  accessDays: number;
  position: number;
};

export async function updateProductAction(patch: ProductPatch): Promise<Result> {
  const ctx = await staff("content.edit");
  if (!ctx) return { ok: false, error: "You do not have access to edit resources." };
  try {
    const before = await prisma.resProduct.findUnique({
      where: { id: String(patch.id) },
      select: { id: true, slug: true, status: true, priceUsd: true, accessDays: true, position: true },
    });
    if (!before) return { ok: false, error: "That resource no longer exists." };
    if (patch.status !== "draft" && patch.status !== "published") return { ok: false, error: "Status is draft or published." };
    if (patch.status !== before.status && !ctx.capabilities.has("content.publish")) {
      return { ok: false, error: "Publishing or unpublishing needs the content.publish permission." };
    }
    const priceUsd = Math.round(Number(patch.priceUsd) * 100) / 100;
    const accessDays = Math.round(Number(patch.accessDays));
    const position = Math.round(Number(patch.position));
    if (!(priceUsd >= 0.5 && priceUsd <= 10_000)) return { ok: false, error: "The dollar price must be at least 0.50." };
    if (!(accessDays >= 1 && accessDays <= 3650)) return { ok: false, error: "Access is 1 to 3,650 days." };
    if (!Number.isFinite(position)) return { ok: false, error: "Position must be a number." };

    const after = { status: patch.status, priceUsd, accessDays, position };
    await mutateAs(ctx, {
      action: "resources.product.update",
      entityType: "ResProduct",
      entityId: before.id,
      before: { ...before, priceUsd: Number(before.priceUsd) },
      after,
      run: (tx) => tx.resProduct.update({ where: { id: before.id }, data: after, select: { id: true } }),
    });
    refresh([before.slug], `resource ${before.slug} edited`);
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function checkImportAction(json: string): Promise<Result<{ errors: string[]; warnings: string[]; questions: number; marks: number; slug: string | null }>> {
  const ctx = await staff("content.edit");
  if (!ctx) return { ok: false, error: "You do not have access to import resources." };
  if (json.length > 4_000_000) return { ok: false, error: "That file is over 4 MB." };
  let input: unknown;
  try {
    input = JSON.parse(json);
  } catch (error) {
    return { ok: false, error: `Not valid JSON: ${error instanceof Error ? error.message : ""}` };
  }
  let v: Awaited<ReturnType<typeof importResources>>;
  try {
    // The importer's own check, without writing: a partial file is checked
    // against its stored suite, with the suite's programme (MYP or DP rules).
    v = await importResources(prisma, input, { write: false });
  } catch (error) {
    return { ok: false, error: `The file's shape is wrong: ${error instanceof Error ? error.message : "unreadable"}` };
  }
  const slug = (input as { product?: { slug?: unknown } })?.product?.slug;
  return { ok: true, errors: v.errors, warnings: v.warnings, questions: v.questions, marks: v.marks, slug: typeof slug === "string" ? slug : null };
}

export async function commitImportAction(json: string): Promise<Result<{ summary: string }>> {
  const ctx = await staff("content.publish");
  if (!ctx) return { ok: false, error: "Importing publishes content, so it needs the content.publish permission." };
  if (json.length > 4_000_000) return { ok: false, error: "That file is over 4 MB." };
  try {
    const input: unknown = JSON.parse(json);
    const outcome = await importResources(prisma, input, { write: true });
    if (!outcome.written || !outcome.product) return { ok: false, error: outcome.errors.slice(0, 12).join("\n") || "Nothing was written." };
    const { slug, id } = outcome.product;
    const counts = { created: outcome.created, updated: outcome.updated, retired: outcome.retired, deleted: outcome.deleted };
    // The import commits in its own long transaction; this records who ran it and what changed.
    await mutateAs(ctx, {
      action: "resources.import",
      entityType: "ResProduct",
      entityId: id,
      after: { slug, ...counts },
      run: async () => counts,
    });
    refresh([slug], `resource ${slug} imported`);
    return {
      ok: true,
      summary:
        `${slug}: ${counts.created} new, ${counts.updated} updated, ${counts.retired} retired, ${counts.deleted} removed.` +
        (counts.created > 0 ? ` The ${counts.created} new question(s) are drafts: check, approve and publish them in Questions.` : ""),
    };
  } catch (error) {
    return failed(error);
  }
}

const SCOPE_RE = /^(all|product:[a-z0-9-]{1,120})$/;

export async function grantAccessAction(input: { email: string; scope: string; days: number; reason: string }): Promise<Result> {
  const ctx = await staff("students.edit");
  if (!ctx) return { ok: false, error: "Granting access needs the students.edit permission." };
  const reason = String(input.reason ?? "").trim();
  if (reason.length < MIN_REASON_LENGTH) return { ok: false, error: `Give a reason of at least ${MIN_REASON_LENGTH} characters.` };
  if (!SCOPE_RE.test(String(input.scope))) return { ok: false, error: "Choose a resource." };
  const days = Math.round(Number(input.days));
  if (!(days >= 1 && days <= 3650)) return { ok: false, error: "Access is 1 to 3,650 days." };
  try {
    const user = await prisma.user.findFirst({
      where: { email: { equals: String(input.email).trim(), mode: "insensitive" } },
      select: { id: true, email: true },
    });
    if (!user) return { ok: false, error: "No account has that email. The student must sign up first." };
    const validUntil = new Date(Date.now() + days * 86_400_000);
    await mutateAs(ctx, {
      action: "resources.access.grant",
      entityType: "ResAccess",
      entityId: (row: { id: string }) => row.id,
      reason,
      after: { userId: user.id, scope: input.scope, validUntil: validUntil.toISOString() },
      run: (tx) =>
        tx.resAccess.create({
          data: { userId: user.id, scope: input.scope, validUntil, source: "admin", note: reason.slice(0, 500), grantedById: ctx.userId },
          select: { id: true },
        }),
    });
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}

export async function revokeAccessAction(input: { id: string; reason: string }): Promise<Result> {
  const ctx = await staff("students.edit");
  if (!ctx) return { ok: false, error: "Revoking access needs the students.edit permission." };
  const reason = String(input.reason ?? "").trim();
  if (reason.length < MIN_REASON_LENGTH) return { ok: false, error: `Give a reason of at least ${MIN_REASON_LENGTH} characters.` };
  try {
    const row = await prisma.resAccess.findUnique({ where: { id: String(input.id) }, select: { id: true, revokedAt: true, scope: true, userId: true } });
    if (!row || row.revokedAt) return { ok: false, error: "That access is already gone." };
    await mutateAs(ctx, {
      action: "resources.access.revoke",
      entityType: "ResAccess",
      entityId: row.id,
      reason,
      before: row,
      run: (tx) => tx.resAccess.update({ where: { id: row.id }, data: { revokedAt: new Date() }, select: { id: true, revokedAt: true } }),
    });
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}
