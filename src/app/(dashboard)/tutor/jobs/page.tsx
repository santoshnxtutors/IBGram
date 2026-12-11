import type { Metadata } from "next";
import Link from "next/link";
import { ExternalLink } from "lucide-react";

import { EmptyInvite, Panel, Section, Timestamp, formatRelative, tutorButton } from "@/components/tutor";
import { getTutorJobDirectoryLinks } from "@/lib/tutor-jobs-seo";

import { NoTutorYet, WorkFrame } from "../_lib/t2-chrome";
import { jobBoard, tutorContext, workCounts } from "../_lib/t2-data";
import { ApplyButton } from "./ApplyButton";

export const metadata: Metadata = { title: "Open roles" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/**
 * The job board, inside the dashboard (teacherplan.md §T2).
 *
 * The live `Job` rows, with one-click apply for a tutor who is already signed
 * up. This REPLACES the dead per-role form: the public page's Apply sends
 * people to /join-as-tutor/, which an existing tutor has already done, so the
 * roles collect nothing from the people best placed to fill them.
 *
 * The ten /ib-tutor-jobs/ recruitment pages are listed underneath from their
 * own registry — `getTutorJobDirectoryLinks()`, not a second hand-kept copy —
 * so a tutor can read the pay split and the policy for a board without
 * leaving, and without this page drifting from the published set.
 */
export default async function TutorJobsPage() {
  const ctx = await tutorContext();
  if (!ctx) return <NoTutorYet current="jobs" />;

  const now = new Date();
  const [counts, roles] = await Promise.all([workCounts(ctx), jobBoard(ctx)]);
  const guides = getTutorJobDirectoryLinks();

  return (
    <WorkFrame
      current="jobs"
      counts={counts}
      title="Open roles"
      lede="Roles we are hiring for right now. You are already signed up, so applying is one tap — we send the profile you have."
      actions={
        <Link href="/jobs/" target="_blank" {...tutorButton("ghost")}>
          <ExternalLink aria-hidden className="size-4" /> Public listing
        </Link>
      }
    >
      {roles.length === 0 ? (
        <EmptyInvite title="Nothing open at the moment">
          We are not hiring for a named role today. Matching still sends you student requests — those are on your
          requests tab and they do not depend on this list.
        </EmptyInvite>
      ) : (
        <Section label={`${roles.length} open ${roles.length === 1 ? "role" : "roles"}`}>
          <ul className="flex flex-col gap-3">
            {roles.map((role) => (
              <li key={role.id} className="tu-panel min-w-0 px-4 py-4 md:px-5">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <p className="text-[16px] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
                      {role.title}
                    </p>
                    <p className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                      <span>{role.department}</span>
                      <span>· {role.location}</span>
                      <span>· {role.employmentType}</span>
                      {role.workMode && <span>· {role.workMode}</span>}
                    </p>
                  </div>
                  {role.appliedAt && (
                    <span
                      className="inline-flex min-h-6 shrink-0 items-center whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold"
                      style={{ background: "var(--tu-money-soft)", color: "var(--tu-money)" }}
                    >
                      Applied {formatRelative(role.appliedAt, now)}
                    </span>
                  )}
                </div>

                {role.summary && (
                  <p className="mt-3 max-w-[64ch]" style={{ color: "var(--ac-ink-2)" }}>
                    {role.summary}
                  </p>
                )}

                <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                    {role.appliedAt ? (
                      <p style={{ color: "var(--ac-ink-2)" }}>Your application is with our team. Nothing else to send.</p>
                    ) : null}
                    {role.closesAt && (
                      <p>
                        Closes <Timestamp value={role.closesAt} className="tu-fig" />
                      </p>
                    )}
                  </div>
                  {/* Primary first on a phone, rightmost on a wide screen. */}
                  <div className="flex min-w-0 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
                    <Link href={`/jobs/${role.slug}/`} target="_blank" {...tutorButton("ghost", "w-full sm:w-auto")}>
                      Read the full role <ExternalLink aria-hidden className="size-4" />
                    </Link>
                    {!role.appliedAt && <ApplyButton jobId={role.id} title={role.title} gaps={ctx.applyGaps} />}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {guides.length > 0 && (
        <Section label="What tutoring with us pays, by board and mode">
          <Panel>
            <ul className="grid grid-cols-1 sm:grid-cols-2">
              {guides.map((guide, index) => (
                <li
                  key={guide.href}
                  className={`min-w-0 border-t ${index === 0 ? "border-t-0" : ""} ${index === 1 ? "sm:border-t-0" : ""} sm:odd:border-r`}
                  style={{ borderColor: "var(--ac-line)" }}
                >
                  <Link
                    href={guide.href}
                    target="_blank"
                    className="tu-row-link flex min-h-12 items-center gap-2 px-4 py-2.5 font-medium md:px-5"
                    style={{ color: "var(--ac-navy-700)" }}
                  >
                    <span className="min-w-0 flex-1 truncate">{guide.label}</span>
                    <ExternalLink aria-hidden className="size-4 shrink-0" />
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}
    </WorkFrame>
  );
}
