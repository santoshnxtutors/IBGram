import { prisma } from "@/lib/db";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { Ledger, type LedgerColumn } from "../../_ui/ledger";
import { MetricRail } from "../../_ui/page-shell";
import { Timestamp } from "../../_ui/marks";
import { requireCapability } from "../../_lib/access";
import { REVEAL_DAILY_CAP } from "../../_lib/audit";
import { DoorStrip } from "../_chrome";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reveal log | IB Gram Admin" };

type Row = {
  id: string;
  staffId: string;
  staffName: string;
  subjectType: string;
  subjectId: string;
  field: string;
  reason: string;
  ipAddress: string | null;
  createdAt: Date;
};

const COLUMNS: Array<LedgerColumn<Row>> = [
  { key: "when", header: "When", primary: true, cell: (row) => <Timestamp value={row.createdAt} /> },
  { key: "who", header: "Who", cell: (row) => row.staffName },
  { key: "what", header: "Revealed", cell: (row) => `${row.field} on ${row.subjectType}` },
  { key: "subject", header: "Record", cell: (row) => row.subjectId },
  { key: "reason", header: "Reason", cell: (row) => row.reason },
  { key: "ip", header: "From", cell: (row) => row.ipAddress ?? "—" },
];

/**
 * Who read whose contact details, and why.
 *
 * This is the page that makes masking meaningful: masking without a readable
 * reveal log is theatre, because the data is still one click away and nobody
 * can tell afterwards who took it.
 */
export default async function RevealLogPage() {
  // logs.view, not pii.reveal: reading the log and revealing are separate
  // powers, and an auditor should be able to do the first without the second.
  await requireCapability("logs.view");

  let rows: Row[] = [];
  let loadError: string | null = null;

  try {
    const reveals = await prisma.revealLog.findMany({
      orderBy: { createdAt: "desc" },
      take: 500,
    });

    // RevealLog.staffId carries no foreign key (it also holds `env:` ids during
    // the cutover), so names are resolved in a second query rather than a join.
    const realIds = [...new Set(reveals.map((r) => r.staffId).filter((id) => !id.startsWith("env:")))];
    const staff = realIds.length
      ? await prisma.staffMember.findMany({
          where: { id: { in: realIds } },
          select: {
            id: true,
            user: { select: { username: true, firstName: true, lastName: true } },
          },
        })
      : [];
    const nameById = new Map(
      staff.map((member) => [
        member.id,
        [member.user.firstName, member.user.lastName].filter(Boolean).join(" ") || member.user.username,
      ]),
    );

    rows = reveals.map((reveal) => ({
      ...reveal,
      staffName: reveal.staffId.startsWith("env:")
        ? `${actorLabel(reveal.staffId.slice(4))} (env owner)`
        : actorLabel(nameById.get(reveal.staffId) ?? reveal.staffId),
    }));
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load the reveal log.";
  }

  const { last24h, busiest } = summarise(rows);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Logs"
        title="Reveal log"
        description={`Every time a masked contact detail was unmasked, by whom and why. Each person may reveal ${REVEAL_DAILY_CAP} times in a rolling 24 hours.`}
      />

      {/* One console, not ten dead ends: this surface predates the others and
          would otherwise be reachable only from the rail. */}
      <DoorStrip active="/admin/logs/reveals/" />

      <MetricRail
        metrics={[
          { label: "Last 24h", value: last24h.length },
          { label: "Shown here", value: rows.length },
          { label: "People", value: new Set(rows.map((row) => row.staffId)).size },
          { label: "Busiest today", value: busiest ? `${busiest.name} (${busiest.count})` : "—" },
          {
            label: "Near the cap",
            value: busiest && busiest.count >= REVEAL_DAILY_CAP * 0.8 ? "yes" : "no",
          },
        ]}
      />

      <Ledger
        caption="Reveals, newest first"
        columns={COLUMNS}
        rows={rows}
        getRowKey={(row) => row.id}
        error={loadError}
        empty={{
          title: "Nothing revealed yet",
          detail:
            "Contact details are masked until someone reveals one with a written reason. When they do, it appears here.",
        }}
      />
    </AdminShell>
  );
}

/**
 * Name the actor without printing an address.
 *
 * Two ids reach this column as email addresses: the cutover owner's
 * `env:${ADMIN_USERNAME}`, and a StaffMember with no first/last name whose
 * username is an email. This page is readable with `logs.view` alone — on
 * purpose, so an auditor who may NOT reveal a contact detail can still read the
 * log — so printing an address here hands that auditor the one thing the console
 * masks everywhere else, with no reveal and no reason recorded. The local part
 * identifies the actor just as uniquely (there is one env owner, and usernames
 * are unique), and the full id stays in RevealLog.staffId for forensics.
 */
function actorLabel(name: string): string {
  const at = name.indexOf("@");
  return at > 0 ? name.slice(0, at) : name;
}

/**
 * The 24-hour window and who used it most.
 *
 * Outside the component, with `now` as a parameter, because reading the clock
 * during render is impure — the same rule that moved the Ledger's timestamp
 * helper and the people page's expiry count out of their components.
 */
function summarise(
  rows: Row[],
  now: number = Date.now(),
): { last24h: Row[]; busiest: { name: string; count: number } | null } {
  const dayAgo = now - 24 * 60 * 60 * 1000;
  const last24h = rows.filter((row) => row.createdAt.getTime() >= dayAgo);
  return { last24h, busiest: mostActive(last24h) };
}

function mostActive(rows: Row[]): { name: string; count: number } | null {
  const counts = new Map<string, { name: string; count: number }>();
  for (const row of rows) {
    const entry = counts.get(row.staffId) ?? { name: row.staffName, count: 0 };
    entry.count += 1;
    counts.set(row.staffId, entry);
  }
  let top: { name: string; count: number } | null = null;
  for (const entry of counts.values()) {
    if (!top || entry.count > top.count) top = entry;
  }
  return top;
}
