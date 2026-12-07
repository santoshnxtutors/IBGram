import { notFound } from "next/navigation";

import { AdminShell } from "../../../_components/AdminShell";
import { AdminPageHeader } from "../../../_components/AdminPrimitives";
import { AdminPageEditor } from "../../../_components/AdminPageEditor";
import { requireCapability } from "../../../_lib/access";
import { getPageById } from "../../../_lib/admin-data";
import { runPublishChecklist } from "../../../_lib/publish-checklist";

export default async function AdminPageEdit({ params }: { params: Promise<{ id: string }> }) {
  // content.edit, matching /admin/api/pages/[id]: this is the editor itself.
  // Not content.publish — the editor also holds the publishing state, and
  // requiring it here would lock an operator out of drafting entirely.
  await requireCapability("content.edit");
  const { id } = await params;
  const page = await getPageById(decodeURIComponent(id));
  if (!page) notFound();
  const checklist = runPublishChecklist(page);
  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Page editor" title={page.title} description="Structured editing for metadata, hero, content blocks, FAQs, internal links, schema, canonical, robots and publishing state." />
      <AdminPageEditor page={page} checklist={checklist} />
    </AdminShell>
  );
}

