import Link from "next/link";

import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { MetricRail } from "../../_ui/page-shell";
import { StatusDot } from "../../_ui/marks";
import { requireCapability } from "../../_lib/access";
import {
  CAPABILITIES,
  CAPABILITY_LABELS,
  REASON_REQUIRED,
  STAFF_LEVELS,
  levelCapabilities,
  type Capability,
  type StaffLevelName,
} from "../../_lib/capabilities";
import { isUnscoped } from "../../_lib/scope";
import { listStaff, type StaffSummary } from "../../_lib/staff";

export const dynamic = "force-dynamic";
export const metadata = { title: "Roles & access review | IB Gram Admin" };

/**
 * The capability matrix, and the quarterly access review beside it.
 *
 * Two questions this answers that nothing else did: "what does this level
 * actually grant?" and "who holds something their level does not give them?".
 * The second is the one that matters at review time — a temporary grant that
 * nobody revoked is the most common way access drifts upward.
 */
export default async function RolesPage() {
  await requireCapability("access.manage");

  let staff: StaffSummary[] = [];
  let loadError: string | null = null;
  try {
    staff = await listStaff({ includeOffboarded: true });
  } catch (error) {
    loadError = error instanceof Error ? error.message : "Could not load the staff directory.";
  }

  const active = staff.filter((person) => person.status !== "offboarded");
  const review = buildReview(active);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Roles & access review"
        description="What each level grants, who holds more than their level, and which grants are lapsing. Review this once a quarter."
      />

      <MetricRail
        metrics={[
          { label: "People", value: active.length },
          { label: "Capabilities", value: CAPABILITIES.length },
          { label: "Reason-gated", value: REASON_REQUIRED.size },
          { label: "Above their level", value: review.withGrants.length },
          { label: "No expiry", value: review.openEndedGrants },
          { label: "Lapsing in 30d", value: review.lapsingSoon.length },
        ]}
      />

      {loadError && (
        <p
          role="alert"
          className="mb-4 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{
            background: "var(--ac-danger-50)",
            color: "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {loadError}
        </p>
      )}

      <Section
        title="Access review"
        detail="Everyone holding a capability their level does not grant. Each one should have a reason you still agree with."
      >
        {review.withGrants.length === 0 ? (
          <Empty>
            Nobody holds anything beyond their level. That is the state to aim for after a review.
          </Empty>
        ) : (
          <ul className="space-y-2">
            {review.withGrants.map((row) => (
              <li
                key={row.person.staffId}
                className="rounded-[var(--ac-radius-sm)] border p-3"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link
                    href={`/admin/people/${row.person.staffId}`}
                    className="font-semibold"
                    style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-navy-500)" }}
                  >
                    {row.person.firstName
                      ? `${row.person.firstName} ${row.person.lastName ?? ""}`.trim()
                      : row.person.username}
                  </Link>
                  <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                    {row.person.level}
                    {isUnscoped(row.person.scopes) ? " · everywhere" : " · scoped"}
                  </span>
                </div>
                <ul className="mt-2 space-y-1">
                  {row.extra.map((grant) => (
                    <li key={grant.capability} style={{ fontSize: "var(--ac-text-xs)" }}>
                      <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {CAPABILITY_LABELS[grant.capability as Capability] ?? grant.capability}
                      </span>
                      <span style={{ color: "var(--ac-ink-2)" }}>
                        {" — "}
                        {grant.reason || "no reason recorded"}
                      </span>
                      <span
                        style={{
                          color: grant.expiresAt ? "var(--ac-ink-3)" : "var(--ac-warn)",
                        }}
                      >
                        {grant.expiresAt
                          ? ` · expires ${grant.expiresAt.toISOString().slice(0, 10)}`
                          : " · no expiry"}
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="The matrix"
        detail="A tick is granted by the level itself. Anything else is a named grant on a person."
      >
        <div className="overflow-x-auto">
          <table className="w-full border-collapse" style={{ fontSize: "var(--ac-text-xs)" }}>
            <caption className="sr-only">Capabilities granted by each staff level</caption>
            <thead>
              <tr>
                <th
                  scope="col"
                  className="sticky left-0 z-10 border-b p-2 text-left"
                  style={{
                    borderColor: "var(--ac-line)",
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink-3)",
                  }}
                >
                  Capability
                </th>
                {STAFF_LEVELS.map((level) => (
                  <th
                    key={level}
                    scope="col"
                    className="border-b p-2 text-center"
                    style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-3)" }}
                  >
                    {level}
                  </th>
                ))}
                <th
                  scope="col"
                  className="border-b p-2 text-center"
                  style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-3)" }}
                >
                  holders
                </th>
              </tr>
            </thead>
            <tbody>
              {CAPABILITIES.map((capability) => (
                <tr key={capability}>
                  <th
                    scope="row"
                    className="sticky left-0 z-10 border-b p-2 text-left font-normal"
                    style={{
                      borderColor: "var(--ac-line)",
                      background: "var(--ac-surface)",
                      color: "var(--ac-ink)",
                    }}
                  >
                    {CAPABILITY_LABELS[capability]}
                    {REASON_REQUIRED.has(capability) && (
                      <span title="Needs a written reason" style={{ color: "var(--ac-warn)" }}>
                        {" "}
                        ·reason
                      </span>
                    )}
                  </th>
                  {STAFF_LEVELS.map((level) => (
                    <td
                      key={level}
                      className="border-b p-2 text-center"
                      style={{ borderColor: "var(--ac-line)" }}
                    >
                      {levelCapabilities(level).has(capability) ? (
                        <span aria-label="granted by this level" style={{ color: "var(--ac-ok)" }}>
                          ●
                        </span>
                      ) : (
                        <span aria-label="not granted" style={{ color: "var(--ac-line-strong)" }}>
                          ·
                        </span>
                      )}
                    </td>
                  ))}
                  <td
                    className="border-b p-2 text-center"
                    style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-2)" }}
                  >
                    {active.filter((person) => person.capabilities.includes(capability)).length}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Levels" detail="Headcount per level, including anyone offboarded.">
        <ul className="flex flex-wrap gap-3">
          {STAFF_LEVELS.map((level) => (
            <li
              key={level}
              className="rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
            >
              <StatusDot tone={levelTone(level)} label={level} />
              <span className="ml-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                {active.filter((person) => person.level === level).length} active
                {staff.length !== active.length &&
                  ` · ${staff.filter((p) => p.level === level && p.status === "offboarded").length} offboarded`}
              </span>
            </li>
          ))}
        </ul>
      </Section>
    </AdminShell>
  );
}

const levelTone = (level: StaffLevelName) =>
  ({ owner: "danger", lead: "warn", manager: "info", operator: "ok", viewer: "idle" } as const)[level];

/**
 * The review, computed outside the component: reading the clock during render
 * is impure, and the 30-day horizon depends on it.
 */
function buildReview(staff: StaffSummary[], now: number = Date.now()) {
  const horizon = now + 30 * 86_400_000;
  const withGrants: Array<{ person: StaffSummary; extra: StaffSummary["grants"] }> = [];
  const lapsingSoon: Array<{ person: StaffSummary; capability: string }> = [];
  let openEndedGrants = 0;

  for (const person of staff) {
    const fromLevel = levelCapabilities(person.level);
    // A grant duplicating the level grants nothing, so it is not drift.
    const extra = person.grants.filter((grant) => !fromLevel.has(grant.capability as Capability));
    if (extra.length > 0) withGrants.push({ person, extra });

    for (const grant of extra) {
      if (!grant.expiresAt) openEndedGrants += 1;
      else if (grant.expiresAt.getTime() < horizon) {
        lapsingSoon.push({ person, capability: grant.capability });
      }
    }
  }

  return { withGrants, lapsingSoon, openEndedGrants };
}

function Section({
  title,
  detail,
  children,
}: {
  title: string;
  detail: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className="mb-4 rounded-[var(--ac-radius)] border p-4"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <h2 className="font-semibold" style={{ fontSize: "var(--ac-text-base)", color: "var(--ac-ink)" }}>
        {title}
      </h2>
      <p className="mt-0.5 mb-3" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        {detail}
      </p>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="rounded-[var(--ac-radius-sm)] border border-dashed p-3"
      style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}
    >
      {children}
    </p>
  );
}
