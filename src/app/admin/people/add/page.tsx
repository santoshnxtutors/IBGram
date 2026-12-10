import { randomInt } from "node:crypto";

import Link from "next/link";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { type AccessActor, reachRefusal, roleRefusal } from "../../_lib/access-rules";
import { ASSIGNABLE_LEVELS, DATA_REACH, outranks } from "../../_lib/capabilities";
import { listRoles } from "../../_lib/roles";
import { listStaff, type StaffSummary } from "../../_lib/staff";
import { staffName } from "../hierarchy/tree";
import { AddPersonForm } from "./AddPersonForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Add a person | IB Gram Admin" };

export default async function AddPersonPage() {
  // access.manage, not people.view: reading the directory and creating a login
  // are different powers. Creating one also needs people.add (below).
  const viewer = await requireCapability("access.manage");
  const actor: AccessActor = {
    staffId: viewer.staffId,
    level: viewer.level,
    capabilities: viewer.capabilities,
    reach: viewer.reach,
  };
  const mayAdd = viewer.capabilities.has("people.add");

  // The form offers only what addPersonAction would accept; the action checks
  // all of it again. Nobody creates a peer or a senior, except that an L0 may
  // add another L0.
  const levels = ASSIGNABLE_LEVELS.filter((level) => outranks(viewer.level, level));
  const [roleList, staff] = await Promise.all([
    listRoles(),
    // The manager list is a convenience the action re-checks; without it the
    // person can still be added and given a manager from their profile.
    listStaff().catch((error: unknown): StaffSummary[] => {
      console.error("[admin/people/add] could not load staff:", error);
      return [];
    }),
  ]);
  const roles = roleList.ready
    ? roleList.roles
        .filter((role) => roleRefusal(actor, role) === null)
        .map(({ id, name, description, capabilities }) => ({ id, name, description, capabilities }))
    : null;
  const reaches = DATA_REACH.filter((reach) => reachRefusal(actor, reach) === null);
  // Say why the lists are short, so a missing role does not read as a bug.
  // Finance roles are not named to someone who cannot see money.
  const seesMoney = viewer.level === "owner" || viewer.capabilities.has("money.view");
  const notOffered = roleList.roles
    .filter((role) => roleRefusal(actor, role) !== null && (seesMoney || !role.containsFinance))
    .map((role) => role.name);
  const roleNote = notOffered.length > 0 ? `Not offered: ${notOffered.join(", ")}. Each includes access you cannot give.` : null;
  const reachNote = DATA_REACH.map((reach) => reachRefusal(actor, reach)).find(Boolean) ?? null;
  const managers = staff
    .filter((s) => s.status === "active")
    .map((s) => ({ staffId: s.staffId, name: staffName(s), level: s.level }));
  // An L2 adds people into their own team: the action makes them report to the
  // L2 whatever the form says, so the form says so too.
  const fixedManager =
    viewer.level === "manager"
      ? { staffId: viewer.staffId, name: managers.find((m) => m.staffId === viewer.staffId)?.name ?? viewer.username }
      : null;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="Add a person"
        description="Creates one sign-in that works across every back-office surface. Recorded against your name with the reason you give."
      />

      {!mayAdd || levels.length === 0 ? (
        <p
          className="rounded-[var(--ac-radius)] border p-4"
          style={{
            borderColor: "var(--ac-line)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink-2)",
            fontSize: "var(--ac-text-sm)",
          }}
        >
          {mayAdd
            ? "There is no level below yours that you can give. Ask your manager or a Super Admin to add this person."
            : "You need the Add a person permission to add someone. Ask a Super Admin."}
        </p>
      ) : (
        <AddPersonForm
          levels={levels}
          roles={roles}
          reaches={reaches}
          roleNote={roleNote}
          reachNote={reachNote}
          managers={managers}
          fixedManager={fixedManager}
          suggestedPassword={suggestPassword()}
        />
      )}

      <p className="mt-4" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        Every role, and the most each level may hold, is on{" "}
        <Link href="/admin/system/roles" style={{ color: "var(--ac-navy-500)", textDecoration: "underline" }}>
          Roles &amp; levels
        </Link>
        .
      </p>
    </AdminShell>
  );
}

/**
 * A readable first password, generated on the server.
 *
 * Generated here rather than in the client component so the value in the
 * server-rendered HTML is the value the client hydrates with — a password
 * produced by Math.random() during the first client render is a different
 * string than the server wrote, which React reports as a hydration mismatch.
 *
 * `randomInt` rather than Math.random: this is a credential, even a temporary
 * one, and Math.random is not a source anyone should mint credentials from.
 */
function suggestPassword(): string {
  const words = [
    "amber", "basalt", "cedar", "delta", "ember", "fjord", "granite", "harbour",
    "indigo", "juniper", "kelp", "lantern", "meadow", "nimbus", "onyx", "pumice",
  ];
  const pick = () => words[randomInt(words.length)]!;
  return `${pick()}-${pick()}-${randomInt(1000, 10000)}`;
}
