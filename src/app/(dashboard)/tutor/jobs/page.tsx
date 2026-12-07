import type { Metadata } from "next";
import Link from "next/link";
import { ExternalLink } from "lucide-react";

import {
  EmptyInvite,
  Panel,
  Section,
  Spine,
  StatusDot,
  Timestamp,
  formatRelative,
  tutorButton,
} from "@/components/tutor";
import { getTutorJobDirectoryLinks } from "@/lib/tutor-jobs-seo";

import { NoTutorYet, WorkFrame } from "../_lib/t2-chrome";
import { jobBoard, tutorContext, workCounts } from "../_lib/t2-data";
import { ApplyButton } from "./ApplyButton";

export const metadata: Metadata = { title: "Open roles" };
export const dynamic = "force-dynamic";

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
          <ExternalLink className="size-4" /> Public listing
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
          <Panel>
            <ul>
              {roles.map((role) => (
                <li
                  key={role.id}
                  className="border-b px-4 py-4 last:border-b-0"
                  style={{ borderColor: "var(--ac-line)" }}
                >
                  <Spine state={role.appliedAt ? "done" : "active"}>
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                      <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {role.title}
                      </p>
                      {role.appliedAt && (
                        <span className="shrink-0">
                          <StatusDot tone="ok" label={`Applied ${formatRelative(role.appliedAt, now)}`} />
                        </span>
                      )}
                    </div>

                    <p className="mt-1 flex flex-wrap gap-x-2 gap-y-1" style={{ color: "var(--ac-ink-2)" }}>
                      <span>{role.department}</span>
                      <span>· {role.location}</span>
                      <span>· {role.employmentType}</span>
                      {role.workMode && <span>· {role.workMode}</span>}
                    </p>

                    {role.summary && (
                      <p className="mt-1.5 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
                        {role.summary}
                      </p>
                    )}

                    {role.closesAt && (
                      <p className="mt-0.5" style={{ color: "var(--ac-ink-3)" }}>
                        Closes <Timestamp value={role.closesAt} />
                      </p>
                    )}

                    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
                      {role.appliedAt ? (
                        <p style={{ color: "var(--ac-ink-2)" }}>
                          Your application is with our team. Nothing else to send.
                        </p>
                      ) : (
                        <ApplyButton jobId={role.id} title={role.title} gaps={ctx.applyGaps} />
                      )}
                      <Link
                        href={`/jobs/${role.slug}/`}
                        target="_blank"
                        className="font-semibold underline underline-offset-2"
                        style={{ color: "var(--ac-navy-500)" }}
                      >
                        Read the full role
                      </Link>
                    </div>
                  </Spine>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}

      {guides.length > 0 && (
        <Section label="What tutoring with us pays, by board and mode">
          <Panel className="p-2">
            <ul className="grid gap-1 sm:grid-cols-2">
              {guides.map((guide) => (
                <li key={guide.href} className="min-w-0">
                  <Link
                    href={guide.href}
                    target="_blank"
                    className="flex min-h-11 items-center gap-2 rounded-[var(--ac-radius-sm)] px-3 py-2"
                    style={{ color: "var(--ac-ink-2)" }}
                  >
                    <span className="min-w-0 flex-1 truncate">{guide.label}</span>
                    <ExternalLink className="size-3.5 shrink-0" />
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
