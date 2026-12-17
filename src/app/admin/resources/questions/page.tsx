import Link from "next/link";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";
import { prisma } from "@/lib/db";
import { QUESTION_STATUSES, STATUS_LABEL, asStatus, movesFor } from "@/lib/resources/review";

import { AdminShell } from "../../_components/AdminShell";
import { AdminCard, AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { ResourcesNav } from "../ResourcesNav";
import { input as field } from "../ui";

import { NewQuestion, QuestionTable, type QuestionRow } from "./QuestionTable";

export const dynamic = "force-dynamic";

/**
 * /admin/resources/questions — every question, filterable by resource,
 * status, mode and text, with the saved views a reviewer uses daily as plain
 * links (a filter is a URL, so a bookmark is a saved view). Bulk moves follow
 * the same rules as one at a time.
 */

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

const VIEWS = [
  { label: "Awaiting review", query: "status=checked" },
  { label: "Approved, not live", query: "status=approved" },
  { label: "Drafts", query: "status=draft" },
  { label: "Reported", query: "reported=1" },
  { label: "Live", query: "status=published" },
  { label: "Everything", query: "" },
];

export default async function AdminQuestionsPage({ searchParams }: { searchParams: Search }) {
  const ctx = await requireCapability("content.edit");
  const params = await searchParams;
  const filter = {
    product: one(params.product),
    status: one(params.status),
    mode: one(params.mode),
    q: one(params.q).trim(),
    reported: one(params.reported) === "1",
  };

  const [products, rows] = await Promise.all([
    prisma.resProduct.findMany({ where: { kind: { in: ["mock", "practice", "bank"] } }, orderBy: { position: "asc" }, select: { id: true, title: true, slug: true } }),
    prisma.resQuestion.findMany({
      where: {
        ...(filter.product && { productId: filter.product }),
        ...((QUESTION_STATUSES as readonly string[]).includes(filter.status) && { status: filter.status }),
        ...(filter.mode && { mode: filter.mode }),
        ...(filter.reported && { reports: { some: { status: "open" } } }),
        ...(filter.q && {
          OR: [
            { code: { contains: filter.q, mode: "insensitive" as const } },
            { stem: { contains: filter.q, mode: "insensitive" as const } },
            { skill: { contains: filter.q, mode: "insensitive" as const } },
            { section: { contains: filter.q, mode: "insensitive" as const } },
          ],
        }),
      },
      orderBy: [{ product: { position: "asc" } }, { position: "asc" }],
      take: 400,
      select: {
        id: true,
        code: true,
        mode: true,
        section: true,
        rung: true,
        angle: true,
        skill: true,
        criteria: true,
        status: true,
        updatedAt: true,
        product: { select: { title: true } },
        _count: { select: { reports: { where: { status: "open" } } } },
      },
    }),
  ]).catch(() => [null, null] as const);

  if (!products || !rows) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Resources" title="Questions" />
        <AdminCard>
          <AdminEmptyState title="Questions could not load" detail="The Resources tables may not be migrated on this database." />
        </AdminCard>
      </AdminShell>
    );
  }

  const shaped: QuestionRow[] = rows.map((row) => ({
    id: row.id,
    code: row.code,
    product: row.product.title.split(":")[0],
    where: [row.mode, row.section, row.rung ? `rung ${row.rung}` : null, row.angle, row.skill].filter(Boolean).join(" · "),
    criteria: row.criteria.join(""),
    status: asStatus(row.status),
    reports: row._count.reports,
    updated: row.updatedAt.toISOString(),
  }));
  const offered = [...new Set(shaped.flatMap((row) => movesFor(row.status, ctx.capabilities)))];
  const current = new URLSearchParams(Object.entries(filter).flatMap(([k, v]) => (v === "" || v === false ? [] : [[k, v === true ? "1" : String(v)]]))).toString();

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Resources"
        title="Questions"
        description="Draft → Checked → Approved → Published. Only published questions reach students. Whoever marks a question checked cannot also approve it."
      />
      <ResourcesNav active="questions" />

      <div className="flex flex-wrap gap-1.5">
        {VIEWS.map((view) => (
          <Link
            key={view.label}
            href={`/admin/resources/questions${view.query ? `?${view.query}` : ""}`}
            className="inline-flex h-8 items-center rounded-full border px-3 text-xs font-semibold"
            style={
              current === view.query
                ? { background: "var(--ac-navy-900)", color: "var(--ac-ink-on-fill)", borderColor: "var(--ac-navy-900)" }
                : { borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }
            }
          >
            {view.label}
          </Link>
        ))}
      </div>

      <AdminCard>
        <form method="get" className="flex flex-wrap items-end gap-2.5">
          <div className="grid min-w-56 gap-1 text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
            <span>Resource</span>
            <SearchSelect
              label="Resource"
              name="product"
              defaultValue={filter.product}
              options={[{ value: "", label: "All resources", pinned: true }, ...products.map((p) => ({ value: p.id, label: p.title.split(":")[0] }))]}
              placeholder="All resources"
              searchPlaceholder="Search resources"
              menuClassName={AC_MENU}
              className={`${field} flex w-full items-center justify-between gap-2 text-left`}
            />
          </div>
          <label className="grid gap-1 text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
            Status
            <select name="status" defaultValue={filter.status} className="h-9 rounded-[var(--ac-radius-sm)] border bg-[var(--ac-surface)] px-2 text-sm" style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}>
              <option value="">Any status</option>
              {QUESTION_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
            Mode
            <select name="mode" defaultValue={filter.mode} className="h-9 rounded-[var(--ac-radius-sm)] border bg-[var(--ac-surface)] px-2 text-sm" style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}>
              <option value="">Any mode</option>
              {["paper", "ladder", "mastery", "puzzle"].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className="grid min-w-48 flex-1 gap-1 text-xs font-semibold" style={{ color: "var(--ac-ink-3)" }}>
            Code, text, skill or section
            <input name="q" defaultValue={filter.q} placeholder="e.g. QUA-L3 or discriminant" className="h-9 rounded-[var(--ac-radius-sm)] border bg-[var(--ac-surface)] px-2.5 text-sm" style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }} />
          </label>
          {filter.reported && <input type="hidden" name="reported" value="1" />}
          <button type="submit" className="inline-flex h-9 items-center rounded-[var(--ac-radius-sm)] px-4 text-sm font-semibold" style={{ background: "var(--ac-navy-900)", color: "var(--ac-ink-on-fill)" }}>
            Filter
          </button>
        </form>
      </AdminCard>

      <QuestionTable rows={shaped} moves={offered} />

      <NewQuestion products={products.map((p) => ({ value: p.id, label: p.title.split(":")[0] }))} />
    </AdminShell>
  );
}
