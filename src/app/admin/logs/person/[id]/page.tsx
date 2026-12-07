import Link from "next/link";
import { notFound } from "next/navigation";

import { can, requireCapability } from "../../../_lib/access";
import { PERSON_STRAND_CAP, loadPerson360, type PersonStrand } from "../../../_lib/logs-admin";
import { Panel } from "../../../_ui/page-shell";
import { RevealField } from "../../../_ui/RevealField";
import { StatusDot, Timestamp } from "../../../_ui/marks";
import { LogsFrame, groupDigits, recordLogView } from "../../_chrome";

export const dynamic = "force-dynamic";
export const metadata = { title: "Person · logs | IB Gram Admin" };

/**
 * Everything the console knows about one person.
 *
 * This is the most dangerous page here, and it is built like it: an aggregation
 * nobody could assemble by hand is exactly what an investigation needs and
 * exactly what should leave a trace. So —
 *
 *   - the email is masked, and unmasking it goes through the existing reveal
 *     path: a capability, a written reason, a daily cap and a log row;
 *   - every strand is capped and says the figure it is capped out of, because a
 *     dossier that silently omits half of somebody's history is worse evidence
 *     than no dossier;
 *   - opening it records a view against the subject, so "who looked at me" has
 *     an answer on the activity surface.
 */

function Strand({ strand }: { strand: PersonStrand }) {
  return (
    <Panel className="mb-4" padded={false}>
      <div className="border-b px-4 py-3" style={{ borderColor: "var(--ac-line)" }}>
        <p className="ac-section">{strand.label}</p>
        <p className="mt-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
          {strand.blurb}
        </p>
        <p className="mt-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {strand.notMigrated
            ? "That table is not on this environment yet, so this strand is empty for a reason that has nothing to do with this person."
            : strand.total === null
              ? "Count unavailable."
              : strand.capped
                ? `The newest ${groupDigits(strand.rows.length)} of ${groupDigits(strand.total)} — this list is capped.`
                : `${groupDigits(strand.total)} in total, all shown.`}
        </p>
      </div>

      {strand.rows.length === 0 ? (
        <p className="px-4 py-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          {strand.notMigrated ? "Nothing to read here yet." : "Nothing recorded."}
        </p>
      ) : (
        <ul>
          {strand.rows.map((row) => (
            <li
              key={row.id}
              className="flex flex-col gap-1 border-t px-4 py-2 first:border-t-0 sm:flex-row sm:items-baseline sm:gap-3"
              style={{ borderColor: "var(--ac-line)" }}
            >
              <span className="shrink-0 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                <Timestamp value={row.at} />
              </span>
              <span className="min-w-0 flex-1 text-[length:var(--ac-text-sm)] break-words" style={{ color: "var(--ac-ink)" }}>
                {row.what}
              </span>
              {row.detail && (
                <span className="min-w-0 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                  {row.tone === "idle" ? row.detail : <StatusDot tone={row.tone} label={row.detail} />}
                </span>
              )}
              {row.from && (
                <span className="shrink-0 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {row.from}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export default async function Person360Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // One door, including this deep link: 404, never 403.
  await requireCapability("logs.view");

  const { id } = await params;
  const query = await searchParams;
  const print = (typeof query.print === "string" ? query.print : "") === "1";

  const [person, mayReveal] = await Promise.all([loadPerson360(id), can("pii.reveal")]);
  if (!person) notFound();

  // Recorded after the lookup, so a probe for an id that does not exist does
  // not write a row claiming somebody's file was read.
  await recordLogView(`/admin/logs/person/${person.userId}/`, { type: "User", id: person.userId });

  const facts: Array<[string, string]> = [
    ["Username", person.username],
    ["Role", person.role ?? "—"],
    ["Staff level", person.level ?? "not a staff member"],
    ["Joined", person.joinedAt ? person.joinedAt.toISOString().slice(0, 10) : "—"],
  ];

  return (
    <LogsFrame
      active=""
      title={person.name}
      description="Every strand the console holds about one person, in one place. Read-only, capped, and recorded: opening this page writes an activity row naming you and them."
      print={print}
      printHref={`/admin/logs/person/${person.userId}/?print=1`}
      caption={`360° record · ${person.username}`}
    >
      <Panel className="mb-4">
        <dl className="grid gap-x-6 gap-y-2 text-[length:var(--ac-text-sm)] sm:grid-cols-2 lg:grid-cols-3">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="ac-section">{label}</dt>
              <dd style={{ color: "var(--ac-ink)" }}>{value}</dd>
            </div>
          ))}
          <div>
            <dt className="ac-section">Email</dt>
            <dd style={{ color: "var(--ac-ink)" }}>
              {mayReveal && person.hasEmail && !print ? (
                <RevealField
                  masked={person.maskedEmail}
                  subjectType="user"
                  subjectId={person.userId}
                  field="email"
                  label="email address"
                />
              ) : (
                person.maskedEmail
              )}
            </dd>
          </div>
        </dl>

        {!print && (
          <p className="mt-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            Each strand below is capped at {PERSON_STRAND_CAP} rows. For the full history of one kind, open the
            surface it comes from and filter there — {""}
            <Link href="/admin/logs/audit/" className="underline" style={{ color: "var(--ac-navy-500)" }}>
              Audit
            </Link>
            ,{" "}
            <Link href="/admin/logs/sign-ins/" className="underline" style={{ color: "var(--ac-navy-500)" }}>
              Sign-ins
            </Link>
            {" or "}
            <Link href="/admin/logs/activity/" className="underline" style={{ color: "var(--ac-navy-500)" }}>
              Activity
            </Link>
            .
          </p>
        )}
      </Panel>

      {person.strands.map((strand) => (
        <Strand key={strand.key} strand={strand} />
      ))}
    </LogsFrame>
  );
}
