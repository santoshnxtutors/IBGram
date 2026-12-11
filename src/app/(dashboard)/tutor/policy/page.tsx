import type { Metadata } from "next";
import Link from "next/link";

import { TutorPolicy } from "@/components/dashboard/TutorPolicy";
import { NotMigrated, PageTitle, Panel, Section, tutorButton } from "@/components/tutor";

import { currentTutor, loadDevices } from "../_lib/t5-data";
import { SecurityPanel } from "./SecurityPanel";

export const metadata: Metadata = { title: "IB Gram Tutor Policy" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

export default async function TutorPolicyPage() {
  const [viewer, devices] = await Promise.all([currentTutor(), loadDevices()]);

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Policy, security and your data"
        lede="Payouts, conduct and cancellations — plus where you are signed in, a copy of everything we hold on you, and exactly what closing your account does."
      />

      <TutorPolicy />

      {devices?.missing && <NotMigrated what="the sign-in session table" />}

      <SecurityPanel
        devices={(devices?.rows ?? []).map((row) => ({
          id: row.id,
          ipAddress: row.ipAddress,
          userAgent: row.userAgent,
          createdAt: row.createdAt.toISOString(),
          revoked: row.revokedAt !== null,
        }))}
      />

      <Section label="Closing your account">
        <Panel>
          <div className="flex flex-col gap-3 px-4 py-5 md:px-6">
            <p style={{ color: "var(--ac-ink-2)" }}>
              Closing your account deletes your tutor profile outright. It is not hidden and it is not archived:
            </p>
            <ul className="flex list-disc flex-col gap-1.5 pl-5" style={{ color: "var(--ac-ink-2)" }}>
              <li>
                Your public page{" "}
                {viewer ? (
                  <Link
                    href={`/tutor-profile/${viewer.tutorId}/`}
                    target="_blank"
                    className="break-all font-semibold underline underline-offset-2"
                    style={{ color: "var(--ac-navy-700)" }}
                  >
                    /tutor-profile/{viewer.tutorId}/
                  </Link>
                ) : (
                  "on ibgram.com"
                )}{" "}
                stops existing and is removed from the sitemap. Any search ranking it had goes with it.
              </li>
              <li>Every review students wrote about you is deleted with the profile. They cannot be restored.</li>
              <li>Your conversations with students are deleted. Your students lose that history too.</li>
              <li>
                Payment and payout records are kept, because they are the books. They are no longer linked to a
                profile you can open.
              </li>
            </ul>
            <p className="max-w-[68ch] text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
              There is no undo and no backup to restore from. If you only want to stop getting students for a while,
              hide your profile on Settings instead — that keeps everything and you can switch it back on.
            </p>
            <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Link href="/tutor/settings" {...tutorButton("primary")}>
                Hide my profile instead
              </Link>
              <Link href="/tutor/settings#delete-account" {...tutorButton("ghost")}>
                Close my account
              </Link>
            </div>
          </div>
        </Panel>
      </Section>
    </div>
  );
}
