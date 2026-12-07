import { notFound } from "next/navigation";
import { AdminShell } from "../../../_components/AdminShell";
import { AdminPageHeader, AdminCard, AdminQualityChecklist } from "../../../_components/AdminPrimitives";
import { requireCapability } from "../../../_lib/access";
import { getPageById } from "../../../_lib/admin-data";
import { runPublishChecklist } from "../../../_lib/publish-checklist";
import { AdminPagePublishControls } from "./AdminPagePublishControls";

export default async function AdminPagePublish({ params }: { params: Promise<{ id: string }> }) {
  // content.publish, not content.edit: the control on this page is what makes a
  // draft public, and the level baselines say in so many words that a manager
  // may edit content but may not publish it. Matches /admin/api/pages PATCH.
  await requireCapability("content.publish");
  const { id } = await params;
  const page = await getPageById(decodeURIComponent(id));
  if (!page) notFound();
  const checklist = runPublishChecklist(page);
  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Publish" title={`Publish checklist: ${page.title}`} description="Indexable SEO pages are blocked until core quality, metadata, FAQs, schema, disclaimers and internal links pass." />
      <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
        <AdminCard><AdminQualityChecklist errors={checklist.errors} warnings={checklist.warnings} /></AdminCard>
        <AdminCard>
          <AdminPagePublishControls pageId={page.id} canPublish={checklist.ok} currentStatus={page.status} />
        </AdminCard>
      </div>
    </AdminShell>
  );
}

