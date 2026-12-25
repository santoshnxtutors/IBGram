import { prisma } from "@/lib/db";
import { readUsage, summariseUsage, trialLimitsOf } from "@/lib/resources/trial";
import type { ProductDetails } from "@/lib/resources/types";
import { studentCode } from "@/lib/resources/watermark";

import { AdminShell } from "../../_components/AdminShell";
import { AdminCard, AdminDataTable, AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { ResourcesNav } from "../ResourcesNav";

export const dynamic = "force-dynamic";

/**
 * /admin/resources/trials: every paid 7-day trial of the last 60 days and how
 * much of its share it has opened: questions, today's questions, solutions,
 * mock papers and Paper 3 investigations against the trial's limits. A row at
 * 80% of a cap or more is flagged. A learner who also holds the full course is
 * not limited, whatever the row says.
 */

const DAY = 86_400_000;
const when = (date: Date) => date.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

type TrialRow = { id: string; learner: string; trial: string; started: string; ends: string; questions: string; solutions: string; mocks: string; p3: string; near: boolean };

/** Everything the page shows, read and summed in one go. A plain function, so the page itself stays pure. */
async function load(seeEmail: boolean): Promise<{ products: number; rows: TrialRow[] }> {
  const now = new Date();
  const bundles = await prisma.resProduct.findMany({ where: { kind: "bundle" }, select: { id: true, slug: true, title: true, details: true } });
  const trials = bundles.filter((p) => (p.details as ProductDetails | null)?.trial);
  if (trials.length === 0) return { products: 0, rows: [] };
  const grants = await prisma.resAccess.findMany({
    where: { scope: { in: trials.map((t) => `product:${t.slug}`) }, createdAt: { gte: new Date(now.getTime() - 60 * DAY) } },
    orderBy: { createdAt: "desc" },
    take: 300,
    select: { id: true, userId: true, scope: true, validUntil: true, revokedAt: true, createdAt: true, user: { select: { email: true } } },
  });
  const usage = await prisma.resProgress.findMany({
    where: { productId: { in: trials.map((t) => t.id) }, userId: { in: [...new Set(grants.map((g) => g.userId))] } },
    select: { userId: true, productId: true, state: true },
  });
  const bySlug = new Map(trials.map((t) => [`product:${t.slug}`, t]));
  const state = new Map(usage.map((u) => [`${u.userId}:${u.productId}`, u.state]));
  const rows = grants.flatMap((g): TrialRow[] => {
    const trial = bySlug.get(g.scope);
    if (!trial) return [];
    const limits = trialLimitsOf((trial.details as ProductDetails).trial);
    const s = summariseUsage(readUsage(state.get(`${g.userId}:${trial.id}`)), limits, now);
    const live = !g.revokedAt && (!g.validUntil || g.validUntil > now);
    return [
      {
        id: g.id,
        learner: seeEmail ? g.user.email : studentCode(g.userId),
        trial: trial.title.split("(")[0].trim(),
        started: when(g.createdAt),
        ends: g.revokedAt ? "Revoked" : g.validUntil ? `${live ? "" : "Ended "}${when(g.validUntil)}` : "No end",
        questions: `${s.questions} / ${limits.maxQuestions} (today ${s.today} / ${limits.perDay})`,
        solutions: `${s.solutions} / ${limits.maxSolutions}`,
        mocks: `${s.mocks} / ${limits.mocks}`,
        p3: `${s.p3} / ${limits.p3}`,
        near: s.near,
      },
    ];
  });
  return { products: trials.length, rows };
}

export default async function ResourcesTrialsPage() {
  const ctx = await requireCapability("content.edit");
  // Emails only for staff who manage students; the rest see the learner's watermark code.
  const data = await load(ctx.capabilities.has("students.edit")).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));

  if (typeof data === "string") {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Resources" title="Trials" />
        <AdminCard>
          <AdminEmptyState title="Trials could not load" detail={data} />
        </AdminCard>
      </AdminShell>
    );
  }

  const rows = data.rows.map((r) => [
    r.learner,
    r.trial,
    r.started,
    r.ends,
    r.questions,
    r.solutions,
    r.mocks,
    r.p3,
    r.near ? (
      <span key={`${r.id}-flag`} className="rounded-full px-2 py-0.5 text-xs font-bold" style={{ background: "var(--ac-warn-50)", color: "var(--ac-warn)" }}>
        Near a cap
      </span>
    ) : (
      ""
    ),
  ]);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Resources"
        title="Trials"
        description="Paid 7-day trials from the last 60 days and how much of each trial's share is opened. Limits come from the trial product's details.trial.limits, else the defaults (150 questions, 5 per topic, 40 a day, 60 solutions, 1 mock, 2 Paper 3, 30 sets an hour)."
      />
      <ResourcesNav active="trials" />
      <AdminCard>
        <AdminDataTable
          columns={["Learner", "Trial", "Started", "Ends", "Questions", "Solutions", "Mocks", "Paper 3", ""]}
          rows={rows}
          empty={data.products === 0 ? "No trial products yet" : "No trials in the last 60 days"}
        />
        <p className="mt-3 text-xs" style={{ color: "var(--ac-ink-3)" }}>
          Counts are what the trial opened, not what the learner answered. Solutions count when a full worked solution is opened, not for mark-scheme lines. A learner who also holds the full course, an exam pass, a seat or the Family Pass is not limited.
        </p>
      </AdminCard>
    </AdminShell>
  );
}
