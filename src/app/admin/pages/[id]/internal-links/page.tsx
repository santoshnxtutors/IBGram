import { notFound } from "next/navigation";
import { AdminShell } from "../../../_components/AdminShell";
import { AdminPageHeader, AdminCard, AdminDataTable, AdminStatusBadge } from "../../../_components/AdminPrimitives";
import { requireCapability } from "../../../_lib/access";
import { getPageById } from "../../../_lib/admin-data";

export default async function AdminPageInternalLinks({ params }: { params: Promise<{ id: string }> }) {
  // content.edit: this page only lists the link rows of a draft. Generating or
  // approving them is seo.manage on /admin/api/internal-links, and gating the
  // view on that would hide a read from the operator drafting the page.
  await requireCapability("content.edit");
  const { id } = await params;
  const page = await getPageById(decodeURIComponent(id));
  if (!page) notFound();
  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Internal links" title={page.title} description="Generate, approve and audit crawlable links for this page." />
      <AdminCard>
        <AdminDataTable columns={["Anchor", "Target", "Type", "Priority", "Follow", "Status"]} rows={page.internalLinks.map((link) => [link.anchorText, link.targetUrl, link.linkType, link.priority, link.followStatus, <AdminStatusBadge key={link.linkId} status={link.linkStatus === "active" ? "published" : "review"} />])} empty="No links for this page yet." />
      </AdminCard>
    </AdminShell>
  );
}

