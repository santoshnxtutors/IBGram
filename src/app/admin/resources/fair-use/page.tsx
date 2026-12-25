import { prisma } from "@/lib/db";
import { readRevealState, REVEAL_DEFAULTS, weakShareOf } from "@/lib/resources/reveal";
import { studentCode } from "@/lib/resources/watermark";

import { AdminShell } from "../../_components/AdminShell";
import { AdminCard, AdminDataTable, AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { ResourcesNav } from "../ResourcesNav";

export const dynamic = "force-dynamic";

/**
 * /admin/resources/fair-use: learners whose practice ever went into fair-use
 * mode under "try first, then see" (reveal.ts): most of their recent opened
 * solutions came from blank or filler answers, or from checks faster than any
 * real attempt. In that mode a solution needs a real try and a short wait.
 * Nothing here blocks anyone; it is for a look, and a word if needed.
 */

const when = (ms: number) =>
  ms > 0 ? new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "";

type Row = { id: string; learner: string; course: string; on: boolean; since: string; times: number; held: number; reveals: string; window: string; last: string };

async function load(seeEmail: boolean): Promise<Row[]> {
  const rows = await prisma.resProgress.findMany({
    where: { state: { path: ["flag"], equals: true } },
    orderBy: { updatedAt: "desc" },
    take: 300,
    select: { id: true, userId: true, state: true, user: { select: { email: true } }, product: { select: { title: true } } },
  });
  return rows.map((row) => {
    const s = readRevealState(row.state);
    return {
      id: row.id,
      learner: seeEmail ? row.user.email : studentCode(row.userId),
      course: row.product.title.split("(")[0].trim(),
      on: s.fu?.on === 1,
      since: when(s.fu?.since ?? 0),
      times: s.fu?.times ?? 0,
      held: s.fu?.refused ?? 0,
      reveals: `${s.nw} weak of ${s.n}`,
      window: `${Math.round(weakShareOf(s) * 100)}% of last ${s.w.length}`,
      last: when(s.lr),
    };
  });
}

export default async function ResourcesFairUsePage() {
  const ctx = await requireCapability("content.edit");
  const data = await load(ctx.capabilities.has("students.edit")).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));

  if (typeof data === "string") {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Resources" title="Fair use" />
        <AdminCard>
          <AdminEmptyState title="Fair use could not load" detail={data} />
        </AdminCard>
      </AdminShell>
    );
  }

  const d = REVEAL_DEFAULTS;
  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Resources"
        title="Fair use"
        description={`Learners whose practice went into fair-use mode: ${Math.round(d.weakShare * 100)}% or more of their last ${d.window} opened solutions came from a blank or filler answer, the same text in every part, or a check under ${d.minSecondsPerMark} seconds a mark. In that mode a solution needs a real try and ${d.cooldownSeconds} seconds between solutions. Settings per course in details.reveal; enabled: false switches the rule off.`}
      />
      <ResourcesNav active="fair-use" />
      <AdminCard>
        <AdminDataTable
          columns={["Learner", "Course", "Now", "Since", "Times on", "Held back", "Reveals", "Recent window", "Last reveal"]}
          rows={data.map((r) => [
            r.learner,
            r.course,
            r.on ? (
              <span key={`${r.id}-on`} className="rounded-full px-2 py-0.5 text-xs font-bold" style={{ background: "var(--ac-warn-50)", color: "var(--ac-warn)" }}>
                Fair use on
              </span>
            ) : (
              "Off"
            ),
            r.since,
            String(r.times),
            String(r.held),
            r.reveals,
            r.window,
            r.last,
          ])}
          empty="No learner has needed fair-use mode"
        />
        <p className="mt-3 text-xs" style={{ color: "var(--ac-ink-3)" }}>
          A right answer always opens its own mark scheme and is never weak. Fair use switches itself off once the recent window is mostly real attempts.
        </p>
      </AdminCard>
    </AdminShell>
  );
}
