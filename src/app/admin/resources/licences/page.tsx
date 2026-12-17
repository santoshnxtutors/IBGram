import { prisma } from "@/lib/db";
import { devicesOf, DEVICE_FLAG } from "@/lib/resources/abuse";
import { PLANS, type PlanKey } from "@/lib/resources/license-plans";
import { invitable } from "@/lib/resources/org-rules";

import { AdminShell } from "../../_components/AdminShell";
import { AdminCard, AdminDataTable, AdminEmptyState, AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { ResourcesNav } from "../ResourcesNav";
import { LicenceButton, OrgButtons } from "./LicenceDesk";

export const dynamic = "force-dynamic";

/**
 * /admin/resources/licences: schools waiting for their proof to be checked,
 * then every team licence with the signs of abuse beside it (logins used on
 * many devices, learner churn), and a pause switch.
 */

const daysAgo = (days: number, now: number = Date.now()) => new Date(now - days * 86_400_000);
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function Pill({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <span
      className="inline-block rounded-full px-2 py-0.5 text-[0.72rem] font-bold"
      style={ok ? { background: "var(--ac-ok-50)", color: "var(--ac-ok)" } : { background: "var(--ac-warn-50)", color: "var(--ac-warn)" }}
    >
      {children}
    </span>
  );
}

export default async function LicencesAdminPage() {
  await requireCapability("students.edit");

  const data = await Promise.all([
    prisma.resOrg.findMany({
      where: { status: { in: ["pending", "draft", "rejected", "approved", "suspended"] } },
      orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
      take: 300,
      include: { user: { select: { email: true } } },
    }),
    prisma.resLicense.findMany({
      orderBy: { createdAt: "desc" },
      take: 300,
      select: {
        id: true,
        name: true,
        plan: true,
        seats: true,
        status: true,
        validUntil: true,
        createdAt: true,
        owner: { select: { email: true } },
        members: { select: { status: true, userId: true, removedAt: true } },
      },
    }),
  ]).catch(() => null);

  if (!data) {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Resources" title="Team licences" />
        <AdminCard>
          <AdminEmptyState title="Licences could not load" detail="The licence tables may not be migrated on this database." />
        </AdminCard>
      </AdminShell>
    );
  }
  const [orgs, licences] = data;
  const waiting = orgs.filter((o) => o.status === "pending");
  const others = orgs.filter((o) => o.status !== "pending");
  const seated = licences.flatMap((l) => l.members.filter((m) => m.status === "active" && m.userId).map((m) => m.userId!));
  const devices = await devicesOf([...new Set(seated)]);
  const yearAgo = daysAgo(365);
  const today = daysAgo(0);

  const orgRow = (o: (typeof orgs)[number]) => [
    <div key="n">
      <p className="font-semibold">{o.name}</p>
      <p className="text-xs" style={{ color: "var(--ac-ink-3)" }}>
        {o.kind === "school" ? "School" : "Institute"} · {o.city}, {o.country}
        {o.students ? ` · ~${o.students} students` : ""}
      </p>
    </div>,
    <div key="c" className="text-sm">
      <p>{o.officialEmail}</p>
      <p className="mt-0.5 flex flex-wrap gap-1">
        <Pill ok={!!o.emailVerifiedAt}>{o.emailVerifiedAt ? "Email confirmed" : "Email not confirmed"}</Pill>
        <Pill ok={o.domainMatch}>{o.domainMatch ? "Matches website" : "Domain differs from website"}</Pill>
      </p>
    </div>,
    <div key="w" className="text-sm">
      {o.website ? (
        <a href={/^https?:/i.test(o.website) ? o.website : `https://${o.website}`} target="_blank" rel="noopener noreferrer nofollow" className="underline">
          {o.website}
        </a>
      ) : (
        "—"
      )}
      <p className="text-xs" style={{ color: "var(--ac-ink-3)" }}>
        {o.role} · account {o.user.email}
      </p>
    </div>,
    o.proofKey ? (
      <a key="p" href={`/admin/api/documents/${o.proofKey}`} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold underline">
        {o.proofName ?? "Open document"}
      </a>
    ) : (
      "—"
    ),
    <div key="s" className="text-sm">
      <p className="font-semibold capitalize">{o.status}</p>
      {o.reviewNote && <p className="text-xs" style={{ color: "var(--ac-ink-3)" }}>{o.reviewNote}</p>}
      <p className="text-xs" style={{ color: "var(--ac-ink-3)" }}>{day(o.updatedAt)}</p>
    </div>,
    <OrgButtons key="b" id={o.id} ready={!!o.emailVerifiedAt && !!o.proofKey} status={o.status} />,
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Resources"
        title="Team licences"
        description="Check each school's proof before it can buy the School plan: the official email must be confirmed, and the document should name the organisation. A domain that matches the website is a strong sign, not a pass on its own."
      />
      <ResourcesNav active="licences" />

      <h2 className="ac-section mt-1">Waiting for a check ({waiting.length})</h2>
      <AdminDataTable columns={["Organisation", "Official email", "Website and applicant", "Proof", "Status", "Decision"]} rows={waiting.map(orgRow)} empty="No school is waiting." />

      <h2 className="ac-section mt-8">Team licences ({licences.length})</h2>
      <AdminDataTable
        columns={["Licence", "Owner", "Logins", "Warning signs", "Status", ""]}
        empty="No team licences sold yet."
        rows={licences.map((l) => {
          const active = l.members.filter((m) => m.status === "active" || m.status === "invited").length;
          const shared = l.members.filter((m) => m.status === "active" && m.userId && (devices.get(m.userId) ?? 0) >= DEVICE_FLAG).length;
          const churn = l.members.filter((m) => m.status === "removed" && m.removedAt && m.removedAt > yearAgo).length;
          const capacity = invitable(l.plan, l.seats);
          return [
            <div key="n">
              <p className="font-semibold">{l.name}</p>
              <p className="text-xs" style={{ color: "var(--ac-ink-3)" }}>
                {PLANS[l.plan as PlanKey]?.name ?? l.plan} · sold {day(l.createdAt)}
              </p>
            </div>,
            <span key="o" className="text-sm">{l.owner.email}</span>,
            <span key="s" className="text-sm tabular-nums">
              {active} of {capacity}
            </span>,
            <div key="f" className="flex flex-wrap gap-1">
              {shared > 0 && <Pill ok={false}>{shared} login{shared === 1 ? "" : "s"} on {DEVICE_FLAG}+ devices</Pill>}
              {churn >= capacity && <Pill ok={false}>{churn} learners removed this year</Pill>}
              {shared === 0 && churn < capacity && <Pill ok>None</Pill>}
            </div>,
            <span key="st" className="text-sm font-semibold">
              {l.status === "suspended" ? "Paused" : l.validUntil < today ? "Ended" : `Until ${day(l.validUntil)}`}
            </span>,
            <LicenceButton key="b" id={l.id} suspended={l.status === "suspended"} />,
          ];
        })}
      />

      <h2 className="ac-section mt-8">All organisations ({others.length})</h2>
      <AdminDataTable columns={["Organisation", "Official email", "Website and applicant", "Proof", "Status", "Decision"]} rows={others.map(orgRow)} empty="None yet." />
    </AdminShell>
  );
}
