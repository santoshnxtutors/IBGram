import { notFound } from "next/navigation";
import { AdminShell } from "../../../_components/AdminShell";
import { AdminPageHeader, AdminCard, AdminJsonViewer } from "../../../_components/AdminPrimitives";
import { requireCapability } from "../../../_lib/access";
import { getPageById } from "../../../_lib/admin-data";

export default async function AdminPageSchema({ params }: { params: Promise<{ id: string }> }) {
  // content.edit: the JSON-LD shown here belongs to an unpublished draft, so it
  // needs the same gate as the editor. Reading it publishes nothing, so not
  // content.publish.
  await requireCapability("content.edit");
  const { id } = await params;
  const page = await getPageById(decodeURIComponent(id));
  if (!page) notFound();
  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Schema" title={page.title} description="Inspect JSON-LD and FAQ schema readiness." />
      <AdminCard><AdminJsonViewer value={page.schema} /></AdminCard>
    </AdminShell>
  );
}

