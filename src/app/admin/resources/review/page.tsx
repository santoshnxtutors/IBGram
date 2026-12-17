import { prisma } from "@/lib/db";
import { asStatus, movesFor } from "@/lib/resources/review";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { QuestionTable, type QuestionRow } from "../questions/QuestionTable";
import { ResourcesNav } from "../ResourcesNav";

export const dynamic = "force-dynamic";

/**
 * /admin/resources/review — the reviewer's queue: questions marked checked,
 * oldest first, waiting for a second person to approve or send back; then
 * approved questions waiting to go live. Same table and rules as Questions.
 */

const select = {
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
} as const;

export default async function ReviewQueuePage() {
  const ctx = await requireCapability("content.edit");
  const [checked, approved] = await Promise.all([
    prisma.resQuestion.findMany({ where: { status: "checked" }, orderBy: { updatedAt: "asc" }, take: 400, select }),
    prisma.resQuestion.findMany({ where: { status: "approved" }, orderBy: { updatedAt: "asc" }, take: 400, select }),
  ]).catch(() => [[], []] as const);

  const shape = (rows: typeof checked): QuestionRow[] =>
    rows.map((row) => ({
      id: row.id,
      code: row.code,
      product: row.product.title.split(":")[0],
      where: [row.mode, row.section, row.rung ? `rung ${row.rung}` : null, row.angle, row.skill].filter(Boolean).join(" · "),
      criteria: row.criteria.join(""),
      status: asStatus(row.status),
      reports: row._count.reports,
      updated: row.updatedAt.toISOString(),
    }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Resources"
        title="Review queue"
        description="Open a question to try it as a student and test the marker before you approve. You cannot approve a question you marked checked yourself."
      />
      <ResourcesNav active="review" />
      <h2 className="ac-section mt-1">Checked, waiting for approval ({checked.length})</h2>
      <QuestionTable rows={shape(checked)} moves={movesFor("checked", ctx.capabilities)} />
      <h2 className="ac-section mt-3">Approved, waiting to go live ({approved.length})</h2>
      <QuestionTable rows={shape(approved)} moves={movesFor("approved", ctx.capabilities)} />
    </AdminShell>
  );
}
