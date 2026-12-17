import Link from "next/link";

import { prisma } from "@/lib/db";
import { QUESTION_STATUSES, asStatus, type QuestionStatus } from "@/lib/resources/review";

import { AdminShell } from "../../_components/AdminShell";
import { AdminCard, AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { ResourcesNav } from "../ResourcesNav";
import { StatusPill } from "../ui";

export const dynamic = "force-dynamic";

/**
 * /admin/resources/tree — the shelf as a tree: resource → mode → section,
 * rung or angle, with how many questions sit at each review stage. Each
 * question links to its editor, where the arrows reorder it.
 */

type Count = Record<QuestionStatus, number>;
const zero = (): Count => ({ draft: 0, checked: 0, approved: 0, published: 0 });

function Counts({ count }: { count: Count }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {QUESTION_STATUSES.filter((s) => count[s] > 0).map((s) => (
        <span key={s} className="inline-flex items-center gap-1">
          <StatusPill status={s} />
          <span className="text-xs font-bold tabular-nums" style={{ color: "var(--ac-ink-2)" }}>
            {count[s]}
          </span>
        </span>
      ))}
    </span>
  );
}

export default async function ResourcesTreePage() {
  await requireCapability("content.edit");
  const products = await prisma.resProduct
    .findMany({
      orderBy: { position: "asc" },
      select: {
        id: true,
        title: true,
        kind: true,
        status: true,
        questions: {
          orderBy: { position: "asc" },
          select: { id: true, code: true, mode: true, section: true, rung: true, angle: true, status: true, _count: { select: { reports: { where: { status: "open" } } } } },
        },
      },
    })
    .catch(() => null);

  if (!products) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Resources" title="Tree" />
        <AdminCard>
          <AdminEmptyState title="The tree could not load" detail="The Resources tables may not be migrated on this database." />
        </AdminCard>
      </AdminShell>
    );
  }

  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Resources" title="Tree" description="Every resource and where its questions sit. Open a group to see its questions in order." />
      <ResourcesNav active="tree" />
      <div className="grid gap-3">
        {products.map((product) => {
          const total = zero();
          const modes = new Map<string, Map<string, typeof product.questions>>();
          for (const q of product.questions) {
            total[asStatus(q.status)] += 1;
            const group = q.section ?? (q.rung ? `Rung ${q.rung}` : null) ?? q.angle ?? "Ungrouped";
            const byGroup = modes.get(q.mode) ?? new Map<string, typeof product.questions>();
            byGroup.set(group, [...(byGroup.get(group) ?? []), q]);
            modes.set(q.mode, byGroup);
          }
          return (
            <details key={product.id} className="rounded-[var(--ac-radius)] border" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
              <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                <span className="font-bold" style={{ color: "var(--ac-ink)" }}>
                  {product.title.split(":")[0]}
                </span>
                <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ac-ink-3)" }}>
                  {product.kind} · {product.status === "published" ? "on sale" : "hidden"} · {product.questions.length} question{product.questions.length === 1 ? "" : "s"}
                </span>
                <span className="ml-auto">
                  <Counts count={total} />
                </span>
              </summary>
              {product.questions.length === 0 ? (
                <p className="border-t px-4 py-3 text-sm" style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-3)" }}>
                  {["mock", "practice", "bank"].includes(product.kind) ? "No questions yet. Import a file on the Shelf tab, or add one in Questions." : "A document resource: it has no questions."}
                </p>
              ) : (
                <div className="grid gap-3 border-t px-4 py-3" style={{ borderColor: "var(--ac-line)" }}>
                  {[...modes.entries()].map(([mode, groups]) => (
                    <div key={mode}>
                      <p className="ac-section">{mode}</p>
                      <ul className="mt-1.5 grid gap-1.5">
                        {[...groups.entries()].map(([group, questions]) => {
                          const count = zero();
                          for (const q of questions) count[asStatus(q.status)] += 1;
                          return (
                            <li key={group}>
                              <details className="rounded-[var(--ac-radius-sm)] border" style={{ borderColor: "var(--ac-line)" }}>
                                <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm">
                                  <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                                    {group}
                                  </span>
                                  <span className="tabular-nums" style={{ color: "var(--ac-ink-3)" }}>
                                    {questions.length}
                                  </span>
                                  <span className="ml-auto">
                                    <Counts count={count} />
                                  </span>
                                </summary>
                                <ol className="flex flex-wrap gap-1.5 border-t px-3 py-2" style={{ borderColor: "var(--ac-line)" }}>
                                  {questions.map((q) => (
                                    <li key={q.id}>
                                      <Link
                                        href={`/admin/resources/questions/${q.id}`}
                                        className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 font-mono text-xs font-semibold hover:underline"
                                        style={{ borderColor: q._count.reports ? "var(--ac-danger)" : "var(--ac-line-strong)", color: "var(--ac-navy-700)" }}
                                        title={`${q.status}${q._count.reports ? `, ${q._count.reports} open report(s)` : ""}`}
                                      >
                                        <span aria-hidden className="size-1.5 rounded-full" style={{ background: q.status === "published" ? "var(--ac-ok)" : q.status === "draft" ? "var(--ac-ink-3)" : "var(--ac-warn)" }} />
                                        {q.code}
                                      </Link>
                                    </li>
                                  ))}
                                </ol>
                              </details>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </details>
          );
        })}
      </div>
    </AdminShell>
  );
}
