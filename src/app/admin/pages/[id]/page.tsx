import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader, AdminButtonLink, AdminCard, AdminDataTable, AdminJsonViewer, AdminSeoScoreCard, AdminStatusBadge } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { getPageById } from "../../_lib/admin-data";

export default async function AdminPageDetail({ params }: { params: Promise<{ id: string }> }) {
  // content.edit, matching /admin/api/pages/[id]: this view carries the full
  // draft body and schema, so ungated it hands unpublished content to any
  // signed-in viewer who guesses an id.
  await requireCapability("content.edit");
  const { id } = await params;
  const page = await getPageById(decodeURIComponent(id));
  if (!page) notFound();
  return (
    <AdminShell>
      <AdminPageHeader eyebrow={page.pageType} title={page.title} description={page.introSummary} actions={<AdminButtonLink href={`/admin/pages/${encodeURIComponent(page.id)}/edit`}>Edit page</AdminButtonLink>} />
      <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
        <div className="space-y-5">
          <AdminCard>
            <div className="flex flex-wrap gap-2">
              <AdminStatusBadge status={page.status} />
              <AdminStatusBadge indexFlag={page.indexFlag} />
              <span className="rounded-md border border-[var(--ac-line)] px-2 py-1 text-xs font-black uppercase tracking-[0.12em] text-[var(--ac-ink-2)]">{page.curriculum}</span>
            </div>
            <h2 className="mt-4 text-2xl font-black text-[var(--ac-ink)]">{page.h1}</h2>
            <p className="mt-2 text-sm font-semibold text-[var(--ac-ink-2)]">{page.url}</p>
          </AdminCard>
          <AdminCard>
            <h2 className="mb-4 text-xl font-black text-[var(--ac-ink)]">Content blocks</h2>
            <AdminDataTable columns={["Type", "Heading", "Items"]} rows={page.contentBlocks.map((block) => [block.type, block.heading, block.items.length])} />
          </AdminCard>
          <AdminCard>
            <h2 className="mb-4 text-xl font-black text-[var(--ac-ink)]">FAQs</h2>
            <AdminDataTable columns={["Question", "Answer"]} rows={page.faqs.map((faq) => [faq.question, faq.answer])} />
          </AdminCard>
        </div>
        <aside className="space-y-5">
          <AdminSeoScoreCard score={page.seoScore} warnings={page.duplicateRisk !== "low" ? [`Duplicate risk is ${page.duplicateRisk}.`] : []} />
          <AdminCard>
            <h2 className="mb-3 text-xl font-black text-[var(--ac-ink)]">Quick actions</h2>
            <div className="grid gap-2">
              {["preview", "seo", "internal-links", "schema", "publish"].map((item) => (
                <Link key={item} href={`/admin/pages/${encodeURIComponent(page.id)}/${item}`} className="rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 py-2 text-sm font-black text-[var(--ac-ink)] hover:bg-[var(--ac-azure-50)]">{item}</Link>
              ))}
            </div>
          </AdminCard>
          <AdminCard>
            <h2 className="mb-3 text-xl font-black text-[var(--ac-ink)]">Schema</h2>
            <AdminJsonViewer value={page.schema} />
          </AdminCard>
        </aside>
      </div>
    </AdminShell>
  );
}

