import { randomInt } from "node:crypto";

import Link from "next/link";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability, getStaffContext } from "../../_lib/access";
import {
  CAPABILITY_LABELS,
  STAFF_LEVELS,
  levelCapabilities,
  outranks,
  type StaffLevelName,
} from "../../_lib/capabilities";
import { AddPersonForm } from "./AddPersonForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Add a person | IB Gram Admin" };

/** What each level actually unlocks, in the words of the console's own labels. */
const LEVEL_SUMMARY: Record<StaffLevelName, string> = {
  owner: "Everything, including access, money and settings.",
  lead: "Runs a function end to end: verify tutors, publish content, see money, read the logs.",
  manager: "Runs their team's day: tutors, students, leads, sessions, attendance, drafts.",
  operator: "Works the queues: leads, sessions, attendance and conversations.",
  viewer: "Reads people, leads and conversations. Changes nothing.",
};

export default async function AddPersonPage() {
  // access.manage, not people.view: reading the directory and creating a login
  // are different powers.
  await requireCapability("access.manage");
  const actor = await getStaffContext();

  // You cannot create a peer or a senior, so those levels are not offered.
  // The server action re-checks; this only keeps the form honest.
  const levels = STAFF_LEVELS.filter((level) => !actor || outranks(actor.level, level)).map((level) => {
    const caps = levelCapabilities(level);
    return {
      value: level,
      label: level.charAt(0).toUpperCase() + level.slice(1),
      summary: LEVEL_SUMMARY[level],
      capabilityCount: caps.size,
    };
  });

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="Add a person"
        description="Creates one identity that works across every back-office surface. Recorded against your name with the reason you give."
      />

      {levels.length === 0 ? (
        <p
          className="rounded-[var(--ac-radius)] border p-4"
          style={{
            borderColor: "var(--ac-line)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink-2)",
            fontSize: "var(--ac-text-sm)",
          }}
        >
          There is no level below yours that you can create. Ask an owner to add this person.
        </p>
      ) : (
        <AddPersonForm levels={levels} suggestedPassword={suggestPassword()} />
      )}

      <p className="mt-4" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        Capabilities are named in full on the{" "}
        <Link href="/admin/system/roles" style={{ color: "var(--ac-navy-500)", textDecoration: "underline" }}>
          roles matrix
        </Link>
        . There are {Object.keys(CAPABILITY_LABELS).length} in total.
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
