import Link from "next/link";

import {
  EmptyInvite,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  SplitColumns,
  StatusDot,
  tutorButton,
} from "@/components/tutor";
import { loadVerification } from "../_lib/t1-actions";

import { RequirementRow, VerificationProgress } from "./Checklist";

export const dynamic = "force-dynamic";

/**
 * "Am I verified, and if not, what is stopping me?" — answered in full, once.
 *
 * A server component: there is nothing to interact with except the re-upload,
 * which is its own small island. Everything else is one read, rendered.
 *
 * Only `default` and `dynamic` are exported from this file. Row rendering and
 * the progress band live in ./Checklist.
 */
export default async function TutorVerificationPage() {
  const { tutor, migrated, verdict, documents } = await loadVerification();

  if (!tutor || !verdict) {
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title="Verification" lede="What our team still needs from you, and where each item stands." />
        <EmptyInvite
          title="Your tutor profile comes first"
          action={
            <Link href="/tutor/profile" {...tutorButton("primary")}>
              Start my profile
            </Link>
          }
        >
          Verification checks the person behind a profile, so there has to be a profile to check. Add your subjects
          and your details, and this page fills in with everything we need.
        </EmptyInvite>
      </div>
    );
  }

  const attention = verdict.requirements.filter((item) => item.state === "needs-attention");
  const waiting = verdict.requirements.filter((item) => item.awaitingReviewer);

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Verification"
        lede="What our team still needs from you, and exactly where each item stands. Nothing here waits silently."
        actions={
          tutor.verified ? (
            <span
              className="inline-flex min-h-9 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 font-semibold"
              style={{ borderColor: "var(--ac-ok)", background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}
            >
              <StatusDot tone="ok" label="Verified" />
            </span>
          ) : null
        }
      >
        <VerificationProgress
          done={verdict.verifiedCount}
          total={verdict.requirements.length}
          summary={verdict.summary}
          tone={attention.length > 0 ? "warn" : verdict.complete ? "ok" : "info"}
        />
      </PageTitle>

      {!migrated && <NotMigrated what="Document review" />}

      <SplitColumns
        work={
          <Section
            label="Your requirements"
            action={
              <span style={{ color: "var(--ac-ink-3)" }}>
                {verdict.verifiedCount} of {verdict.requirements.length} done
              </span>
            }
          >
            <Panel>
              <ul className="flex flex-col">
                {verdict.requirements.map((item) => (
                  <RequirementRow
                    key={item.key}
                    item={item}
                    documents={documents.filter((doc) => doc.kind === item.key)}
                  />
                ))}
              </ul>
            </Panel>
          </Section>
        }
        status={
          <>
            <Section label="What happens next">
              <div
                className="rounded-[var(--ac-radius)] border px-4 py-3.5"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
              >
                {attention.length > 0 ? (
                  <p>
                    {attention.length === 1 ? "One item needs" : `${attention.length} items need`} something from you.
                    Each one carries the reviewer&rsquo;s own words — fix it and it goes straight back into the queue.
                  </p>
                ) : waiting.length > 0 ? (
                  <p>
                    {waiting.length === 1 ? "One item is" : `${waiting.length} items are`} with our team. Checks are
                    usually done within two working days, and you will see the result here first.
                  </p>
                ) : verdict.complete ? (
                  <p>
                    You are verified. The badge is on your public profile, and students filtering for verified tutors
                    now see you.
                  </p>
                ) : (
                  <p>
                    Finish the items above. Nothing is reviewed until you send it, and nothing is held back once you
                    have.
                  </p>
                )}
              </div>
            </Section>

            <Section label="Why we ask">
              <ul
                className="flex flex-col gap-2.5 rounded-[var(--ac-radius)] border px-4 py-3.5"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
              >
                <li>Families are trusting you with a child&rsquo;s exam year. The badge is how they know we checked.</li>
                <li>Your documents are never public. They are served only to you and our reviewers, and every view is logged.</li>
                <li>Bank details are encrypted when you save them and are never shown again, to anyone.</li>
              </ul>
            </Section>
          </>
        }
      />
    </div>
  );
}
