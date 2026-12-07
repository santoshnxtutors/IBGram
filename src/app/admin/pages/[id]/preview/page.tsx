import { notFound } from "next/navigation";
import { AdminShell } from "../../../_components/AdminShell";
import { AdminPageHeader, AdminCard } from "../../../_components/AdminPrimitives";
import { requireCapability } from "../../../_lib/access";
import { getPageById } from "../../../_lib/admin-data";

export default async function AdminPagePreview({ params }: { params: Promise<{ id: string }> }) {
  // content.edit: preview renders the unpublished draft in full, so it cannot
  // be a weaker door than the editor it previews — otherwise the gate on
  // /edit is bypassed by reading the same content one route over.
  await requireCapability("content.edit");
  const { id } = await params;
  const page = await getPageById(decodeURIComponent(id));
  if (!page) notFound();
  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Preview" title={page.heroTitle} description={page.heroSubtitle} />
      <AdminCard>
        <h1 className="text-3xl font-black text-[var(--ac-ink)]">{page.h1}</h1>
        <p className="mt-3 text-[var(--ac-ink-2)]">{page.introSummary}</p>
        <div className="mt-6 space-y-4">{page.contentBlocks.map((block) => <section key={block.heading}><h2 className="text-xl font-black text-[var(--ac-ink)]">{block.heading}</h2><p className="mt-2 text-sm leading-6 text-[var(--ac-ink-2)]">{block.body}</p></section>)}</div>
      </AdminCard>
    </AdminShell>
  );
}

