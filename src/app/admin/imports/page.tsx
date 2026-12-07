import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { AdminCard, AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";

const REAL_SURFACES = [
  { href: "/admin/tutors/new", label: "Add a tutor" },
  { href: "/admin/generator", label: "Generate pages" },
  { href: "/admin/locations", label: "Locations" },
  { href: "/admin/internal-links", label: "Internal links" },
];

export default async function ImportsPage() {
  await requireCapability("content.edit");
  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Imports" title="CSV imports" description="Bulk CSV import is not built yet." />
      <AdminCard>
        <AdminEmptyState
          title="CSV import is not built"
          detail="Tutors are added from Tutors › New, pages from the generator. Use the surfaces below."
        />
        <ul className="mt-4 flex flex-wrap gap-2">
          {REAL_SURFACES.map((s) => (
            <li key={s.href}>
              <Link
                href={s.href}
                className="inline-block rounded-[var(--ac-radius-sm)] border border-[var(--ac-line)] px-3 py-2 text-[length:var(--ac-text-sm)] text-[var(--ac-navy-700)] hover:bg-[var(--ac-azure-50)]"
              >
                {s.label}
              </Link>
            </li>
          ))}
        </ul>
      </AdminCard>
    </AdminShell>
  );
}
