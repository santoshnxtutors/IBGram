import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader, AdminCard, AdminEmptyState } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { RedirectsClient } from "./RedirectsClient";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function AdminRedirectsPage() {
  // The proxy applies these rules at the edge, so the editor behind this page
  // can move live traffic. Nobody without seo.manage should reach it.
  await requireCapability("seo.manage");
  let rows: Awaited<ReturnType<typeof prisma.redirectRule.findMany>> = [];
  let dbError: string | null = null;
  try {
    rows = await prisma.redirectRule.findMany({ orderBy: { updatedAt: "desc" }, take: 200 });
  } catch (err) {
    dbError = err instanceof Error ? err.message : String(err);
  }

  const items = rows.map((row) => ({
    id: row.id,
    sourcePath: row.sourcePath,
    targetPath: row.targetPath,
    statusCode: row.statusCode,
    reason: row.reason,
    isActive: row.isActive,
    updatedAt: row.updatedAt.toISOString(),
  }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="SEO"
        title="Redirect Rules"
        description="Database-backed 301/302 redirects. The proxy applies these at the edge; cache invalidates immediately on save."
      />
      <AdminCard>
        {dbError ? <AdminEmptyState title="Redirect database not reachable" detail={dbError} /> : <RedirectsClient items={items} />}
      </AdminCard>
    </AdminShell>
  );
}
