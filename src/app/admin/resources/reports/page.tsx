import Link from "next/link";

import { prisma } from "@/lib/db";

import { AdminShell } from "../../_components/AdminShell";
import { AdminCard, AdminDataTable, AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { ReportList } from "./ReportList";
import { ResourcesNav } from "../ResourcesNav";

export const dynamic = "force-dynamic";

/**
 * /admin/resources/reports — mistakes students reported, to fix or dismiss;
 * then how the shelf is used: sittings per resource over 30 days, the pass
 * rate on each ladder rung (80% passes, as the student sees it), and the
 * questions students score worst on, which are the first to proofread.
 */

const PASS = 0.8;
const daysAgo = (days: number, now: number = Date.now()) => new Date(now - days * 24 * 60 * 60 * 1000);

export default async function ResourcesReportsPage() {
  await requireCapability("content.edit");
  const since = daysAgo(30);

  const [open, products, attempts, rungs, marks] = await Promise.all([
    prisma.resReport.findMany({
      where: { status: "open" },
      orderBy: { createdAt: "asc" },
      take: 200,
      select: {
        id: true,
        part: true,
        message: true,
        createdAt: true,
        user: { select: { email: true } },
        question: { select: { id: true, code: true, product: { select: { title: true } } } },
      },
    }),
    prisma.resProduct.findMany({ select: { id: true, title: true } }),
    prisma.resAttempt.groupBy({ by: ["productId", "kind"], where: { createdAt: { gte: since } }, _count: { _all: true }, _avg: { score: true, max: true } }),
    prisma.resAttempt.findMany({ where: { kind: "rung", createdAt: { gte: since } }, select: { productId: true, rung: true, score: true, max: true }, take: 20000 }),
    prisma.resMark.groupBy({ by: ["questionId"], _count: { _all: true }, _sum: { best: true, max: true } }),
  ]).catch(() => [null, null, null, null, null] as const);

  if (!open || !products || !attempts || !rungs || !marks) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Resources" title="Reports" />
        <AdminCard>
          <AdminEmptyState title="Reports could not load" detail="The Resources tables may not be migrated on this database." />
        </AdminCard>
      </AdminShell>
    );
  }

  const title = new Map(products.map((p) => [p.id, p.title.split(":")[0]]));

  const rungStats = new Map<string, { tries: number; passed: number }>();
  for (const r of rungs) {
    const key = `${r.productId}|${r.rung ?? 0}`;
    const stat = rungStats.get(key) ?? { tries: 0, passed: 0 };
    stat.tries += 1;
    if (r.max > 0 && r.score / r.max >= PASS) stat.passed += 1;
    rungStats.set(key, stat);
  }

  // Hardest first, among questions at least five students have tried.
  const hard = marks
    .filter((m) => m._count._all >= 5 && (m._sum.max ?? 0) > 0)
    .map((m) => ({ id: m.questionId, students: m._count._all, rate: (m._sum.best ?? 0) / (m._sum.max ?? 1) }))
    .sort((a, b) => a.rate - b.rate)
    .slice(0, 15);
  const hardRows = hard.length
    ? await prisma.resQuestion.findMany({ where: { id: { in: hard.map((h) => h.id) } }, select: { id: true, code: true, product: { select: { title: true } } } })
    : [];
  const hardInfo = new Map(hardRows.map((q) => [q.id, q]));

  return (
    <AdminShell>
      <AdminPageHeader eyebrow="Resources" title="Reports" description="Mistakes students reported, and how each resource is used. Fix the question first, then close the report with what you did." />
      <ResourcesNav active="reports" />

      <h2 className="ac-section mt-1">Reported mistakes ({open.length})</h2>
      {open.length === 0 ? (
        <AdminCard>
          <AdminEmptyState title="No open reports" detail="When a student reports a mistake from a marked question, it lands here and on the question." />
        </AdminCard>
      ) : (
        <ReportList
          reports={open.map((r) => ({
            id: r.id,
            part: r.part,
            message: r.message,
            at: r.createdAt.toISOString(),
            who: r.user?.email ?? "a student",
            questionId: r.question.id,
            code: r.question.code,
            product: r.question.product.title.split(":")[0],
          }))}
        />
      )}

      <h2 className="ac-section mt-3">Last 30 days</h2>
      <AdminCard>
        <AdminDataTable
          columns={["Resource", "Kind", "Sittings", "Average score"]}
          rows={attempts
            .sort((a, b) => b._count._all - a._count._all)
            .map((a) => [
              title.get(a.productId) ?? a.productId,
              a.kind,
              String(a._count._all),
              a._avg.max ? `${Math.round(((a._avg.score ?? 0) / a._avg.max) * 100)}%` : "—",
            ])}
          empty="No sittings in the last 30 days"
        />
      </AdminCard>

      <h2 className="ac-section mt-3">Ladder pass rate by rung (80% passes)</h2>
      <AdminCard>
        <AdminDataTable
          columns={["Resource", "Rung", "Tries", "Passed"]}
          rows={[...rungStats.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, stat]) => {
              const [productId, rung] = key.split("|");
              return [title.get(productId) ?? productId, `L${rung}`, String(stat.tries), `${Math.round((stat.passed / stat.tries) * 100)}%`];
            })}
          empty="No ladder rungs tried in the last 30 days"
        />
      </AdminCard>

      <h2 className="ac-section mt-3">Hardest questions (5+ students)</h2>
      <AdminCard>
        <AdminDataTable
          columns={["Question", "Resource", "Students", "Average best"]}
          rows={hard.map((h) => {
            const q = hardInfo.get(h.id);
            return [
              <Link key={h.id} href={`/admin/resources/questions/${h.id}`} className="font-mono text-[0.8rem] font-semibold hover:underline" style={{ color: "var(--ac-navy-700)" }}>
                {q?.code ?? h.id}
              </Link>,
              q?.product.title.split(":")[0] ?? "—",
              String(h.students),
              `${Math.round(h.rate * 100)}%`,
            ];
          })}
          empty="Not enough marks yet: a question appears once five students have tried it"
        />
      </AdminCard>
    </AdminShell>
  );
}
