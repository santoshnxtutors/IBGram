import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader, AdminCard } from "../../_components/AdminPrimitives";
import { AdminGeneratorWizard } from "../../_components/AdminGeneratorWizard";
import { requireCapability } from "../../_lib/access";

export default async function AdminNewPage() {
  // content.edit, not content.publish: the generator only writes a draft, and
  // demanding the publish right here would stop an operator creating a page
  // they are meant to draft. Going live is gated at pages/[id]/publish.
  await requireCapability("content.edit");
  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Pages" title="Create SEO Page" description="Start with the generator-first workflow. It creates structured blocks, metadata, FAQs, schema and internal link suggestions instead of a single HTML blob." />
      <AdminCard>
        <AdminGeneratorWizard />
      </AdminCard>
    </AdminShell>
  );
}


