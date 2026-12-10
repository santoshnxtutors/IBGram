import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { MetricRail } from "../../_ui/page-shell";
import { can, requireCapability } from "../../_lib/access";
import { levelLabel } from "../../_lib/capabilities";
import { listStaff, listTeams, type TeamSummary } from "../../_lib/staff";
import {
  addTeamMemberAction,
  createTeamAction,
  endTeamMembershipAction,
  setTeamLeadAction,
} from "../../_lib/staff-actions";
import { TeamsBoard } from "./TeamsBoard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Teams | IB Gram Admin" };

export default async function TeamsPage() {
  await requireCapability("people.view");
  const editable = await can("people.edit");

  let teams: TeamSummary[] = [];
  let staff: Array<{ staffId: string; name: string; level: string }> = [];
  let loadError: string | null = null;
  try {
    const [loadedTeams, loadedStaff] = await Promise.all([listTeams(), listStaff()]);
    teams = loadedTeams;
    staff = loadedStaff.map((person) => ({
      staffId: person.staffId,
      name: [person.firstName, person.lastName].filter(Boolean).join(" ") || person.username,
      // "L1 · Senior Admin": a bare "(lead)" in the Set lead picker read as "already a team lead".
      level: levelLabel(person.level),
    }));
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load teams.";
  }

  const onATeam = new Set(teams.flatMap((team) => team.members.map((member) => member.staffId)));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Teams"
        description="Named groups with a lead. Membership is dated, so a team's history survives people leaving it."
      />

      <MetricRail
        metrics={[
          { label: "Teams", value: teams.length },
          { label: "Without a lead", value: teams.filter((team) => !team.leadId).length },
          { label: "People on a team", value: onATeam.size },
          { label: "Not on any team", value: staff.filter((p) => !onATeam.has(p.staffId)).length },
          { label: "Past memberships", value: teams.reduce((sum, t) => sum + t.pastMemberCount, 0) },
        ]}
      />

      {loadError ? (
        <p
          role="alert"
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{
            background: "var(--ac-danger-50)",
            color: "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {loadError}
        </p>
      ) : (
        <TeamsBoard
          editable={editable}
          staff={staff}
          teams={teams.map((team) => ({
            ...team,
            members: team.members.map((member) => ({
              ...member,
              joinedAt: member.joinedAt.toISOString().slice(0, 10),
            })),
          }))}
          actions={{
            createTeam: createTeamAction,
            addMember: addTeamMemberAction,
            endMembership: endTeamMembershipAction,
            setLead: setTeamLeadAction,
          }}
        />
      )}
    </AdminShell>
  );
}
