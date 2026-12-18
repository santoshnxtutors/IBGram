import "katex/dist/katex.min.css";
import "@/components/resources/resources.css";

import Link from "next/link";
import { notFound } from "next/navigation";

import { prisma } from "@/lib/db";
import { draftOf } from "@/lib/resources/draft";
import { toView } from "@/lib/resources/questions";
import { asStatus, editRule, movesFor } from "@/lib/resources/review";
import type { Question } from "@/lib/resources/types";
import { questionErrors } from "@/lib/resources/validate";

import { AdminShell } from "../../../_components/AdminShell";
import { AdminPageHeader } from "../../../_components/AdminPrimitives";
import { requireCapability } from "../../../_lib/access";
import { ResourcesNav } from "../../ResourcesNav";

import { QuestionEditor, type HistoryEntry, type OpenReport } from "./QuestionEditor";

export const dynamic = "force-dynamic";

/**
 * /admin/resources/questions/[id] — one question: its fields on the left,
 * the student's own card on the right (rendered by the same code a student
 * gets), an answer tester that runs the student's marker, the computer
 * check, the moves this person may make, open reports, and every change from
 * the audit trail with a Restore.
 */

const CONTENT = ["stem", "parts", "steps", "section", "rung", "angle", "skill", "criteria", "difficulty", "calculator", "position"];
const VERB: Record<string, string> = {
  "resources.question.create": "Created",
  "resources.question.edit": "Edited",
  "resources.question.check": "Marked checked",
  "resources.question.approve": "Approved",
  "resources.question.sendBack": "Sent back",
  "resources.question.publish": "Published",
  "resources.question.unpublish": "Unpublished",
  "resources.question.restore": "Restored",
  "resources.question.reorder": "Moved",
  "resources.import": "Imported",
};

export default async function AdminQuestionPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireCapability("content.edit");
  const { id } = await params;

  const row = await prisma.resQuestion.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      mode: true,
      section: true,
      rung: true,
      angle: true,
      skill: true,
      criteria: true,
      difficulty: true,
      calculator: true,
      stem: true,
      parts: true,
      steps: true,
      position: true,
      status: true,
      extended: true,
      product: { select: { id: true, slug: true, title: true, programme: true } },
      reports: {
        where: { status: "open" },
        orderBy: { createdAt: "asc" },
        select: { id: true, part: true, message: true, createdAt: true, user: { select: { email: true } } },
      },
    },
  });
  if (!row) notFound();

  const question: Question = {
    ...row,
    mode: row.mode as Question["mode"],
    parts: Array.isArray(row.parts) ? (row.parts as unknown as Question["parts"]) : [],
    steps: Array.isArray(row.steps) ? (row.steps as string[]) : null,
  };
  const status = asStatus(row.status);

  const audit = await prisma.auditLog
    .findMany({
      where: { entityType: "ResQuestion", entityId: row.id },
      orderBy: { createdAt: "desc" },
      take: 40,
      select: { id: true, action: true, createdAt: true, beforeJson: true, metadata: true, actor: { select: { email: true } } },
    })
    .catch(() => []);

  const history: HistoryEntry[] = audit.map((entry) => {
    const before = (entry.beforeJson ?? {}) as Record<string, unknown>;
    const changed = CONTENT.filter((field) => field in before);
    const meta = (entry.metadata ?? {}) as { reason?: string | null; actorUsername?: string };
    return {
      id: entry.id,
      verb: VERB[entry.action] ?? entry.action.replace(/^resources\./, ""),
      who: entry.actor?.email ?? meta.actorUsername ?? "system",
      at: entry.createdAt.toISOString(),
      changed,
      reason: meta.reason ?? null,
      restorable: changed.length > 0,
    };
  });
  const reports: OpenReport[] = row.reports.map((r) => ({ id: r.id, part: r.part, message: r.message, at: r.createdAt.toISOString(), who: r.user?.email ?? "a student" }));

  let view = null;
  try {
    view = toView(question);
  } catch {
    view = null;
  }

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow={row.product.title.split(":")[0]}
        title={row.code}
        actions={
          <Link
            href={`/admin/resources/questions?product=${row.product.id}`}
            className="inline-flex h-9 items-center rounded-[var(--ac-radius-sm)] border px-3.5 text-sm font-semibold"
            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
          >
            All questions in this resource
          </Link>
        }
        description={`${row.mode}${row.section ? ` · ${row.section}` : ""}${row.rung ? ` · rung ${row.rung}` : ""}${row.angle ? ` · ${row.angle}` : ""}`}
      />
      <ResourcesNav active="questions" />
      <QuestionEditor
        base={{ id: row.id, code: row.code, mode: row.mode }}
        initial={draftOf(question)}
        initialView={view}
        initialErrors={questionErrors({ ...question }, undefined, { programme: row.product.programme, extended: row.extended }).errors}
        status={status}
        moves={movesFor(status, ctx.capabilities)}
        canEdit={!editRule(status, ctx.capabilities).error}
        reports={reports}
        history={history}
        liveHref={`/student/resources/${row.product.slug}/`}
      />
    </AdminShell>
  );
}
